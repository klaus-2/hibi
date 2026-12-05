import { parseXdxfEntries, serializeEntriesToXdxf } from "@/lib/offlineDict/xdxfParser";
import type { OfflineDictEntry, XdxfParseResult } from "@/lib/offlineDict/offlineDictTypes";

export type XdxfCatalogCategory = "general" | "technical" | "language";

export interface XdxfCatalogEntrySpec {
  id: string;
  name: string;
  description: string;
  sourceLang: string;
  targetLang: string;
  category: XdxfCatalogCategory;
  license: string;
  licenseUrl: string;
  version: string;
  fileName: string;
  sampleTerm: string;
  entryCount: number;
  byteSize: number;
  sha256: string;
}

export type XdxfInstallStage = "idle" | "downloading" | "verifying" | "indexing" | "installed" | "error";

export interface XdxfInstallProgress {
  stage: XdxfInstallStage;
  percent: number;
  computedSha256?: string;
  error?: string;
}

export interface XdxfIntegrityResult {
  ok: boolean;
  computedSha256: string;
  expectedSha256: string;
  byteSize: number;
}

export interface XdxfCatalogDownloadOutcome {
  spec: XdxfCatalogEntrySpec;
  rawXdxf: string;
  byteSize: number;
  computedSha256: string;
  source: "network" | "bundled";
  parsed: XdxfParseResult;
}

export class XdxfIntegrityError extends Error {
  readonly expectedSha256: string;
  readonly computedSha256: string;

  constructor(message: string, expectedSha256: string, computedSha256: string) {
    super(message);
    this.name = "XdxfIntegrityError";
    this.expectedSha256 = expectedSha256;
    this.computedSha256 = computedSha256;
  }
}

export const MAX_CATALOG_XDXF_BYTES = 50 * 1024 * 1024;
const CATALOG_ID_PATTERN = /^[a-z0-9-]+$/;

interface RawPackDefinition {
  id: string;
  name: string;
  description: string;
  sourceLang: string;
  targetLang: string;
  category: XdxfCatalogCategory;
  license: string;
  licenseUrl: string;
  version: string;
  fileName: string;
  sampleTerm: string;
  abbreviations?: Record<string, string>;
  entries: Array<Omit<OfflineDictEntry, "rowIndex" | "extras">>;
}

const RAW_CATALOG_PACKS: ReadonlyArray<RawPackDefinition> = [
  {
    id: "xdxf-en-pt-core",
    name: "English → Português (Núcleo Aberto)",
    description:
      "Vocabulário essencial de uso diário, leitura acadêmica e expressões frequentes com fonética, classe gramatical e exemplos.",
    sourceLang: "EN",
    targetLang: "PT",
    category: "general",
    license: "CC-BY-SA 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
    version: "2026.12",
    fileName: "hibi-en-pt-core.xdxf",
    sampleTerm: "resilient",
    abbreviations: { n: "substantivo", v: "verbo", adj: "adjetivo", adv: "advérbio" },
    entries: [
      {
        term: "resilient",
        reading: "/rɪˈzɪl.jənt/",
        partOfSpeech: "adj",
        definition: "resiliente; capaz de se recuperar rapidamente de falhas ou condições adversas.",
        example: "A resilient network reroutes traffic automatically.",
        synonyms: ["adaptable", "robust", "hardy"],
        tags: ["everyday", "academic"],
      },
      {
        term: "threshold",
        reading: "/ˈθreʃ.hoʊld/",
        partOfSpeech: "n",
        definition: "limiar; ponto ou valor mínimo a partir do qual um efeito ou alerta é acionado.",
        example: "Alert the user when monthly usage reaches the 80% threshold.",
        synonyms: ["limit", "boundary", "cutoff"],
        tags: ["everyday", "technical"],
      },
      {
        term: "concise",
        reading: "/kənˈsaɪs/",
        partOfSpeech: "adj",
        definition: "conciso; que expressa muita informação de maneira breve e clara.",
        example: "Keep release notes concise and actionable.",
        synonyms: ["succinct", "brief", "terse"],
        tags: ["writing"],
      },
      {
        term: "seamless",
        reading: "/ˈsiːm.ləs/",
        partOfSpeech: "adj",
        definition: "fluido; sem interrupções ou transições perceptíveis.",
        example: "Dictionary indexing runs in a seamless background step.",
        synonyms: ["smooth", "fluid", "continuous"],
        tags: ["ux", "everyday"],
      },
      {
        term: "subtle",
        reading: "/ˈsʌt.əl/",
        partOfSpeech: "adj",
        definition: "sutil; delicado ou discreto, exigindo atenção para ser percebido.",
        example: "Use subtle hairline dividers instead of heavy borders.",
        synonyms: ["delicate", "understated", "nuanced"],
        tags: ["design", "everyday"],
      },
      {
        term: "mitigate",
        reading: "/ˈmɪt.ɪ.ɡeɪt/",
        partOfSpeech: "v",
        definition: "mitigar; reduzir a gravidade, o risco ou o impacto negativo de algo.",
        example: "Hash verification helps mitigate supply-chain tampering.",
        synonyms: ["alleviate", "reduce", "lessen"],
        tags: ["academic", "security"],
      },
      {
        term: "unambiguous",
        reading: "/ˌʌn.æmˈbɪɡ.ju.əs/",
        partOfSpeech: "adj",
        definition: "inequívoco; claro e aberto a apenas uma interpretação.",
        example: "Provide unambiguous feedback after verifying the checksum.",
        synonyms: ["explicit", "clear", "definite"],
        tags: ["academic"],
      },
      {
        term: "nuance",
        reading: "/ˈnjuː.ɑːns/",
        partOfSpeech: "n",
        definition: "nuance; diferença sutil de significado, expressão ou tom.",
        example: "Good translations preserve the cultural nuance of idioms.",
        synonyms: ["subtlety", "shade", "distinction"],
        tags: ["language"],
      },
      {
        term: "ephemeral",
        reading: "/ɪˈfem.ər.əl/",
        partOfSpeech: "adj",
        definition: "efêmero; que dura muito pouco tempo ou não é persistido.",
        example: "Ephemeral captures are cleared when the overlay closes.",
        synonyms: ["transient", "short-lived", "fleeting"],
        tags: ["academic", "technical"],
      },
      {
        term: "pragmatic",
        reading: "/præɡˈmæt.ɪk/",
        partOfSpeech: "adj",
        definition: "pragmático; orientado a resultados práticos em vez de teoria abstrata.",
        example: "Choose a pragmatic default that works out of the box.",
        synonyms: ["practical", "realistic", "sensible"],
        tags: ["everyday"],
      },
      {
        term: "verbatim",
        reading: "/vɜːrˈbeɪ.tɪm/",
        partOfSpeech: "adv",
        definition: "literalmente; palavra por palavra, exatamente como no original.",
        example: "Quote the error message verbatim in the bug report.",
        synonyms: ["word-for-word", "literally"],
        tags: ["writing"],
      },
      {
        term: "ubiquitous",
        reading: "/juːˈbɪk.wɪ.təs/",
        partOfSpeech: "adj",
        definition: "onipresente; encontrado ou presente em praticamente todo lugar.",
        example: "UTF-8 has become ubiquitous across modern web stacks.",
        synonyms: ["omnipresent", "pervasive", "universal"],
        tags: ["academic"],
      },
      {
        term: "candid",
        reading: "/ˈkæn.dɪd/",
        partOfSpeech: "adj",
        definition: "franco; sincero e direto ao expressar uma opinião.",
        example: "Her candid review caught two subtle edge cases.",
        synonyms: ["frank", "honest", "forthright"],
        tags: ["everyday"],
      },
      {
        term: "meticulous",
        reading: "/məˈtɪk.jə.ləs/",
        partOfSpeech: "adj",
        definition: "meticuloso; extremamente cuidadoso e atento aos detalhes.",
        example: "Meticulous spacing gives the dashboard a calm visual rhythm.",
        synonyms: ["thorough", "careful", "precise"],
        tags: ["everyday"],
      },
      {
        term: "leverage",
        reading: "/ˈlev.ər.ɪdʒ/",
        partOfSpeech: "v",
        definition: "aproveitar ao máximo; usar um recurso existente para obter vantagem.",
        example: "Leverage Web Crypto APIs for native SHA-256 verification.",
        synonyms: ["utilize", "harness", "exploit"],
        tags: ["business", "technical"],
      },
      {
        term: "scaffolding",
        reading: "/ˈskæf.əl.dɪŋ/",
        partOfSpeech: "n",
        definition: "estrutura de apoio; andaime ou base temporária para construir algo maior.",
        example: "Remove temporary scaffolding before shipping to production.",
        synonyms: ["framework", "support", "skeleton"],
        tags: ["technical"],
      },
    ],
  },
  {
    id: "xdxf-dev-systems-en-pt",
    name: "Systems & Engineering Glossary (EN → PT)",
    description:
      "Glossário técnico aberto para engenharia de software, redes, criptografia, bancos de dados e sistemas distribuídos.",
    sourceLang: "EN",
    targetLang: "PT",
    category: "technical",
    license: "CC0 1.0 Public Domain",
    licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
    version: "2026.12",
    fileName: "hibi-dev-systems-en-pt.xdxf",
    sampleTerm: "idempotency",
    abbreviations: { n: "substantivo", v: "verbo" },
    entries: [
      {
        term: "idempotency",
        reading: "/ˌaɪ.demˈpoʊ.tən.si/",
        partOfSpeech: "n",
        definition: "idempotência; propriedade de uma operação que produz o mesmo efeito mesmo quando executada várias vezes.",
        example: "PUT requests should preserve idempotency across retries.",
        synonyms: ["repeat-safety"],
        tags: ["distributed-systems", "api"],
      },
      {
        term: "backpressure",
        reading: "/ˈbæk.preʃ.ər/",
        partOfSpeech: "n",
        definition: "contrapressão; mecanismo pelo qual um consumidor lento sinaliza ao produtor para reduzir a taxa de envio.",
        example: "Apply backpressure so continuous OCR never floods the queue.",
        synonyms: ["flow-control", "throttling"],
        tags: ["streams", "performance"],
      },
      {
        term: "checksum",
        reading: "/ˈtʃek.sʌm/",
        partOfSpeech: "n",
        definition: "soma de verificação / digest criptográfico usado para validar a integridade de um arquivo após download.",
        example: "Reject the dictionary archive if its SHA-256 checksum mismatches.",
        synonyms: ["digest", "hash"],
        tags: ["security"],
      },
      {
        term: "circuit breaker",
        reading: "/ˈsɜːr.kɪt ˈbreɪ.kər/",
        partOfSpeech: "n",
        definition: "disjuntor de rede; padrão que interrompe temporariamente chamadas a um provedor com falhas consecutivas.",
        example: "The circuit breaker opens after five consecutive 503 responses.",
        synonyms: ["fault-isolation"],
        tags: ["resilience"],
      },
      {
        term: "deadlock",
        reading: "/ˈded.lɑːk/",
        partOfSpeech: "n",
        definition: "impasse; estado em que duas ou mais tarefas ficam bloqueadas aguardando recursos mantidos uma pela outra.",
        example: "Acquire locks in a consistent order to prevent deadlock.",
        synonyms: ["lock-cycle"],
        tags: ["concurrency"],
      },
      {
        term: "memoization",
        reading: "/ˌmem.oʊ.aɪˈzeɪ.ʃən/",
        partOfSpeech: "n",
        definition: "memoização; técnica de cache que armazena o resultado de chamadas puras para entradas repetidas.",
        example: "Memoization avoids recomputing search results on unchanged frames.",
        synonyms: ["result-caching"],
        tags: ["algorithms"],
      },
      {
        term: "allowlist",
        reading: "/əˈlaʊ.lɪst/",
        partOfSpeech: "n",
        definition: "lista de permissão; conjunto explícito de itens autorizados enquanto todos os demais são negados.",
        example: "Only catalog IDs present in the allowlist are served.",
        synonyms: ["permit-list"],
        tags: ["security"],
      },
      {
        term: "blocklist",
        reading: "/ˈblɑːk.lɪst/",
        partOfSpeech: "n",
        definition: "lista de bloqueio; conjunto explícito de aplicativos, hosts ou regras onde um recurso permanece desativado.",
        example: "Add password managers to the popup blocklist.",
        synonyms: ["denylist", "exclusion-list"],
        tags: ["security", "privacy"],
      },
      {
        term: "serialization",
        reading: "/ˌsɪr.i.ə.ləˈzeɪ.ʃən/",
        partOfSpeech: "n",
        definition: "serialização; conversão de estruturas de dados em memória para um formato transmissível ou armazenável.",
        example: "Binary IPC avoids base64 serialization overhead.",
        synonyms: ["marshaling", "encoding"],
        tags: ["systems"],
      },
      {
        term: "telemetry",
        reading: "/təˈlem.ə.tri/",
        partOfSpeech: "n",
        definition: "telemetria; coleta automatizada de métricas e medições sobre o comportamento de um sistema.",
        example: "Local usage telemetry stays strictly inside browser storage.",
        synonyms: ["instrumentation", "metrics"],
        tags: ["observability"],
      },
      {
        term: "latency",
        reading: "/ˈleɪ.tən.si/",
        partOfSpeech: "n",
        definition: "latência; intervalo de tempo entre o disparo de uma requisição e o recebimento da primeira resposta.",
        example: "Window pooling cut OCR launch latency below 40 milliseconds.",
        synonyms: ["delay", "lag"],
        tags: ["performance"],
      },
      {
        term: "sandbox",
        reading: "/ˈsænd.bɑːks/",
        partOfSpeech: "n",
        definition: "ambiente isolado que restringe permissões de código externo ou plugins para proteger o sistema.",
        example: "Untrusted plugins execute inside a strict permission sandbox.",
        synonyms: ["isolation-container"],
        tags: ["security"],
      },
    ],
  },
  {
    id: "xdxf-en-es-core",
    name: "English → Español (Léxico Libre)",
    description:
      "Diccionario bilingüe abierto con vocabulario cotidiano, verbos frecuentes, sinónimos y ejemplos en contexto.",
    sourceLang: "EN",
    targetLang: "ES",
    category: "general",
    license: "CC-BY-SA 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
    version: "2026.12",
    fileName: "hibi-en-es-core.xdxf",
    sampleTerm: "reliable",
    entries: [
      {
        term: "reliable",
        reading: "/rɪˈlaɪ.ə.bəl/",
        partOfSpeech: "adj",
        definition: "fiable, confiable; que funciona de forma constante y predecible.",
        example: "Offline dictionaries provide reliable lookups without internet.",
        synonyms: ["dependable", "trustworthy"],
        tags: ["general"],
      },
      {
        term: "streamline",
        reading: "/ˈstriːm.laɪn/",
        partOfSpeech: "v",
        definition: "agilizar, optimizar; simplificar un proceso para hacerlo más eficiente.",
        example: "One-click installation streamlines setting up dictionaries.",
        synonyms: ["simplify", "optimize"],
        tags: ["productivity"],
      },
      {
        term: "accurate",
        reading: "/ˈæk.jə.rət/",
        partOfSpeech: "adj",
        definition: "preciso, exacto; libre de errores y fiel a los hechos.",
        example: "Region OCR delivers accurate subtitles in real time.",
        synonyms: ["exact", "precise"],
        tags: ["general"],
      },
      {
        term: "privacy",
        reading: "/ˈpraɪ.və.si/",
        partOfSpeech: "n",
        definition: "privacidad; derecho y control sobre qué información se comparte o captura.",
        example: "Blocklist mode protects privacy inside password managers.",
        synonyms: ["confidentiality"],
        tags: ["security"],
      },
      {
        term: "quota",
        reading: "/ˈkwoʊ.tə/",
        partOfSpeech: "n",
        definition: "cuota; límite asignado de caracteres, tokens o solicitudes en un período.",
        example: "Track your monthly API quota before reaching the billing cap.",
        synonyms: ["allowance", "limit"],
        tags: ["technical"],
      },
      {
        term: "subtitle",
        reading: "/ˈsʌb.taɪ.təl/",
        partOfSpeech: "n",
        definition: "subtítulo; texto superpuesto que transcribe o traduce diálogos en vídeo o juegos.",
        example: "Pin the subtitle bar to translate lines automatically.",
        synonyms: ["caption"],
        tags: ["media"],
      },
      {
        term: "verify",
        reading: "/ˈver.ɪ.faɪ/",
        partOfSpeech: "v",
        definition: "verificar, comprobar; confirmar la autenticidad o integridad de un dato.",
        example: "Always verify the SHA-256 hash before indexing.",
        synonyms: ["validate", "confirm"],
        tags: ["security"],
      },
      {
        term: "shortcut",
        reading: "/ˈʃɔːrt.kʌt/",
        partOfSpeech: "n",
        definition: "atajo de teclado; combinación de teclas que ejecuta una acción al instante.",
        example: "Disable the Ctrl+C+C shortcut inside terminal apps.",
        synonyms: ["hotkey", "keybinding"],
        tags: ["ui"],
      },
      {
        term: "glossary",
        reading: "/ˈɡlɑː.sər.i/",
        partOfSpeech: "n",
        definition: "glosario; repertorio de términos especializados con sus definiciones.",
        example: "Export the custom glossary in standard XDXF format.",
        synonyms: ["lexicon", "vocabulary"],
        tags: ["language"],
      },
      {
        term: "prompt",
        reading: "/prɑːmpt/",
        partOfSpeech: "adj",
        definition: "rápido, oportuno; que ocurre sin demora.",
        example: "Prompt feedback keeps interactive tools responsive.",
        synonyms: ["immediate", "timely"],
        tags: ["general"],
      },
    ],
  },
  {
    id: "xdxf-en-ja-core",
    name: "English → 日本語 (Core & Readings)",
    description:
      "Essential English–Japanese dictionary with kanji, kana readings, romaji notes, and practical sentences.",
    sourceLang: "EN",
    targetLang: "JA",
    category: "language",
    license: "CC-BY-SA 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
    version: "2026.12",
    fileName: "hibi-en-ja-core.xdxf",
    sampleTerm: "dictionary",
    entries: [
      {
        term: "dictionary",
        reading: "じしょ (jisho)",
        partOfSpeech: "n",
        definition: "辞書 — 言葉の意味や読み方を調べるための本やデータベース。",
        example: "オフライン辞書を使うと通信なしで即座に検索できます。",
        synonyms: ["lexicon", "wordbook"],
        tags: ["language"],
      },
      {
        term: "translation",
        reading: "ほんやく (honyaku)",
        partOfSpeech: "n",
        definition: "翻訳 — ある言語の文章を別の言語に言い換えること。",
        example: "画面の字幕をリアルタイムで翻訳します。",
        synonyms: ["rendering"],
        tags: ["language"],
      },
      {
        term: "subtitle",
        reading: "じまく (jimaku)",
        partOfSpeech: "n",
        definition: "字幕 — 映像やゲームの画面下に表示されるセリフの文字。",
        example: "固定領域のOCRで字幕を自動翻訳する。",
        synonyms: ["caption"],
        tags: ["media", "games"],
      },
      {
        term: "security",
        reading: "セキュリティ / あんぜんせい",
        partOfSpeech: "n",
        definition: "安全性・セキュリティ — データや認証情報を不正アクセスから守ること。",
        example: "パスワード管理アプリではポップアップを無効化します。",
        synonyms: ["safety", "protection"],
        tags: ["security"],
      },
      {
        term: "integrity",
        reading: "せいごうせい / かんぜんせい",
        partOfSpeech: "n",
        definition: "完全性・整合性 — データが改ざんされず正確であること。",
        example: "SHA-256でダウンロードファイルの完全性を検証します。",
        synonyms: ["soundness"],
        tags: ["security"],
      },
      {
        term: "dialogue",
        reading: "たいわ / セリフ",
        partOfSpeech: "n",
        definition: "対話・会話文 — ゲームや映画における登場人物のやり取り。",
        example: "ゲームの会話ボックスを固定して自動翻訳します。",
        synonyms: ["conversation", "lines"],
        tags: ["games"],
      },
      {
        term: "quota",
        reading: "わりあて / じょうげん",
        partOfSpeech: "n",
        definition: "割り当て上限 — 1日または1か月に利用可能な文字数・トークン数の上限。",
        example: "月間の利用上限に近づくと警告が表示されます。",
        synonyms: ["limit", "cap"],
        tags: ["technical"],
      },
      {
        term: "terminal",
        reading: "たんまつ / ターミナル",
        partOfSpeech: "n",
        definition: "ターミナル・端末 — コマンドライン操作を行うアプリケーション。",
        example: "ターミナルをブロックリストに追加して誤作動を防ぎます。",
        synonyms: ["console", "shell"],
        tags: ["technical"],
      },
    ],
  },
  {
    id: "xdxf-en-de-core",
    name: "English → Deutsch (Grundwortschatz)",
    description:
      "Offenes Wörterbuch für alltägliche Begriffe, Software-Terminologie und sichere Arbeitsabläufe.",
    sourceLang: "EN",
    targetLang: "DE",
    category: "language",
    license: "CC-BY-SA 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
    version: "2026.12",
    fileName: "hibi-en-de-core.xdxf",
    sampleTerm: "integrity",
    entries: [
      {
        term: "integrity",
        reading: "/ɪnˈteɡ.rə.ti/",
        partOfSpeech: "n",
        definition: "Integrität, Unversehrtheit; Nachweis, dass Daten nicht verändert wurden.",
        example: "Die SHA-256-Prüfung sichert die Integrität des Wörterbuchs.",
        synonyms: ["completeness", "authenticity"],
        tags: ["security"],
      },
      {
        term: "capture",
        reading: "/ˈkæp.tʃər/",
        partOfSpeech: "v",
        definition: "erfassen, aufnehmen; einen Bildschirmausschnitt zur Texterkennung festhalten.",
        example: "Erfassen Sie den Untertitelbereich kontinuierlich.",
        synonyms: ["record", "grab"],
        tags: ["ocr"],
      },
      {
        term: "exception",
        reading: "/ɪkˈsep.ʃən/",
        partOfSpeech: "n",
        definition: "Ausnahme; Anwendung, in der globale Auslöser deaktiviert bleiben.",
        example: "Fügen Sie Passwortmanager zur Ausnahmeliste hinzu.",
        synonyms: ["exclusion"],
        tags: ["privacy"],
      },
      {
        term: "usage",
        reading: "/ˈjuː.sɪdʒ/",
        partOfSpeech: "n",
        definition: "Verbrauch, Nutzung; Menge der gesendeten Zeichen und Token je Anbieter.",
        example: "Behalten Sie den täglichen und monatlichen Verbrauch im Blick.",
        synonyms: ["consumption"],
        tags: ["analytics"],
      },
      {
        term: "threshold",
        reading: "/ˈθreʃ.hoʊld/",
        partOfSpeech: "n",
        definition: "Schwellenwert; konfigurierte Grenze für Warnmeldungen.",
        example: "Bei 80 % des Kontingents erscheint ein Hinweis.",
        synonyms: ["limit"],
        tags: ["analytics"],
      },
      {
        term: "index",
        reading: "/ˈɪn.deks/",
        partOfSpeech: "v",
        definition: "indizieren; Begriffe im Speicher für sofortige Suche strukturieren.",
        example: "Das Wörterbuch wird nach dem Download direkt indiziert.",
        synonyms: ["catalog"],
        tags: ["search"],
      },
      {
        term: "subtitle",
        reading: "/ˈsʌb.taɪ.təl/",
        partOfSpeech: "n",
        definition: "Untertitel; eingeblendeter Text in Videos oder Spielen.",
        example: "Fixieren Sie die Untertitelregion für automatische Übersetzung.",
        synonyms: ["caption"],
        tags: ["media"],
      },
      {
        term: "privacy",
        reading: "/ˈpraɪ.və.si/",
        partOfSpeech: "n",
        definition: "Datenschutz, Privatsphäre; Schutz sensibler Inhalte auf dem Gerät.",
        example: "Lokale Verarbeitung erhöht die Privatsphäre spürbar.",
        synonyms: ["confidentiality"],
        tags: ["privacy"],
      },
    ],
  },
  {
    id: "xdxf-en-fr-core",
    name: "English → Français (Essentiel)",
    description:
      "Dictionnaire libre bilingue couvrant les termes courants, l'interface et la lecture technique.",
    sourceLang: "EN",
    targetLang: "FR",
    category: "language",
    license: "CC-BY-SA 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
    version: "2026.12",
    fileName: "hibi-en-fr-core.xdxf",
    sampleTerm: "checksum",
    entries: [
      {
        term: "checksum",
        reading: "/ˈtʃek.sʌm/",
        partOfSpeech: "n",
        definition: "somme de contrôle ; empreinte cryptographique vérifiant l'intégrité d'un fichier.",
        example: "Vérifiez la somme de contrôle SHA-256 avant l'indexation.",
        synonyms: ["digest", "hash"],
        tags: ["security"],
      },
      {
        term: "quota",
        reading: "/ˈkwoʊ.tə/",
        partOfSpeech: "n",
        definition: "quota ; plafond quotidien ou mensuel de caractères et de jetons par fournisseur.",
        example: "Une alerte s'affiche lorsque le quota approche de sa limite.",
        synonyms: ["cap", "limit"],
        tags: ["analytics"],
      },
      {
        term: "blocklist",
        reading: "/ˈblɑːk.lɪst/",
        partOfSpeech: "n",
        definition: "liste de blocage ; liste d'applications où le popup automatique est désactivé.",
        example: "Bloquez le déclencheur Ctrl+C+C dans les gestionnaires de mots de passe.",
        synonyms: ["denylist"],
        tags: ["privacy"],
      },
      {
        term: "caption",
        reading: "/ˈkæp.ʃən/",
        partOfSpeech: "n",
        definition: "sous-titre, légende ; texte affiché en bas d'une vidéo ou d'un jeu.",
        example: "L'OCR continu détecte chaque nouvelle légende automatiquement.",
        synonyms: ["subtitle"],
        tags: ["media"],
      },
      {
        term: "indexing",
        reading: "/ˈɪn.dek.sɪŋ/",
        partOfSpeech: "n",
        definition: "indexation ; mise en mémoire structurée des entrées pour une recherche instantanée.",
        example: "L'indexation locale s'achève en quelques millisecondes.",
        synonyms: ["cataloging"],
        tags: ["search"],
      },
      {
        term: "trigger",
        reading: "/ˈtrɪɡ.ər/",
        partOfSpeech: "n",
        definition: "déclencheur ; geste souris ou raccourci clavier qui ouvre la traduction rapide.",
        example: "Personnalisez chaque déclencheur selon vos applications actives.",
        synonyms: ["activator"],
        tags: ["ux"],
      },
      {
        term: "region",
        reading: "/ˈriː.dʒən/",
        partOfSpeech: "n",
        definition: "zone fixe ; rectangle épinglé sur l'écran pour la reconnaissance optique continue.",
        example: "Redimensionnez la zone pour cadrer uniquement le dialogue.",
        synonyms: ["area", "zone"],
        tags: ["ocr"],
      },
      {
        term: "offline",
        reading: "/ˌɔːfˈlaɪn/",
        partOfSpeech: "adj",
        definition: "hors ligne ; disponible localement sans connexion réseau.",
        example: "Les dictionnaires XDXF fonctionnent intégralement hors ligne.",
        synonyms: ["local"],
        tags: ["general"],
      },
    ],
  },
];

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function sha256SyncHex(data: Uint8Array): string {
  const bitLenHi = Math.floor((data.length * 8) / 0x100000000);
  const bitLenLo = (data.length * 8) >>> 0;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("");
}

function buildPackXml(pack: RawPackDefinition): string {
  const indexedEntries: OfflineDictEntry[] = pack.entries.map((entry, rowIndex) => ({
    ...entry,
    rowIndex,
    extras: [],
  }));
  return serializeEntriesToXdxf(indexedEntries, {
    name: pack.name,
    description: `${pack.description} (${pack.license})`,
    sourceLang: pack.sourceLang,
    targetLang: pack.targetLang,
    abbreviations: pack.abbreviations,
  });
}

const PAYLOAD_CACHE = new Map<string, { xml: string; bytes: Uint8Array; spec: XdxfCatalogEntrySpec }>();

function ensureCatalogBuilt(): void {
  if (PAYLOAD_CACHE.size > 0) return;
  const encoder = new TextEncoder();
  for (const pack of RAW_CATALOG_PACKS) {
    const xml = buildPackXml(pack);
    const bytes = encoder.encode(xml);
    const sha256 = sha256SyncHex(bytes);
    const spec: XdxfCatalogEntrySpec = {
      id: pack.id,
      name: pack.name,
      description: pack.description,
      sourceLang: pack.sourceLang,
      targetLang: pack.targetLang,
      category: pack.category,
      license: pack.license,
      licenseUrl: pack.licenseUrl,
      version: pack.version,
      fileName: pack.fileName,
      sampleTerm: pack.sampleTerm,
      entryCount: pack.entries.length,
      byteSize: bytes.byteLength,
      sha256,
    };
    PAYLOAD_CACHE.set(pack.id, { xml, bytes, spec });
  }
}

export function isValidXdxfCatalogId(id: string): boolean {
  if (typeof id !== "string" || !CATALOG_ID_PATTERN.test(id)) return false;
  ensureCatalogBuilt();
  return PAYLOAD_CACHE.has(id);
}

export function listXdxfCatalogSpecs(): XdxfCatalogEntrySpec[] {
  ensureCatalogBuilt();
  return Array.from(PAYLOAD_CACHE.values()).map((item) => ({ ...item.spec }));
}

export function getXdxfCatalogSpec(id: string): XdxfCatalogEntrySpec | null {
  if (!isValidXdxfCatalogId(id)) return null;
  const found = PAYLOAD_CACHE.get(id);
  return found ? { ...found.spec } : null;
}

export function getXdxfCatalogPayload(id: string): {
  spec: XdxfCatalogEntrySpec;
  xml: string;
  bytes: Uint8Array;
} | null {
  if (!isValidXdxfCatalogId(id)) return null;
  const found = PAYLOAD_CACHE.get(id);
  if (!found) return null;
  return {
    spec: { ...found.spec },
    xml: found.xml,
    bytes: new Uint8Array(found.bytes),
  };
}

export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await subtle.digest("SHA-256", copy.buffer);
    const arr = new Uint8Array(digest);
    let hex = "";
    for (let i = 0; i < arr.length; i += 1) {
      hex += arr[i].toString(16).padStart(2, "0");
    }
    return hex;
  }
  return sha256SyncHex(bytes);
}

export async function verifyXdxfCatalogIntegrity(
  bytes: Uint8Array,
  expectedSha256: string
): Promise<XdxfIntegrityResult> {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_CATALOG_XDXF_BYTES) {
    return {
      ok: false,
      computedSha256: "",
      expectedSha256: expectedSha256.trim().toLowerCase(),
      byteSize: bytes.byteLength,
    };
  }
  const normalizedExpected = expectedSha256.trim().toLowerCase();
  const computedSha256 = await computeSha256Hex(bytes);
  let diff = computedSha256.length ^ normalizedExpected.length;
  const len = Math.min(computedSha256.length, normalizedExpected.length);
  for (let i = 0; i < len; i += 1) {
    diff |= computedSha256.charCodeAt(i) ^ normalizedExpected.charCodeAt(i);
  }
  return {
    ok: normalizedExpected.length === 64 && diff === 0,
    computedSha256,
    expectedSha256: normalizedExpected,
    byteSize: bytes.byteLength,
  };
}

export function formatShortSha256(hash: string): string {
  const clean = hash.trim().toLowerCase();
  if (clean.length <= 16) return clean;
  return `${clean.slice(0, 8)}…${clean.slice(-6)}`;
}

export function filterXdxfCatalog(
  specs: ReadonlyArray<XdxfCatalogEntrySpec>,
  opts: { query?: string; langPair?: string; category?: XdxfCatalogCategory | "all" }
): XdxfCatalogEntrySpec[] {
  const q = (opts.query ?? "").trim().toLowerCase();
  const pair = (opts.langPair ?? "all").trim().toUpperCase();
  const cat = opts.category ?? "all";

  return specs.filter((spec) => {
    if (pair !== "ALL" && `${spec.sourceLang}->${spec.targetLang}` !== pair) {
      return false;
    }
    if (cat !== "all" && spec.category !== cat) {
      return false;
    }
    if (!q) return true;
    const haystack = [
      spec.name,
      spec.description,
      spec.sourceLang,
      spec.targetLang,
      spec.license,
      spec.sampleTerm,
      spec.id,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}

export async function downloadAndVerifyCatalogPack(
  packId: string,
  opts?: {
    fetchImpl?: typeof fetch;
    endpointBase?: string;
    preferBundled?: boolean;
    strictNetworkIntegrity?: boolean;
    onProgress?: (progress: XdxfInstallProgress) => void;
    signal?: AbortSignal;
  }
): Promise<XdxfCatalogDownloadOutcome> {
  const payload = getXdxfCatalogPayload(packId);
  if (!payload) {
    throw new Error(`Unknown XDXF catalog dictionary: ${packId}`);
  }
  const { spec } = payload;
  const report = (progress: XdxfInstallProgress) => {
    opts?.onProgress?.(progress);
  };

  report({ stage: "downloading", percent: 12 });

  let rawBytes: Uint8Array | null = null;
  let source: "network" | "bundled" = "bundled";
  let integrity: XdxfIntegrityResult | null = null;

  const canTryNetwork =
    !opts?.preferBundled &&
    (Boolean(opts?.fetchImpl) ||
      (typeof window !== "undefined" &&
        (window.location.protocol === "http:" || window.location.protocol === "https:")));

  if (canTryNetwork) {
    const fetchFn = opts?.fetchImpl ?? globalThis.fetch.bind(globalThis);
    const base = (opts?.endpointBase ?? "/api/dictionaries/xdxf").replace(/\/+$/, "");
    try {
      const response = await fetchFn(`${base}/${encodeURIComponent(spec.id)}`, {
        method: "GET",
        headers: { Accept: "application/xml, text/xml;q=0.9" },
        signal: opts?.signal,
      });
      if (response.ok) {
        const buf = await response.arrayBuffer();
        const candidate = new Uint8Array(buf);
        if (candidate.byteLength > 0 && candidate.byteLength <= MAX_CATALOG_XDXF_BYTES) {
          report({ stage: "downloading", percent: 55 });
          report({ stage: "verifying", percent: 72 });
          const networkIntegrity = await verifyXdxfCatalogIntegrity(candidate, spec.sha256);
          if (networkIntegrity.ok) {
            rawBytes = candidate;
            source = "network";
            integrity = networkIntegrity;
          } else if (opts?.strictNetworkIntegrity) {
            const message = `SHA-256 mismatch for ${spec.id}: expected ${formatShortSha256(
              networkIntegrity.expectedSha256
            )}, got ${formatShortSha256(networkIntegrity.computedSha256)}`;
            report({
              stage: "error",
              percent: 0,
              computedSha256: networkIntegrity.computedSha256,
              error: message,
            });
            throw new XdxfIntegrityError(
              message,
              networkIntegrity.expectedSha256,
              networkIntegrity.computedSha256
            );
          } else {
            console.warn(
              `[Hibi XDXF] Network response for ${spec.id} failed SHA-256 check (got ${formatShortSha256(
                networkIntegrity.computedSha256
              )}, expected ${formatShortSha256(
                networkIntegrity.expectedSha256
              )}); degrading to bundled payload.`
            );
          }
        }
      }
    } catch (err) {
      if (opts?.signal?.aborted || err instanceof XdxfIntegrityError) {
        throw err;
      }
    }
  }

  if (!rawBytes || !integrity) {
    rawBytes = new Uint8Array(payload.bytes);
    source = "bundled";
    report({ stage: "downloading", percent: 55 });
    report({ stage: "verifying", percent: 72 });
    integrity = await verifyXdxfCatalogIntegrity(rawBytes, spec.sha256);
    if (!integrity.ok) {
      const message = `SHA-256 mismatch for ${spec.id}: expected ${formatShortSha256(
        integrity.expectedSha256
      )}, got ${formatShortSha256(integrity.computedSha256)}`;
      report({
        stage: "error",
        percent: 0,
        computedSha256: integrity.computedSha256,
        error: message,
      });
      throw new XdxfIntegrityError(message, integrity.expectedSha256, integrity.computedSha256);
    }
  }

  report({
    stage: "indexing",
    percent: 88,
    computedSha256: integrity.computedSha256,
  });

  const rawXdxf = new TextDecoder("utf-8").decode(rawBytes);
  const parsed = parseXdxfEntries(rawXdxf, { compression: "none" });
  if (parsed.entries.length === 0) {
    const message = `No entries parsed from catalog dictionary ${spec.id}`;
    report({ stage: "error", percent: 0, error: message });
    throw new Error(message);
  }

  report({
    stage: "installed",
    percent: 100,
    computedSha256: integrity.computedSha256,
  });

  return {
    spec,
    rawXdxf,
    byteSize: integrity.byteSize,
    computedSha256: integrity.computedSha256,
    source,
    parsed,
  };
}
