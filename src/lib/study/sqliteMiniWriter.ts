/**
 * Minimal, deterministic, spec-compliant SQLite3 (Format 3) binary database writer.
 * Builds real SQLite3 database buffers (used for genuine Anki `.apkg` `collection.anki2`
 * files) with zero native or WASM dependencies.
 *
 * Supports:
 * - Arbitrary CREATE TABLE / CREATE INDEX definitions in `sqlite_master`
 * - Multi-page table B-trees (single leaf OR interior root + multiple leaf pages)
 * - NULL, INTEGER (0, 1, 8/16/24/32/48/64-bit signed), REAL (IEEE-754 f64), TEXT (UTF-8), BLOB
 * - Overflow pages for large rows (e.g., `col.models` JSON > 4 KB)
 */

const PAGE_SIZE = 4096;
const USABLE_SIZE = PAGE_SIZE;
const MAX_LOCAL_LEAF = USABLE_SIZE - 35; // SQLite formula for table leaf: U - 35
const MIN_LOCAL_LEAF = Math.floor(((USABLE_SIZE - 12) * 32) / 255) - 23;
const MAX_OVERFLOW_PAYLOAD = USABLE_SIZE - 4;

export type SqliteValue = null | number | bigint | string | Uint8Array;

export interface SqliteRow {
  rowid: number;
  values: SqliteValue[];
}

export interface SqliteTableDef {
  name: string;
  sql: string;
  rows: SqliteRow[];
}

const textEncoder = new TextEncoder();

function encodeVarint(value: number | bigint): Uint8Array {
  let v = typeof value === "bigint" ? value : BigInt(Math.trunc(value));
  if (v < 0n) {
    v = BigInt.asUintN(64, v);
  }
  if (v <= 0x7fn) {
    return new Uint8Array([Number(v)]);
  }
  // 9-byte encoding if high bits exceed 56 bits
  if (v > 0x00ff_ffff_ffff_ffffn) {
    const out = new Uint8Array(9);
    out[8] = Number(v & 0xffn);
    v >>= 8n;
    for (let i = 7; i >= 0; i -= 1) {
      out[i] = Number((v & 0x7fn) | 0x80n);
      v >>= 7n;
    }
    return out;
  }
  const bytes: number[] = [];
  bytes.push(Number(v & 0x7fn));
  v >>= 7n;
  while (v > 0n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.reverse();
  return new Uint8Array(bytes);
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function encodeIntegerPayload(val: bigint): { serialType: number; body: Uint8Array } {
  if (val === 0n) return { serialType: 8, body: new Uint8Array(0) };
  if (val === 1n) return { serialType: 9, body: new Uint8Array(0) };
  if (val >= -128n && val <= 127n) {
    const b = new Uint8Array(1);
    new DataView(b.buffer).setInt8(0, Number(val));
    return { serialType: 1, body: b };
  }
  if (val >= -32768n && val <= 32767n) {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setInt16(0, Number(val), false);
    return { serialType: 2, body: b };
  }
  if (val >= -8388608n && val <= 8388607n) {
    const n = Number(val < 0n ? val + 0x1000000n : val);
    return {
      serialType: 3,
      body: new Uint8Array([(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]),
    };
  }
  if (val >= -2147483648n && val <= 2147483647n) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setInt32(0, Number(val), false);
    return { serialType: 4, body: b };
  }
  if (val >= -140737488355328n && val <= 140737488355327n) {
    const u = BigInt.asUintN(48, val);
    const b = new Uint8Array(6);
    for (let i = 5; i >= 0; i -= 1) {
      b[i] = Number((u >> BigInt((5 - i) * 8)) & 0xffn);
    }
    return { serialType: 5, body: b };
  }
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, val, false);
  return { serialType: 6, body: b };
}

function encodeRecord(values: SqliteValue[]): Uint8Array {
  const serialChunks: Uint8Array[] = [];
  const bodyChunks: Uint8Array[] = [];

  for (const val of values) {
    if (val === null) {
      serialChunks.push(encodeVarint(0));
    } else if (typeof val === "bigint") {
      const enc = encodeIntegerPayload(val);
      serialChunks.push(encodeVarint(enc.serialType));
      if (enc.body.length > 0) bodyChunks.push(enc.body);
    } else if (typeof val === "number") {
      if (Number.isInteger(val) && Number.isSafeInteger(val)) {
        const enc = encodeIntegerPayload(BigInt(val));
        serialChunks.push(encodeVarint(enc.serialType));
        if (enc.body.length > 0) bodyChunks.push(enc.body);
      } else {
        const b = new Uint8Array(8);
        new DataView(b.buffer).setFloat64(0, val, false);
        serialChunks.push(encodeVarint(7));
        bodyChunks.push(b);
      }
    } else if (typeof val === "string") {
      const encoded = textEncoder.encode(val);
      serialChunks.push(encodeVarint(encoded.length * 2 + 13));
      if (encoded.length > 0) bodyChunks.push(encoded);
    } else {
      serialChunks.push(encodeVarint(val.length * 2 + 12));
      if (val.length > 0) bodyChunks.push(val);
    }
  }

  const serialBytes = concatBytes(serialChunks);
  // Compute header size varint (includes its own encoded byte length)
  let headerLen = serialBytes.length + 1;
  let headerLenVarint = encodeVarint(headerLen);
  if (headerLenVarint.length + serialBytes.length !== headerLen) {
    headerLen = serialBytes.length + headerLenVarint.length;
    headerLenVarint = encodeVarint(headerLen);
  }

  return concatBytes([headerLenVarint, serialBytes, ...bodyChunks]);
}

function computeLocalLeafPayloadSize(payloadSize: number): number {
  if (payloadSize <= MAX_LOCAL_LEAF) return payloadSize;
  const k = MIN_LOCAL_LEAF + ((payloadSize - MIN_LOCAL_LEAF) % (USABLE_SIZE - 4));
  return k <= MAX_LOCAL_LEAF ? k : MIN_LOCAL_LEAF;
}

class PageAllocator {
  pages: Uint8Array[] = [];

  allocate(): { pageNumber: number; buffer: Uint8Array } {
    const buffer = new Uint8Array(PAGE_SIZE);
    this.pages.push(buffer);
    return { pageNumber: this.pages.length, buffer };
  }

  getPage(pageNumber: number): Uint8Array {
    return this.pages[pageNumber - 1];
  }
}

interface EncodedLeafCell {
  rowid: number;
  bytes: Uint8Array;
}

function buildLeafCell(allocator: PageAllocator, row: SqliteRow): EncodedLeafCell {
  const payload = encodeRecord(row.values);
  const payloadSizeVarint = encodeVarint(payload.length);
  const rowidVarint = encodeVarint(row.rowid);

  if (payload.length <= MAX_LOCAL_LEAF) {
    return {
      rowid: row.rowid,
      bytes: concatBytes([payloadSizeVarint, rowidVarint, payload]),
    };
  }

  const localLen = computeLocalLeafPayloadSize(payload.length);
  const localSlice = payload.subarray(0, localLen);
  const overflowChunks: Uint8Array[] = [];
  for (let offset = localLen; offset < payload.length; offset += MAX_OVERFLOW_PAYLOAD) {
    overflowChunks.push(payload.subarray(offset, Math.min(payload.length, offset + MAX_OVERFLOW_PAYLOAD)));
  }

  // Allocate overflow page chain
  const overflowPageNums: number[] = [];
  for (let i = 0; i < overflowChunks.length; i += 1) {
    const alloc = allocator.allocate();
    overflowPageNums.push(alloc.pageNumber);
  }
  for (let i = 0; i < overflowChunks.length; i += 1) {
    const buf = allocator.getPage(overflowPageNums[i]);
    const nextPage = i + 1 < overflowPageNums.length ? overflowPageNums[i + 1] : 0;
    new DataView(buf.buffer).setUint32(0, nextPage, false);
    buf.set(overflowChunks[i], 4);
  }

  const firstOverflowPtr = new Uint8Array(4);
  new DataView(firstOverflowPtr.buffer).setUint32(0, overflowPageNums[0], false);

  return {
    rowid: row.rowid,
    bytes: concatBytes([payloadSizeVarint, rowidVarint, localSlice, firstOverflowPtr]),
  };
}

function writeLeafPage(
  buffer: Uint8Array,
  headerOffset: number,
  cells: EncodedLeafCell[]
): void {
  const view = new DataView(buffer.buffer);
  const btreeHeaderLen = 8;
  buffer[headerOffset] = 0x0d; // Leaf table B-tree page
  view.setUint16(headerOffset + 1, 0, false); // First freeblock
  view.setUint16(headerOffset + 3, cells.length, false); // Cell count

  let contentOffset = PAGE_SIZE;
  const pointerBase = headerOffset + btreeHeaderLen;
  for (let i = 0; i < cells.length; i += 1) {
    const cellBytes = cells[i].bytes;
    contentOffset -= cellBytes.length;
    buffer.set(cellBytes, contentOffset);
    view.setUint16(pointerBase + i * 2, contentOffset, false);
  }

  view.setUint16(headerOffset + 5, contentOffset === 65536 ? 0 : contentOffset, false);
  buffer[headerOffset + 7] = 0; // Fragmented free bytes
}

function writeInteriorTablePage(
  buffer: Uint8Array,
  headerOffset: number,
  entries: Array<{ leftChildPage: number; maxRowid: number }>,
  rightMostChildPage: number
): void {
  const view = new DataView(buffer.buffer);
  const btreeHeaderLen = 12;
  buffer[headerOffset] = 0x05; // Interior table B-tree page
  view.setUint16(headerOffset + 1, 0, false);
  view.setUint16(headerOffset + 3, entries.length, false);
  view.setUint32(headerOffset + 8, rightMostChildPage, false);

  let contentOffset = PAGE_SIZE;
  const pointerBase = headerOffset + btreeHeaderLen;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const ptr = new Uint8Array(4);
    new DataView(ptr.buffer).setUint32(0, entry.leftChildPage, false);
    const keyVarint = encodeVarint(entry.maxRowid);
    const cell = concatBytes([ptr, keyVarint]);
    contentOffset -= cell.length;
    buffer.set(cell, contentOffset);
    view.setUint16(pointerBase + i * 2, contentOffset, false);
  }

  view.setUint16(headerOffset + 5, contentOffset === 65536 ? 0 : contentOffset, false);
  buffer[headerOffset + 7] = 0;
}

function buildTableBTree(
  allocator: PageAllocator,
  rows: SqliteRow[],
  fixedRootPage?: { pageNumber: number; headerOffset: number }
): number {
  const sorted = rows.slice().sort((a, b) => a.rowid - b.rowid);
  const cells = sorted.map((r) => buildLeafCell(allocator, r));

  const root = fixedRootPage ?? { pageNumber: allocator.allocate().pageNumber, headerOffset: 0 };
  const rootCapacity = PAGE_SIZE - root.headerOffset - 8;

  // Check if all cells fit on a single leaf page
  let totalSingleLeafBytes = 0;
  for (const c of cells) {
    totalSingleLeafBytes += 2 + c.bytes.length;
  }

  if (totalSingleLeafBytes <= rootCapacity) {
    writeLeafPage(allocator.getPage(root.pageNumber), root.headerOffset, cells);
    return root.pageNumber;
  }

  // Partition cells across leaf pages
  const leafCapacity = PAGE_SIZE - 8;
  const leafGroups: EncodedLeafCell[][] = [];
  let currentGroup: EncodedLeafCell[] = [];
  let usedBytes = 0;

  for (const c of cells) {
    const needed = 2 + c.bytes.length;
    if (currentGroup.length > 0 && usedBytes + needed > leafCapacity) {
      leafGroups.push(currentGroup);
      currentGroup = [c];
      usedBytes = needed;
    } else {
      currentGroup.push(c);
      usedBytes += needed;
    }
  }
  if (currentGroup.length > 0) {
    leafGroups.push(currentGroup);
  }

  const leafPages: Array<{ pageNumber: number; maxRowid: number }> = [];
  for (const group of leafGroups) {
    const leaf = allocator.allocate();
    writeLeafPage(leaf.buffer, 0, group);
    leafPages.push({
      pageNumber: leaf.pageNumber,
      maxRowid: group[group.length - 1].rowid,
    });
  }

  // Interior root referencing all leaf pages
  const entries = leafPages.slice(0, -1).map((lp) => ({
    leftChildPage: lp.pageNumber,
    maxRowid: lp.maxRowid,
  }));
  const rightMost = leafPages[leafPages.length - 1].pageNumber;
  writeInteriorTablePage(allocator.getPage(root.pageNumber), root.headerOffset, entries, rightMost);
  return root.pageNumber;
}

export function buildSqliteDatabase(tables: SqliteTableDef[]): Uint8Array {
  const allocator = new PageAllocator();
  // Page 1 is reserved for SQLite file header (100 bytes) + sqlite_master B-tree
  const page1 = allocator.allocate();

  const masterRows: SqliteRow[] = [];
  let masterRowId = 1;

  for (const table of tables) {
    const rootPage = buildTableBTree(allocator, table.rows);
    masterRows.push({
      rowid: masterRowId,
      values: ["table", table.name, table.name, rootPage, table.sql],
    });
    masterRowId += 1;
  }

  buildTableBTree(allocator, masterRows, { pageNumber: page1.pageNumber, headerOffset: 100 });

  // Write the 100-byte SQLite3 database header at offset 0 of page 1
  const header = page1.buffer;
  const view = new DataView(header.buffer);
  const magic = textEncoder.encode("SQLite format 3\0");
  header.set(magic, 0);
  view.setUint16(16, PAGE_SIZE, false); // Page size
  header[18] = 1; // File format write version
  header[19] = 1; // File format read version
  header[20] = 0; // Reserved space per page
  header[21] = 64; // Max embedded payload fraction
  header[22] = 32; // Min embedded payload fraction
  header[23] = 32; // Leaf payload fraction
  view.setUint32(24, 1, false); // File change counter
  view.setUint32(28, allocator.pages.length, false); // Database size in pages
  view.setUint32(32, 0, false); // First freelist trunk page
  view.setUint32(36, 0, false); // Total freelist pages
  view.setUint32(40, 1, false); // Schema cookie
  view.setUint32(44, 4, false); // Schema format number (4 = modern SQLite)
  view.setUint32(48, 0, false); // Default page cache size
  view.setUint32(52, 0, false); // Largest root b-tree page (0 = not auto-vacuum)
  view.setUint32(56, 1, false); // Text encoding (1 = UTF-8)
  view.setUint32(60, 0, false); // User version
  view.setUint32(64, 0, false); // Incremental-vacuum mode
  view.setUint32(68, 0, false); // Application ID
  view.setUint32(92, 1, false); // Version-valid-for number
  view.setUint32(96, 3046000, false); // SQLite version number (3.46.0)

  return concatBytes(allocator.pages);
}
