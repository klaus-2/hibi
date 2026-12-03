import { useId } from "react";
import { HIBI_COLORS, MOCHI_BODY_PATH } from "./palette";
import type {
  HibiAppIconProps,
  HibiLogoProps,
  HibiModuleIconProps,
  HibiTrayIconProps,
} from "./types";

export function HibiAppIcon({ variant = "light", size = 64, className = "" }: HibiAppIconProps) {
  const uid = useId().replace(/:/g, "");
  const isDark = variant === "dark";
  const bgId = `app-bg-${uid}`;
  const clipId = `app-clip-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 256 256" fill="none" className={className} aria-label="Hibi app icon">
      <defs>
        {isDark ? (
          <linearGradient id={bgId} x1="20" y1="16" x2="236" y2="240" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#27223B" />
            <stop offset="55%" stopColor="#1B1926" />
            <stop offset="100%" stopColor="#12111A" />
          </linearGradient>
        ) : (
          <linearGradient id={bgId} x1="20" y1="16" x2="236" y2="240" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#DDD6FE" />
            <stop offset="52%" stopColor="#FFF5F8" />
            <stop offset="100%" stopColor="#BAE6FD" />
          </linearGradient>
        )}
        <clipPath id={clipId}>
          <path d={MOCHI_BODY_PATH} />
        </clipPath>
      </defs>
      <rect x="14" y="14" width="228" height="228" rx="56" fill={`url(#${bgId})`} />
      <rect
        x="16"
        y="16"
        width="224"
        height="224"
        rx="54"
        stroke={isDark ? "#8B7CFF" : "#FFFFFF"}
        strokeOpacity={isDark ? 0.42 : 0.85}
        strokeWidth="4"
      />
      <g transform="translate(128 134) scale(1.26) translate(-128 -134)">
        <path d={MOCHI_BODY_PATH} fill={HIBI_COLORS.mochiCream} />
        <g clipPath={`url(#${clipId})`}>
          <path d="M 52 175 Q 128 193 204 175 L 204 214 L 52 214 Z" fill={HIBI_COLORS.mochiShadow} opacity="0.92" />
          <ellipse cx="98" cy="94" rx="15" ry="7" transform="rotate(-20 98 94)" fill="#FFFFFF" opacity="0.72" />
        </g>
        <path d={MOCHI_BODY_PATH} stroke={HIBI_COLORS.plumInk} strokeWidth="6.5" strokeLinecap="round" strokeLinejoin="round" />
        <ellipse cx="93" cy="74" rx="6.2" ry="6.8" transform="rotate(-14 93 74)" fill={HIBI_COLORS.earBlush} />
        <ellipse cx="163" cy="74" rx="6.2" ry="6.8" transform="rotate(14 163 74)" fill={HIBI_COLORS.earBlush} />
        <ellipse cx="77" cy="158" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.54" />
        <ellipse cx="179" cy="158" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.54" />
        <ellipse cx="98" cy="144" rx="9" ry="10.8" fill={HIBI_COLORS.plumInk} />
        <circle cx="95.1" cy="140.2" r="3.3" fill="#FFFFFF" />
        <circle cx="101" cy="148.2" r="1.5" fill="#FFFFFF" />
        <ellipse cx="158" cy="144" rx="9" ry="10.8" fill={HIBI_COLORS.plumInk} />
        <circle cx="155.1" cy="140.2" r="3.3" fill="#FFFFFF" />
        <circle cx="161" cy="148.2" r="1.5" fill="#FFFFFF" />
        <path d="M 122 152 Q 125 157 128 153 Q 131 157 134 152" stroke={HIBI_COLORS.plumInk} strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </svg>
  );
}

export function HibiTrayIcon({ variant = "light", size = 16, className = "" }: HibiTrayIconProps) {
  const uid = useId().replace(/:/g, "");
  const maskId = `tray-m-${uid}`;
  const fg = variant === "dark" ? HIBI_COLORS.plumInk : "#FFFFFF";
  const hasBadge = variant === "live" || variant === "water" || variant === "translate";

  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" className={className} aria-label={`Hibi tray icon (${variant})`}>
      <defs>
        <mask id={maskId}>
          <rect x="0" y="0" width="32" height="32" fill="black" />
          <path d="M 11.5 7.5 Q 16 6.8 20.5 7.5 C 21.2 2.4 26.4 2.4 26.6 8.6 C 28.8 12.2 29.5 16.4 29.2 19.8 C 28.8 26.4 24.4 29.5 16 29.5 C 7.6 29.5 3.2 26.4 2.8 19.8 C 2.5 16.4 3.2 12.2 5.4 8.6 C 5.6 2.4 10.8 2.4 11.5 7.5 Z" fill="white" />
          <ellipse cx="10.8" cy="19.5" rx="2.2" ry="2.8" fill="black" />
          <ellipse cx="21.2" cy="19.5" rx="2.2" ry="2.8" fill="black" />
          {hasBadge && <circle cx="25" cy="25" r="7" fill="black" />}
        </mask>
      </defs>
      <rect x="0" y="0" width="32" height="32" fill={fg} mask={`url(#${maskId})`} />
      {variant === "live" && <circle cx="25" cy="25" r="5" fill={HIBI_COLORS.live} />}
      {variant === "water" && (
        <path d="M 25 19 C 25 19 20.5 24 20.5 26.8 A 4.5 4.5 0 0 0 29.5 26.8 C 29.5 24 25 19 25 19 Z" fill={HIBI_COLORS.water} />
      )}
      {variant === "translate" && (
        <path d="M 25 18.5 Q 26.4 23.6 31.5 25 Q 26.4 26.4 25 31.5 Q 23.6 26.4 18.5 25 Q 23.6 23.6 25 18.5 Z" fill={HIBI_COLORS.translate} />
      )}
    </svg>
  );
}

export function HibiModuleIcon({ name, size = 32, className = "" }: HibiModuleIconProps) {
  const s = HIBI_COLORS.plumInk;
  const sw = "3.2";

  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" className={className} aria-label={`Hibi module icon (${name})`}>
      {name === "translate" && (
        <>
          <path d="M 7 11 C 7 7.7 9.7 5 13 5 L 35 5 C 38.3 5 41 7.7 41 11 L 41 27 C 41 30.3 38.3 33 35 33 L 19 33 L 10 41 L 12 33 C 9 32.4 7 30 7 27 Z" fill={HIBI_COLORS.translateSoft} stroke={s} strokeWidth={sw} strokeLinejoin="round" />
          <g stroke={HIBI_COLORS.translate} strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" fill="none">
            <path d="M 18 14 L 30 13" />
            <path d="M 23.5 10.5 L 22.5 27.5" />
            <path d="M 28.5 18 C 25.5 27.5 16.5 28 17.5 21.5 C 18.5 16 30.5 16.5 31 23 C 31.3 26.5 28 28.5 24.5 28" />
          </g>
        </>
      )}
      {name === "manga-lens" && (
        <>
          <rect x="6" y="7" width="32" height="32" rx="9" fill={HIBI_COLORS.translateSoft} fillOpacity="0.72" stroke={s} strokeWidth={sw} />
          <path d="M 12 16 L 12 13 L 15 13 M 29 13 L 32 13 L 32 16 M 12 30 L 12 33 L 15 33" stroke={HIBI_COLORS.translate} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="23" cy="23" r="8.5" fill="#FFFFFF" fillOpacity="0.85" stroke={s} strokeWidth={sw} />
          <path d="M 29.5 29.5 L 39 39" stroke={s} strokeWidth="5.2" strokeLinecap="round" />
          <path d="M 29.5 29.5 L 39 39" stroke={HIBI_COLORS.translate} strokeWidth="2.4" strokeLinecap="round" />
          <path d="M 38 7 Q 39 10.5 42.5 11.5 Q 39 12.5 38 16 Q 37 12.5 33.5 11.5 Q 37 10.5 38 7 Z" fill={HIBI_COLORS.translate} />
        </>
      )}
      {name === "media" && (
        <>
          <path d="M 10 26 C 10 15 38 15 38 26" stroke={s} strokeWidth="3.6" strokeLinecap="round" />
          <rect x="6" y="23" width="9" height="15" rx="4.5" fill={HIBI_COLORS.media} stroke={s} strokeWidth={sw} />
          <rect x="33" y="23" width="9" height="15" rx="4.5" fill={HIBI_COLORS.media} stroke={s} strokeWidth={sw} />
          <circle cx="24" cy="29" r="9.5" fill={HIBI_COLORS.mediaSoft} stroke={s} strokeWidth="2.8" />
          <ellipse cx="22.5" cy="31.5" rx="2.7" ry="2" transform="rotate(-18 22.5 31.5)" fill={s} />
          <path d="M 24.8 31 L 24.8 23.5 L 29 25" stroke={s} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
      {name === "live" && (
        <>
          <rect x="7" y="13" width="34" height="26" rx="8" fill={HIBI_COLORS.liveSoft} stroke={s} strokeWidth={sw} />
          <path d="M 18 13 L 14 7 M 30 13 L 34 7" stroke={s} strokeWidth="3" strokeLinecap="round" />
          <path d="M 24 19.5 L 26.2 24 L 31 24.7 L 27.5 28.1 L 28.3 32.9 L 24 30.6 L 19.7 32.9 L 20.5 28.1 L 17 24.7 L 21.8 24 Z" fill={HIBI_COLORS.live} stroke={s} strokeWidth="2.4" strokeLinejoin="round" />
          <circle cx="38" cy="11" r="4.5" fill={HIBI_COLORS.live} stroke={s} strokeWidth="2.4" />
        </>
      )}
      {name === "water" && (
        <>
          <path d="M 13 13 L 35 13 L 32 39 Q 24 42 16 39 Z" fill={HIBI_COLORS.waterSoft} stroke={s} strokeWidth={sw} strokeLinejoin="round" />
          <path d="M 14.8 24 Q 24 20.5 33.2 24 L 31.4 38.2 Q 24 40.5 16.6 38.2 Z" fill={HIBI_COLORS.water} />
          <path d="M 27 13 L 31 6 L 36 6" stroke={s} strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="20.5" cy="30" r="1.8" fill={s} />
          <circle cx="27.5" cy="30" r="1.8" fill={s} />
          <path d="M 22.2 32.8 Q 24 34.8 25.8 32.8" stroke={s} strokeWidth="2" strokeLinecap="round" />
        </>
      )}
      {name === "hud" && (
        <>
          <rect x="5" y="16" width="38" height="22" rx="11" fill={HIBI_COLORS.translateSoft} stroke={s} strokeWidth={sw} />
          <path d="M 18 16 C 17 10 20 7.5 21.5 11 Q 24 10 26.5 11 C 28 7.5 31 10 30 16 Z" fill={HIBI_COLORS.mochiCream} stroke={s} strokeWidth="2.8" strokeLinejoin="round" />
          <circle cx="15" cy="27" r="3.5" fill={HIBI_COLORS.translate} />
          <circle cx="24" cy="27" r="3.5" fill={HIBI_COLORS.live} />
          <circle cx="33" cy="27" r="3.5" fill={HIBI_COLORS.water} />
        </>
      )}
      {name === "plugins" && (
        <>
          <path d="M 12 15 L 18 15 A 4 4 0 0 1 26 15 L 33 15 L 33 22 A 4 4 0 0 1 33 30 L 33 37 L 12 37 Z" fill={HIBI_COLORS.matchaSoft} stroke={s} strokeWidth={sw} strokeLinejoin="round" />
          <circle cx="22.5" cy="26" r="4.5" fill={HIBI_COLORS.matcha} stroke={s} strokeWidth="2.5" />
        </>
      )}
      {name === "settings" && (
        <>
          <path d="M 24 8 L 28 11 L 34 10 L 36 15 L 40 19 L 38 24 L 40 29 L 36 33 L 34 38 L 28 37 L 24 40 L 20 37 L 14 38 L 12 33 L 8 29 L 10 24 L 8 19 L 12 15 L 14 10 L 20 11 Z" fill={HIBI_COLORS.translateSoft} stroke={s} strokeWidth={sw} strokeLinejoin="round" />
          <circle cx="24" cy="24" r="7" fill={HIBI_COLORS.mochiCream} stroke={s} strokeWidth={sw} />
          <circle cx="24" cy="24" r="2.6" fill={HIBI_COLORS.translate} />
        </>
      )}
      {name === "shortcuts" && (
        <>
          <rect x="7" y="13" width="34" height="27" rx="8" fill={HIBI_COLORS.mochiShadow} stroke={s} strokeWidth={sw} />
          <rect x="10" y="9" width="28" height="23" rx="6.5" fill={HIBI_COLORS.mochiCream} stroke={s} strokeWidth={sw} />
          <path d="M 24 14.5 Q 25.4 19 29.5 20.5 Q 25.4 22 24 26.5 Q 22.6 22 18.5 20.5 Q 22.6 19 24 14.5 Z" fill={HIBI_COLORS.translate} stroke={s} strokeWidth="1.8" strokeLinejoin="round" />
        </>
      )}
      {name === "theme" && (
        <>
          <circle cx="21" cy="26" r="13" fill={HIBI_COLORS.translateSoft} stroke={s} strokeWidth={sw} />
          <path d="M 24 16 C 18 16 14 21 15 27 C 16 32 21 35 27 33 C 22 32 20 27 21 22 C 21.8 18.5 23 17 24 16 Z" fill={HIBI_COLORS.translate} stroke={s} strokeWidth="2.4" strokeLinejoin="round" />
          <circle cx="35" cy="14" r="6" fill={HIBI_COLORS.mediaSoft} stroke={s} strokeWidth="2.8" />
        </>
      )}
    </svg>
  );
}

export function HibiLogo({ variant = "horizontal-light", width = 200, className = "" }: HibiLogoProps) {
  const isDark = variant.endsWith("-dark") || variant === "readme-badge";
  const ink = isDark ? "#FFFDF7" : HIBI_COLORS.plumInk;
  const isVertical = variant.startsWith("vertical");

  if (isVertical) {
    return (
      <svg width={width} height={width} viewBox="0 0 220 220" fill="none" className={className} aria-label="Hibi logo">
        <g transform="translate(46 10) scale(0.5)">
          <rect x="14" y="14" width="228" height="228" rx="56" fill={isDark ? HIBI_COLORS.darkSquircle : HIBI_COLORS.translateSoft} stroke={isDark ? "#8B7CFF" : "#FFFFFF"} strokeWidth="6" />
          <path d={MOCHI_BODY_PATH} fill={HIBI_COLORS.mochiCream} stroke={HIBI_COLORS.plumInk} strokeWidth="7" strokeLinejoin="round" />
          <ellipse cx="77" cy="158" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.52" />
          <ellipse cx="179" cy="158" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.52" />
          <ellipse cx="98" cy="144" rx="9" ry="10.8" fill={HIBI_COLORS.plumInk} />
          <circle cx="95" cy="140" r="3.2" fill="#FFFFFF" />
          <ellipse cx="158" cy="144" rx="9" ry="10.8" fill={HIBI_COLORS.plumInk} />
          <circle cx="155" cy="140" r="3.2" fill="#FFFFFF" />
          <path d="M 122 152 Q 125 157 128 153 Q 131 157 134 152" stroke={HIBI_COLORS.plumInk} strokeWidth="3.5" strokeLinecap="round" />
        </g>
        <g transform="translate(24 142)" stroke={ink} strokeWidth="8" strokeLinecap="round" strokeLinejoin="round" fill="none">
          <path d="M 10 12 L 10 56" />
          <path d="M 10 34 C 12 24 28 24 28 36 L 28 56" />
          <path d="M 44 29 L 44 56" />
          <path d="M 62 12 L 62 56" />
          <path d="M 62 34 C 66 24 84 26 84 41 C 84 55 66 58 62 49" />
          <path d="M 100 29 L 100 56" />
          <circle cx="44" cy="14" r="5.2" fill={HIBI_COLORS.live} stroke={ink} strokeWidth="2.4" />
          <circle cx="100" cy="14" r="5.2" fill={HIBI_COLORS.water} stroke={ink} strokeWidth="2.4" />
        </g>
        <g transform="translate(148 160)">
          <rect x="0" y="0" width="32" height="32" rx="8" fill={HIBI_COLORS.live} stroke={HIBI_COLORS.plumInk} strokeWidth="2.4" />
          <g stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none">
            <rect x="6.5" y="5" width="19" height="9.5" rx="2" />
            <line x1="6.5" y1="9.7" x2="25.5" y2="9.7" />
            <path d="M 12 18 L 9.5 23.5" />
            <path d="M 11.5 20.5 L 21 20 L 16.5 27.5" />
            <path d="M 14.5 24 L 20 28" />
          </g>
        </g>
      </svg>
    );
  }

  return (
    <svg width={width} height={Math.round(width * 0.3)} viewBox="0 0 320 96" fill="none" className={className} aria-label="Hibi logo">
      <g transform="translate(10 10) scale(0.296)">
        <rect x="14" y="14" width="228" height="228" rx="56" fill={isDark ? HIBI_COLORS.darkSquircle : HIBI_COLORS.translateSoft} stroke={isDark ? "#8B7CFF" : HIBI_COLORS.plumInk} strokeWidth="8" />
        <path d={MOCHI_BODY_PATH} fill={HIBI_COLORS.mochiCream} stroke={HIBI_COLORS.plumInk} strokeWidth="7.5" strokeLinejoin="round" />
        <ellipse cx="77" cy="158" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.52" />
        <ellipse cx="179" cy="158" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity="0.52" />
        <ellipse cx="98" cy="144" rx="9" ry="10.8" fill={HIBI_COLORS.plumInk} />
        <circle cx="95" cy="140" r="3.2" fill="#FFFFFF" />
        <ellipse cx="158" cy="144" rx="9" ry="10.8" fill={HIBI_COLORS.plumInk} />
        <circle cx="155" cy="140" r="3.2" fill="#FFFFFF" />
        <path d="M 122 152 Q 125 157 128 153 Q 131 157 134 152" stroke={HIBI_COLORS.plumInk} strokeWidth="3.6" strokeLinecap="round" />
      </g>
      <g transform="translate(102 15)">
        <g stroke={ink} strokeWidth="8" strokeLinecap="round" strokeLinejoin="round" fill="none">
          <path d="M 10 12 L 10 56" />
          <path d="M 10 34 C 12 24 28 24 28 36 L 28 56" />
          <path d="M 44 29 L 44 56" />
          <path d="M 62 12 L 62 56" />
          <path d="M 62 34 C 66 24 84 26 84 41 C 84 55 66 58 62 49" />
          <path d="M 100 29 L 100 56" />
        </g>
        <circle cx="44" cy="14" r="5.2" fill={HIBI_COLORS.live} stroke={ink} strokeWidth="2.4" />
        <circle cx="100" cy="14" r="5.2" fill={HIBI_COLORS.water} stroke={ink} strokeWidth="2.4" />
      </g>
      <g transform="translate(236 30)">
        <rect x="0" y="0" width="36" height="36" rx="9" fill={HIBI_COLORS.live} stroke={HIBI_COLORS.plumInk} strokeWidth="2.4" />
        <g stroke="#FFFFFF" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" fill="none">
          <rect x="7.5" y="6" width="21" height="10.5" rx="2" />
          <line x1="7.5" y1="11.2" x2="28.5" y2="11.2" />
          <path d="M 14 20.5 L 10.8 26.5" />
          <path d="M 13.5 23 L 23.5 22.5 L 18.5 30.5" />
          <path d="M 16.5 26.5 L 22 31" />
        </g>
      </g>
    </svg>
  );
}
