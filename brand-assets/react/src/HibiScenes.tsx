import type { HibiIllustrationProps, HibiStampProps } from "./types";

const ONBOARDING_SET = new Set([
  "step-1-welcome",
  "step-2-translate",
  "step-3-routine",
  "step-4-ready",
]);

/**
 * Renders an exported Hibi onboarding / empty-state SVG or stamp directly using URL resolution.
 */
export function HibiIllustration({ name, width = 360, className = "" }: HibiIllustrationProps) {
  const folder = ONBOARDING_SET.has(name) ? "onboarding" : "empty";
  const aspect = ONBOARDING_SET.has(name) ? 320 / 480 : 240 / 320;
  const src = new URL(`../../svg/illustrations/${folder}/${name}.svg`, import.meta.url).href;
  return (
    <img
      src={src}
      alt={`Hibi illustration ${name}`}
      width={width}
      height={Math.round(width * aspect)}
      loading="lazy"
      className={className}
    />
  );
}

export function HibiStamp({ name, size = 140, className = "" }: HibiStampProps) {
  const src = new URL(`../../svg/stamps/${name}.svg`, import.meta.url).href;
  return (
    <img
      src={src}
      alt={`Hibi stamp ${name}`}
      width={size}
      height={size}
      loading="lazy"
      className={className}
    />
  );
}
