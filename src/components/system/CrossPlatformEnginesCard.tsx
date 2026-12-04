import { useCallback, useEffect, useState } from "react";
import { Cpu, RefreshCw, ScanText, SpellCheck, Volume2 } from "lucide-react";
import { invoke } from "@/lib/tauri";
import { Button } from "@/components/ui/Button";
import {
  formatPlatformDisplayName,
  type NativeSubsystemCapability,
  type PlatformCapabilitiesSnapshot,
} from "@/lib/platform/crossPlatform";
import { translateNow, useI18n } from "@/lib/i18n/useI18n";

function formatRuntimeName(runtime: PlatformCapabilitiesSnapshot["runtime"]): string {
  if (runtime === "tauri") return translateNow("ui_system.runtime_desktop_tauri");
  if (runtime === "node-server") return translateNow("ui_system.runtime_local_node");
  return translateNow("ui_system.runtime_web_client");
}

interface SubsystemRowProps {
  icon: typeof ScanText;
  title: string;
  capability: NativeSubsystemCapability;
  testId: string;
}

function SubsystemRow({ icon: Icon, title, capability, testId }: SubsystemRowProps) {
  const statusDotClass =
    capability.status === "available"
      ? "bg-emerald-400"
      : capability.status === "fallback"
        ? "bg-amber-400"
        : "bg-rose-400";
  const statusText =
    capability.status === "available"
      ? translateNow("ui_system.status_nativo")
      : capability.status === "fallback"
        ? translateNow("ui_system.status_fallback")
        : translateNow("ui_system.status_indisponivel");

  const langCount = capability.languages?.length ?? 0;
  const itemCount = capability.itemCount ?? 0;
  const countLabel =
    capability.id === "tts" && itemCount > 0
      ? itemCount === 1
        ? translateNow("ui_system.count_voz_one", { count: itemCount })
        : translateNow("ui_system.count_voz_other", { count: itemCount })
      : langCount > 0
        ? langCount === 1
          ? translateNow("ui_system.count_idioma_one", { count: langCount })
          : translateNow("ui_system.count_idioma_other", { count: langCount })
        : itemCount > 0
          ? itemCount === 1
            ? translateNow("ui_system.count_item_one", { count: itemCount })
            : translateNow("ui_system.count_item_other", { count: itemCount })
          : null;

  return (
    <div
      data-testid={testId}
      className="flex flex-col gap-1.5 px-4 py-3 sm:flex-row sm:items-start sm:justify-between"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] text-[var(--hibi-accent-text)]">
          <Icon className="h-3.5 w-3.5" />
        </div>
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-[var(--hibi-text)]">{title}</span>
            <span className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
              {capability.engineLabel}
            </span>
          </div>
          <p className="text-[11px] leading-relaxed text-[var(--hibi-text-muted)]">
            {capability.detail}
          </p>
          {capability.installHint ? (
            <div className="pt-0.5">
              <code className="inline-block max-w-full overflow-x-auto rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] px-2 py-0.5 font-mono text-[10px] text-[var(--hibi-text-muted)]">
                {capability.installHint}
              </code>
            </div>
          ) : null}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2.5 ps-9 sm:ps-0 sm:pt-0.5">
        {countLabel ? (
          <span className="font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
            {countLabel}
          </span>
        ) : null}
        {typeof capability.latencyMs === "number" && capability.latencyMs > 0 ? (
          <span className="font-mono text-[10px] tabular-nums text-[var(--hibi-text-muted)]">
            {capability.latencyMs} ms
          </span>
        ) : null}
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--hibi-text)]">
          <span className={`h-2 w-2 rounded-full ${statusDotClass}`} aria-hidden="true" />
          <span>{statusText}</span>
        </span>
      </div>
    </div>
  );
}

export function CrossPlatformEnginesCard() {
  const { t } = useI18n();
  const [caps, setCaps] = useState<PlatformCapabilitiesSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadCapabilities = useCallback(async (forceRefresh: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const result = await invoke<PlatformCapabilitiesSnapshot>("get_platform_capabilities", {
        forceRefresh,
      });
      setCaps(result);
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : t("ui_system.nao_foi_possivel_inspecionar_os_motores_do")
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCapabilities(false);
  }, [loadCapabilities]);

  return (
    <section
      data-testid="cross-platform-engines-card"
      className="overflow-hidden rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--hibi-border)] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] text-[var(--hibi-accent-text)]">
            <Cpu className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-xs font-semibold text-[var(--hibi-text)]">
                {t("ui_system.motores_nativos_multiplataforma")} </h3>
              {caps ? (
                <span
                  data-testid="platform-capabilities-os"
                  className="font-mono text-[11px] text-[var(--hibi-text-muted)]"
                >
                  {formatPlatformDisplayName(caps.platform)} · {caps.arch} ·{" "}
                  {formatRuntimeName(caps.runtime)}
                </span>
              ) : null}
            </div>
            <p className="text-[11px] text-[var(--hibi-text-muted)]">
              {t("ui_system.integracao_nativa_por_sistema_windows_winr")} </p>
          </div>
        </div>

        <Button
          size="sm"
          variant="secondary"
          data-testid="platform-capabilities-refresh-btn"
          disabled={loading}
          onClick={() => void loadCapabilities(true)}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>{loading ? t("ui_system.verificando") : t("ui_system.reverificar")}</span>
        </Button>
      </div>

      {error ? (
        <div className="px-4 py-3 text-xs text-[var(--hibi-danger)]">{error}</div>
      ) : caps ? (
        <div className="divide-y divide-[var(--hibi-border)]">
          <SubsystemRow
            icon={ScanText}
            title={t("ui_system.ocr_nativo")}
            capability={caps.ocr}
            testId="platform-capability-ocr"
          />
          <SubsystemRow
            icon={Volume2}
            title={t("ui_system.sintese_de_voz_tts")}
            capability={caps.tts}
            testId="platform-capability-tts"
          />
          <SubsystemRow
            icon={SpellCheck}
            title={t("ui_system.corretor_ortografico")}
            capability={caps.spellcheck}
            testId="platform-capability-spellcheck"
          />
        </div>
      ) : (
        <div className="px-4 py-4 text-xs text-[var(--hibi-text-muted)]">
          {t("ui_system.detectando_motores_nativos_de_ocr_voz_e_or")} </div>
      )}
    </section>
  );
}
