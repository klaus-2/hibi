import { formatHkLocal } from "@/lib/utils";
import { HOTKEY_ROW_DEFINITIONS } from "@/lib/settings/hotkeyConflicts";
import type { SettingsPageId } from "@/lib/settings/settingsPageDefaults";
import { translateNow, type ActiveTranslatorFn } from "@/lib/i18n/i18nEngine";
import type { HotKeyField, HotKeysOptions } from "@/types/hibi";

export interface SettingsSearchItem {
  id: string;
  page: SettingsPageId;
  pageTitle: string;
  section: string;
  label: string;
  description: string;
  keywords: readonly string[];
  subTab?: "ui" | "translator" | "glossary" | "providers" | "routing" | "usage";
  hotkeyField?: HotKeyField;
}

export interface SettingsSearchMatch {
  item: SettingsSearchItem;
  score: number;
  hotkeyDisplay?: string;
}

function buildStaticSettingsItems(t: ActiveTranslatorFn): SettingsSearchItem[] {
  const pageGeneral = t("settings.tabs.general", undefined, "Geral");
  const pageHotkeys = t("settings.tabs.hotkeys", undefined, "Atalhos");
  const pageServices = t("settings.tabs.services", undefined, "Serviços");
  const pageLanguages = t("settings.tabs.languages", undefined, "Idiomas & i18n");
  const pagePopup = t("settings.tabs.popup", undefined, "Popup & Mouse");
  const pageExceptions = t("settings.tabs.exceptions", undefined, "Exceções");
  const pageNetwork = t("settings.tabs.network", undefined, "Rede & Proxy");
  const pageAdvanced = t("settings.tabs.advanced", undefined, "Avançado");
  const pageUpdates = t("settings.tabs.updates", undefined, "Atualizações");

  const secStartup = t("ui_settings_search.sec_general_startup", undefined, "Inicialização & Bandeja");
  const secHistorySpell = t(
    "ui_settings_search.sec_general_history_spell",
    undefined,
    "Histórico & Tradução"
  );

  return [
    // Page 0: General & Startup
    {
      id: "general-startup",
      page: 0,
      pageTitle: pageGeneral,
      section: secStartup,
      label: t("ui_settings_search.item_general_autostart_label", undefined, "Iniciar com o Windows"),
      description: t(
        "ui_settings_search.item_general_autostart_desc",
        undefined,
        "Abre o Hibi automaticamente ao ligar o computador."
      ),
      keywords: ["autostart", "boot", "windows", "inicializacao", "startup", "tray", "bandeja"],
    },
    {
      id: "general-startup",
      page: 0,
      pageTitle: pageGeneral,
      section: secStartup,
      label: t(
        "ui_settings_search.item_general_tray_label",
        undefined,
        "Ação ao iniciar & Minimizar para bandeja"
      ),
      description: t(
        "ui_settings_search.item_general_tray_desc",
        undefined,
        "Define se a janela inicia visível ou minimizada na bandeja do sistema."
      ),
      keywords: ["bandeja", "tray", "minimizar", "fechar", "startup", "close", "minimize"],
    },
    {
      id: "general-autodetect",
      page: 0,
      pageTitle: pageGeneral,
      section: t("ui_settings_search.sec_general_autodetect", undefined, "Auto-detecção & Voz"),
      label: t(
        "ui_settings_search.item_general_autodetect_label",
        undefined,
        "Primeiro idioma, segundo idioma e idioma de voz"
      ),
      description: t(
        "ui_settings_search.item_general_autodetect_desc",
        undefined,
        "Par de idiomas padrão para detecção automática e reconhecimento de fala (STT)."
      ),
      keywords: ["voz", "speech", "microfone", "autodetect", "idioma", "stt", "voice"],
    },
    {
      id: "general-single-instance",
      page: 0,
      pageTitle: pageGeneral,
      section: t(
        "ui_settings_search.sec_general_single_instance",
        undefined,
        "Instância Única (Single Instance)"
      ),
      label: t(
        "ui_settings_search.item_general_single_instance_label",
        undefined,
        "Instância única (tauri-plugin-single-instance)"
      ),
      description: t(
        "ui_settings_search.item_general_single_instance_desc",
        undefined,
        "Evita processos duplicados, traz a janela para frente e encaminha flags CLI e links hibi://."
      ),
      keywords: [
        "single instance",
        "instancia unica",
        "tauri-plugin-single-instance",
        "deeplink",
        "hibi://",
        "cli",
        "web locks",
        "broadcast",
      ],
    },
    {
      id: "general-history-spell",
      page: 0,
      pageTitle: pageGeneral,
      section: secHistorySpell,
      label: t(
        "ui_settings_search.item_general_instant_label",
        undefined,
        "Tradução instantânea ao digitar"
      ),
      description: t(
        "ui_settings_search.item_general_instant_desc",
        undefined,
        "Traduz automaticamente conforme você digita sem precisar pressionar Ctrl+Enter."
      ),
      keywords: ["instant", "instantanea", "auto traduzir", "digitar", "realtime"],
    },
    {
      id: "general-history-spell",
      page: 0,
      pageTitle: pageGeneral,
      section: secHistorySpell,
      label: t(
        "ui_settings_search.item_general_spellcheck_label",
        undefined,
        "Corretor ortográfico ao vivo & dicionário pessoal"
      ),
      description: t(
        "ui_settings_search.item_general_spellcheck_desc",
        undefined,
        "Sublinhado ondulado com corretor nativo do SO (offline) ou Yandex Speller."
      ),
      keywords: [
        "ortografia",
        "spellcheck",
        "corretor",
        "hunspell",
        "yandex",
        "dicionario pessoal",
        "sublinhado",
      ],
    },
    {
      id: "general-history-spell",
      page: 0,
      pageTitle: pageGeneral,
      section: secHistorySpell,
      label: t("ui_settings_search.item_general_history_label", undefined, "Histórico de traduções"),
      description: t(
        "ui_settings_search.item_general_history_desc",
        undefined,
        "Habilitar histórico, limpar ao sair e expandir itens automaticamente."
      ),
      keywords: ["historico", "history", "limpar", "privacidade", "expandir"],
    },
    {
      id: "general-autolookup",
      page: 0,
      pageTitle: pageGeneral,
      section: t("ui_settings_search.sec_general_autolookup", undefined, "Auto-lookup de 1 palavra"),
      label: t(
        "ui_settings_search.item_general_autolookup_label",
        undefined,
        "Auto-lookup automático de 1 palavra no dicionário"
      ),
      description: t(
        "ui_settings_search.item_general_autolookup_desc",
        undefined,
        "Consulta definição, leitura e sinônimos via CSV offline ou dicionário online/IA."
      ),
      keywords: [
        "autolookup",
        "1 palavra",
        "dicionario",
        "csv",
        "offline",
        "debounce",
        "cjk",
        "definicao",
        "modo mouse",
        "barra de icones",
        "capsula",
      ],
    },
    {
      id: "general-onboarding",
      page: 0,
      pageTitle: pageGeneral,
      section: t("ui_settings_search.sec_general_onboarding", undefined, "Guia Inicial"),
      label: t(
        "ui_settings_search.item_general_onboarding_label",
        undefined,
        "Reabrir Assistente Inicial (Onboarding)"
      ),
      description: t(
        "ui_settings_search.item_general_onboarding_desc",
        undefined,
        "Reabre o guia passo a passo de idiomas, motor principal, modo mouse e tema."
      ),
      keywords: ["onboarding", "assistente", "guia", "bem-vindo", "wizard"],
    },

    // Page 1: Global Hotkeys
    {
      id: "hotkeys-enable",
      page: 1,
      pageTitle: pageHotkeys,
      section: t("ui_settings_search.sec_hotkeys_global", undefined, "Atalhos Globais"),
      label: t("ui_settings_search.item_hotkeys_enable_label", undefined, "Ativar atalhos globais"),
      description: t(
        "ui_settings_search.item_hotkeys_enable_desc",
        undefined,
        "Habilita ou pausa todos os atalhos de teclado globais do sistema."
      ),
      keywords: ["hotkey", "atalhos", "teclado", "shortcuts", "global", "conflito", "conflict"],
    },

    // Page 2: Services & AI
    {
      id: "services-manager",
      page: 2,
      pageTitle: pageServices,
      section: t("ui_settings_search.sec_services_ai", undefined, "Motores de Tradução & IA (BYOK)"),
      label: t(
        "ui_settings_search.item_services_manager_label",
        undefined,
        "Gerenciar tradutores nativos e provedores de IA"
      ),
      description: t(
        "ui_settings_search.item_services_manager_desc",
        undefined,
        "Configure Google, DeepL, Microsoft, MyMemory, LibreTranslate, OpenAI, Anthropic, Gemini, Ollama, OCR, STT e TTS."
      ),
      keywords: [
        "servicos",
        "services",
        "ia",
        "ai",
        "byok",
        "api key",
        "openai",
        "gemini",
        "claude",
        "deepl",
        "google",
        "mymemory",
        "libretranslate",
        "argos",
        "self-hosted",
        "docker",
        "ollama",
        "ocr",
        "tts",
        "stt",
        "voz",
      ],
      subTab: "providers",
    },
    {
      id: "services-routing",
      page: 2,
      pageTitle: pageServices,
      section: t("source_routing.subtab_label", undefined, "Regras por Idioma"),
      label: t("source_routing.title", undefined, "Regras de motor por idioma de origem"),
      description: t(
        "source_routing.subtitle",
        undefined,
        "Escolhe automaticamente o motor conforme o idioma detectado (ex.: Papago para coreano, DeepL para alemão), no tradutor e no popup."
      ),
      keywords: [
        "roteamento",
        "routing",
        "regras",
        "rules",
        "idioma de origem",
        "source language",
        "papago",
        "naver",
        "deepl",
        "coreano",
        "korean",
        "alemao",
        "german",
        "japones",
        "popup",
      ],
      subTab: "routing",
    },
    {
      id: "services-usage",
      page: 2,
      pageTitle: pageServices,
      section: t("usage_panel.subtab_usage", undefined, "Uso & Cotas"),
      label: t("usage_panel.title", undefined, "Painel de uso e cotas por provedor"),
      description: t(
        "usage_panel.subtitle",
        undefined,
        "Acompanhe caracteres e tokens enviados no dia e no mês por motor e chave BYOK, com alertas de limite."
      ),
      keywords: [
        "uso",
        "usage",
        "cota",
        "cotas",
        "quota",
        "quotas",
        "token",
        "tokens",
        "caracteres",
        "chars",
        "limite",
        "alerta",
        "byok",
        "gasto",
      ],
      subTab: "usage",
    },

    // Page 3: Languages & i18n
    {
      id: "languages-ui-i18n",
      page: 3,
      pageTitle: pageLanguages,
      section: t("ui_settings_search.sec_languages_ui", undefined, "Idioma da Interface & RTL"),
      label: t(
        "ui_settings_search.item_languages_ui_label",
        undefined,
        "Editor TOML de idiomas da interface e direção RTL / LTR"
      ),
      description: t(
        "ui_settings_search.item_languages_ui_desc",
        undefined,
        "Altera idioma da UI (20 arquivos TOML), direção dir='rtl' automática ou manual e traduções customizadas."
      ),
      keywords: [
        "i18n",
        "toml",
        "idioma",
        "language",
        "rtl",
        "ltr",
        "dir",
        "arabe",
        "hebraico",
        "bidi",
        "interface",
      ],
      subTab: "ui",
    },
    {
      id: "languages-translator-visible",
      page: 3,
      pageTitle: pageLanguages,
      section: t(
        "ui_settings_search.sec_languages_translator",
        undefined,
        "Idiomas Visíveis no Tradutor"
      ),
      label: t(
        "ui_settings_search.item_languages_visible_label",
        undefined,
        "Selecionar idiomas visíveis nos menus do tradutor"
      ),
      description: t(
        "ui_settings_search.item_languages_visible_desc",
        undefined,
        "Oculte ou exiba idiomas específicos nos seletores de origem e destino."
      ),
      keywords: [
        "idiomas visiveis",
        "ocultar idioma",
        "lista idiomas",
        "translator languages",
        "filtro idiomas",
      ],
      subTab: "translator",
    },
    {
      id: "languages-glossary",
      page: 3,
      pageTitle: pageLanguages,
      section: t("glossary.title", undefined, "Glossário & Termos Fixos"),
      label: t("glossary.title", undefined, "Glossário & Termos Fixos"),
      description: t(
        "glossary.subtitle",
        undefined,
        "Defina termos com tradução fixa ou palavras que nunca devem ser traduzidas em todas as traduções."
      ),
      keywords: [
        "glossario",
        "glossary",
        "termos",
        "fixos",
        "nao traduzir",
        "dnt",
        "marca",
        "brand",
        "terminologia",
        "csv",
      ],
      subTab: "glossary",
    },

    // Page 4: Popup & Mouse Mode
    {
      id: "popup-behavior",
      page: 4,
      pageTitle: pagePopup,
      section: t("ui_settings_search.sec_popup_behavior", undefined, "Comportamento do Popup"),
      label: t(
        "ui_settings_search.item_popup_mouse_label",
        undefined,
        "Modo mouse ao selecionar texto"
      ),
      description: t(
        "ui_settings_search.item_popup_mouse_desc",
        undefined,
        "Escolhe entre cápsula de ícones, tradução direta ou tradução com leitura em voz alta."
      ),
      keywords: [
        "popup",
        "mouse",
        "selecao",
        "capsula",
        "flutuante",
        "auto-ocultar",
        "timeout",
        "foco",
        "arrastar",
      ],
    },
    {
      id: "popup-colors",
      page: 4,
      pageTitle: pagePopup,
      section: t("ui_settings_search.sec_popup_colors", undefined, "Aparência do Popup"),
      label: t(
        "ui_settings_search.item_popup_colors_label",
        undefined,
        "Transparência e cores do popup"
      ),
      description: t(
        "ui_settings_search.item_popup_colors_desc",
        undefined,
        "Personaliza transparência (%) e cores de fundo, texto e borda da janela pop-up."
      ),
      keywords: ["transparencia", "opacidade", "cor", "colors", "tema", "estudio", "borda", "fundo"],
    },

    // Page 5: Exceptions
    {
      id: "exceptions-list",
      page: 5,
      pageTitle: pageExceptions,
      section: t("ui_settings_search.sec_exceptions_app", undefined, "Exceções por Aplicativo"),
      label: t(
        "ui_settings_search.item_exceptions_list_label",
        undefined,
        "Lista de executáveis e classes de janela ignorados"
      ),
      description: t(
        "ui_settings_search.item_exceptions_list_desc",
        undefined,
        "Impede disparos de atalhos ou popup em programas específicos como jogos ou terminais."
      ),
      keywords: [
        "excecao",
        "excecoes",
        "exception",
        "exceptions",
        "executavel",
        "exe",
        "classe",
        "mstsc",
        "console",
        "ignorar",
        "smart detection",
        "deteccao inteligente",
        "blocklist",
        "bloqueio",
        "lista de bloqueio",
        "ctrl+c+c",
        "1password",
        "bitwarden",
        "keepass",
        "senha",
        "password",
        "terminal",
        "powershell",
        "wt.exe",
      ],
    },

    // Page 6: Network, Resilience & Proxy
    {
      id: "network-proxy",
      page: 6,
      pageTitle: pageNetwork,
      section: t("ui_settings_search.sec_network_proxy", undefined, "Conexão & Proxy"),
      label: t(
        "ui_settings_search.item_network_proxy_label",
        undefined,
        "Timeout global de requisição e Proxy HTTP/SOCKS"
      ),
      description: t(
        "ui_settings_search.item_network_proxy_desc",
        undefined,
        "Define timeout padrão por tentativa e configuração de proxy do sistema ou manual."
      ),
      keywords: [
        "rede",
        "network",
        "proxy",
        "timeout",
        "porta",
        "host",
        "socks",
        "http",
        "dpapi",
        "keychain",
        "keyring",
        "aes",
        "criptografia",
        "cofre",
        "senha",
      ],
    },
    {
      id: "network-host-timeouts",
      page: 6,
      pageTitle: pageNetwork,
      section: t("ui_settings_search.sec_network_host_timeouts", undefined, "Timeout por Host"),
      label: t(
        "ui_settings_search.item_network_host_timeouts_label",
        undefined,
        "Regras de timeout por host / domínio"
      ),
      description: t(
        "ui_settings_search.item_network_host_timeouts_desc",
        undefined,
        "Define limites personalizados em ms por hostname ou wildcard (ex: *.openai.com, localhost)."
      ),
      keywords: [
        "timeout por host",
        "host timeout",
        "dominio",
        "wildcard",
        "localhost",
        "ollama",
        "override",
      ],
    },
    {
      id: "network-retry",
      page: 6,
      pageTitle: pageNetwork,
      section: t("ui_settings_search.sec_network_retry", undefined, "Retry, Backoff & Retry-After"),
      label: t(
        "ui_settings_search.item_network_retry_label",
        undefined,
        "Retry exponencial, Jitter, Retry-After (RFC 9110) e Circuit Breaker"
      ),
      description: t(
        "ui_settings_search.item_network_retry_desc",
        undefined,
        "Configura retentativas automáticas em 429/5xx, backoff inicial/máximo, jitter e circuit breaker."
      ),
      keywords: [
        "retry",
        "backoff",
        "retry-after",
        "rfc 9110",
        "jitter",
        "circuit breaker",
        "429",
        "rate limit",
        "resiliencia",
      ],
    },
    {
      id: "network-health",
      page: 6,
      pageTitle: pageNetwork,
      section: t("ui_settings_search.sec_network_health", undefined, "Monitoramento & Health-Check"),
      label: t(
        "ui_settings_search.item_network_health_label",
        undefined,
        "Health-Check automático e painel de saúde dos provedores"
      ),
      description: t(
        "ui_settings_search.item_network_health_desc",
        undefined,
        "Verifica disponibilidade do servidor local e testa conectividade/latência dos provedores."
      ),
      keywords: [
        "health",
        "health-check",
        "saude",
        "latencia",
        "ping",
        "probe",
        "status",
        "monitoramento",
      ],
    },

    // Page 7: Advanced
    {
      id: "advanced-behavior",
      page: 7,
      pageTitle: pageAdvanced,
      section: t(
        "ui_settings_search.sec_advanced_behavior",
        undefined,
        "Comportamento Avançado & Bandeja"
      ),
      label: t(
        "ui_settings_search.item_advanced_behavior_label",
        undefined,
        "Ação de cópia, navegador padrão, domínio e quebras de linha"
      ),
      description: t(
        "ui_settings_search.item_advanced_behavior_desc",
        undefined,
        "Configura Ctrl+C vs Ctrl+Insert, domínio preferido, remoção de quebras de linha e áudio mais lento."
      ),
      keywords: [
        "avancado",
        "advanced",
        "copia",
        "clipboard",
        "ctrl+insert",
        "navegador",
        "browser",
        "dominio",
        "quebra de linha",
        "audio lento",
        "bandeja",
        "flyout",
      ],
    },
    {
      id: "advanced-translation-cache",
      page: 7,
      pageTitle: pageAdvanced,
      section: t("translation_cache.title", undefined, "Cache local de traduções"),
      label: t("translation_cache.title", undefined, "Cache local de traduções"),
      description: t(
        "translation_cache.subtitle",
        undefined,
        "Armazena traduções por texto, par de idiomas e motor para reutilizar instantaneamente em consultas repetidas."
      ),
      keywords: [
        "cache",
        "local",
        "repetidas",
        "limpar cache",
        "clear cache",
        "lru",
        "ttl",
        "instantaneo",
        "economia",
        "historico",
      ],
    },
    {
      id: "advanced-ocr-offline",
      page: 7,
      pageTitle: pageAdvanced,
      section: t(
        "ui_settings_search.sec_advanced_ocr_offline",
        undefined,
        "Modelos OCR Offline (Tesseract WASM)"
      ),
      label: t(
        "ui_settings_search.item_advanced_ocr_offline_label",
        undefined,
        "Modelos de idioma OCR embutidos, download offline e importação .traineddata"
      ),
      description: t(
        "ui_settings_search.item_advanced_ocr_offline_desc",
        undefined,
        "Gerencia pacotes de idioma Tesseract WASM embutidos (por, eng, spa), cache local e importação offline."
      ),
      keywords: [
        "ocr",
        "tesseract",
        "wasm",
        "offline",
        "traineddata",
        "modelo",
        "modelos",
        "cache",
        "baixar",
        "importar",
        "idioma",
        "sha256",
        "sha-256",
        "checksum",
        "pinado",
        "pinned",
        "estrito",
        "strict",
        "integridade",
        "integrity",
      ],
    },
    {
      id: "advanced-encrypted-backup",
      page: 7,
      pageTitle: pageAdvanced,
      section: t("encrypted_backup.title", undefined, "Encrypted Backup & Sync (.hibi-backup)"),
      label: t("encrypted_backup.search_label", undefined, "Encrypted Backup & Sync (.hibi-backup)"),
      description: t(
        "encrypted_backup.subtitle",
        undefined,
        "Export and restore settings, glossaries, translation memory, themes, AI profiles (without leaking plaintext keys), and layouts in a single password-protected file."
      ),
      keywords: [
        "backup",
        "sync",
        "sincronizacao",
        "hibi-backup",
        "criptografado",
        "encrypted",
        "vault",
        "cofre",
        "aes",
        "pbkdf2",
        "exportar",
        "export",
        "importar",
        "import",
        "restaurar",
        "restore",
        "senha",
        "password",
        "glossario",
        "memoria de traducao",
        "temas",
        "perfis ia",
        "layouts",
      ],
    },

    // Page 8: Updates
    {
      id: "updates-section",
      page: 8,
      pageTitle: pageUpdates,
      section: t("ui_settings_search.sec_updates_github", undefined, "Atualizações via GitHub Releases"),
      label: t(
        "ui_settings_search.item_updates_section_label",
        undefined,
        "Verificação automática de atualizações e changelog"
      ),
      description: t(
        "ui_settings_search.item_updates_section_desc",
        undefined,
        "Define intervalo de checagem, download/reinício automático, pré-lançamentos e repositório GitHub."
      ),
      keywords: [
        "atualizacao",
        "atualizacoes",
        "update",
        "updates",
        "github",
        "release",
        "versao",
        "changelog",
        "prerelease",
        "download",
        "novidades",
      ],
    },
  ];
}

export function normalizeSearchText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function getLocalizedHotkeyLabel(
  field: HotKeyField,
  fallback: string,
  t: ActiveTranslatorFn
): string {
  switch (field) {
    case "HotKeyMainWindow":
      return t("ui_settings.hk_main_window", undefined, fallback);
    case "HotKeyPopupWindow":
      return t("ui_settings.hk_popup_window", undefined, fallback);
    case "HotKeyPopupWindowReverse":
      return t("ui_settings.hk_popup_window_reverse", undefined, fallback);
    case "HotKeyDictionary":
      return t("ui_settings.hk_dictionary", undefined, fallback);
    case "HotKeyHistory":
      return t("ui_settings.hk_history", undefined, fallback);
    case "HotKeyKeyboard":
      return t("ui_settings.hk_keyboard", undefined, fallback);
    case "HotKeyListenText":
      return t("ui_settings.hk_listen_text", undefined, fallback);
    case "HotKeyCopyTranslation":
      return t("ui_settings.hk_copy_translation", undefined, fallback);
    case "HotKeyReplaceSelection":
      return t("ui_settings.hk_replace_selection", undefined, fallback);
    case "HotKeySwitchMouseMode":
      return t("ui_settings.hk_switch_mouse_mode", undefined, fallback);
    case "HotKeyTranslateClipboard":
      return t("ui_settings.hk_translate_clipboard", undefined, fallback);
    case "HotKeyTranslateClipboardInMainWindow":
      return t("ui_settings.hk_translate_clipboard_main", undefined, fallback);
    case "HotKeyTranslateClipboardInPopupWindow":
      return t("ui_settings.hk_translate_clipboard_popup", undefined, fallback);
    case "HotKeyDictionaryClipboard":
      return t("ui_settings.hk_dictionary_clipboard", undefined, fallback);
    case "HotKeyConvertTextLayout":
      return t("ui_settings.hk_convert_text_layout", undefined, fallback);
    case "HotKeyListenTranslation":
      return t("ui_settings.hk_listen_translation", undefined, fallback);
    case "HotKeyTextRecognition":
      return t("ui_settings.hk_text_recognition", undefined, fallback);
    case "HotKeySpeechInput":
      return t("ui_settings.hk_speech_input", undefined, fallback);
  }
}

export function buildSettingsSearchCatalog(
  hotkeyLabels?: Partial<Record<HotKeyField, string>>,
  t: ActiveTranslatorFn = translateNow
): SettingsSearchItem[] {
  const pageHotkeys = t("settings.tabs.hotkeys", undefined, "Atalhos");
  const secHotkeys = t("ui_settings_search.sec_hotkeys_global", undefined, "Atalhos Globais");
  const hotkeyItems: SettingsSearchItem[] = HOTKEY_ROW_DEFINITIONS.map((row) => {
    const label = hotkeyLabels?.[row.field] || getLocalizedHotkeyLabel(row.field, row.fallbackLabel, t);
    return {
      id: `hotkey-${row.field}`,
      page: 1,
      pageTitle: pageHotkeys,
      section: secHotkeys,
      label,
      description: t(
        "ui_settings_search.hotkey_desc",
        { label },
        `Atalho global para: ${label}.`
      ),
      keywords: ["atalho", "hotkey", "shortcut", "tecla", row.field.toLowerCase()],
      hotkeyField: row.field,
    };
  });
  return [...buildStaticSettingsItems(t), ...hotkeyItems];
}

function compactShortcut(text: string): string {
  return normalizeSearchText(text).replace(/\s*\+\s*/g, "+").replace(/\s+/g, "");
}

/**
 * Searches all Settings items (including live assigned hotkey bindings) using accent-insensitive
 * multi-token ranking.
 */
export function searchSettings(
  query: string,
  opts?: {
    hotkeys?: HotKeysOptions | null;
    hotkeyLabels?: Partial<Record<HotKeyField, string>>;
    hotkeyDisplays?: Record<string, string>;
    limit?: number;
    t?: ActiveTranslatorFn;
  }
): SettingsSearchMatch[] {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) return [];

  const tokens = normalizedQuery.split(" ").filter(Boolean);
  const compactQuery = compactShortcut(query);
  const catalog = buildSettingsSearchCatalog(opts?.hotkeyLabels, opts?.t ?? translateNow);
  const results: SettingsSearchMatch[] = [];

  for (const item of catalog) {
    const labelNorm = normalizeSearchText(item.label);
    const sectionNorm = normalizeSearchText(item.section);
    const descNorm = normalizeSearchText(item.description);
    const pageNorm = normalizeSearchText(item.pageTitle);
    const keywordsNorm = item.keywords.map(normalizeSearchText);

    let hotkeyDisplay: string | undefined;
    let hotkeyNorm = "";
    let hotkeyCompact = "";
    if (item.hotkeyField && opts?.hotkeys) {
      const code = Number(opts.hotkeys[item.hotkeyField] || 0);
      hotkeyDisplay = opts.hotkeyDisplays?.[item.hotkeyField] || formatHkLocal(code) || undefined;
      if (hotkeyDisplay) {
        hotkeyNorm = normalizeSearchText(hotkeyDisplay);
        hotkeyCompact = compactShortcut(hotkeyDisplay);
      }
    }

    // Special direct shortcut match (e.g. "ctrl+q" or "ctrl + q")
    let score = 0;
    if (hotkeyCompact && compactQuery.length >= 2 && hotkeyCompact.includes(compactQuery)) {
      score += hotkeyCompact === compactQuery ? 120 : 85;
    }

    let matchedAllTokens = true;
    for (const token of tokens) {
      let tokenScore = 0;
      if (labelNorm === token) tokenScore = Math.max(tokenScore, 100);
      else if (labelNorm.startsWith(token)) tokenScore = Math.max(tokenScore, 75);
      else if (labelNorm.includes(token)) tokenScore = Math.max(tokenScore, 55);

      if (keywordsNorm.some((kw) => kw === token)) tokenScore = Math.max(tokenScore, 70);
      else if (keywordsNorm.some((kw) => kw.includes(token))) tokenScore = Math.max(tokenScore, 45);

      if (sectionNorm.includes(token)) tokenScore = Math.max(tokenScore, 40);
      if (pageNorm.includes(token)) tokenScore = Math.max(tokenScore, 35);
      if (descNorm.includes(token)) tokenScore = Math.max(tokenScore, 28);
      if (hotkeyNorm && hotkeyNorm.includes(token)) tokenScore = Math.max(tokenScore, 65);

      if (tokenScore === 0) {
        matchedAllTokens = false;
        break;
      }
      score += tokenScore;
    }

    if (matchedAllTokens || score >= 85) {
      if (labelNorm.includes(normalizedQuery)) score += 30;
      results.push({
        item,
        score,
        ...(hotkeyDisplay ? { hotkeyDisplay } : {}),
      });
    }
  }

  results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.item.page !== b.item.page) return a.item.page - b.item.page;
    return a.item.label.localeCompare(b.item.label);
  });

  const limit = opts?.limit ?? 30;
  return results.slice(0, limit);
}

/**
 * Counts how many search matches exist on each settings page (0..8) for sidebar indicators.
 */
export function countSearchMatchesByPage(
  matches: readonly SettingsSearchMatch[]
): Record<SettingsPageId, number> {
  const counts: Record<SettingsPageId, number> = {
    0: 0,
    1: 0,
    2: 0,
    3: 0,
    4: 0,
    5: 0,
    6: 0,
    7: 0,
    8: 0,
  };
  for (const m of matches) {
    counts[m.item.page] += 1;
  }
  return counts;
}

/**
 * Returns localized quick-search suggestion chips for the Settings empty search state.
 * Technical protocol/shortcut tokens stay universal while descriptive terms follow the active locale.
 */
export function getSettingsSampleSearches(
  t: ActiveTranslatorFn = translateNow
): readonly string[] {
  return [
    "backoff",
    "timeout",
    "rtl",
    "ctrl+q",
    t("ui_settings_search.sample_instance"),
    t("ui_settings_search.sample_exception"),
  ];
}

