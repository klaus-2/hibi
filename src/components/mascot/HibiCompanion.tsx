import { HibiChibi } from "@brand/HibiChibi";
import type { HibiPose } from "@brand/types";
import { LazyHibiTranslateMotion as HibiTranslateMotion } from "./LazyMascotMotion";
import {
  getLocalizedMascotMoodLabel,
  type HibiTranslatorMood,
} from "@/lib/mascot/hibiMascotEngine";
import { useI18n } from "@/lib/i18n/useI18n";

export type HibiCompanionPose = HibiPose | "ready";

export interface HibiCompanionProps {
  pose?: HibiCompanionPose;
  mood?: HibiTranslatorMood;
  size?: number;
  interactive?: boolean;
  staticPose?: boolean;
  sticker?: boolean;
  compactFallback?: boolean;
  sourceLangCode?: string;
  targetLangCode?: string;
  className?: string;
  alt?: string;
  onClick?: () => void;
}

function resolveMochiPose(pose: HibiCompanionPose): HibiPose {
  if (pose === "ready") return "celebrate";
  return pose;
}

export function HibiCompanion({
  pose = "idle",
  mood,
  size = 128,
  interactive = false,
  staticPose = false,
  sticker = false,
  sourceLangCode,
  targetLangCode,
  className = "",
  alt,
  onClick,
}: HibiCompanionProps) {
  const { t } = useI18n();

  if (pose === "translate" && !staticPose) {
    return (
      <HibiTranslateMotion
        mood={mood ?? "idle"}
        size={size}
        sticker={sticker}
        interactive={interactive}
        sourceLangCode={sourceLangCode}
        targetLangCode={targetLangCode}
        className={className}
        alt={
          alt ??
          t("ui_mascot.companion_alt", {
            state: getLocalizedMascotMoodLabel(mood ?? "idle"),
          })
        }
        onClick={onClick}
      />
    );
  }

  return (
    <HibiChibi
      state={resolveMochiPose(pose)}
      size={size}
      sticker={sticker}
      interactive={interactive}
      staticPose={staticPose}
      className={className}
      alt={alt ?? t("ui_mascot.companion_alt", { state: pose })}
      onClick={onClick}
    />
  );
}
