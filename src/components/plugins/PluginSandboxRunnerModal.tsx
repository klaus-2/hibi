import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Copy,
  Loader2,
  Play,
  ShieldAlert,
  Terminal,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import {
  getLocalizedPluginMeta,
  type InstalledPluginRecord,
  type PluginExecutionContext,
  type PluginExecutionResult,
} from "@/lib/plugins/pluginTypes";
import { ModalDialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { invoke } from "@/lib/tauri";
import { useI18n } from "@/lib/i18n/useI18n";

export function PluginSandboxRunnerModal({
  plugin,
  onClose,
}: {
  plugin: InstalledPluginRecord | null;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const runInstalledPlugin = useHibiStore((s) => s.runInstalledPlugin);
  const pluginPolicy = useHibiStore((s) => s.pluginPolicy);
  const showToast = useHibiStore((s) => s.showToast);

  const availableActions = useMemo<Array<PluginExecutionContext["action"]>>(() => {
    if (!plugin) return ["transform"];
    const hooks = plugin.manifest.contributes?.hooks ?? [];
    const actions: Array<PluginExecutionContext["action"]> = [];
    if (hooks.includes("transform")) actions.push("transform");
    if (hooks.includes("preprocess")) actions.push("preprocess");
    if (hooks.includes("postprocess")) actions.push("postprocess");
    if (hooks.includes("command") || (plugin.manifest.contributes?.commands?.length ?? 0) > 0) {
      actions.push("command");
    }
    if (hooks.includes("tts")) actions.push("tts");
    if (hooks.includes("ocr")) actions.push("ocr");
    return actions.length > 0 ? actions : ["transform"];
  }, [plugin]);

  const [action, setAction] = useState<PluginExecutionContext["action"]>("transform");
  const [inputText, setInputText] = useState("");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<PluginExecutionResult | null>(null);
  const lastPluginIdRef = useRef<string | null>(null);

  const activePluginId = plugin?.id ?? null;

  useEffect(() => {
    if (!plugin || !activePluginId) {
      lastPluginIdRef.current = null;
      setResult(null);
      return;
    }
    if (lastPluginIdRef.current === activePluginId) {
      return;
    }
    lastPluginIdRef.current = activePluginId;
    setAction(availableActions[0] ?? "transform");
    setInputText(
      plugin.sampleInput ?? t("ui_plugins.sandbox_default_sample")
    );
    setResult(null);
  }, [activePluginId, availableActions, plugin]);

  if (!plugin) return null;

  const handleRun = async () => {
    setRunning(true);
    try {
      const cmdId = plugin.manifest.contributes?.commands?.[0]?.id;
      const res = await runInstalledPlugin(plugin.id, {
        action,
        commandId: action === "command" ? cmdId : undefined,
        text: inputText,
        sourceLang: "pt",
        targetLang: "en",
        tts:
          action === "tts"
            ? {
                voiceId: "hibi-preview-voice",
                langCode: "pt-BR",
                rate: 1,
                pitch: 1,
                volume: 1,
                slot: "source",
              }
            : undefined,
        ocr:
          action === "ocr"
            ? {
                ocrLangCode: "por",
                providerId: "native",
                lineCount: inputText.split(/\r?\n/).length,
                sourceKind: "sample",
              }
            : undefined,
      });
      setResult(res);
    } finally {
      setRunning(false);
    }
  };

  return (
    <ModalDialog
      open={Boolean(plugin)}
      onOpenChange={(next) => {
        if (!next && !running) onClose();
      }}
      title={t("ui_plugins.sandbox_isolado", {
        name: getLocalizedPluginMeta(plugin.manifest, t).name,
      })}
      className="flex max-h-[88vh] w-[min(94vw,720px)] flex-col overflow-hidden"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-hidden">
        {/* Sandbox isolation header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hibi-border)] pb-2.5 text-[11px] text-[var(--hibi-text-muted)]">
          <div className="flex flex-wrap items-center gap-1.5 font-mono">
            <span>{plugin.id}</span>
            <span>·</span>
            <span>{plugin.trustTier === "verified" ? t("ui_plugins.verificado_oficial") : t("ui_plugins.lado_a_lado")}</span>
            <span>·</span>
            <span>{t("ui_plugins.timeout")} {pluginPolicy.executionTimeoutMs} ms</span>
            <span>·</span>
            <span>{plugin.grantedPermissions.length} {t("ui_plugins.permissao_oes")}</span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {availableActions.map((act) => (
              <button
                key={act}
                type="button"
                data-testid={`sandbox-action-${act}`}
                onClick={() => setAction(act)}
                className={`cursor-pointer rounded-md border px-2 py-1 font-mono text-[10.5px] transition-colors ${
                  action === act
                    ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                    : "border-[var(--hibi-border)] bg-[var(--hibi-surface)] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                }`}
              >
                {act}
              </button>
            ))}
          </div>
        </div>

        {/* Input box */}
        <div className="space-y-1.5">
          <label
            htmlFor="sandbox-input-text"
            className="block text-xs font-medium text-[var(--hibi-text)]"
          >
            {t("ui_plugins.texto_de_entrada_para_execucao_isolada")} </label>
          <textarea
            id="sandbox-input-text"
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            rows={4}
            className="hibi-scroll w-full resize-y rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 py-2 font-mono text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
          />
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-[var(--hibi-text-muted)]">
            {t("ui_plugins.executa_em_web_worker_dedicado_sem_acesso_")} </span>
          <Button
            size="sm"
            variant="primary"
            disabled={running}
            onClick={() => void handleRun()}
            data-testid="sandbox-run-button"
          >
            {running ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            <span>{t("ui_plugins.executar_no_sandbox")}</span>
          </Button>
        </div>

        {/* Execution Output */}
        {result ? (
          <div className="hibi-scroll min-h-0 flex-1 space-y-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hibi-border)] pb-2">
              <div className="flex items-center gap-2 text-xs font-semibold">
                {result.ok ? (
                  <>
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    <span className="text-emerald-400">{t("ui_plugins.execucao_concluida_com_seguranca")}</span>
                  </>
                ) : result.timedOut ? (
                  <>
                    <ShieldAlert className="h-4 w-4 text-rose-400" />
                    <span className="text-rose-400">
                      {t("ui_plugins.worker_encerrado_a_forca_timeout_watchdog")} </span>
                  </>
                ) : (
                  <>
                    <AlertTriangle className="h-4 w-4 text-amber-400" />
                    <span className="text-amber-300">{t("ui_plugins.execucao_bloqueada_ou_com_erro")}</span>
                  </>
                )}
              </div>
              <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--hibi-text-muted)]">
                <Clock className="h-3 w-3" />
                {result.elapsedMs} ms
              </span>
            </div>

            {result.error ? (
              <div
                data-testid="sandbox-error-output"
                className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 font-mono text-[11.5px] text-rose-300"
              >
                {result.error}
              </div>
            ) : null}

            {result.summary ? (
              <div className="text-xs text-[var(--hibi-text)]">
                <span className="font-medium text-[var(--hibi-text-muted)]">{t("ui_plugins.resumo")} </span>
                {result.summary}
              </div>
            ) : null}

            {typeof result.outputText === "string" ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
                    {t("ui_plugins.saida_produzida_pelo_plugin")} </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      void invoke("set_clipboard", { text: result.outputText ?? "" }).catch(
                        () => {}
                      );
                      showToast(t("ui_plugins.saida_copiada"), undefined, "success");
                    }}
                  >
                    <Copy className="h-3 w-3" />
                    <span>{t("translate.copy")}</span>
                  </Button>
                </div>
                <pre
                  data-testid="sandbox-text-output"
                  className="hibi-scroll max-h-40 overflow-auto whitespace-pre-wrap rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-2.5 font-mono text-xs text-[var(--hibi-text)]"
                >
                  {result.outputText}
                </pre>
              </div>
            ) : null}

            {result.ttsOverrides && Object.keys(result.ttsOverrides).length > 0 ? (
              <div
                data-testid="sandbox-tts-overrides"
                className="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 py-2 font-mono text-[11px] text-[var(--hibi-text-muted)]"
              >
                <span className="font-semibold text-[var(--hibi-text)]">{t("ui_plugins.tts_overrides")}</span>
                {typeof result.ttsOverrides.rate === "number" ? (
                  <span>rate={result.ttsOverrides.rate}</span>
                ) : null}
                {typeof result.ttsOverrides.pitch === "number" ? (
                  <span>pitch={result.ttsOverrides.pitch}</span>
                ) : null}
                {typeof result.ttsOverrides.volume === "number" ? (
                  <span>volume={result.ttsOverrides.volume}</span>
                ) : null}
              </div>
            ) : null}

            {result.logs.length > 0 ? (
              <div className="space-y-1">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--hibi-text-muted)]">
                  <Terminal className="h-3 w-3" />
                  <span>{t("ui_plugins.logs_do_worker")}{result.logs.length})</span>
                </div>
                <div className="space-y-0.5 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-2 font-mono text-[11px] text-[var(--hibi-text-muted)]">
                  {result.logs.map((entry, idx) => (
                    <div key={idx}>
                      <span
                        className={
                          entry.level === "warn" ? "text-amber-400" : "text-[var(--hibi-accent-text)]"
                        }
                      >
                        [{entry.level}]
                      </span>{" "}
                      {entry.message}
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </ModalDialog>
  );
}
