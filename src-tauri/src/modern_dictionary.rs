use crate::config::{InternetOptions, ProxyOptions};
use crate::resilience::{execute_resilient_request, ResilienceContext};
use crate::system_health::SystemHealthManager;
use crate::token_fetcher::build_http_client_for_internet;
use crate::updater::APP_VERSION;
use serde_json::Value;
use std::sync::Arc;

fn dict_user_agent() -> String {
    format!("HibiDictionary/{APP_VERSION} (https://github.com/klaus-2/hibi)")
}

/// Legacy dictionary service IDs whose original 2017–2021 HTML/SOAP endpoints
/// are permanently defunct, CAPTCHA-walled, or return hidden template markup.
pub fn is_modern_first_dictionary_service(service_id: i32) -> bool {
    matches!(service_id, 10 | 14 | 18 | 20 | 22 | 24)
}

pub struct ModernDictOutput {
    pub html: String,
    pub source_url: String,
}

fn escape_html(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn strip_tag_block(input: &str, open_tag: &str, close_tag: &str) -> String {
    let mut result = String::with_capacity(input.len());
    let mut rest = input;
    let lower_open = open_tag.to_ascii_lowercase();
    let lower_close = close_tag.to_ascii_lowercase();

    loop {
        let lower_rest = rest.to_ascii_lowercase();
        let Some(start) = lower_rest.find(&lower_open) else {
            result.push_str(rest);
            break;
        };
        result.push_str(&rest[..start]);
        let after_start = &rest[start + open_tag.len()..];
        let lower_after = after_start.to_ascii_lowercase();
        if let Some(end) = lower_after.find(&lower_close) {
            rest = &after_start[end + close_tag.len()..];
        } else {
            break;
        }
    }
    result
}

fn strip_html_to_text(html: &str) -> String {
    let mut cleaned = strip_tag_block(html, "<style", "</style>");
    cleaned = strip_tag_block(&cleaned, "<script", "</script>");
    cleaned = strip_tag_block(&cleaned, "<template", "</template>");
    cleaned = strip_tag_block(&cleaned, "<noscript", "</noscript>");
    cleaned = strip_tag_block(&cleaned, "<!--", "-->");

    let mut out = String::with_capacity(cleaned.len());
    let mut in_tag = false;
    for ch in cleaned.chars() {
        if ch == '<' {
            in_tag = true;
            out.push(' ');
        } else if ch == '>' {
            in_tag = false;
        } else if !in_tag {
            out.push(ch);
        }
    }

    out.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Returns true only when scraped HTML contains real human-readable definitions
/// rather than empty `<style>` shells, hidden templates, or audio-player stubs.
pub fn has_meaningful_dictionary_html(html: &str, query: &str) -> bool {
    if html.trim().is_empty() {
        return false;
    }
    let visible = strip_html_to_text(html);
    let cleaned = visible
        .replace("This HTML5 player is not supported by your browser", "")
        .replace("this html5 player is not supported by your browser", "");
    let trimmed = cleaned.trim();
    if trimmed.len() < 10 {
        return false;
    }
    let low = trimmed.to_ascii_lowercase();
    if low.contains("ainda não tem traduções deste texto")
        || low.contains("ainda nao tem traducoes deste texto")
        || low.contains("be the first to translate")
        || low.contains("no translations yet")
    {
        return false;
    }
    if matches!(
        low.as_str(),
        "no results found"
            | "no results found."
            | "no result found"
            | "access denied"
            | "403 forbidden"
            | "404 not found"
            | "just a moment"
    ) {
        return false;
    }
    let q_low = query.trim().to_ascii_lowercase();
    if !q_low.is_empty() {
        let remainder = low
            .replace(&q_low, "")
            .chars()
            .filter(|c| c.is_alphanumeric())
            .count();
        if remainder < 4 {
            return false;
        }
    }
    true
}

pub fn normalize_wiki_lang(raw: &str) -> &'static str {
    let clean = raw.trim().to_ascii_lowercase().replace('_', "-");
    if clean.starts_with("pt") {
        "pt"
    } else if clean.starts_with("es") {
        "es"
    } else if clean.starts_with("fr") {
        "fr"
    } else if clean.starts_with("de") {
        "de"
    } else if clean.starts_with("it") {
        "it"
    } else if clean.starts_with("ja") {
        "ja"
    } else if clean.starts_with("ko") {
        "ko"
    } else if clean.starts_with("zh") || clean.starts_with("cmn") {
        "zh"
    } else if clean.starts_with("ru") {
        "ru"
    } else if clean.starts_with("ar") {
        "ar"
    } else if clean.starts_with("nl") {
        "nl"
    } else if clean.starts_with("pl") {
        "pl"
    } else if clean.starts_with("tr") {
        "tr"
    } else if clean.starts_with("uk") {
        "uk"
    } else if clean.starts_with("he") || clean.starts_with("iw") {
        "he"
    } else {
        "en"
    }
}

async fn get_json(
    client: &reqwest::Client,
    url: &str,
    resilience: &ResilienceContext,
    circuit_key: &str,
    pacer_hint: Option<&str>,
) -> Option<Value> {
    let ua = dict_user_agent();
    let req = client
        .get(url)
        .header("Accept", "application/json")
        .header("User-Agent", &ua)
        .header("Api-User-Agent", &ua);
    let resp = execute_resilient_request(client, req, resilience, circuit_key, pacer_hint)
        .await
        .ok()?;
    if !resp.is_success() {
        return None;
    }
    serde_json::from_slice::<Value>(&resp.bytes).ok()
}

fn clean_urban_brackets(raw: &str) -> String {
    raw.replace(['[', ']'], "").trim().to_string()
}

fn render_header(word: &str, phonetic: Option<&str>, badge: &str) -> String {
    let mut s = String::from("<header class=\"hibi-dict-header\"><div class=\"hibi-dict-title-row\">");
    s.push_str(&format!("<h2 class=\"hibi-dict-word\">{}</h2>", escape_html(word)));
    if let Some(ph) = phonetic.filter(|p| !p.trim().is_empty()) {
        s.push_str(&format!(
            "<span class=\"hibi-dict-phonetic\">{}</span>",
            escape_html(ph.trim())
        ));
    }
    s.push_str("</div>");
    s.push_str(&format!(
        "<div class=\"hibi-dict-source-badge\">{}</div></header>",
        escape_html(badge)
    ));
    s
}

async fn lookup_urban(
    client: &reqwest::Client,
    word: &str,
    resilience: &ResilienceContext,
) -> Option<ModernDictOutput> {
    let url = format!(
        "https://api.urbandictionary.com/v0/define?term={}",
        urlencoding::encode(word)
    );
    let data = get_json(
        client,
        &url,
        resilience,
        "modern-dict:urban",
        Some("modern-dict:urban"),
    )
    .await?;
    let mut entries = data.get("list")?.as_array()?.clone();
    if entries.is_empty() {
        return None;
    }
    entries.sort_by(|a, b| {
        let up_a = a.get("thumbs_up").and_then(Value::as_i64).unwrap_or(0);
        let up_b = b.get("thumbs_up").and_then(Value::as_i64).unwrap_or(0);
        up_b.cmp(&up_a)
    });

    let headword = entries[0]
        .get("word")
        .and_then(Value::as_str)
        .unwrap_or(word);
    let permalink = entries[0]
        .get("permalink")
        .and_then(Value::as_str)
        .map(String::from)
        .unwrap_or_else(|| {
            format!(
                "https://www.urbandictionary.com/define.php?term={}",
                urlencoding::encode(word)
            )
        });

    let mut html = String::from("<article class=\"hibi-dict-article\">");
    html.push_str(&render_header(
        headword,
        None,
        "Urban Dictionary · Slang & Idioms",
    ));
    html.push_str("<section class=\"hibi-dict-section\"><div class=\"hibi-dict-pos-row\"><span class=\"hibi-dict-pos\">slang / definition</span></div><ol class=\"hibi-dict-list\">");

    let mut count = 0usize;
    for entry in entries.iter().take(6) {
        let def = entry
            .get("definition")
            .and_then(Value::as_str)
            .map(clean_urban_brackets)
            .unwrap_or_default();
        if def.is_empty() {
            continue;
        }
        count += 1;
        html.push_str("<li class=\"hibi-dict-item\">");
        html.push_str(&format!("<p class=\"hibi-dict-def\">{}</p>", escape_html(&def)));
        if let Some(ex) = entry
            .get("example")
            .and_then(Value::as_str)
            .map(clean_urban_brackets)
            .filter(|s| !s.is_empty())
        {
            html.push_str(&format!(
                "<p class=\"hibi-dict-example\">“{}”</p>",
                escape_html(&ex)
            ));
        }
        let up = entry.get("thumbs_up").and_then(Value::as_i64).unwrap_or(0);
        let down = entry.get("thumbs_down").and_then(Value::as_i64).unwrap_or(0);
        let author = entry.get("author").and_then(Value::as_str).unwrap_or("");
        let meta = if author.is_empty() {
            format!("▲ {up} · ▼ {down}")
        } else {
            format!("by {author} · ▲ {up} · ▼ {down}")
        };
        html.push_str(&format!(
            "<div class=\"hibi-dict-meta\">{}</div></li>",
            escape_html(&meta)
        ));
    }
    html.push_str("</ol></section></article>");
    if count == 0 {
        return None;
    }
    Some(ModernDictOutput {
        html,
        source_url: permalink,
    })
}

async fn lookup_wikipedia(
    client: &reqwest::Client,
    word: &str,
    to_lang_code: &str,
    badge_prefix: &str,
    resilience: &ResilienceContext,
) -> Option<ModernDictOutput> {
    let primary = normalize_wiki_lang(to_lang_code);
    let langs: &[&str] = if primary == "en" {
        &["en"]
    } else {
        &[primary, "en"]
    };

    for &wl in langs {
        let summary_url = format!(
            "https://{wl}.wikipedia.org/api/rest_v1/page/summary/{}",
            urlencoding::encode(word)
        );
        let search_url = format!(
            "https://{wl}.wikipedia.org/w/api.php?action=query&list=search&srsearch={}&srlimit=5&utf8=1&format=json",
            urlencoding::encode(word)
        );
        let (summary_opt, search_opt) = tokio::join!(
            get_json(
                client,
                &summary_url,
                resilience,
                "modern-dict:wikipedia",
                Some("wikipedia"),
            ),
            get_json(
                client,
                &search_url,
                resilience,
                "modern-dict:wikipedia",
                Some("wikipedia"),
            ),
        );

        let snippets: Vec<(String, String, String)> = search_opt
            .as_ref()
            .and_then(|v| v.pointer("/query/search"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| {
                        let title = item.get("title")?.as_str()?.trim().to_string();
                        let snip = strip_html_to_text(item.get("snippet")?.as_str().unwrap_or(""));
                        let href = format!(
                            "https://{wl}.wikipedia.org/wiki/{}",
                            urlencoding::encode(&title.replace(' ', "_"))
                        );
                        if title.is_empty() {
                            None
                        } else {
                            Some((title, snip, href))
                        }
                    })
                    .collect()
            })
            .unwrap_or_default();

        let summary_extract = summary_opt
            .as_ref()
            .and_then(|v| v.get("extract"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());

        if let Some(extract) = summary_extract {
            let title = summary_opt
                .as_ref()
                .and_then(|v| v.get("title"))
                .and_then(Value::as_str)
                .unwrap_or(word);
            let desc = summary_opt
                .as_ref()
                .and_then(|v| v.get("description"))
                .and_then(Value::as_str);
            let page_url = summary_opt
                .as_ref()
                .and_then(|v| v.pointer("/content_urls/desktop/page"))
                .and_then(Value::as_str)
                .map(String::from)
                .unwrap_or_else(|| {
                    format!(
                        "https://{wl}.wikipedia.org/wiki/{}",
                        urlencoding::encode(title)
                    )
                });

            let mut html = String::from("<article class=\"hibi-dict-article\">");
            html.push_str(&render_header(
                title,
                None,
                &format!("{badge_prefix} ({})", wl.to_ascii_uppercase()),
            ));
            html.push_str("<section class=\"hibi-dict-summary\">");
            if let Some(d) = desc.filter(|s| !s.trim().is_empty()) {
                html.push_str(&format!(
                    "<p class=\"hibi-dict-summary-desc\">{}</p>",
                    escape_html(d)
                ));
            }
            html.push_str(&format!(
                "<p class=\"hibi-dict-summary-body\">{}</p></section>",
                escape_html(extract)
            ));
            if !snippets.is_empty() {
                html.push_str("<section class=\"hibi-ai-search-sources\"><h4>Related entries</h4>");
                for (stitle, snip, href) in snippets.iter().take(4) {
                    if stitle.eq_ignore_ascii_case(title) {
                        continue;
                    }
                    html.push_str(&format!(
                        "<a class=\"hibi-ai-source-card\" href=\"{}\" target=\"_blank\" rel=\"noopener noreferrer\"><div class=\"hibi-ai-source-title\">{}</div><div class=\"hibi-ai-source-snippet\">{}</div></a>",
                        escape_html(href),
                        escape_html(stitle),
                        escape_html(snip)
                    ));
                }
                html.push_str("</section>");
            }
            html.push_str("</article>");
            return Some(ModernDictOutput {
                html,
                source_url: page_url,
            });
        }

        if let Some((top_title, top_snip, top_url)) = snippets.first() {
            let mut html = String::from("<article class=\"hibi-dict-article\">");
            html.push_str(&render_header(
                top_title,
                None,
                &format!("{badge_prefix} ({})", wl.to_ascii_uppercase()),
            ));
            html.push_str(&format!(
                "<section class=\"hibi-dict-summary\"><p class=\"hibi-dict-summary-body\">{}</p></section>",
                escape_html(top_snip)
            ));
            if snippets.len() > 1 {
                html.push_str("<section class=\"hibi-ai-search-sources\"><h4>Related entries</h4>");
                for (stitle, snip, href) in snippets.iter().skip(1).take(4) {
                    html.push_str(&format!(
                        "<a class=\"hibi-ai-source-card\" href=\"{}\" target=\"_blank\" rel=\"noopener noreferrer\"><div class=\"hibi-ai-source-title\">{}</div><div class=\"hibi-ai-source-snippet\">{}</div></a>",
                        escape_html(href),
                        escape_html(stitle),
                        escape_html(snip)
                    ));
                }
                html.push_str("</section>");
            }
            html.push_str("</article>");
            return Some(ModernDictOutput {
                html,
                source_url: top_url.clone(),
            });
        }
    }
    None
}

async fn lookup_free_dictionary_and_wiktionary(
    client: &reqwest::Client,
    word: &str,
    service_name: &str,
    to_lang_code: &str,
    resilience: &ResilienceContext,
) -> Option<ModernDictOutput> {
    let wiki_lang = normalize_wiki_lang(to_lang_code);
    let free_url = format!(
        "https://api.dictionaryapi.dev/api/v2/entries/en/{}",
        urlencoding::encode(&word.to_ascii_lowercase())
    );
    let en_wikt_url = format!(
        "https://en.wiktionary.org/api/rest_v1/page/definition/{}",
        urlencoding::encode(word)
    );
    let local_wikt_url = format!(
        "https://{wiki_lang}.wiktionary.org/w/api.php?action=query&prop=extracts&explaintext=1&exchars=1600&redirects=1&titles={}&format=json",
        urlencoding::encode(word)
    );

    let (free_opt, en_wikt_opt, local_wikt_opt) = tokio::join!(
        get_json(
            client,
            &free_url,
            resilience,
            "modern-dict:dictionaryapi",
            Some("modern-dict:dictionaryapi"),
        ),
        get_json(
            client,
            &en_wikt_url,
            resilience,
            "modern-dict:wiktionary",
            Some("wikimedia"),
        ),
        async {
            if wiki_lang != "en" {
                get_json(
                    client,
                    &local_wikt_url,
                    resilience,
                    "modern-dict:wiktionary",
                    Some("wikimedia"),
                )
                .await
            } else {
                None
            }
        }
    );

    let mut sections_html = String::new();
    let mut phonetic: Option<String> = None;
    let mut headword = word.to_string();
    let mut source_url = format!(
        "https://{wiki_lang}.wiktionary.org/wiki/{}",
        urlencoding::encode(word)
    );

    // 1. Local Wiktionary extract (target language native definitions)
    if let Some(pages) = local_wikt_opt
        .as_ref()
        .and_then(|v| v.pointer("/query/pages"))
        .and_then(Value::as_object)
    {
        for page in pages.values() {
            if page.get("missing").is_some() {
                continue;
            }
            if let Some(extract) = page.get("extract").and_then(Value::as_str) {
                let lines: Vec<&str> = extract
                    .lines()
                    .map(str::trim)
                    .filter(|l| l.len() >= 4 && !l.starts_with('='))
                    .take(6)
                    .collect();
                if !lines.is_empty() {
                    sections_html.push_str(&format!(
                        "<section class=\"hibi-dict-section\"><div class=\"hibi-dict-pos-row\"><span class=\"hibi-dict-pos\">Wiktionary</span><span class=\"hibi-dict-lang-tag\">{}</span></div><ol class=\"hibi-dict-list\">",
                        wiki_lang.to_ascii_uppercase()
                    ));
                    for line in lines {
                        sections_html.push_str(&format!(
                            "<li class=\"hibi-dict-item\"><p class=\"hibi-dict-def\">{}</p></li>",
                            escape_html(line)
                        ));
                    }
                    sections_html.push_str("</ol></section>");
                    if let Some(title) = page.get("title").and_then(Value::as_str) {
                        source_url = format!(
                            "https://{wiki_lang}.wiktionary.org/wiki/{}",
                            urlencoding::encode(title)
                        );
                    }
                    break;
                }
            }
        }
    }

    // 2. Free Dictionary API (rich English phonetics, POS, definitions, examples, synonyms)
    if let Some(arr) = free_opt.as_ref().and_then(Value::as_array) {
        if let Some(first) = arr.first() {
            if let Some(w) = first.get("word").and_then(Value::as_str) {
                headword = w.to_string();
            }
            phonetic = first
                .get("phonetic")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .or_else(|| {
                    first
                        .get("phonetics")
                        .and_then(Value::as_array)
                        .and_then(|phs| {
                            phs.iter().find_map(|p| {
                                p.get("text")
                                    .and_then(Value::as_str)
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                    .map(String::from)
                            })
                        })
                });
            if let Some(u) = first
                .get("sourceUrls")
                .and_then(Value::as_array)
                .and_then(|u| u.first())
                .and_then(Value::as_str)
            {
                source_url = u.to_string();
            }
            for entry in arr.iter().take(2) {
                if let Some(meanings) = entry.get("meanings").and_then(Value::as_array) {
                    for m in meanings {
                        let pos = m
                            .get("partOfSpeech")
                            .and_then(Value::as_str)
                            .unwrap_or("definition");
                        let Some(defs) = m.get("definitions").and_then(Value::as_array) else {
                            continue;
                        };
                        if defs.is_empty() {
                            continue;
                        }
                        sections_html.push_str(&format!(
                            "<section class=\"hibi-dict-section\"><div class=\"hibi-dict-pos-row\"><span class=\"hibi-dict-pos\">{}</span><span class=\"hibi-dict-lang-tag\">EN</span></div><ol class=\"hibi-dict-list\">",
                            escape_html(pos)
                        ));
                        for d in defs.iter().take(5) {
                            let def_text = d
                                .get("definition")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .trim();
                            if def_text.is_empty() {
                                continue;
                            }
                            sections_html.push_str(&format!(
                                "<li class=\"hibi-dict-item\"><p class=\"hibi-dict-def\">{}</p>",
                                escape_html(def_text)
                            ));
                            if let Some(ex) = d
                                .get("example")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                            {
                                sections_html.push_str(&format!(
                                    "<p class=\"hibi-dict-example\">“{}”</p>",
                                    escape_html(ex)
                                ));
                            }
                            sections_html.push_str("</li>");
                        }
                        sections_html.push_str("</ol></section>");
                    }
                }
            }
        }
    } else if let Some(obj) = en_wikt_opt.as_ref().and_then(Value::as_object) {
        // 3. en.wiktionary REST fallback (covers English + loanwords like saudade/komorebi)
        for (lang_key, val) in obj.iter().take(3) {
            let Some(secs) = val.as_array() else { continue };
            for sec in secs.iter().take(3) {
                let pos = sec
                    .get("partOfSpeech")
                    .and_then(Value::as_str)
                    .unwrap_or("definition");
                let lang_lbl = sec
                    .get("language")
                    .and_then(Value::as_str)
                    .unwrap_or(lang_key);
                let Some(defs) = sec.get("definitions").and_then(Value::as_array) else {
                    continue;
                };
                let cleaned_defs: Vec<String> = defs
                    .iter()
                    .take(5)
                    .filter_map(|d| {
                        let raw = d.get("definition")?.as_str()?;
                        let text = strip_html_to_text(raw);
                        if text.is_empty() { None } else { Some(text) }
                    })
                    .collect();
                if cleaned_defs.is_empty() {
                    continue;
                }
                sections_html.push_str(&format!(
                    "<section class=\"hibi-dict-section\"><div class=\"hibi-dict-pos-row\"><span class=\"hibi-dict-pos\">{}</span><span class=\"hibi-dict-lang-tag\">{}</span></div><ol class=\"hibi-dict-list\">",
                    escape_html(pos),
                    escape_html(lang_lbl)
                ));
                for def_text in cleaned_defs {
                    sections_html.push_str(&format!(
                        "<li class=\"hibi-dict-item\"><p class=\"hibi-dict-def\">{}</p></li>",
                        escape_html(&def_text)
                    ));
                }
                sections_html.push_str("</ol></section>");
            }
        }
        if !sections_html.is_empty() {
            source_url = format!(
                "https://en.wiktionary.org/wiki/{}",
                urlencoding::encode(word)
            );
        }
    }

    if sections_html.is_empty() {
        return None;
    }

    let mut html = String::from("<article class=\"hibi-dict-article\">");
    html.push_str(&render_header(
        &headword,
        phonetic.as_deref(),
        &format!("{service_name} · Live Dictionary"),
    ));
    html.push_str(&sections_html);
    html.push_str("</article>");

    Some(ModernDictOutput { html, source_url })
}

pub async fn run_modern_dictionary_lookup(
    service_id: i32,
    service_name: &str,
    word: &str,
    to_lang_code: &str,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
    health: &Arc<SystemHealthManager>,
) -> Option<ModernDictOutput> {
    let clean = word.trim();
    if clean.is_empty() {
        return None;
    }
    let client = build_http_client_for_internet(internet, proxy, None).ok()?;
    let resilience = ResilienceContext::from_internet(internet, Arc::clone(health));

    if service_id == 24 || service_name.to_ascii_lowercase().contains("urban") {
        if let Some(res) = lookup_urban(&client, clean, &resilience).await {
            return Some(res);
        }
    }

    if service_id == 14 || service_name.to_ascii_lowercase().contains("wikipedia") {
        if let Some(res) =
            lookup_wikipedia(&client, clean, to_lang_code, "Wikipedia", &resilience).await
        {
            return Some(res);
        }
    }

    if service_id == 10 || service_name.to_ascii_lowercase().contains("google search") {
        if let Some(res) = lookup_wikipedia(
            &client,
            clean,
            to_lang_code,
            &format!("{service_name} · Reference"),
            &resilience,
        )
        .await
        {
            return Some(res);
        }
    }

    if let Some(res) = lookup_free_dictionary_and_wiktionary(
        &client,
        clean,
        service_name,
        to_lang_code,
        &resilience,
    )
    .await
    {
        return Some(res);
    }

    lookup_wikipedia(&client, clean, to_lang_code, service_name, &resilience).await
}
