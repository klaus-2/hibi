import { useId } from "react";

export function HibiLogo({ size = 24 }: { size?: number }) {
  const gradId = `hibi-kawaii-${useId().replace(/:/g, "")}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 256 256"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <defs>
        <linearGradient id={gradId} x1="20" y1="16" x2="236" y2="240" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#DDD6FE" />
          <stop offset="52%" stopColor="#FFF5F8" />
          <stop offset="100%" stopColor="#BAE6FD" />
        </linearGradient>
      </defs>
      <rect x="14" y="14" width="228" height="228" rx="56" fill={`url(#${gradId})`} />
      <rect x="16" y="16" width="224" height="224" rx="54" stroke="#FFFFFF" strokeOpacity="0.85" strokeWidth="4" />
      <g transform="translate(128 134) scale(1.24) translate(-128 -134)">
        <path
          d="M 107 77 Q 128 73 149 77 C 150 56 175 55 177 80 C 192 98 198 126 196 150 C 194 184 172 206 128 206 C 84 206 62 184 60 150 C 58 126 64 98 79 80 C 81 55 106 56 107 77 Z"
          fill="#FFFDF7"
          stroke="#2A2338"
          strokeWidth="7.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <ellipse cx="93" cy="74" rx="6.2" ry="6.8" transform="rotate(-14 93 74)" fill="#F9E2E8" />
        <ellipse cx="163" cy="74" rx="6.2" ry="6.8" transform="rotate(14 163 74)" fill="#F9E2E8" />
        <ellipse cx="77" cy="158" rx="12.5" ry="7.2" fill="#FF8FAB" opacity="0.54" />
        <ellipse cx="179" cy="158" rx="12.5" ry="7.2" fill="#FF8FAB" opacity="0.54" />
        <ellipse cx="98" cy="144" rx="9" ry="10.8" fill="#2A2338" />
        <circle cx="95.1" cy="140.2" r="3.3" fill="#FFFFFF" />
        <circle cx="101" cy="148.2" r="1.5" fill="#FFFFFF" />
        <ellipse cx="158" cy="144" rx="9" ry="10.8" fill="#2A2338" />
        <circle cx="155.1" cy="140.2" r="3.3" fill="#FFFFFF" />
        <circle cx="161" cy="148.2" r="1.5" fill="#FFFFFF" />
        <path
          d="M 122 152 Q 125 157 128 153 Q 131 157 134 152"
          stroke="#2A2338"
          strokeWidth="3.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
    </svg>
  );
}
