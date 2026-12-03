import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import {
  computeLocaleCoverage,
  formatMessage,
  registerActiveTranslator,
  type ActiveTranslatorFn,
} from "./i18nEngine";
import {
  extractTomlMetaKeys,
  parseTomlLocale,
  TOML_META_FIELD_MAP,
} from "./tomlCodec";
import { getLocalizedMascotMoodLabel } from "@/lib/mascot/hibiMascotEngine";
import { formatHealthStatusLabel } from "@/lib/resilience/healthCheck";
import {
  formatHostMatchTypeLabel,
  getLocalizedHostTimeoutPresetNote,
} from "@/lib/resilience/hostTimeout";
import { formatBackendRuntimeLabel } from "@/lib/runtime/rustBackendBridge";
import { describeSingleInstanceIntent } from "@/lib/singleInstance/singleInstanceEngine";
import { detectSkipReason } from "@/lib/documents/translationEngine";
import {
  getLocalizedPluginDocMeta,
  PLUGIN_DOCS_MANIFEST,
} from "@/lib/plugins/pluginDocsCatalog";
import { getLocalizedSideloadStarterLabel } from "@/lib/plugins/pluginManager";
import { parseProfilesImport } from "@/lib/layout/layoutPresets";
import {
  getLocalizedApiFormats,
  getLocalizedCapabilities,
  getLocalizedPresets,
} from "@/lib/aiCatalog";
import {
  DEFAULT_HOTKEYS_OPTIONS,
  getSettingsPageResetMeta,
  type SettingsPageId,
} from "@/lib/settings/settingsPageDefaults";
import {
  buildSettingsSearchCatalog,
  getSettingsSampleSearches,
  searchSettings,
} from "@/lib/settings/settingsSearchIndex";
import {
  getCategoryLabel,
  getTargetMeta,
  resolveDropPlan,
  summarizeDragDataTransfer,
  validateDroppedFiles,
} from "@/lib/fileDrop/fileDropClassifier";
import type {
  DropTargetActionId,
  FileDropCategory,
} from "@/lib/fileDrop/fileDropTypes";
import { describeSecretStorageBackend } from "@/lib/secretStorage";
import type { SecretStorageBackend } from "@/types/hibi";
import {
  buildOfflineUnavailableMessage,
  ensureOcrModelReady,
  validateTraineddataBytes,
  verifyRemoteModelSha256,
} from "@/lib/ocr/ocrModelStore";
import {
  auditPluginSource,
  checkPluginCompatibility,
  validatePluginFetchUrl,
  validatePluginManifest,
  verifyPluginPackage,
} from "@/lib/plugins/pluginCrypto";
import {
  ALL_PLUGIN_PERMISSIONS,
  getLocalizedPluginMeta,
  getLocalizedPluginPermissionMeta,
  HIBI_PLUGIN_MANIFEST_SCHEMA,
  OFFICIAL_PLUGIN_OVERLAY_IDS,
  type PluginManifest,
} from "@/lib/plugins/pluginTypes";
import { getBundledOfficialRegistry } from "@/lib/plugins/pluginManager";
import {
  buildWebSearchHtml,
  formatHttpError,
  runAiOcr,
  runAiStt,
  runAiTts,
  testAiService,
} from "@/lib/aiEngine";
import {
  DEFAULT_AI_SERVICES_CONFIG,
  type AiServiceConfig,
} from "@/types/ai";
import {
  importAiServicesJson,
  validateAiService,
} from "@/lib/aiRouting";
import {
  getLocalFallbackReleases,
  isRustUpdaterCancelledError,
  localizeRustUpdaterError,
  parseChangelogMarkdown,
  parseRustUpdaterErrorCode,
  RUST_UPDATER_ERROR_CODES,
} from "@/lib/githubUpdater";
import {
  HIBI_MODULES,
  LOCALIZED_MODULE_KEYS,
  getLocalizedModuleMeta,
} from "@/modules/registry";
import {
  getLocalizedDensityPresets,
  getLocalizedFontPresets,
  getLocalizedRadiusPresets,
  getLocalizedSurfacePresets,
} from "@/theme/hibiTheme";
import {
  buildSamplePasteCsv,
  detectCsvFormat,
  parseOfflineDictEntries,
} from "@/lib/offlineDict/csvParser";

const ROOT = process.cwd();
const LOCALES_DIR = path.join(ROOT, "locales");
const SRC_DIR = path.join(ROOT, "src");

function walkFiles(dir: string, exts: readonly string[]): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (
      entry.isFile() &&
      exts.some((ext) => entry.name.endsWith(ext)) &&
      !entry.name.endsWith(".test.ts") &&
      !entry.name.endsWith(".test.tsx")
    ) {
      out.push(full);
    }
  }
  return out.sort();
}

test("All 20 TOML locales have >= 1800 keys, 100% key parity, 0 empty values, and 0 placeholder mismatches", () => {
  const files = fs
    .readdirSync(LOCALES_DIR)
    .filter((f) => f.endsWith(".toml"))
    .sort();
  assert.equal(files.length, 20, `Expected 20 locale files, found ${files.length}`);
  assert.ok(files.includes("ar.toml"), "Arabic locale ar.toml must exist");
  assert.ok(files.includes("he.toml"), "Hebrew locale he.toml must exist");

  const refRaw = fs.readFileSync(path.join(LOCALES_DIR, "pt-BR.toml"), "utf8");
  const ref = parseTomlLocale(refRaw);
  const refKeys = Object.keys(ref.messages).sort();
  assert.ok(refKeys.length >= 1800, `Reference pt-BR.toml must have >= 1800 keys (got ${refKeys.length})`);

  const sections = new Set(refKeys.map((k) => k.split(".")[0]));
  assert.ok(sections.size >= 30, `Expected >= 30 i18n sections (got ${sections.size})`);

  for (const file of files) {
    const raw = fs.readFileSync(path.join(LOCALES_DIR, file), "utf8");
    const parsed = parseTomlLocale(raw);
    const cov = computeLocaleCoverage(parsed, ref);

    if (file === "ar.toml" || file === "he.toml") {
      assert.equal(parsed.meta.direction, "rtl", `${file} must declare direction = "rtl"`);
    }
    if (file === "he.toml") {
      assert.equal(parsed.meta.nativeName, "עברית", "he.toml must declare native_name = עברית");
    }

    assert.equal(
      cov.missingKeys.length,
      0,
      `${file} is missing keys: ${cov.missingKeys.slice(0, 10).join(", ")}`
    );
    assert.equal(
      cov.extraKeys.length,
      0,
      `${file} has extra orphan keys: ${cov.extraKeys.slice(0, 10).join(", ")}`
    );
    assert.equal(
      cov.placeholderMismatches.length,
      0,
      `${file} has placeholder mismatches: ${JSON.stringify(cov.placeholderMismatches.slice(0, 5))}`
    );
    assert.equal(cov.percent, 100, `${file} coverage should be 100%, got ${cov.percent}%`);

    for (const [k, v] of Object.entries(parsed.messages)) {
      assert.ok(v.trim().length > 0, `${file} key "${k}" must not be empty`);
    }
  }
});

test("Every static t(...) and translateNow(...) key referenced in src/ exists in locales/pt-BR.toml", () => {
  const ref = parseTomlLocale(fs.readFileSync(path.join(LOCALES_DIR, "pt-BR.toml"), "utf8"));
  const validKeys = new Set(Object.keys(ref.messages));
  const files = walkFiles(SRC_DIR, [".ts", ".tsx"]);

  const keyRegex = /\b(?:t|translateNow)\(\s*["']([a-z0-9_]+\.[a-z0-9_.]+)["']/g;
  const broken: string[] = [];
  const usedKeys = new Set<string>();

  for (const file of files) {
    const content = fs.readFileSync(file, "utf8");
    const rel = path.relative(ROOT, file);
    for (const match of content.matchAll(keyRegex)) {
      const key = match[1];
      usedKeys.add(key);
      if (!validKeys.has(key)) {
        broken.push(`${rel}: "${key}"`);
      }
    }
  }

  assert.deepEqual(broken, [], `Found invalid/missing i18n keys in source:\n${broken.join("\n")}`);
  assert.ok(
    usedKeys.size >= 1400,
    `Expected >= 1400 distinct i18n keys wired across src/, found only ${usedKeys.size}`
  );
});

test("100% of views in src/views/, windows in src/windows/, and core workflow components import and invoke useI18n", () => {
  const viewFiles = walkFiles(path.join(SRC_DIR, "views"), [".tsx"]);
  const windowFiles = walkFiles(path.join(SRC_DIR, "windows"), [".tsx"]);
  const hotspotComponents = [
    path.join(SRC_DIR, "components", "services", "ServicesManagerPanel.tsx"),
    path.join(SRC_DIR, "components", "services", "AiServiceEditorModal.tsx"),
    path.join(SRC_DIR, "components", "ocr", "OcrWorkspace.tsx"),
    path.join(SRC_DIR, "components", "ocr", "OfflineOcrModelsCard.tsx"),
    path.join(SRC_DIR, "components", "dictionary", "CsvImportWizardModal.tsx"),
    path.join(SRC_DIR, "components", "translate", "SingleWordLookupCard.tsx"),
    path.join(SRC_DIR, "components", "settings", "SettingsSearchResults.tsx"),
  ];
  const targets = [...viewFiles, ...windowFiles, ...hotspotComponents];
  assert.ok(targets.length >= 24, `Expected >= 24 view/window/component files, found ${targets.length}`);

  const missingHook: string[] = [];
  for (const file of targets) {
    const content = fs.readFileSync(file, "utf8");
    const rel = path.relative(ROOT, file);
    const hasImport = content.includes("@/lib/i18n/useI18n");
    const hasCall = /\buseI18n\s*\(/.test(content);
    if (!hasImport || !hasCall) {
      missingHook.push(rel);
    }
  }

  assert.deepEqual(
    missingHook,
    [],
    `Views/windows/components missing useI18n(): ${missingHook.join(", ")}`
  );
});

const UI_ATTR_NAMES = new Set([
  "title",
  "placeholder",
  "aria-label",
  "aria-placeholder",
  "aria-description",
  "alt",
  "label",
  "description",
  "subtitle",
  "tooltip",
  "emptyMessage",
  "helperText",
  "badge",
]);

const PT_UI_SIGNAL =
  /[ãõçêôáéíóúâàÃÕÇÊÔÁÉÍÓÚÂÀ]|\b(?:Adicionar|Abrir|Alterar|Aplicar|Ativar|Atualizar|Buscar|Cancelar|Carregando|Configurar|Configurações|Copiar|Criar|Desativar|Dicionário|Editar|Enviar|Escolher|Excluir|Exportar|Fechar|Ferramentas|Histórico|Idioma|Idiomas|Importar|Instalar|Limpar|Nenhum|Nenhuma|Opções|Padrão|Pesquisar|Procurar|Remover|Restaurar|Salvar|Selecionar|Serviço|Serviços|Tema|Tradução|Tradutor|Traduzir|Voltar)\b/;

function isInsideTranslationCall(node: ts.Node): boolean {
  let cur: ts.Node | undefined = node.parent;
  while (cur) {
    if (ts.isCallExpression(cur)) {
      const exprText = cur.expression.getText();
      if (exprText === "t" || exprText === "translateNow" || exprText.endsWith(".t")) {
        return true;
      }
    }
    cur = cur.parent;
  }
  return false;
}

test("AST audit: zero untranslated Portuguese UI literals across 100% of src/**/*.tsx and shared brand-assets/react/src/**/*.tsx (zero allowlist exceptions)", () => {
  const brandReactDir = path.join(ROOT, "brand-assets", "react", "src");
  const tsxFiles = [
    ...walkFiles(SRC_DIR, [".tsx"]),
    ...(fs.existsSync(brandReactDir) ? walkFiles(brandReactDir, [".tsx"]) : []),
  ];
  const violations: string[] = [];

  for (const file of tsxFiles) {
    const rel = path.relative(ROOT, file).replace(/\\/g, "/");

    const code = fs.readFileSync(file, "utf8");
    const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

    const recordViolation = (node: ts.Node, text: string, kind: string) => {
      const cleaned = text.replace(/\s+/g, " ").trim();
      if (cleaned.length < 2) return;
      if (!PT_UI_SIGNAL.test(cleaned)) return;
      const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      violations.push(`${rel}:${pos.line + 1} [${kind}] "${cleaned.slice(0, 80)}"`);
    };

    const visit = (node: ts.Node) => {
      if (ts.isJsxText(node)) {
        recordViolation(node, node.getText(sf), "JsxText");
      } else if (ts.isJsxAttribute(node)) {
        const attrName = node.name.getText(sf);
        if (UI_ATTR_NAMES.has(attrName) && node.initializer) {
          if (ts.isStringLiteral(node.initializer)) {
            recordViolation(node.initializer, node.initializer.text, `attr:${attrName}`);
          } else if (
            ts.isJsxExpression(node.initializer) &&
            node.initializer.expression &&
            (ts.isStringLiteral(node.initializer.expression) ||
              ts.isNoSubstitutionTemplateLiteral(node.initializer.expression)) &&
            !isInsideTranslationCall(node.initializer.expression)
          ) {
            recordViolation(
              node.initializer.expression,
              node.initializer.expression.text,
              `attr:${attrName}`
            );
          }
        }
      } else if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(sf);
        if (/^(?:showToast|addToast|toast|notify)(?:\.\w+)?$/.test(callee)) {
          for (const arg of node.arguments) {
            if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
              recordViolation(arg, arg.text, `call:${callee}`);
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };

    visit(sf);
  }

  assert.deepEqual(
    violations,
    [],
    `Found untranslated hardcoded UI literals in TSX (${violations.length}):\n${violations
      .slice(0, 25)
      .join("\n")}`
  );
});

test("Non-pt-BR locales contain zero untranslated Portuguese leaks in ui_* sections", () => {
  const ref = parseTomlLocale(fs.readFileSync(path.join(LOCALES_DIR, "pt-BR.toml"), "utf8"));
  const files = fs
    .readdirSync(LOCALES_DIR)
    .filter((f) => f.endsWith(".toml") && f !== "pt-BR.toml")
    .sort();

  const ptLeakPattern =
    /(?:ção|ções|ões\b|\bnão\b|\bvocê\b|\bconfigurações\b|\btradução\b|\bdicionário\b|\batalho\b|\bpadrão\b|\bnenhum\b|\bnenhuma\b|\bselecione\b|\bclique\b)/i;

  const leaks: string[] = [];
  for (const file of files) {
    const parsed = parseTomlLocale(fs.readFileSync(path.join(LOCALES_DIR, file), "utf8"));
    for (const [k, ptVal] of Object.entries(ref.messages)) {
      if (!k.startsWith("ui_")) continue;
      const val = parsed.messages[k];
      if (val === ptVal && ptLeakPattern.test(ptVal)) {
        leaks.push(`${file} -> ${k}: "${val.slice(0, 60)}"`);
      }
    }
  }

  assert.deepEqual(
    leaks,
    [],
    `Detected untranslated Portuguese values copied into non-PT locales:\n${leaks
      .slice(0, 20)
      .join("\n")}`
  );
});

function createTranslatorFromLocale(localeCode: string): ActiveTranslatorFn {
  const parsed = parseTomlLocale(
    fs.readFileSync(path.join(LOCALES_DIR, `${localeCode}.toml`), "utf8")
  );
  return (key, params, fallback) => {
    const template = parsed.messages[key] ?? fallback ?? key;
    return formatMessage(template, params, localeCode);
  };
}

test("All 5 src/lib UI-copy modules produce localized output with zero Portuguese leaks in non-pt-BR locales", () => {
  const ptLeakPattern =
    /(?:ção|ções|ões\b|\bnão\b|\bvocê\b|\bconfigurações\b|\btradução\b|\bdicionário\b|\batalho\b|\bpadrão\b|\bnenhum\b|\bnenhuma\b|\bselecione\b|\bclique\b|\bSoltar em\b|\bIndisponível\b|\bSessão\b)/i;

  for (const localeCode of ["en", "ja", "he"] as const) {
    const t = createTranslatorFromLocale(localeCode);
    const collected: Array<{ source: string; text: string }> = [];

    // 1. aiCatalog.ts
    for (const cap of getLocalizedCapabilities(t)) {
      collected.push({ source: `aiCatalog.cap.${cap.id}.label`, text: cap.label });
      collected.push({ source: `aiCatalog.cap.${cap.id}.shortLabel`, text: cap.shortLabel });
      collected.push({ source: `aiCatalog.cap.${cap.id}.description`, text: cap.description });
      collected.push({ source: `aiCatalog.cap.${cap.id}.hint`, text: cap.exclusivityHint });
      collected.push({ source: `aiCatalog.cap.${cap.id}.fallback`, text: cap.nativeFallbackLabel });
    }
    for (const fmt of getLocalizedApiFormats(t)) {
      collected.push({ source: `aiCatalog.fmt.${fmt.id}.label`, text: fmt.label });
      collected.push({ source: `aiCatalog.fmt.${fmt.id}.hint`, text: fmt.hint });
    }
    for (const preset of getLocalizedPresets(t)) {
      collected.push({ source: `aiCatalog.preset.${preset.id}.label`, text: preset.label });
      collected.push({ source: `aiCatalog.preset.${preset.id}.desc`, text: preset.description });
    }

    // 2. settingsPageDefaults.ts
    for (let p = 0; p <= 8; p++) {
      const meta = getSettingsPageResetMeta(p as SettingsPageId, t);
      collected.push({ source: `settingsReset.page_${p}.title`, text: meta.title });
      collected.push({ source: `settingsReset.page_${p}.summary`, text: meta.summary });
      collected.push({ source: `settingsReset.page_${p}.preserves`, text: meta.preservesNote });
    }

    // 3. settingsSearchIndex.ts
    for (const item of buildSettingsSearchCatalog(undefined, t)) {
      collected.push({ source: `settingsSearch.${item.id}.pageTitle`, text: item.pageTitle });
      collected.push({ source: `settingsSearch.${item.id}.section`, text: item.section });
      collected.push({ source: `settingsSearch.${item.id}.label`, text: item.label });
      collected.push({ source: `settingsSearch.${item.id}.desc`, text: item.description });
    }
    const hotkeyMatches = searchSettings("ctrl+q", { hotkeys: DEFAULT_HOTKEYS_OPTIONS, t });
    assert.ok(hotkeyMatches.length > 0, `${localeCode}: hotkey search should still match ctrl+q`);

    // 4. fileDropClassifier.ts
    const targets: DropTargetActionId[] = [
      "translate_text",
      "documents",
      "ocr",
      "batch",
      "dictionary_csv",
      "translate_audio",
      "locale_toml",
      "plugin_sideload",
      "layout_profiles",
    ];
    for (const targetId of targets) {
      const meta = getTargetMeta(targetId, t);
      collected.push({ source: `fileDrop.target.${targetId}.label`, text: meta.label });
      collected.push({ source: `fileDrop.target.${targetId}.desc`, text: meta.description });
    }
    const categories: FileDropCategory[] = [
      "image",
      "document",
      "plain_text",
      "dictionary_csv",
      "batch_json",
      "batch_structured",
      "audio",
      "locale_toml",
      "plugin_bundle",
      "layout_profiles",
      "unsupported",
    ];
    for (const cat of categories) {
      collected.push({ source: `fileDrop.cat.${cat}`, text: getCategoryLabel(cat, t) });
    }
    const validation = validateDroppedFiles(
      [
        { id: "e", name: "empty.txt", size: 0, type: "text/plain" },
        { id: "big", name: "huge.pdf", size: 30 * 1024 * 1024, type: "application/pdf" },
        { id: "bad", name: "bad.exe", size: 200, type: "application/octet-stream" },
        { id: "csv", name: "terms.csv", size: 1200, type: "text/csv" },
      ],
      t
    );
    for (const rej of validation.rejected) {
      collected.push({ source: `fileDrop.err.${rej.code}`, text: rej.reason });
    }
    const plan = resolveDropPlan(validation.accepted, validation.rejected, { activeTab: "translate" }, t);
    collected.push({ source: "fileDrop.plan.summaryLine", text: plan.summaryLine });
    const drag = summarizeDragDataTransfer(
      [{ kind: "file", type: "image/png" }],
      { activeTab: "translate" },
      t
    );
    collected.push({ source: "fileDrop.drag.headline", text: drag.headline });
    collected.push({ source: "fileDrop.drag.detail", text: drag.detail });

    // 5. secretStorage.ts
    const backends: SecretStorageBackend[] = [
      "windows-dpapi",
      "macos-keychain",
      "linux-secret-service",
      "local-keyfile-aes256gcm",
      "web-session-only",
      "unavailable",
    ];
    for (const backend of backends) {
      const desc = describeSecretStorageBackend(
        {
          backend,
          protectedAtRest: backend !== "web-session-only" && backend !== "unavailable",
          encryptedFieldCount: 1,
          migratedPlaintextCount: 0,
          unreadableCount: 2,
        },
        t
      );
      collected.push({ source: `secretStorage.${backend}.short`, text: desc.shortLabel });
      collected.push({ source: `secretStorage.${backend}.title`, text: desc.title });
      collected.push({ source: `secretStorage.${backend}.desc`, text: desc.description });
      if (desc.unreadableWarning) {
        collected.push({
          source: `secretStorage.${backend}.warning`,
          text: desc.unreadableWarning,
        });
      }
    }

    // 6. pluginTypes.ts (granular permission labels & descriptions shown in PluginApprovalModal & PluginsView)
    for (const perm of ALL_PLUGIN_PERMISSIONS) {
      const meta = getLocalizedPluginPermissionMeta(perm, t);
      collected.push({ source: `pluginTypes.${perm}.label`, text: meta.label });
      collected.push({ source: `pluginTypes.${perm}.desc`, text: meta.description });
    }

    // 7. githubUpdater.ts (Rust × i18n structured error-code decoder for all 3 codes)
    const rawRustCancel = `[HIBI_ERR:${RUST_UPDATER_ERROR_CODES.DOWNLOAD_CANCELLED}] Download cancelado pelo usuário.`;
    assert.equal(isRustUpdaterCancelledError(rawRustCancel), true);
    collected.push({
      source: "githubUpdater.rustCancelled",
      text: localizeRustUpdaterError(rawRustCancel, t),
    });

    const rawRustDownloadFailed = `[HIBI_ERR:${RUST_UPDATER_ERROR_CODES.DOWNLOAD_FAILED}] Erro ao baixar atualização: connection reset by peer`;
    assert.equal(
      parseRustUpdaterErrorCode(rawRustDownloadFailed),
      RUST_UPDATER_ERROR_CODES.DOWNLOAD_FAILED
    );
    const localizedFailed = localizeRustUpdaterError(rawRustDownloadFailed, t);
    assert.ok(
      localizedFailed.includes("connection reset by peer"),
      `[${localeCode}] localized download-failed error must preserve detail: "${localizedFailed}"`
    );
    collected.push({
      source: "githubUpdater.rustDownloadFailed",
      text: localizedFailed,
    });

    const rawRustHttpStatus = `[HIBI_ERR:${RUST_UPDATER_ERROR_CODES.HTTP_STATUS}] Download falhou com HTTP 404`;
    assert.equal(
      parseRustUpdaterErrorCode(rawRustHttpStatus),
      RUST_UPDATER_ERROR_CODES.HTTP_STATUS
    );
    const localizedHttp = localizeRustUpdaterError(rawRustHttpStatus, t);
    assert.ok(
      localizedHttp.includes("404"),
      `[${localeCode}] localized HTTP status error must preserve status code: "${localizedHttp}"`
    );
    collected.push({
      source: "githubUpdater.rustHttpStatus",
      text: localizedHttp,
    });

    const leaks = collected.filter((entry) => ptLeakPattern.test(entry.text));
    assert.deepEqual(
      leaks,
      [],
      `[${localeCode}] Detected Portuguese leak(s) from src/lib modules:\n${leaks
        .slice(0, 15)
        .map((l) => `${l.source}: "${l.text}"`)
        .join("\n")}`
    );
  }
});

test("AST audit: zero untranslated Portuguese error/status literals outside translateNow in ocrModelStore, pluginCrypto, aiEngine, and webRuntime", () => {
  const targetFiles = [
    path.join(SRC_DIR, "lib", "ocr", "ocrModelStore.ts"),
    path.join(SRC_DIR, "lib", "plugins", "pluginCrypto.ts"),
    path.join(SRC_DIR, "lib", "aiEngine.ts"),
    path.join(SRC_DIR, "lib", "webRuntime.ts"),
  ];

  const PT_RUNTIME_ERROR_SIGNAL =
    /[ãõçêôáéíóúâàÃÕÇÊÔÁÉÍÓÚÂÀ]|\b(?:Falha|Erro|Inválido|Indisponível|Nenhum|Nenhuma|Não|Acesso negado|Endpoint inválido|Limite de|Formato|Manifesto|Permissão|Domínio|Assinatura|Bundle excede|Sockets persistentes|Motor Local|Servidor Local|Dicionário Nativo|Serviço Nativo|Configurações)\b/;

  const ERROR_PROP_NAMES = new Set(["reason", "message", "detail", "summary", "engineLabel"]);
  const violations: string[] = [];

  for (const file of targetFiles) {
    const rel = path.relative(ROOT, file).replace(/\\/g, "/");
    const code = fs.readFileSync(file, "utf8");
    const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

    const checkExpr = (node: ts.Node, kind: string) => {
      if (isInsideTranslationCall(node)) return;
      let text = "";
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        text = node.text;
      } else if (ts.isTemplateExpression(node)) {
        text =
          node.head.text +
          node.templateSpans.map((span) => span.literal.text).join(" ");
      }
      const cleaned = text.replace(/\s+/g, " ").trim();
      if (cleaned.length < 3) return;
      if (cleaned === "__WEB_LOCAL_OCR_FALLBACK__") return;
      if (!PT_RUNTIME_ERROR_SIGNAL.test(cleaned)) return;
      const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      violations.push(`${rel}:${pos.line + 1} [${kind}] "${cleaned.slice(0, 80)}"`);
    };

    const visit = (node: ts.Node) => {
      if (ts.isNewExpression(node) && node.expression.getText(sf) === "Error" && node.arguments) {
        for (const arg of node.arguments) {
          checkExpr(arg, "new Error");
        }
      } else if (ts.isPropertyAssignment(node)) {
        const propName = node.name.getText(sf).replace(/^["']|["']$/g, "");
        if (ERROR_PROP_NAMES.has(propName)) {
          checkExpr(node.initializer, `prop:${propName}`);
        }
      } else if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(node.left) &&
        ERROR_PROP_NAMES.has(node.left.text)
      ) {
        checkExpr(node.right, `assign:${node.left.text}`);
      }
      ts.forEachChild(node, visit);
    };

    visit(sf);
  }

  assert.deepEqual(
    violations,
    [],
    `Found untranslated hardcoded Portuguese error/status literals:\n${violations.join("\n")}`
  );
});

test("Runtime error modules (ocrModelStore, pluginCrypto, aiEngine, webRuntime) localize cleanly in en, ja, and he with zero Portuguese leaks", async () => {
  const ptLeakPattern =
    /(?:ção|ções|ões\b|\bnão\b|\bvocê\b|\bconfigurações\b|\btradução\b|\bdicionário\b|\batalho\b|\bpadrão\b|\bnenhum\b|\bnenhuma\b|\bFalha\b|\bIndisponível\b|\bJaponês\b|\bCoreano\b|\bAcesso negado\b|\bEndpoint ou modelo\b|\bManifesto\b|\bPermissão\b|\bMotor Local\b)/i;

  const dummyAiService: AiServiceConfig = {
    id: "test-svc",
    numericId: 9001,
    name: "Test AI",
    provider: "openai",
    capability: "translation",
    apiFormat: "openai-chat",
    baseUrl: "https://api.example.com/v1",
    apiKey: "sk-test",
    authMode: "bearer",
    model: "gpt-test",
    enabled: true,
    customHeaders: [],
    createdAt: "",
    updatedAt: "",
  };

  const dummyManifest: PluginManifest = {
    manifestVersion: HIBI_PLUGIN_MANIFEST_SCHEMA,
    id: "hibi.test-plugin",
    name: "Test Plugin",
    version: "1.0.0",
    apiVersion: "^1.0.0",
    engines: { hibi: ">=1.0.0 <2.0.0" },
    description: "Valid test plugin description",
    author: { name: "Hibi" },
    license: "MIT",
    category: "translation",
    tags: [],
    permissions: [],
    integrity: "sha256-" + "0".repeat(64),
  };

  const captureError = async (fn: () => Promise<unknown>): Promise<string> => {
    try {
      await fn();
      assert.fail("Expected rejection");
    } catch (err: unknown) {
      return err instanceof Error ? err.message : String(err);
    }
  };

  for (const localeCode of ["en", "ja", "he"] as const) {
    const t = createTranslatorFromLocale(localeCode);
    registerActiveTranslator(t, () => localeCode);
    try {
      const collected: Array<{ source: string; text: string }> = [];

      // 1. ocrModelStore.ts
      const smallCheck = validateTraineddataBytes(new Uint8Array(10));
      assert.equal(smallCheck.valid, false);
      collected.push({ source: "ocr.tooSmall", text: smallCheck.reason ?? "" });

      const htmlPayload = new TextEncoder().encode("<html>" + "x".repeat(20_000));
      const htmlCheck = validateTraineddataBytes(htmlPayload);
      assert.equal(htmlCheck.valid, false);
      collected.push({ source: "ocr.invalidBinary", text: htmlCheck.reason ?? "" });

      const offlineMsg = buildOfflineUnavailableMessage("jpn", ["eng", "por"]);
      assert.match(offlineMsg, /日本語 \(jpn\)/, `[${localeCode}] should use nativeName for jpn`);
      collected.push({ source: "ocr.offlineUnavailable", text: offlineMsg });

      const badLangMsg = await captureError(() => ensureOcrModelReady("../bad"));
      collected.push({ source: "ocr.invalidLang", text: badLangMsg });

      const shaMismatch = await verifyRemoteModelSha256(
        new Uint8Array(4),
        "a".repeat(64),
        async () => "b".repeat(64)
      );
      collected.push({ source: "ocr.shaMismatch", text: shaMismatch.reason ?? "" });

      const shaMissing = await verifyRemoteModelSha256(
        new Uint8Array(4),
        "a".repeat(64),
        async () => null
      );
      collected.push({ source: "ocr.shaComputeFailed", text: shaMissing.reason ?? "" });

      // 2. pluginCrypto.ts
      const compat = checkPluginCompatibility({
        apiVersion: "^9.0.0",
        engines: { hibi: "^9.0.0" },
      });
      for (const reason of compat.reasons) {
        collected.push({ source: "plugin.compat", text: reason });
      }

      for (const [label, url, hosts] of [
        ["invalid", "not-a-url", []],
        ["http", "http://example.com/a", ["example.com"]],
        ["private", "https://localhost/a", ["localhost"]],
        ["unlisted", "https://evil.example/a", ["good.example"]],
      ] as const) {
        const res = validatePluginFetchUrl(url, hosts);
        assert.equal(res.ok, false);
        collected.push({ source: `plugin.url.${label}`, text: res.reason });
      }

      const invalidObj = validatePluginManifest(null);
      assert.equal(invalidObj.ok, false);
      collected.push({ source: "plugin.manifest.null", text: invalidObj.errors[0] ?? "" });

      const invalidFields = validatePluginManifest({
        manifestVersion: "bad",
        id: "X",
        name: "a",
        version: "nope",
        apiVersion: "",
        engines: {},
        description: "short",
        author: { name: "", url: "http://insecure.example" },
        license: "",
        category: "unknown",
        permissions: ["bad.perm", "network.fetch"],
        allowedHosts: [],
        integrity: "bad",
        repository: "http://insecure.example",
        homepage: "http://insecure.example",
      });
      assert.equal(invalidFields.ok, false);
      for (const errText of invalidFields.errors) {
        collected.push({ source: "plugin.manifest.field", text: errText });
      }

      const emptyAudit = auditPluginSource("");
      collected.push({ source: "plugin.audit.empty", text: emptyAudit.findings[0]?.message ?? "" });

      const riskyAudit = auditPluginSource(
        "eval('1'); new Function('2'); importScripts('3'); obj.__proto__; localStorage.getItem('x'); fetch('https://a.com'); new WebSocket('wss://a.com');"
      );
      assert.equal(riskyAudit.findings.length, 7);
      for (const f of riskyAudit.findings) {
        collected.push({ source: `plugin.audit.${f.code}`, text: f.message });
      }

      const verifyReport = await verifyPluginPackage(dummyManifest, "console.log(1);");
      collected.push({ source: "plugin.verify", text: verifyReport.summary });

      // 3. aiEngine.ts
      for (const status of [401, 403, 404, 429, 502, 418] as const) {
        const msg = formatHttpError(status, "detail");
        const statusMatch = msg.match(/\((\d{3})\)|HTTP (\d{3})/);
        assert.equal(
          Number(statusMatch?.[1] || statusMatch?.[2]),
          status,
          `[${localeCode}] formatHttpError(${status}) must keep extractable HTTP status: "${msg}"`
        );
        collected.push({ source: `ai.http.${status}`, text: msg });
      }

      const searchHtml = buildWebSearchHtml(
        "answer",
        [{ title: "T", url: "https://example.com", snippet: "S", domain: "example.com" }],
        "Tavily"
      );
      collected.push({ source: "ai.searchHtml", text: searchHtml });

      collected.push({
        source: "ai.ocrEmpty",
        text: await captureError(() => runAiOcr(dummyAiService, "", "image/png", "eng")),
      });
      collected.push({
        source: "ai.sttEmpty",
        text: await captureError(() =>
          runAiStt(dummyAiService, new Uint8Array(0), "audio/wav", "en")
        ),
      });
      collected.push({
        source: "ai.ttsEmpty",
        text: await captureError(() => runAiTts(dummyAiService, "   ", "en", false)),
      });

      const test401 = await testAiService(dummyAiService, {
        fetchImpl: async () => new Response('{"error":"Bad key"}', { status: 401 }),
        disableRetries: true,
      });
      assert.equal(test401.ok, false);
      assert.equal(test401.statusCode, 401);
      collected.push({ source: "ai.test401", text: test401.message });

      // 4. webRuntime.ts (uses Vite ?raw .md imports so verify every referenced ui_errors.web_* key directly)
      const webRuntimeSrc = fs.readFileSync(path.join(SRC_DIR, "lib", "webRuntime.ts"), "utf8");
      const webErrorKeys = Array.from(
        new Set(
          Array.from(
            webRuntimeSrc.matchAll(/\btranslateNow\(\s*["'](ui_errors\.web_[a-z0-9_]+)["']/g),
            (m) => m[1]
          )
        )
      ).sort();
      assert.ok(
        webErrorKeys.length >= 35,
        `Expected >= 35 ui_errors.web_* keys in webRuntime.ts, found ${webErrorKeys.length}`
      );
      for (const webKey of webErrorKeys) {
        const rendered = t(webKey, {
          status: 503,
          serviceId: 9001,
          service: "Google Translate",
          repo: "owner/repo",
        });
        assert.notEqual(rendered, webKey, `[${localeCode}] unresolved key ${webKey}`);
        collected.push({ source: webKey, text: rendered });
      }

      // 5. aiRouting.ts (validateAiService & importAiServicesJson user-facing errors)
      const valInvalid = validateAiService({
        ...dummyAiService,
        name: "",
        baseUrl: "ftp://bad",
        apiKey: "",
        model: "",
        authMode: "header-custom",
        authHeaderName: "",
        temperature: 9,
        speechSpeed: 9,
      });
      assert.equal(valInvalid.valid, false);
      for (const [field, msg] of Object.entries(valInvalid.errors)) {
        collected.push({ source: `aiRouting.validate.${field}`, text: msg });
      }
      const valTooLong = validateAiService({
        ...dummyAiService,
        name: "x".repeat(70),
        apiFormat: "custom-http",
        customHttp: undefined,
      });
      for (const [field, msg] of Object.entries(valTooLong.errors)) {
        collected.push({ source: `aiRouting.validate2.${field}`, text: msg });
      }
      const valBadBody = validateAiService({
        ...dummyAiService,
        apiFormat: "custom-http",
        customHttp: {
          method: "POST",
          contentType: "application/json",
          bodyTemplate: "{not valid json",
          responseType: "json-text",
          responsePath: "text",
        },
      });
      if (valBadBody.errors.bodyTemplate) {
        collected.push({
          source: "aiRouting.validate.bodyTemplate",
          text: valBadBody.errors.bodyTemplate,
        });
      }
      for (const [label, payload] of [
        ["invalidJson", "{bad"],
        ["invalidFormat", "null"],
        ["noList", "{}"],
        ["noValid", JSON.stringify({ services: [{ name: "broken" }] })],
      ] as const) {
        let errText = "";
        try {
          importAiServicesJson(payload, DEFAULT_AI_SERVICES_CONFIG);
          assert.fail(`Expected importAiServicesJson(${label}) to throw`);
        } catch (err: unknown) {
          errText = err instanceof Error ? err.message : String(err);
        }
        collected.push({ source: `aiRouting.import.${label}`, text: errText });
      }

      assert.ok(collected.length >= 88, `[${localeCode}] expected >= 88 collected messages`);
      for (const entry of collected) {
        assert.ok(entry.text.trim().length > 0, `[${localeCode}] empty text for ${entry.source}`);
      }

      const leaks = collected.filter((entry) => ptLeakPattern.test(entry.text));
      assert.deepEqual(
        leaks,
        [],
        `[${localeCode}] Detected Portuguese leak(s) from runtime error modules:\n${leaks
          .slice(0, 15)
          .map((l) => `${l.source}: "${l.text}"`)
          .join("\n")}`
      );
    } finally {
      registerActiveTranslator(null);
    }
  }
});

interface ReferencedI18nKeys {
  staticKeys: Set<string>;
  dynamicMatchers: RegExp[];
  referencedMetaFields: Set<string>;
}

const KNOWN_META_PROP_NAMES = new Set<string>(Object.values(TOML_META_FIELD_MAP));

function escapeRegExpLiteral(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isTranslatorCallExpr(node: ts.CallExpression): boolean {
  const expr = node.expression;
  if (ts.isIdentifier(expr)) {
    return expr.text === "t" || expr.text === "translateNow";
  }
  if (ts.isPropertyAccessExpression(expr)) {
    return expr.name.text === "t";
  }
  return false;
}

function collectReferencedI18nKeys(
  files: readonly string[],
  validKeys: ReadonlySet<string>
): ReferencedI18nKeys {
  const staticKeys = new Set<string>();
  const dynamicPatternSet = new Set<string>();
  const referencedMetaFields = new Set<string>();

  for (const file of files) {
    const content = fs.readFileSync(file, "utf8");
    const sf = ts.createSourceFile(
      file,
      content,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );

    const visit = (node: ts.Node) => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        if (validKeys.has(node.text)) {
          staticKeys.add(node.text);
        }
      } else if (ts.isPropertyAccessExpression(node)) {
        const propName = node.name.text;
        if (KNOWN_META_PROP_NAMES.has(propName)) {
          referencedMetaFields.add(propName);
        }
      } else if (ts.isCallExpression(node) && isTranslatorCallExpr(node)) {
        const firstArg = node.arguments[0];
        if (firstArg && ts.isTemplateExpression(firstArg)) {
          let pattern = `^${escapeRegExpLiteral(firstArg.head.text)}`;
          for (const span of firstArg.templateSpans) {
            pattern += `[a-z0-9_]+${escapeRegExpLiteral(span.literal.text)}`;
          }
          pattern += "$";
          dynamicPatternSet.add(pattern);
        }
      }
      ts.forEachChild(node, visit);
    };

    visit(sf);
  }

  return {
    staticKeys,
    dynamicMatchers: Array.from(dynamicPatternSet).map((src) => new RegExp(src)),
    referencedMetaFields,
  };
}

function isConsumedTomlMetaKey(key: string, refs: ReferencedI18nKeys): boolean {
  if (!key.startsWith("meta.")) return false;
  const metaSubKey = key.slice("meta.".length);
  if (!Object.prototype.hasOwnProperty.call(TOML_META_FIELD_MAP, metaSubKey)) {
    return false;
  }
  const mappedField = TOML_META_FIELD_MAP[metaSubKey as keyof typeof TOML_META_FIELD_MAP];
  return refs.referencedMetaFields.has(mappedField);
}

function findOrphanLocaleKeys(
  localeKeys: readonly string[],
  refs: ReferencedI18nKeys
): string[] {
  const orphans: string[] = [];
  for (const key of localeKeys) {
    if (isConsumedTomlMetaKey(key, refs)) continue;
    if (refs.staticKeys.has(key)) continue;
    if (refs.dynamicMatchers.some((re) => re.test(key))) continue;
    orphans.push(key);
  }
  return orphans.sort();
}

test("Zero orphan keys in locales/*.toml: every message key and [meta] key (including meta.native_name -> meta.nativeName) is consumed by production src/ code", () => {
  const refRaw = fs.readFileSync(path.join(LOCALES_DIR, "pt-BR.toml"), "utf8");
  const ref = parseTomlLocale(refRaw);
  const messageKeys = Object.keys(ref.messages).sort();
  const validKeys = new Set(messageKeys);
  const prodFiles = walkFiles(SRC_DIR, [".ts", ".tsx"]);

  const refs = collectReferencedI18nKeys(prodFiles, validKeys);

  // Collect [meta] keys across all 20 locale files (prefixed as meta.<key>) alongside message keys
  const allMetaKeySet = new Set<string>();
  const localeFiles = fs
    .readdirSync(LOCALES_DIR)
    .filter((f) => f.endsWith(".toml"))
    .sort();
  for (const file of localeFiles) {
    const raw = fs.readFileSync(path.join(LOCALES_DIR, file), "utf8");
    for (const mk of extractTomlMetaKeys(raw)) {
      allMetaKeySet.add(`meta.${mk}`);
    }
  }
  assert.ok(allMetaKeySet.has("meta.native_name"), "Expected [meta].native_name in locales/*.toml");

  const combinedKeys = [...Array.from(allMetaKeySet).sort(), ...messageKeys];
  const orphans = findOrphanLocaleKeys(combinedKeys, refs);

  assert.deepEqual(
    orphans,
    [],
    `Found ${orphans.length} orphan i18n key(s) in locales/*.toml unused in src/:\n${orphans.join("\n")}`
  );

  // Self-test 1: meta.native_name resolves cleanly via TOML_META_FIELD_MAP -> meta.nativeName (no false positive)
  assert.deepEqual(
    findOrphanLocaleKeys(["meta.native_name"], refs),
    [],
    "meta.native_name must resolve via tomlCodec -> meta.nativeName without false-positive orphan flagging"
  );

  // Self-test 2: unknown [meta] key and unused message key ARE caught as real orphans
  const syntheticMetaProbe = "meta.unused_legacy_field";
  const syntheticMsgProbe = "__audit_probe__.unused_orphan_key";
  assert.deepEqual(
    findOrphanLocaleKeys([...combinedKeys, syntheticMetaProbe, syntheticMsgProbe], refs),
    [syntheticMsgProbe, syntheticMetaProbe].sort(),
    "Orphan key detector must catch both unknown [meta] keys and unused message keys"
  );
});

test("Settings sample search chips are localized across all 20 locales, leak zero pt-BR terms, and match real settings", () => {
  const files = fs
    .readdirSync(LOCALES_DIR)
    .filter((f) => f.endsWith(".toml"))
    .sort();
  assert.equal(files.length, 20);

  for (const file of files) {
    const localeCode = file.replace(/\.toml$/, "");
    const t = createTranslatorFromLocale(localeCode);
    const samples = getSettingsSampleSearches(t);

    assert.equal(samples.length, 6, `[${localeCode}] expected 6 sample search chips`);

    if (localeCode !== "pt-BR") {
      assert.equal(
        samples.includes("instância"),
        false,
        `[${localeCode}] sample searches must not leak pt-BR term "instância"`
      );
      assert.equal(
        samples.includes("exceção"),
        false,
        `[${localeCode}] sample searches must not leak pt-BR term "exceção"`
      );
    }

    for (const term of samples) {
      const matches = searchSettings(term, { t, hotkeys: DEFAULT_HOTKEYS_OPTIONS });
      assert.ok(
        matches.length > 0,
        `[${localeCode}] sample search chip "${term}" must match >= 1 setting`
      );
    }
  }
});

test("CSV import wizard sample header, rows, and textarea placeholder are localized across all 20 locales, auto-detect swapped columns cleanly, and leak zero pt-BR/EN text", () => {
  const files = fs
    .readdirSync(LOCALES_DIR)
    .filter((f) => f.endsWith(".toml"))
    .sort();
  assert.equal(files.length, 20);

  const ptLeakPattern =
    /(?:Execução isolada|substantivo|corretor ortográfico|caixa de areia|erros de digitação|atraso agrupado)/i;
  const englishSampleHeader = "definition|term|class|example|synonyms";

  for (const file of files) {
    const localeCode = file.replace(/\.toml$/, "");
    const t = createTranslatorFromLocale(localeCode);
    const sampleHeader = t("csv_wizard.sample_header");
    const placeholder = t("csv_wizard.raw_csv_placeholder");
    const sampleCsv = buildSamplePasteCsv(t);

    if (localeCode !== "en") {
      assert.notEqual(
        sampleHeader,
        englishSampleHeader,
        `[${localeCode}] csv_wizard.sample_header must be localized rather than falling back to English`
      );
      assert.equal(
        placeholder.includes("Nostalgic longing"),
        false,
        `[${localeCode}] csv_wizard.raw_csv_placeholder must be localized, got: ${placeholder}`
      );
    }
    assert.ok(
      placeholder.includes("\n"),
      `[${localeCode}] csv_wizard.raw_csv_placeholder must contain header + sample row`
    );

    if (localeCode !== "pt-BR") {
      assert.equal(
        ptLeakPattern.test(sampleCsv),
        false,
        `[${localeCode}] CSV sample must not leak pt-BR strings:\n${sampleCsv}`
      );
    }

    const detected = detectCsvFormat(sampleCsv);
    assert.equal(detected.delimiter, "|", `[${localeCode}] sample CSV must detect pipe delimiter`);
    assert.equal(detected.hasHeader, true, `[${localeCode}] sample CSV must detect header row`);
    assert.equal(detected.suggestedMapping.definitionCol, 0, `[${localeCode}] definitionCol must map to 0`);
    assert.equal(detected.suggestedMapping.termCol, 1, `[${localeCode}] termCol must map to 1`);
    assert.equal(detected.suggestedMapping.partOfSpeechCol, 2, `[${localeCode}] partOfSpeechCol must map to 2`);
    assert.equal(detected.suggestedMapping.exampleCol, 3, `[${localeCode}] exampleCol must map to 3`);
    assert.equal(detected.suggestedMapping.synonymsCol, 4, `[${localeCode}] synonymsCol must map to 4`);

    const parsed = parseOfflineDictEntries(sampleCsv, {
      delimiterMode: detected.delimiterMode,
      delimiter: detected.delimiter,
      hasHeader: detected.hasHeader,
      columns: detected.suggestedMapping,
    });
    assert.equal(parsed.entries.length, 3, `[${localeCode}] expected 3 parsed sample entries`);
    assert.equal(parsed.skippedRows, 0, `[${localeCode}] expected 0 skipped sample rows`);
    assert.equal(parsed.entries[0].term, "sandbox");
    assert.equal(parsed.entries[1].term, "debounce");
    assert.ok(parsed.entries[2].term.length > 0, `[${localeCode}] 3rd entry term must be non-empty`);
    for (const entry of parsed.entries) {
      assert.ok(entry.definition.length > 0, `[${localeCode}] definition must be non-empty`);
      assert.ok(entry.partOfSpeech && entry.partOfSpeech.length > 0, `[${localeCode}] POS must be non-empty`);
      assert.ok(entry.example && entry.example.length > 0, `[${localeCode}] example must be non-empty`);
      assert.ok(entry.synonyms.length > 0, `[${localeCode}] synonyms must be non-empty`);
    }
  }
});

test("Official 6 registry plugins localize name & description via frontend overlay across all 20 locales without modifying signed registry", () => {
  const registry = getBundledOfficialRegistry();
  assert.equal(registry.plugins.length, 6, "Expected 6 official plugins in bundled registry");
  assert.deepEqual(
    [...OFFICIAL_PLUGIN_OVERLAY_IDS].sort(),
    registry.plugins.map((entry) => entry.manifest.id).sort(),
    "Every official registry plugin must have a frontend locale overlay"
  );

  const files = fs
    .readdirSync(LOCALES_DIR)
    .filter((f) => f.endsWith(".toml"))
    .sort();
  assert.equal(files.length, 20);

  const ptPluginNameLeak =
    /(?:Preservador Markdown & Código|Glossário Técnico|Leitor Kana|Normalizador de Legendas|Analisador de Legibilidade|Formatador de Citações)/;

  for (const file of files) {
    const localeCode = file.replace(/\.toml$/, "");
    const t = createTranslatorFromLocale(localeCode);

    for (const entry of registry.plugins) {
      const localized = getLocalizedPluginMeta(entry.manifest, t);
      assert.ok(
        localized.name.trim().length > 0,
        `[${localeCode}] ${entry.manifest.id} localized name must be non-empty`
      );
      assert.ok(
        localized.description.trim().length > 0,
        `[${localeCode}] ${entry.manifest.id} localized description must be non-empty`
      );

      if (localeCode !== "pt-BR") {
        assert.notEqual(
          localized.name,
          entry.manifest.name,
          `[${localeCode}] ${entry.manifest.id} name must be translated (still "${localized.name}")`
        );
        assert.notEqual(
          localized.description,
          entry.manifest.description,
          `[${localeCode}] ${entry.manifest.id} description must be translated`
        );
        assert.equal(
          ptPluginNameLeak.test(localized.name),
          false,
          `[${localeCode}] ${entry.manifest.id} leaked pt-BR plugin title: "${localized.name}"`
        );
      }
    }

    // Custom/sideloaded plugins without an overlay fall back verbatim to manifest
    const customFallback = getLocalizedPluginMeta(
      {
        id: "community.custom-helper",
        name: "My Custom Plugin",
        description: "Custom description from manifest.",
      },
      t
    );
    assert.deepEqual(customFallback, {
      name: "My Custom Plugin",
      description: "Custom description from manifest.",
    });
  }
});

test("All 12 Modules Hub cards (including all 4 coming-soon modules), Theme Studio presets, and Mascot Studio assets localize across all 20 locales with zero pt-BR leaks", () => {
  assert.equal(HIBI_MODULES.length, 12, "Expected 12 modules in HIBI_MODULES");
  for (const mod of HIBI_MODULES) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(LOCALIZED_MODULE_KEYS, mod.id),
      `Module "${mod.id}" must have an entry in LOCALIZED_MODULE_KEYS`
    );
  }

  const mascotAssetsSrc = fs.readFileSync(
    path.join(SRC_DIR, "components", "mascot", "hibiMascotAssets.ts"),
    "utf8"
  );
  const mascotAssetKeys = Array.from(
    new Set(
      Array.from(
        mascotAssetsSrc.matchAll(/["'](ui_mascot\.asset_[a-z0-9_]+)["']/g),
        (m) => m[1]
      )
    )
  ).sort();
  assert.equal(mascotAssetKeys.length, 15, "Expected 15 ui_mascot.asset_* keys");

  const files = fs
    .readdirSync(LOCALES_DIR)
    .filter((f) => f.endsWith(".toml"))
    .sort();
  assert.equal(files.length, 20);

  const ptCatalogLeak =
    /(?:Controlador de Mídia|Lembrete de Hidratação|Notificador de Lives|Tradutor Ao Vivo de Mangás|Ameixa acolhedora|Preto puro|Ardósia neutra|Confortável|Espaçoso|Orgânico|Humanista acolhedora|Clareza geométrica|Hibi Tradutor|Hibi Detetive|Hibi Celebração|Hibi Cochilo)/;

  for (const file of files) {
    const localeCode = file.replace(/\.toml$/, "");
    const t = createTranslatorFromLocale(localeCode);

    for (const mod of HIBI_MODULES) {
      const loc = getLocalizedModuleMeta(mod, t);
      assert.ok(loc.title.trim().length > 0);
      assert.ok(loc.description.trim().length > 0);
      if (localeCode !== "pt-BR") {
        assert.notEqual(
          loc.title,
          mod.title,
          `[${localeCode}] module "${mod.id}" title must be translated (still "${loc.title}")`
        );
        assert.notEqual(
          loc.description,
          mod.description,
          `[${localeCode}] module "${mod.id}" description must be translated`
        );
        assert.equal(
          ptCatalogLeak.test(loc.title),
          false,
          `[${localeCode}] module "${mod.id}" leaked pt-BR title: "${loc.title}"`
        );
      }
    }

    for (const sp of getLocalizedSurfacePresets(t)) {
      if (localeCode !== "pt-BR") {
        assert.equal(ptCatalogLeak.test(sp.hint), false, `[${localeCode}] surface ${sp.id} leaked hint: "${sp.hint}"`);
      }
    }
    for (const fp of getLocalizedFontPresets(t)) {
      if (localeCode !== "pt-BR") {
        assert.equal(ptCatalogLeak.test(fp.sample), false, `[${localeCode}] font ${fp.id} leaked sample: "${fp.sample}"`);
      }
    }
    for (const dp of getLocalizedDensityPresets(t)) {
      if (localeCode !== "pt-BR") {
        assert.equal(ptCatalogLeak.test(dp.label), false, `[${localeCode}] density ${dp.id} leaked label: "${dp.label}"`);
      }
    }
    for (const rp of getLocalizedRadiusPresets(t)) {
      if (localeCode !== "pt-BR") {
        assert.equal(ptCatalogLeak.test(rp.label), false, `[${localeCode}] radius ${rp.id} leaked label: "${rp.label}"`);
      }
    }
    for (const key of mascotAssetKeys) {
      const val = t(key);
      assert.notEqual(val, key, `[${localeCode}] unresolved mascot key ${key}`);
      if (localeCode !== "pt-BR") {
        assert.equal(ptCatalogLeak.test(val), false, `[${localeCode}] mascot key ${key} leaked pt-BR: "${val}"`);
      }
    }
  }
});

type SrcLibLiteralCategory =
  /** Static pt-BR fallback catalog whose localized runtime getter IS wired in UI and tested for 0 leaks */
  | "i18n-fallback-catalog"
  /** Functional linguistic/domain data (stopwords, Unicode regexes, native names, CSV samples, SDK templates) */
  | "functional-linguistic-data"
  /** Internal non-UI engine/protocol diagnostics and low-level error defaults */
  | "runtime-diagnostic-default"
  /** Accepted untranslated UI copy debt (enforced to stay at 0 files) */
  | "ui-copy-untranslated";

interface SrcLibAccentedPolicyEntry {
  readonly category: SrcLibLiteralCategory;
  readonly maxOutsideT: number;
  readonly rationale: string;
}

/**
 * Exhaustive classification + anti-regression ratchet for accented Portuguese literals
 * outside `t(...)` / `translateNow(...)` across `src/lib/**\/*.ts`.
 *
 * - `i18n-fallback-catalog`: static pt-BR defaults paired with active localized getters
 *   (`getLocalized*`, `getSettingsPageResetMeta`, `ExtraOutputPanel`, `SettingsView`).
 * - `functional-linguistic-data`: stopwords, Unicode regexes, native language/voice names,
 *   bundled CSV samples, starter plugin templates — MUST NOT be migrated to UI i18n keys.
 * - `runtime-diagnostic-default`: internal engine/protocol diagnostics.
 * - `ui-copy-untranslated`: explicitly separated so untranslated UI debt is never disguised
 *   as a diagnostic (enforced strictly at 0 entries).
 */
const STRICT_ZERO_OUTSIDE_T_LIB_MODULES = [
  "src/lib/aiEngine.ts",
  "src/lib/aiRouting.ts",
  "src/lib/fileDrop/fileDropClassifier.ts",
  "src/lib/githubUpdater.ts",
  "src/lib/plugins/pluginCrypto.ts",
  "src/lib/secretStorage.ts",
  "src/lib/settings/settingsSearchIndex.ts",
  "src/components/ocr/ocrMediaInput.ts",
  "src/modules/registry.ts",
  "src/store/slices/healthSlice.ts",
  "src/store/slices/i18nSlice.ts",
  "src/store/slices/offlineDictSlice.ts",
  "src/store/slices/pluginSlice.ts",
  "src/store/slices/singleInstanceSlice.ts",
  "src/store/slices/themeSlice.ts",
  "src/store/slices/updateSlice.ts",
] as const;

const SRC_LIB_ACCENTED_LITERAL_MANIFEST: Readonly<Record<string, SrcLibAccentedPolicyEntry>> = {
  // (a) pt-BR fallback catalogs whose localized entrypoints are wired in UI and verified
  "src/components/mascot/hibiMascotAssets.ts": {
    category: "i18n-fallback-catalog",
    maxOutsideT: 6,
    rationale: "Static pt-BR mascot asset metadata localized via getLocalizedMascotAssets in HibiMascotStudioModal & HibiMascotComposition",
  },
  "src/theme/hibiTheme.ts": {
    category: "i18n-fallback-catalog",
    maxOutsideT: 6,
    rationale: "Static pt-BR theme presets localized via getLocalizedSurface/Font/Density/RadiusPresets across ThemeStudio, Onboarding, TrayFlyout & CommandPalette",
  },
  "src/lib/aiCatalog.ts": {
    category: "i18n-fallback-catalog",
    maxOutsideT: 70,
    rationale: "Static pt-BR fallback descriptors for getLocalizedCapabilities/ApiFormats/Presets",
  },
  "src/lib/layout/layoutPresets.ts": {
    category: "i18n-fallback-catalog",
    maxOutsideT: 17,
    rationale: "Static pt-BR fallback metadata localized via getLocalizedLayoutProfileName/Desc & getLocalizedSelectorStyleMeta",
  },
  "src/lib/plugins/pluginTypes.ts": {
    category: "i18n-fallback-catalog",
    maxOutsideT: 20,
    rationale: "Static pt-BR permission catalog localized via getLocalizedPluginPermissionMeta in PluginApprovalModal & PluginsView",
  },
  "src/lib/settings/hotkeyConflicts.ts": {
    category: "i18n-fallback-catalog",
    maxOutsideT: 17,
    rationale: "Static pt-BR fallback labels localized via settingsSearchIndex & SettingsView i18n keys",
  },
  "src/lib/settings/settingsPageDefaults.ts": {
    category: "i18n-fallback-catalog",
    maxOutsideT: 21,
    rationale: "Static pt-BR fallback reset metadata localized via getSettingsPageResetMeta",
  },
  "src/lib/textTransform.ts": {
    category: "i18n-fallback-catalog",
    maxOutsideT: 34,
    rationale: "Static pt-BR summary/rewrite option fallbacks localized in ExtraOutputPanel + Portuguese rewrite rules",
  },
  "src/lib/webRuntime.ts": {
    category: "i18n-fallback-catalog",
    maxOutsideT: 1,
    rationale: "Static desktop window title fallback constant",
  },

  // (b) Functional linguistic / domain data (migrating to UI i18n keys would break behavior)
  "src/components/ocr/OcrUiFixtures.ts": {
    category: "functional-linguistic-data",
    maxOutsideT: 2,
    rationale: "Synthetic Portuguese ('por') OCR sample card fixture rendered into canvas for Portuguese OCR testing",
  },
  "src/lib/spellcheck.ts": {
    category: "functional-linguistic-data",
    maxOutsideT: 26,
    rationale: "Portuguese spellcheck dictionary, stopwords, and morphological correction rules",
  },
  "src/lib/ocr/ocrModelStore.ts": {
    category: "functional-linguistic-data",
    maxOutsideT: 19,
    rationale: "OCR language catalog metadata (native & Portuguese display names)",
  },
  "src/lib/offlineDict/offlineDictStorage.ts": {
    category: "functional-linguistic-data",
    maxOutsideT: 57,
    rationale: "Bundled offline XDXF & CSV starter dictionary fixtures (EN/JP→PT)",
  },
  "src/lib/mascot/hibiMascotEngine.ts": {
    category: "functional-linguistic-data",
    maxOutsideT: 4,
    rationale: "Multilingual mascot showcase language tags and sample French phrase",
  },
  "src/lib/voices/voiceCatalog.ts": {
    category: "functional-linguistic-data",
    maxOutsideT: 8,
    rationale: "Native TTS voice display names (e.g. Antônio, Jorge) and gender/default tags",
  },
  "src/lib/plugins/pluginScaffolder.ts": {
    category: "functional-linguistic-data",
    maxOutsideT: 14,
    rationale: "Starter plugin JavaScript/Manifest template code generated for authors",
  },
  "src/lib/documents/translationEngine.ts": {
    category: "functional-linguistic-data",
    maxOutsideT: 1,
    rationale: "Latin-diacritic Unicode word-boundary regex for glossary replacement",
  },
  "src/lib/batch/batchEngine.ts": {
    category: "functional-linguistic-data",
    maxOutsideT: 1,
    rationale: "Latin-diacritic Unicode word-boundary regex for glossary replacement",
  },
};

function countAccentedLiteralsOutsideTranslation(filePath: string): number {
  const accentRe = /[ãõçêôáéíóúâàÃÕÇÊÔÁÉÍÓÚÂÀ]/;
  const code = fs.readFileSync(filePath, "utf8");
  const sf = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let count = 0;

  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (accentRe.test(node.text) && !isInsideTranslationCall(node)) {
        count += 1;
      }
    } else if (ts.isTemplateExpression(node)) {
      const staticText =
        node.head.text + node.templateSpans.map((span) => span.literal.text).join(" ");
      if (accentRe.test(staticText) && !isInsideTranslationCall(node)) {
        count += 1;
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return count;
}

test("AST audit: 100% of src/**/*.ts accented literals outside t()/translateNow() are classified with strict ratchet ceilings and zero ui-copy-untranslated debt", () => {
  const tsFiles = walkFiles(SRC_DIR, [".ts"]);
  const seenFiles = new Set<string>();
  const unregisteredViolations: string[] = [];
  const ratchetViolations: string[] = [];
  const strictZeroViolations: string[] = [];
  const staleEntries: string[] = [];

  const strictZeroSet = new Set<string>(STRICT_ZERO_OUTSIDE_T_LIB_MODULES);

  const untranslatedUiDebt = Object.entries(SRC_LIB_ACCENTED_LITERAL_MANIFEST)
    .filter(([, entry]) => entry.category === "ui-copy-untranslated")
    .map(([file]) => file);
  assert.deepEqual(
    untranslatedUiDebt,
    [],
    `Untranslated UI copy debt must remain at 0 files: ${untranslatedUiDebt.join(", ")}`
  );

  for (const file of tsFiles) {
    const rel = path.relative(ROOT, file).replace(/\\/g, "/");
    seenFiles.add(rel);
    const outsideCount = countAccentedLiteralsOutsideTranslation(file);

    if (strictZeroSet.has(rel) && outsideCount > 0) {
      strictZeroViolations.push(`${rel}: expected 0 outside t()/translateNow(), found ${outsideCount}`);
      continue;
    }

    const policy = SRC_LIB_ACCENTED_LITERAL_MANIFEST[rel];
    if (outsideCount > 0 && !policy) {
      unregisteredViolations.push(
        `${rel}: ${outsideCount} accented literal(s) outside t()/translateNow() (localize via translateNow or register functional-data policy)`
      );
    } else if (policy) {
      if (outsideCount > policy.maxOutsideT) {
        ratchetViolations.push(
          `${rel} [${policy.category}]: ${outsideCount} exceeds ratchet ceiling ${policy.maxOutsideT}`
        );
      } else if (outsideCount === 0) {
        staleEntries.push(`${rel}: dropped to 0 outside t() — remove stale manifest entry`);
      }
    }
  }

  for (const rel of Object.keys(SRC_LIB_ACCENTED_LITERAL_MANIFEST)) {
    if (!seenFiles.has(rel)) {
      staleEntries.push(`${rel}: file no longer exists — remove stale manifest entry`);
    }
  }

  assert.deepEqual(
    strictZeroViolations,
    [],
    `Strict zero-leak src/**/*.ts modules regressed:\n${strictZeroViolations.join("\n")}`
  );
  assert.deepEqual(
    unregisteredViolations,
    [],
    `Unregistered src/**/*.ts modules contain accented Portuguese literals outside t()/translateNow():\n${unregisteredViolations.join("\n")}`
  );
  assert.deepEqual(
    ratchetViolations,
    [],
    `src/**/*.ts accented-literal ratchet exceeded:\n${ratchetViolations.join("\n")}`
  );
  assert.deepEqual(
    staleEntries,
    [],
    `Stale entries in SRC_LIB_ACCENTED_LITERAL_MANIFEST:\n${staleEntries.join("\n")}`
  );
});

test("Offline fallback release notes and all 50 Rust updater error codes localize cleanly across all 20 locales with zero pt-BR leaks", () => {
  const files = fs
    .readdirSync(LOCALES_DIR)
    .filter((f) => f.endsWith(".toml"))
    .sort();
  assert.equal(files.length, 20);

  const ptReleaseLeak =
    /(?:Novidades|Melhorias|Sistema de Atualizações|GitHub Auto-Update, IA BYOK & Popout Inteligente|Posicionamento inteligente|Abertura sem flash|Barra unificada de serviços|acompanhe todas as novidades|configure suas próprias chaves)/;
  const ptUpdaterErrLeak =
    /(?:Falha ao conectar ao GitHub|Download cancelado pelo usuário|Redirecionamento bloqueado|Falha ao preparar pasta temporária|Falha ao criar arquivo temporário|Interrupção durante o download|Falha ao gravar instalador|Falha ao finalizar gravação|arquivo baixado está incompleto|Falha ao baixar assinatura Ed25519|Falha ao salvar instalador verificado|Falha ao preparar script de instalação|Falha ao iniciar instalador do Hibi|O Hibi já está na versão mais recente|Verificação de integridade SHA-256 falhou|Chave Ed25519 '.*' não reconhecida)/;
  const unresolvedPlaceholderRe = /\{[a-zA-Z0-9_]+\}/;

  const sampleRustInputs: Record<string, string> = {
    UPDATE_DOWNLOAD_CANCELLED: "[HIBI_ERR:UPDATE_DOWNLOAD_CANCELLED] Download cancelado pelo usuário.",
    UPDATE_DOWNLOAD_FAILED: "[HIBI_ERR:UPDATE_DOWNLOAD_FAILED] Erro ao baixar atualização: timeout",
    UPDATE_HTTP_STATUS: "[HIBI_ERR:UPDATE_HTTP_STATUS] Download falhou com HTTP 503",
    UPDATE_GITHUB_CONNECT_FAILED: "[HIBI_ERR:UPDATE_GITHUB_CONNECT_FAILED] Falha ao conectar ao GitHub: dns",
    UPDATE_REPO_NOT_FOUND: "[HIBI_ERR:UPDATE_REPO_NOT_FOUND] Repositório GitHub 'hibi-app/hibi' não encontrado.",
    UPDATE_RATE_LIMITED: "[HIBI_ERR:UPDATE_RATE_LIMITED] Limite de requisições da API do GitHub atingido.",
    UPDATE_GITHUB_API_HTTP: "[HIBI_ERR:UPDATE_GITHUB_API_HTTP] API do GitHub retornou HTTP 502",
    UPDATE_GITHUB_API_INVALID_RESPONSE: "[HIBI_ERR:UPDATE_GITHUB_API_INVALID_RESPONSE] Resposta inválida da API do GitHub: eof",
    UPDATE_NO_CHECK_YET: "[HIBI_ERR:UPDATE_NO_CHECK_YET] Nenhuma verificação de atualização foi executada ainda.",
    UPDATE_ALREADY_LATEST: "[HIBI_ERR:UPDATE_ALREADY_LATEST] O Hibi já está na versão mais recente.",
    UPDATE_NO_COMPATIBLE_INSTALLER: "[HIBI_ERR:UPDATE_NO_COMPATIBLE_INSTALLER] Esta release não contém um instalador Windows compatível.",
    UPDATE_INVALID_ASSET_NAME: "[HIBI_ERR:UPDATE_INVALID_ASSET_NAME] Nome de arquivo do instalador inválido.",
    UPDATE_TEMP_DIR_FAILED: "[HIBI_ERR:UPDATE_TEMP_DIR_FAILED] Falha ao preparar pasta temporária: eacces",
    UPDATE_PATH_OUTSIDE_DIR: "[HIBI_ERR:UPDATE_PATH_OUTSIDE_DIR] Caminho de destino fora da pasta permitida.",
    UPDATE_REDIRECT_BLOCKED: "[HIBI_ERR:UPDATE_REDIRECT_BLOCKED] Redirecionamento bloqueado: host fora da allowlist.",
    UPDATE_TEMP_FILE_FAILED: "[HIBI_ERR:UPDATE_TEMP_FILE_FAILED] Falha ao criar arquivo temporário: enospc",
    UPDATE_DOWNLOAD_INTERRUPTED: "[HIBI_ERR:UPDATE_DOWNLOAD_INTERRUPTED] Interrupção durante o download: reset",
    UPDATE_WRITE_INSTALLER_FAILED: "[HIBI_ERR:UPDATE_WRITE_INSTALLER_FAILED] Falha ao gravar instalador: io",
    UPDATE_FLUSH_INSTALLER_FAILED: "[HIBI_ERR:UPDATE_FLUSH_INSTALLER_FAILED] Falha ao finalizar gravação do instalador: io",
    UPDATE_FILE_INCOMPLETE: "[HIBI_ERR:UPDATE_FILE_INCOMPLETE] Falha no download: arquivo baixado está incompleto ou corrompido.",
    UPDATE_SHA256_MISMATCH: "[HIBI_ERR:UPDATE_SHA256_MISMATCH] Verificação de integridade SHA-256 falhou!",
    UPDATE_SIGNATURE_URL_UNTRUSTED: "[HIBI_ERR:UPDATE_SIGNATURE_URL_UNTRUSTED] URL de assinatura Ed25519 fora dos hosts confiáveis.",
    UPDATE_SIGNATURE_DOWNLOAD_FAILED: "[HIBI_ERR:UPDATE_SIGNATURE_DOWNLOAD_FAILED] Falha ao baixar assinatura Ed25519 da release: net",
    UPDATE_SIGNATURE_HTTP_STATUS: "[HIBI_ERR:UPDATE_SIGNATURE_HTTP_STATUS] Não foi possível baixar o arquivo de assinatura Ed25519 (HTTP 404).",
    UPDATE_SIGNATURE_MANIFEST_INVALID: "[HIBI_ERR:UPDATE_SIGNATURE_MANIFEST_INVALID] Manifesto HIBI-RELEASE-SIGNATURES.json inválido: parse",
    UPDATE_CHECKSUM_MISSING_ENTRY: "[HIBI_ERR:UPDATE_CHECKSUM_MISSING_ENTRY] SHA256SUMS.txt não contém hash válido para este instalador.",
    UPDATE_SIGNATURE_MISSING_CHECKSUMS: "[HIBI_ERR:UPDATE_SIGNATURE_MISSING_CHECKSUMS] Não foi possível verificar SHA256SUMS.txt.sig sem SHA256SUMS.txt.",
    UPDATE_SIGNATURE_REQUIRED_MISSING: "[HIBI_ERR:UPDATE_SIGNATURE_REQUIRED_MISSING] Assinatura criptográfica Ed25519 obrigatória ausente nesta release.",
    UPDATE_SAVE_INSTALLER_FAILED: "[HIBI_ERR:UPDATE_SAVE_INSTALLER_FAILED] Falha ao salvar instalador verificado: eperm",
    UPDATE_INSTALLER_NOT_FOUND: "[HIBI_ERR:UPDATE_INSTALLER_NOT_FOUND] Arquivo do instalador não encontrado no disco.",
    UPDATE_INSTALLER_INVALID_PATH: "[HIBI_ERR:UPDATE_INSTALLER_INVALID_PATH] Caminho do instalador inválido: bad",
    UPDATE_INSTALLER_OUTSIDE_TEMP: "[HIBI_ERR:UPDATE_INSTALLER_OUTSIDE_TEMP] Caminho de instalador fora da pasta temporária de atualizações.",
    UPDATE_INSTALLER_UNSUPPORTED_FORMAT: "[HIBI_ERR:UPDATE_INSTALLER_UNSUPPORTED_FORMAT] Formato de instalador não suportado: .dmg",
    UPDATE_INSTALL_SCRIPT_FAILED: "[HIBI_ERR:UPDATE_INSTALL_SCRIPT_FAILED] Falha ao preparar script de instalação: rofs",
    UPDATE_LAUNCH_INSTALLER_FAILED: "[HIBI_ERR:UPDATE_LAUNCH_INSTALLER_FAILED] Falha ao iniciar instalador do Hibi: spawn",
    UPDATE_WINDOWS_ONLY: "[HIBI_ERR:UPDATE_WINDOWS_ONLY] Instalação automática nativa está disponível no Windows.",
    UPDATE_SIGNATURE_INVALID_B64: "[HIBI_ERR:UPDATE_SIGNATURE_INVALID_B64] Assinatura Ed25519 (Base64) inválida: pad",
    UPDATE_SIGNATURE_INVALID_LEN: "[HIBI_ERR:UPDATE_SIGNATURE_INVALID_LEN] Tamanho da assinatura Ed25519 inválido.",
    UPDATE_SIGNATURE_MALFORMED: "[HIBI_ERR:UPDATE_SIGNATURE_MALFORMED] Assinatura Ed25519 malformada: len",
    UPDATE_SIGNATURE_VERIFY_FAILED: "[HIBI_ERR:UPDATE_SIGNATURE_VERIFY_FAILED] Falha na verificação criptográfica Ed25519 da release.",
    UPDATE_MANIFEST_UNSUPPORTED_SCHEMA: "[HIBI_ERR:UPDATE_MANIFEST_UNSUPPORTED_SCHEMA] Versão de schema do manifesto de assinatura não suportada ('99').",
    UPDATE_MANIFEST_UNSUPPORTED_ALG: "[HIBI_ERR:UPDATE_MANIFEST_UNSUPPORTED_ALG] Algoritmo de assinatura não suportado ('rsa').",
    UPDATE_MANIFEST_NO_ARTIFACTS: "[HIBI_ERR:UPDATE_MANIFEST_NO_ARTIFACTS] Manifesto de assinatura não contém artefatos.",
    UPDATE_MANIFEST_REPO_MISMATCH: "[HIBI_ERR:UPDATE_MANIFEST_REPO_MISMATCH] Repositório assinado ('a/b') não corresponde ao esperado ('c/d').",
    UPDATE_MANIFEST_VERSION_MISMATCH: "[HIBI_ERR:UPDATE_MANIFEST_VERSION_MISMATCH] Versão assinada ('2.0') diverge da versão esperada ('1.0').",
    UPDATE_MANIFEST_UNTRUSTED_KEY: "[HIBI_ERR:UPDATE_MANIFEST_UNTRUSTED_KEY] Chave Ed25519 'hibi-k9' não reconhecida pela trust store.",
    UPDATE_MANIFEST_SUMS_MISMATCH: "[HIBI_ERR:UPDATE_MANIFEST_SUMS_MISMATCH] Digest de SHA256SUMS.txt diverge do manifesto assinado.",
    UPDATE_MANIFEST_ARTIFACT_MISSING: "[HIBI_ERR:UPDATE_MANIFEST_ARTIFACT_MISSING] Instalador 'Hibi.exe' não consta no manifesto assinado.",
    UPDATE_MANIFEST_SIZE_MISMATCH: "[HIBI_ERR:UPDATE_MANIFEST_SIZE_MISMATCH] Tamanho do instalador diverge do manifesto assinado (10 vs 20 bytes).",
    UPDATE_MANIFEST_SHA256_MISMATCH: "[HIBI_ERR:UPDATE_MANIFEST_SHA256_MISMATCH] SHA-256 do instalador diverge do manifesto assinado.",
  };

  const allCodes = Object.values(RUST_UPDATER_ERROR_CODES);
  assert.equal(Object.keys(sampleRustInputs).length, allCodes.length);

  for (const file of files) {
    const localeCode = file.replace(/\.toml$/, "");
    const t = createTranslatorFromLocale(localeCode);

    // 1. Offline fallback release notes
    const fallbackReleases = getLocalFallbackReleases(t);
    assert.equal(fallbackReleases.length, 1);
    const rel = fallbackReleases[0];
    assert.equal(unresolvedPlaceholderRe.test(rel.name), false, `[${localeCode}] unresolved placeholder in release name: "${rel.name}"`);
    assert.equal(unresolvedPlaceholderRe.test(rel.body), false, `[${localeCode}] unresolved placeholder in release body`);
    const blocks = parseChangelogMarkdown(rel.body);
    assert.equal(blocks.filter((b) => b.type === "heading").length, 2, `[${localeCode}] expected 2 changelog headings`);
    assert.equal(blocks.filter((b) => b.type === "list").length, 2, `[${localeCode}] expected 2 changelog lists`);
    if (localeCode !== "pt-BR") {
      assert.equal(ptReleaseLeak.test(rel.name), false, `[${localeCode}] fallback release name leaked pt-BR: "${rel.name}"`);
      assert.equal(ptReleaseLeak.test(rel.body), false, `[${localeCode}] fallback release body leaked pt-BR`);
    }

    // 2. All 50 Rust updater error codes
    for (const code of allCodes) {
      const localized = localizeRustUpdaterError(sampleRustInputs[code], t);
      assert.ok(localized.trim().length > 0, `[${localeCode}] empty localized error for ${code}`);
      assert.equal(
        unresolvedPlaceholderRe.test(localized),
        false,
        `[${localeCode}] unresolved placeholder in ${code}: "${localized}"`
      );
      if (localeCode !== "pt-BR") {
        assert.equal(
          ptUpdaterErrLeak.test(localized),
          false,
          `[${localeCode}] Rust updater error ${code} leaked pt-BR: "${localized}"`
        );
      }
    }
  }
});

test("Source audit: zero hardcoded toLocaleString('pt-BR'|'en-US') calls remain in production src/", () => {
  const files = walkFiles(SRC_DIR, [".ts", ".tsx"]);
  const violations: string[] = [];
  const hardcodedLocaleRe = /\.toLocaleString\(\s*["'](?:pt-BR|en-US)["']/g;

  for (const file of files) {
    const content = fs.readFileSync(file, "utf8");
    const matches = content.match(hardcodedLocaleRe);
    if (matches && matches.length > 0) {
      violations.push(`${path.relative(ROOT, file)} (${matches.length}x)`);
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Hardcoded toLocaleString locale calls found in src/:\n${violations.join("\n")}`
  );
});

test("Newly localized modules switch cleanly across en, pt-BR, ja, and ar with distinct translations", () => {
  const sampleLocales = ["en", "pt-BR", "ja", "ar"] as const;
  const resultsByLocale = new Map<string, Record<string, string>>();

  try {
    for (const loc of sampleLocales) {
      const tr = createTranslatorFromLocale(loc);
      registerActiveTranslator(tr);

      let invalidJsonMsg = "";
      try {
        parseProfilesImport("{broken");
      } catch (err) {
        invalidJsonMsg = err instanceof Error ? err.message : String(err);
      }

      const firstDoc = PLUGIN_DOCS_MANIFEST[0];
      const docMeta = getLocalizedPluginDocMeta(firstDoc);
      const siDesc = describeSingleInstanceIntent({ kind: "focus" });

      resultsByLocale.set(loc, {
        mascotMood: getLocalizedMascotMoodLabel("translating"),
        healthStatus: formatHealthStatusLabel("healthy"),
        hostMatch: formatHostMatchTypeLabel("exact-host"),
        hostPreset: getLocalizedHostTimeoutPresetNote("localhost:11434", "Local Ollama (model load)"),
        backendRuntime: formatBackendRuntimeLabel("express-server"),
        singleInstanceTitle: siDesc.title,
        skipReason: detectSkipReason("   ") ?? "",
        pluginDocTitle: docMeta.title,
        sideloadStarter: getLocalizedSideloadStarterLabel("case-normalizer", "fallback"),
        invalidJsonMsg,
      });
    }
  } finally {
    registerActiveTranslator(null);
  }

  const fields = Object.keys(resultsByLocale.get("en") ?? {});
  assert.ok(fields.length >= 10);

  for (const field of fields) {
    const values = sampleLocales.map((loc) => resultsByLocale.get(loc)?.[field] ?? "");
    for (let i = 0; i < sampleLocales.length; i++) {
      assert.ok(
        values[i].trim().length > 0,
        `[${sampleLocales[i]}] empty value for ${field}`
      );
      assert.equal(
        /\{[a-zA-Z0-9_]+\}/.test(values[i]),
        false,
        `[${sampleLocales[i]}] unresolved placeholder in ${field}: "${values[i]}"`
      );
    }
    const distinctCount = new Set(values).size;
    assert.equal(
      distinctCount,
      sampleLocales.length,
      `Expected ${sampleLocales.length} distinct localized values for ${field}, got: ${JSON.stringify(values)}`
    );
  }
});







