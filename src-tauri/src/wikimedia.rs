use crate::config::{InternetOptions, ProxyOptions};
use crate::resilience::{
    execute_resilient_request, ResilienceContext, ResiliencePolicyConfig,
};
use crate::system_health::SystemHealthManager;
use crate::token_fetcher::build_http_client_for_url_with_fallback;
use crate::updater::APP_VERSION;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const WIKIMEDIA_API_ENDPOINT: &str = "https://commons.wikimedia.org/w/api.php";
const WIKIMEDIA_DEFAULT_PAGE_SIZE: usize = 24;
const WIKIMEDIA_MAX_PAGE_SIZE: usize = 48;
const WIKIMEDIA_MAX_OFFSET: usize = 1000;
const WIKIMEDIA_MAX_QUERY_LENGTH: usize = 200;
const WIKIMEDIA_CACHE_TTL: Duration = Duration::from_secs(5 * 60);
const WIKIMEDIA_CACHE_MAX_ENTRIES: usize = 64;

const ALLOWED_MEDIA_HOSTS: &[&str] = &[
    "upload.wikimedia.org",
    "thumb.wikimedia.org",
    "commons.wikimedia.org",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WikimediaImageItemDto {
    pub page_id: i64,
    pub index: i64,
    pub page_title: String,
    pub title: String,
    pub description: String,
    pub author: String,
    pub author_url: Option<String>,
    pub attribution_html_stripped: Option<String>,
    pub attribution_text: String,
    pub attribution_required: bool,
    pub license_short_name: String,
    pub license_url: Option<String>,
    pub usage_terms: String,
    pub commons_url: String,
    pub image_url: String,
    pub thumb_url: String,
    pub viewer_url: String,
    pub width: u64,
    pub height: u64,
    pub thumb_width: u64,
    pub thumb_height: u64,
    pub size_bytes: u64,
    pub mime: String,
    pub media_type: String,
    pub kind: String,
    pub is_vector_or_transparent: bool,
    pub date_original: Option<String>,
    pub categories: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WikimediaPaginationDto {
    pub page: usize,
    pub page_size: usize,
    pub offset: usize,
    pub next_offset: Option<usize>,
    pub has_prev_page: bool,
    pub has_next_page: bool,
    pub total_hits: Option<usize>,
    pub total_pages: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WikimediaSearchResponseDto {
    pub query: String,
    pub effective_search: String,
    pub filter: String,
    pub sort: String,
    pub items: Vec<WikimediaImageItemDto>,
    pub pagination: WikimediaPaginationDto,
    pub cached: bool,
    pub elapsed_ms: f64,
}

struct CacheEntry {
    key: String,
    expires_at: Instant,
    data: WikimediaSearchResponseDto,
}

#[derive(Default)]
pub struct WikimediaCache {
    entries: Mutex<VecDeque<CacheEntry>>,
}

impl WikimediaCache {
    pub fn new() -> Self {
        Self {
            entries: Mutex::new(VecDeque::new()),
        }
    }

    fn get(&self, key: &str) -> Option<WikimediaSearchResponseDto> {
        let mut guard = self.entries.lock().ok()?;
        let now = Instant::now();
        let pos = guard.iter().position(|e| e.key == key)?;
        if guard[pos].expires_at <= now {
            guard.remove(pos);
            return None;
        }
        let entry = guard.remove(pos)?;
        let data = entry.data.clone();
        guard.push_back(entry);
        Some(data)
    }

    fn set(&self, key: String, data: WikimediaSearchResponseDto) {
        let Ok(mut guard) = self.entries.lock() else {
            return;
        };
        if let Some(pos) = guard.iter().position(|e| e.key == key) {
            guard.remove(pos);
        }
        while guard.len() >= WIKIMEDIA_CACHE_MAX_ENTRIES {
            guard.pop_front();
        }
        guard.push_back(CacheEntry {
            key,
            expires_at: Instant::now() + WIKIMEDIA_CACHE_TTL,
            data,
        });
    }
}

pub fn normalize_media_filter(raw: Option<&str>) -> &'static str {
    match raw.unwrap_or("all") {
        "photos" => "photos",
        "diagrams" => "diagrams",
        _ => "all",
    }
}

pub fn normalize_sort_mode(raw: Option<&str>) -> &'static str {
    match raw.unwrap_or("relevance") {
        "newest" => "newest",
        _ => "relevance",
    }
}

pub fn sanitize_external_https_url(raw: &str, allowed_hosts: Option<&[&str]>) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let normalized = if trimmed.starts_with("//") {
        format!("https:{trimmed}")
    } else {
        trimmed.to_string()
    };
    let mut parsed = reqwest::Url::parse(&normalized).ok()?;
    match parsed.scheme() {
        "https" => {}
        "http" => {
            let _ = parsed.set_scheme("https");
        }
        _ => return None,
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    if let Some(allow) = allowed_hosts {
        if !allow.iter().any(|h| *h == host) {
            return None;
        }
    }
    Some(parsed.to_string())
}

fn decode_basic_entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '&' {
            if let Some(rel_semi) = chars[i + 1..].iter().take(12).position(|&c| c == ';') {
                let entity: String = chars[i + 1..i + 1 + rel_semi].iter().collect();
                let decoded = if let Some(hex) = entity.strip_prefix("#x").or_else(|| entity.strip_prefix("#X")) {
                    u32::from_str_radix(hex, 16)
                        .ok()
                        .and_then(char::from_u32)
                        .map(|c| c.to_string())
                } else if let Some(dec) = entity.strip_prefix('#') {
                    dec.parse::<u32>()
                        .ok()
                        .and_then(char::from_u32)
                        .map(|c| c.to_string())
                } else {
                    match entity.to_ascii_lowercase().as_str() {
                        "amp" => Some("&".to_string()),
                        "lt" => Some("<".to_string()),
                        "gt" => Some(">".to_string()),
                        "quot" => Some("\"".to_string()),
                        "apos" => Some("'".to_string()),
                        "nbsp" => Some(" ".to_string()),
                        "ndash" => Some("–".to_string()),
                        "mdash" => Some("—".to_string()),
                        "copy" => Some("©".to_string()),
                        "reg" => Some("®".to_string()),
                        "trade" => Some("™".to_string()),
                        "hellip" => Some("…".to_string()),
                        "times" => Some("×".to_string()),
                        _ => None,
                    }
                };
                if let Some(rep) = decoded {
                    out.push_str(&rep);
                    i += rel_semi + 2;
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

pub fn strip_html_to_plain_text(raw: &str) -> String {
    if raw.is_empty() {
        return String::new();
    }
    let lower = raw.to_ascii_lowercase();
    let mut cleaned = String::with_capacity(raw.len());
    let bytes = raw.as_bytes();
    let lower_bytes = lower.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            // Skip entire <script>...</script> and <style>...</style> blocks
            if lower_bytes[i..].starts_with(b"<script") {
                if let Some(end_rel) = lower[i..].find("</script>") {
                    cleaned.push(' ');
                    i += end_rel + 9;
                    continue;
                }
            }
            if lower_bytes[i..].starts_with(b"<style") {
                if let Some(end_rel) = lower[i..].find("</style>") {
                    cleaned.push(' ');
                    i += end_rel + 8;
                    continue;
                }
            }
            if let Some(end_rel) = raw[i..].find('>') {
                let tag = &lower[i + 1..i + end_rel];
                if tag.starts_with("br")
                    || tag.starts_with("/p")
                    || tag.starts_with("/div")
                    || tag.starts_with("/li")
                    || tag.starts_with("/tr")
                {
                    cleaned.push(' ');
                }
                i += end_rel + 1;
                continue;
            }
        }
        let ch = raw[i..].chars().next().unwrap_or(' ');
        cleaned.push(ch);
        i += ch.len_utf8();
    }

    let decoded = decode_basic_entities(&cleaned);
    decoded
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn extract_first_safe_href(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let idx = lower.find("href=")?;
    let rest = html[idx + 5..].trim_start();
    let (quote, after) = if let Some(r) = rest.strip_prefix('"') {
        ('"', r)
    } else if let Some(r) = rest.strip_prefix('\'') {
        ('\'', r)
    } else {
        return None;
    };
    let end = after.find(quote)?;
    let decoded = decode_basic_entities(&after[..end]);
    sanitize_external_https_url(&decoded, None)
}

fn clean_commons_title(page_title: &str, object_name: &str) -> String {
    let obj = strip_html_to_plain_text(object_name);
    let obj_len = obj.chars().count();
    if obj_len >= 2 && obj_len <= 180 {
        return obj;
    }
    let without_prefix = page_title
        .strip_prefix("File:")
        .or_else(|| page_title.strip_prefix("file:"))
        .unwrap_or(page_title)
        .replace('_', " ");
    let trimmed = without_prefix.trim();
    let lower = trimmed.to_ascii_lowercase();
    for ext in [".jpeg", ".jpg", ".png", ".svg", ".webp", ".gif", ".tiff", ".tif", ".bmp"] {
        if lower.ends_with(ext) && trimmed.len() > ext.len() {
            return trimmed[..trimmed.len() - ext.len()].trim().to_string();
        }
    }
    if trimmed.is_empty() {
        "Untitled".to_string()
    } else {
        trimmed.to_string()
    }
}

fn has_diagram_signal(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    const KEYWORDS: &[&str] = &[
        "diagram",
        "schematic",
        "flowchart",
        "chart",
        "graph",
        "map",
        "anatomy",
        "anatomical",
        "cross-section",
        "cross section",
        "structure",
        "cycle",
        "vector",
        "infographic",
        "illustration",
        "blueprint",
        "circuit",
        "topology",
        "architecture",
        "timeline",
        "esquema",
        "diagrama",
        "gráfico",
        "grafico",
        "mapa",
        "anatomia",
        "ilustração",
        "ilustracao",
        "organograma",
    ];
    KEYWORDS.iter().any(|k| lower.contains(k))
}

fn has_photo_signal(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    const KEYWORDS: &[&str] = &[
        "photograph",
        "photo",
        "taken with",
        "camera",
        "dslr",
        "landscape",
        "portrait",
        "wildlife",
        "street photography",
        "aerial",
    ];
    KEYWORDS.iter().any(|k| lower.contains(k))
}

fn classify_media_kind(
    mime: &str,
    media_type: &str,
    title: &str,
    categories: &[String],
    description: &str,
) -> &'static str {
    let mime_l = mime.to_ascii_lowercase();
    if mime_l == "image/svg+xml" || media_type.eq_ignore_ascii_case("DRAWING") {
        return "diagram";
    }
    let cat_blob = categories.join(" ");
    if has_diagram_signal(title) || has_diagram_signal(&cat_blob) {
        if mime_l == "image/png" || mime_l == "image/gif" || !has_photo_signal(&cat_blob) {
            return "diagram";
        }
    }
    if mime_l == "image/png" && has_diagram_signal(description) {
        return "diagram";
    }
    "photo"
}

fn build_viewer_url(thumb_url: &str, image_url: &str, mime: &str, width: u64) -> String {
    let is_svg = mime.eq_ignore_ascii_case("image/svg+xml");
    if thumb_url.contains("/thumb/") {
        if let Some(last_slash) = thumb_url.rfind('/') {
            let tail = &thumb_url[last_slash + 1..];
            if let Some(px_idx) = tail.find("px-") {
                if !tail[..px_idx].is_empty() && tail[..px_idx].chars().all(|c| c.is_ascii_digit()) {
                    let upgraded = format!("{}/1280px-{}", &thumb_url[..last_slash], &tail[px_idx + 3..]);
                    if upgraded != thumb_url && (is_svg || width > 1280) {
                        return upgraded;
                    }
                }
            }
        }
    }
    if is_svg {
        thumb_url.to_string()
    } else {
        image_url.to_string()
    }
}

fn read_ext_meta(ext: Option<&serde_json::Map<String, Value>>, key: &str) -> String {
    let Some(map) = ext else {
        return String::new();
    };
    let Some(val) = map.get(key).and_then(|v| v.get("value")) else {
        return String::new();
    };
    if let Some(s) = val.as_str() {
        s.to_string()
    } else if let Some(n) = val.as_i64() {
        n.to_string()
    } else if let Some(b) = val.as_bool() {
        b.to_string()
    } else {
        String::new()
    }
}

pub fn build_wikimedia_search_query(raw_query: &str, filter: &str) -> String {
    let sanitized: String = raw_query
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(WIKIMEDIA_MAX_QUERY_LENGTH)
        .collect();
    if sanitized.is_empty() {
        return String::new();
    }
    match filter {
        "photos" => format!("filetype:bitmap -filemime:image/svg+xml {sanitized}"),
        "diagrams" => format!("filetype:drawing {sanitized}"),
        _ => format!("filetype:bitmap|drawing {sanitized}"),
    }
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    s.chars().take(max_chars).collect()
}

#[allow(clippy::too_many_arguments)]
pub async fn search_wikimedia_commons(
    cache: &WikimediaCache,
    query: &str,
    filter: Option<&str>,
    sort: Option<&str>,
    offset: Option<usize>,
    limit: Option<usize>,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<WikimediaSearchResponseDto, String> {
    let clean_query = query.trim();
    if clean_query.is_empty() {
        return Err("Informe um termo para pesquisar no Wikimedia Commons.".to_string());
    }
    let started = Instant::now();
    let norm_filter = normalize_media_filter(filter);
    let norm_sort = normalize_sort_mode(sort);
    let safe_offset = offset.unwrap_or(0).min(WIKIMEDIA_MAX_OFFSET);
    let safe_limit = limit
        .unwrap_or(WIKIMEDIA_DEFAULT_PAGE_SIZE)
        .clamp(1, WIKIMEDIA_MAX_PAGE_SIZE);

    let effective_search = build_wikimedia_search_query(clean_query, norm_filter);
    let cache_key = format!("{effective_search}|{norm_sort}|{safe_offset}|{safe_limit}");

    if let Some(mut cached) = cache.get(&cache_key) {
        cached.cached = true;
        cached.elapsed_ms = (started.elapsed().as_secs_f64() * 10000.0).round() / 10.0;
        return Ok(cached);
    }

    let gsrsort = if norm_sort == "newest" {
        "create_timestamp_desc"
    } else {
        "relevance"
    };
    let api_url = format!(
        "{WIKIMEDIA_API_ENDPOINT}?action=query&format=json&formatversion=2&generator=search&gsrnamespace=6&gsrsearch={}&gsrlimit={safe_limit}&gsroffset={safe_offset}&gsrsort={gsrsort}&list=search&srnamespace=6&srsearch={}&srlimit=1&srinfo=totalhits&prop=imageinfo&iiprop={}&iiurlwidth=640",
        urlencoding::encode(&effective_search),
        urlencoding::encode(&effective_search),
        urlencoding::encode("url|size|mime|extmetadata|mediatype|timestamp")
    );

    let fallback_timeout = internet.timeout.max(12_000);
    let (client, _) = build_http_client_for_url_with_fallback(
        &api_url,
        internet,
        proxy,
        fallback_timeout,
    )
    .map_err(|e| e.to_string())?;
    let resilience = ResilienceContext {
        policy: ResiliencePolicyConfig::from_internet_options(internet)
            .with_fallback_timeout(fallback_timeout),
        health: Arc::clone(health),
    };
    let ua = format!(
        "HibiTranslator/{APP_VERSION} (https://github.com/hibi-translator/hibi; Wikimedia Commons Visual Search)"
    );
    let req = client
        .get(&api_url)
        .header("Accept", "application/json")
        .header("User-Agent", &ua)
        .header("Api-User-Agent", &ua);
    let resp = execute_resilient_request(
        &client,
        req,
        &resilience,
        "wikimedia:commons",
        Some("wikimedia"),
    )
    .await
    .map_err(|e| format!("Failed to query Wikimedia Commons: {e}"))?;

    let status = resp.status;
    if status == 429 {
        return Err(
            "Wikimedia Commons reached a temporary request limit. Wait a few seconds and try again."
                .to_string(),
        );
    }
    if !resp.is_success() {
        return Err(format!(
            "Wikimedia Commons responded with status {status}. Try again shortly."
        ));
    }

    let root: Value = serde_json::from_slice(&resp.bytes)
        .map_err(|e| format!("Invalid JSON response from Wikimedia Commons: {e}"))?;

    let query_obj = root.get("query").and_then(|v| v.as_object());
    let pages = query_obj
        .and_then(|q| q.get("pages"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let total_hits = query_obj
        .and_then(|q| q.get("searchinfo"))
        .and_then(|s| s.get("totalhits"))
        .and_then(|v| v.as_u64())
        .map(|n| n as usize);
    let next_offset_raw = root
        .get("continue")
        .and_then(|c| c.get("gsroffset"))
        .and_then(|v| v.as_u64())
        .map(|n| n as usize);

    let mut items: Vec<WikimediaImageItemDto> = Vec::new();
    for page in pages {
        let page_id = page.get("pageid").and_then(|v| v.as_i64()).unwrap_or(0);
        let page_title = page
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let index = page
            .get("index")
            .and_then(|v| v.as_i64())
            .unwrap_or(999_999);
        let Some(info) = page
            .get("imageinfo")
            .and_then(|v| v.as_array())
            .and_then(|arr| arr.first())
            .and_then(|v| v.as_object())
        else {
            continue;
        };

        let mime = info
            .get("mime")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if !mime.to_ascii_lowercase().starts_with("image/") {
            continue;
        }
        let media_type = info
            .get("mediatype")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        let Some(image_url) = info
            .get("url")
            .and_then(|v| v.as_str())
            .and_then(|u| sanitize_external_https_url(u, Some(ALLOWED_MEDIA_HOSTS)))
        else {
            continue;
        };
        let thumb_url = info
            .get("thumburl")
            .and_then(|v| v.as_str())
            .and_then(|u| sanitize_external_https_url(u, Some(ALLOWED_MEDIA_HOSTS)))
            .unwrap_or_else(|| image_url.clone());
        let commons_url = info
            .get("descriptionurl")
            .and_then(|v| v.as_str())
            .and_then(|u| sanitize_external_https_url(u, Some(ALLOWED_MEDIA_HOSTS)))
            .unwrap_or_else(|| {
                format!(
                    "https://commons.wikimedia.org/wiki/{}",
                    urlencoding::encode(&page_title.replace(' ', "_"))
                )
            });

        let ext = info.get("extmetadata").and_then(|v| v.as_object());
        let raw_obj_name = read_ext_meta(ext, "ObjectName");
        let raw_desc = read_ext_meta(ext, "ImageDescription");
        let raw_artist = read_ext_meta(ext, "Artist");
        let raw_attribution = read_ext_meta(ext, "Attribution");
        let raw_credit = read_ext_meta(ext, "Credit");
        let raw_lic_short = read_ext_meta(ext, "LicenseShortName");
        let raw_lic_url = read_ext_meta(ext, "LicenseUrl");
        let raw_usage = read_ext_meta(ext, "UsageTerms");
        let raw_attr_req = read_ext_meta(ext, "AttributionRequired");
        let raw_cats = read_ext_meta(ext, "Categories");
        let raw_date = {
            let d = read_ext_meta(ext, "DateTimeOriginal");
            if d.is_empty() {
                info.get("timestamp")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string()
            } else {
                d
            }
        };

        let title = clean_commons_title(&page_title, &raw_obj_name);
        let description = truncate_chars(&strip_html_to_plain_text(&raw_desc), 420);
        let author = {
            let a = strip_html_to_plain_text(&raw_artist);
            if !a.is_empty() {
                a
            } else {
                let c = strip_html_to_plain_text(&raw_credit);
                if !c.is_empty() {
                    c
                } else {
                    "Author not listed".to_string()
                }
            }
        };
        let author_url = extract_first_safe_href(&raw_artist);
        let attr_stripped = {
            let s = strip_html_to_plain_text(&raw_attribution);
            if s.is_empty() {
                None
            } else {
                Some(s)
            }
        };
        let license_short_name = {
            let s = strip_html_to_plain_text(&raw_lic_short);
            if !s.is_empty() {
                s
            } else {
                let u = strip_html_to_plain_text(&raw_usage);
                if !u.is_empty() {
                    u
                } else {
                    "Free license (Wikimedia Commons)".to_string()
                }
            }
        };
        let license_url = sanitize_external_https_url(&raw_lic_url, None);
        let usage_terms = {
            let u = strip_html_to_plain_text(&raw_usage);
            if u.is_empty() {
                license_short_name.clone()
            } else {
                u
            }
        };
        let lic_lower = license_short_name.to_ascii_lowercase();
        let attribution_required = !raw_attr_req.eq_ignore_ascii_case("false")
            && !lic_lower.starts_with("public domain")
            && !lic_lower.starts_with("pd")
            && !lic_lower.starts_with("cc0");

        let categories: Vec<String> = raw_cats
            .split('|')
            .map(str::trim)
            .filter(|c| !c.is_empty())
            .take(12)
            .map(str::to_string)
            .collect();

        let width = info.get("width").and_then(|v| v.as_u64()).unwrap_or(0);
        let height = info.get("height").and_then(|v| v.as_u64()).unwrap_or(0);
        let thumb_width = info
            .get("thumbwidth")
            .and_then(|v| v.as_u64())
            .filter(|&n| n > 0)
            .unwrap_or(width);
        let thumb_height = info
            .get("thumbheight")
            .and_then(|v| v.as_u64())
            .filter(|&n| n > 0)
            .unwrap_or(height);
        let size_bytes = info.get("size").and_then(|v| v.as_u64()).unwrap_or(0);

        let kind = classify_media_kind(&mime, &media_type, &title, &categories, &description);
        let is_vector = mime.eq_ignore_ascii_case("image/svg+xml");
        let viewer_url = build_viewer_url(&thumb_url, &image_url, &mime, width);
        let date_original = if raw_date.is_empty() {
            None
        } else {
            Some(truncate_chars(&strip_html_to_plain_text(&raw_date), 32))
        };

        let attribution_text = if let Some(ref stripped) = attr_stripped {
            format!("{stripped} ({license_short_name}) — via Wikimedia Commons ({commons_url})")
        } else {
            let author_part = if !author.is_empty() && author != "Desconhecido" {
                format!(" por {author}")
            } else {
                String::new()
            };
            format!("\"{title}\"{author_part}, {license_short_name} — via Wikimedia Commons ({commons_url})")
        };

        items.push(WikimediaImageItemDto {
            page_id,
            index,
            page_title,
            title,
            description,
            author,
            author_url,
            attribution_html_stripped: attr_stripped,
            attribution_text,
            attribution_required,
            license_short_name,
            license_url,
            usage_terms,
            commons_url,
            image_url,
            thumb_url,
            viewer_url,
            width,
            height,
            thumb_width,
            thumb_height,
            size_bytes,
            mime,
            media_type,
            kind: kind.to_string(),
            is_vector_or_transparent: is_vector,
            date_original,
            categories,
        });
    }

    items.sort_by_key(|it| it.index);
    if norm_filter == "photos" {
        items.retain(|it| !it.mime.eq_ignore_ascii_case("image/svg+xml"));
    }

    let page = (safe_offset / safe_limit) + 1;
    let total_pages = total_hits.map(|hits| {
        let capped = hits.min(WIKIMEDIA_MAX_OFFSET + safe_limit);
        ((capped + safe_limit - 1) / safe_limit).max(1)
    });
    let has_next_page = next_offset_raw
        .map(|n| n <= WIKIMEDIA_MAX_OFFSET && !items.is_empty())
        .unwrap_or(false);

    let result = WikimediaSearchResponseDto {
        query: clean_query.to_string(),
        effective_search,
        filter: norm_filter.to_string(),
        sort: norm_sort.to_string(),
        items,
        pagination: WikimediaPaginationDto {
            page,
            page_size: safe_limit,
            offset: safe_offset,
            next_offset: if has_next_page { next_offset_raw } else { None },
            has_prev_page: safe_offset > 0,
            has_next_page,
            total_hits,
            total_pages,
        },
        cached: false,
        elapsed_ms: (started.elapsed().as_secs_f64() * 10000.0).round() / 10.0,
    };

    cache.set(cache_key, result.clone());
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_script_and_html_safely() {
        let dirty = "<p>Hello <script>alert(1)</script><b>World</b> &amp; Co.</p>";
        assert_eq!(strip_html_to_plain_text(dirty), "Hello World & Co.");
    }

    #[test]
    fn enforces_https_and_host_allowlist() {
        assert!(sanitize_external_https_url("javascript:alert(1)", None).is_none());
        assert_eq!(
            sanitize_external_https_url("//upload.wikimedia.org/a.jpg", Some(ALLOWED_MEDIA_HOSTS))
                .as_deref(),
            Some("https://upload.wikimedia.org/a.jpg")
        );
        assert!(sanitize_external_https_url("https://evil.example/a.jpg", Some(ALLOWED_MEDIA_HOSTS)).is_none());
    }
}
