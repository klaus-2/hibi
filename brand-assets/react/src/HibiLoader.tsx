import { HIBI_COLORS, MOCHI_BODY_PATH } from "./palette";
import type { HibiLoaderProps } from "./types";

/**
 * Kawaii loading indicator: either a hopping mini Hibi mochi or a blushing glowing pill.
 */
export function HibiLoader({
  size = 56,
  variant = "hop",
  label = "Carregando",
  className = "",
}: HibiLoaderProps) {
  if (variant === "pill") {
    return (
      <div
        role="status"
        aria-label={label}
        className={`inline-flex items-center gap-2 ${className}`.trim()}
      >
        <svg
          width={size * 1.65}
          height={size * 0.72}
          viewBox="0 0 112 48"
          fill="none"
          aria-hidden="true"
        >
          <rect
            x="4"
            y="6"
            width="104"
            height="36"
            rx="18"
            fill={HIBI_COLORS.mochiCream}
            stroke={HIBI_COLORS.plumInk}
            strokeWidth="3.5"
          />
          <rect x="8" y="10" width="96" height="28" rx="14" fill={HIBI_COLORS.translateSoft} opacity="0.45" />
          <g className="hibi-loader-pill-dot">
            <ellipse cx="42" cy="24" rx="4.2" ry="5.2" fill={HIBI_COLORS.plumInk} />
            <circle cx="40.6" cy="22" r="1.5" fill="#FFFFFF" />
            <ellipse cx="70" cy="24" rx="4.2" ry="5.2" fill={HIBI_COLORS.plumInk} />
            <circle cx="68.6" cy="22" r="1.5" fill="#FFFFFF" />
            <ellipse cx="30" cy="30" rx="5.5" ry="3.2" fill={HIBI_COLORS.cheekRose} opacity="0.55" />
            <ellipse cx="82" cy="30" rx="5.5" ry="3.2" fill={HIBI_COLORS.cheekRose} opacity="0.55" />
            <path
              d="M 52 27.5 Q 54 30.5 56 28 Q 58 30.5 60 27.5"
              stroke={HIBI_COLORS.plumInk}
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        </svg>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-label={label}
      className={`inline-flex flex-col items-center justify-center ${className}`.trim()}
    >
      <svg width={size} height={size} viewBox="0 0 256 256" fill="none" aria-hidden="true">
        <ellipse cx="128" cy="218" rx="40" ry="7" fill={HIBI_COLORS.plumInk} opacity="0.14" />
        <g className="hibi-loader-hop">
          <path
            d={MOCHI_BODY_PATH}
            fill={HIBI_COLORS.mochiCream}
            stroke={HIBI_COLORS.plumInk}
            strokeWidth="7.5"
            strokeLinejoin="round"
          />
          <ellipse cx="93" cy="74" rx="6.2" ry="6.8" transform="rotate(-14 93 74)" fill={HIBI_COLORS.earBlush} />
          <ellipse cx="163" cy="74" rx="6.2" ry="6.8" transform="rotate(14 163 74)" fill={HIBI_COLORS.earBlush} />
          <ellipse cx="77" cy="158" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.52" />
          <ellipse cx="179" cy="158" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.52" />
          <ellipse cx="98" cy="144" rx="9" ry="10.8" fill={HIBI_COLORS.plumInk} />
          <circle cx="95.2" cy="140.4" r="3.2" fill="#FFFFFF" />
          <circle cx="101" cy="148.2" r="1.4" fill="#FFFFFF" />
          <ellipse cx="158" cy="144" rx="9" ry="10.8" fill={HIBI_COLORS.plumInk} />
          <circle cx="155.2" cy="140.4" r="3.2" fill="#FFFFFF" />
          <circle cx="161" cy="148.2" r="1.4" fill="#FFFFFF" />
          <path
            d="M 122 152 Q 125 156.8 128 153 Q 131 156.8 134 152"
            stroke={HIBI_COLORS.plumInk}
            strokeWidth="3.4"
            strokeLinecap="round"
          />
        </g>
      </svg>
    </div>
  );
}
