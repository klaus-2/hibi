import { useEffect, useId, useRef, useState } from "react";
import { HIBI_COLORS, MOCHI_BODY_PATH, MOCHI_PEEK_PATH } from "./palette";
import type { HibiChibiProps, HibiPose } from "./types";

function starPoints(cx: number, cy: number, r: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rad = i % 2 === 0 ? r : r * 0.45;
    pts.push(`${(cx + Math.cos(a) * rad).toFixed(1)},${(cy + Math.sin(a) * rad).toFixed(1)}`);
  }
  return pts.join(" ");
}

function Sparkle({ cx, cy, r, fill }: { cx: number; cy: number; r: number; fill: string }) {
  const ir = r * 0.34;
  const d = `M ${cx} ${cy - r} Q ${cx + ir} ${cy - ir} ${cx + r} ${cy} Q ${cx + ir} ${cy + ir} ${cx} ${cy + r} Q ${cx - ir} ${cy + ir} ${cx - r} ${cy} Q ${cx - ir} ${cy - ir} ${cx} ${cy - r} Z`;
  return <path d={d} fill={fill} stroke={HIBI_COLORS.plumInk} strokeWidth="2.6" strokeLinejoin="round" />;
}

function MochiShell({ clipId, peek = false }: { clipId: string; peek?: boolean }) {
  const bodyPath = peek ? MOCHI_PEEK_PATH : MOCHI_BODY_PATH;
  const shadowPath = peek
    ? "M 55 168 Q 128 180 201 168 L 201 196 L 55 196 Z"
    : "M 52 175 Q 128 193 204 175 L 204 214 L 52 214 Z";
  return (
    <>
      <path d={bodyPath} fill={HIBI_COLORS.mochiCream} />
      <g clipPath={`url(#${clipId})`}>
        <path d={shadowPath} fill={HIBI_COLORS.mochiShadow} opacity="0.92" />
        <ellipse
          cx="98"
          cy={peek ? 100 : 94}
          rx="15"
          ry="7"
          transform={`rotate(-20 98 ${peek ? 100 : 94})`}
          fill="#FFFFFF"
          opacity="0.72"
        />
      </g>
      <path
        d={bodyPath}
        fill="none"
        stroke={HIBI_COLORS.plumInk}
        strokeWidth="6.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  );
}

function EarBlush({ offsetY = 0 }: { offsetY?: number }) {
  return (
    <>
      <ellipse
        cx="93"
        cy={74 + offsetY}
        rx="6.2"
        ry="6.8"
        transform={`rotate(-14 93 ${74 + offsetY})`}
        fill={HIBI_COLORS.earBlush}
      />
      <ellipse
        cx="163"
        cy={74 + offsetY}
        rx="6.2"
        ry="6.8"
        transform={`rotate(14 163 ${74 + offsetY})`}
        fill={HIBI_COLORS.earBlush}
      />
    </>
  );
}

function BaseFeet({ leftX = 101, rightX = 155 }: { leftX?: number; rightX?: number }) {
  return (
    <>
      <ellipse cx={leftX} cy="204" rx="12" ry="7.2" fill={HIBI_COLORS.mochiShadowWarm} stroke={HIBI_COLORS.plumInk} strokeWidth="5.5" />
      <ellipse cx={rightX} cy="204" rx="12" ry="7.2" fill={HIBI_COLORS.mochiShadowWarm} stroke={HIBI_COLORS.plumInk} strokeWidth="5.5" />
    </>
  );
}

function StandardEyes({ cy = 144, baseX = 0, baseY = 0, gazeX = 0, gazeY = 0 }: {
  cy?: number;
  baseX?: number;
  baseY?: number;
  gazeX?: number;
  gazeY?: number;
}) {
  const lx = 98 + baseX;
  const rx = 158 + baseX;
  const ey = cy + baseY;
  return (
    <g className="hibi-eyes-blink">
      <g style={{ transform: `translate(${gazeX.toFixed(2)}px, ${gazeY.toFixed(2)}px)`, transition: "transform 90ms ease-out" }}>
        <ellipse cx={lx} cy={ey} rx="8.8" ry="10.6" fill={HIBI_COLORS.plumInk} />
        <circle cx={lx - 2.7} cy={ey - 3.6} r="3.2" fill="#FFFFFF" />
        <circle cx={lx + 2.8} cy={ey + 4.1} r="1.45" fill="#FFFFFF" opacity="0.95" />
        <ellipse cx={rx} cy={ey} rx="8.8" ry="10.6" fill={HIBI_COLORS.plumInk} />
        <circle cx={rx - 2.7} cy={ey - 3.6} r="3.2" fill="#FFFFFF" />
        <circle cx={rx + 2.8} cy={ey + 4.1} r="1.45" fill="#FFFFFF" opacity="0.95" />
      </g>
    </g>
  );
}

function renderStickerBehind(pose: HibiPose) {
  if (pose === "idle") {
    return (
      <>
        <ellipse cx="101" cy="204" rx="12" ry="7.2" />
        <ellipse cx="155" cy="204" rx="12" ry="7.2" />
        <path d={MOCHI_BODY_PATH} />
        <path d="M 128 74 Q 128 57 121 51" />
        <path d="M 127 56 C 115 44 103 49 109 61 C 114 68 124 63 127 56 Z" />
        <path d="M 128 54 C 139 40 151 46 145 58 C 140 65 131 61 128 54 Z" />
        <circle cx="194" cy="84" r="5" />
        <circle cx="60" cy="96" r="4" />
      </>
    );
  }
  if (pose === "wave") {
    return (
      <>
        <ellipse cx="101" cy="204" rx="12" ry="7.2" />
        <ellipse cx="155" cy="204" rx="12" ry="7.2" />
        <path d="M 67 148 C 44 134 39 112 52 106 C 63 101 73 116 74 135" />
        <path d={MOCHI_BODY_PATH} />
      </>
    );
  }
  if (pose === "peek") {
    return (
      <>
        <path d={MOCHI_PEEK_PATH} />
        <rect x="44" y="186" width="168" height="14" rx="7" />
        <ellipse cx="88" cy="187" rx="13.5" ry="9" />
        <ellipse cx="168" cy="187" rx="13.5" ry="9" />
      </>
    );
  }
  if (pose === "translate") {
    return (
      <>
        <ellipse cx="101" cy="204" rx="12" ry="7.2" />
        <ellipse cx="155" cy="204" rx="12" ry="7.2" />
        <path d={MOCHI_BODY_PATH} />
        <rect x="26" y="68" width="52" height="28" rx="10" />
        <circle cx="198" cy="162" r="15.5" />
        <line x1="206" y1="176" x2="219" y2="200" strokeWidth="22" />
      </>
    );
  }
  if (pose === "media") {
    return (
      <>
        <path d="M 56 128 C 52 44 204 44 200 128" fill="none" strokeWidth="18" />
        <rect x="44" y="118" width="24" height="46" rx="12" />
        <rect x="188" y="118" width="24" height="46" rx="12" />
        <ellipse cx="46" cy="74" rx="6" ry="5" />
        <path d="M 51 73 L 51 52 L 62 57" fill="none" strokeWidth="14" />
        <ellipse cx="197" cy="72" rx="6" ry="5" />
        <ellipse cx="212" cy="68" rx="6" ry="5" />
        <path d="M 202 71 L 202 50 L 217 46 L 217 67" fill="none" strokeWidth="14" />
        <ellipse cx="101" cy="204" rx="12" ry="7.2" />
        <ellipse cx="155" cy="204" rx="12" ry="7.2" />
        <path d={MOCHI_BODY_PATH} />
      </>
    );
  }
  if (pose === "live") {
    return (
      <>
        <ellipse cx="101" cy="204" rx="12" ry="7.2" />
        <ellipse cx="155" cy="204" rx="12" ry="7.2" />
        <path d={MOCHI_BODY_PATH} />
        <rect x="194" y="122" width="12" height="32" rx="6" transform="rotate(18 200 138)" />
        <rect x="189" y="152" width="10" height="16" rx="4" transform="rotate(18 194 160)" />
        <rect x="166" y="42" width="56" height="24" rx="12" />
      </>
    );
  }
  if (pose === "water") {
    return (
      <>
        <ellipse cx="94" cy="204" rx="12" ry="7.2" />
        <ellipse cx="162" cy="204" rx="12" ry="7.2" />
        <path d={MOCHI_BODY_PATH} />
        <path d="M 52 106 C 52 106 43 118 43 124 A 9 9 0 0 0 61 124 C 61 118 52 106 52 106 Z" />
        <path d="M 204 94 C 204 94 197 104 197 109 A 7 7 0 0 0 211 109 C 211 104 204 94 204 94 Z" />
      </>
    );
  }
  if (pose === "sleep") {
    return (
      <>
        <path d={MOCHI_BODY_PATH} />
        <path d="M 56 164 Q 128 176 200 164 C 202 188 182 208 128 208 C 74 208 54 188 56 164 Z" />
        <path d="M 178 72 L 190 72 L 178 86 L 190 86" fill="none" strokeWidth="14" />
        <path d="M 197 56 L 207 56 L 197 67 L 207 67" fill="none" strokeWidth="14" />
      </>
    );
  }
  if (pose === "confused") {
    return (
      <g transform="rotate(5.5 128 156)">
        <ellipse cx="101" cy="204" rx="12" ry="7.2" />
        <ellipse cx="155" cy="204" rx="12" ry="7.2" />
        <path d={MOCHI_BODY_PATH} />
        <path d="M 184 62 C 184 52 200 50 202 59 C 204 66 193 69 193 76" fill="none" strokeWidth="18" />
        <circle cx="193" cy="87" r="5" />
      </g>
    );
  }
  return (
    <g transform="translate(0 -9)">
      <ellipse cx="101" cy="204" rx="12" ry="7.2" />
      <ellipse cx="155" cy="204" rx="12" ry="7.2" />
      <path d="M 68 134 C 46 116 42 93 56 89 C 66 86 76 101 75 119" />
      <path d="M 188 134 C 210 116 214 93 200 89 C 190 86 180 101 181 119" />
      <path d={MOCHI_BODY_PATH} />
    </g>
  );
}

/**
 * Animated Kawaii Pop Chibi Hibi mascot component.
 * Supports 10 expressive poses, die-cut sticker outline, and interactive cursor gaze + boing jump.
 */
export function HibiChibi({
  state = "idle",
  size = 128,
  sticker = false,
  interactive = false,
  staticPose = false,
  className = "",
  style,
  alt,
  onClick,
}: HibiChibiProps) {
  const uid = useId().replace(/:/g, "");
  const clipId = `hibi-clip-${uid}`;
  const shadowId = `hibi-shadow-${uid}`;
  const wrapRef = useRef<HTMLDivElement>(null);
  const [gaze, setGaze] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [boing, setBoing] = useState(false);

  useEffect(() => {
    if (!interactive) {
      setGaze({ x: 0, y: 0 });
      return;
    }
    let raf = 0;
    const onMove = (ev: PointerEvent) => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const el = wrapRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height * 0.56;
        const dx = ev.clientX - cx;
        const dy = ev.clientY - cy;
        const dist = Math.hypot(dx, dy) || 1;
        const strength = Math.min(1, dist / 240);
        setGaze({
          x: (dx / dist) * 3.6 * strength,
          y: (dy / dist) * 2.4 * strength,
        });
      });
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [interactive]);

  const triggerBoing = () => {
    if (!interactive) return;
    setBoing(false);
    requestAnimationFrame(() => setBoing(true));
  };

  useEffect(() => {
    if (!boing) return;
    const t = window.setTimeout(() => setBoing(false), 600);
    return () => window.clearTimeout(t);
  }, [boing]);

  const isPeek = state === "peek";
  const bodyPath = isPeek ? MOCHI_PEEK_PATH : MOCHI_BODY_PATH;

  return (
    <div
      ref={wrapRef}
      role={interactive ? "button" : "img"}
      tabIndex={interactive ? 0 : undefined}
      aria-label={alt ?? `Hibi chibi (${state})`}
      data-hibi-state={state}
      data-interactive={interactive ? "true" : "false"}
      data-boing={boing ? "true" : "false"}
      className={`hibi-chibi-wrap ${staticPose ? "" : "hibi-anim-enabled"} ${className}`.trim()}
      style={{ width: size, height: size, ...style }}
      onClick={(e) => {
        triggerBoing();
        onClick?.(e);
      }}
      onKeyDown={(e) => {
        if (interactive && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          triggerBoing();
        }
      }}
    >
      <svg viewBox="0 0 256 256" width={size} height={size} fill="none" aria-hidden="true">
        <defs>
          <clipPath id={clipId}>
            <path d={bodyPath} />
          </clipPath>
          <filter id={shadowId} x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow dx="0" dy="5" stdDeviation="4.5" floodColor="#2A2338" floodOpacity="0.22" />
          </filter>
        </defs>

        {sticker && (
          <g
            fill="#FFFFFF"
            stroke="#FFFFFF"
            strokeWidth="20"
            strokeLinecap="round"
            strokeLinejoin="round"
            filter={`url(#${shadowId})`}
          >
            {renderStickerBehind(state)}
          </g>
        )}

        {!isPeek && !sticker && (
          <ellipse
            cx="128"
            cy="216"
            rx={state === "celebrate" ? 38 : 48}
            ry="7.5"
            fill={HIBI_COLORS.plumInk}
            opacity="0.12"
          />
        )}

        {state === "idle" && (
          <>
            <g className="hibi-body-breathe">
              <BaseFeet />
              <MochiShell clipId={clipId} />
              <EarBlush />
              <path d="M 128 74 Q 128 57 121 51" stroke={HIBI_COLORS.plumInk} strokeWidth="4.2" strokeLinecap="round" />
              <path d="M 127 56 C 115 44 103 49 109 61 C 114 68 124 63 127 56 Z" fill={HIBI_COLORS.matcha} stroke={HIBI_COLORS.plumInk} strokeWidth="3.6" strokeLinejoin="round" />
              <path d="M 128 54 C 139 40 151 46 145 58 C 140 65 131 61 128 54 Z" fill={HIBI_COLORS.matchaSoft} stroke={HIBI_COLORS.plumInk} strokeWidth="3.6" strokeLinejoin="round" />
              <ellipse cx="77" cy="158" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.5" />
              <ellipse cx="179" cy="158" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.5" />
              <StandardEyes gazeX={gaze.x} gazeY={gaze.y} />
              <path d="M 122 152 Q 125 156.8 128 153 Q 131 156.8 134 152" stroke={HIBI_COLORS.plumInk} strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M 73 166 C 85 162 93 170 88 178 C 83 184 72 181 70 174" fill={HIBI_COLORS.mochiCream} stroke={HIBI_COLORS.plumInk} strokeWidth="4.5" strokeLinecap="round" />
              <path d="M 183 166 C 171 162 163 170 168 178 C 173 184 184 181 186 174" fill={HIBI_COLORS.mochiCream} stroke={HIBI_COLORS.plumInk} strokeWidth="4.5" strokeLinecap="round" />
            </g>
            <g className="hibi-acc-float">
              <Sparkle cx={194} cy={84} r={9.5} fill={HIBI_COLORS.translateSoft} />
              <Sparkle cx={60} cy={96} r={6.5} fill={HIBI_COLORS.mediaSoft} />
            </g>
          </>
        )}

        {state === "wave" && (
          <>
            <g className="hibi-body-breathe">
              <BaseFeet />
              <g className="hibi-arm-wave">
                <path d="M 67 148 C 44 134 39 112 52 106 C 63 101 73 116 74 135" fill={HIBI_COLORS.mochiCream} stroke={HIBI_COLORS.plumInk} strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
                <ellipse cx="53" cy="113" rx="4.5" ry="4" fill={HIBI_COLORS.earBlush} opacity="0.7" />
              </g>
              <MochiShell clipId={clipId} />
              <EarBlush />
              <ellipse cx="77" cy="158" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.52" />
              <ellipse cx="179" cy="158" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.52" />
              <StandardEyes baseX={-1.5} baseY={-0.5} gazeX={gaze.x} gazeY={gaze.y} />
              <path d="M 122 151.5 Q 128 160.5 134 151.5 Z" fill={HIBI_COLORS.live} stroke={HIBI_COLORS.plumInk} strokeWidth="2.8" strokeLinejoin="round" />
              <path d="M 183 166 C 171 162 163 170 168 178 C 173 184 184 181 186 174" fill={HIBI_COLORS.mochiCream} stroke={HIBI_COLORS.plumInk} strokeWidth="4.5" strokeLinecap="round" />
            </g>
            <g className="hibi-acc-float">
              <polygon points={starPoints(51, 78, 10)} fill={HIBI_COLORS.mediaSoft} stroke={HIBI_COLORS.plumInk} strokeWidth="2.4" strokeLinejoin="round" />
              <Sparkle cx={194} cy={92} r={8.5} fill={HIBI_COLORS.liveSoft} />
              <path d="M 38 96 Q 43 87 52 84" stroke={HIBI_COLORS.plumInk} strokeWidth="3" strokeLinecap="round" />
            </g>
          </>
        )}

        {state === "peek" && (
          <>
            <g className="hibi-body-peek">
              <MochiShell clipId={clipId} peek />
              <EarBlush offsetY={6} />
              <ellipse cx="77" cy="162" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.5" />
              <ellipse cx="179" cy="162" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.5" />
              <StandardEyes cy={148} baseY={-1} gazeX={gaze.x} gazeY={gaze.y} />
              <path d="M 122 156 Q 125 160.8 128 157 Q 131 160.8 134 156" stroke={HIBI_COLORS.plumInk} strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
            </g>
            <rect x="44" y="186" width="168" height="14" rx="7" fill={HIBI_COLORS.translateSoft} stroke={HIBI_COLORS.plumInk} strokeWidth="5.2" />
            <rect x="52" y="189" width="152" height="4" rx="2" fill="#FFFFFF" opacity="0.55" />
            <ellipse cx="88" cy="187" rx="13.5" ry="9" fill={HIBI_COLORS.mochiCream} stroke={HIBI_COLORS.plumInk} strokeWidth="5.5" />
            <ellipse cx="88" cy="187.5" rx="6" ry="3.8" fill={HIBI_COLORS.earBlush} opacity="0.85" />
            <ellipse cx="168" cy="187" rx="13.5" ry="9" fill={HIBI_COLORS.mochiCream} stroke={HIBI_COLORS.plumInk} strokeWidth="5.5" />
            <ellipse cx="168" cy="187.5" rx="6" ry="3.8" fill={HIBI_COLORS.earBlush} opacity="0.85" />
            <g className="hibi-acc-float">
              <Sparkle cx={194} cy={96} r={8} fill={HIBI_COLORS.translateSoft} />
            </g>
          </>
        )}

        {state === "translate" && (
          <>
            <g className="hibi-body-breathe">
              <BaseFeet />
              <MochiShell clipId={clipId} />
              <EarBlush />
              <ellipse cx="77" cy="160" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.45" />
              <ellipse cx="179" cy="160" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.45" />
              <StandardEyes gazeX={gaze.x} gazeY={gaze.y} />
              <g fill="none" stroke={HIBI_COLORS.translate} strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="98" cy="144" r="17.5" fill="#DDD6FE" fillOpacity="0.18" />
                <circle cx="158" cy="144" r="17.5" fill="#DDD6FE" fillOpacity="0.18" />
                <path d="M 115.5 144 Q 128 139 140.5 144" />
                <path d="M 80.5 142 L 66 138" />
                <path d="M 175.5 142 L 190 138" />
              </g>
              <g fill="none" stroke={HIBI_COLORS.plumInk} strokeWidth="2" opacity="0.88">
                <circle cx="98" cy="144" r="19" />
                <circle cx="158" cy="144" r="19" />
              </g>
              <path d="M 122 154 Q 125 158.8 128 155 Q 131 158.8 134 154" stroke={HIBI_COLORS.plumInk} strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M 73 166 C 85 162 93 170 88 178 C 83 184 72 181 70 174" fill={HIBI_COLORS.mochiCream} stroke={HIBI_COLORS.plumInk} strokeWidth="4.5" strokeLinecap="round" />
              <g className="hibi-acc-lens">
                <line x1="206" y1="176" x2="219" y2="200" stroke={HIBI_COLORS.plumInk} strokeWidth="9.5" strokeLinecap="round" />
                <line x1="206" y1="176" x2="219" y2="200" stroke={HIBI_COLORS.translate} strokeWidth="4.5" strokeLinecap="round" />
                <circle cx="198" cy="162" r="15.5" fill={HIBI_COLORS.translateSoft} fillOpacity="0.9" stroke={HIBI_COLORS.plumInk} strokeWidth="5" />
                <path d="M 190 155 Q 195 151 201 152" stroke="#FFFFFF" strokeWidth="3" strokeLinecap="round" />
              </g>
              <ellipse cx="188" cy="175" rx="9" ry="7.5" fill={HIBI_COLORS.mochiCream} stroke={HIBI_COLORS.plumInk} strokeWidth="4.5" />
            </g>
            <g className="hibi-acc-float">
              <rect x="26" y="68" width="52" height="28" rx="10" fill={HIBI_COLORS.translate} stroke={HIBI_COLORS.plumInk} strokeWidth="4" />
              <g stroke="#FFFFFF" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" fill="none">
                <path d="M 35 77 L 46 76" />
                <path d="M 40 73 L 39 89" />
                <path d="M 44 80 C 41 89 33 90 34 84 C 35 79 46 79 47 85 C 47 88 44 90 41 90" />
                <path d="M 52 82 L 58 82 M 56 79 L 59 82 L 56 85" />
                <path d="M 62 88 L 66 76 L 70 88 M 63.5 84 L 68.5 84" />
              </g>
            </g>
          </>
        )}

        {state === "media" && (
          <>
            <g className="hibi-body-grooving">
              <path d="M 56 128 C 52 44 204 44 200 128" stroke={HIBI_COLORS.plumInk} strokeWidth="14" strokeLinecap="round" />
              <path d="M 56 128 C 52 44 204 44 200 128" stroke={HIBI_COLORS.media} strokeWidth="7.5" strokeLinecap="round" />
              <BaseFeet />
              <MochiShell clipId={clipId} />
              <EarBlush />
              <rect x="44" y="118" width="24" height="46" rx="12" fill={HIBI_COLORS.media} stroke={HIBI_COLORS.plumInk} strokeWidth="5.2" />
              <rect x="49" y="126" width="11" height="30" rx="5.5" fill={HIBI_COLORS.mediaSoft} />
              <rect x="188" y="118" width="24" height="46" rx="12" fill={HIBI_COLORS.media} stroke={HIBI_COLORS.plumInk} strokeWidth="5.2" />
              <rect x="196" y="126" width="11" height="30" rx="5.5" fill={HIBI_COLORS.mediaSoft} />
              <ellipse cx="77" cy="159" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.5" />
              <ellipse cx="179" cy="159" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.5" />
              <StandardEyes gazeX={gaze.x} gazeY={gaze.y} />
              <path d="M 122 152 Q 128 158 134 152" stroke={HIBI_COLORS.plumInk} strokeWidth="3.3" strokeLinecap="round" />
              <path d="M 73 166 C 85 162 93 170 88 178 C 83 184 72 181 70 174" fill={HIBI_COLORS.mochiCream} stroke={HIBI_COLORS.plumInk} strokeWidth="4.5" strokeLinecap="round" />
              <path d="M 183 166 C 171 162 163 170 168 178 C 173 184 184 181 186 174" fill={HIBI_COLORS.mochiCream} stroke={HIBI_COLORS.plumInk} strokeWidth="4.5" strokeLinecap="round" />
            </g>
            <g className="hibi-acc-notes" fill={HIBI_COLORS.media} stroke={HIBI_COLORS.plumInk} strokeWidth="2.6" strokeLinejoin="round" strokeLinecap="round">
              <ellipse cx="46" cy="74" rx="5.8" ry="4.4" transform="rotate(-18 46 74)" />
              <path d="M 51 73 L 51 52 L 62 57" fill="none" strokeWidth="3.6" />
              <ellipse cx="197" cy="72" rx="5.5" ry="4.2" transform="rotate(-18 197 72)" />
              <ellipse cx="212" cy="68" rx="5.5" ry="4.2" transform="rotate(-18 212 68)" />
              <path d="M 202 71 L 202 50 L 217 46 L 217 67" fill="none" strokeWidth="3.6" />
            </g>
          </>
        )}

        {state === "live" && (
          <>
            <g className="hibi-body-breathe">
              <BaseFeet />
              <MochiShell clipId={clipId} />
              <EarBlush />
              <ellipse cx="77" cy="159" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.58" />
              <ellipse cx="179" cy="159" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.58" />
              <g className="hibi-eyes-blink" style={{ transform: `translate(${gaze.x.toFixed(2)}px, ${gaze.y.toFixed(2)}px)` }}>
                <ellipse cx="98" cy="144" rx="9.8" ry="11.4" fill={HIBI_COLORS.plumInk} />
                <polygon points={starPoints(98, 143, 6.2)} fill={HIBI_COLORS.mediaSoft} />
                <circle cx="94.5" cy="138.8" r="2.1" fill="#FFFFFF" />
                <ellipse cx="158" cy="144" rx="9.8" ry="11.4" fill={HIBI_COLORS.plumInk} />
                <polygon points={starPoints(158, 143, 6.2)} fill={HIBI_COLORS.mediaSoft} />
                <circle cx="154.5" cy="138.8" r="2.1" fill="#FFFFFF" />
              </g>
              <path d="M 122 151.5 Q 128 160.5 134 151.5 Z" fill={HIBI_COLORS.live} stroke={HIBI_COLORS.plumInk} strokeWidth="2.8" strokeLinejoin="round" />
              <path d="M 73 166 C 85 162 93 170 88 178 C 83 184 72 181 70 174" fill={HIBI_COLORS.mochiCream} stroke={HIBI_COLORS.plumInk} strokeWidth="4.5" strokeLinecap="round" />
              <g className="hibi-acc-penlight">
                <circle cx="204" cy="126" r="15" fill={HIBI_COLORS.liveSoft} opacity="0.65" />
                <rect x="194" y="122" width="12" height="32" rx="6" transform="rotate(18 200 138)" fill={HIBI_COLORS.live} stroke={HIBI_COLORS.plumInk} strokeWidth="4.5" />
                <rect x="189" y="152" width="10" height="16" rx="4" transform="rotate(18 194 160)" fill="#FFFFFF" stroke={HIBI_COLORS.plumInk} strokeWidth="4.2" />
                <Sparkle cx={216} cy={110} r={6.5} fill={HIBI_COLORS.mediaSoft} />
              </g>
              <ellipse cx="186" cy="166" rx="9" ry="7.5" fill={HIBI_COLORS.mochiCream} stroke={HIBI_COLORS.plumInk} strokeWidth="4.5" />
            </g>
            <g className="hibi-acc-float">
              <rect x="166" y="42" width="56" height="24" rx="12" fill={HIBI_COLORS.live} stroke={HIBI_COLORS.plumInk} strokeWidth="3.8" />
              <circle cx="177" cy="54" r="3.6" fill="#FFFFFF" />
              <g stroke="#FFFFFF" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" fill="none">
                <path d="M 184 49.5 L 184 58.5 L 188.5 58.5" />
                <path d="M 192.5 49.5 L 192.5 58.5" />
                <path d="M 196.5 49.5 L 199.5 58.5 L 202.5 49.5" />
                <path d="M 211 49.5 L 206.5 49.5 L 206.5 58.5 L 211 58.5 M 206.5 54 L 210 54" />
              </g>
            </g>
          </>
        )}

        {state === "water" && (
          <>
            <g className="hibi-body-breathe">
              <BaseFeet leftX={94} rightX={162} />
              <MochiShell clipId={clipId} />
              <EarBlush />
              <ellipse cx="77" cy="153" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.5" />
              <ellipse cx="179" cy="153" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.5" />
              <StandardEyes cy={140} gazeX={gaze.x} gazeY={gaze.y} />
              <path d="M 122 148 Q 128 154 134 148" stroke={HIBI_COLORS.plumInk} strokeWidth="3.3" strokeLinecap="round" />
              <g className="hibi-acc-cup">
                <path d="M 142 164 L 151 140 L 160 137" stroke={HIBI_COLORS.plumInk} strokeWidth="7.5" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M 142 164 L 151 140 L 160 137" stroke="#FFFFFF" strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M 146 154 L 149 147" stroke={HIBI_COLORS.water} strokeWidth="4.2" />
                <path d="M 103 163 L 153 163 L 146 206 Q 128 210 110 206 Z" fill={HIBI_COLORS.waterSoft} stroke={HIBI_COLORS.plumInk} strokeWidth="4.8" strokeLinejoin="round" />
                <path d="M 107 177 Q 128 171 149 177 L 145 204 Q 128 208 111 204 Z" fill={HIBI_COLORS.water} />
                <rect x="100" y="160" width="56" height="8" rx="4" fill="#FFFFFF" stroke={HIBI_COLORS.plumInk} strokeWidth="4.2" />
                <circle cx="120" cy="189" r="3" fill="#FFFFFF" opacity="0.8" />
                <circle cx="136" cy="195" r="2.2" fill="#FFFFFF" opacity="0.8" />
              </g>
              <path d="M 73 166 C 89 162 101 170 96 179 C 91 187 77 183 73 176" fill={HIBI_COLORS.mochiCream} stroke={HIBI_COLORS.plumInk} strokeWidth="4.8" strokeLinecap="round" />
              <path d="M 183 166 C 167 162 155 170 160 179 C 165 187 179 183 183 176" fill={HIBI_COLORS.mochiCream} stroke={HIBI_COLORS.plumInk} strokeWidth="4.8" strokeLinecap="round" />
            </g>
            <g className="hibi-acc-float">
              <path d="M 52 106 C 52 106 43 118 43 124 A 9 9 0 0 0 61 124 C 61 118 52 106 52 106 Z" fill={HIBI_COLORS.water} stroke={HIBI_COLORS.plumInk} strokeWidth="3.6" strokeLinejoin="round" />
              <circle cx="49" cy="122" r="2" fill="#FFFFFF" />
              <path d="M 204 94 C 204 94 197 104 197 109 A 7 7 0 0 0 211 109 C 211 104 204 94 204 94 Z" fill={HIBI_COLORS.waterSoft} stroke={HIBI_COLORS.plumInk} strokeWidth="3.2" strokeLinejoin="round" />
            </g>
          </>
        )}

        {state === "sleep" && (
          <g className="hibi-body-sleep">
            <MochiShell clipId={clipId} />
            <EarBlush />
            <ellipse cx="77" cy="158" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.56" />
            <ellipse cx="179" cy="158" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.56" />
            <g stroke={HIBI_COLORS.plumInk} strokeWidth="3.8" strokeLinecap="round" fill="none">
              <path d="M 89 144 Q 98 151 107 144" />
              <path d="M 149 144 Q 158 151 167 144" />
            </g>
            <circle cx="128" cy="153" r="3.4" fill={HIBI_COLORS.cheekRose} stroke={HIBI_COLORS.plumInk} strokeWidth="2.6" />
            <path d="M 56 164 Q 128 176 200 164 C 202 188 182 208 128 208 C 74 208 54 188 56 164 Z" fill={HIBI_COLORS.translateSoft} stroke={HIBI_COLORS.plumInk} strokeWidth="5.5" strokeLinejoin="round" />
            <path d="M 58 164 Q 128 176 198 164 L 198 174 Q 128 186 58 174 Z" fill="#FFFFFF" opacity="0.72" stroke={HIBI_COLORS.plumInk} strokeWidth="3.8" strokeLinejoin="round" />
            <circle cx="98" cy="190" r="4" fill={HIBI_COLORS.translate} opacity="0.4" />
            <circle cx="158" cy="190" r="4" fill={HIBI_COLORS.translate} opacity="0.4" />
            <circle cx="143" cy="153" r="9.5" fill={HIBI_COLORS.waterSoft} fillOpacity="0.75" stroke={HIBI_COLORS.plumInk} strokeWidth="2.6" />
            <circle cx="140" cy="150" r="2.2" fill="#FFFFFF" />
            <g className="hibi-acc-zzz" stroke={HIBI_COLORS.translate} strokeWidth="3.6" strokeLinecap="round" strokeLinejoin="round" fill="none">
              <path d="M 178 72 L 190 72 L 178 86 L 190 86" />
              <path d="M 197 56 L 207 56 L 197 67 L 207 67" strokeWidth="3.1" />
            </g>
          </g>
        )}

        {state === "confused" && (
          <g className="hibi-body-tilt" transform="rotate(5.5 128 156)">
            <BaseFeet />
            <MochiShell clipId={clipId} />
            <EarBlush />
            <ellipse cx="77" cy="158" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.45" />
            <ellipse cx="179" cy="158" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.45" />
            <StandardEyes baseX={1.5} baseY={-1} gazeX={gaze.x} gazeY={gaze.y} />
            <path d="M 91 129 L 105 132" stroke={HIBI_COLORS.plumInk} strokeWidth="3" strokeLinecap="round" />
            <path d="M 151 132 L 165 129" stroke={HIBI_COLORS.plumInk} strokeWidth="3" strokeLinecap="round" />
            <path d="M 121.5 154 Q 124.7 151 128 154 Q 131.3 157 134.5 154" stroke={HIBI_COLORS.plumInk} strokeWidth="3.1" strokeLinecap="round" />
            <path d="M 73 166 C 85 162 93 170 88 178 C 83 184 72 181 70 174" fill={HIBI_COLORS.mochiCream} stroke={HIBI_COLORS.plumInk} strokeWidth="4.5" strokeLinecap="round" />
            <path d="M 183 166 C 171 162 163 170 168 178 C 173 184 184 181 186 174" fill={HIBI_COLORS.mochiCream} stroke={HIBI_COLORS.plumInk} strokeWidth="4.5" strokeLinecap="round" />
            <path d="M 183 118 C 183 118 176 128 176 133 A 7 7 0 0 0 190 133 C 190 128 183 118 183 118 Z" fill={HIBI_COLORS.water} stroke={HIBI_COLORS.plumInk} strokeWidth="3.2" />
            <circle cx="181" cy="132" r="1.8" fill="#FFFFFF" />
            <g className="hibi-acc-float">
              <path d="M 184 62 C 184 52 200 50 202 59 C 204 66 193 69 193 76" stroke={HIBI_COLORS.plumInk} strokeWidth="8.5" strokeLinecap="round" />
              <path d="M 184 62 C 184 52 200 50 202 59 C 204 66 193 69 193 76" stroke={HIBI_COLORS.translate} strokeWidth="4.4" strokeLinecap="round" />
              <circle cx="193" cy="87" r="3.4" fill={HIBI_COLORS.translate} stroke={HIBI_COLORS.plumInk} strokeWidth="2.6" />
            </g>
          </g>
        )}

        {state === "celebrate" && (
          <>
            <g className="hibi-body-jump" transform="translate(0 -9)">
              <BaseFeet />
              <path d="M 68 134 C 46 116 42 93 56 89 C 66 86 76 101 75 119" fill={HIBI_COLORS.mochiCream} stroke={HIBI_COLORS.plumInk} strokeWidth="6" strokeLinecap="round" />
              <path d="M 188 134 C 210 116 214 93 200 89 C 190 86 180 101 181 119" fill={HIBI_COLORS.mochiCream} stroke={HIBI_COLORS.plumInk} strokeWidth="6" strokeLinecap="round" />
              <MochiShell clipId={clipId} />
              <EarBlush />
              <ellipse cx="77" cy="157" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.65" />
              <ellipse cx="179" cy="157" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.65" />
              <g stroke={HIBI_COLORS.plumInk} strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" fill="none">
                <path d="M 88 145 Q 98 133 108 145" />
                <path d="M 148 145 Q 158 133 168 145" />
              </g>
              <path d="M 122 150.5 Q 128 159.5 134 150.5 Z" fill={HIBI_COLORS.live} stroke={HIBI_COLORS.plumInk} strokeWidth="2.8" strokeLinejoin="round" />
            </g>
            <g className="hibi-acc-confetti">
              <circle cx="48" cy="70" r="5" fill={HIBI_COLORS.live} stroke={HIBI_COLORS.plumInk} strokeWidth="2" />
              <circle cx="208" cy="76" r="4.5" fill={HIBI_COLORS.water} stroke={HIBI_COLORS.plumInk} strokeWidth="2" />
              <rect x="64" y="45" width="9" height="9" rx="2.5" transform="rotate(20 68 49)" fill={HIBI_COLORS.mediaSoft} stroke={HIBI_COLORS.plumInk} strokeWidth="2" />
              <rect x="182" y="46" width="9" height="9" rx="2.5" transform="rotate(-18 186 50)" fill={HIBI_COLORS.matcha} stroke={HIBI_COLORS.plumInk} strokeWidth="2" />
              <Sparkle cx={128} cy={39} r={8.5} fill={HIBI_COLORS.translateSoft} />
              <polygon points={starPoints(210, 126, 8)} fill={HIBI_COLORS.liveSoft} stroke={HIBI_COLORS.plumInk} strokeWidth="2.4" strokeLinejoin="round" />
              <polygon points={starPoints(44, 134, 7)} fill={HIBI_COLORS.mediaSoft} stroke={HIBI_COLORS.plumInk} strokeWidth="2.4" strokeLinejoin="round" />
            </g>
          </>
        )}
      </svg>
    </div>
  );
}
