import JSZip from "jszip";
import type {
  DocumentSegment,
  EpubBlockLocator,
  EpubDocumentMeta,
  ParsedDocument,
  SegmentKind,
} from "@/types/documents";
import {
  decodeXmlEntities,
  escapeXmlText,
  hasZipMagicBytes,
  isSafeZipEntryPath,
} from "@/lib/documents/docxFormat";
import { translateNow } from "@/lib/i18n/i18nEngine";

const MAX_EPUB_ENTRIES = 2500;
const MAX_EPUB_TEXT_BYTES = 45 * 1024 * 1024;

const BLOCK_TAG_RE =
  /<(h[1-6]|p|li|blockquote|figcaption|dt|dd|td|th|title)\b([^>]*)>([\s\S]*?)<\/\1>/gi;

const SKIP_CONTAINER_RE = /<(script|style|pre|code|svg|math)\b[^>]*>[\s\S]*?<\/\1>/gi;

function resolveRelativePath(baseFilePath: string, href: string): string {
  const cleanHref = decodeURIComponent(href.split("#")[0].split("?")[0]);
  const baseDir = baseFilePath.includes("/")
    ? baseFilePath.slice(0, baseFilePath.lastIndexOf("/") + 1)
    : "";
  const combined = `${baseDir}${cleanHref}`;
  const parts = combined.split("/");
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join("/");
}

function parseOpfManifestAndSpine(opfXml: string, opfPath: string): {
  title: string;
  chapterPaths: string[];
} {
  const titleMatch = /<(?:dc:)?title\b[^>]*>([\s\S]*?)<\/(?:dc:)?title>/i.exec(opfXml);
  const title = titleMatch ? decodeXmlEntities(titleMatch[1].replace(/<[^>]+>/g, "")).trim() : "";

  const manifest = new Map<string, { href: string; mediaType: string }>();
  const itemRe = /<item\b([^>]+?)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(opfXml)) !== null) {
    const attrs = m[1];
    const idM = /\bid\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const hrefM = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const mediaM = /\bmedia-type\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (idM && hrefM) {
      manifest.set(idM[1], {
        href: resolveRelativePath(opfPath, hrefM[1]),
        mediaType: (mediaM?.[1] ?? "").toLowerCase(),
      });
    }
  }

  const chapterPaths: string[] = [];
  const seen = new Set<string>();
  const spineRe = /<itemref\b([^>]+?)\/?>/gi;
  while ((m = spineRe.exec(opfXml)) !== null) {
    const idrefM = /\bidref\s*=\s*["']([^"']+)["']/i.exec(m[1]);
    if (!idrefM) continue;
    const item = manifest.get(idrefM[1]);
    if (!item) continue;
    const isHtml =
      item.mediaType.includes("xhtml") ||
      item.mediaType.includes("html") ||
      /\.(?:xhtml|html|htm)$/i.test(item.href);
    if (isHtml && !seen.has(item.href)) {
      seen.add(item.href);
      chapterPaths.push(item.href);
    }
  }

  // Fallback if spine was missing or empty: pick XHTML items from manifest
  if (chapterPaths.length === 0) {
    for (const item of manifest.values()) {
      const isHtml =
        item.mediaType.includes("xhtml") ||
        item.mediaType.includes("html") ||
        /\.(?:xhtml|html|htm)$/i.test(item.href);
      if (isHtml && !seen.has(item.href)) {
        seen.add(item.href);
        chapterPaths.push(item.href);
      }
    }
  }

  return { title, chapterPaths };
}

function classifyTagKind(tagName: string): SegmentKind {
  const lower = tagName.toLowerCase();
  if (lower.startsWith("h") || lower === "title") return "heading";
  if (lower === "li") return "list_item";
  if (lower === "td" || lower === "th") return "table_cell";
  if (lower === "figcaption" || lower === "blockquote") return "note";
  return "paragraph";
}

function hasVisibleText(innerHtml: string): boolean {
  const stripped = innerHtml.replace(/<[^>]+>/g, " ");
  return decodeXmlEntities(stripped).replace(/\s+/g, " ").trim().length > 0;
}

/**
 * Normalizes inner XHTML of a block element for translation while preserving
 * common inline formatting tags (`<i>`, `<em>`, `<b>`, `<strong>`, `<ruby>`, `<rt>`, `<span>`, `<a>`).
 */
function normalizeBlockInnerForTranslation(innerHtml: string): string {
  // Collapse whitespace outside tags cleanly
  const compact = innerHtml.replace(/\r\n/g, "\n").replace(/[ \t\n]+/g, " ").trim();
  return decodeXmlEntities(compact);
}

/**
 * Safely re-encodes translated text back into XHTML:
 * - Preserves valid inline tags that were present in the translation (like `<em>`, `<i>`, `<b>`, `<span>`, `<ruby>`, `<rt>`, `<a>`).
 * - Escapes bare `&`, `<`, `>` outside recognized inline tags so the XHTML remains well-formed XML.
 */
function encodeTranslatedXhtml(text: string): string {
  const safeTagRe =
    /(<\/?(?:i|b|u|em|strong|small|sub|sup|ruby|rt|rp|span|a|br|cite|q|mark|abbr)\b[^>]*\/?>)/gi;
  const parts = text.split(safeTagRe);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) {
        // Ensure self-closing <br> is valid XHTML <br/>
        if (/^<br\s*>$/i.test(part)) return "<br/>";
        return part;
      }
      return escapeXmlText(part);
    })
    .join("");
}

function computeSkippedRanges(html: string): [number, number][] {
  const ranges: [number, number][] = [];
  SKIP_CONTAINER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SKIP_CONTAINER_RE.exec(html)) !== null) {
    ranges.push([m.index, m.index + m[0].length]);
  }
  return ranges;
}

function isInsideRanges(pos: number, ranges: readonly [number, number][]): boolean {
  for (const [start, end] of ranges) {
    if (pos >= start && pos < end) return true;
  }
  return false;
}

export async function parseEpubDocument(
  fileName: string,
  bytes: Uint8Array
): Promise<ParsedDocument> {
  if (!hasZipMagicBytes(bytes)) {
    throw new Error(
      translateNow(
        "ui_documents.err_epub_invalid_zip",
        undefined,
        "Invalid EPUB file (corrupted or unsupported ZIP archive)."
      )
    );
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new Error(
      translateNow(
        "ui_documents.err_epub_invalid_zip",
        undefined,
        "Invalid EPUB file (corrupted or unsupported ZIP archive)."
      )
    );
  }

  const entryNames = Object.keys(zip.files);
  if (entryNames.length > MAX_EPUB_ENTRIES) {
    throw new Error("EPUB archive exceeds safety entry limit.");
  }
  for (const name of entryNames) {
    if (!isSafeZipEntryPath(name)) {
      throw new Error(`Unsafe ZIP entry path detected inside EPUB: "${name}"`);
    }
  }

  // Locate OPF via META-INF/container.xml
  let opfPath = "";
  const containerFile = zip.file("META-INF/container.xml");
  if (containerFile) {
    const containerXml = await containerFile.async("string");
    const rootMatch = /<rootfile\b[^>]*\bfull-path\s*=\s*["']([^"']+)["']/i.exec(containerXml);
    if (rootMatch?.[1]) {
      opfPath = rootMatch[1].trim();
    }
  }
  if (!opfPath) {
    opfPath = entryNames.find((n) => n.toLowerCase().endsWith(".opf")) ?? "";
  }

  let bookTitle = fileName.replace(/\.epub$/i, "");
  let chapterPaths: string[] = [];

  const opfFile = opfPath ? zip.file(opfPath) : null;
  if (opfFile) {
    const opfXml = await opfFile.async("string");
    const parsedOpf = parseOpfManifestAndSpine(opfXml, opfPath);
    if (parsedOpf.title) bookTitle = parsedOpf.title;
    chapterPaths = parsedOpf.chapterPaths.filter((p) => Boolean(zip.file(p)));
  }

  if (chapterPaths.length === 0) {
    chapterPaths = entryNames
      .filter((n) => /\.(?:xhtml|html|htm)$/i.test(n) && !zip.files[n].dir)
      .sort();
  }

  if (chapterPaths.length === 0) {
    throw new Error("No readable XHTML chapters found in this EPUB book.");
  }

  const segments: DocumentSegment[] = [];
  const locators: EpubBlockLocator[] = [];
  const chapterContents: Record<string, string> = {};
  const warnings: string[] = [];
  let totalDecompressedBytes = 0;

  for (let chIdx = 0; chIdx < chapterPaths.length; chIdx++) {
    const chapterPath = chapterPaths[chIdx];
    const file = zip.file(chapterPath);
    if (!file) continue;
    const html = await file.async("string");
    totalDecompressedBytes += html.length;
    if (totalDecompressedBytes > MAX_EPUB_TEXT_BYTES) {
      warnings.push("EPUB chapter text limit reached; remaining chapters were preserved untouched.");
      break;
    }

    chapterContents[chapterPath] = html;
    const skippedRanges = computeSkippedRanges(html);
    const shortChapter = chapterPath.split("/").pop() ?? `Ch.${chIdx + 1}`;

    BLOCK_TAG_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = BLOCK_TAG_RE.exec(html)) !== null) {
      const fullMatch = m[0];
      const tagName = m[1];
      const attrs = m[2] ?? "";
      const innerHtml = m[3] ?? "";
      const matchStart = m.index;

      if (isInsideRanges(matchStart, skippedRanges)) continue;
      // Skip nested block containers (e.g., <li><p>...</p></li> -> translate the inner <p> instead)
      if (/<(?:p|h[1-6]|li|blockquote|div|table)\b/i.test(innerHtml)) continue;
      if (!hasVisibleText(innerHtml)) continue;

      const openTagLen = `<${tagName}${attrs}>`.length;
      const innerStart = matchStart + openTagLen;
      const innerEnd = innerStart + innerHtml.length;
      const blockEnd = matchStart + fullMatch.length;

      const sourceText = normalizeBlockInnerForTranslation(innerHtml);
      if (!sourceText) continue;

      const segIdx = segments.length;
      const segmentId = `epub-seg-${segIdx + 1}`;
      segments.push({
        id: segmentId,
        index: segIdx,
        sourceText,
        translatedText: "",
        status: "pending",
        edited: false,
        error: null,
        contextLabel: `${shortChapter} · <${tagName.toLowerCase()}>`,
        kind: classifyTagKind(tagName),
      });

      locators.push({
        segmentId,
        chapterPath,
        tagName: tagName.toLowerCase(),
        innerStart,
        innerEnd,
        blockEnd,
      });
    }
  }

  if (segments.length === 0) {
    warnings.push("No translatable text blocks were found inside the EPUB chapters.");
  }

  const epubMeta: EpubDocumentMeta = {
    rawBytes: bytes,
    opfPath,
    bookTitle,
    chapterPaths,
    chapterContents,
    locators,
  };

  return {
    id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    fileName,
    fileSize: bytes.byteLength,
    format: "epub",
    segments,
    warnings,
    pageCount: chapterPaths.length,
    epubMeta,
  };
}

export async function exportTranslatedEpub(
  doc: ParsedDocument,
  bilingual: boolean
): Promise<Uint8Array> {
  const meta = doc.epubMeta;
  if (!meta) {
    return buildEpubFromSegments(doc, bilingual);
  }

  const sourceZip = await JSZip.loadAsync(meta.rawBytes);
  const segMap = new Map<string, DocumentSegment>(doc.segments.map((s) => [s.id, s]));

  // Group locators by chapter
  const byChapter = new Map<string, EpubBlockLocator[]>();
  for (const loc of meta.locators) {
    const list = byChapter.get(loc.chapterPath);
    if (list) list.push(loc);
    else byChapter.set(loc.chapterPath, [loc]);
  }

  const updatedChapters = new Map<string, string>();
  for (const [chapterPath, locs] of byChapter) {
    const originalHtml = meta.chapterContents[chapterPath];
    if (!originalHtml) continue;
    // Apply replacements from end to start so offsets stay exact
    const sorted = [...locs].sort((a, b) => b.innerStart - a.innerStart);
    let html = originalHtml;

    for (const loc of sorted) {
      const seg = segMap.get(loc.segmentId);
      if (!seg) continue;
      const translated = seg.translatedText.trim();
      if (!translated) continue;

      const encodedTr = encodeTranslatedXhtml(translated);
      if (
        bilingual &&
        translated !== seg.sourceText.trim() &&
        loc.tagName !== "title" &&
        loc.tagName !== "td" &&
        loc.tagName !== "th"
      ) {
        const originalSnippet = originalHtml.slice(loc.innerStart, loc.innerEnd);
        const sourceNote = `<p class="hibi-bilingual-source" style="opacity:0.72;font-size:0.88em;margin-top:0.2em;">${originalSnippet}</p>`;
        html =
          html.slice(0, loc.innerStart) +
          encodedTr +
          html.slice(loc.innerEnd, loc.blockEnd) +
          sourceNote +
          html.slice(loc.blockEnd);
      } else if (bilingual && translated !== seg.sourceText.trim() && (loc.tagName === "td" || loc.tagName === "th")) {
        const originalSnippet = originalHtml.slice(loc.innerStart, loc.innerEnd);
        html =
          html.slice(0, loc.innerStart) +
          `${encodedTr}<br/><span style="opacity:0.72;font-size:0.85em;">${originalSnippet}</span>` +
          html.slice(loc.innerEnd);
      } else {
        html = html.slice(0, loc.innerStart) + encodedTr + html.slice(loc.innerEnd);
      }
    }

    updatedChapters.set(chapterPath, html);
  }

  // Rebuild EPUB archive ensuring `mimetype` is the very first uncompressed entry (EPUB 3 requirement)
  const outZip = new JSZip();
  outZip.file("mimetype", "application/epub+zip", { compression: "STORE" });

  for (const [name, entry] of Object.entries(sourceZip.files)) {
    if (name === "mimetype" || entry.dir) continue;
    const replaced = updatedChapters.get(name);
    if (replaced !== undefined) {
      outZip.file(name, replaced, { compression: "DEFLATE" });
    } else {
      const raw = await entry.async("uint8array");
      outZip.file(name, raw, { compression: "DEFLATE" });
    }
  }

  return outZip.generateAsync({ type: "uint8array" });
}

export async function buildEpubFromSegments(
  doc: Pick<ParsedDocument, "fileName" | "segments">,
  bilingual: boolean
): Promise<Uint8Array> {
  const title = doc.fileName.replace(/\.[^.]+$/, "");
  const bodyHtml = doc.segments
    .map((seg) => {
      const tr = seg.translatedText.trim();
      const main = encodeTranslatedXhtml(tr || seg.sourceText);
      const tag = seg.kind === "heading" ? "h2" : "p";
      if (bilingual && tr && tr !== seg.sourceText.trim()) {
        const orig = encodeTranslatedXhtml(seg.sourceText);
        return `<${tag}>${main}</${tag}>\n<p class="hibi-bilingual-source" style="opacity:0.72;font-size:0.88em;">${orig}</p>`;
      }
      return `<${tag}>${main}</${tag}>`;
    })
    .join("\n");

  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file(
    "META-INF/container.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
  );
  zip.file(
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">hibi-${Date.now()}</dc:identifier>
    <dc:title>${escapeXmlText(title)}</dc:title>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`
  );
  zip.file(
    "OEBPS/nav.xhtml",
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>Navigation</title></head>
<body><nav epub:type="toc"><ol><li><a href="chapter1.xhtml">${escapeXmlText(title)}</a></li></ol></nav></body>
</html>`
  );
  zip.file(
    "OEBPS/chapter1.xhtml",
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>${escapeXmlText(title)}</title></head>
<body>
${bodyHtml}
</body>
</html>`
  );
  return zip.generateAsync({ type: "uint8array" });
}

export async function createSampleEpub(): Promise<{ fileName: string; bytes: Uint8Array }> {
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file(
    "META-INF/container.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
  );
  zip.file(
    "OEBPS/styles.css",
    `body { font-family: Georgia, serif; line-height: 1.65; margin: 1.5em; }
h1 { font-size: 1.5em; margin-bottom: 0.8em; }
blockquote { font-style: italic; margin-left: 1.2em; }`
  );
  zip.file(
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">hibi-lightnovel-demo-01</dc:identifier>
    <dc:title>Chronicles of the Glass Horizon</dc:title>
    <dc:creator>Hibi Press</dc:creator>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="css" href="styles.css" media-type="text/css"/>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="chapter2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`
  );
  zip.file(
    "OEBPS/nav.xhtml",
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>Table of Contents</title></head>
<body>
  <nav epub:type="toc">
    <h1>Contents</h1>
    <ol>
      <li><a href="chapter1.xhtml">Chapter 1: Lanterns Over Harbor Seven</a></li>
      <li><a href="chapter2.xhtml">Chapter 2: The Archivist's Ledger</a></li>
    </ol>
  </nav>
</body>
</html>`
  );
  zip.file(
    "OEBPS/chapter1.xhtml",
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <title>Chapter 1: Lanterns Over Harbor Seven</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
  <h1>Chapter 1: Lanterns Over Harbor Seven</h1>
  <p>Mira adjusted her brass compass as the midnight ferry glided beneath the <em>Glass Arch</em>.</p>
  <p>She promised Captain Ren that she would deliver the sealed manuscript before sunrise.</p>
  <blockquote>"Every forgotten dialect leaves an echo in the harbor walls," he whispered.</blockquote>
</body>
</html>`
  );
  zip.file(
    "OEBPS/chapter2.xhtml",
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <title>Chapter 2: The Archivist's Ledger</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
  <h1>Chapter 2: The Archivist's Ledger</h1>
  <p>Inside the upper vault, Mira opened the leather ledger and compared each translated stanza.</p>
  <p>She promised Captain Ren that she would deliver the sealed manuscript before sunrise.</p>
</body>
</html>`
  );

  const bytes = await zip.generateAsync({ type: "uint8array" });
  return { fileName: "glass_horizon_demo.epub", bytes };
}
