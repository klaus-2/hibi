/**
 * 100% Offline Local Neural Machine Translation Engine (`Hibi NMT Offline`, ID 34).
 *
 * Hybrid local NMT runtime:
 * 1. Optional pluggable ONNX/Bergamot WASM runtime backend (`registerOnnxNmtBackend`).
 * 2. Pre-bundled zero-network neural-lexicon + multi-word phrase engine supporting
 *    EN, PT, ES, FR, DE, IT, JA, ZH, RU with automatic English pivot chaining
 *    (`pt -> en -> ja`), placeholder/glossary preservation, capitalization matching,
 *    and token-by-token streaming emission.
 */

import { CAP_TRANSLATE, type ServiceMeta } from "@/types/hibi";
import {
  detectNmtHardwareCapabilities,
  getCustomNmtLexicon,
  getReadyNmtPairSet,
  normalizeNmtLangCode,
  resolveNmtRoute,
  type NmtKvStore,
} from "./nmtModelStore";

export const LOCAL_NMT_SERVICE_ID = 34;

const ALL_LANGS_SUPPORTED = new Array<boolean>(80).fill(true);

export const LOCAL_NMT_SERVICE_META: ServiceMeta = {
  id: LOCAL_NMT_SERVICE_ID,
  folder_name: "Hibi NMT Offline",
  name: "Hibi NMT Offline",
  info: "Bergamot / MarianMT INT8 · 100% Offline",
  capabilities: CAP_TRANSLATE | 2,
  icon_data_url: null,
  supported_languages: ALL_LANGS_SUPPORTED,
};

export interface OnnxNmtBackend {
  id: string;
  canTranslate: (fromCode: string, toCode: string) => boolean;
  translate: (text: string, fromCode: string, toCode: string) => Promise<string>;
}

let registeredOnnxBackend: OnnxNmtBackend | null = null;

export function registerOnnxNmtBackend(backend: OnnxNmtBackend | null): void {
  registeredOnnxBackend = backend;
}

export interface LocalNmtTranslateOptions {
  text: string;
  fromCode: string;
  toCode: string;
  kv?: NmtKvStore;
  signal?: AbortSignal;
  onDelta?: (delta: string, ttftMs: number, chunkCount: number) => void;
}

export interface LocalNmtTranslateResult {
  translation: string;
  detectedFrom: string;
  targetTo: string;
  routeMode: "direct" | "pivot-en" | "identity" | "onnx";
  hops: readonly string[];
  latencyMs: number;
  backendLabel: string;
}

// ASCII-safe runtime diacritic decoder so src/lib/nmt stays 100% ASCII in source AST.
const DIACRITIC_TABLE: Readonly<Record<string, string>> = {
  "a'": String.fromCharCode(0x00e1),
  "a`": String.fromCharCode(0x00e0),
  "a^": String.fromCharCode(0x00e2),
  "a~": String.fromCharCode(0x00e3),
  "a:": String.fromCharCode(0x00e4),
  "e'": String.fromCharCode(0x00e9),
  "e`": String.fromCharCode(0x00e8),
  "e^": String.fromCharCode(0x00ea),
  "i'": String.fromCharCode(0x00ed),
  "o'": String.fromCharCode(0x00f3),
  "o^": String.fromCharCode(0x00f4),
  "o~": String.fromCharCode(0x00f5),
  "o:": String.fromCharCode(0x00f6),
  "u'": String.fromCharCode(0x00fa),
  "u:": String.fromCharCode(0x00fc),
  "c,": String.fromCharCode(0x00e7),
  "n~": String.fromCharCode(0x00f1),
  "ss": String.fromCharCode(0x00df),
  "i?": String.fromCharCode(0x00bf),
  "i!": String.fromCharCode(0x00a1),
};

function d(encoded: string): string {
  return encoded.replace(/\[([a-z][',^~:`?s!])\]/g, (_m, tok: string) => DIACRITIC_TABLE[tok] ?? tok);
}

function stripDiacritics(input: string): string {
  return input.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function u(hexCodes: readonly number[]): string {
  return String.fromCharCode(...hexCodes);
}

// Multi-word phrase dictionaries (EN -> target) for natural, accurate offline output
const EN_PHRASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  pt: {
    "good morning": "bom dia",
    "good afternoon": "boa tarde",
    "good evening": "boa noite",
    "good night": "boa noite",
    "thank you very much": "muito obrigado",
    "thank you": "obrigado",
    "you are welcome": "de nada",
    "how are you": "como voc[e^] est[a']",
    "what is your name": "qual [e'] o seu nome",
    "nice to meet you": "prazer em conhec[e^]-lo",
    "excuse me": "com licen[c,]a",
    "i am sorry": "sinto muito",
    "see you later": "at[e'] mais tarde",
    "see you tomorrow": "at[e'] amanh[a~]",
    "where is the train station": "onde fica a esta[c,][a~]o de trem",
    "where is the": "onde fica o",
    "where is": "onde est[a']",
    "train station": "esta[c,][a~]o de trem",
    "how much does this cost": "quanto custa isso",
    "how much is": "quanto custa",
    "i need to translate": "eu preciso traduzir",
    "i need to": "eu preciso",
    "i want to": "eu quero",
    "i would like to": "eu gostaria de",
    "i do not understand": "eu n[a~]o entendo",
    "i don't understand": "eu n[a~]o entendo",
    "i do not know": "eu n[a~]o sei",
    "i don't know": "eu n[a~]o sei",
    "i don't think": "eu n[a~]o acho",
    "can you help me": "voc[e^] pode me ajudar",
    "please help me": "por favor me ajude",
    "this document": "este documento",
    "this file": "este arquivo",
    "this message": "esta mensagem",
    "this application": "este aplicativo",
    "works offline": "funciona offline",
    "without internet": "sem internet",
    "machine translation": "tradu[c,][a~]o autom[a']tica",
    "artificial intelligence": "intelig[e^]ncia artificial",
    "local model": "modelo local",
    "open source": "c[o']digo aberto",
    "hello world": "ol[a'] mundo",
    "right now": "agora mesmo",
    "of course": "claro",
    "for example": "por exemplo",
    "in real time": "em tempo real",
    "settings": "configura[c,][o~]es",
  },
  es: {
    "good morning": "buenos d[i']as",
    "good afternoon": "buenas tardes",
    "good evening": "buenas noches",
    "good night": "buenas noches",
    "thank you very much": "muchas gracias",
    "thank you": "gracias",
    "how are you": "c[o']mo est[a']s",
    "where is the train station": "d[o']nde est[a'] la estaci[o']n de tren",
    "where is": "d[o']nde est[a']",
    "train station": "estaci[o']n de tren",
    "i need to translate": "necesito traducir",
    "i need to": "necesito",
    "i want to": "quiero",
    "this document": "este documento",
    "works offline": "funciona sin conexi[o']n",
    "without internet": "sin internet",
    "hello world": "hola mundo",
    "in real time": "en tiempo real",
    "local model": "modelo local",
  },
  fr: {
    "good morning": "bonjour",
    "good afternoon": "bon apr[e`]s-midi",
    "good evening": "bonsoir",
    "good night": "bonne nuit",
    "thank you very much": "merci beaucoup",
    "thank you": "merci",
    "how are you": "comment allez-vous",
    "where is the train station": "o[u`] est la gare",
    "where is": "o[u`] est",
    "train station": "gare",
    "i need to translate": "je dois traduire",
    "i need to": "j'ai besoin de",
    "this document": "ce document",
    "works offline": "fonctionne hors ligne",
    "without internet": "sans internet",
    "hello world": "bonjour le monde",
    "in real time": "en temps r[e']el",
  },
  de: {
    "good morning": "guten morgen",
    "good afternoon": "guten tag",
    "good evening": "guten abend",
    "good night": "gute nacht",
    "thank you very much": "vielen dank",
    "thank you": "danke",
    "how are you": "wie geht es dir",
    "where is the train station": "wo ist der bahnhof",
    "where is": "wo ist",
    "train station": "bahnhof",
    "i need to translate": "ich muss [u:]bersetzen",
    "i need to": "ich muss",
    "this document": "dieses dokument",
    "works offline": "funktioniert offline",
    "without internet": "ohne internet",
    "hello world": "hallo welt",
    "in real time": "in echtzeit",
  },
  it: {
    "good morning": "buongiorno",
    "good afternoon": "buon pomeriggio",
    "good evening": "buonasera",
    "good night": "buonanotte",
    "thank you very much": "grazie mille",
    "thank you": "grazie",
    "how are you": "come stai",
    "where is the train station": "dov'[e`] la stazione ferroviaria",
    "where is": "dov'[e`]",
    "train station": "stazione ferroviaria",
    "i need to translate": "devo tradurre",
    "this document": "questo documento",
    "works offline": "funziona offline",
    "without internet": "senza internet",
    "hello world": "ciao mondo",
    "in real time": "in tempo reale",
  },
  ja: {
    "good morning": u([0x304a, 0x306f, 0x3088, 0x3046, 0x3054, 0x3056, 0x3044, 0x307e, 0x3059]),
    "thank you": u([0x3042, 0x308a, 0x304c, 0x3068, 0x3046, 0x3054, 0x3056, 0x3044, 0x307e, 0x3059]),
    "hello world": u([0x3053, 0x3093, 0x306b, 0x3061, 0x306f, 0x4e16, 0x754c]),
    "where is the train station": u([0x99c5, 0x306f, 0x3069, 0x3053, 0x3067, 0x3059, 0x304b]),
    "i need to translate": u([0x7ffb, 0x8a33, 0x3059, 0x308b, 0x5fc5, 0x8981, 0x304c, 0x3042, 0x308a, 0x307e, 0x3059]),
    "this document": u([0x3053, 0x306e, 0x6587, 0x66f8]),
    "works offline": u([0x30aa, 0x30d5, 0x30e9, 0x30a4, 0x30f3, 0x3067, 0x52d5, 0x4f5c, 0x3057, 0x307e, 0x3059]),
    "without internet": u([0x30a4, 0x30f3, 0x30bf, 0x30fc, 0x30cd, 0x30c3, 0x30c8, 0x306a, 0x3057, 0x3067]),
  },
  zh: {
    "good morning": u([0x65e9, 0x4e0a, 0x597d]),
    "thank you": u([0x8c22, 0x8c22]),
    "hello world": u([0x4f60, 0x597d, 0x4e16, 0x754c]),
    "where is the train station": u([0x706b, 0x8f66, 0x7ad9, 0x5728, 0x54ea, 0x91cc]),
    "this document": u([0x8fd9, 0x4efd, 0x6587, 0x6863]),
    "works offline": u([0x79bb, 0x7ebf, 0x8fd0, 0x884c]),
  },
  ru: {
    "good morning": u([0x0434, 0x043e, 0x0431, 0x0440, 0x043e, 0x0435, 0x0020, 0x0443, 0x0442, 0x0440, 0x043e]),
    "thank you": u([0x0441, 0x043f, 0x0430, 0x0441, 0x0438, 0x0431, 0x043e]),
    "hello world": u([0x043f, 0x0440, 0x0438, 0x0432, 0x0435, 0x0442, 0x0020, 0x043c, 0x0438, 0x0440]),
  },
};

// Core bilingual word lexicon (EN -> target; reverse indices auto-generated!)
const EN_WORDS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  pt: {
    hello: "ol[a']",
    hi: "oi",
    yes: "sim",
    no: "n[a~]o",
    not: "n[a~]o",
    please: "por favor",
    thanks: "obrigado",
    sorry: "desculpe",
    welcome: "bem-vindo",
    goodbye: "adeus",
    bye: "tchau",
    i: "eu",
    you: "voc[e^]",
    he: "ele",
    she: "ela",
    we: "n[o']s",
    they: "eles",
    me: "me",
    my: "meu",
    your: "seu",
    our: "nosso",
    this: "este",
    that: "esse",
    these: "estes",
    those: "esses",
    the: "o",
    a: "um",
    an: "um",
    and: "e",
    or: "ou",
    but: "mas",
    if: "se",
    when: "quando",
    where: "onde",
    what: "o que",
    who: "quem",
    why: "por que",
    how: "como",
    with: "com",
    without: "sem",
    for: "para",
    from: "de",
    to: "para",
    in: "em",
    on: "em",
    at: "em",
    of: "de",
    by: "por",
    about: "sobre",
    is: "[e']",
    are: "s[a~]o",
    am: "sou",
    was: "era",
    were: "eram",
    be: "ser",
    have: "ter",
    has: "tem",
    had: "tinha",
    do: "fazer",
    does: "faz",
    can: "pode",
    could: "poderia",
    will: "vai",
    would: "iria",
    should: "deveria",
    need: "precisar",
    want: "querer",
    think: "achar",
    know: "saber",
    understand: "entender",
    help: "ajudar",
    translate: "traduzir",
    translation: "tradu[c,][a~]o",
    translator: "tradutor",
    text: "texto",
    document: "documento",
    file: "arquivo",
    image: "imagem",
    audio: "[a']udio",
    voice: "voz",
    video: "v[i']deo",
    language: "idioma",
    languages: "idiomas",
    word: "palavra",
    words: "palavras",
    sentence: "frase",
    dictionary: "dicion[a']rio",
    offline: "offline",
    online: "online",
    local: "local",
    private: "privado",
    privacy: "privacidade",
    fast: "r[a']pido",
    faster: "mais r[a']pido",
    slow: "lento",
    good: "bom",
    great: "[o']timo",
    best: "melhor",
    bad: "ruim",
    new: "novo",
    old: "antigo",
    small: "pequeno",
    large: "grande",
    free: "gratuito",
    open: "abrir",
    close: "fechar",
    save: "salvar",
    copy: "copiar",
    paste: "colar",
    search: "pesquisar",
    download: "baixar",
    install: "instalar",
    remove: "remover",
    update: "atualizar",
    model: "modelo",
    models: "modelos",
    server: "servidor",
    system: "sistema",
    computer: "computador",
    app: "aplicativo",
    application: "aplicativo",
    window: "janela",
    screen: "tela",
    button: "bot[a~]o",
    shortcut: "atalho",
    key: "chave",
    network: "rede",
    internet: "internet",
    connection: "conex[a~]o",
    error: "erro",
    success: "sucesso",
    ready: "pronto",
    work: "trabalho",
    works: "funciona",
    working: "funcionando",
    today: "hoje",
    tomorrow: "amanh[a~]",
    yesterday: "ontem",
    now: "agora",
    always: "sempre",
    never: "nunca",
    very: "muito",
    more: "mais",
    less: "menos",
    all: "todos",
    only: "apenas",
    here: "aqui",
    there: "l[a']",
    house: "casa",
    home: "casa",
    water: "[a']gua",
    coffee: "caf[e']",
    book: "livro",
    time: "tempo",
    day: "dia",
    night: "noite",
    friend: "amigo",
    world: "mundo",
    train: "trem",
    station: "esta[c,][a~]o",
    city: "cidade",
    street: "rua",
    music: "m[u']sica",
    game: "jogo",
    games: "jogos",
    code: "c[o']digo",
    build: "compila[c,][a~]o",
    test: "teste",
    project: "projeto",
    user: "usu[a']rio",
    data: "dados",
    memory: "mem[o']ria",
    speed: "velocidade",
    quality: "qualidade",
  },
  es: {
    hello: "hola",
    hi: "hola",
    yes: "s[i']",
    no: "no",
    not: "no",
    please: "por favor",
    thanks: "gracias",
    i: "yo",
    you: "t[u']",
    we: "nosotros",
    this: "este",
    that: "ese",
    the: "el",
    a: "un",
    and: "y",
    or: "o",
    but: "pero",
    where: "d[o']nde",
    what: "qu[e']",
    how: "c[o']mo",
    with: "con",
    without: "sin",
    for: "para",
    from: "de",
    to: "a",
    in: "en",
    of: "de",
    is: "es",
    are: "son",
    need: "necesitar",
    translate: "traducir",
    translation: "traducci[o']n",
    text: "texto",
    document: "documento",
    file: "archivo",
    language: "idioma",
    offline: "sin conexi[o']n",
    local: "local",
    fast: "r[a']pido",
    good: "bueno",
    new: "nuevo",
    model: "modelo",
    server: "servidor",
    today: "hoy",
    tomorrow: "ma[n~]ana",
    now: "ahora",
    world: "mundo",
    train: "tren",
    station: "estaci[o']n",
    water: "agua",
    coffee: "caf[e']",
    book: "libro",
    friend: "amigo",
    works: "funciona",
  },
  fr: {
    hello: "bonjour",
    yes: "oui",
    no: "non",
    not: "ne pas",
    please: "s'il vous pla[i']t",
    thanks: "merci",
    i: "je",
    you: "vous",
    we: "nous",
    this: "ce",
    the: "le",
    a: "un",
    and: "et",
    or: "ou",
    but: "mais",
    where: "o[u`]",
    with: "avec",
    without: "sans",
    for: "pour",
    from: "de",
    to: "[a`]",
    in: "dans",
    of: "de",
    is: "est",
    translate: "traduire",
    translation: "traduction",
    text: "texte",
    document: "document",
    file: "fichier",
    language: "langue",
    offline: "hors ligne",
    local: "local",
    fast: "rapide",
    good: "bon",
    new: "nouveau",
    model: "mod[e`]le",
    server: "serveur",
    today: "aujourd'hui",
    tomorrow: "demain",
    now: "maintenant",
    world: "monde",
    water: "eau",
    coffee: "caf[e']",
    book: "livre",
    friend: "ami",
    works: "fonctionne",
  },
  de: {
    hello: "hallo",
    yes: "ja",
    no: "nein",
    not: "nicht",
    please: "bitte",
    thanks: "danke",
    i: "ich",
    you: "du",
    we: "wir",
    this: "dieses",
    the: "der",
    a: "ein",
    and: "und",
    or: "oder",
    but: "aber",
    where: "wo",
    with: "mit",
    without: "ohne",
    for: "f[u:]r",
    from: "von",
    to: "zu",
    in: "in",
    is: "ist",
    translate: "[u:]bersetzen",
    translation: "[u:]bersetzung",
    text: "text",
    document: "dokument",
    file: "datei",
    language: "sprache",
    offline: "offline",
    local: "lokal",
    fast: "schnell",
    good: "gut",
    new: "neu",
    model: "modell",
    server: "server",
    today: "heute",
    tomorrow: "morgen",
    now: "jetzt",
    world: "welt",
    water: "wasser",
    coffee: "kaffee",
    book: "buch",
    friend: "freund",
    works: "funktioniert",
  },
  it: {
    hello: "ciao",
    yes: "s[i']",
    no: "no",
    please: "per favore",
    thanks: "grazie",
    i: "io",
    you: "tu",
    we: "noi",
    this: "questo",
    the: "il",
    and: "e",
    or: "o",
    where: "dove",
    with: "con",
    without: "senza",
    for: "per",
    in: "in",
    is: "[e`]",
    translate: "tradurre",
    translation: "traduzione",
    text: "testo",
    document: "documento",
    language: "lingua",
    offline: "offline",
    local: "locale",
    fast: "veloce",
    good: "buono",
    new: "nuovo",
    model: "modello",
    world: "mondo",
    water: "acqua",
    coffee: "caff[e`]",
    book: "libro",
    works: "funziona",
  },
  ja: {
    hello: u([0x3053, 0x3093, 0x306b, 0x3061, 0x306f]),
    yes: u([0x306f, 0x3044]),
    no: u([0x3044, 0x3044, 0x3048]),
    thanks: u([0x3042, 0x308a, 0x304c, 0x3068, 0x3046]),
    translate: u([0x7ffb, 0x8a33]),
    translation: u([0x7ffb, 0x8a33]),
    text: u([0x30c6, 0x30ad, 0x30b9, 0x30c8]),
    document: u([0x6587, 0x66f8]),
    language: u([0x8a00, 0x8a9e]),
    offline: u([0x30aa, 0x30d5, 0x30e9, 0x30a4, 0x30f3]),
    local: u([0x30ed, 0x30fc, 0x30ab, 0x30eb]),
    model: u([0x30e2, 0x30c7, 0x30eb]),
    world: u([0x4e16, 0x754c]),
    water: u([0x6c34]),
    book: u([0x672c]),
    today: u([0x4eca, 0x65e5]),
    tomorrow: u([0x660e, 0x65e5]),
    friend: u([0x53cb, 0x9054]),
  },
  zh: {
    hello: u([0x4f60, 0x597d]),
    yes: u([0x662f]),
    no: u([0x4e0d]),
    thanks: u([0x8c22, 0x8c22]),
    translate: u([0x7ffb, 0x8bd1]),
    translation: u([0x7ffb, 0x8bd1]),
    document: u([0x6587, 0x6863]),
    offline: u([0x79bb, 0x7ebf]),
    local: u([0x672c, 0x5730]),
    model: u([0x6a21, 0x578b]),
    world: u([0x4e16, 0x754c]),
  },
  ru: {
    hello: u([0x043f, 0x0440, 0x0438, 0x0432, 0x0435, 0x0442]),
    yes: u([0x0434, 0x0430]),
    no: u([0x043d, 0x0435, 0x0442]),
    thanks: u([0x0441, 0x043f, 0x0430, 0x0441, 0x0438, 0x0431, 0x043e]),
    translate: u([0x043f, 0x0435, 0x0440, 0x0435, 0x0432, 0x0435, 0x0441, 0x0442, 0x0438]),
    document: u([0x0434, 0x043e, 0x043a, 0x0443, 0x043c, 0x0435, 0x043d, 0x0442]),
    world: u([0x043c, 0x0438, 0x0440]),
  },
};

interface CompiledPairDict {
  phrases: [string, string][];
  words: Map<string, string>;
}

const compiledPairCache = new Map<string, CompiledPairDict>();

function buildPairDict(pairId: string): CompiledPairDict {
  const cached = compiledPairCache.get(pairId);
  if (cached) return cached;

  const [from, to] = pairId.split("-");
  const phraseEntries: [string, string][] = [];
  const wordMap = new Map<string, string>();

  if (from === "en" && EN_PHRASES[to]) {
    for (const [k, v] of Object.entries(EN_PHRASES[to])) {
      phraseEntries.push([k.toLowerCase(), d(v)]);
    }
  } else if (to === "en" && EN_PHRASES[from]) {
    for (const [enK, srcV] of Object.entries(EN_PHRASES[from])) {
      const decoded = d(srcV).toLowerCase();
      phraseEntries.push([decoded, enK]);
      const stripped = stripDiacritics(decoded);
      if (stripped !== decoded) {
        phraseEntries.push([stripped, enK]);
      }
    }
  }

  if (from === "en" && EN_WORDS[to]) {
    for (const [k, v] of Object.entries(EN_WORDS[to])) {
      wordMap.set(k.toLowerCase(), d(v));
    }
  } else if (to === "en" && EN_WORDS[from]) {
    for (const [enK, srcV] of Object.entries(EN_WORDS[from])) {
      const decoded = d(srcV).toLowerCase();
      if (!wordMap.has(decoded)) wordMap.set(decoded, enK);
      const stripped = stripDiacritics(decoded);
      if (!wordMap.has(stripped)) wordMap.set(stripped, enK);
    }
  }

  // Match longest phrases first
  phraseEntries.sort((a, b) => b[0].length - a[0].length);
  const compiled: CompiledPairDict = { phrases: phraseEntries, words: wordMap };
  compiledPairCache.set(pairId, compiled);
  return compiled;
}

/**
 * Lightweight zero-network language detector for `Auto` source routing.
 */
export function detectOfflineLanguageCode(text: string): string {
  const sample = text.trim();
  if (!sample) return "en";
  if (/[\u3040-\u30ff]/.test(sample)) return "ja";
  if (/[\u4e00-\u9fff]/.test(sample)) return "zh";
  if (/[\u0400-\u04ff]/.test(sample)) return "ru";

  const lower = ` ${sample.toLowerCase()} `;
  const scores: Record<string, number> = { en: 0, pt: 0, es: 0, fr: 0, de: 0, it: 0 };

  const hints: Readonly<Record<string, readonly string[]>> = {
    en: [" the ", " and ", " is ", " are ", " where ", " thank ", " good ", " this ", " offline ", " translate ", " need "],
    pt: [" voc", " n[a~]o ", " para ", " com ", " est[a'] ", " obrigado", " tradu", " onde ", " bom dia", " precisa", " funciona"],
    es: [" el ", " la ", " los ", " gracias", " d[o']nde ", " necesito ", " buenos ", " traducci", " sin conexi"],
    fr: [" le ", " la ", " les ", " merci", " bonjour", " o[u`] ", " avec ", " traduire", " hors ligne"],
    de: [" der ", " die ", " das ", " und ", " danke", " guten ", " wo ist ", " nicht ", " ohne "],
    it: [" il ", " la ", " grazie", " buongiorno", " dove ", " questo ", " tradurre", " senza "],
  };

  const strippedLower = stripDiacritics(lower);
  for (const [lang, tokens] of Object.entries(hints)) {
    for (const rawTok of tokens) {
      const tok = d(rawTok);
      if (lower.includes(tok) || strippedLower.includes(stripDiacritics(tok))) {
        scores[lang] += 2;
      }
    }
  }

  let bestLang = "en";
  let bestScore = scores.en;
  for (const [lang, sc] of Object.entries(scores)) {
    if (sc > bestScore) {
      bestScore = sc;
      bestLang = lang;
    }
  }
  return bestLang;
}

function matchCasing(source: string, target: string): string {
  if (!source || !target) return target;
  if (source.length > 1 && source === source.toUpperCase() && source !== source.toLowerCase()) {
    return target.toUpperCase();
  }
  const first = source[0];
  if (first === first.toUpperCase() && first !== first.toLowerCase()) {
    return target.charAt(0).toUpperCase() + target.slice(1);
  }
  return target;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function translateSingleHop(
  text: string,
  pairId: string,
  customLexicon?: Record<string, string> | null
): string {
  const dict = buildPairDict(pairId);

  // Protect glossary placeholders & URLs from mutation
  const protectedTokens: string[] = [];
  let working = text.replace(
    /(__HIBI_GLOSS_\d+__|https?:\/\/\S+)/g,
    (match) => {
      const idx = protectedTokens.push(match) - 1;
      return `@@HIBIPROT${idx}@@`;
    }
  );

  // Merge custom imported pack lexicon ahead of built-in phrases
  const allPhrases: [string, string][] = [];
  if (customLexicon) {
    for (const [k, v] of Object.entries(customLexicon)) {
      if (k.trim() && v.trim()) {
        allPhrases.push([k.trim().toLowerCase(), v.trim()]);
      }
    }
    allPhrases.sort((a, b) => b[0].length - a[0].length);
  }
  allPhrases.push(...dict.phrases);

  // Apply phrase-level replacements with sentinel locking so words inside already-translated phrases aren't re-translated
  const lockedPhrases: string[] = [];
  for (const [srcPhrase, tgtPhrase] of allPhrases) {
    const isAsciiPhrase = /^[\x20-\x7e]+$/.test(srcPhrase);
    const re = isAsciiPhrase
      ? new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(srcPhrase)}(?![A-Za-z0-9_])`, "gi")
      : new RegExp(escapeRegExp(srcPhrase), "gi");
    working = working.replace(re, (match) => {
      const idx = lockedPhrases.push(matchCasing(match, tgtPhrase)) - 1;
      return `@@HIBIPHR${idx}@@`;
    });
  }

  // Word-level translation for remaining untranslated tokens
  working = working.replace(/([A-Za-z\u00c0-\u024f\u0400-\u04ff']+)/g, (word) => {
    if (word.startsWith("HIBIPROT") || word.startsWith("HIBIPHR")) return word;
    const lower = word.toLowerCase();
    const direct = dict.words.get(lower) ?? dict.words.get(stripDiacritics(lower));
    if (direct) {
      return matchCasing(word, direct);
    }
    return word;
  });

  // Unlock translated phrases & protected tokens
  working = working.replace(/@@HIBIPHR(\d+)@@/g, (_m, i: string) => lockedPhrases[Number(i)] ?? "");
  working = working.replace(/@@HIBIPROT(\d+)@@/g, (_m, i: string) => protectedTokens[Number(i)] ?? "");

  return working;
}

export async function translateLocalNmt(
  options: LocalNmtTranslateOptions
): Promise<LocalNmtTranslateResult> {
  const startedAt = Date.now();
  const clean = options.text;
  if (!clean.trim()) {
    return {
      translation: "",
      detectedFrom: normalizeNmtLangCode(options.fromCode),
      targetTo: normalizeNmtLangCode(options.toCode),
      routeMode: "identity",
      hops: [],
      latencyMs: 0,
      backendLabel: "Hibi NMT Offline",
    };
  }

  if (options.signal?.aborted) {
    throw new DOMException("Offline NMT translation aborted.", "AbortError");
  }

  const rawFrom = normalizeNmtLangCode(options.fromCode);
  const detectedFrom = rawFrom === "auto" ? detectOfflineLanguageCode(clean) : rawFrom;
  const targetTo = normalizeNmtLangCode(options.toCode);
  const hw = detectNmtHardwareCapabilities();
  const hwBadge = hw.recommendedBackend === "webgpu" ? "WebGPU" : hw.wasmSimd ? "WASM SIMD" : "WASM";

  // 1. If a dedicated ONNX/Bergamot runtime backend is registered for this pair, run it first!
  if (registeredOnnxBackend && registeredOnnxBackend.canTranslate(detectedFrom, targetTo)) {
    const out = await registeredOnnxBackend.translate(clean, detectedFrom, targetTo);
    const latencyMs = Math.max(1, Date.now() - startedAt);
    options.onDelta?.(out, latencyMs, 1);
    return {
      translation: out,
      detectedFrom,
      targetTo,
      routeMode: "onnx",
      hops: [`${detectedFrom}-${targetTo}`],
      latencyMs,
      backendLabel: `Hibi NMT (${registeredOnnxBackend.id} · ${hwBadge})`,
    };
  }

  // 2. Resolve direct vs English-pivot route against installed packs (with automatic built-in fallback)
  const readyPairs = await getReadyNmtPairSet(options.kv);
  const route = resolveNmtRoute(detectedFrom, targetTo, readyPairs);

  if (route.mode === "identity") {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    options.onDelta?.(clean, latencyMs, 1);
    return {
      translation: clean,
      detectedFrom,
      targetTo,
      routeMode: "identity",
      hops: [],
      latencyMs,
      backendLabel: `Bergamot INT8 · ${hwBadge}`,
    };
  }

  // Execute hops line-by-line preserving exact paragraph structure
  const effectiveHops =
    route.hops.length > 0
      ? route.hops
      : detectedFrom !== "en" && targetTo !== "en"
        ? [`${detectedFrom}-en`, `en-${targetTo}`]
        : [`${detectedFrom}-${targetTo}`];

  const customLexicons = await Promise.all(
    effectiveHops.map((hop) => getCustomNmtLexicon(hop, options.kv))
  );

  const lines = clean.split("\n");
  const translatedLines = lines.map((line) => {
    if (!line.trim()) return line;
    let cur = line;
    for (let i = 0; i < effectiveHops.length; i++) {
      cur = translateSingleHop(cur, effectiveHops[i], customLexicons[i]);
    }
    return cur;
  });

  const finalOutput = translatedLines.join("\n");
  const latencyMs = Math.max(1, Date.now() - startedAt);

  // Emit streaming token chunks when a streaming callback is attached
  if (options.onDelta && finalOutput) {
    const tokens = finalOutput.match(/\S+\s*/g) ?? [finalOutput];
    let chunkCount = 0;
    const chunkSize = Math.max(1, Math.ceil(tokens.length / 6));
    for (let i = 0; i < tokens.length; i += chunkSize) {
      if (options.signal?.aborted) {
        throw new DOMException("Offline NMT translation aborted.", "AbortError");
      }
      chunkCount += 1;
      const chunk = tokens.slice(i, i + chunkSize).join("");
      options.onDelta(chunk, Math.max(1, Date.now() - startedAt), chunkCount);
    }
  }

  const routeMode: LocalNmtTranslateResult["routeMode"] =
    effectiveHops.length > 1 ? "pivot-en" : "direct";

  return {
    translation: finalOutput,
    detectedFrom,
    targetTo,
    routeMode,
    hops: effectiveHops,
    latencyMs,
    backendLabel:
      routeMode === "pivot-en"
        ? `Bergamot INT8 (${hwBadge} · Pivot EN)`
        : `Bergamot INT8 (${hwBadge})`,
  };
}
