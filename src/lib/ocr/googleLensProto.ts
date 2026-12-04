import {
  buildDocumentFromLines,
  clampBbox,
  type NormalizedBbox,
  type OcrStructuredResult,
  type OcrWordBox,
  type RawOcrLineInput,
} from "../ocrWorkspace";

/* -------------------------------------------------------------------------- */
/*  Zero-Dependency Protobuf3 Wire Codec (Bounded & Safe)                     */
/* -------------------------------------------------------------------------- */

const WIRE_VARINT = 0;
const WIRE_FIXED64 = 1;
const WIRE_LENGTH_DELIMITED = 2;
const WIRE_START_GROUP = 3;
const WIRE_END_GROUP = 4;
const WIRE_FIXED32 = 5;

const MAX_PROTO_DEPTH = 16;
const MAX_REPEATED_ITEMS = 5_000;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

export class ProtoWriter {
  private readonly chunks: Uint8Array[] = [];
  private totalLength = 0;

  private pushBytes(bytes: Uint8Array): void {
    this.chunks.push(bytes);
    this.totalLength += bytes.byteLength;
  }

  public writeVarint(value: number | bigint): this {
    let v = typeof value === "bigint" ? BigInt.asUintN(64, value) : BigInt.asUintN(64, BigInt(Math.trunc(value)));
    const out: number[] = [];
    while (v > 0x7fn) {
      out.push(Number((v & 0x7fn) | 0x80n));
      v >>= 7n;
    }
    out.push(Number(v & 0x7fn));
    this.pushBytes(Uint8Array.from(out));
    return this;
  }

  public writeTag(fieldNumber: number, wireType: number): this {
    return this.writeVarint((fieldNumber << 3) | (wireType & 0x07));
  }

  public writeUint64Field(fieldNumber: number, value: bigint): this {
    if (value === 0n) return this;
    this.writeTag(fieldNumber, WIRE_VARINT);
    return this.writeVarint(value);
  }

  public writeInt32Field(fieldNumber: number, value: number, writeZero = false): this {
    const n = Math.trunc(value);
    if (n === 0 && !writeZero) return this;
    this.writeTag(fieldNumber, WIRE_VARINT);
    return this.writeVarint(n);
  }

  public writeFloatField(fieldNumber: number, value: number): this {
    if (!Number.isFinite(value) || value === 0) return this;
    this.writeTag(fieldNumber, WIRE_FIXED32);
    const buf = new ArrayBuffer(4);
    new DataView(buf).setFloat32(0, value, true);
    this.pushBytes(new Uint8Array(buf));
    return this;
  }

  public writeBytesField(fieldNumber: number, bytes: Uint8Array): this {
    if (bytes.byteLength === 0) return this;
    this.writeTag(fieldNumber, WIRE_LENGTH_DELIMITED);
    this.writeVarint(bytes.byteLength);
    this.pushBytes(bytes);
    return this;
  }

  public writeStringField(fieldNumber: number, text: string): this {
    if (!text) return this;
    return this.writeBytesField(fieldNumber, utf8Encoder.encode(text));
  }

  public writeMessageField(fieldNumber: number, build: (sub: ProtoWriter) => void): this {
    const sub = new ProtoWriter();
    build(sub);
    const bytes = sub.finish();
    return this.writeBytesField(fieldNumber, bytes);
  }

  public finish(): Uint8Array {
    const out = new Uint8Array(this.totalLength);
    let offset = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  }
}

export class ProtoReader {
  private readonly view: DataView;
  public pos = 0;
  public readonly end: number;

  constructor(private readonly bytes: Uint8Array, start = 0, end = bytes.byteLength) {
    this.pos = Math.max(0, start);
    this.end = Math.min(bytes.byteLength, end);
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  public hasMore(): boolean {
    return this.pos < this.end;
  }

  public readVarintBigInt(): bigint {
    let result = 0n;
    let shift = 0n;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.end) {
        throw new Error("Protobuf truncado ao ler varint.");
      }
      const byte = this.bytes[this.pos++];
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) {
        return result;
      }
      shift += 7n;
    }
    throw new Error("Invalid protobuf varint (exceeds 64 bits).");
  }

  public readInt32(): number {
    return Number(BigInt.asIntN(32, this.readVarintBigInt()));
  }

  public readTag(): { fieldNumber: number; wireType: number } {
    const tag = Number(this.readVarintBigInt());
    const fieldNumber = tag >>> 3;
    const wireType = tag & 0x07;
    if (fieldNumber <= 0) {
      throw new Error("Invalid protobuf tag (fieldNumber <= 0).");
    }
    return { fieldNumber, wireType };
  }

  public readFloat32(): number {
    if (this.pos + 4 > this.end) {
      throw new Error("Truncated protobuf while reading float32.");
    }
    const val = this.view.getFloat32(this.pos, true);
    this.pos += 4;
    return val;
  }

  public readBytes(): Uint8Array {
    const lenBig = this.readVarintBigInt();
    if (lenBig < 0n || lenBig > BigInt(this.end - this.pos)) {
      throw new Error("Length-delimited field exceeds protobuf buffer bounds.");
    }
    const len = Number(lenBig);
    const slice = this.bytes.subarray(this.pos, this.pos + len);
    this.pos += len;
    return slice;
  }

  public readString(): string {
    return utf8Decoder.decode(this.readBytes());
  }

  public skipField(wireType: number, depth = 0): void {
    if (depth > MAX_PROTO_DEPTH) {
      throw new Error("Maximum protobuf nesting depth exceeded.");
    }
    switch (wireType) {
      case WIRE_VARINT:
        this.readVarintBigInt();
        return;
      case WIRE_FIXED64:
        if (this.pos + 8 > this.end) throw new Error("Truncated protobuf while skipping fixed64.");
        this.pos += 8;
        return;
      case WIRE_LENGTH_DELIMITED:
        this.readBytes();
        return;
      case WIRE_FIXED32:
        if (this.pos + 4 > this.end) throw new Error("Truncated protobuf while skipping fixed32.");
        this.pos += 4;
        return;
      case WIRE_START_GROUP: {
        while (this.hasMore()) {
          const inner = this.readTag();
          if (inner.wireType === WIRE_END_GROUP) return;
          this.skipField(inner.wireType, depth + 1);
        }
        throw new Error("Unclosed protobuf group.");
      }
      case WIRE_END_GROUP:
        return;
      default:
        throw new Error(`Unknown protobuf wire type: ${wireType}`);
    }
  }
}

/* -------------------------------------------------------------------------- */
/*  Chromium third_party/lens_server_proto Message Definitions                */
/* -------------------------------------------------------------------------- */

export interface LensOverlayRequestInput {
  imageBytes: Uint8Array;
  imageWidth: number;
  imageHeight: number;
  language?: string;
  region?: string;
  timeZone?: string;
  requestUuid?: bigint;
  analyticsId?: Uint8Array;
  sequenceId?: number;
}

export interface LensCenterRotatedBox {
  centerX: number;
  centerY: number;
  width: number;
  height: number;
  rotationZ: number;
  /** 0=UNSPECIFIED, 1=NORMALIZED, 2=IMAGE */
  coordinateType: number;
}

export interface LensWordProto {
  plainText: string;
  textSeparator: string;
  box: LensCenterRotatedBox | null;
  formulaLatex: string;
}

export interface LensLineProto {
  words: LensWordProto[];
  box: LensCenterRotatedBox | null;
}

export interface LensParagraphProto {
  paragraphId: number;
  lines: LensLineProto[];
  box: LensCenterRotatedBox | null;
  contentLanguage: string;
}

export interface LensOverlayDecodedResponse {
  errorType: number | null;
  contentLanguage: string;
  paragraphs: LensParagraphProto[];
  text: string;
}

function generateRandomUuid64(): bigint {
  const buf = new Uint8Array(8);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < 8; i++) {
      buf[i] = Math.floor(Math.random() * 256);
    }
  }
  const view = new DataView(buf.buffer);
  const raw = view.getBigUint64(0, false);
  return raw === 0n ? 1n : raw;
}

function generateRandomAnalyticsId(): Uint8Array {
  const buf = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < 16; i++) {
      buf[i] = Math.floor(Math.random() * 256);
    }
  }
  return buf;
}

/**
 * Encodes a binary Chromium `lens.LensOverlayServerRequest` protobuf payload
 * targeting `lensfrontend-pa.googleapis.com/v1/crupload`.
 *
 * Schema mirrors `chromium/src/third_party/lens_server_proto/`:
 *   LensOverlayServerRequest {
 *     1: LensOverlayObjectsRequest objects_request {
 *       1: LensOverlayRequestContext request_context {
 *         3: LensOverlayRequestId request_id { 1: uuid, 2: sequence_id, 3: image_sequence_id, 4: analytics_id }
 *         4: LensOverlayClientContext client_context {
 *           1: platform (3 = PLATFORM_WEB)
 *           2: surface (4 = SURFACE_CHROMIUM)
 *           4: locale_context { 1: language, 2: region, 3: time_zone }
 *           6: app_id ("com.google.chrome")
 *           17: client_filters { 1: filter { 1: filter_type (0 = AUTO_FILTER) } }
 *           20: rendering_context { 1: rendering_environment (1 = RENDERING_ENV_LENS_OVERLAY) }
 *         }
 *       }
 *       3: ImageData image_data {
 *         1: ImagePayload payload { 1: image_bytes }
 *         3: ImageMetadata image_metadata { 1: width, 2: height }
 *       }
 *     }
 *   }
 */
export function encodeLensOverlayServerRequest(input: LensOverlayRequestInput): Uint8Array {
  const uuid = input.requestUuid ?? generateRandomUuid64();
  const analyticsId =
    input.analyticsId && input.analyticsId.byteLength > 0
      ? input.analyticsId
      : generateRandomAnalyticsId();
  const seq = Math.max(1, Math.trunc(input.sequenceId ?? 1));
  const width = Math.max(1, Math.trunc(input.imageWidth));
  const height = Math.max(1, Math.trunc(input.imageHeight));
  const language = (input.language || "en-US").trim();
  const region = (input.region || "US").trim();
  const timeZone = (input.timeZone || "UTC").trim();

  const root = new ProtoWriter();
  root.writeMessageField(1, (objectsReq) => {
    // field 1: request_context
    objectsReq.writeMessageField(1, (reqCtx) => {
      // field 3: request_id
      reqCtx.writeMessageField(3, (reqId) => {
        reqId.writeUint64Field(1, uuid);
        reqId.writeInt32Field(2, seq);
        reqId.writeInt32Field(3, seq);
        reqId.writeBytesField(4, analyticsId);
      });
      // field 4: client_context
      reqCtx.writeMessageField(4, (clientCtx) => {
        clientCtx.writeInt32Field(1, 3); // PLATFORM_WEB
        clientCtx.writeInt32Field(2, 4); // SURFACE_CHROMIUM
        clientCtx.writeMessageField(4, (locale) => {
          locale.writeStringField(1, language);
          locale.writeStringField(2, region);
          locale.writeStringField(3, timeZone);
        });
        clientCtx.writeStringField(6, "com.google.chrome");
        clientCtx.writeMessageField(17, (filters) => {
          filters.writeMessageField(1, (filter) => {
            filter.writeInt32Field(1, 0, true); // AUTO_FILTER
          });
        });
        clientCtx.writeMessageField(20, (rendering) => {
          rendering.writeInt32Field(1, 1); // RENDERING_ENV_LENS_OVERLAY
        });
      });
    });

    // field 3: image_data
    objectsReq.writeMessageField(3, (imageData) => {
      imageData.writeMessageField(1, (payload) => {
        payload.writeBytesField(1, input.imageBytes);
      });
      imageData.writeMessageField(3, (meta) => {
        meta.writeInt32Field(1, width);
        meta.writeInt32Field(2, height);
      });
    });
  });

  return root.finish();
}

function decodeCenterRotatedBox(bytes: Uint8Array, depth: number): LensCenterRotatedBox {
  const reader = new ProtoReader(bytes);
  const box: LensCenterRotatedBox = {
    centerX: 0,
    centerY: 0,
    width: 0,
    height: 0,
    rotationZ: 0,
    coordinateType: 1, // NORMALIZED default
  };
  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    if (fieldNumber === 1 && wireType === WIRE_FIXED32) {
      box.centerX = reader.readFloat32();
    } else if (fieldNumber === 2 && wireType === WIRE_FIXED32) {
      box.centerY = reader.readFloat32();
    } else if (fieldNumber === 3 && wireType === WIRE_FIXED32) {
      box.width = reader.readFloat32();
    } else if (fieldNumber === 4 && wireType === WIRE_FIXED32) {
      box.height = reader.readFloat32();
    } else if (fieldNumber === 5 && wireType === WIRE_FIXED32) {
      box.rotationZ = reader.readFloat32();
    } else if (fieldNumber === 6 && wireType === WIRE_VARINT) {
      box.coordinateType = reader.readInt32();
    } else {
      reader.skipField(wireType, depth + 1);
    }
  }
  return box;
}

function decodeGeometry(bytes: Uint8Array, depth: number): LensCenterRotatedBox | null {
  if (depth > MAX_PROTO_DEPTH) return null;
  const reader = new ProtoReader(bytes);
  let box: LensCenterRotatedBox | null = null;
  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    if (fieldNumber === 1 && wireType === WIRE_LENGTH_DELIMITED) {
      box = decodeCenterRotatedBox(reader.readBytes(), depth + 1);
    } else {
      reader.skipField(wireType, depth + 1);
    }
  }
  return box;
}

function decodeWord(bytes: Uint8Array, depth: number): LensWordProto {
  const reader = new ProtoReader(bytes);
  const word: LensWordProto = {
    plainText: "",
    textSeparator: "",
    box: null,
    formulaLatex: "",
  };
  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    if (fieldNumber === 1 && wireType === WIRE_LENGTH_DELIMITED) {
      word.plainText = reader.readString();
    } else if (fieldNumber === 2 && wireType === WIRE_LENGTH_DELIMITED) {
      word.textSeparator = reader.readString();
    } else if (fieldNumber === 3 && wireType === WIRE_LENGTH_DELIMITED) {
      word.box = decodeGeometry(reader.readBytes(), depth + 1);
    } else if (fieldNumber === 5 && wireType === WIRE_LENGTH_DELIMITED) {
      // FormulaMetadata { 1: latex }
      const sub = new ProtoReader(reader.readBytes());
      while (sub.hasMore()) {
        const inner = sub.readTag();
        if (inner.fieldNumber === 1 && inner.wireType === WIRE_LENGTH_DELIMITED) {
          word.formulaLatex = sub.readString();
        } else {
          sub.skipField(inner.wireType, depth + 2);
        }
      }
    } else {
      reader.skipField(wireType, depth + 1);
    }
  }
  return word;
}

function decodeLine(bytes: Uint8Array, depth: number): LensLineProto {
  const reader = new ProtoReader(bytes);
  const line: LensLineProto = { words: [], box: null };
  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    if (fieldNumber === 1 && wireType === WIRE_LENGTH_DELIMITED) {
      if (line.words.length < MAX_REPEATED_ITEMS) {
        line.words.push(decodeWord(reader.readBytes(), depth + 1));
      } else {
        reader.skipField(wireType, depth + 1);
      }
    } else if (fieldNumber === 2 && wireType === WIRE_LENGTH_DELIMITED) {
      line.box = decodeGeometry(reader.readBytes(), depth + 1);
    } else {
      reader.skipField(wireType, depth + 1);
    }
  }
  return line;
}

function decodeParagraph(bytes: Uint8Array, depth: number): LensParagraphProto {
  const reader = new ProtoReader(bytes);
  const para: LensParagraphProto = {
    paragraphId: 0,
    lines: [],
    box: null,
    contentLanguage: "",
  };
  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    if (fieldNumber === 1 && wireType === WIRE_VARINT) {
      para.paragraphId = reader.readInt32();
    } else if (fieldNumber === 2 && wireType === WIRE_LENGTH_DELIMITED) {
      if (para.lines.length < MAX_REPEATED_ITEMS) {
        para.lines.push(decodeLine(reader.readBytes(), depth + 1));
      } else {
        reader.skipField(wireType, depth + 1);
      }
    } else if (fieldNumber === 3 && wireType === WIRE_LENGTH_DELIMITED) {
      para.box = decodeGeometry(reader.readBytes(), depth + 1);
    } else if (fieldNumber === 5 && wireType === WIRE_LENGTH_DELIMITED) {
      para.contentLanguage = reader.readString();
    } else {
      reader.skipField(wireType, depth + 1);
    }
  }
  return para;
}

function decodeTextLayout(bytes: Uint8Array, depth: number): LensParagraphProto[] {
  const reader = new ProtoReader(bytes);
  const paragraphs: LensParagraphProto[] = [];
  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    if (fieldNumber === 1 && wireType === WIRE_LENGTH_DELIMITED) {
      if (paragraphs.length < MAX_REPEATED_ITEMS) {
        paragraphs.push(decodeParagraph(reader.readBytes(), depth + 1));
      } else {
        reader.skipField(wireType, depth + 1);
      }
    } else {
      reader.skipField(wireType, depth + 1);
    }
  }
  return paragraphs;
}

function decodeTextMessage(
  bytes: Uint8Array,
  depth: number
): { contentLanguage: string; paragraphs: LensParagraphProto[] } {
  const reader = new ProtoReader(bytes);
  let contentLanguage = "";
  let paragraphs: LensParagraphProto[] = [];
  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    if (fieldNumber === 1 && wireType === WIRE_LENGTH_DELIMITED) {
      paragraphs = decodeTextLayout(reader.readBytes(), depth + 1);
    } else if (fieldNumber === 2 && wireType === WIRE_LENGTH_DELIMITED) {
      contentLanguage = reader.readString();
    } else {
      reader.skipField(wireType, depth + 1);
    }
  }
  return { contentLanguage, paragraphs };
}

function joinWordsToLineText(words: LensWordProto[]): string {
  let out = "";
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const token = w.plainText || w.formulaLatex;
    if (!token) continue;
    out += token;
    if (i < words.length - 1) {
      out += w.textSeparator !== "" ? w.textSeparator : "";
    }
  }
  return out.trim();
}

/**
 * Decodes a binary Chromium `lens.LensOverlayServerResponse` payload into
 * structured paragraphs, lines, words, and bounding boxes.
 */
export function decodeLensOverlayServerResponse(bytes: Uint8Array): LensOverlayDecodedResponse {
  const reader = new ProtoReader(bytes);
  let errorType: number | null = null;
  let contentLanguage = "";
  let paragraphs: LensParagraphProto[] = [];

  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    if (fieldNumber === 1 && wireType === WIRE_LENGTH_DELIMITED) {
      // LensOverlayServerError { 1: error_type }
      const errReader = new ProtoReader(reader.readBytes());
      while (errReader.hasMore()) {
        const inner = errReader.readTag();
        if (inner.fieldNumber === 1 && inner.wireType === WIRE_VARINT) {
          errorType = errReader.readInt32();
        } else {
          errReader.skipField(inner.wireType, 2);
        }
      }
    } else if (fieldNumber === 2 && wireType === WIRE_LENGTH_DELIMITED) {
      // LensOverlayObjectsResponse { 2: Text text }
      const objReader = new ProtoReader(reader.readBytes());
      while (objReader.hasMore()) {
        const inner = objReader.readTag();
        if (inner.fieldNumber === 2 && inner.wireType === WIRE_LENGTH_DELIMITED) {
          const decoded = decodeTextMessage(objReader.readBytes(), 2);
          contentLanguage = decoded.contentLanguage || contentLanguage;
          paragraphs = decoded.paragraphs;
        } else {
          objReader.skipField(inner.wireType, 2);
        }
      }
    } else {
      reader.skipField(wireType, 1);
    }
  }

  const allLineTexts: string[] = [];
  for (const p of paragraphs) {
    for (const ln of p.lines) {
      const txt = joinWordsToLineText(ln.words);
      if (txt) allLineTexts.push(txt);
    }
  }

  return {
    errorType,
    contentLanguage,
    paragraphs,
    text: allLineTexts.join("\n"),
  };
}

/**
 * Converts a Chromium Lens `CenterRotatedBox` (either NORMALIZED or IMAGE coordinate space,
 * with optional clockwise rotation in radians) into an axis-aligned normalized `[0..1]` box.
 */
export function lensBoxToNormalizedBbox(
  box: LensCenterRotatedBox,
  imageWidth: number,
  imageHeight: number
): NormalizedBbox {
  const imgW = Math.max(1, imageWidth);
  const imgH = Math.max(1, imageHeight);
  const isImageSpace = box.coordinateType === 2;

  const cx = isImageSpace ? box.centerX / imgW : box.centerX;
  const cy = isImageSpace ? box.centerY / imgH : box.centerY;
  let w = isImageSpace ? box.width / imgW : box.width;
  let h = isImageSpace ? box.height / imgH : box.height;

  if (Math.abs(box.rotationZ) > 0.01) {
    const cosA = Math.abs(Math.cos(box.rotationZ));
    const sinA = Math.abs(Math.sin(box.rotationZ));
    const aabbW = w * cosA + h * sinA;
    const aabbH = w * sinA + h * cosA;
    w = aabbW;
    h = aabbH;
  }

  return clampBbox({
    x: cx - w / 2,
    y: cy - h / 2,
    w,
    h,
  });
}

function unionNormalizedBoxes(boxes: NormalizedBbox[]): NormalizedBbox | null {
  if (boxes.length === 0) return null;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = 0;
  let maxY = 0;
  for (const b of boxes) {
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w);
    maxY = Math.max(maxY, b.y + b.h);
  }
  return clampBbox({
    x: minX,
    y: minY,
    w: Math.max(0.005, maxX - minX),
    h: Math.max(0.005, maxY - minY),
  });
}

/**
 * Converts a decoded Chromium Lens Overlay protobuf response into the app's
 * canonical `OcrStructuredResult` with real per-line and per-word bounding boxes.
 */
export function lensResponseToOcrStructuredResult(
  decoded: LensOverlayDecodedResponse,
  meta: {
    imageWidth: number;
    imageHeight: number;
    languageCode: string;
    elapsedMs: number;
    providerId?: string;
    providerLabel?: string;
  }
): OcrStructuredResult {
  const rawLines: RawOcrLineInput[] = [];
  let lineCounter = 0;

  for (const para of decoded.paragraphs) {
    for (const ln of para.lines) {
      const lineText = joinWordsToLineText(ln.words);
      if (!lineText) continue;

      const words: OcrWordBox[] = [];
      for (let wi = 0; wi < ln.words.length; wi++) {
        const wd = ln.words[wi];
        const wordText = (wd.plainText || wd.formulaLatex).trim();
        if (!wordText || !wd.box) continue;
        words.push({
          id: `lens-w-${lineCounter}-${wi}`,
          text: wordText,
          bbox: lensBoxToNormalizedBbox(wd.box, meta.imageWidth, meta.imageHeight),
          confidence: 0.96,
        });
      }

      const lineBbox = ln.box
        ? lensBoxToNormalizedBbox(ln.box, meta.imageWidth, meta.imageHeight)
        : unionNormalizedBoxes(words.map((w) => w.bbox)) ??
          (para.box ? lensBoxToNormalizedBbox(para.box, meta.imageWidth, meta.imageHeight) : null);

      if (!lineBbox) continue;
      lineCounter += 1;
      rawLines.push({
        id: `lens-line-${lineCounter}`,
        text: lineText,
        bbox: lineBbox,
        confidence: 0.96,
        words,
      });
    }
  }

  const built = buildDocumentFromLines(rawLines);

  return {
    text: built.text,
    lines: built.lines,
    providerId: meta.providerId ?? "google-lens",
    providerLabel: meta.providerLabel ?? "Google Lens (Chromium Proto)",
    languageCode: decoded.contentLanguage || meta.languageCode || "auto",
    imageWidth: Math.max(1, Math.trunc(meta.imageWidth)),
    imageHeight: Math.max(1, Math.trunc(meta.imageHeight)),
    elapsedMs: Math.max(1, Math.round(meta.elapsedMs)),
    engineKind: "google-lens",
    geometrySource: "real",
  };
}
