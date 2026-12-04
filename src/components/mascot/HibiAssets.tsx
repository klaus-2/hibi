import type {
  HibiEmptyStateScene,
  HibiOnboardingScene,
  HibiStampName,
} from "@brand/types";

export { HibiChibi } from "@brand/HibiChibi";
export {
  HibiAppIcon,
  HibiLogo as HibiBrandLogo,
  HibiModuleIcon,
  HibiTrayIcon,
} from "@brand/HibiIcons";
import { translateNow } from "@/lib/i18n/useI18n";

const BRAND_SVGS = import.meta.glob<string>("../../../brand-assets/svg/**/*.svg", {
  eager: true,
  import: "default",
});

function resolveBrandSvg(fragment: string): string {
  for (const [key, url] of Object.entries(BRAND_SVGS)) {
    if (key.replace(/\\/g, "/").endsWith(fragment)) {
      return url;
    }
  }
  return "";
}

const ONBOARDING_SCENES = new Set<string>([
  "step-1-welcome",
  "step-2-translate",
  "step-3-routine",
  "step-4-ready",
]);

export function HibiIllustrationAsset({
  name,
  width = 340,
  height,
  className = "",
  alt,
}: {
  name: HibiOnboardingScene | HibiEmptyStateScene;
  width?: number;
  height?: number;
  className?: string;
  alt?: string;
}) {
  const isOnboarding = ONBOARDING_SCENES.has(name);
  const folder = isOnboarding ? "onboarding" : "empty";
  const src = resolveBrandSvg(`/illustrations/${folder}/${name}.svg`);
  const computedH = height ?? Math.round(width * (isOnboarding ? 320 / 480 : 240 / 320));

  return (
    <img
      src={src}
      alt={alt ?? translateNow("ui_mascot.ilustracao_hibi", { name })}
      width={width}
      height={computedH}
      style={{
        width: "100%",
        maxWidth: `${width}px`,
        aspectRatio: isOnboarding ? "480 / 320" : "320 / 240",
      }}
      className={`block shrink-0 object-contain ${className}`.trim()}
    />
  );
}

export function HibiStampAsset({
  name,
  size = 112,
  className = "",
  alt,
}: {
  name: HibiStampName;
  size?: number;
  className?: string;
  alt?: string;
}) {
  const src = resolveBrandSvg(`/stamps/${name}.svg`);

  return (
    <img
      src={src}
      alt={alt ?? translateNow("ui_mascot.seal_alt", { name })}
      width={size}
      height={size}
      style={{ width: `${size}px`, height: `${size}px` }}
      className={`block shrink-0 object-contain ${className}`.trim()}
    />
  );
}
