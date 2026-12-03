import type { CSSProperties, MouseEventHandler } from "react";

export type HibiPose =
  | "idle"
  | "wave"
  | "peek"
  | "translate"
  | "media"
  | "live"
  | "water"
  | "sleep"
  | "confused"
  | "celebrate";

export type HibiModuleIconName =
  | "translate"
  | "manga-lens"
  | "media"
  | "live"
  | "water"
  | "hud"
  | "plugins"
  | "settings"
  | "shortcuts"
  | "theme";

export type HibiTrayVariant = "light" | "dark" | "live" | "water" | "translate";

export type HibiLogoVariant =
  | "horizontal-light"
  | "horizontal-dark"
  | "vertical-light"
  | "vertical-dark"
  | "readme-badge";

export type HibiOnboardingScene =
  | "step-1-welcome"
  | "step-2-translate"
  | "step-3-routine"
  | "step-4-ready";

export type HibiEmptyStateScene = "no-lives" | "no-history" | "offline";

export type HibiStampName =
  | "hydrated-hero"
  | "manga-owl"
  | "vibe-master"
  | "first-in-chat"
  | "zen-focus"
  | "hibi-founder";

export interface HibiChibiProps {
  /** Pose / mood state of the Hibi mochi mascot */
  state?: HibiPose;
  /** Rendered pixel square dimension (default 128) */
  size?: number;
  /** Adds a crisp white die-cut sticker outline & soft shadow */
  sticker?: boolean;
  /** Tracks cursor gently with eyes and does a cute boing jump on click */
  interactive?: boolean;
  /** Disable idle CSS animations */
  staticPose?: boolean;
  className?: string;
  style?: CSSProperties;
  alt?: string;
  onClick?: MouseEventHandler<HTMLDivElement>;
}

export interface HibiLoaderProps {
  size?: number;
  variant?: "hop" | "pill";
  label?: string;
  className?: string;
}

export interface HibiModuleIconProps {
  name: HibiModuleIconName;
  size?: number;
  className?: string;
}

export interface HibiAppIconProps {
  variant?: "light" | "dark";
  size?: number;
  className?: string;
}

export interface HibiTrayIconProps {
  variant?: HibiTrayVariant;
  size?: number;
  className?: string;
}

export interface HibiLogoProps {
  variant?: HibiLogoVariant;
  width?: number;
  className?: string;
}

export interface HibiIllustrationProps {
  name: HibiOnboardingScene | HibiEmptyStateScene;
  width?: number;
  className?: string;
}

export interface HibiStampProps {
  name: HibiStampName;
  size?: number;
  className?: string;
}
