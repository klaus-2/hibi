import type { HibiNavTab, LanguageInfo } from "@/types/hibi";
import { translateNow } from "@/lib/i18n/i18nEngine";

export const SINGLE_INSTANCE_EVENT_NAME = "hibi://second-instance";
export const MAX_RECENT_ACTIVATIONS = 12;
export const MAX_TEXT_CHARS = 16_384;
export const MAX_QUERY_CHARS = 256;
export const MAX_PATH_CHARS = 1_024;

export type SingleInstanceRole = "primary" | "secondary";

export type SingleInstanceSource =
  | "tauri-single-instance"
  | "browser-broadcast"
  | "cold-start"
  | "ipc-dispatch";

export type SingleInstanceIntent =
  | { kind: "focus" }
  | {
      kind: "translate";
      text: string;
      from?: string;
      to?: string;
      service?: string;
      autoTranslate: boolean;
    }
  | {
      kind: "dictionary";
      word: string;
      mode?: "offline" | "online";
    }
  | {
      kind: "navigate";
      tab: HibiNavTab;
      settingsPage?: number;
    }
  | {
      kind: "image-search";
      query: string;
    }
  | {
      kind: "screen-capture";
    }
  | {
      kind: "open-document";
      path: string;
    };

export interface SingleInstanceEventPayload {
  sequence: number;
  args: string[];
  cwd: string;
  timestampMs: number;
  intent: SingleInstanceIntent;
  silent: boolean;
  protocolUrl: string | null;
  source: SingleInstanceSource;
}

export interface SingleInstanceStatus {
  enabled: boolean;
  role: SingleInstanceRole;
  runtime: string;
  instanceId: string;
  pid: number;
  startedAtMs: number;
  activationsCount: number;
  lastActivation: SingleInstanceEventPayload | null;
  recentActivations: SingleInstanceEventPayload[];
  pendingCount: number;
  supportedSchemes: string[];
  supportedFlags: string[];
}

export interface SingleInstanceOptions {
  focusWindow: boolean;
  forwardArgs: boolean;
  notifyOnFocus: boolean;
}

export interface ParsedSecondInstance {
  intent: SingleInstanceIntent;
  silent: boolean;
  protocolUrl: string | null;
  hasActionableIntent: boolean;
}

const ALLOWED_TABS: readonly HibiNavTab[] = [
  "translate",
  "documents",
  "dictionary",
  "images",
  "history",
  "keyboard",
  "plugins",
  "modules",
  "theme",
  "settings",
];

const SUPPORTED_DOC_EXTENSIONS = new Set([
  "txt",
  "md",
  "markdown",
  "pdf",
  "docx",
  "srt",
  "vtt",
  "html",
  "htm",
  "json",
  "csv",
]);

export function normalizeSingleInstanceOptions(general?: {
  SingleInstanceFocusWindow?: boolean;
  SingleInstanceForwardArgs?: boolean;
  SingleInstanceNotifyOnFocus?: boolean;
}): SingleInstanceOptions {
  return {
    focusWindow: general?.SingleInstanceFocusWindow !== false,
    forwardArgs: general?.SingleInstanceForwardArgs !== false,
    notifyOnFocus: general?.SingleInstanceNotifyOnFocus !== false,
  };
}

export function sanitizeSingleInstanceText(
  input: string,
  maxChars: number,
  preserveMultiline: boolean
): string {
  let out = "";
  let count = 0;
  for (const ch of input) {
    if (count >= maxChars) break;
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0) continue;
    const isControl = code < 0x20 || code === 0x7f;
    if (isControl) {
      if (preserveMultiline && (ch === "\n" || ch === "\r" || ch === "\t")) {
        out += ch;
        count += 1;
      }
      continue;
    }
    out += ch;
    count += 1;
  }
  return out.trim();
}

function sanitizeLangCode(raw: string): string | undefined {
  const clean = sanitizeSingleInstanceText(raw, 24, false);
  if (!clean) return undefined;
  return /^[A-Za-z0-9_-]+$/.test(clean) ? clean : undefined;
}

export function normalizeSingleInstanceTab(raw: string): HibiNavTab | null {
  const lower = raw.trim().toLowerCase();
  const aliasMap: Record<string, HibiNavTab> = {
    translator: "translate",
    tr: "translate",
    main: "translate",
    doc: "documents",
    docs: "documents",
    document: "documents",
    dict: "dictionary",
    dic: "dictionary",
    img: "images",
    image: "images",
    wikimedia: "images",
    hist: "history",
    kbd: "keyboard",
    keys: "keyboard",
    plugin: "plugins",
    extensions: "plugins",
    hub: "modules",
    module: "modules",
    appearance: "theme",
    layout: "theme",
    studio: "theme",
    options: "settings",
    config: "settings",
    preferences: "settings",
  };
  const candidate = aliasMap[lower] ?? lower;
  return (ALLOWED_TABS as readonly string[]).includes(candidate)
    ? (candidate as HibiNavTab)
    : null;
}

export function parseSettingsPageRef(raw: string): number | undefined {
  const lower = raw.trim().toLowerCase();
  if (/^\d+$/.test(lower)) {
    const n = Number.parseInt(lower, 10);
    return n >= 0 && n <= 8 ? n : undefined;
  }
  const named: Record<string, number> = {
    general: 0,
    geral: 0,
    hotkeys: 1,
    atalhos: 1,
    services: 2,
    servicos: 2,
    languages: 3,
    i18n: 3,
    idiomas: 3,
    popup: 4,
    exceptions: 5,
    excecoes: 5,
    network: 6,
    rede: 6,
    internet: 6,
    proxy: 6,
    advanced: 7,
    avancado: 7,
    updates: 8,
    atualizacoes: 8,
  };
  return named[lower];
}

export function looksLikeSupportedDocumentPath(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("-") || trimmed.startsWith("/") || trimmed.includes("://")) {
    return false;
  }
  const dot = trimmed.lastIndexOf(".");
  if (dot <= 0 || dot === trimmed.length - 1) return false;
  const ext = trimmed.slice(dot + 1).toLowerCase();
  return SUPPORTED_DOC_EXTENSIONS.has(ext);
}

function safeDecodeURIComponent(raw: string): string {
  const withSpaces = raw.replace(/\+/g, " ");
  try {
    return decodeURIComponent(withSpaces);
  } catch {
    return withSpaces;
  }
}

function parseQueryMap(query: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of query.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const rawKey = eq >= 0 ? part.slice(0, eq) : part;
    const rawVal = eq >= 0 ? part.slice(eq + 1) : "";
    const key = safeDecodeURIComponent(rawKey).toLowerCase();
    if (key && !map.has(key)) {
      map.set(key, safeDecodeURIComponent(rawVal));
    }
  }
  return map;
}

function firstParam(map: Map<string, string>, keys: readonly string[]): string | undefined {
  for (const k of keys) {
    const v = map.get(k);
    if (v !== undefined) return v;
  }
  return undefined;
}

export function parseHibiDeepLink(rawUrl: string): ParsedSecondInstance | null {
  const trimmed = rawUrl.trim();
  if (!trimmed.toLowerCase().startsWith("hibi://")) {
    return null;
  }
  const rest = trimmed.slice(7);
  const qIdx = rest.indexOf("?");
  const routeRaw = qIdx >= 0 ? rest.slice(0, qIdx) : rest;
  const queryRaw = qIdx >= 0 ? rest.slice(qIdx + 1) : "";
  const routeClean = routeRaw.replace(/^\/+|\/+$/g, "").toLowerCase();
  const segments = routeClean ? routeClean.split("/") : [];
  const primary = segments[0] ?? "";
  const params = parseQueryMap(queryRaw);

  const silentRaw = firstParam(params, ["silent", "minimized"])?.toLowerCase() ?? "";
  const silent = silentRaw === "1" || silentRaw === "true" || silentRaw === "yes";

  let intent: SingleInstanceIntent = { kind: "focus" };

  if (!primary || primary === "focus" || primary === "open" || primary === "show") {
    intent = { kind: "focus" };
  } else if (primary === "translate" || primary === "tr") {
    const rawText = firstParam(params, ["text", "q", "source"]) ?? "";
    const text = sanitizeSingleInstanceText(rawText, MAX_TEXT_CHARS, true);
    if (!text) {
      intent = { kind: "navigate", tab: "translate" };
    } else {
      const from = sanitizeLangCode(firstParam(params, ["from", "sl", "source_lang"]) ?? "");
      const to = sanitizeLangCode(firstParam(params, ["to", "tl", "target_lang"]) ?? "");
      const svcRaw = firstParam(params, ["service", "svc"]) ?? "";
      const service = sanitizeSingleInstanceText(svcRaw, 64, false) || undefined;
      const autoRaw = firstParam(params, ["auto", "run"])?.toLowerCase() ?? "";
      const autoTranslate = !(autoRaw === "0" || autoRaw === "false" || autoRaw === "no");
      intent = {
        kind: "translate",
        text,
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
        ...(service ? { service } : {}),
        autoTranslate,
      };
    }
  } else if (primary === "dictionary" || primary === "dict" || primary === "define") {
    const word = sanitizeSingleInstanceText(
      firstParam(params, ["word", "q", "term"]) ?? "",
      MAX_QUERY_CHARS,
      false
    );
    const modeRaw = firstParam(params, ["mode"])?.toLowerCase();
    const mode = modeRaw === "offline" || modeRaw === "online" ? modeRaw : undefined;
    intent = word
      ? { kind: "dictionary", word, ...(mode ? { mode } : {}) }
      : { kind: "navigate", tab: "dictionary" };
  } else if (primary === "images" || primary === "image" || primary === "wikimedia") {
    const query = sanitizeSingleInstanceText(
      firstParam(params, ["q", "query", "text"]) ?? "",
      MAX_QUERY_CHARS,
      false
    );
    intent = query ? { kind: "image-search", query } : { kind: "navigate", tab: "images" };
  } else if (primary === "ocr" || primary === "capture" || primary === "screen-capture") {
    intent = { kind: "screen-capture" };
  } else if (primary === "settings" || primary === "options") {
    const pageRaw = firstParam(params, ["tab", "page", "section"]) ?? segments[1] ?? "";
    const settingsPage = parseSettingsPageRef(pageRaw);
    intent = {
      kind: "navigate",
      tab: "settings",
      ...(settingsPage !== undefined ? { settingsPage } : {}),
    };
  } else {
    const normalizedTab = normalizeSingleInstanceTab(primary);
    intent = normalizedTab ? { kind: "navigate", tab: normalizedTab } : { kind: "focus" };
  }

  return {
    intent,
    silent,
    protocolUrl: sanitizeSingleInstanceText(trimmed, 4096, false),
    hasActionableIntent: intent.kind !== "focus",
  };
}

/**
 * Tokenizes a CLI command string (respecting single and double quotes) for the Settings tester.
 */
export function tokenizeCommandLine(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let escaping = false;

  for (const ch of input.trim()) {
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === "\\" && quote === '"') {
      escaping = true;
      continue;
    }
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function stripAsciiFlagPrefix(raw: string, prefix: string): string | null {
  if (raw.toLowerCase().startsWith(prefix)) {
    return raw.slice(prefix.length);
  }
  return null;
}

export function parseSecondInstanceArgs(args: readonly string[]): ParsedSecondInstance {
  let startIndex = 0;
  const first = args[0]?.trim() ?? "";
  if (
    first &&
    !first.startsWith("-") &&
    !first.startsWith("/") &&
    !first.toLowerCase().startsWith("hibi://") &&
    !looksLikeSupportedDocumentPath(first) &&
    (/(?:^|[\\/])hibi(?:\.exe)?$/i.test(first) || first.endsWith(".exe") || first.includes("\\") || first.includes("/"))
  ) {
    startIndex = 1;
  }

  let silent = false;
  let translateText: string | undefined;
  let fromLang: string | undefined;
  let toLang: string | undefined;
  let serviceName: string | undefined;
  let dictWord: string | undefined;
  let dictMode: "offline" | "online" | undefined;
  let imageQuery: string | undefined;
  let navTab: HibiNavTab | null = null;
  let settingsPage: number | undefined;
  let screenCapture = false;
  let documentPath: string | undefined;

  for (let i = startIndex; i < args.length; i++) {
    const raw = (args[i] ?? "").trim();
    if (!raw) continue;
    const lower = raw.toLowerCase();

    if (lower.startsWith("hibi://")) {
      const parsedUrl = parseHibiDeepLink(raw);
      if (parsedUrl) {
        return silent ? { ...parsedUrl, silent: true } : parsedUrl;
      }
      continue;
    }

    if (
      lower === "/startup-minimized" ||
      lower === "--startup-minimized" ||
      lower === "--minimized" ||
      lower === "--silent"
    ) {
      silent = true;
      continue;
    }

    if (lower === "--startup-show" || lower === "--focus" || lower === "--show") {
      silent = false;
      continue;
    }

    if (lower === "--ocr" || lower === "--capture" || lower === "--screen-capture") {
      screenCapture = true;
      continue;
    }

    if (lower === "--history") {
      navTab = "history";
      continue;
    }

    if (lower === "--settings" || lower === "--options") {
      navTab = "settings";
      const next = args[i + 1]?.trim();
      if (next && !next.startsWith("-")) {
        const parsedPage = parseSettingsPageRef(next);
        if (parsedPage !== undefined) {
          settingsPage = parsedPage;
          i += 1;
        }
      }
      continue;
    }

    const settingsEq = stripAsciiFlagPrefix(raw, "--settings=");
    if (settingsEq !== null) {
      navTab = "settings";
      settingsPage = parseSettingsPageRef(settingsEq);
      continue;
    }

    if (lower === "--translate" || lower === "-t") {
      const next = args[i + 1];
      if (next !== undefined) {
        const clean = sanitizeSingleInstanceText(next, MAX_TEXT_CHARS, true);
        if (clean) translateText = clean;
        i += 1;
      }
      continue;
    }
    const translateEq = stripAsciiFlagPrefix(raw, "--translate=");
    if (translateEq !== null) {
      const clean = sanitizeSingleInstanceText(translateEq, MAX_TEXT_CHARS, true);
      if (clean) translateText = clean;
      continue;
    }

    if (lower === "--from" || lower === "-f") {
      const next = args[i + 1];
      if (next !== undefined) {
        fromLang = sanitizeLangCode(next);
        i += 1;
      }
      continue;
    }
    const fromEq = stripAsciiFlagPrefix(raw, "--from=");
    if (fromEq !== null) {
      fromLang = sanitizeLangCode(fromEq);
      continue;
    }

    if (lower === "--to") {
      const next = args[i + 1];
      if (next !== undefined) {
        toLang = sanitizeLangCode(next);
        i += 1;
      }
      continue;
    }
    const toEq = stripAsciiFlagPrefix(raw, "--to=");
    if (toEq !== null) {
      toLang = sanitizeLangCode(toEq);
      continue;
    }

    if (lower === "--service" || lower === "-s") {
      const next = args[i + 1];
      if (next !== undefined) {
        const clean = sanitizeSingleInstanceText(next, 64, false);
        if (clean) serviceName = clean;
        i += 1;
      }
      continue;
    }
    const serviceEq = stripAsciiFlagPrefix(raw, "--service=");
    if (serviceEq !== null) {
      const clean = sanitizeSingleInstanceText(serviceEq, 64, false);
      if (clean) serviceName = clean;
      continue;
    }

    if (lower === "--dictionary" || lower === "--dict" || lower === "-d") {
      const next = args[i + 1]?.trim();
      if (next && !next.startsWith("-")) {
        const clean = sanitizeSingleInstanceText(next, MAX_QUERY_CHARS, false);
        if (clean) dictWord = clean;
        i += 1;
      } else {
        navTab = "dictionary";
      }
      continue;
    }
    const dictEq =
      stripAsciiFlagPrefix(raw, "--dict=") ?? stripAsciiFlagPrefix(raw, "--dictionary=");
    if (dictEq !== null) {
      const clean = sanitizeSingleInstanceText(dictEq, MAX_QUERY_CHARS, false);
      if (clean) dictWord = clean;
      continue;
    }

    if (lower === "--dict-mode") {
      const next = args[i + 1]?.trim().toLowerCase();
      if (next === "offline" || next === "online") {
        dictMode = next;
        i += 1;
      }
      continue;
    }

    if (lower === "--images" || lower === "--image-search") {
      const next = args[i + 1]?.trim();
      if (next && !next.startsWith("-")) {
        const clean = sanitizeSingleInstanceText(next, MAX_QUERY_CHARS, false);
        if (clean) imageQuery = clean;
        i += 1;
      } else {
        navTab = "images";
      }
      continue;
    }

    if (lower === "--tab" || lower === "--open") {
      const next = args[i + 1];
      if (next !== undefined) {
        navTab = normalizeSingleInstanceTab(next);
        i += 1;
      }
      continue;
    }
    const tabEq = stripAsciiFlagPrefix(raw, "--tab=") ?? stripAsciiFlagPrefix(raw, "--open=");
    if (tabEq !== null) {
      navTab = normalizeSingleInstanceTab(tabEq);
      continue;
    }

    if (!documentPath && looksLikeSupportedDocumentPath(raw)) {
      documentPath = sanitizeSingleInstanceText(raw, MAX_PATH_CHARS, false);
    }
  }

  if (translateText) {
    return {
      intent: {
        kind: "translate",
        text: translateText,
        ...(fromLang ? { from: fromLang } : {}),
        ...(toLang ? { to: toLang } : {}),
        ...(serviceName ? { service: serviceName } : {}),
        autoTranslate: true,
      },
      silent,
      protocolUrl: null,
      hasActionableIntent: true,
    };
  }

  if (dictWord) {
    return {
      intent: {
        kind: "dictionary",
        word: dictWord,
        ...(dictMode ? { mode: dictMode } : {}),
      },
      silent,
      protocolUrl: null,
      hasActionableIntent: true,
    };
  }

  if (imageQuery) {
    return {
      intent: { kind: "image-search", query: imageQuery },
      silent,
      protocolUrl: null,
      hasActionableIntent: true,
    };
  }

  if (screenCapture) {
    return {
      intent: { kind: "screen-capture" },
      silent,
      protocolUrl: null,
      hasActionableIntent: true,
    };
  }

  if (documentPath) {
    return {
      intent: { kind: "open-document", path: documentPath },
      silent,
      protocolUrl: null,
      hasActionableIntent: true,
    };
  }

  if (navTab) {
    return {
      intent: {
        kind: "navigate",
        tab: navTab,
        ...(settingsPage !== undefined ? { settingsPage } : {}),
      },
      silent,
      protocolUrl: null,
      hasActionableIntent: true,
    };
  }

  return {
    intent: { kind: "focus" },
    silent,
    protocolUrl: null,
    hasActionableIntent: false,
  };
}

/**
 * Converts browser URL query parameters (e.g. `?translate=Ola&to=en` or `?dict=serendipity` or
 * `?deeplink=hibi://...`) into canonical CLI-equivalent args for the shared single-instance parser.
 */
export function parseWebLaunchSearch(search: string, hash = ""): string[] {
  const trimmedHash = hash.replace(/^#/, "").trim();
  if (trimmedHash.toLowerCase().startsWith("hibi://")) {
    return [trimmedHash];
  }

  const params = new URLSearchParams(search);
  const deeplink = params.get("deeplink") ?? params.get("hibi");
  if (deeplink && deeplink.trim().toLowerCase().startsWith("hibi://")) {
    return [deeplink.trim()];
  }

  const args: string[] = [];
  const translate = params.get("translate") ?? params.get("text");
  if (translate?.trim()) {
    args.push("--translate", translate.trim());
    const from = params.get("from");
    const to = params.get("to");
    const service = params.get("service");
    if (from?.trim()) args.push("--from", from.trim());
    if (to?.trim()) args.push("--to", to.trim());
    if (service?.trim()) args.push("--service", service.trim());
  }

  const dict = params.get("dict") ?? params.get("dictionary");
  if (dict?.trim()) {
    args.push("--dict", dict.trim());
    const mode = params.get("mode");
    if (mode?.trim()) args.push("--dict-mode", mode.trim());
  }

  const images = params.get("images") ?? params.get("image");
  if (images?.trim()) {
    args.push("--images", images.trim());
  }

  const settings = params.get("settings");
  if (settings !== null) {
    args.push("--settings");
    if (settings.trim()) args.push(settings.trim());
  }

  const tab = params.get("tab");
  if (tab?.trim()) {
    args.push("--tab", tab.trim());
  }

  if (params.get("ocr") === "1" || params.get("capture") === "1") {
    args.push("--ocr");
  }

  if (params.get("silent") === "1" || params.get("minimized") === "1") {
    args.push("--minimized");
  }

  return args;
}

export function resolveLanguageCodeToId(
  codeOrName: string | undefined,
  languages: readonly LanguageInfo[]
): number | undefined {
  if (!codeOrName) return undefined;
  const target = codeOrName.trim().toLowerCase();
  if (!target) return undefined;
  if (target === "auto") return 1;

  const exactCode = languages.find((l) => l.code.toLowerCase() === target);
  if (exactCode) return exactCode.id;

  const baseTarget = target.split(/[-_]/)[0] ?? target;
  const baseMatch = languages.find(
    (l) => l.code.toLowerCase() === baseTarget || l.code.toLowerCase().startsWith(`${baseTarget}-`)
  );
  if (baseMatch) return baseMatch.id;

  const nameMatch = languages.find((l) => l.name.toLowerCase() === target);
  return nameMatch?.id;
}

export function describeSingleInstanceIntent(intent: SingleInstanceIntent): {
  title: string;
  detail: string;
} {
  switch (intent.kind) {
    case "focus":
      return {
        title: translateNow("ui_system.si_focus_title", undefined, "Main window focused"),
        detail: translateNow(
          "ui_system.si_focus_detail",
          undefined,
          "A new instance was redirected to this window."
        ),
      };
    case "translate": {
      const preview = intent.text.length > 48 ? `${intent.text.slice(0, 48)}…` : intent.text;
      const fromLabel =
        intent.from ?? translateNow("ui_system.si_lang_auto", undefined, "auto");
      const toLabel =
        intent.to ?? translateNow("ui_system.si_lang_default", undefined, "default");
      const pair = intent.from || intent.to ? ` (${fromLabel} → ${toLabel})` : "";
      return {
        title: translateNow(
          "ui_system.si_translate_title",
          undefined,
          "Translation received via single instance"
        ),
        detail: `"${preview}"${pair}`,
      };
    }
    case "dictionary":
      return {
        title: translateNow(
          "ui_system.si_dictionary_title",
          undefined,
          "Dictionary lookup redirected"
        ),
        detail: translateNow(
          "ui_system.si_dictionary_detail",
          { word: intent.word },
          `Term: "${intent.word}"`
        ),
      };
    case "image-search":
      return {
        title: translateNow(
          "ui_system.si_image_search_title",
          undefined,
          "Image search redirected"
        ),
        detail: translateNow(
          "ui_system.si_image_search_detail",
          { query: intent.query },
          `Query: "${intent.query}"`
        ),
      };
    case "screen-capture":
      return {
        title: translateNow(
          "ui_system.si_screen_capture_title",
          undefined,
          "OCR / Screen capture triggered"
        ),
        detail: translateNow(
          "ui_system.si_screen_capture_detail",
          undefined,
          "Image recognition workspace opened in the active instance."
        ),
      };
    case "open-document": {
      const fileName = intent.path.split(/[\\/]/).pop() || intent.path;
      return {
        title: translateNow(
          "ui_system.si_open_document_title",
          undefined,
          "Document received in active instance"
        ),
        detail: fileName,
      };
    }
    case "navigate": {
      const suffix =
        intent.tab === "settings" && intent.settingsPage !== undefined
          ? ` ${translateNow("ui_system.si_section_suffix", { section: intent.settingsPage }, `(section ${intent.settingsPage})`)}`
          : "";
      return {
        title: translateNow("ui_system.si_navigate_title", undefined, "Navigation redirected"),
        detail: translateNow(
          "ui_system.si_navigate_detail",
          { tab: intent.tab, suffix },
          `Tab: ${intent.tab}${suffix}`
        ),
      };
    }
  }
}

export function pushRecentActivation(
  recent: readonly SingleInstanceEventPayload[],
  entry: SingleInstanceEventPayload,
  maxItems = MAX_RECENT_ACTIVATIONS
): SingleInstanceEventPayload[] {
  return [entry, ...recent].slice(0, maxItems);
}
