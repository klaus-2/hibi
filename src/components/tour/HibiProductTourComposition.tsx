import React from "react";
import {
  AbsoluteFill,
  interpolate,
  Sequence,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { SurfaceMode } from "@/types/hibi";
import type { ComputedHibiPalette } from "@/theme/hibiTheme";
import {
  getTourSurfacePalette,
  PRODUCT_TOUR_CHAPTER_FRAMES,
  PRODUCT_TOUR_CHAPTERS,
  resolveCraftShowcaseSurface,
  resolveTourChapterAtFrame,
} from "@/lib/tour/productTourEngine";

export interface HibiProductTourCompositionProps {
  surface: SurfaceMode;
  accentHue: number;
  accentChroma: number;
  chapterTitles: readonly string[];
  chapterSummaries: readonly string[];
}

const FONT_SANS =
  '"Plus Jakarta Sans Variable", "Plus Jakarta Sans", "Segoe UI Variable Display", system-ui, sans-serif';
const FONT_MONO =
  '"JetBrains Mono Variable", "JetBrains Mono", "Cascadia Code", ui-monospace, monospace';

const SURFACE_DISPLAY_LABELS: Readonly<Record<SurfaceMode, string>> = {
  "cozy-dark": "Cozy Dark",
  oled: "OLED",
  graphite: "Graphite",
  light: "Light",
};

function clamp01(v: number): number {
  if (v < 0) return 0;
  if (v > 1) return 1;
  return v;
}

function HibiMarkSvg({
  size,
  accentHex,
  textHex,
}: {
  size: number;
  accentHex: string;
  textHex: string;
}) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <rect x="2" y="2" width="36" height="36" rx="11" fill={accentHex} />
      <path
        d="M12.5 17.5C12.5 14.5 14.8 12.2 20 12.2C25.2 12.2 27.5 14.5 27.5 17.5V22.8C27.5 25.8 25.2 28 20 28C14.8 28 12.5 25.8 12.5 22.8V17.5Z"
        fill="#FFFFFF"
        fillOpacity="0.96"
      />
      <circle cx="16.8" cy="20.2" r="1.8" fill={textHex === "#1E192B" ? "#1E192B" : "#181523"} />
      <circle cx="23.2" cy="20.2" r="1.8" fill={textHex === "#1E192B" ? "#1E192B" : "#181523"} />
      <path
        d="M18.2 23.4C19.1 24.3 20.9 24.3 21.8 23.4"
        stroke={accentHex}
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <path
        d="M20 8.5L21.5 11.4H18.5L20 8.5Z"
        fill="#FFFFFF"
        fillOpacity="0.88"
      />
    </svg>
  );
}

function Keycap({
  label,
  pal,
  active = false,
}: {
  label: string;
  pal: ComputedHibiPalette;
  active?: boolean;
}) {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "3px 8px",
        borderRadius: 6,
        fontFamily: FONT_MONO,
        fontSize: 11,
        fontWeight: 600,
        letterSpacing: "0.02em",
        fontVariantNumeric: "tabular-nums",
        backgroundColor: active ? pal.accentHex : pal.keycapBg,
        color: active ? pal.accentFgHex : pal.textHex,
        border: `1px solid ${active ? pal.accentHex : pal.keycapBorder}`,
        transform: active ? "translateY(1px)" : "translateY(0px)",
      }}
    >
      {label}
    </span>
  );
}

function DesktopWindowChrome({
  pal,
  activeRailIndex,
  titleRight,
  children,
}: {
  pal: ComputedHibiPalette;
  activeRailIndex: number;
  titleRight?: React.ReactNode;
  children: React.ReactNode;
}) {
  const railIcons = ["T", "P", "O", "D", "H", "X", "S"];
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        backgroundColor: pal.bgHex,
        borderRadius: 14,
        border: `1px solid ${pal.borderStrong}`,
        overflow: "hidden",
        boxShadow: pal.isDark
          ? "0 20px 50px rgba(0, 0, 0, 0.52)"
          : "0 18px 40px rgba(30, 25, 43, 0.12)",
      }}
    >
      {/* 36px Solid Titlebar */}
      <div
        style={{
          height: 36,
          padding: "0 14px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          backgroundColor: pal.sidebarCss,
          borderBottom: `1px solid ${pal.border}`,
          flexShrink: 0,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <HibiMarkSvg size={20} accentHex={pal.accentHex} textHex={pal.textHex} />
          <span
            style={{
              fontFamily: FONT_SANS,
              fontSize: 12,
              fontWeight: 700,
              color: pal.textHex,
              letterSpacing: "-0.01em",
            }}
          >
            hibi
          </span>
          <span
            style={{
              fontFamily: FONT_SANS,
              fontSize: 11,
              fontWeight: 600,
              color: pal.accentTextHex,
            }}
          >
            日々
          </span>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "3px 10px",
            borderRadius: 7,
            backgroundColor: pal.inputCss,
            border: `1px solid ${pal.border}`,
          }}
        >
          <span style={{ fontSize: 10.5, color: pal.textMuted }}>
            Search commands, engines, locales…
          </span>
          <Keycap label="Ctrl K" pal={pal} />
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {titleRight}
          <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
            {[0, 1, 2].map((dot) => (
              <span
                key={dot}
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 99,
                  backgroundColor: pal.elevatedHex,
                  border: `1px solid ${pal.borderStrong}`,
                }}
              />
            ))}
          </div>
        </div>
      </div>

      {/* Body with 48px Vertical Icon Rail */}
      <div style={{ flex: 1, display: "flex", minHeight: 0 }}>
        <div
          style={{
            width: 48,
            backgroundColor: pal.sidebarCss,
            borderRight: `1px solid ${pal.border}`,
            padding: "10px 6px",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "space-between",
            flexShrink: 0,
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 6, width: "100%" }}>
            {railIcons.map((glyph, idx) => {
              const isActive = idx === activeRailIndex;
              return (
                <div
                  key={glyph}
                  style={{
                    position: "relative",
                    height: 30,
                    borderRadius: 8,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontFamily: FONT_MONO,
                    fontSize: 11,
                    fontWeight: 700,
                    backgroundColor: isActive ? pal.accentPillBg : "transparent",
                    border: `1px solid ${isActive ? pal.accentPillBorder : "transparent"}`,
                    color: isActive ? pal.accentTextHex : pal.textMuted,
                  }}
                >
                  {isActive ? (
                    <span
                      style={{
                        position: "absolute",
                        left: -6,
                        top: 6,
                        bottom: 6,
                        width: 3,
                        borderRadius: "0 3px 3px 0",
                        backgroundColor: pal.accentHex,
                      }}
                    />
                  ) : null}
                  {glyph}
                </div>
              );
            })}
          </div>
          <HibiMarkSvg size={24} accentHex={pal.accentHex} textHex={pal.textHex} />
        </div>

        <div style={{ flex: 1, padding: 14, display: "flex", flexDirection: "column", minWidth: 0 }}>
          {children}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Scene 1: Dual-Pane Translator + Parallel Comparison Deck                   */
/* -------------------------------------------------------------------------- */
function SceneWorkspace({ pal }: { pal: ComputedHibiPalette }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const shellIn = spring({ frame, fps, config: { damping: 18, stiffness: 120 } });
  const sourceFull = "静かなツールは、思考の流れを止めない。";
  const typedChars = Math.floor(interpolate(frame, [10, 56], [0, sourceFull.length], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }));
  const targetOpacity = clamp01(interpolate(frame, [46, 70], [0, 1]));

  const deckCards = [
    {
      engine: "Google Translate",
      latency: "118 ms",
      text: "Quiet tools never interrupt the flow of thought.",
      tag: "Primary",
      delay: 26,
    },
    {
      engine: "DeepL",
      latency: "184 ms",
      text: "A quiet tool never breaks your train of thought.",
      tag: "Nuanced",
      delay: 40,
    },
    {
      engine: "BYOK · OpenAI / Claude",
      latency: "310 ms",
      text: "Calm software keeps your focus unbroken.",
      tag: "Editorial",
      delay: 54,
    },
  ];

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        transform: `translateY(${(1 - shellIn) * 16}px) scale(${0.97 + shellIn * 0.03})`,
        opacity: clamp01(shellIn),
      }}
    >
      <DesktopWindowChrome
        pal={pal}
        activeRailIndex={0}
        titleRight={
          <span
            style={{
              fontFamily: FONT_MONO,
              fontSize: 10,
              color: pal.successHex,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            20+ engines ready
          </span>
        }
      >
        {/* Top language bar */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 10,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span
              style={{
                padding: "4px 10px",
                borderRadius: 8,
                backgroundColor: pal.surfaceHex,
                border: `1px solid ${pal.border}`,
                fontSize: 11.5,
                fontWeight: 600,
                color: pal.textHex,
              }}
            >
              Japanese (Auto)
            </span>
            <span style={{ color: pal.textMuted, fontSize: 12 }}>⇄</span>
            <span
              style={{
                padding: "4px 10px",
                borderRadius: 8,
                backgroundColor: pal.accentPillBg,
                border: `1px solid ${pal.accentPillBorder}`,
                fontSize: 11.5,
                fontWeight: 600,
                color: pal.accentTextHex,
              }}
            >
              English
            </span>
          </div>

          <div
            style={{
              padding: "5px 12px",
              borderRadius: 8,
              background: `linear-gradient(180deg, ${pal.accentBtnTop} 0%, ${pal.accentBtnBottom} 100%)`,
              color: pal.accentFgHex,
              fontSize: 11.5,
              fontWeight: 700,
              display: "flex",
              alignItems: "center",
              gap: 6,
            }}
          >
            <span>Compare 3 engines</span>
            <span style={{ fontFamily: FONT_MONO, fontSize: 10, opacity: 0.85 }}>Ctrl+↵</span>
          </div>
        </div>

        {/* Dual Pane */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 10 }}>
          <div
            style={{
              backgroundColor: pal.inputCss,
              border: `1px solid ${pal.borderStrong}`,
              borderRadius: 10,
              padding: 12,
              minHeight: 114,
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
            }}
          >
            <div style={{ fontSize: 17, fontWeight: 600, lineHeight: 1.5, color: pal.textHex }}>
              {sourceFull.slice(0, typedChars)}
              {typedChars < sourceFull.length ? (
                <span style={{ color: pal.accentHex }}>|</span>
              ) : null}
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontFamily: FONT_MONO, fontSize: 10, color: pal.textMuted }}>
              <span>JA · Detected 99%</span>
              <span>{typedChars} chars</span>
            </div>
          </div>

          <div
            style={{
              backgroundColor: pal.surfaceHex,
              border: `1px solid ${pal.border}`,
              borderRadius: 10,
              padding: 12,
              minHeight: 114,
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
            }}
          >
            <div
              style={{
                fontSize: 16.5,
                fontWeight: 600,
                lineHeight: 1.5,
                color: pal.textHex,
                opacity: targetOpacity,
              }}
            >
              Quiet tools never interrupt the flow of thought.
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontFamily: FONT_MONO, fontSize: 10, color: pal.textMuted }}>
              <span style={{ color: pal.accentTextHex }}>Google · DeepL · AI</span>
              <span style={{ color: pal.successHex }}>Synced</span>
            </div>
          </div>
        </div>

        {/* Parallel Comparison Deck */}
        <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 6 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              fontSize: 10.5,
              fontWeight: 700,
              letterSpacing: "0.06em",
              textTransform: "uppercase",
              color: pal.textMuted,
            }}
          >
            <span>Parallel Comparison Deck</span>
            <span style={{ fontFamily: FONT_MONO }}>3 / 3 Completed</span>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10, flex: 1 }}>
            {deckCards.map((card, i) => {
              const p = spring({
                frame: Math.max(0, frame - card.delay),
                fps,
                config: { damping: 18, stiffness: 140 },
              });
              const isSelected = i === 1 && frame > 125;
              return (
                <div
                  key={card.engine}
                  style={{
                    backgroundColor: isSelected ? pal.accentPillBg : pal.surfaceHex,
                    border: `1px solid ${isSelected ? pal.accentPillBorder : pal.border}`,
                    borderRadius: 10,
                    padding: 10,
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    opacity: clamp01(p),
                    transform: `translateY(${(1 - p) * 14}px)`,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                    <span style={{ fontSize: 11, fontWeight: 700, color: isSelected ? pal.accentTextHex : pal.textHex }}>
                      {card.engine}
                    </span>
                    <span
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: 10,
                        color: pal.successHex,
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      {card.latency}
                    </span>
                  </div>
                  <p style={{ margin: "6px 0", fontSize: 12, lineHeight: 1.45, color: pal.textHex }}>
                    {card.text}
                  </p>
                  <div style={{ fontFamily: FONT_MONO, fontSize: 9.5, color: pal.textMuted }}>
                    {card.tag}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </DesktopWindowChrome>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Scene 2: Floating Borderless Popup + Offline Single-Word Lookup            */
/* -------------------------------------------------------------------------- */
function ScenePopup({ pal }: { pal: ComputedHibiPalette }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const highlightW = interpolate(frame, [8, 30], [0, 100], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const keyPulse = frame >= 32 && frame <= 52;
  const popupSpring = spring({
    frame: Math.max(0, frame - 48),
    fps,
    config: { damping: 16, stiffness: 150 },
  });
  const switchedToDeepL = frame >= 106;
  const copiedFlash = frame >= 140;

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        position: "relative",
        borderRadius: 14,
        backgroundColor: pal.bgHex,
        border: `1px solid ${pal.borderStrong}`,
        overflow: "hidden",
        padding: 20,
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
      }}
    >
      {/* Background Host App Simulation */}
      <div
        style={{
          backgroundColor: pal.sidebarCss,
          border: `1px solid ${pal.border}`,
          borderRadius: 12,
          padding: 18,
          width: "52%",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 14,
            paddingBottom: 10,
            borderBottom: `1px solid ${pal.border}`,
          }}
        >
          <span style={{ fontFamily: FONT_MONO, fontSize: 11, color: pal.textMuted }}>
            docs/design-notes.md — Any Desktop App
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
            <Keycap label="Ctrl" pal={pal} active={keyPulse} />
            <Keycap label="C" pal={pal} active={keyPulse} />
            <Keycap label="C" pal={pal} active={frame >= 40 && frame <= 52} />
          </div>
        </div>

        <p style={{ margin: "0 0 10px", fontSize: 13.5, lineHeight: 1.7, color: pal.textMuted }}>
          Every millisecond matters when reading technical specs across languages.
        </p>

        <div style={{ position: "relative", display: "inline-block", margin: "4px 0 10px" }}>
          <div
            style={{
              position: "absolute",
              inset: "-2px -6px",
              width: `calc(${highlightW}% + 12px)`,
              borderRadius: 6,
              backgroundColor: pal.accentPillBg,
              border: `1px solid ${pal.accentPillBorder}`,
            }}
          />
          <span
            style={{
              position: "relative",
              fontSize: 16,
              fontWeight: 700,
              color: pal.textHex,
            }}
          >
            静かなインターフェースが思考を守る。
          </span>
        </div>

        <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.7, color: pal.textMuted }}>
          Keep your cursor in place — Hibi resolves the phrase without stealing focus.
        </p>
      </div>

      {/* Bottom shortcut strip */}
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <span style={{ fontSize: 11.5, color: pal.textMuted }}>
          Global Hook · Mouse Selection Mode · Zero Window Steal
        </span>
      </div>

      {/* Solid Borderless Floating Popup */}
      <div
        style={{
          position: "absolute",
          right: 22,
          top: 48,
          width: 416,
          backgroundColor: pal.surfaceHex,
          border: `1px solid ${pal.borderStrong}`,
          borderRadius: 14,
          boxShadow: pal.isDark
            ? "0 24px 56px rgba(0,0,0,0.68)"
            : "0 20px 44px rgba(30,25,43,0.18)",
          overflow: "hidden",
          opacity: clamp01(popupSpring),
          transform: `translateY(${(1 - popupSpring) * 18}px) scale(${0.95 + popupSpring * 0.05})`,
        }}
      >
        {/* Popup Header */}
        <div
          style={{
            padding: "10px 14px",
            backgroundColor: pal.sidebarCss,
            borderBottom: `1px solid ${pal.border}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <HibiMarkSvg size={18} accentHex={pal.accentHex} textHex={pal.textHex} />
            <span style={{ fontSize: 12, fontWeight: 700, color: pal.textHex }}>
              Floating Popup
            </span>
            <span style={{ fontFamily: FONT_MONO, fontSize: 10.5, color: pal.accentTextHex }}>
              JA → EN
            </span>
          </div>
          <span
            style={{
              fontFamily: FONT_MONO,
              fontSize: 10,
              color: copiedFlash ? pal.successHex : pal.textMuted,
              fontWeight: 600,
            }}
          >
            {copiedFlash ? "Copied to clipboard" : "112 ms"}
          </span>
        </div>

        {/* Engine Switcher Strip */}
        <div
          style={{
            padding: "8px 14px",
            display: "flex",
            alignItems: "center",
            gap: 6,
            borderBottom: `1px solid ${pal.border}`,
          }}
        >
          {["Google", "DeepL", "Microsoft", "Papago", "+17"].map((eng) => {
            const active = switchedToDeepL ? eng === "DeepL" : eng === "Google";
            return (
              <span
                key={eng}
                style={{
                  padding: "3px 8px",
                  borderRadius: 6,
                  fontSize: 11,
                  fontWeight: 600,
                  backgroundColor: active ? pal.accentPillBg : pal.elevatedHex,
                  border: `1px solid ${active ? pal.accentPillBorder : pal.border}`,
                  color: active ? pal.accentTextHex : pal.textMuted,
                }}
              >
                {eng}
              </span>
            );
          })}
        </div>

        {/* Translated Text */}
        <div style={{ padding: "14px 14px 12px" }}>
          <div style={{ fontSize: 16.5, fontWeight: 700, lineHeight: 1.45, color: pal.textHex }}>
            {switchedToDeepL
              ? "A quiet interface protects your focus."
              : "A quiet interface guards your thinking."}
          </div>

          {/* Embedded Offline Single-Word Dictionary Card */}
          <div
            style={{
              marginTop: 12,
              padding: "10px 12px",
              borderRadius: 10,
              backgroundColor: pal.inputCss,
              border: `1px solid ${pal.border}`,
            }}
          >
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 4 }}>
              <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                <span style={{ fontSize: 13.5, fontWeight: 700, color: pal.textHex }}>静か</span>
                <span style={{ fontFamily: FONT_MONO, fontSize: 11, color: pal.accentTextHex }}>
                  shizuka · na-adj.
                </span>
              </div>
              <span style={{ fontFamily: FONT_MONO, fontSize: 9.5, color: pal.successHex }}>
                Offline Dict
              </span>
            </div>
            <div style={{ fontSize: 11.5, color: pal.textMuted, lineHeight: 1.4 }}>
              quiet, calm, peaceful, serene — uncluttered focus
            </div>
          </div>

          {/* Action Footer */}
          <div style={{ marginTop: 12, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span
                style={{
                  padding: "4px 9px",
                  borderRadius: 7,
                  backgroundColor: pal.elevatedHex,
                  border: `1px solid ${pal.border}`,
                  fontSize: 11,
                  fontWeight: 600,
                  color: pal.textHex,
                }}
              >
                Listen TTS
              </span>
              <span
                style={{
                  padding: "4px 9px",
                  borderRadius: 7,
                  backgroundColor: pal.elevatedHex,
                  border: `1px solid ${pal.border}`,
                  fontSize: 11,
                  fontWeight: 600,
                  color: pal.textHex,
                }}
              >
                Pin
              </span>
            </div>
            <span
              style={{
                padding: "5px 12px",
                borderRadius: 7,
                background: copiedFlash
                  ? pal.successHex
                  : `linear-gradient(180deg, ${pal.accentBtnTop} 0%, ${pal.accentBtnBottom} 100%)`,
                color: copiedFlash ? "#0B1210" : pal.accentFgHex,
                fontSize: 11,
                fontWeight: 700,
              }}
            >
              {copiedFlash ? "Copied" : "Copy"}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Scene 3: Screen OCR / Manga Vision + Document & Batch Translation          */
/* -------------------------------------------------------------------------- */
function SceneOcrAndDocs({ pal }: { pal: ComputedHibiPalette }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const scanY = interpolate(frame, [10, 74], [6, 92], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const scanActive = frame >= 8 && frame <= 78;
  const box1 = spring({ frame: Math.max(0, frame - 42), fps, config: { damping: 16, stiffness: 150 } });
  const box2 = spring({ frame: Math.max(0, frame - 66), fps, config: { damping: 16, stiffness: 150 } });

  const pdfPct = Math.round(interpolate(frame, [20, 110], [32, 100], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }));
  const docxPct = Math.round(interpolate(frame, [45, 145], [10, 84], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }));

  return (
    <DesktopWindowChrome
      pal={pal}
      activeRailIndex={2}
      titleRight={
        <span style={{ fontFamily: FONT_MONO, fontSize: 10, color: pal.accentTextHex }}>
          Tesseract · Google Lens · PDF/DOCX
        </span>
      }
    >
      <div style={{ display: "grid", gridTemplateColumns: "1.25fr 0.95fr", gap: 12, flex: 1, minHeight: 0 }}>
        {/* Left: Vision OCR / Manga Lens Panel */}
        <div
          style={{
            position: "relative",
            borderRadius: 12,
            backgroundColor: pal.inputCss,
            border: `1px solid ${pal.borderStrong}`,
            overflow: "hidden",
            padding: 14,
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: pal.textHex }}>
              Screen OCR &amp; Manga Lens
            </span>
            <Keycap label="Ctrl Shift O" pal={pal} />
          </div>

          {/* Illustrated Manga / UI Panel Canvas */}
          <div
            style={{
              position: "relative",
              flex: 1,
              marginTop: 10,
              borderRadius: 10,
              backgroundColor: pal.isDark ? "#191625" : "#F0ECF8",
              border: `1px solid ${pal.border}`,
              overflow: "hidden",
            }}
          >
            {/* Geometric panel frames */}
            <svg width="100%" height="100%" viewBox="0 0 420 260" fill="none" preserveAspectRatio="none">
              <rect x="14" y="14" width="186" height="232" rx="6" stroke={pal.borderStrong} strokeWidth="2" />
              <rect x="214" y="14" width="192" height="112" rx="6" stroke={pal.borderStrong} strokeWidth="2" />
              <rect x="214" y="138" width="192" height="108" rx="6" stroke={pal.borderStrong} strokeWidth="2" />
              <path d="M14 190L200 140" stroke={pal.border} strokeWidth="1.5" />
              <path d="M214 210L406 168" stroke={pal.border} strokeWidth="1.5" />
            </svg>

            {/* Speech Bubble #1 (Original -> Translated Overlay) */}
            <div
              style={{
                position: "absolute",
                left: 26,
                top: 28,
                width: 158,
                padding: "8px 10px",
                borderRadius: 9,
                backgroundColor: pal.surfaceHex,
                border: `1.5px solid ${frame > 42 ? pal.accentHex : pal.borderStrong}`,
              }}
            >
              <div style={{ fontFamily: FONT_MONO, fontSize: 9.5, color: pal.accentTextHex, marginBottom: 3 }}>
                #1 · JA VERTICAL OCR
              </div>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: pal.textHex }}>
                新しい世界へ進もう
              </div>
              <div
                style={{
                  marginTop: 6,
                  paddingTop: 5,
                  borderTop: `1px solid ${pal.border}`,
                  fontSize: 12,
                  fontWeight: 600,
                  color: pal.successHex,
                  opacity: clamp01(box1),
                  transform: `translateY(${(1 - box1) * 6}px)`,
                }}
              >
                Step into a new world
              </div>
            </div>

            {/* Speech Bubble #2 */}
            <div
              style={{
                position: "absolute",
                right: 24,
                bottom: 24,
                width: 174,
                padding: "8px 10px",
                borderRadius: 9,
                backgroundColor: pal.surfaceHex,
                border: `1.5px solid ${frame > 66 ? pal.accentHex : pal.borderStrong}`,
              }}
            >
              <div style={{ fontFamily: FONT_MONO, fontSize: 9.5, color: pal.accentTextHex, marginBottom: 3 }}>
                #2 · REGION LOCK
              </div>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: pal.textHex }}>
                そのまま翻訳を表示
              </div>
              <div
                style={{
                  marginTop: 6,
                  paddingTop: 5,
                  borderTop: `1px solid ${pal.border}`,
                  fontSize: 12,
                  fontWeight: 600,
                  color: pal.successHex,
                  opacity: clamp01(box2),
                  transform: `translateY(${(1 - box2) * 6}px)`,
                }}
              >
                Overlay translation inline
              </div>
            </div>

            {/* Animated Laser Scan Sweep */}
            {scanActive ? (
              <div
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  top: `${scanY}%`,
                  height: 2,
                  backgroundColor: pal.accentHex,
                }}
              />
            ) : null}
          </div>
        </div>

        {/* Right: Document & Subtitle Batch Studio */}
        <div
          style={{
            borderRadius: 12,
            backgroundColor: pal.surfaceHex,
            border: `1px solid ${pal.border}`,
            padding: 14,
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
          }}
        >
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, color: pal.textHex, marginBottom: 4 }}>
              Document &amp; Batch Studio
            </div>
            <div style={{ fontSize: 11, color: pal.textMuted, marginBottom: 12 }}>
              PDF, DOCX, SRT, VTT with embedded Unicode fonts
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {[
                { name: "architecture_spec_ja.pdf", meta: "PDF · CJK Layout Preserved", pct: pdfPct, done: pdfPct === 100 },
                { name: "release_notes_v1.docx", meta: "DOCX · Styles Preserved", pct: docxPct, done: docxPct === 100 },
                { name: "episode_04_subtitles.srt", meta: "SRT · Timecodes Synced", pct: 100, done: true },
              ].map((doc) => (
                <div
                  key={doc.name}
                  style={{
                    padding: "10px 11px",
                    borderRadius: 9,
                    backgroundColor: pal.inputCss,
                    border: `1px solid ${pal.border}`,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                    <span style={{ fontFamily: FONT_MONO, fontSize: 11, fontWeight: 600, color: pal.textHex }}>
                      {doc.name}
                    </span>
                    <span
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: 10.5,
                        fontWeight: 700,
                        color: doc.done ? pal.successHex : pal.accentTextHex,
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      {doc.pct}%
                    </span>
                  </div>
                  <div style={{ fontSize: 10.5, color: pal.textMuted, marginBottom: 7 }}>
                    {doc.meta}
                  </div>
                  <div
                    style={{
                      height: 4,
                      borderRadius: 99,
                      backgroundColor: pal.elevatedHex,
                      overflow: "hidden",
                    }}
                  >
                    <div
                      style={{
                        width: `${doc.pct}%`,
                        height: "100%",
                        backgroundColor: doc.done ? pal.successHex : pal.accentHex,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div
            style={{
              padding: "8px 10px",
              borderRadius: 8,
              backgroundColor: pal.accentPillBg,
              border: `1px solid ${pal.accentPillBorder}`,
              fontFamily: FONT_MONO,
              fontSize: 10.5,
              color: pal.accentTextHex,
              display: "flex",
              justifyContent: "space-between",
            }}
          >
            <span>Noto CJK · Arabic · Cyrillic</span>
            <span>Export Ready</span>
          </div>
        </div>
      </div>
    </DesktopWindowChrome>
  );
}

/* -------------------------------------------------------------------------- */
/* Scene 4: Offline XDXF Dictionaries + Ed25519 Signed Plugin Sandbox         */
/* -------------------------------------------------------------------------- */
function SceneEcosystem({ pal }: { pal: ComputedHibiPalette }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const plugins = [
    { name: "Markdown Preserver", scope: "transform:text", verifiedAt: 22 },
    { name: "Kana Furigana Reader", scope: "annotate:ja", verifiedAt: 46 },
    { name: "Technical Glossary", scope: "dict:custom", verifiedAt: 70 },
  ];

  return (
    <DesktopWindowChrome
      pal={pal}
      activeRailIndex={5}
      titleRight={
        <span style={{ fontFamily: FONT_MONO, fontSize: 10, color: pal.successHex }}>
          Ed25519 Verified · Local First
        </span>
      }
    >
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, flex: 1 }}>
        {/* Left: Offline XDXF Dictionary + Visual Context */}
        <div
          style={{
            borderRadius: 12,
            backgroundColor: pal.surfaceHex,
            border: `1px solid ${pal.border}`,
            padding: 14,
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
          }}
        >
          <div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: pal.textHex }}>
                Offline XDXF Dictionary
              </span>
              <span
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: 10.5,
                  fontWeight: 700,
                  color: pal.successHex,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                0.4 ms · Local
              </span>
            </div>

            <div
              style={{
                padding: 12,
                borderRadius: 10,
                backgroundColor: pal.inputCss,
                border: `1px solid ${pal.borderStrong}`,
              }}
            >
              <div style={{ display: "flex", alignItems: "baseline", gap: 10, marginBottom: 6 }}>
                <span style={{ fontSize: 24, fontWeight: 800, color: pal.textHex }}>日々</span>
                <span style={{ fontFamily: FONT_MONO, fontSize: 12, color: pal.accentTextHex }}>
                  [hibi] · noun / adv.
                </span>
              </div>
              <p style={{ margin: "0 0 8px", fontSize: 12.5, lineHeight: 1.5, color: pal.textHex }}>
                1. Every day, daily, day after day; the quiet rhythm of everyday craft.
              </p>
              <div style={{ fontSize: 11, color: pal.textMuted, lineHeight: 1.45 }}>
                Source: JMdict_e.xdxf · Indexed locally without network calls.
              </div>
            </div>
          </div>

          <div
            style={{
              padding: "10px 12px",
              borderRadius: 10,
              backgroundColor: pal.elevatedHex,
              border: `1px solid ${pal.border}`,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <div>
              <div style={{ fontSize: 11.5, fontWeight: 700, color: pal.textHex }}>
                Voice STT / TTS &amp; Visual Lookup
              </div>
              <div style={{ fontSize: 10.5, color: pal.textMuted }}>
                Wikimedia Commons context + Neural Edge voices
              </div>
            </div>
            <Keycap label="TTS" pal={pal} active={frame > 90 && frame < 130} />
          </div>
        </div>

        {/* Right: Signed Plugin Sandbox */}
        <div
          style={{
            borderRadius: 12,
            backgroundColor: pal.surfaceHex,
            border: `1px solid ${pal.border}`,
            padding: 14,
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
          }}
        >
          <div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: pal.textHex }}>
                Signed Plugin Sandbox
              </span>
              <span style={{ fontFamily: FONT_MONO, fontSize: 10, color: pal.accentTextHex }}>
                Zero-Trust Worker
              </span>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
              {plugins.map((plugin) => {
                const p = spring({
                  frame: Math.max(0, frame - plugin.verifiedAt),
                  fps,
                  config: { damping: 18, stiffness: 150 },
                });
                const active = frame >= plugin.verifiedAt + 12;
                return (
                  <div
                    key={plugin.name}
                    style={{
                      padding: "10px 12px",
                      borderRadius: 10,
                      backgroundColor: pal.inputCss,
                      border: `1px solid ${active ? pal.accentPillBorder : pal.border}`,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      opacity: clamp01(p),
                      transform: `translateX(${(1 - p) * 12}px)`,
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 700, color: pal.textHex }}>
                        {plugin.name}
                      </div>
                      <div style={{ fontFamily: FONT_MONO, fontSize: 10, color: pal.textMuted, marginTop: 2 }}>
                        {plugin.scope}
                      </div>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: 10,
                          fontWeight: 700,
                          color: pal.successHex,
                        }}
                      >
                        Ed25519 ✓
                      </span>
                      <div
                        style={{
                          width: 30,
                          height: 16,
                          borderRadius: 99,
                          backgroundColor: active ? pal.accentHex : pal.elevatedHex,
                          padding: 2,
                          display: "flex",
                          justifyContent: active ? "flex-end" : "flex-start",
                        }}
                      >
                        <div
                          style={{
                            width: 12,
                            height: 12,
                            borderRadius: 99,
                            backgroundColor: "#FFFFFF",
                          }}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div
            style={{
              padding: "9px 12px",
              borderRadius: 9,
              backgroundColor: pal.inputCss,
              border: `1px solid ${pal.border}`,
              fontFamily: FONT_MONO,
              fontSize: 10,
              color: pal.textMuted,
              display: "flex",
              justifyContent: "space-between",
            }}
          >
            <span>OS Keychain · Stronghold Vault</span>
            <span style={{ color: pal.successHex }}>No plaintext keys</span>
          </div>
        </div>
      </div>
    </DesktopWindowChrome>
  );
}

/* -------------------------------------------------------------------------- */
/* Scene 5: Live 4-Surface Craft Showcase + 20 Locales + Closing Lockup       */
/* -------------------------------------------------------------------------- */
function SceneCraft({
  baseSurface,
  accentHue,
  accentChroma,
}: {
  baseSurface: SurfaceMode;
  accentHue: number;
  accentChroma: number;
}) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const activeSurface = resolveCraftShowcaseSurface(frame, baseSurface);
  const livePal = getTourSurfacePalette(activeSurface, accentHue, accentChroma);
  const lockupIn = spring({
    frame: Math.max(0, frame - 8),
    fps,
    config: { damping: 18, stiffness: 130 },
  });

  const surfaces: readonly SurfaceMode[] = ["cozy-dark", "oled", "graphite", "light"];
  const locales = [
    { label: "English", tag: "LTR" },
    { label: "Português", tag: "LTR" },
    { label: "日本語", tag: "CJK" },
    { label: "한국어", tag: "CJK" },
    { label: "العربية", tag: "RTL" },
    { label: "עברית", tag: "RTL" },
  ];

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        borderRadius: 14,
        backgroundColor: livePal.bgHex,
        border: `1px solid ${livePal.borderStrong}`,
        padding: 22,
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        opacity: clamp01(lockupIn),
      }}
    >
      {/* Top bar: Live 4-surface switcher */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <HibiMarkSvg size={32} accentHex={livePal.accentHex} textHex={livePal.textHex} />
          <div>
            <div style={{ fontSize: 18, fontWeight: 800, letterSpacing: "-0.02em", color: livePal.textHex }}>
              hibi <span style={{ color: livePal.accentTextHex }}>日々</span>
            </div>
            <div style={{ fontFamily: FONT_MONO, fontSize: 10.5, color: livePal.textMuted }}>
              Solid Surface Architecture · OKLCH AA ({livePal.primaryContrast}:1)
            </div>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {surfaces.map((s) => {
            const selected = s === activeSurface;
            return (
              <span
                key={s}
                style={{
                  padding: "5px 10px",
                  borderRadius: 8,
                  fontSize: 11,
                  fontWeight: 700,
                  backgroundColor: selected ? livePal.accentPillBg : livePal.surfaceHex,
                  border: `1px solid ${selected ? livePal.accentPillBorder : livePal.border}`,
                  color: selected ? livePal.accentTextHex : livePal.textMuted,
                }}
              >
                {SURFACE_DISPLAY_LABELS[s]}
              </span>
            );
          })}
        </div>
      </div>

      {/* Center: Live Solid Surface Specimen + Locales Grid */}
      <div style={{ display: "grid", gridTemplateColumns: "1.15fr 0.85fr", gap: 14, margin: "14px 0" }}>
        <div
          style={{
            borderRadius: 12,
            backgroundColor: livePal.surfaceHex,
            border: `1px solid ${livePal.borderStrong}`,
            padding: 16,
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: livePal.textHex }}>
              {SURFACE_DISPLAY_LABELS[activeSurface]} Surface
            </span>
            <span style={{ fontFamily: FONT_MONO, fontSize: 10.5, color: livePal.accentTextHex }}>
              0px blur · 1px hairline
            </span>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8 }}>
            {[
              { name: "Canvas", hex: livePal.bgHex },
              { name: "Sidebar", hex: livePal.sidebarCss },
              { name: "Surface", hex: livePal.surfaceHex },
              { name: "Accent", hex: livePal.accentHex },
            ].map((swatch) => (
              <div
                key={swatch.name}
                style={{
                  borderRadius: 8,
                  padding: 8,
                  backgroundColor: livePal.inputCss,
                  border: `1px solid ${livePal.border}`,
                }}
              >
                <div
                  style={{
                    height: 28,
                    borderRadius: 5,
                    backgroundColor: swatch.hex,
                    border: `1px solid ${livePal.borderStrong}`,
                    marginBottom: 6,
                  }}
                />
                <div style={{ fontSize: 10.5, fontWeight: 700, color: livePal.textHex }}>
                  {swatch.name}
                </div>
                <div style={{ fontFamily: FONT_MONO, fontSize: 9.5, color: livePal.textMuted }}>
                  {swatch.hex}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div
          style={{
            borderRadius: 12,
            backgroundColor: livePal.surfaceHex,
            border: `1px solid ${livePal.border}`,
            padding: 16,
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
          }}
        >
          <div style={{ fontSize: 13, fontWeight: 700, color: livePal.textHex, marginBottom: 10 }}>
            20 UI Locales &amp; Native RTL
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 7 }}>
            {locales.map((loc) => (
              <div
                key={loc.label}
                style={{
                  padding: "6px 9px",
                  borderRadius: 7,
                  backgroundColor: livePal.inputCss,
                  border: `1px solid ${livePal.border}`,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <span style={{ fontSize: 11.5, fontWeight: 600, color: livePal.textHex }}>
                  {loc.label}
                </span>
                <span style={{ fontFamily: FONT_MONO, fontSize: 9.5, color: livePal.accentTextHex }}>
                  {loc.tag}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Bottom Closing Bar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          paddingTop: 12,
          borderTop: `1px solid ${livePal.border}`,
        }}
      >
        <div style={{ fontSize: 12.5, fontWeight: 600, color: livePal.textHex }}>
          Native Desktop Translator · Windows, macOS &amp; Linux
        </div>
        <div style={{ fontFamily: FONT_MONO, fontSize: 11, color: livePal.textMuted }}>
          Tauri 2 · Rust · React 19 · MIT
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Root 60fps Product Tour Composition                                        */
/* -------------------------------------------------------------------------- */
export const HibiProductTourComposition: React.FC<HibiProductTourCompositionProps> = ({
  surface,
  accentHue,
  accentChroma,
  chapterTitles,
  chapterSummaries,
}) => {
  const frame = useCurrentFrame();
  const activeChapter = resolveTourChapterAtFrame(frame);
  const pal = getTourSurfacePalette(surface, accentHue, accentChroma);

  const chapterTitle = chapterTitles[activeChapter.index] ?? activeChapter.defaultTitle;
  const chapterSummary = chapterSummaries[activeChapter.index] ?? activeChapter.defaultSummary;
  const localFrame = frame - activeChapter.startFrame;
  const chapterFillPct = Math.min(
    100,
    Math.max(0, ((localFrame + 1) / PRODUCT_TOUR_CHAPTER_FRAMES) * 100)
  );

  return (
    <AbsoluteFill
      style={{
        backgroundColor: pal.bgHex,
        fontFamily: FONT_SANS,
        color: pal.textHex,
        padding: "16px 20px 14px",
        display: "flex",
        flexDirection: "column",
        gap: 12,
      }}
    >
      {/* Top Editorial Chapter Bar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 16,
          flexShrink: 0,
        }}
      >
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span
              style={{
                fontFamily: FONT_MONO,
                fontSize: 11,
                fontWeight: 700,
                color: pal.accentTextHex,
                fontVariantNumeric: "tabular-nums",
              }}
            >
              0{activeChapter.index + 1} / 0{PRODUCT_TOUR_CHAPTERS.length}
            </span>
            <span
              style={{
                fontSize: 15,
                fontWeight: 800,
                letterSpacing: "-0.02em",
                color: pal.textHex,
              }}
            >
              {chapterTitle}
            </span>
          </div>
          <div
            style={{
              marginTop: 2,
              fontSize: 11.5,
              color: pal.textMuted,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {chapterSummary}
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
          <span
            style={{
              fontFamily: FONT_MONO,
              fontSize: 10.5,
              color: pal.textMuted,
              padding: "3px 8px",
              borderRadius: 6,
              backgroundColor: pal.surfaceHex,
              border: `1px solid ${pal.border}`,
            }}
          >
            {activeChapter.metricBadge}
          </span>
          <Keycap label={activeChapter.shortcutHint} pal={pal} />
        </div>
      </div>

      {/* Main 5-Scene Stage */}
      <div style={{ position: "relative", flex: 1, minHeight: 0 }}>
        <Sequence from={0} durationInFrames={PRODUCT_TOUR_CHAPTER_FRAMES}>
          <SceneWorkspace pal={pal} />
        </Sequence>
        <Sequence
          from={PRODUCT_TOUR_CHAPTER_FRAMES}
          durationInFrames={PRODUCT_TOUR_CHAPTER_FRAMES}
        >
          <ScenePopup pal={pal} />
        </Sequence>
        <Sequence
          from={PRODUCT_TOUR_CHAPTER_FRAMES * 2}
          durationInFrames={PRODUCT_TOUR_CHAPTER_FRAMES}
        >
          <SceneOcrAndDocs pal={pal} />
        </Sequence>
        <Sequence
          from={PRODUCT_TOUR_CHAPTER_FRAMES * 3}
          durationInFrames={PRODUCT_TOUR_CHAPTER_FRAMES}
        >
          <SceneEcosystem pal={pal} />
        </Sequence>
        <Sequence
          from={PRODUCT_TOUR_CHAPTER_FRAMES * 4}
          durationInFrames={PRODUCT_TOUR_CHAPTER_FRAMES}
        >
          <SceneCraft
            baseSurface={surface}
            accentHue={accentHue}
            accentChroma={accentChroma}
          />
        </Sequence>
      </div>

      {/* 5-Segment Precision Chapter Progress Rail */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 6, flexShrink: 0 }}>
        {PRODUCT_TOUR_CHAPTERS.map((chapter) => {
          const isPast = chapter.index < activeChapter.index;
          const isCurrent = chapter.index === activeChapter.index;
          const fill = isPast ? 100 : isCurrent ? chapterFillPct : 0;
          return (
            <div
              key={chapter.id}
              style={{
                height: 3,
                borderRadius: 99,
                backgroundColor: pal.elevatedHex,
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  width: `${fill}%`,
                  height: "100%",
                  backgroundColor: pal.accentHex,
                }}
              />
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};
