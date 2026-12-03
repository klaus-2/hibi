/**
 * Dedicated Web Worker for off-main-thread XDXF decompression & XML parsing.
 * Keeps UI interactions at 60 fps when importing large (5–50 MB) .xdxf / .xdxf.dz / .xdxf.zip files.
 */

import { decodeXdxfBytes, parseXdxfEntries } from "./xdxfParser";
import type {
  XdxfCompressionFormat,
  XdxfParseResult,
  XdxfProgressEvent,
} from "./offlineDictTypes";

export interface XdxfWorkerRequest {
  id: number;
  kind: "decode-and-parse" | "parse-xml";
  fileName: string;
  buffer?: ArrayBuffer;
  xmlText?: string;
  compression?: XdxfCompressionFormat;
}

export interface XdxfWorkerProgressResponse {
  id: number;
  kind: "progress";
  progress: XdxfProgressEvent;
}

export interface XdxfWorkerSuccessResponse {
  id: number;
  kind: "result";
  ok: true;
  xmlText: string;
  extractedFileName: string;
  compression: XdxfCompressionFormat;
  result: XdxfParseResult;
}

export interface XdxfWorkerErrorResponse {
  id: number;
  kind: "error";
  ok: false;
  error: string;
}

export type XdxfWorkerResponse =
  | XdxfWorkerProgressResponse
  | XdxfWorkerSuccessResponse
  | XdxfWorkerErrorResponse;

self.onmessage = async (event: MessageEvent<XdxfWorkerRequest>) => {
  const req = event.data;
  const emitProgress = (progress: XdxfProgressEvent) => {
    const msg: XdxfWorkerProgressResponse = {
      id: req.id,
      kind: "progress",
      progress,
    };
    self.postMessage(msg);
  };

  try {
    if (req.kind === "decode-and-parse" && req.buffer) {
      const decoded = await decodeXdxfBytes(new Uint8Array(req.buffer), req.fileName, {
        onProgress: emitProgress,
      });
      const result = parseXdxfEntries(decoded.xmlText, {
        compression: decoded.compression,
        onProgress: emitProgress,
      });
      const resp: XdxfWorkerSuccessResponse = {
        id: req.id,
        kind: "result",
        ok: true,
        xmlText: decoded.xmlText,
        extractedFileName: decoded.extractedFileName,
        compression: decoded.compression,
        result,
      };
      self.postMessage(resp);
      return;
    }

    const xmlText = req.xmlText ?? "";
    const compression = req.compression ?? "none";
    const result = parseXdxfEntries(xmlText, {
      compression,
      onProgress: emitProgress,
    });
    const resp: XdxfWorkerSuccessResponse = {
      id: req.id,
      kind: "result",
      ok: true,
      xmlText,
      extractedFileName: req.fileName,
      compression,
      result,
    };
    self.postMessage(resp);
  } catch (err: unknown) {
    const resp: XdxfWorkerErrorResponse = {
      id: req.id,
      kind: "error",
      ok: false,
      error: err instanceof Error ? err.message : "Failed to parse XDXF dictionary.",
    };
    self.postMessage(resp);
  }
};
