import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  SPELLCHECK_MAX_TEXT_LENGTH,
  detectSpellcheckLanguage,
  preserveWordCasing,
  tokenizeForSpellcheck,
  type SpellcheckMatch,
  type SpellcheckResponse,
} from "../../src/lib/spellcheck";

const execFileAsync = promisify(execFile);

const SAFE_DICT_NAME_RE = /^[a-zA-Z]{2,3}(?:_[A-Z]{2})?$/;

const HUNSPELL_SEARCH_DIRS: readonly string[] = [
  "/usr/share/hunspell",
  "/usr/share/myspell",
  "/usr/share/myspell/dicts",
  "/usr/local/share/hunspell",
  "/Library/Spelling",
  path.join(os.homedir(), ".local", "share", "hunspell"),
  path.join(os.homedir(), "Library", "Spelling"),
];

export interface DiscoveredDictionary {
  tag: string;
  baseLang: string;
  dicPath: string;
  affPath: string | null;
}

interface AffixRule {
  kind: "PFX" | "SFX";
  strip: string;
  add: string;
  condRe: RegExp | null;
}

interface LoadedHunspellDict {
  tag: string;
  words: Set<string>;
  wordsLower: Map<string, string>;
  byLength: Map<number, string[]>;
  repPairs: Array<[string, string]>;
  tryChars: string;
}

const loadedDictCache = new Map<string, LoadedHunspellDict>();
let cachedHunspellBin: string | null | undefined;
let cachedDictInventory: DiscoveredDictionary[] | null = null;

/**
 * Escapes a single line for Hunspell `-a` pipe mode by prefixing `^`.
 * Hunspell treats leading `^` as "check the rest of this line as literal text",
 * preventing any user input from invoking pipe control commands (`!`, `*`, `&`, `@`, `#`, `+`, `-`).
 */
export function escapeHunspellPipeLine(line: string): string {
  return "^" + line.replace(/[\r\n]+/g, " ");
}

/**
 * Parses Hunspell `-a` (ispell-compatible) stdout for a single checked line
 * into SpellcheckMatch entries with accurate character offsets.
 */
export function parseHunspellPipeOutput(
  originalText: string,
  stdout: string
): SpellcheckMatch[] {
  const matches: SpellcheckMatch[] = [];
  const lines = stdout.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("@") || line === "*" || line === "+" || line === "-") {
      continue;
    }

    // Format: & <original> <count> <offset>: <miss1>, <miss2>, ...
    if (line.startsWith("& ")) {
      const colonIdx = line.indexOf(":");
      if (colonIdx < 0) continue;
      const header = line.slice(2, colonIdx).trim();
      const parts = header.split(/\s+/);
      if (parts.length < 3) continue;
      const word = parts[0];
      // Hunspell offset counts the leading `^` escape char as index 0, so subtract 1
      const rawOffset = Number(parts[2]);
      const start = Math.max(0, rawOffset - 1);
      const end = start + word.length;
      if (end > originalText.length || originalText.slice(start, end) !== word) {
        continue;
      }
      const suggestions = line
        .slice(colonIdx + 1)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 6);
      matches.push({ word, start, end, suggestions });
      continue;
    }

    // Format: # <original> <offset> (no suggestions)
    if (line.startsWith("# ")) {
      const parts = line.slice(2).trim().split(/\s+/);
      if (parts.length < 2) continue;
      const word = parts[0];
      const rawOffset = Number(parts[1]);
      const start = Math.max(0, rawOffset - 1);
      const end = start + word.length;
      if (end > originalText.length || originalText.slice(start, end) !== word) {
        continue;
      }
      matches.push({ word, start, end, suggestions: [] });
    }
  }

  return matches;
}

/**
 * Scans standard OS Hunspell dictionary directories safely (no user-provided paths).
 */
export function discoverInstalledHunspellDictionaries(): DiscoveredDictionary[] {
  if (cachedDictInventory) return cachedDictInventory;

  const byTag = new Map<string, DiscoveredDictionary>();
  for (const dir of HUNSPELL_SEARCH_DIRS) {
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }

    const resolvedDir = path.resolve(dir);
    for (const file of entries) {
      if (!file.endsWith(".dic")) continue;
      const tag = file.slice(0, -4);
      if (!SAFE_DICT_NAME_RE.test(tag)) continue;
      if (byTag.has(tag)) continue;

      const dicPath = path.resolve(resolvedDir, file);
      if (!dicPath.startsWith(resolvedDir + path.sep)) continue;

      const affCandidate = path.resolve(resolvedDir, `${tag}.aff`);
      const affPath =
        affCandidate.startsWith(resolvedDir + path.sep) && fs.existsSync(affCandidate)
          ? affCandidate
          : null;

      byTag.set(tag, {
        tag,
        baseLang: tag.split("_")[0].toLowerCase(),
        dicPath,
        affPath,
      });
    }
  }

  cachedDictInventory = Array.from(byTag.values()).sort((a, b) => a.tag.localeCompare(b.tag));
  return cachedDictInventory;
}

function matchInstalledDictionary(
  langCode: string,
  inventory: DiscoveredDictionary[]
): DiscoveredDictionary | null {
  if (inventory.length === 0) return null;
  const clean = langCode.trim().replace("-", "_");
  if (!clean || clean.toLowerCase() === "auto") return null;

  const exact = inventory.find((d) => d.tag.toLowerCase() === clean.toLowerCase());
  if (exact) return exact;

  const base = clean.split("_")[0].toLowerCase();
  const baseMatches = inventory.filter((d) => d.baseLang === base);
  if (baseMatches.length === 0) return null;

  // Prefer canonical regional variants when available
  const preferred: Record<string, string> = {
    en: "en_US",
    pt: "pt_BR",
    es: "es_ES",
    fr: "fr_FR",
    de: "de_DE",
    it: "it_IT",
    ru: "ru_RU",
  };
  const prefTag = preferred[base];
  if (prefTag) {
    const found = baseMatches.find((d) => d.tag === prefTag);
    if (found) return found;
  }
  return baseMatches[0];
}

function parseAffFile(affPath: string | null): {
  rules: Map<string, AffixRule[]>;
  repPairs: Array<[string, string]>;
  tryChars: string;
} {
  const rules = new Map<string, AffixRule[]>();
  const repPairs: Array<[string, string]> = [];
  let tryChars = "esianrtolcdugmphbyfvkwz";

  if (!affPath) return { rules, repPairs, tryChars };

  let raw: string;
  try {
    raw = fs.readFileSync(affPath, "utf8");
  } catch {
    return { rules, repPairs, tryChars };
  }

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    if (line.startsWith("TRY ")) {
      const chars = line.slice(4).trim();
      if (chars) tryChars = chars;
      continue;
    }

    if (line.startsWith("REP ")) {
      const parts = line.split(/\s+/);
      if (parts.length >= 3 && !/^\d+$/.test(parts[1])) {
        const from = parts[1].replace(/_/g, " ");
        const to = parts[2].replace(/_/g, " ");
        if (from && to && !from.includes(" ") && !to.includes(" ")) {
          repPairs.push([from, to]);
        }
      }
      continue;
    }

    if (line.startsWith("SFX ") || line.startsWith("PFX ")) {
      const parts = line.split(/\s+/);
      // Rule entry format: SFX <flag> <strip> <add> <condition>
      if (parts.length >= 5 && parts[2] !== "Y" && parts[2] !== "N") {
        const kind = parts[0] as "PFX" | "SFX";
        const flag = parts[1];
        const strip = parts[2] === "0" ? "" : parts[2];
        const addRaw = parts[3].split("/")[0];
        const add = addRaw === "0" ? "" : addRaw;
        const cond = parts[4];
        let condRe: RegExp | null = null;
        if (cond && cond !== ".") {
          try {
            condRe = new RegExp(kind === "SFX" ? `${cond}$` : `^${cond}`);
          } catch {
            condRe = null;
          }
        }
        const list = rules.get(flag) ?? [];
        list.push({ kind, strip, add, condRe });
        rules.set(flag, list);
      }
    }
  }

  return { rules, repPairs, tryChars };
}

function loadHunspellDictionary(dict: DiscoveredDictionary): LoadedHunspellDict {
  const cached = loadedDictCache.get(dict.tag);
  if (cached) return cached;

  const { rules, repPairs, tryChars } = parseAffFile(dict.affPath);
  const words = new Set<string>();
  const wordsLower = new Map<string, string>();
  const byLength = new Map<number, string[]>();

  const registerWord = (w: string, indexForSuggestions: boolean) => {
    if (!w || w.length > 48) return;
    words.add(w);
    const lower = w.toLowerCase();
    if (!wordsLower.has(lower)) {
      wordsLower.set(lower, w);
      if (indexForSuggestions) {
        const bucket = byLength.get(lower.length);
        if (bucket) bucket.push(lower);
        else byLength.set(lower.length, [lower]);
      }
    }
  };

  let rawDic = "";
  try {
    rawDic = fs.readFileSync(dict.dicPath, "utf8");
  } catch {
    rawDic = "";
  }

  const lines = rawDic.split(/\r?\n/);
  // Line 0 in .dic is typically the entry count
  for (let i = 1; i < lines.length; i++) {
    const entry = lines[i].trim();
    if (!entry) continue;
    // Strip morphological fields after tab/space
    const tokenPart = entry.split(/[\t ]/)[0];
    if (!tokenPart) continue;
    const slashIdx = tokenPart.indexOf("/");
    const stem = slashIdx >= 0 ? tokenPart.slice(0, slashIdx) : tokenPart;
    const flags = slashIdx >= 0 ? tokenPart.slice(slashIdx + 1) : "";
    if (!stem) continue;

    registerWord(stem, true);

    if (flags) {
      for (let f = 0; f < flags.length; f++) {
        const flagChar = flags[f];
        const flagRules = rules.get(flagChar);
        if (!flagRules) continue;
        for (const r of flagRules) {
          if (r.condRe && !r.condRe.test(stem)) continue;
          if (r.kind === "SFX") {
            if (r.strip && !stem.endsWith(r.strip)) continue;
            const expanded =
              (r.strip ? stem.slice(0, stem.length - r.strip.length) : stem) + r.add;
            registerWord(expanded, false);
          } else {
            if (r.strip && !stem.startsWith(r.strip)) continue;
            const expanded = r.add + (r.strip ? stem.slice(r.strip.length) : stem);
            registerWord(expanded, false);
          }
        }
      }
    }
  }

  // Augment common English typos/contractions that sometimes omit REP entries in minimal .aff files
  if (dict.baseLang === "en") {
    const extraRep: Array<[string, string]> = [
      ["ie", "ei"],
      ["ei", "ie"],
      ["ate", "ite"],
      ["ite", "ate"],
      ["ent", "ant"],
      ["ant", "ent"],
      ["ment", "nment"],
      ["er", "ar"],
      ["ar", "er"],
      ["ll", "l"],
      ["l", "ll"],
      ["ss", "s"],
      ["s", "ss"],
      ["cc", "c"],
      ["c", "cc"],
      ["mm", "m"],
      ["m", "mm"],
      ["nn", "n"],
      ["n", "nn"],
      ["rr", "r"],
      ["r", "rr"],
      ["tt", "t"],
      ["t", "tt"],
      ["ph", "f"],
      ["f", "ph"],
      ["teh", "the"],
    ];
    for (const pair of extraRep) repPairs.push(pair);
  }

  const loaded: LoadedHunspellDict = {
    tag: dict.tag,
    words,
    wordsLower,
    byLength,
    repPairs,
    tryChars,
  };
  loadedDictCache.set(dict.tag, loaded);
  return loaded;
}

/**
 * Optimal String Alignment (restricted Damerau-Levenshtein) distance with early exit.
 */
export function damerauLevenshtein(a: string, b: string, maxDist = 2): number {
  const al = a.length;
  const bl = b.length;
  if (Math.abs(al - bl) > maxDist) return maxDist + 1;
  if (a === b) return 0;
  if (al === 0) return bl;
  if (bl === 0) return al;

  const dp: number[][] = Array.from({ length: al + 1 }, () => new Array<number>(bl + 1).fill(0));
  for (let i = 0; i <= al; i++) dp[i][0] = i;
  for (let j = 0; j <= bl; j++) dp[0][j] = j;

  for (let i = 1; i <= al; i++) {
    let rowMin = maxDist + 1;
    const ac = a.charCodeAt(i - 1);
    for (let j = 1; j <= bl; j++) {
      const bc = b.charCodeAt(j - 1);
      const cost = ac === bc ? 0 : 1;
      let v = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
      if (
        i > 1 &&
        j > 1 &&
        ac === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === bc
      ) {
        v = Math.min(v, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > maxDist) return maxDist + 1;
  }

  return dp[al][bl];
}

function generateSuggestionsFromLoadedDict(
  word: string,
  dict: LoadedHunspellDict
): string[] {
  const lower = word.toLowerCase();
  const candidates = new Map<string, number>();

  const addCandidate = (candLower: string, score: number) => {
    const canonical = dict.wordsLower.get(candLower);
    if (!canonical) return;
    const prev = candidates.get(canonical);
    if (prev === undefined || score < prev) {
      candidates.set(canonical, score);
    }
  };

  // 1. Direct REP-table phonetic / common-typo substitutions (highest priority)
  for (const [from, to] of dict.repPairs) {
    let idx = lower.indexOf(from);
    while (idx >= 0) {
      const replaced = lower.slice(0, idx) + to + lower.slice(idx + from.length);
      if (dict.wordsLower.has(replaced)) {
        addCandidate(replaced, 0.4);
      }
      idx = lower.indexOf(from, idx + 1);
    }
  }

  // 2. Edit-distance 1 exact generation (transpositions, deletions, insertions, substitutions)
  const chars = Array.from(new Set(dict.tryChars.toLowerCase().split(""))).slice(0, 32);

  // Transpositions (very common human typo: "teh" -> "the", "recieve" -> "receive")
  for (let i = 0; i < lower.length - 1; i++) {
    const cand = lower.slice(0, i) + lower[i + 1] + lower[i] + lower.slice(i + 2);
    if (dict.wordsLower.has(cand)) addCandidate(cand, 0.7);
  }

  // Deletions (extra letter typed: "spelliing")
  for (let i = 0; i < lower.length; i++) {
    const cand = lower.slice(0, i) + lower.slice(i + 1);
    if (dict.wordsLower.has(cand)) addCandidate(cand, 0.9);
  }

  // Insertions (missing letter: "enviroment" -> "environment", "speling" -> "spelling")
  for (let i = 0; i <= lower.length; i++) {
    for (const ch of chars) {
      const cand = lower.slice(0, i) + ch + lower.slice(i);
      if (dict.wordsLower.has(cand)) {
        // Bonus when doubling an adjacent letter (e.g. speling -> spelling)
        const isDouble =
          (i > 0 && lower[i - 1] === ch) || (i < lower.length && lower[i] === ch);
        addCandidate(cand, isDouble ? 0.75 : 0.95);
      }
    }
  }

  // Substitutions (wrong letter: "definately" -> "definitely", "seperate" -> "separate")
  for (let i = 0; i < lower.length; i++) {
    for (const ch of chars) {
      if (ch === lower[i]) continue;
      const cand = lower.slice(0, i) + ch + lower.slice(i + 1);
      if (dict.wordsLower.has(cand)) {
        addCandidate(cand, 0.85);
      }
    }
  }

  // 3. Edit-distance 2 scan across same/nearby length buckets when fewer than 3 strong hits exist
  if (candidates.size < 3 && lower.length >= 4) {
    const firstChar = lower[0];
    for (let len = Math.max(3, lower.length - 2); len <= lower.length + 2; len++) {
      const bucket = dict.byLength.get(len);
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const cand = bucket[i];
        if (cand[0] !== firstChar && cand[1] !== firstChar) continue;
        const dist = damerauLevenshtein(lower, cand, 2);
        if (dist <= 2) {
          addCandidate(cand, dist + (cand[0] === firstChar ? 0 : 0.35));
        }
      }
    }
  }

  return Array.from(candidates.entries())
    .sort((a, b) => a[1] - b[1] || a[0].length - b[0].length || a[0].localeCompare(b[0]))
    .slice(0, 6)
    .map(([cand]) => preserveWordCasing(word, cand));
}

function isWordValidInLoadedDict(word: string, dict: LoadedHunspellDict): boolean {
  if (dict.words.has(word)) return true;
  const lower = word.toLowerCase();
  if (dict.wordsLower.has(lower)) return true;

  // Handle English/general apostrophe contractions & possessives cleanly (e.g. "system's", "don't")
  if (lower.endsWith("'s") || lower.endsWith("’s")) {
    const base = lower.slice(0, -2);
    if (dict.wordsLower.has(base)) return true;
  }

  // Handle hyphenated compounds where both parts are valid words (e.g. "real-time", "offline-first")
  if (word.includes("-")) {
    const parts = word.split("-").filter(Boolean);
    if (parts.length >= 2 && parts.every((p) => dict.words.has(p) || dict.wordsLower.has(p.toLowerCase()))) {
      return true;
    }
  }

  return false;
}

/* ---------------------------------------------------------------------------
 * Multilingual Offline Lexicon & Typo Fallback (PT, ES, FR, DE, IT)
 * Used ONLY when the host Linux environment does not have that language's
 * `.dic` file installed under `/usr/share/hunspell`.
 * ------------------------------------------------------------------------- */

const OFFLINE_TYPO_MAPS: Record<string, Record<string, string[]>> = {
  pt: {
    traduçao: ["tradução"],
    traducao: ["tradução"],
    traduçoes: ["traduções"],
    traducoes: ["traduções"],
    obrigdo: ["obrigado", "obrigada"],
    obrgado: ["obrigado"],
    arquitetra: ["arquitetura"],
    intelignte: ["inteligente"],
    inteligencia: ["inteligência"],
    portugues: ["português"],
    ingles: ["inglês"],
    frances: ["francês"],
    japones: ["japonês"],
    alemao: ["alemão"],
    espanhol: ["espanhol"],
    nao: ["não"],
    voce: ["você"],
    voces: ["vocês"],
    tambem: ["também"],
    entao: ["então"],
    porem: ["porém"],
    alem: ["além"],
    atras: ["atrás"],
    atraves: ["através"],
    apos: ["após"],
    ate: ["até"],
    ja: ["já"],
    so: ["só"],
    esta: ["está", "esta"],
    estao: ["estão"],
    sao: ["são"],
    serao: ["serão"],
    informacao: ["informação"],
    informaçao: ["informação"],
    informacoes: ["informações"],
    configuracao: ["configuração"],
    configuraçao: ["configuração"],
    configuracoes: ["configurações"],
    aplicacao: ["aplicação"],
    aplicaçao: ["aplicação"],
    atualizacao: ["atualização"],
    atualizaçao: ["atualização"],
    correcao: ["correção"],
    correçao: ["correção"],
    correcoes: ["correções"],
    sugestao: ["sugestão"],
    sugestoes: ["sugestões"],
    verificacao: ["verificação"],
    verificaçao: ["verificação"],
    dicionario: ["dicionário"],
    ortografico: ["ortográfico"],
    ortografica: ["ortográfica"],
    automatico: ["automático"],
    automatica: ["automática"],
    rapido: ["rápido"],
    rapida: ["rápida"],
    facil: ["fácil"],
    dificil: ["difícil"],
    possivel: ["possível"],
    disponivel: ["disponível"],
    indisponivel: ["indisponível"],
    necessario: ["necessário"],
    usuario: ["usuário"],
    usuarios: ["usuários"],
    horario: ["horário"],
    calendario: ["calendário"],
    comentario: ["comentário"],
    documento: ["documento"],
    documnto: ["documento"],
    funciona: ["funciona"],
    fuciona: ["funciona"],
    funcina: ["funciona"],
    problma: ["problema"],
    poblema: ["problema"],
    exmplo: ["exemplo"],
    esemplo: ["exemplo"],
    sistem: ["sistema"],
    sistma: ["sistema"],
    escrevr: ["escrever"],
    escrevendo: ["escrevendo"],
    palvra: ["palavra"],
    palvras: ["palavras"],
    idiom: ["idioma"],
    idoma: ["idioma"],
    versao: ["versão"],
    opcao: ["opção"],
    opçao: ["opção"],
    opcoes: ["opções"],
    botao: ["botão"],
    botoes: ["botões"],
    padrao: ["padrão"],
    conexao: ["conexão"],
    solucao: ["solução"],
    soluçao: ["solução"],
    resumo: ["resumo"],
    reescrevr: ["reescrever"],
    comparacao: ["comparação"],
    comparaçao: ["comparação"],
    servico: ["serviço"],
    servicos: ["serviços"],
    historico: ["histórico"],
    numero: ["número"],
    pagina: ["página"],
    codigo: ["código"],
    publico: ["público"],
    unico: ["único"],
    ultimo: ["último"],
    proximo: ["próximo"],
    otimo: ["ótimo"],
    minimo: ["mínimo"],
    maximo: ["máximo"],
    tecnica: ["técnica"],
    tecnicas: ["técnicas"],
    pratico: ["prático"],
    basico: ["básico"],
    valido: ["válido"],
    invalido: ["inválido"],
    silencio: ["silêncio"],
    inicio: ["início"],
    relogio: ["relógio"],
    negocio: ["negócio"],
    criterio: ["critério"],
    serie: ["série"],
    memoria: ["memória"],
    historia: ["história"],
    vitoria: ["vitória"],
    vc: ["você"],
    tb: ["também"],
    tbm: ["também"],
    pq: ["porque", "por quê"],
    qnd: ["quando"],
    mto: ["muito"],
    obg: ["obrigado", "obrigada"],
    pfv: ["por favor"],
    cmg: ["comigo"],
    ctg: ["contigo"],
    msg: ["mensagem"],
  },
  es: {
    tambien: ["también"],
    traduccion: ["traducción"],
    informacion: ["información"],
    configuracion: ["configuración"],
    correccion: ["corrección"],
    diccionario: ["diccionario"],
    ortografico: ["ortográfico"],
    rapido: ["rápido"],
    facil: ["fácil"],
    dificil: ["difícil"],
    numero: ["número"],
    pagina: ["página"],
    codigo: ["código"],
    publico: ["público"],
    ultimo: ["último"],
    proximo: ["próximo"],
    espanol: ["español"],
    ingles: ["inglés"],
    frances: ["francés"],
    aleman: ["alemán"],
    portugues: ["portugués"],
    despues: ["después"],
    ademas: ["además"],
    aqui: ["aquí"],
    asi: ["así"],
    mas: ["más"],
    gracas: ["gracias"],
    holaa: ["hola"],
    problma: ["problema"],
  },
  fr: {
    traduction: ["traduction"],
    traducton: ["traduction"],
    bonjur: ["bonjour"],
    mercy: ["merci"],
    francais: ["français"],
    etre: ["être"],
    tres: ["très"],
    deja: ["déjà"],
    apres: ["après"],
    probleme: ["problème"],
    systeme: ["système"],
    numero: ["numéro"],
    reponse: ["réponse"],
    verifie: ["vérifie", "vérifié"],
  },
  de: {
    ubersetzung: ["Übersetzung"],
    uebersetzung: ["Übersetzung"],
    worterbuch: ["Wörterbuch"],
    fur: ["für"],
    uber: ["über"],
    konnen: ["können"],
    mussen: ["müssen"],
    mochte: ["möchte"],
    schon: ["schön", "schon"],
    große: ["große"],
    grosse: ["große"],
    problm: ["Problem"],
  },
  it: {
    perche: ["perché"],
    piu: ["più"],
    cosi: ["così"],
    gia: ["già"],
    puo: ["può"],
    citta: ["città"],
    universita: ["università"],
    qualita: ["qualità"],
    velocita: ["velocità"],
    grazzie: ["grazie"],
    traduzone: ["traduzione"],
  },
};

function checkWithOfflineTypoLexicon(
  text: string,
  baseLang: string
): SpellcheckMatch[] {
  const table = OFFLINE_TYPO_MAPS[baseLang];
  if (!table) return [];
  const tokens = tokenizeForSpellcheck(text);
  const matches: SpellcheckMatch[] = [];

  for (const tok of tokens) {
    const lower = tok.word.toLowerCase();
    const hits = table[lower];
    if (!hits || hits.length === 0) continue;
    // Skip when the exact word is already the first canonical form (like Spanish/Portuguese valid words)
    if (hits.includes(lower)) continue;
    matches.push({
      word: tok.word,
      start: tok.start,
      end: tok.end,
      suggestions: hits.map((h) => preserveWordCasing(tok.word, h)),
    });
  }
  return matches;
}

async function resolveHunspellBinary(): Promise<string | null> {
  if (cachedHunspellBin !== undefined) return cachedHunspellBin;
  for (const bin of ["hunspell", "/usr/bin/hunspell", "/usr/local/bin/hunspell"]) {
    try {
      await execFileAsync(bin, ["-v"], { timeout: 1500 });
      cachedHunspellBin = bin;
      return bin;
    } catch {
      // Binary not present
    }
  }
  cachedHunspellBin = null;
  return null;
}

async function checkWithHunspellCli(
  bin: string,
  dictTag: string,
  text: string
): Promise<SpellcheckMatch[]> {
  if (!SAFE_DICT_NAME_RE.test(dictTag)) return [];

  // Process line-by-line preserving exact UTF-16 offsets across newlines
  const matches: SpellcheckMatch[] = [];
  const rawLines = text.split("\n");
  let lineOffset = 0;

  // Build single batch input with `^` prefix on every line so Hunspell never enters command mode
  const payload = rawLines.map((ln) => escapeHunspellPipeLine(ln)).join("\n") + "\n";

  const stdout = await new Promise<string>((resolve, reject) => {
    const child = execFile(
      bin,
      ["-a", "-d", dictTag],
      { timeout: 4000, maxBuffer: 2 * 1024 * 1024, encoding: "utf8" },
      (err, out) => {
        if (err) reject(err);
        else resolve(out);
      }
    );
    child.stdin?.end(payload, "utf8");
  });

  // Hunspell `-a` separates each input line's results with a blank line after the version banner
  const outputLines = stdout.split(/\r?\n/);
  let currentLineIdx = 0;
  let started = false;

  for (const outLine of outputLines) {
    if (!started) {
      // First line is the Hunspell version banner (@(#) International Ispell...)
      started = true;
      continue;
    }
    if (outLine === "") {
      if (currentLineIdx < rawLines.length) {
        lineOffset += rawLines[currentLineIdx].length + 1;
        currentLineIdx++;
      }
      continue;
    }
    if (currentLineIdx >= rawLines.length) break;
    const lineText = rawLines[currentLineIdx];
    const parsed = parseHunspellPipeOutput(lineText, outLine);
    for (const m of parsed) {
      matches.push({
        word: m.word,
        start: lineOffset + m.start,
        end: lineOffset + m.end,
        suggestions: m.suggestions,
      });
    }
  }

  return matches;
}

/**
 * Runs offline system spellcheck using:
 * 1. Native `hunspell` CLI binary (when installed with matching OS dictionary)
 * 2. Direct OS Hunspell `.dic` + `.aff` loader (`/usr/share/hunspell`, etc.)
 * 3. Built-in multilingual offline typo lexicon when that language's `.dic` isn't installed locally
 */
export async function runSystemSpellcheck(
  text: string,
  langCode: string
): Promise<SpellcheckResponse> {
  const safeText = text.slice(0, SPELLCHECK_MAX_TEXT_LENGTH);
  const inventory = discoverInstalledHunspellDictionaries();
  const availableLanguages = inventory.map((d) => d.tag);

  if (!safeText.trim()) {
    return {
      matches: [],
      engine: inventory.length > 0 ? "System (Hunspell)" : "System (Offline)",
      language: langCode || "auto",
      offline: true,
      availableLanguages,
    };
  }

  const resolvedLang = detectSpellcheckLanguage(safeText, langCode);
  const baseLang = resolvedLang.split(/[-_]/)[0].toLowerCase();
  const installedDict = matchInstalledDictionary(resolvedLang, inventory);

  // Path 1: Native hunspell CLI when binary + matching dictionary exist
  if (installedDict) {
    const hunspellBin = await resolveHunspellBinary();
    if (hunspellBin) {
      try {
        const cliMatches = await checkWithHunspellCli(hunspellBin, installedDict.tag, safeText);
        return {
          matches: cliMatches,
          engine: `System (Hunspell ${installedDict.tag})`,
          language: installedDict.tag,
          offline: true,
          availableLanguages,
        };
      } catch {
        // Fall through cleanly to direct .dic/.aff reader
      }
    }

    // Path 2: Direct OS Hunspell .dic + .aff parser (zero external binary needed!)
    const loaded = loadHunspellDictionary(installedDict);
    const tokens = tokenizeForSpellcheck(safeText);
    const suggestionMemo = new Map<string, string[]>();
    const matches: SpellcheckMatch[] = [];
    let suggestedUniqueCount = 0;

    for (const tok of tokens) {
      if (isWordValidInLoadedDict(tok.word, loaded)) continue;
      const lower = tok.word.toLowerCase();
      let suggestions = suggestionMemo.get(lower);
      if (!suggestions) {
        if (suggestedUniqueCount < 80) {
          suggestions = generateSuggestionsFromLoadedDict(tok.word, loaded);
          suggestedUniqueCount++;
        } else {
          suggestions = [];
        }
        suggestionMemo.set(lower, suggestions);
      } else {
        suggestions = suggestions.map((s) => preserveWordCasing(tok.word, s));
      }

      matches.push({
        word: tok.word,
        start: tok.start,
        end: tok.end,
        suggestions,
      });
    }

    return {
      matches,
      engine: `System (Hunspell ${installedDict.tag})`,
      language: installedDict.tag,
      offline: true,
      availableLanguages,
    };
  }

  // Path 3: Multilingual offline fallback lexicon (e.g. pt-BR / es / fr / de / it when OS .dic isn't installed)
  const fallbackMatches = checkWithOfflineTypoLexicon(safeText, baseLang);
  return {
    matches: fallbackMatches,
    engine: `System (${baseLang.toUpperCase()} Offline)`,
    language: resolvedLang,
    offline: true,
    availableLanguages,
  };
}

/**
 * Optional online Yandex Speller provider (kept for backwards compatibility when
 * the user explicitly switches provider from System to Yandex Speller).
 */
export async function runYandexSpellcheck(
  text: string,
  langCode: string
): Promise<SpellcheckResponse> {
  const safeText = text.slice(0, 4000);
  const base = (langCode || "en").split(/[-_]/)[0].toLowerCase();
  const spellerLang = base === "ru" || base === "uk" || base === "en" ? base : "en";

  const body = new URLSearchParams({
    text: safeText,
    lang: spellerLang,
    options: "518",
  }).toString();

  const resp = await fetch("https://speller.yandex.net/services/spellservice.json/checkText", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded; charset=utf-8" },
    body,
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) {
    throw new Error(`Yandex Speller returned HTTP ${resp.status}`);
  }
  const raw = (await resp.json()) as unknown;
  const matches: SpellcheckMatch[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const pos = Number(rec.pos);
      const len = Number(rec.len);
      const word = typeof rec.word === "string" ? rec.word : "";
      const s = Array.isArray(rec.s)
        ? rec.s.filter((x): x is string => typeof x === "string")
        : [];
      if (Number.isInteger(pos) && Number.isInteger(len) && len > 0 && word) {
        matches.push({
          word,
          start: pos,
          end: pos + len,
          suggestions: s.slice(0, 6),
        });
      }
    }
  }

  return {
    matches,
    engine: `Yandex Speller (${spellerLang})`,
    language: spellerLang,
    offline: false,
  };
}
