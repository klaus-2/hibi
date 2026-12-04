import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/* ----------------------------------------------------------- Hotkey helpers */

const VK_NAMES: Record<number, string> = {
  8: "Backspace",
  9: "Tab",
  13: "Enter",
  19: "Pause",
  20: "Caps Lock",
  27: "Esc",
  32: "Space",
  33: "Page Up",
  34: "Page Down",
  35: "End",
  36: "Home",
  37: "Left",
  38: "Up",
  39: "Right",
  40: "Down",
  44: "Print Screen",
  45: "Insert",
  46: "Delete",
  186: ";",
  187: "=",
  188: ",",
  189: "-",
  190: ".",
  191: "/",
  192: "`",
  219: "[",
  220: "\\",
  221: "]",
  222: "'",
};

export function formatHkLocal(code: number): string {
  if (!code || (code & 0x0fff) === 0) return "";
  const vk = code & 0xff;
  const mods = (code >> 8) & 0x0f;
  const dbl = (code & 0x8000) !== 0;
  const parts: string[] = [];
  if (mods & 0x02) parts.push("Ctrl");
  if (mods & 0x04) parts.push("Shift");
  if (mods & 0x01) parts.push("Alt");
  if (mods & 0x08) parts.push("Win");
  if (vk) {
    const keyStr =
      VK_NAMES[vk] ??
      (vk >= 48 && vk <= 90
        ? String.fromCharCode(vk)
        : vk >= 112 && vk <= 135
          ? `F${vk - 111}`
          : `0x${vk.toString(16).toUpperCase()}`);
    parts.push(keyStr);
  }
  return (dbl ? "Double " : "") + parts.join(" + ");
}

const STATIC_VKS: Record<string, number> = {
  ControlLeft: 0x11,
  ControlRight: 0x11,
  ShiftLeft: 0x10,
  ShiftRight: 0x10,
  AltLeft: 0x12,
  AltRight: 0x12,
  MetaLeft: 0x5b,
  MetaRight: 0x5c,
  NumpadMultiply: 0x6a,
  NumpadAdd: 0x6b,
  NumpadSubtract: 0x6d,
  NumpadDecimal: 0x6e,
  NumpadDivide: 0x6f,
  Backspace: 0x08,
  Tab: 0x09,
  Enter: 0x0d,
  NumpadEnter: 0x0d,
  Pause: 0x13,
  CapsLock: 0x14,
  Escape: 0x1b,
  Space: 0x20,
  PageUp: 0x21,
  PageDown: 0x22,
  End: 0x23,
  Home: 0x24,
  ArrowLeft: 0x25,
  ArrowUp: 0x26,
  ArrowRight: 0x27,
  ArrowDown: 0x28,
  PrintScreen: 0x2c,
  Insert: 0x2d,
  Delete: 0x2e,
  NumLock: 0x90,
  ScrollLock: 0x91,
  ContextMenu: 0x5d,
};

const OEM_FALLBACK_VKS: Record<string, number> = {
  Backquote: 0xc0,
  Minus: 0xbd,
  Equal: 0xbb,
  BracketLeft: 0xdb,
  BracketRight: 0xdd,
  Backslash: 0xdc,
  Semicolon: 0xba,
  Quote: 0xde,
  Comma: 0xbc,
  Period: 0xbe,
  Slash: 0xbf,
  IntlBackslash: 0xe2,
  IntlRo: 0xc1,
};

export function domEventToWinVk(e: KeyboardEvent): number {
  const code = String(e.code || "");
  if (/^Key[A-Z]$/.test(code)) return code.charCodeAt(3);
  if (/^Digit[0-9]$/.test(code)) return code.charCodeAt(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return 0x70 + (Number(code.slice(1)) - 1);
  if (/^Numpad[0-9]$/.test(code)) return 0x60 + Number(code.slice(6));
  if (Object.prototype.hasOwnProperty.call(STATIC_VKS, code)) return STATIC_VKS[code];

  const kc = Number(e.keyCode || e.which || 0);
  if (kc > 0 && kc !== 229 && kc < 256) return kc;
  if (Object.prototype.hasOwnProperty.call(OEM_FALLBACK_VKS, code)) return OEM_FALLBACK_VKS[code];

  if (e.key && e.key.length === 1) {
    const ch = e.key.toUpperCase().charCodeAt(0);
    if ((ch >= 0x30 && ch <= 0x39) || (ch >= 0x41 && ch <= 0x5a)) return ch;
  }
  return 0;
}

/* ------------------------------------------------------------ Color & OKLCH */

export function colorrefToHex(colorref: number | undefined): string {
  const n = Number(colorref ?? 0) >>> 0;
  const r = n & 0xff;
  const g = (n >> 8) & 0xff;
  const b = (n >> 16) & 0xff;
  return (
    "#" +
    [r, g, b]
      .map((x) => x.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

export function hexToColorref(hex: string): number {
  const clean = hex.trim().replace("#", "");
  if (clean.length !== 6) return 0;
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  return (r | (g << 8) | (b << 16)) >>> 0;
}

export function isValidHexColor(raw: string): boolean {
  return /^#[0-9A-Fa-f]{6}$/.test(raw.trim());
}

export function parseHexRgb(hex: string): [number, number, number] | null {
  if (!isValidHexColor(hex)) return null;
  const clean = hex.trim().slice(1);
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function srgbChannelToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function linearToSrgbChannel(v: number): number {
  const clamped = Math.max(0, Math.min(1, v));
  const encoded = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.round(encoded * 255);
}

export function oklchToHex(l: number, c: number, hDeg: number): string {
  const h = (hDeg * Math.PI) / 180;
  const a = c * Math.cos(h);
  const b = c * Math.sin(h);

  const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = l - 0.0894841775 * a - 1.291485548 * b;

  const l3 = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s3 = s_ * s_ * s_;

  const rLin = +4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
  const gLin = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
  const bLin = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;

  const r = linearToSrgbChannel(rLin);
  const g = linearToSrgbChannel(gLin);
  const bl = linearToSrgbChannel(bLin);

  return (
    "#" +
    [r, g, bl]
      .map((x) => x.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

export function hexToOklch(hex: string): { l: number; c: number; h: number } | null {
  const rgb = parseHexRgb(hex);
  if (!rgb) return null;
  const r = srgbChannelToLinear(rgb[0]);
  const g = srgbChannelToLinear(rgb[1]);
  const bl = srgbChannelToLinear(rgb[2]);

  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * bl;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * bl;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * bl;

  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);

  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const b = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;

  const C = Math.hypot(a, b);
  let H = (Math.atan2(b, a) * 180) / Math.PI;
  if (H < 0) H += 360;
  return { l: L, c: C, h: H };
}

export function relativeLuminance(hex: string): number {
  const rgb = parseHexRgb(hex);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map(srgbChannelToLinear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(hexA: string, hexB: string): number {
  const la = relativeLuminance(hexA);
  const lb = relativeLuminance(hexB);
  const bright = Math.max(la, lb);
  const dark = Math.min(la, lb);
  return (bright + 0.05) / (dark + 0.05);
}

export function transparencyToPercent(alpha: number | undefined): number {
  const a = Number(alpha ?? 255);
  return Math.max(0, Math.min(90, Math.round(((255 - a) * 100) / 255)));
}

export function percentToTransparency(pct: number): number {
  const p = Math.max(0, Math.min(90, Number(pct || 0)));
  return Math.max(25, Math.min(255, Math.round((255 * (100 - p)) / 100)));
}
