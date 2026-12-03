import { ArrowRight, LayoutGrid } from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { HIBI_MODULES, getLocalizedModuleMeta } from "@/modules/registry";
import {
  HibiCompanion,
  type HibiCompanionPose,
} from "@/components/mascot/HibiCompanion";
import { HibiModuleIcon, HibiStampAsset } from "@/components/mascot/HibiAssets";
import { invoke } from "@/lib/tauri";
import { useI18n } from "@/lib/i18n/useI18n";
import type { HibiModuleIconName } from "@brand/types";

const MODULE_BRAND_ICONS: Record<string, HibiModuleIconName> = {
  translate: "translate",
  documents: "translate",
  batch: "translate",
  ocr: "manga-lens",
  dictionary: "hud",
  history: "shortcuts",
  keyboard: "plugins",
  hydration: "water",
  media: "media",
  lives: "live",
  "manga-live": "manga-lens",
};

const MODULE_MASCOT_POSE: Partial<Record<string, HibiCompanionPose>> = {
  translate: "translate",
  hydration: "water",
  media: "media",
  lives: "live",
  "manga-live": "peek",
};

interface ModuleColorTheme {
  hex: string;
  bg: string;
  border: string;
}

const MODULE_COLORS: Record<string, ModuleColorTheme> = {
  translate: {
    hex: "#A78BFA",
    bg: "rgba(167, 139, 250, 0.14)",
    border: "rgba(167, 139, 250, 0.34)",
  },
  documents: {
    hex: "#60A5FA",
    bg: "rgba(96, 165, 250, 0.14)",
    border: "rgba(96, 165, 250, 0.34)",
  },
  batch: {
    hex: "#38BDF8",
    bg: "rgba(56, 189, 248, 0.14)",
    border: "rgba(56, 189, 248, 0.34)",
  },
  ocr: {
    hex: "#A78BFA",
    bg: "rgba(167, 139, 250, 0.14)",
    border: "rgba(167, 139, 250, 0.34)",
  },
  "manga-live": {
    hex: "#A78BFA",
    bg: "rgba(167, 139, 250, 0.14)",
    border: "rgba(167, 139, 250, 0.34)",
  },
  hydration: {
    hex: "#38BDF8",
    bg: "rgba(56, 189, 248, 0.14)",
    border: "rgba(56, 189, 248, 0.34)",
  },
  media: {
    hex: "#FF9F5A",
    bg: "rgba(255, 159, 90, 0.14)",
    border: "rgba(255, 159, 90, 0.34)",
  },
  lives: {
    hex: "#FF5C8A",
    bg: "rgba(255, 92, 138, 0.14)",
    border: "rgba(255, 92, 138, 0.34)",
  },
  dictionary: {
    hex: "#34D399",
    bg: "rgba(52, 211, 153, 0.14)",
    border: "rgba(52, 211, 153, 0.34)",
  },
  history: {
    hex: "#34D399",
    bg: "rgba(52, 211, 153, 0.14)",
    border: "rgba(52, 211, 153, 0.34)",
  },
  keyboard: {
    hex: "#34D399",
    bg: "rgba(52, 211, 153, 0.14)",
    border: "rgba(52, 211, 153, 0.34)",
  },
};

export function ModulesHubView() {
  const { t } = useI18n();
  const setActiveTab = useHibiStore((s) => s.setActiveTab);

  const handleOpen = (id: string, tab?: (typeof HIBI_MODULES)[number]["tab"]) => {
    if (id === "ocr") {
      void invoke("open_screen_capture");
      return;
    }
    if (tab) setActiveTab(tab);
  };

  const activeCount = HIBI_MODULES.filter((m) => m.status === "active").length;
  const soonCount = HIBI_MODULES.filter((m) => m.status === "soon").length;

  return (
    <div className="hibi-scroll h-full w-full px-4 py-5 sm:px-6 lg:px-8">
      <div className="w-full space-y-5 pb-8">
        <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 sm:p-5">
          <div className="flex items-center gap-3.5">
            <HibiCompanion
              pose="celebrate"
              size={64}
              sticker
              staticPose
              interactive={false}
              alt={t("ui_misc.mascote_hibi_celebrando_no_hub")}
            />
            <div>
              <h1 className="flex items-center gap-2 text-[19px] font-semibold tracking-[-0.02em] text-[var(--hibi-text)]">
                <LayoutGrid className="h-[18px] w-[18px] text-[var(--hibi-accent-text)]" />
                {t("modules.title")}
              </h1>
              <p className="mt-1 text-xs leading-relaxed text-[var(--hibi-text-muted)]">
                {t("modules.subtitle")}
              </p>
              <div className="mt-2 flex flex-wrap gap-2 text-[11px]">
                <span className="rounded-full border border-emerald-400/35 bg-emerald-500/12 px-2.5 py-0.5 font-medium text-emerald-300">
                  {t("modules.active_count", { count: activeCount })}
                </span>
                <span className="rounded-full border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 py-0.5 text-[var(--hibi-text-muted)]">
                  {t("modules.planned_count", { count: soonCount })}
                </span>
              </div>
            </div>
          </div>

          <HibiStampAsset name="hibi-founder" size={64} className="hidden shrink-0 sm:block" />
        </header>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          {HIBI_MODULES.map((mod) => {
            const isSoon = mod.status === "soon";
            const modColor = MODULE_COLORS[mod.id] ?? MODULE_COLORS.translate;
            const iconName = MODULE_BRAND_ICONS[mod.id] ?? "hud";
            const pose = MODULE_MASCOT_POSE[mod.id];
            const localizedMod = getLocalizedModuleMeta(mod, t);

            return (
              <div
                key={mod.id}
                className="flex flex-col justify-between gap-3 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-5"
              >
                <div>
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <div
                      data-module-color={modColor.hex}
                      className="flex h-11 w-11 items-center justify-center rounded-xl border"
                      style={{
                        color: modColor.hex,
                        backgroundColor: modColor.bg,
                        borderColor: modColor.border,
                      }}
                    >
                      <HibiModuleIcon name={iconName} size={28} />
                    </div>

                    <div className="flex items-center gap-2">
                      {pose ? (
                        <HibiCompanion
                          pose={pose}
                          size={34}
                          sticker
                          staticPose
                          interactive={false}
                        />
                      ) : null}
                      <span
                        className="rounded-full border px-2.5 py-0.5 text-[10px] font-medium"
                        style={
                          isSoon
                            ? {
                                color: modColor.hex,
                                backgroundColor: modColor.bg,
                                borderColor: modColor.border,
                              }
                            : {
                                color: "#34D399",
                                backgroundColor: "rgba(52, 211, 153, 0.14)",
                                borderColor: "rgba(52, 211, 153, 0.34)",
                              }
                        }
                      >
                        {isSoon ? t("common.soon") : t("common.active")}
                      </span>
                    </div>
                  </div>
                  <h2 className="text-[14px] font-semibold text-[var(--hibi-text)]">
                    {localizedMod.title}
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--hibi-text-muted)]">
                    {localizedMod.description}
                  </p>
                </div>

                {!isSoon ? (
                  <button
                    type="button"
                    onClick={() => handleOpen(mod.id, mod.tab)}
                    className="inline-flex cursor-pointer items-center gap-1.5 self-start text-xs font-medium text-[var(--hibi-accent-text)] hover:underline"
                  >
                    <span>{t("modules.open_tool")}</span>
                    <ArrowRight className="h-3.5 w-3.5 rtl:scale-x-[-1]" />
                  </button>
                ) : (
                  <span className="text-[11px] font-medium text-[var(--hibi-text-muted)] opacity-85">
                    {t("modules.coming_soon")}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
