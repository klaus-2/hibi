import test from "node:test";
import assert from "node:assert/strict";
import {
  VadStateMachine,
  buildDeepgramLiveWsUrl,
  computeFrameMetrics,
  downsampleFloat32To16kPcm16,
  encodeFloat32To16kWavBytes,
  encodePcm16ToWavBytes,
  exportCaptionsToSrt,
  exportCaptionsToTxt,
  exportCaptionsToVtt,
  formatTimestampShort,
  formatTimestampSrt,
  formatTimestampVtt,
  normalizeSttLanguage,
  parseDeepgramLiveMessage,
  upsertLiveCaptionSegment,
  type LiveCaptionSegment,
} from "./liveCaptionsEngine";

function makeSineFrame(
  length: number,
  sampleRate: number,
  freqHz: number,
  amplitude: number
): Float32Array {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * amplitude;
  }
  return out;
}

test("computeFrameMetrics accurately computes RMS, dBFS, peak, and ZCR", () => {
  const silence = new Float32Array(512);
  const silentMetrics = computeFrameMetrics(silence);
  assert.equal(silentMetrics.rms, 0);
  assert.equal(silentMetrics.peak, 0);
  assert.equal(silentMetrics.dbFs, -90);
  assert.equal(silentMetrics.zcr, 0);

  const tone = makeSineFrame(1600, 16000, 400, 0.5);
  const toneMetrics = computeFrameMetrics(tone);
  assert.ok(toneMetrics.rms > 0.33 && toneMetrics.rms < 0.37, `unexpected rms ${toneMetrics.rms}`);
  assert.ok(toneMetrics.peak > 0.49 && toneMetrics.peak <= 0.5001);
  assert.ok(toneMetrics.dbFs > -10 && toneMetrics.dbFs < -8);
  assert.ok(toneMetrics.zcr > 0.04 && toneMetrics.zcr < 0.06);
});

test("VadStateMachine ignores low background hum, captures pre-roll + speech, and flushes on silence hangover", () => {
  const sampleRate = 16000;
  const frameLen = 1600; // 100ms frames
  const vad = new VadStateMachine(sampleRate, "balanced");

  // 1. Feed 500ms of low ambient noise (0.004 amplitude) -> must stay in silence
  const ambient = makeSineFrame(frameLen, sampleRate, 220, 0.004);
  for (let i = 0; i < 5; i++) {
    const res = vad.pushFrame(ambient);
    assert.equal(res.state, "silence");
    assert.equal(res.flushedPcm, null);
  }

  // 2. Feed 900ms of active speech (0.18 amplitude, 350Hz) -> enters speech state
  const speech = makeSineFrame(frameLen, sampleRate, 350, 0.18);
  let enteredSpeech = false;
  for (let i = 0; i < 9; i++) {
    const res = vad.pushFrame(speech);
    if (res.state === "speech") enteredSpeech = true;
    assert.equal(res.flushedPcm, null);
  }
  assert.equal(enteredSpeech, true);

  // 3. Feed 800ms of silence -> triggers hangover flush and returns to silence
  let flushed: Float32Array | null = null;
  let flushedDuration = 0;
  for (let i = 0; i < 8; i++) {
    const res = vad.pushFrame(ambient);
    if (res.flushedPcm) {
      flushed = res.flushedPcm;
      flushedDuration = res.flushedDurationMs;
    }
  }

  assert.ok(flushed !== null, "expected VAD to flush completed speech utterance");
  assert.ok(flushed.length >= sampleRate * 1.1, "expected pre-roll + speech samples in flushed PCM");
  assert.ok(flushedDuration >= 1100);
  assert.equal(vad.getState(), "silence");
});

test("VadStateMachine flushes continuous monologue at maxSegmentMs while staying in speech state", () => {
  const sampleRate = 16000;
  const frameLen = 1600; // 100ms
  const vad = new VadStateMachine(sampleRate, "sensitive");
  const speech = makeSineFrame(frameLen, sampleRate, 320, 0.2);

  let flushedCount = 0;
  for (let i = 0; i < 62; i++) {
    const res = vad.pushFrame(speech);
    if (res.flushedPcm) {
      flushedCount++;
      assert.equal(res.state, "speech");
    }
  }
  assert.ok(flushedCount >= 1, "expected continuous monologue chunk flush");

  const tail = vad.flushNow();
  assert.ok(tail !== null, "expected flushNow to emit remaining speech tail");
  assert.equal(vad.getState(), "silence");
});

test("downsampleFloat32To16kPcm16 and encodePcm16ToWavBytes produce valid 16kHz RIFF/WAVE binary", () => {
  // 48kHz input of 0.1s (4800 samples) -> 1600 samples at 16kHz
  const input48k = makeSineFrame(4800, 48000, 440, 1.4); // intentionally > 1 to test clamping
  const pcm16 = downsampleFloat32To16kPcm16(input48k, 48000, 16000);
  assert.equal(pcm16.length, 1600);
  for (let i = 0; i < pcm16.length; i++) {
    assert.ok(pcm16[i] >= -32768 && pcm16[i] <= 32767);
  }

  const wav = encodePcm16ToWavBytes(pcm16, 16000);
  assert.equal(wav.byteLength, 44 + 1600 * 2);

  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const riff = String.fromCharCode(wav[0], wav[1], wav[2], wav[3]);
  const wave = String.fromCharCode(wav[8], wav[9], wav[10], wav[11]);
  const fmt = String.fromCharCode(wav[12], wav[13], wav[14], wav[15]);
  const data = String.fromCharCode(wav[36], wav[37], wav[38], wav[39]);
  assert.equal(riff, "RIFF");
  assert.equal(wave, "WAVE");
  assert.equal(fmt, "fmt ");
  assert.equal(data, "data");
  assert.equal(view.getUint16(20, true), 1); // PCM
  assert.equal(view.getUint16(22, true), 1); // Mono
  assert.equal(view.getUint32(24, true), 16000); // 16kHz
  assert.equal(view.getUint16(34, true), 16); // 16-bit
  assert.equal(view.getUint32(40, true), 3200); // data bytes

  const shortcutWav = encodeFloat32To16kWavBytes(input48k, 48000);
  assert.equal(shortcutWav.byteLength, wav.byteLength);
});

test("buildDeepgramLiveWsUrl and parseDeepgramLiveMessage handle WS URLs and live JSON frames", () => {
  const url = buildDeepgramLiveWsUrl("https://api.deepgram.com/v1", "nova-3", "ja-JP");
  assert.ok(url.startsWith("wss://api.deepgram.com/v1/listen?"));
  assert.ok(url.includes("model=nova-3"));
  assert.ok(url.includes("encoding=linear16"));
  assert.ok(url.includes("sample_rate=16000"));
  assert.ok(url.includes("interim_results=true"));
  assert.ok(url.includes("language=ja"));
  assert.equal(normalizeSttLanguage("auto"), "");
  assert.equal(normalizeSttLanguage("zh-CN"), "zh");

  const validFrame = JSON.stringify({
    type: "Results",
    is_final: true,
    speech_final: true,
    start: 1.25,
    duration: 2.1,
    channel: {
      alternatives: [{ transcript: "Hello live subtitles", confidence: 0.97 }],
    },
  });
  const parsed = parseDeepgramLiveMessage(validFrame);
  assert.deepEqual(parsed, {
    transcript: "Hello live subtitles",
    isFinal: true,
    speechFinal: true,
    confidence: 0.97,
    startSec: 1.25,
    durationSec: 2.1,
  });

  assert.equal(parseDeepgramLiveMessage("not-json"), null);
  assert.equal(parseDeepgramLiveMessage(JSON.stringify({ type: "Metadata" })), null);
  assert.equal(
    parseDeepgramLiveMessage(
      JSON.stringify({ type: "Results", channel: { alternatives: [{ transcript: "   " }] } })
    ),
    null
  );
});

test("upsertLiveCaptionSegment and SRT/VTT/TXT exporters produce valid dual subtitle files", () => {
  let list: LiveCaptionSegment[] = [];
  list = upsertLiveCaptionSegment(
    list,
    {
      id: "seg-1",
      startedAtMs: 1200,
      endedAtMs: 3400,
      sourceText: "Good evening everyone",
      translatedText: "Boa noite pessoal",
      isFinal: false,
      isTranslating: true,
      engineLabel: "Deepgram (WS)",
      latencyMs: 190,
    },
    3
  );
  // Upsert same id updates in place
  list = upsertLiveCaptionSegment(
    list,
    {
      id: "seg-1",
      startedAtMs: 1200,
      endedAtMs: 3800,
      sourceText: "Good evening everyone!",
      translatedText: "Boa noite a todos!",
      isFinal: true,
      isTranslating: false,
      engineLabel: "Deepgram (WS)",
      latencyMs: 210,
    },
    3
  );
  assert.equal(list.length, 1);
  assert.equal(list[0].translatedText, "Boa noite a todos!");

  list = upsertLiveCaptionSegment(
    list,
    {
      id: "seg-2",
      startedAtMs: 65000,
      endedAtMs: 68200,
      sourceText: "Let us begin",
      translatedText: "Vamos comecar",
      isFinal: true,
      isTranslating: false,
      engineLabel: "Whisper",
      latencyMs: 320,
    },
    3
  );

  assert.equal(formatTimestampSrt(65432), "00:01:05,432");
  assert.equal(formatTimestampVtt(65432), "00:01:05.432");
  assert.equal(formatTimestampShort(65432), "01:05");

  const srt = exportCaptionsToSrt(list, "dual");
  assert.ok(srt.includes("1\n00:00:01,200 --> 00:00:03,800\nBoa noite a todos!\nGood evening everyone!"));
  assert.ok(srt.includes("2\n00:01:05,000 --> 00:01:08,200\nVamos comecar\nLet us begin"));

  const vtt = exportCaptionsToVtt(list, "translated");
  assert.ok(vtt.startsWith("WEBVTT\n\n00:00:01.200 --> 00:00:03.800\nBoa noite a todos!"));
  assert.ok(!vtt.includes("Good evening everyone!"));

  const txt = exportCaptionsToTxt(list, "dual");
  assert.ok(txt.includes("[00:01] Boa noite a todos! | Good evening everyone!"));
  assert.ok(txt.includes("[01:05] Vamos comecar | Let us begin"));
});
