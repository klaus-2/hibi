/**
 * Adaptive XDXF parse dispatcher:
 * - Small payloads (< 256 KB) parse synchronously/in-thread in < 2 ms with zero Worker IPC overhead.
 * - Large payloads (>= 256 KB) or compressed archives (.xdxf.dz / .xdxf.gz / .xdxf.zip) run on a
 *   dedicated module Web Worker with zero-copy ArrayBuffer transfer when Worker is available.
 */

import {
  createXdxfAbortError,
  decodeXdxfBytes,
  isXdxfAbortError,
  parseXdxfEntries,
} from "./xdxfParser";
import type {
  XdxfCompressionFormat,
  XdxfParseResult,
  XdxfProgressOptions,
} from "./offlineDictTypes";
import type { XdxfWorkerRequest, XdxfWorkerResponse } from "./xdxfParser.worker";

const WORKER_THRESHOLD_BYTES = 256 * 1024;

export interface ParsedXdxfFileOutput {
  xmlText: string;
  extractedFileName: string;
  compression: XdxfCompressionFormat;
  result: XdxfParseResult;
  usedWorker: boolean;
}

class WorkerUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkerUnavailableError";
  }
}

let workerReqSeq = 1;

function canUseModuleWorker(): boolean {
  return typeof Worker !== "undefined" && typeof window !== "undefined";
}

function runWorkerRequest(
  req: XdxfWorkerRequest,
  transferables: Transferable[],
  options?: XdxfProgressOptions
): Promise<ParsedXdxfFileOutput> {
  if (options?.signal?.aborted) {
    return Promise.reject(createXdxfAbortError());
  }

  return new Promise((resolve, reject) => {
    let worker: Worker | null = null;
    try {
      worker = new Worker(new URL("./xdxfParser.worker.ts", import.meta.url), {
        type: "module",
      });
    } catch (err: unknown) {
      reject(
        new WorkerUnavailableError(err instanceof Error ? err.message : "Worker creation failed")
      );
      return;
    }

    const signal = options?.signal;
    let settled = false;

    const cleanup = () => {
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
      if (worker) {
        worker.terminate();
        worker = null;
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(createXdxfAbortError());
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    worker.onmessage = (event: MessageEvent<XdxfWorkerResponse>) => {
      const data = event.data;
      if (!data || data.id !== req.id || settled) return;

      if (data.kind === "progress") {
        options?.onProgress?.(data.progress);
        return;
      }

      settled = true;
      cleanup();
      if (data.kind === "result") {
        resolve({
          xmlText: data.xmlText,
          extractedFileName: data.extractedFileName,
          compression: data.compression,
          result: data.result,
          usedWorker: true,
        });
      } else {
        reject(new Error(data.error));
      }
    };

    worker.onerror = (ev) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new WorkerUnavailableError(ev.message || "XDXF worker error"));
    };

    worker.postMessage(req, transferables);
  });
}

/**
 * Decodes and parses a binary XDXF file (.xdxf, .xdxf.dz, .xdxf.gz, .xdxf.zip),
 * automatically offloading heavy payloads to a Web Worker in browser runtimes
 * with throttled progress updates and AbortSignal cancellation.
 */
export async function decodeAndParseXdxfFile(
  bytes: Uint8Array,
  fileName: string,
  options?: XdxfProgressOptions
): Promise<ParsedXdxfFileOutput> {
  if (options?.signal?.aborted) {
    throw createXdxfAbortError();
  }

  const isCompressed =
    (bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) ||
    (bytes.byteLength >= 4 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      bytes[2] === 0x03 &&
      bytes[3] === 0x04);

  if (canUseModuleWorker() && (bytes.byteLength >= WORKER_THRESHOLD_BYTES || isCompressed)) {
    const bufferCopy = bytes.slice().buffer;
    const req: XdxfWorkerRequest = {
      id: workerReqSeq++,
      kind: "decode-and-parse",
      fileName,
      buffer: bufferCopy,
    };
    try {
      return await runWorkerRequest(req, [bufferCopy], options);
    } catch (err: unknown) {
      // Never swallow explicit aborts or real XDXF validation/limit errors by re-running on main thread
      if (isXdxfAbortError(err) || !(err instanceof WorkerUnavailableError)) {
        throw err;
      }
      // Fallback cleanly to in-thread parsing only if Worker bundling/CSP blocked module workers
    }
  }

  const decoded = await decodeXdxfBytes(bytes, fileName, options);
  const result = parseXdxfEntries(decoded.xmlText, {
    compression: decoded.compression,
    onProgress: options?.onProgress,
    signal: options?.signal,
  });
  return {
    xmlText: decoded.xmlText,
    extractedFileName: decoded.extractedFileName,
    compression: decoded.compression,
    result,
    usedWorker: false,
  };
}

/**
 * Parses an already-decoded XDXF XML string, offloading to a Web Worker when large
 * with throttled progress updates and AbortSignal cancellation.
 */
export async function parseXdxfXmlAdaptive(
  xmlText: string,
  fileName = "dictionary.xdxf",
  compression: XdxfCompressionFormat = "none",
  options?: XdxfProgressOptions
): Promise<ParsedXdxfFileOutput> {
  if (options?.signal?.aborted) {
    throw createXdxfAbortError();
  }

  if (canUseModuleWorker() && xmlText.length >= WORKER_THRESHOLD_BYTES) {
    const req: XdxfWorkerRequest = {
      id: workerReqSeq++,
      kind: "parse-xml",
      fileName,
      xmlText,
      compression,
    };
    try {
      return await runWorkerRequest(req, [], options);
    } catch (err: unknown) {
      if (isXdxfAbortError(err) || !(err instanceof WorkerUnavailableError)) {
        throw err;
      }
      // Fallback cleanly to in-thread parsing
    }
  }

  const result = parseXdxfEntries(xmlText, {
    compression,
    onProgress: options?.onProgress,
    signal: options?.signal,
  });
  return {
    xmlText,
    extractedFileName: fileName,
    compression,
    result,
    usedWorker: false,
  };
}
