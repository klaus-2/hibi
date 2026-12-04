import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ProtoReader,
  ProtoWriter,
  decodeLensOverlayServerResponse,
  encodeLensOverlayServerRequest,
  lensBoxToNormalizedBbox,
  lensResponseToOcrStructuredResult,
} from "./googleLensProto";

function buildMockLensServerResponseProto(options: {
  errorType?: number;
  contentLanguage?: string;
  lines?: Array<{
    words: Array<{
      plainText: string;
      textSeparator?: string;
      box: { cx: number; cy: number; w: number; h: number; rot?: number; coordType?: number };
    }>;
    box: { cx: number; cy: number; w: number; h: number; rot?: number; coordType?: number };
  }>;
}): Uint8Array {
  const writeGeometry = (
    w: ProtoWriter,
    fieldNum: number,
    b: { cx: number; cy: number; w: number; h: number; rot?: number; coordType?: number }
  ) => {
    w.writeMessageField(fieldNum, (geo) => {
      geo.writeMessageField(1, (box) => {
        box.writeFloatField(1, b.cx);
        box.writeFloatField(2, b.cy);
        box.writeFloatField(3, b.w);
        box.writeFloatField(4, b.h);
        if (b.rot) box.writeFloatField(5, b.rot);
        if (b.coordType) box.writeInt32Field(6, b.coordType);
      });
    });
  };

  const root = new ProtoWriter();
  if (typeof options.errorType === "number") {
    root.writeMessageField(1, (err) => {
      err.writeInt32Field(1, options.errorType ?? 0, true);
    });
  }
  if (options.lines && options.lines.length > 0) {
    root.writeMessageField(2, (objectsResp) => {
      objectsResp.writeMessageField(2, (textMsg) => {
        textMsg.writeMessageField(1, (textLayout) => {
          textLayout.writeMessageField(1, (para) => {
            para.writeInt32Field(1, 1);
            for (const ln of options.lines ?? []) {
              para.writeMessageField(2, (lineMsg) => {
                for (const wd of ln.words) {
                  lineMsg.writeMessageField(1, (wordMsg) => {
                    wordMsg.writeStringField(1, wd.plainText);
                    if (wd.textSeparator) wordMsg.writeStringField(2, wd.textSeparator);
                    writeGeometry(wordMsg, 3, wd.box);
                  });
                }
                writeGeometry(lineMsg, 2, ln.box);
              });
            }
            if (options.contentLanguage) {
              para.writeStringField(5, options.contentLanguage);
            }
          });
        });
        if (options.contentLanguage) {
          textMsg.writeStringField(2, options.contentLanguage);
        }
      });
    });
  }
  return root.finish();
}

describe("Google Lens OCR (Chromium Protobuf Codec)", () => {
  it("encodes a spec-compliant LensOverlayServerRequest binary protobuf", () => {
    const fakePng = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const encoded = encodeLensOverlayServerRequest({
      imageBytes: fakePng,
      imageWidth: 1280,
      imageHeight: 720,
      language: "pt-BR",
      region: "BR",
      timeZone: "America/Sao_Paulo",
      requestUuid: 9876543210123456n,
      analyticsId: new Uint8Array(16).fill(0xab),
      sequenceId: 1,
    });

    assert.ok(encoded.byteLength > 40);

    // Inspect top-level field 1 (objects_request) -> field 1 (request_context) & field 3 (image_data)
    const rootReader = new ProtoReader(encoded);
    const topTag = rootReader.readTag();
    assert.equal(topTag.fieldNumber, 1);
    const objectsBytes = rootReader.readBytes();
    const objReader = new ProtoReader(objectsBytes);
    const seenFields = new Set<number>();
    let foundImgBytesLen = 0;
    let foundWidth = 0;
    let foundHeight = 0;

    while (objReader.hasMore()) {
      const t = objReader.readTag();
      seenFields.add(t.fieldNumber);
      if (t.fieldNumber === 3) {
        const imgReader = new ProtoReader(objReader.readBytes());
        while (imgReader.hasMore()) {
          const itTag = imgReader.readTag();
          if (itTag.fieldNumber === 1) {
            const payloadReader = new ProtoReader(imgReader.readBytes());
            const pt = payloadReader.readTag();
            assert.equal(pt.fieldNumber, 1);
            foundImgBytesLen = payloadReader.readBytes().byteLength;
          } else if (itTag.fieldNumber === 3) {
            const metaReader = new ProtoReader(imgReader.readBytes());
            while (metaReader.hasMore()) {
              const mt = metaReader.readTag();
              if (mt.fieldNumber === 1) foundWidth = metaReader.readInt32();
              else if (mt.fieldNumber === 2) foundHeight = metaReader.readInt32();
              else metaReader.skipField(mt.wireType);
            }
          } else {
            imgReader.skipField(itTag.wireType);
          }
        }
      } else {
        objReader.skipField(t.wireType);
      }
    }

    assert.ok(seenFields.has(1), "objects_request.request_context missing");
    assert.ok(seenFields.has(3), "objects_request.image_data missing");
    assert.equal(foundImgBytesLen, fakePng.byteLength);
    assert.equal(foundWidth, 1280);
    assert.equal(foundHeight, 720);
  });

  it("decodes LensOverlayServerResponse into real pixel-accurate OcrStructuredResult boxes", () => {
    const respBytes = buildMockLensServerResponseProto({
      contentLanguage: "pt",
      lines: [
        {
          box: { cx: 0.35, cy: 0.2, w: 0.5, h: 0.08, coordType: 1 },
          words: [
            {
              plainText: "Hibi",
              textSeparator: " ",
              box: { cx: 0.18, cy: 0.2, w: 0.14, h: 0.08, coordType: 1 },
            },
            {
              plainText: "Lens",
              textSeparator: " ",
              box: { cx: 0.36, cy: 0.2, w: 0.16, h: 0.08, coordType: 1 },
            },
            {
              plainText: "OCR",
              box: { cx: 0.52, cy: 0.2, w: 0.12, h: 0.08, coordType: 1 },
            },
          ],
        },
        {
          // IMAGE pixel-space coordinates (coordType = 2) on a 1000x500 image
          box: { cx: 400, cy: 250, w: 300, h: 40, coordType: 2 },
          words: [
            {
              plainText: "Linha",
              textSeparator: " ",
              box: { cx: 320, cy: 250, w: 120, h: 40, coordType: 2 },
            },
            {
              plainText: "2",
              box: { cx: 480, cy: 250, w: 60, h: 40, coordType: 2 },
            },
          ],
        },
      ],
    });

    const decoded = decodeLensOverlayServerResponse(respBytes);
    assert.equal(decoded.errorType, null);
    assert.equal(decoded.contentLanguage, "pt");
    assert.equal(decoded.text, "Hibi Lens OCR\nLinha 2");

    const structured = lensResponseToOcrStructuredResult(decoded, {
      imageWidth: 1000,
      imageHeight: 500,
      languageCode: "por",
      elapsedMs: 142,
    });

    assert.equal(structured.engineKind, "google-lens");
    assert.equal(structured.geometrySource, "real");
    assert.equal(structured.lines.length, 2);
    assert.equal(structured.lines[0].text, "Hibi Lens OCR");
    assert.equal(structured.lines[0].words.length, 3);
    assert.ok(Math.abs(structured.lines[0].bbox.x - 0.1) < 0.002);
    assert.ok(Math.abs(structured.lines[0].bbox.y - 0.16) < 0.002);

    assert.equal(structured.lines[1].text, "Linha 2");
    assert.ok(Math.abs(structured.lines[1].bbox.x - 0.25) < 0.002);
    assert.ok(Math.abs(structured.lines[1].bbox.y - 0.46) < 0.002);
  });

  it("computes axis-aligned bounding box for rotated boxes and surfaces server errors safely", () => {
    const rotated = lensBoxToNormalizedBbox(
      {
        centerX: 0.5,
        centerY: 0.5,
        width: 0.4,
        height: 0.1,
        rotationZ: Math.PI / 2,
        coordinateType: 1,
      },
      1000,
      1000
    );
    // 90-degree rotation swaps width and height
    assert.ok(Math.abs(rotated.w - 0.1) < 0.002);
    assert.ok(Math.abs(rotated.h - 0.4) < 0.002);

    const errProto = buildMockLensServerResponseProto({ errorType: 2 });
    const decodedErr = decodeLensOverlayServerResponse(errProto);
    assert.equal(decodedErr.errorType, 2);

    // Truncated bytes throw a bounded error cleanly
    assert.throws(() => decodeLensOverlayServerResponse(Uint8Array.from([0x12, 0x7f, 0x01])));
  });
});
