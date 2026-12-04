use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativeSpellMatch {
    pub word: String,
    pub start: usize,
    pub end: usize,
    pub suggestions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeSpellResponse {
    pub matches: Vec<NativeSpellMatch>,
    pub engine: String,
    pub language: String,
    pub offline: bool,
    pub available_languages: Vec<String>,
}

/// Validates a BCP-47 / POSIX dictionary tag uniformly across Windows, macOS, and Linux.
/// Prevents path traversal, control characters, whitespace, leading hyphens (CLI flag
/// injection), trailing separators, and consecutive separators (`--`, `__`).
pub fn is_safe_dict_tag(tag: &str) -> bool {
    let bytes = tag.as_bytes();
    if bytes.len() < 2 || bytes.len() > 24 {
        return false;
    }
    if !bytes[0].is_ascii_alphabetic() {
        return false;
    }
    if !bytes[bytes.len() - 1].is_ascii_alphanumeric() {
        return false;
    }
    let mut prev_sep = false;
    for &b in bytes {
        if b.is_ascii_alphanumeric() {
            prev_sep = false;
        } else if b == b'-' || b == b'_' {
            if prev_sep {
                return false;
            }
            prev_sep = true;
        } else {
            return false;
        }
    }
    true
}

/// Validates a user dictionary word uniformly across Windows, macOS, and Linux.
pub fn is_safe_dict_word(word: &str) -> bool {
    let clean = word.trim();
    if clean.is_empty() || clean.chars().count() > 64 {
        return false;
    }
    !clean.chars().any(|c| c.is_control())
}

/// Validates an incoming requested language parameter (either empty/`"auto"` or a safe dict tag).
pub fn is_valid_requested_dict_tag(lang_code: &str) -> bool {
    let clean = lang_code.trim();
    clean.is_empty() || clean.eq_ignore_ascii_case("auto") || is_safe_dict_tag(clean)
}

const PT_STOPWORDS: &[&str] = &[
    "que", "não", "nao", "para", "com", "uma", "por", "mais", "como", "mas",
    "dos", "das", "pela", "pelo", "pelos", "pelas", "está", "esta", "estão",
    "estao", "são", "sao", "você", "voce", "vocês", "voces", "obrigado",
    "obrigada", "obrigdo", "muito", "também", "tambem", "isso", "esse", "essa",
    "aqui", "tradução", "traducao", "traduçao", "português", "portugues",
    "sistema", "texto", "corretor", "corrigir", "hoje", "agora", "preciso",
    "quando", "onde", "fazer", "porque", "sobre", "então", "entao", "foi",
    "ser", "ter", "seu", "sua", "meu", "minha", "nosso", "nossa", "ainda",
    "depois", "antes", "sempre", "nunca", "olá", "ola", "bom", "dia", "noite",
    "tarde", "tudo", "nada", "num", "numa", "aos", "nos", "nas",
];

const EN_STOPWORDS: &[&str] = &[
    "the", "and", "that", "have", "for", "not", "with", "you", "this", "but",
    "his", "from", "they", "say", "her", "she", "will", "would", "there", "their",
    "what", "about", "which", "when", "make", "like", "time", "just", "know",
    "take", "people", "into", "year", "your", "good", "some", "could", "them",
    "really", "definately", "recieve", "speling", "enviroment", "seperate", "teh",
    "been", "were", "being", "should", "through", "because", "before", "after",
    "very", "hello", "thanks", "please", "spelling", "receive", "definitely",
    "update", "today", "tomorrow", "where", "while", "these", "those",
];

const ES_STOPWORDS: &[&str] = &[
    "que", "los", "las", "para", "con", "una", "por", "pero", "como", "más",
    "mas", "este", "esta", "todo", "también", "tambien", "muy", "hola", "gracias",
    "donde", "dónde", "cuando", "cuándo", "porque", "sobre", "tiene", "puede",
    "hacer", "tiempo", "qué", "cómo", "está", "están", "estoy", "eres", "somos",
    "unos", "unas", "ellos", "ellas", "usted", "ustedes", "buenos", "días",
    "noches", "favor", "información", "traducción", "español",
];

const FR_STOPWORDS: &[&str] = &[
    "les", "des", "est", "que", "dans", "pour", "pas", "sur", "plus", "avec",
    "tout", "faire", "mais", "vous", "nous", "sont", "cette", "bonjour", "merci",
    "très", "tres", "aussi", "comme", "être", "avoir", "une", "aux", "donc",
    "parce", "quand", "comment", "pourquoi", "toujours", "jamais", "encore",
    "français", "traduction", "système",
];

const DE_STOPWORDS: &[&str] = &[
    "der", "die", "und", "den", "von", "zu", "das", "mit", "sich", "des", "auf",
    "für", "ist", "im", "dem", "nicht", "ein", "eine", "als", "auch", "es",
    "an", "werden", "aus", "er", "hat", "dass", "sie", "nach", "wird", "bei",
    "über", "können", "möchte", "müssen", "haben", "sein", "wieder", "immer",
    "heute", "morgen", "danke", "bitte", "hallo", "deutsch", "übersetzung",
    "wörterbuch",
];

const IT_STOPWORDS: &[&str] = &[
    "che", "non", "per", "una", "con", "sono", "della", "anche", "come", "più",
    "questo", "questa", "tutto", "grazie", "ciao", "molto", "quando", "dove",
    "fare", "essere", "avere", "perché", "però", "può", "siamo", "hanno",
    "questi", "queste", "quello", "quella", "sempre", "ancora", "oggi",
    "domani", "buongiorno", "italiano", "traduzione",
];

fn preferred_regional_tag(base: &str) -> Option<&'static str> {
    match base {
        "en" => Some("en-us"),
        "pt" => Some("pt-br"),
        "es" => Some("es-es"),
        "fr" => Some("fr-fr"),
        "de" => Some("de-de"),
        "it" => Some("it-it"),
        "ru" => Some("ru-ru"),
        "uk" => Some("uk-ua"),
        "el" => Some("el-gr"),
        "he" => Some("he-il"),
        "ar" => Some("ar-sa"),
        _ => None,
    }
}

/// Scores candidate languages for Latin, Cyrillic, and Greek text.
/// Returns non-zero candidates sorted descending by score.
pub fn score_spellcheck_languages(text: &str) -> Vec<(&'static str, f32)> {
    if text.trim().is_empty() {
        return Vec::new();
    }

    // Script-level detection first (high confidence)
    if text.chars().any(|c| {
        matches!(
            c,
            '\u{0410}'..='\u{044F}'
                | 'ё'
                | 'Ё'
                | 'і'
                | 'І'
                | 'ї'
                | 'Ї'
                | 'є'
                | 'Є'
                | 'ґ'
                | 'Ґ'
        )
    }) {
        let is_uk = text
            .chars()
            .any(|c| matches!(c, 'і' | 'І' | 'ї' | 'Ї' | 'є' | 'Є' | 'ґ' | 'Ґ'));
        return vec![(if is_uk { "uk" } else { "ru" }, 100.0)];
    }

    if text.chars().any(|c| matches!(c, '\u{0370}'..='\u{03FF}')) {
        return vec![("el", 100.0)];
    }

    let lower = text.to_lowercase();
    let mut en_score: f32 = 0.0;
    let mut pt_score: f32 = 0.0;
    let mut es_score: f32 = 0.0;
    let mut fr_score: f32 = 0.0;
    let mut de_score: f32 = 0.0;
    let mut it_score: f32 = 0.0;

    let fr_prefixes = [
        "l'", "l’", "d'", "d’", "qu'", "qu’", "j'", "j’", "n'", "n’", "c'", "c’", "s'", "s’",
        "m'", "m’", "t'", "t’",
    ];
    let en_suffixes = [
        "'t", "’t", "'re", "’re", "'ve", "’ve", "'ll", "’ll", "'m", "’m", "'d", "’d",
    ];
    let it_prefixes = [
        "gl'", "gl’", "un'", "un’", "dell'", "dell’", "all'", "all’", "nell'", "nell’", "sull'",
        "sull’",
    ];

    for raw in lower.split(|c: char| !(c.is_alphabetic() || c == '\'' || c == '’')) {
        if raw.chars().count() < 2 {
            continue;
        }
        if fr_prefixes.iter().any(|p| raw.starts_with(p)) {
            fr_score += 1.5;
        }
        if en_suffixes.iter().any(|s| raw.ends_with(s)) {
            en_score += 2.0;
        }
        if it_prefixes.iter().any(|p| raw.starts_with(p)) {
            it_score += 1.5;
        }

        for w in raw.split(['\'', '’']) {
            let char_len = w.chars().count();
            if char_len < 2 {
                continue;
            }
            if PT_STOPWORDS.contains(&w) {
                pt_score += 2.0;
            }
            if EN_STOPWORDS.contains(&w) {
                en_score += 2.0;
            }
            if ES_STOPWORDS.contains(&w) {
                es_score += 2.0;
            }
            if FR_STOPWORDS.contains(&w) {
                fr_score += 2.0;
            }
            if DE_STOPWORDS.contains(&w) {
                de_score += 2.0;
            }
            if IT_STOPWORDS.contains(&w) {
                it_score += 2.0;
            }

            // Strong diacritic & morphological signals
            if w.chars().any(|c| matches!(c, 'ã' | 'õ' | 'ç')) {
                pt_score += 3.0;
            }
            if w.chars().any(|c| matches!(c, 'ñ' | '¿' | '¡')) {
                es_score += 3.0;
            }
            if w.chars().any(|c| matches!(c, 'ß' | 'ä' | 'ö' | 'ü')) {
                de_score += 2.5;
            }
            if w.chars()
                .any(|c| matches!(c, 'œ' | 'æ' | 'ê' | 'ë' | 'î' | 'ï' | 'ù'))
            {
                fr_score += 2.5;
            }
            if w.ends_with("ção")
                || w.ends_with("ções")
                || w.ends_with("çoes")
                || w.ends_with("cao")
            {
                pt_score += 2.0;
            }
            if w.ends_with("ción") || w.ends_with("ciones") {
                es_score += 2.0;
            }
            if w.ends_with("zione") || w.ends_with("zioni") {
                it_score += 2.0;
            }
            if char_len >= 6
                && (w.ends_with("ung")
                    || w.ends_with("keit")
                    || w.ends_with("heit")
                    || w.ends_with("schaft"))
            {
                de_score += 1.5;
            }
        }
    }

    let mut ranked: Vec<(&'static str, f32)> = [
        ("en", en_score),
        ("pt", pt_score),
        ("es", es_score),
        ("fr", fr_score),
        ("de", de_score),
        ("it", it_score),
    ]
    .into_iter()
    .filter(|(_, score)| *score > 0.0)
    .collect();

    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    ranked
}

/// Zero-dependency language heuristic mirroring `detectSpellcheckLanguage` in TypeScript.
/// Concrete language tags pass through unchanged; `"auto"` / empty strings are inferred from `text`.
pub fn detect_spellcheck_language(text: &str, requested: &str) -> String {
    let clean = requested.trim();
    if !clean.is_empty() && !clean.eq_ignore_ascii_case("auto") {
        return clean.to_string();
    }
    score_spellcheck_languages(text)
        .first()
        .map(|(lang, _)| (*lang).to_string())
        .unwrap_or_else(|| "en".to_string())
}

/// Picks the best matching OS language tag for a requested BCP-47 / ISO code,
/// preferring exact match, then canonical regional defaults (e.g. `pt-BR`, `en-US`),
/// then any base-language match.
pub fn pick_best_os_language(requested: &str, available: &[String]) -> Option<String> {
    if available.is_empty() {
        return None;
    }
    let clean = requested.trim();
    if clean.is_empty() || clean.eq_ignore_ascii_case("auto") {
        return pick_best_os_language("en", available).or_else(|| available.first().cloned());
    }
    let norm = clean.replace('_', "-").to_ascii_lowercase();
    if let Some(exact) = available
        .iter()
        .find(|a| a.replace('_', "-").eq_ignore_ascii_case(&norm))
    {
        return Some(exact.clone());
    }
    let base = norm.split('-').next().unwrap_or("");
    if base.is_empty() {
        return available.first().cloned();
    }
    if let Some(preferred_region) = preferred_regional_tag(base) {
        if let Some(regional) = available
            .iter()
            .find(|a| a.replace('_', "-").eq_ignore_ascii_case(preferred_region))
        {
            return Some(regional.clone());
        }
    }
    let prefix = format!("{base}-");
    available
        .iter()
        .find(|a| {
            let a_norm = a.replace('_', "-").to_ascii_lowercase();
            a_norm == base || a_norm.starts_with(&prefix)
        })
        .cloned()
}

/// Picks the best installed OS dictionary for `(text, requested)`.
/// When `requested` is `"auto"` or empty, detects the language from `text` first and
/// matches against `available` rather than blindly returning `available.first()`.
pub fn pick_best_os_language_for_text(
    text: &str,
    requested: &str,
    available: &[String],
) -> Option<String> {
    if available.is_empty() {
        return None;
    }
    let clean = requested.trim();
    if !clean.is_empty() && !clean.eq_ignore_ascii_case("auto") {
        return pick_best_os_language(clean, available);
    }

    let ranked = score_spellcheck_languages(text);
    if !ranked.is_empty() {
        for (lang, _) in ranked {
            if let Some(matched) = pick_best_os_language(lang, available) {
                return Some(matched);
            }
        }
        return None;
    }

    // Zero-signal ambiguous text: prefer English if installed, else first available dictionary.
    pick_best_os_language("en", available).or_else(|| available.first().cloned())
}

/* =========================================================================
 * WINDOWS: Native COM ISpellCheckerFactory / ISpellChecker (Offline, All OS Languages)
 * ========================================================================= */
#[cfg(target_os = "windows")]
mod platform {
    use super::*;
    use std::ffi::c_void;
    use std::ptr;
    use windows_sys::core::{GUID, HRESULT, PCWSTR, PWSTR};
    use windows_sys::Win32::Foundation::{S_FALSE, S_OK};
    use windows_sys::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED,
    };

    // CLSID_SpellCheckerFactory = {7AB36653-1796-484B-BDFA-E74F1DB7C1DC}
    const CLSID_SPELL_CHECKER_FACTORY: GUID = GUID::from_u128(0x7AB36653_1796_484B_BDFA_E74F1DB7C1DC);
    // IID_ISpellCheckerFactory = {8E018A9D-2415-4677-BF08-794EA61F94BB}
    const IID_ISPELL_CHECKER_FACTORY: GUID = GUID::from_u128(0x8E018A9D_2415_4677_BF08_794EA61F94BB);

    #[repr(C)]
    struct IUnknownVtbl {
        query_interface: unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> HRESULT,
        add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
        release: unsafe extern "system" fn(*mut c_void) -> u32,
    }

    #[repr(C)]
    struct IEnumStringVtbl {
        base: IUnknownVtbl,
        next: unsafe extern "system" fn(*mut c_void, u32, *mut PWSTR, *mut u32) -> HRESULT,
        skip: unsafe extern "system" fn(*mut c_void, u32) -> HRESULT,
        reset: unsafe extern "system" fn(*mut c_void) -> HRESULT,
        clone: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT,
    }

    #[repr(C)]
    struct ISpellingErrorVtbl {
        base: IUnknownVtbl,
        get_start_index: unsafe extern "system" fn(*mut c_void, *mut u32) -> HRESULT,
        get_length: unsafe extern "system" fn(*mut c_void, *mut u32) -> HRESULT,
        get_corrective_action: unsafe extern "system" fn(*mut c_void, *mut i32) -> HRESULT,
        get_replacement: unsafe extern "system" fn(*mut c_void, *mut PWSTR) -> HRESULT,
    }

    #[repr(C)]
    struct IEnumSpellingErrorVtbl {
        base: IUnknownVtbl,
        next: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT,
    }

    #[repr(C)]
    struct ISpellCheckerVtbl {
        base: IUnknownVtbl,
        get_language_tag: unsafe extern "system" fn(*mut c_void, *mut PWSTR) -> HRESULT,
        check: unsafe extern "system" fn(*mut c_void, PCWSTR, *mut *mut c_void) -> HRESULT,
        suggest: unsafe extern "system" fn(*mut c_void, PCWSTR, *mut *mut c_void) -> HRESULT,
        add: unsafe extern "system" fn(*mut c_void, PCWSTR) -> HRESULT,
        ignore: unsafe extern "system" fn(*mut c_void, PCWSTR) -> HRESULT,
        auto_correct: unsafe extern "system" fn(*mut c_void, PCWSTR, PCWSTR) -> HRESULT,
        get_option_value: unsafe extern "system" fn(*mut c_void, PCWSTR, *mut u8) -> HRESULT,
        get_option_ids: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT,
        get_id: unsafe extern "system" fn(*mut c_void, *mut PWSTR) -> HRESULT,
        get_localized_name: unsafe extern "system" fn(*mut c_void, *mut PWSTR) -> HRESULT,
        add_spell_checker_changed: unsafe extern "system" fn(*mut c_void, *mut c_void, *mut u32) -> HRESULT,
        remove_spell_checker_changed: unsafe extern "system" fn(*mut c_void, u32) -> HRESULT,
        get_option_description: unsafe extern "system" fn(*mut c_void, PCWSTR, *mut *mut c_void) -> HRESULT,
        comprehensive_check: unsafe extern "system" fn(*mut c_void, PCWSTR, *mut *mut c_void) -> HRESULT,
    }

    #[repr(C)]
    struct ISpellCheckerFactoryVtbl {
        base: IUnknownVtbl,
        get_supported_languages: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT,
        is_supported: unsafe extern "system" fn(*mut c_void, PCWSTR, *mut i32) -> HRESULT,
        create_spell_checker: unsafe extern "system" fn(*mut c_void, PCWSTR, *mut *mut c_void) -> HRESULT,
    }

    struct ComGuard(bool);
    impl ComGuard {
        fn init() -> Self {
            let hr = unsafe { CoInitializeEx(ptr::null(), COINIT_APARTMENTTHREADED as u32) };
            // S_OK or S_FALSE both require balanced CoUninitialize
            Self(hr == S_OK || hr == S_FALSE)
        }
    }
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    struct ComPtr(*mut c_void);
    impl Drop for ComPtr {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    let vtbl = *(self.0 as *const *const IUnknownVtbl);
                    ((*vtbl).release)(self.0);
                }
            }
        }
    }

    fn to_wide_null(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    unsafe fn pwstr_to_string_and_free(p: PWSTR) -> String {
        if p.is_null() {
            return String::new();
        }
        let mut len = 0usize;
        while *p.add(len) != 0 {
            len += 1;
        }
        let slice = std::slice::from_raw_parts(p, len);
        let out = String::from_utf16_lossy(slice);
        CoTaskMemFree(p as *const c_void);
        out
    }

    unsafe fn collect_enum_strings(enum_ptr: *mut c_void, limit: usize) -> Vec<String> {
        let mut out = Vec::new();
        if enum_ptr.is_null() {
            return out;
        }
        let vtbl = *(enum_ptr as *const *const IEnumStringVtbl);
        while out.len() < limit {
            let mut item: PWSTR = ptr::null_mut();
            let mut fetched: u32 = 0;
            let hr = ((*vtbl).next)(enum_ptr, 1, &mut item, &mut fetched);
            if hr != S_OK || fetched == 0 {
                break;
            }
            let s = pwstr_to_string_and_free(item);
            if !s.is_empty() {
                out.push(s);
            }
        }
        out
    }

    fn create_factory() -> Result<ComPtr, String> {
        let mut factory: *mut c_void = ptr::null_mut();
        let hr = unsafe {
            CoCreateInstance(
                &CLSID_SPELL_CHECKER_FACTORY,
                ptr::null_mut(),
                CLSCTX_INPROC_SERVER,
                &IID_ISPELL_CHECKER_FACTORY,
                &mut factory,
            )
        };
        if hr < 0 || factory.is_null() {
            return Err(format!("ISpellCheckerFactory unavailable (HRESULT 0x{:08X})", hr as u32));
        }
        Ok(ComPtr(factory))
    }

    fn supported_languages_from_factory(factory: &ComPtr) -> Vec<String> {
        unsafe {
            let vtbl = *(factory.0 as *const *const ISpellCheckerFactoryVtbl);
            let mut enum_ptr: *mut c_void = ptr::null_mut();
            let hr = ((*vtbl).get_supported_languages)(factory.0, &mut enum_ptr);
            if hr < 0 || enum_ptr.is_null() {
                return Vec::new();
            }
            let _guard = ComPtr(enum_ptr);
            collect_enum_strings(enum_ptr, 128)
                .into_iter()
                .filter(|tag| is_safe_dict_tag(tag))
                .collect()
        }
    }

    pub fn available_languages() -> Vec<String> {
        let _com = ComGuard::init();
        let Ok(factory) = create_factory() else {
            return Vec::new();
        };
        supported_languages_from_factory(&factory)
    }

    pub fn add_word(lang_code: &str, word: &str) -> Result<(), String> {
        if !is_safe_dict_word(word) {
            return Err("Invalid dictionary word".into());
        }
        if !is_valid_requested_dict_tag(lang_code) {
            return Err("Invalid dictionary tag".into());
        }
        let clean_word = word.trim();
        let _com = ComGuard::init();
        let factory = create_factory()?;
        let langs = supported_languages_from_factory(&factory);
        let chosen = pick_best_os_language_for_text(clean_word, lang_code, &langs)
            .or_else(|| pick_best_os_language(lang_code, &langs))
            .ok_or_else(|| "No Windows spellcheck language available".to_string())?;
        if !is_safe_dict_tag(&chosen) {
            return Err("Invalid dictionary tag".into());
        }
        let wide_lang = to_wide_null(&chosen);
        let wide_word = to_wide_null(clean_word);
        unsafe {
            let f_vtbl = *(factory.0 as *const *const ISpellCheckerFactoryVtbl);
            let mut checker_ptr: *mut c_void = ptr::null_mut();
            let hr = ((*f_vtbl).create_spell_checker)(factory.0, wide_lang.as_ptr(), &mut checker_ptr);
            if hr < 0 || checker_ptr.is_null() {
                return Err(format!("CreateSpellChecker failed (0x{:08X})", hr as u32));
            }
            let _checker = ComPtr(checker_ptr);
            let c_vtbl = *(checker_ptr as *const *const ISpellCheckerVtbl);
            let add_hr = ((*c_vtbl).add)(checker_ptr, wide_word.as_ptr());
            if add_hr < 0 {
                return Err(format!("ISpellChecker::Add failed (0x{:08X})", add_hr as u32));
            }
        }
        Ok(())
    }

    pub fn check_text(text: &str, lang_code: &str) -> Result<NativeSpellResponse, String> {
        if !is_valid_requested_dict_tag(lang_code) {
            return Err("Invalid dictionary tag".into());
        }
        let _com = ComGuard::init();
        let factory = create_factory()?;
        let langs = supported_languages_from_factory(&factory);
        if langs.is_empty() {
            return Err("No Windows spellcheck language installed".to_string());
        }
        let Some(chosen) = pick_best_os_language_for_text(text, lang_code, &langs) else {
            let detected = detect_spellcheck_language(text, lang_code);
            return Ok(NativeSpellResponse {
                matches: Vec::new(),
                engine: format!("Windows SpellChecker ({detected} unavailable)"),
                language: detected,
                offline: true,
                available_languages: langs,
            });
        };
        if !is_safe_dict_tag(&chosen) {
            return Err("Invalid dictionary tag".into());
        }

        let wide_lang = to_wide_null(&chosen);
        let utf16_text: Vec<u16> = text.encode_utf16().collect();
        let mut wide_text = utf16_text.clone();
        wide_text.push(0);

        let mut matches = Vec::new();

        unsafe {
            let f_vtbl = *(factory.0 as *const *const ISpellCheckerFactoryVtbl);
            let mut checker_ptr: *mut c_void = ptr::null_mut();
            let hr = ((*f_vtbl).create_spell_checker)(factory.0, wide_lang.as_ptr(), &mut checker_ptr);
            if hr < 0 || checker_ptr.is_null() {
                return Err(format!("CreateSpellChecker failed (0x{:08X})", hr as u32));
            }
            let _checker = ComPtr(checker_ptr);
            let c_vtbl = *(checker_ptr as *const *const ISpellCheckerVtbl);

            let mut enum_err_ptr: *mut c_void = ptr::null_mut();
            let check_hr = ((*c_vtbl).check)(checker_ptr, wide_text.as_ptr(), &mut enum_err_ptr);
            if check_hr < 0 || enum_err_ptr.is_null() {
                return Err(format!("ISpellChecker::Check failed (0x{:08X})", check_hr as u32));
            }
            let _enum_err = ComPtr(enum_err_ptr);
            let e_vtbl = *(enum_err_ptr as *const *const IEnumSpellingErrorVtbl);

            loop {
                let mut err_ptr: *mut c_void = ptr::null_mut();
                let next_hr = ((*e_vtbl).next)(enum_err_ptr, &mut err_ptr);
                if next_hr != S_OK || err_ptr.is_null() {
                    break;
                }
                let _err_obj = ComPtr(err_ptr);
                let s_vtbl = *(err_ptr as *const *const ISpellingErrorVtbl);

                let mut start_idx: u32 = 0;
                let mut length: u32 = 0;
                let mut action: i32 = 0;
                ((*s_vtbl).get_start_index)(err_ptr, &mut start_idx);
                ((*s_vtbl).get_length)(err_ptr, &mut length);
                ((*s_vtbl).get_corrective_action)(err_ptr, &mut action);

                let start = start_idx as usize;
                let end = start.saturating_add(length as usize);
                if end <= utf16_text.len() && start < end {
                    let word = String::from_utf16_lossy(&utf16_text[start..end]);
                    let mut suggestions = Vec::new();

                    // CORRECTIVE_ACTION_REPLACE (3) supplies a direct replacement
                    if action == 3 {
                        let mut repl: PWSTR = ptr::null_mut();
                        if ((*s_vtbl).get_replacement)(err_ptr, &mut repl) == S_OK && !repl.is_null() {
                            let r = pwstr_to_string_and_free(repl);
                            if !r.is_empty() && r != word {
                                suggestions.push(r);
                            }
                        }
                    }

                    // Query ISpellChecker::Suggest for full ranked alternatives
                    let wide_word = to_wide_null(&word);
                    let mut sug_enum: *mut c_void = ptr::null_mut();
                    if ((*c_vtbl).suggest)(checker_ptr, wide_word.as_ptr(), &mut sug_enum) == S_OK
                        && !sug_enum.is_null()
                    {
                        let _sug_guard = ComPtr(sug_enum);
                        for sug in collect_enum_strings(sug_enum, 6) {
                            if !suggestions.iter().any(|s| s.eq_ignore_ascii_case(&sug)) {
                                suggestions.push(sug);
                            }
                        }
                    }

                    matches.push(NativeSpellMatch {
                        word,
                        start,
                        end,
                        suggestions,
                    });
                }
            }
        }

        Ok(NativeSpellResponse {
            matches,
            engine: format!("Windows SpellChecker ({chosen})"),
            language: chosen,
            offline: true,
            available_languages: langs,
        })
    }
}

/* =========================================================================
 * macOS: Native AppKit NSSpellChecker via Objective-C Runtime FFI (Offline)
 * ========================================================================= */
#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use std::ffi::{c_char, c_void, CStr, CString};

    #[repr(C)]
    #[derive(Copy, Clone)]
    struct NSRange {
        location: usize,
        length: usize,
    }

    const NS_NOT_FOUND: usize = usize::MAX;

    #[link(name = "AppKit", kind = "framework")]
    extern "C" {}

    #[link(name = "objc")]
    extern "C" {
        fn objc_getClass(name: *const c_char) -> *mut c_void;
        fn sel_registerName(name: *const c_char) -> *mut c_void;
        fn objc_msgSend();
        fn objc_autoreleasePoolPush() -> *mut c_void;
        fn objc_autoreleasePoolPop(pool: *mut c_void);
    }

    struct AutoreleasePoolGuard(*mut c_void);
    impl AutoreleasePoolGuard {
        unsafe fn push() -> Self {
            Self(objc_autoreleasePoolPush())
        }
    }
    impl Drop for AutoreleasePoolGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { objc_autoreleasePoolPop(self.0) };
            }
        }
    }

    unsafe fn sel(name: &str) -> *mut c_void {
        let c = CString::new(name).unwrap_or_default();
        sel_registerName(c.as_ptr())
    }

    unsafe fn nsstring(s: &str) -> *mut c_void {
        let cls = objc_getClass(c"NSString".as_ptr());
        let f: extern "C" fn(*mut c_void, *mut c_void, *const u8, usize, usize) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const ());
        let alloc_f: extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const ());
        let allocated = alloc_f(cls, sel("alloc"));
        // NSUTF8StringEncoding = 4
        f(allocated, sel("initWithBytes:length:encoding:"), s.as_ptr(), s.len(), 4)
    }

    unsafe fn from_nsstring(obj: *mut c_void) -> String {
        if obj.is_null() {
            return String::new();
        }
        let f: extern "C" fn(*mut c_void, *mut c_void) -> *const c_char =
            std::mem::transmute(objc_msgSend as *const ());
        let ptr = f(obj, sel("UTF8String"));
        if ptr.is_null() {
            return String::new();
        }
        CStr::from_ptr(ptr).to_string_lossy().into_owned()
    }

    unsafe fn release(obj: *mut c_void) {
        if !obj.is_null() {
            let f: extern "C" fn(*mut c_void, *mut c_void) =
                std::mem::transmute(objc_msgSend as *const ());
            f(obj, sel("release"));
        }
    }

    unsafe fn shared_checker() -> *mut c_void {
        let cls = objc_getClass(c"NSSpellChecker".as_ptr());
        if cls.is_null() {
            return std::ptr::null_mut();
        }
        let f: extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const ());
        f(cls, sel("sharedSpellChecker"))
    }

    unsafe fn nsarray_to_strings(arr: *mut c_void, limit: usize) -> Vec<String> {
        let mut out = Vec::new();
        if arr.is_null() {
            return out;
        }
        let count_f: extern "C" fn(*mut c_void, *mut c_void) -> usize =
            std::mem::transmute(objc_msgSend as *const ());
        let obj_at: extern "C" fn(*mut c_void, *mut c_void, usize) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const ());
        let count = count_f(arr, sel("count")).min(limit);
        for i in 0..count {
            let item = obj_at(arr, sel("objectAtIndex:"), i);
            let s = from_nsstring(item);
            if !s.is_empty() {
                out.push(s);
            }
        }
        out
    }

    pub fn available_languages() -> Vec<String> {
        unsafe {
            let _pool = AutoreleasePoolGuard::push();
            let checker = shared_checker();
            if checker.is_null() {
                return Vec::new();
            }
            let f: extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void =
                std::mem::transmute(objc_msgSend as *const ());
            let langs = f(checker, sel("availableLanguages"));
            nsarray_to_strings(langs, 128)
                .into_iter()
                .filter(|tag| is_safe_dict_tag(tag))
                .collect()
        }
    }

    pub fn add_word(lang_code: &str, word: &str) -> Result<(), String> {
        if !is_safe_dict_word(word) {
            return Err("Invalid dictionary word".into());
        }
        if !is_valid_requested_dict_tag(lang_code) {
            return Err("Invalid dictionary tag".into());
        }
        let clean = word.trim();
        unsafe {
            let _pool = AutoreleasePoolGuard::push();
            let checker = shared_checker();
            if checker.is_null() {
                return Err("NSSpellChecker unavailable".into());
            }
            let ns_word = nsstring(clean);
            let f: extern "C" fn(*mut c_void, *mut c_void, *mut c_void) =
                std::mem::transmute(objc_msgSend as *const ());
            f(checker, sel("learnWord:"), ns_word);
            release(ns_word);
        }
        Ok(())
    }

    pub fn check_text(text: &str, lang_code: &str) -> Result<NativeSpellResponse, String> {
        if !is_valid_requested_dict_tag(lang_code) {
            return Err("Invalid dictionary tag".into());
        }
        let langs = available_languages();
        let Some(chosen) = pick_best_os_language_for_text(text, lang_code, &langs) else {
            let detected = detect_spellcheck_language(text, lang_code);
            return Ok(NativeSpellResponse {
                matches: Vec::new(),
                engine: format!("macOS NSSpellChecker ({detected} unavailable)"),
                language: detected,
                offline: true,
                available_languages: langs,
            });
        };
        if !is_safe_dict_tag(&chosen) {
            return Err("Invalid dictionary tag".into());
        }
        let utf16: Vec<u16> = text.encode_utf16().collect();
        let mut matches = Vec::new();

        unsafe {
            let _pool = AutoreleasePoolGuard::push();
            let checker = shared_checker();
            if checker.is_null() {
                return Err("NSSpellChecker unavailable".into());
            }
            let cls = objc_getClass(c"NSSpellChecker".as_ptr());
            let unique_tag_f: extern "C" fn(*mut c_void, *mut c_void) -> isize =
                std::mem::transmute(objc_msgSend as *const ());
            let close_tag_f: extern "C" fn(*mut c_void, *mut c_void, isize) =
                std::mem::transmute(objc_msgSend as *const ());
            let doc_tag = if cls.is_null() {
                0
            } else {
                unique_tag_f(cls, sel("uniqueSpellDocumentTag"))
            };

            let ns_text = nsstring(text);
            let ns_lang = nsstring(&chosen);
            let check_f: extern "C" fn(
                *mut c_void,
                *mut c_void,
                *mut c_void,
                isize,
                *mut c_void,
                bool,
                isize,
                *mut isize,
            ) -> NSRange = std::mem::transmute(objc_msgSend as *const ());
            let guess_f: extern "C" fn(
                *mut c_void,
                *mut c_void,
                NSRange,
                *mut c_void,
                *mut c_void,
                isize,
            ) -> *mut c_void = std::mem::transmute(objc_msgSend as *const ());

            let mut offset: usize = 0;
            while offset < utf16.len() {
                let mut word_count: isize = 0;
                let range = check_f(
                    checker,
                    sel("checkSpellingOfString:startingAt:language:wrap:inSpellDocumentWithTag:wordCount:"),
                    ns_text,
                    offset as isize,
                    ns_lang,
                    false,
                    doc_tag,
                    &mut word_count,
                );
                if range.location == NS_NOT_FOUND || range.length == 0 {
                    break;
                }
                let start = range.location;
                let end = start.saturating_add(range.length).min(utf16.len());
                if start < end {
                    let word = String::from_utf16_lossy(&utf16[start..end]);
                    let guesses_arr = guess_f(
                        checker,
                        sel("guessesForWordRange:inString:language:inSpellDocumentWithTag:"),
                        range,
                        ns_text,
                        ns_lang,
                        doc_tag,
                    );
                    let suggestions = nsarray_to_strings(guesses_arr, 6);
                    matches.push(NativeSpellMatch {
                        word,
                        start,
                        end,
                        suggestions,
                    });
                }
                offset = end.max(offset + 1);
            }

            if doc_tag != 0 {
                close_tag_f(checker, sel("closeSpellDocumentWithTag:"), doc_tag);
            }
            release(ns_lang);
            release(ns_text);
        }

        Ok(NativeSpellResponse {
            matches,
            engine: format!("macOS NSSpellChecker ({chosen})"),
            language: chosen,
            offline: true,
            available_languages: langs,
        })
    }
}

/* =========================================================================
 * LINUX / UNIX: Native Enchant 2 (`enchant-2` + `enchant-lsmod-2`) Primary
 *               with Seamless Hunspell (`hunspell -a -d <dict>`) Fallback
 * ========================================================================= */
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
mod platform {
    use super::*;
    use std::collections::BTreeSet;
    use std::io::Write;
    use std::path::PathBuf;
    use std::process::{Command, Stdio};

    fn hunspell_dirs() -> Vec<PathBuf> {
        let mut dirs = vec![
            PathBuf::from("/usr/share/hunspell"),
            PathBuf::from("/usr/share/myspell"),
            PathBuf::from("/usr/share/myspell/dicts"),
            PathBuf::from("/usr/local/share/hunspell"),
        ];
        if let Some(home) = dirs_next::home_dir() {
            dirs.push(home.join(".local/share/hunspell"));
        }
        dirs
    }

    fn discover_enchant_languages() -> Vec<String> {
        let mut set = BTreeSet::new();
        for bin in ["enchant-lsmod-2", "enchant-lsmod"] {
            if let Ok(output) = Command::new(bin).arg("-list-dicts").output() {
                if output.status.success() {
                    let stdout = String::from_utf8_lossy(&output.stdout);
                    for line in stdout.lines() {
                        let Some(raw_tag) = line.split_whitespace().next() else {
                            continue;
                        };
                        let tag = raw_tag.trim().replace('-', "_");
                        if is_safe_dict_tag(&tag) {
                            set.insert(tag);
                        }
                    }
                    if !set.is_empty() {
                        break;
                    }
                }
            }
        }
        set.into_iter().collect()
    }

    pub fn available_languages() -> Vec<String> {
        let mut set: BTreeSet<String> = discover_enchant_languages().into_iter().collect();
        for dir in hunspell_dirs() {
            let Ok(entries) = std::fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let name = entry.file_name();
                let s = name.to_string_lossy();
                if let Some(tag) = s.strip_suffix(".dic") {
                    if is_safe_dict_tag(tag) {
                        set.insert(tag.to_string());
                    }
                }
            }
        }
        set.into_iter().collect()
    }

    pub fn add_word(lang_code: &str, word: &str) -> Result<(), String> {
        // Persist into user's personal Enchant (`~/.config/enchant/<lang>.dic`) & Hunspell (`~/.hunspell_default`)
        if !is_safe_dict_word(word) {
            return Err("Invalid dictionary word".into());
        }
        if !is_valid_requested_dict_tag(lang_code) {
            return Err("Invalid dictionary tag".into());
        }
        let clean = word.trim();
        if let Some(home) = dirs_next::home_dir() {
            let norm_tag = lang_code.trim().replace('-', "_");
            let safe_tag = if is_safe_dict_tag(&norm_tag) {
                norm_tag
            } else {
                "en_US".to_string()
            };
            let enchant_dir = home.join(".config").join("enchant");
            let _ = std::fs::create_dir_all(&enchant_dir);
            let enchant_path = enchant_dir.join(format!("{safe_tag}.dic"));
            if let Ok(mut f) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(enchant_path)
            {
                let _ = writeln!(f, "{clean}");
            }

            let hunspell_path = home.join(".hunspell_default");
            let mut file = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(hunspell_path)
                .map_err(|e| e.to_string())?;
            writeln!(file, "{clean}").map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    fn parse_ispell_pipe_matches(stdout: &str, lines: &[&str]) -> Vec<NativeSpellMatch> {
        let mut matches = Vec::new();
        let mut line_idx = 0usize;
        let mut line_utf16_offset = 0usize;
        let mut skipped_banner = false;

        for out_line in stdout.lines() {
            if !skipped_banner {
                skipped_banner = true;
                continue;
            }
            if out_line.is_empty() {
                if line_idx < lines.len() {
                    line_utf16_offset += lines[line_idx].encode_utf16().count() + 1;
                    line_idx += 1;
                }
                continue;
            }
            if line_idx >= lines.len() {
                break;
            }
            let src_line = lines[line_idx];
            if let Some(rest) = out_line.strip_prefix("& ") {
                if let Some((head, sug_part)) = rest.split_once(':') {
                    let parts: Vec<&str> = head.split_whitespace().collect();
                    if parts.len() >= 3 {
                        let word = parts[0].to_string();
                        if let Ok(raw_off) = parts[2].parse::<usize>() {
                            let char_start = raw_off.saturating_sub(1);
                            let utf16_col: usize = src_line
                                .chars()
                                .take(char_start)
                                .map(|c| c.len_utf16())
                                .sum();
                            let start = line_utf16_offset + utf16_col;
                            let end = start + word.encode_utf16().count();
                            let suggestions = sug_part
                                .split(',')
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .take(6)
                                .map(String::from)
                                .collect();
                            matches.push(NativeSpellMatch {
                                word,
                                start,
                                end,
                                suggestions,
                            });
                        }
                    }
                }
            } else if let Some(rest) = out_line.strip_prefix("# ") {
                let parts: Vec<&str> = rest.split_whitespace().collect();
                if parts.len() >= 2 {
                    let word = parts[0].to_string();
                    if let Ok(raw_off) = parts[1].parse::<usize>() {
                        let char_start = raw_off.saturating_sub(1);
                        let utf16_col: usize = src_line
                            .chars()
                            .take(char_start)
                            .map(|c| c.len_utf16())
                            .sum();
                        let start = line_utf16_offset + utf16_col;
                        let end = start + word.encode_utf16().count();
                        matches.push(NativeSpellMatch {
                            word,
                            start,
                            end,
                            suggestions: Vec::new(),
                        });
                    }
                }
            }
        }
        matches
    }

    fn run_ispell_pipe_cli(
        binary: &str,
        chosen: &str,
        payload: &str,
    ) -> Result<String, String> {
        let mut child = Command::new(binary)
            .args(["-a", "-d", chosen])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("{binary} binary unavailable: {e}"))?;

        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(payload.as_bytes());
        }
        let output = child.wait_with_output().map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err(format!("{binary} exited with status {}", output.status));
        }
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }

    pub fn check_text(text: &str, lang_code: &str) -> Result<NativeSpellResponse, String> {
        if !is_valid_requested_dict_tag(lang_code) {
            return Err("Invalid dictionary tag".into());
        }
        let langs = available_languages();
        if langs.is_empty() {
            return Err("No Enchant or Hunspell dictionary installed on Linux".to_string());
        }
        let Some(chosen) = pick_best_os_language_for_text(text, lang_code, &langs) else {
            let detected = detect_spellcheck_language(text, lang_code);
            return Ok(NativeSpellResponse {
                matches: Vec::new(),
                engine: format!("Linux Enchant ({detected} unavailable)"),
                language: detected,
                offline: true,
                available_languages: langs,
            });
        };
        if !is_safe_dict_tag(&chosen) {
            return Err("Invalid dictionary tag".into());
        }

        let lines: Vec<&str> = text.split('\n').collect();
        let mut payload = String::with_capacity(text.len() + lines.len() * 2);
        for ln in &lines {
            payload.push('^');
            payload.push_str(&ln.replace('\r', " "));
            payload.push('\n');
        }

        // Priority 1: Enchant 2 (or legacy enchant)
        for (bin, label) in [
            ("enchant-2", "Linux Enchant 2"),
            ("enchant", "Linux Enchant"),
            ("hunspell", "Linux Hunspell"),
        ] {
            if let Ok(stdout) = run_ispell_pipe_cli(bin, &chosen, &payload) {
                let matches = parse_ispell_pipe_matches(&stdout, &lines);
                return Ok(NativeSpellResponse {
                    matches,
                    engine: format!("{label} ({chosen})"),
                    language: chosen,
                    offline: true,
                    available_languages: langs,
                });
            }
        }

        Err("Neither enchant-2 nor hunspell binary is available on Linux".to_string())
    }
}

pub async fn run_native_system_spellcheck(
    text: String,
    lang_code: String,
) -> Result<NativeSpellResponse, String> {
    if !is_valid_requested_dict_tag(&lang_code) {
        return Err("Invalid dictionary tag".into());
    }
    if text.trim().is_empty() {
        return Ok(NativeSpellResponse {
            matches: Vec::new(),
            engine: "System".to_string(),
            language: lang_code,
            offline: true,
            available_languages: platform::available_languages(),
        });
    }
    tokio::task::spawn_blocking(move || platform::check_text(&text, &lang_code))
        .await
        .map_err(|e| e.to_string())?
}

pub async fn list_native_spellcheck_languages() -> Vec<String> {
    tokio::task::spawn_blocking(platform::available_languages)
        .await
        .unwrap_or_default()
}

pub async fn add_word_to_native_dictionary(lang_code: String, word: String) -> Result<(), String> {
    if !is_safe_dict_word(&word) {
        return Err("Invalid dictionary word".into());
    }
    if !is_valid_requested_dict_tag(&lang_code) {
        return Err("Invalid dictionary tag".into());
    }
    tokio::task::spawn_blocking(move || platform::add_word(&lang_code, &word))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_languages_under_auto() {
        assert_eq!(
            detect_spellcheck_language("Obrigdo pela traduçao intelignte hoje", "auto"),
            "pt"
        );
        assert_eq!(
            detect_spellcheck_language("I definately recieve the speling update", "auto"),
            "en"
        );
        assert_eq!(
            detect_spellcheck_language("Hola, gracias por la información", "auto"),
            "es"
        );
        assert_eq!(
            detect_spellcheck_language("Bonjour, merci pour la traduction", "auto"),
            "fr"
        );
        assert_eq!(
            detect_spellcheck_language("Die Übersetzung für das Wörterbuch", "auto"),
            "de"
        );
        assert_eq!(
            detect_spellcheck_language("Grazie per questo testo italiano", "auto"),
            "it"
        );
        assert_eq!(
            detect_spellcheck_language("Привет мир проверка", "auto"),
            "ru"
        );
        assert_eq!(
            detect_spellcheck_language("Привіт світ перевірка", "auto"),
            "uk"
        );
        assert_eq!(
            detect_spellcheck_language("Καλημέρα κόσμε", "auto"),
            "el"
        );
        // Explicit language always takes precedence
        assert_eq!(detect_spellcheck_language("hello world", "pt-BR"), "pt-BR");
    }

    #[test]
    fn picks_detected_os_dictionary_instead_of_first_installed() {
        let installed = vec![
            "de-DE".to_string(),
            "en-US".to_string(),
            "pt-PT".to_string(),
            "pt-BR".to_string(),
        ];

        assert_eq!(
            pick_best_os_language_for_text(
                "Obrigdo pela traduçao intelignte hoje",
                "auto",
                &installed
            ),
            Some("pt-BR".to_string())
        );
        assert_eq!(
            pick_best_os_language_for_text(
                "I definately recieve the speling update",
                "auto",
                &installed
            ),
            Some("en-US".to_string())
        );
        assert_eq!(
            pick_best_os_language_for_text(
                "Die Übersetzung für das Wörterbuch",
                "auto",
                &installed
            ),
            Some("de-DE".to_string())
        );
        // Confident detection for a language without an installed dictionary avoids false positives
        assert_eq!(
            pick_best_os_language_for_text("Привет мир проверка", "auto", &installed),
            None
        );
        // Ambiguous zero-signal input falls back cleanly to English if installed
        assert_eq!(
            pick_best_os_language_for_text("xyzzzy", "auto", &installed),
            Some("en-US".to_string())
        );
    }

    #[test]
    fn validates_dict_tags_and_words_uniformly_across_platforms() {
        // Valid BCP-47 / POSIX dictionary tags across Windows, macOS, and Linux
        for valid in [
            "en",
            "he",
            "ar",
            "pt-BR",
            "pt_BR",
            "en-US",
            "en_US",
            "zh-Hans-CN",
            "sr-Latn-RS",
            "es-419",
            "ca-valencia",
        ] {
            assert!(is_safe_dict_tag(valid), "expected valid dict tag: {valid}");
            assert!(is_valid_requested_dict_tag(valid));
        }

        assert!(is_valid_requested_dict_tag(""));
        assert!(is_valid_requested_dict_tag("auto"));
        assert!(is_valid_requested_dict_tag("AUTO"));

        // Reject traversal, CLI flags, empty/short/overlong, control chars, and double separators
        for invalid in [
            "",
            "a",
            "-d",
            "--help",
            "_en",
            "en-",
            "en_",
            "en--US",
            "en__US",
            "en-_US",
            "../en",
            "en/US",
            "en\\US",
            "en US",
            "en\0US",
            "português",
            "abcdefghijklmnopqrstuvwxy",
        ] {
            assert!(!is_safe_dict_tag(invalid), "expected rejected dict tag: {invalid}");
        }
        assert!(!is_valid_requested_dict_tag("../etc/passwd"));
        assert!(!is_valid_requested_dict_tag("--exec"));

        // Dictionary word validation
        assert!(is_safe_dict_word("Hibi"));
        assert!(is_safe_dict_word("  שלום  "));
        assert!(is_safe_dict_word("مرحبا"));
        assert!(!is_safe_dict_word(""));
        assert!(!is_safe_dict_word("   "));
        assert!(!is_safe_dict_word("bad\nword"));
        assert!(!is_safe_dict_word("bad\0word"));
        assert!(!is_safe_dict_word(&"x".repeat(65)));
    }
}
