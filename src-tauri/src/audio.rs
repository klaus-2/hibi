use rodio::{Decoder, OutputStream, Sink};
use std::io::Cursor;
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AudioError {
    #[error("Audio thread channel closed")]
    ChannelClosed,
}

enum AudioCmd {
    Play(Vec<u8>),
    Stop,
}

#[derive(Clone)]
pub struct AudioPlayer {
    tx: Sender<AudioCmd>,
    is_playing: Arc<Mutex<bool>>,
}

fn set_flag(flag: &Arc<Mutex<bool>>, value: bool) {
    if let Ok(mut g) = flag.lock() {
        *g = value;
    }
}

impl AudioPlayer {
    pub fn spawn() -> Self {
        let (tx, rx) = mpsc::channel::<AudioCmd>();
        let is_playing = Arc::new(Mutex::new(false));
        let playing_flag = Arc::clone(&is_playing);

        std::thread::Builder::new()
            .name("qt-audio".into())
            .spawn(move || {
                let mut stream_holder: Option<(OutputStream, rodio::OutputStreamHandle)> = None;
                let mut current_sink: Option<Sink> = None;

                loop {
                    match rx.recv_timeout(Duration::from_millis(100)) {
                        Ok(AudioCmd::Stop) => {
                            if let Some(sink) = current_sink.take() {
                                sink.stop();
                            }
                            set_flag(&playing_flag, false);
                        }
                        Ok(AudioCmd::Play(bytes)) => {
                            if let Some(sink) = current_sink.take() {
                                sink.stop();
                            }
                            set_flag(&playing_flag, false);
                            if stream_holder.is_none() {
                                if let Ok((stream, handle)) = OutputStream::try_default() {
                                    stream_holder = Some((stream, handle));
                                }
                            }
                            if let Some((_stream, handle)) = &stream_holder {
                                if let Ok(sink) = Sink::try_new(handle) {
                                    if let Ok(source) = Decoder::new(Cursor::new(bytes)) {
                                        sink.append(source);
                                        set_flag(&playing_flag, true);
                                        current_sink = Some(sink);
                                    }
                                }
                            }
                        }
                        Err(RecvTimeoutError::Timeout) => {
                            let finished = current_sink.as_ref().map(|s| s.empty()).unwrap_or(false);
                            if finished {
                                current_sink = None;
                                set_flag(&playing_flag, false);
                            }
                        }
                        Err(RecvTimeoutError::Disconnected) => break,
                    }
                }
            })
            .expect("spawn audio thread");

        Self { tx, is_playing }
    }

    pub fn play_bytes(&self, bytes: Vec<u8>) -> Result<(), AudioError> {
        self.tx
            .send(AudioCmd::Play(bytes))
            .map_err(|_| AudioError::ChannelClosed)
    }

    pub fn stop(&self) -> Result<(), AudioError> {
        self.tx
            .send(AudioCmd::Stop)
            .map_err(|_| AudioError::ChannelClosed)
    }

    pub fn is_playing(&self) -> bool {
        self.is_playing.lock().map(|g| *g).unwrap_or(false)
    }
}
