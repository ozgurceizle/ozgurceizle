use std::collections::HashSet;
use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD_NO_PAD;
use base64::Engine;
use cbc::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
use md5::{Digest, Md5};
use once_cell::sync::Lazy;
use regex::{Captures, Regex};
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT_LANGUAGE, ORIGIN, REFERER};
use scraper::ElementRef;
use serde_json::Value;
use url::Url;

use crate::models::{StreamResult, StreamVariant, SubtitleTrack};

// Providers often collapse errors into None or an empty list. Capture the
// cause before that conversion, keeping domain rewriting in sites::SendSite.
pub(crate) trait ProviderRequest {
    fn send_site(self) -> impl Future<Output = reqwest::Result<reqwest::Response>> + Send;
}

impl ProviderRequest for reqwest::RequestBuilder {
    async fn send_site(self) -> reqwest::Result<reqwest::Response> {
        let response = crate::sites::SendSite::send_site(self)
            .await
            .inspect_err(record_error)?;
        record_status(response.status().as_u16());
        Ok(response)
    }
}

// Only use for endpoints expecting JSON, not speculative parsing of HTML fragments.
pub(crate) fn parse_json(raw: &str) -> serde_json::Result<Value> {
    serde_json::from_str(raw).inspect_err(|_| crate::health::mark_error())
}

pub(crate) fn record_error(error: &reqwest::Error) {
    if error.is_timeout() || error.is_connect() || error.is_body() {
        crate::health::mark_transient();
    } else {
        crate::health::mark_error();
    }
}

fn record_status(status: u16) {
    match status {
        408 | 500 | 502..=504 => crate::health::mark_transient(),
        400..=599 => crate::health::mark_error(),
        _ => {}
    }
}

type Aes256CbcDec = cbc::Decryptor<aes::Aes256>;

/// The browser this client claims to be. The hidden Cloudflare WebView window
/// uses the same User-Agent string for consistency.
pub const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/// One jar for both clients: a cookie a page request sets must go out with
/// the stream requests that follow it.
static COOKIES: Lazy<std::sync::Arc<ScopedCookies>> = Lazy::new(Default::default);

/// Shared transport settings for pages, redirects and streams. Idle connections are
/// closed after a short while: every kept one holds TLS buffers, and a
/// session touches dozens of hosts.
fn client_builder() -> reqwest::ClientBuilder {
    let mut headers = HeaderMap::new();
    headers.insert(
        ACCEPT_LANGUAGE,
        HeaderValue::from_static("tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7"),
    );

    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .default_headers(headers)
        .connect_timeout(Duration::from_secs(8))
        .gzip(true)
        .brotli(true)
        .deflate(true)
        .redirect(reqwest::redirect::Policy::limited(8))
        .pool_max_idle_per_host(8)
        .pool_idle_timeout(Duration::from_secs(45))
        .dns_resolver(std::sync::Arc::new(crate::dns::DohResolver))
        .cookie_provider(std::sync::Arc::clone(&COOKIES))
}

fn page_builder() -> reqwest::ClientBuilder {
    client_builder()
        .connect_timeout(Duration::from_secs(4))
        .read_timeout(Duration::from_secs(7))
        .timeout(Duration::from_secs(15))
}

// Anizm needs the Location header. Redirect policy is fixed per pool.
pub(crate) static NO_REDIRECT_CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    page_builder()
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("failed to build no-redirect client")
});

static HTTP_CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    page_builder()
        .build()
        .expect("failed to build shared reqwest client")
});

/// How long a stream may send nothing before the request is given up.
const STREAM_IDLE_TIMEOUT: Duration = Duration::from_secs(20);

/// For video the proxy passes on. The page client's 15 s limit covers the
/// whole body, so it cut every file or segment that takes longer than that to
/// arrive (a film played as one MP4, a large segment on a slow line). Here only
/// silence is limited: the timer starts again with every piece that arrives.
static STREAM_CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    client_builder()
        .read_timeout(STREAM_IDLE_TIMEOUT)
        .build()
        .expect("failed to build stream reqwest client")
});

static FIREPLAYER_HASH_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(?:/video/|[?&]data=)([a-f0-9]{24,40})").unwrap());
static STATIC_ASSET_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)\.(?:jpe?g|png|webp|gif|svg|ico|vtt|srt|ass|css|js|woff2?|ttf)(?:$|\?)")
        .unwrap()
});
static AD_TRACKER_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)(?:doubleclick|googlesyndication|googletagmanager|facebook\.com|mc\.yandex)")
        .unwrap()
});

/// Sites whose cookies the shared client keeps. Everything else stays
/// cookieless, as before: a site's session cookie must not change what other
/// providers see.
///
/// TRAnimeİzle ties its stream handles (`/w/…`) to the `wid` cookie that
/// `/api/watch/{id}` sets, so the playlist requests (player proxy,
/// downloads, source checks) must send it back.
const COOKIE_SITES: &[&str] = &["tranimeizle.live", "sinemaizle.org"];

#[derive(Default)]
struct ScopedCookies {
    /// host → (name → value)
    jar: std::sync::Mutex<std::collections::HashMap<String, Vec<(String, String)>>>,
}

fn cookie_site(url: &Url) -> Option<&'static str> {
    let host = url.host_str()?.to_ascii_lowercase();
    COOKIE_SITES
        .iter()
        .copied()
        .find(|site| host == *site || host.ends_with(&format!(".{site}")))
}

impl reqwest::cookie::CookieStore for ScopedCookies {
    fn set_cookies(&self, headers: &mut dyn Iterator<Item = &HeaderValue>, url: &Url) {
        let Some(site) = cookie_site(url) else {
            return;
        };
        let Ok(mut jar) = self.jar.lock() else {
            return;
        };
        let cookies = jar.entry(site.to_string()).or_default();
        for header in headers {
            let Ok(raw) = header.to_str() else { continue };
            let pair = raw.split(';').next().unwrap_or_default();
            let Some((name, value)) = pair.split_once('=') else {
                continue;
            };
            let (name, value) = (name.trim().to_string(), value.trim().to_string());
            if name.is_empty() {
                continue;
            }
            cookies.retain(|(n, _)| *n != name);
            if !value.is_empty() {
                cookies.push((name, value));
            }
        }
    }

    fn cookies(&self, url: &Url) -> Option<HeaderValue> {
        let site = cookie_site(url)?;
        let jar = self.jar.lock().ok()?;
        let cookies = jar.get(site).filter(|c| !c.is_empty())?;
        let line = cookies
            .iter()
            .map(|(n, v)| format!("{n}={v}"))
            .collect::<Vec<_>>()
            .join("; ");
        HeaderValue::from_str(&line).ok()
    }
}

pub fn client() -> &'static reqwest::Client {
    &HTTP_CLIENT
}

/// The client for media bodies: no limit on the whole transfer, only on silence.
pub fn stream_client() -> &'static reqwest::Client {
    &STREAM_CLIENT
}

pub async fn get_html(url: &str, referer: Option<&str>) -> Option<String> {
    get_with_headers(url, &[], referer).await
}

pub async fn get_with_headers(
    url: &str,
    headers: &[(&str, &str)],
    referer: Option<&str>,
) -> Option<String> {
    let rewritten = crate::sites::rewrite(url);
    let ref_opt = referer
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    if crate::cloudflare::is_cf_webview_supported() && crate::cloudflare::is_cf_host(&rewritten) {
        return cf_text_fetch("GET", &rewritten, headers, None, ref_opt).await;
    }

    match reqwest_get_once(url, headers, referer).await? {
        Ok(text) => Some(text),
        Err(true) => {
            crate::cloudflare::register_cf_host(&rewritten);
            cf_text_fetch("GET", &rewritten, headers, None, ref_opt).await
        }
        Err(false) => None,
    }
}

pub async fn post_form(url: &str, form: &[(&str, &str)], referer: Option<&str>) -> Option<String> {
    post_form_with_headers(url, form, &[], referer).await
}

pub async fn post_form_with_headers(
    url: &str,
    form: &[(&str, &str)],
    headers: &[(&str, &str)],
    referer: Option<&str>,
) -> Option<String> {
    let rewritten = crate::sites::rewrite(url);
    let ref_opt = referer
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let encoded_form = encode_form_body(form);
    let mut cf_headers: Vec<(&str, &str)> = Vec::with_capacity(headers.len() + 2);
    cf_headers.push(("X-Requested-With", "XMLHttpRequest"));
    cf_headers.push((
        "Content-Type",
        "application/x-www-form-urlencoded; charset=UTF-8",
    ));
    cf_headers.extend_from_slice(headers);

    if crate::cloudflare::is_cf_webview_supported() && crate::cloudflare::is_cf_host(&rewritten) {
        return cf_text_fetch("POST", &rewritten, &cf_headers, Some(encoded_form), ref_opt).await;
    }

    match reqwest_post_form_once(url, form, headers, referer).await? {
        Ok(text) => Some(text),
        Err(true) => {
            crate::cloudflare::register_cf_host(&rewritten);
            cf_text_fetch("POST", &rewritten, &cf_headers, Some(encoded_form), ref_opt).await
        }
        Err(false) => None,
    }
}

pub async fn post_json(
    url: &str,
    json_body: &str,
    headers: &[(&str, &str)],
    referer: Option<&str>,
) -> Option<String> {
    let rewritten = crate::sites::rewrite(url);
    let ref_opt = referer
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let mut cf_headers: Vec<(&str, &str)> = Vec::with_capacity(headers.len() + 1);
    cf_headers.push(("Content-Type", "application/json"));
    cf_headers.extend_from_slice(headers);

    if crate::cloudflare::is_cf_webview_supported() && crate::cloudflare::is_cf_host(&rewritten) {
        return cf_text_fetch(
            "POST",
            &rewritten,
            &cf_headers,
            Some(json_body.to_string()),
            ref_opt,
        )
        .await;
    }

    match reqwest_post_json_once(url, json_body, headers, referer).await? {
        Ok(text) => Some(text),
        Err(true) => {
            crate::cloudflare::register_cf_host(&rewritten);
            cf_text_fetch(
                "POST",
                &rewritten,
                &cf_headers,
                Some(json_body.to_string()),
                ref_opt,
            )
            .await
        }
        Err(false) => None,
    }
}

fn encode_form_body(form: &[(&str, &str)]) -> String {
    let mut ser = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in form {
        ser.append_pair(k, v);
    }
    ser.finish()
}

async fn cf_text_fetch(
    method: &str,
    url: &str,
    headers: &[(&str, &str)],
    body: Option<String>,
    referer: Option<String>,
) -> Option<String> {
    let req = crate::cloudflare::FetchRequest {
        url: url.to_string(),
        method: method.to_string(),
        headers: headers
            .iter()
            .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
            .collect(),
        body,
        referer,
    };
    let Some(resp) = crate::cloudflare::fetch(req).await else {
        crate::health::mark_error();
        // Gizli tarayıcı penceresi olmayan platformda Cloudflare sitesi açılamaz.
        if !crate::cloudflare::is_cf_webview_supported() {
            crate::health::note_blocked();
        }
        return None;
    };
    if crate::cloudflare::is_challenge(resp.status, false, &resp.body) {
        // Gerçek tarayıcı motoru da geçemedi: etkileşimli doğrulama (health.rs dinlendirir).
        crate::health::note_blocked();
        return None;
    }
    if !(200..300).contains(&resp.status) {
        record_status(resp.status);
        return None;
    }
    Some(resp.body)
}

async fn inspect_reqwest_response(res: reqwest::Response) -> Result<String, bool> {
    let status = res.status();
    if status.is_success() {
        return res
            .text()
            .await
            .inspect_err(record_error)
            .map_err(|_| false);
    }
    let mitigated = res
        .headers()
        .get("cf-mitigated")
        .is_some_and(|v| v.as_bytes().eq_ignore_ascii_case(b"challenge"));
    let body = res.text().await.unwrap_or_default();
    Err(crate::cloudflare::is_challenge(
        status.as_u16(),
        mitigated,
        &body,
    ))
}

async fn reqwest_get_once(
    url: &str,
    headers: &[(&str, &str)],
    referer: Option<&str>,
) -> Option<Result<String, bool>> {
    let parsed = Url::parse(url).ok()?;
    let mut req = client().get(parsed);
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    if let Some(r) = referer.filter(|s| !s.trim().is_empty()) {
        if let Ok(hv) = HeaderValue::from_str(r) {
            req = req.header(REFERER, hv);
        }
    }
    let res = req.send_site().await.ok()?;
    Some(inspect_reqwest_response(res).await)
}

async fn reqwest_post_form_once(
    url: &str,
    form: &[(&str, &str)],
    headers: &[(&str, &str)],
    referer: Option<&str>,
) -> Option<Result<String, bool>> {
    let parsed = Url::parse(url).ok()?;
    let mut req = client()
        .post(parsed)
        .header("X-Requested-With", "XMLHttpRequest")
        .form(form);

    for (k, v) in headers {
        req = req.header(*k, *v);
    }

    if let Some(r) = referer.filter(|s| !s.trim().is_empty()) {
        if let Ok(hv) = HeaderValue::from_str(r) {
            req = req.header(REFERER, hv);
        }
        if let Ok(ref_url) = Url::parse(r) {
            let origin = ref_url.origin().ascii_serialization();
            if origin != "null" {
                if let Ok(ohv) = HeaderValue::from_str(&origin) {
                    req = req.header(ORIGIN, ohv);
                }
            }
        }
    }

    let res = req.send_site().await.ok()?;
    Some(inspect_reqwest_response(res).await)
}

async fn reqwest_post_json_once(
    url: &str,
    json_body: &str,
    headers: &[(&str, &str)],
    referer: Option<&str>,
) -> Option<Result<String, bool>> {
    let parsed = Url::parse(url).ok()?;
    let mut req = client()
        .post(parsed)
        .header("Content-Type", "application/json")
        .body(json_body.to_string());

    for (k, v) in headers {
        req = req.header(*k, *v);
    }

    if let Some(r) = referer.filter(|s| !s.trim().is_empty()) {
        if let Ok(hv) = HeaderValue::from_str(r) {
            req = req.header(REFERER, hv);
        }
        if let Ok(ref_url) = Url::parse(r) {
            let origin = ref_url.origin().ascii_serialization();
            if origin != "null" {
                if let Ok(ohv) = HeaderValue::from_str(&origin) {
                    req = req.header(ORIGIN, ohv);
                }
            }
        }
    }

    let res = req.send_site().await.ok()?;
    Some(inspect_reqwest_response(res).await)
}

pub fn decode_entities(raw: &str) -> String {
    html_escape::decode_html_entities(raw).into_owned()
}

pub fn absolute_url(raw: &str, base_url: &str) -> String {
    if raw.trim().is_empty() {
        return String::new();
    }
    let decoded = decode_entities(raw).trim().replace("\\/", "/");
    let lower = decoded.to_ascii_lowercase();
    if decoded.is_empty()
        || lower.starts_with("data:")
        || lower.starts_with("javascript:")
        || lower.starts_with("about:")
        || lower.starts_with("blob:")
        || lower.starts_with("mailto:")
        || decoded.starts_with('#')
    {
        return String::new();
    }
    if decoded.starts_with("//") {
        return format!("https:{decoded}");
    }
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return decoded;
    }
    match Url::parse(base_url).and_then(|b| b.join(&decoded)) {
        Ok(u) => u.into(),
        Err(_) => String::new(),
    }
}

pub fn clean_title(raw: &str) -> String {
    static RE_AFI: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"(?i)\s+(?:HD\s*)?(?:1080p\s*)?(?:Film\s*)?(?:Afişi|Afisi|izle).*$").unwrap()
    });
    static RE_FILMI: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\s+filmi\s+izle.*$").unwrap());
    static RE_DUB: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\s+Türkçe\s+Dublaj.*$").unwrap());
    static RE_ALT: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\s+Türkçe\s+Altyazılı.*$").unwrap());
    static RE_PIPE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?i)\s*[|–—]\s*(?:film|dizi)?\s*izle.*$").unwrap());
    static RE_WS: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());

    if raw.trim().is_empty() {
        return String::new();
    }
    let s = decode_entities(raw);
    let s = RE_AFI.replace(&s, "");
    let s = RE_FILMI.replace(&s, "");
    let s = RE_DUB.replace(&s, "");
    let s = RE_ALT.replace(&s, "");
    let s = RE_PIPE.replace(&s, "");
    RE_WS.replace_all(s.trim(), " ").trim().to_string()
}

pub fn extract_year(raw: &str) -> Option<String> {
    static RE_YEAR: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b(?:19|20)\d{2}\b").unwrap());
    RE_YEAR.find(raw).map(|m| m.as_str().to_string())
}

pub fn normalize_title(raw: &str) -> String {
    static RE_YEAR: Lazy<Regex> = Lazy::new(|| Regex::new(r"\(?\b(?:19|20)\d{2}\b\)?").unwrap());
    static RE_NON_ALNUM: Lazy<Regex> = Lazy::new(|| Regex::new(r"[^a-z0-9]+").unwrap());

    let decoded = decode_entities(raw);
    let without_year = RE_YEAR.replace_all(&decoded, " ");
    let mut folded = String::with_capacity(without_year.len());
    for ch in without_year.chars() {
        let mapped = match ch {
            'ı' | 'İ' | 'I' => 'i',
            'ğ' | 'Ğ' => 'g',
            'ü' | 'Ü' => 'u',
            'ş' | 'Ş' => 's',
            'ö' | 'Ö' => 'o',
            'ç' | 'Ç' => 'c',
            'â' | 'Â' | 'á' | 'à' | 'ä' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'î' | 'ï' | 'í' | 'ì' => 'i',
            'ô' | 'ó' | 'ò' => 'o',
            'û' | 'ú' | 'ù' => 'u',
            other => other.to_ascii_lowercase(),
        };
        folded.push(mapped);
    }

    let cleaned = RE_NON_ALNUM.replace_all(&folded, " ");
    cleaned
        .split_whitespace()
        .filter(|w| {
            !matches!(
                *w,
                "izle"
                    | "full"
                    | "hd"
                    | "film"
                    | "filmi"
                    | "dizi"
                    | "dizisi"
                    | "1080p"
                    | "720p"
                    | "4k"
                    | "the"
                    | "bir"
                    | "ve"
                    | "and"
                    | "turkce"
                    | "dublaj"
                    | "altyazili"
                    | "1"
            )
        })
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn get_image_src(el: &ElementRef<'_>, base_url: &str) -> String {
    let val = el.value();
    for attr in [
        "data-litespeed-src",
        "data-src",
        "data-lazy-src",
        "data-original",
        "src",
    ] {
        if let Some(raw) = val.attr(attr) {
            let trimmed = raw.trim();
            if !trimmed.is_empty() && !trimmed.to_ascii_lowercase().starts_with("data:") {
                let abs = absolute_url(trimmed, base_url);
                if !abs.is_empty() {
                    return abs;
                }
            }
        }
    }
    String::new()
}

pub fn is_turkish_label(label_or_lang: &str) -> bool {
    let s = label_or_lang.trim().to_lowercase();
    s == "tr" || s == "tur" || s.contains("türk") || s.contains("turk")
}

pub fn guess_language_code(label_or_lang: &str) -> String {
    let trimmed = label_or_lang.trim();
    if trimmed.is_empty() {
        return "tr".to_string();
    }
    let s = trimmed.to_lowercase().replace('\u{307}', "");
    if s == "tr" || s == "tur" || s.contains("türk") || s.contains("turk") {
        return "tr".to_string();
    }
    if s == "en" || s == "eng" || s.contains("ingil") || s.contains("engl") {
        return "en".to_string();
    }
    if s == "de"
        || s == "deu"
        || s == "ger"
        || s.contains("alman")
        || s.contains("deut")
        || s.contains("germ")
    {
        return "de".to_string();
    }
    if s == "fr" || s == "fra" || s == "fre" || s.contains("frans") || s.contains("fren") {
        return "fr".to_string();
    }
    if s == "es" || s == "spa" || s.contains("ispan") || s.contains("span") {
        return "es".to_string();
    }
    if s == "ar" || s == "ara" || s.contains("arap") || s.contains("arab") {
        return "ar".to_string();
    }
    if s == "ru" || s == "rus" || s.contains("rus") {
        return "ru".to_string();
    }
    if s == "it" || s == "ita" || s.contains("ital") {
        return "it".to_string();
    }
    if s.len() == 2 && s.chars().all(|c| c.is_ascii_alphabetic()) {
        return s;
    }
    "tr".to_string()
}

pub fn normalize_subtitles(tracks: Vec<SubtitleTrack>) -> Vec<SubtitleTrack> {
    let mut result: Vec<SubtitleTrack> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    for t in tracks {
        let file = t.file.trim().to_string();
        let lower = file.to_ascii_lowercase();
        if file.is_empty() || (!lower.starts_with("http://") && !lower.starts_with("https://")) {
            continue;
        }
        if !seen.insert(lower) {
            continue;
        }

        let label = if t.label.trim().is_empty() {
            "Türkçe".to_string()
        } else {
            decode_entities(t.label.trim()).trim().to_string()
        };
        // Some players tag every track "tr"; a label that clearly names another
        // language ("İngilizce") wins over that tag.
        let label_lang = guess_language_code(&label);
        let label_is_explicit = label_lang != "tr" || is_turkish_label(&label);
        let language = if t.language.trim().is_empty() || label_is_explicit {
            label_lang
        } else {
            guess_language_code(&t.language)
        };

        result.push(SubtitleTrack {
            file,
            label,
            language,
            default: false,
        });
    }

    // Exactly one default: a full Turkish track, then a forced Turkish one
    // (it only covers foreign-language lines), then the first track.
    let is_forced = |label: &str| {
        let l = label.to_lowercase();
        l.contains("zorunlu") || l.contains("forced")
    };
    let pick = result
        .iter()
        .position(|x| x.language == "tr" && !is_forced(&x.label))
        .or_else(|| result.iter().position(|x| x.language == "tr"))
        .or(if result.is_empty() { None } else { Some(0) });
    if let Some(i) = pick {
        result[i].default = true;
    }

    result.sort_by(|a, b| {
        b.default
            .cmp(&a.default)
            .then_with(|| (b.language == "tr").cmp(&(a.language == "tr")))
    });
    result
}

pub fn parse_playerjs_subtitles(html: &str, embed_url: &str) -> Vec<SubtitleTrack> {
    static RE_PLAYERJS: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"(?i)\bplayerjsSubtitle\s*=\s*["']([^"']+)["']"#).unwrap());
    static RE_PART: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"(?i)^\s*(?:\[([^\]]+)\])?\s*((?:https?:)?//\S+|/\S+\.(?:vtt|srt)(?:\?\S*)?)")
            .unwrap()
    });

    if html.is_empty() {
        return Vec::new();
    }
    let Some(caps) = RE_PLAYERJS.captures(html) else {
        return Vec::new();
    };
    let raw = &caps[1];
    let mut tracks = Vec::new();
    for part in raw.split(',').filter(|p| !p.trim().is_empty()) {
        if let Some(m) = RE_PART.captures(part.trim()) {
            let file = absolute_url(&m[2], embed_url);
            if file.is_empty() {
                continue;
            }
            let label = m
                .get(1)
                .map(|g| g.as_str().trim())
                .filter(|s| !s.is_empty())
                .unwrap_or("Türkçe")
                .to_string();
            let language = guess_language_code(&label);
            let default = language == "tr" || tracks.is_empty();
            tracks.push(SubtitleTrack {
                file,
                label,
                language,
                default,
            });
        }
    }
    normalize_subtitles(tracks)
}

pub fn parse_html_track_tags(html: &str, embed_url: &str) -> Vec<SubtitleTrack> {
    static RE_TAG: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)<track\b[^>]*>").unwrap());
    static RE_SRC: Lazy<Regex> = Lazy::new(|| Regex::new(r#"(?i)\bsrc=["']([^"']+)["']"#).unwrap());
    static RE_LABEL: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"(?i)\blabel=["']([^"']+)["']"#).unwrap());
    static RE_LANG: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"(?i)\bsrclang=["']([^"']+)["']"#).unwrap());
    static RE_DEF: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\bdefault\b").unwrap());

    if html.is_empty() {
        return Vec::new();
    }

    let mut tracks = Vec::new();
    for m in RE_TAG.find_iter(html) {
        let tag = m.as_str();
        let Some(src_c) = RE_SRC.captures(tag) else {
            continue;
        };
        let file = absolute_url(&src_c[1], embed_url);
        if file.is_empty() {
            continue;
        }
        let label_raw = RE_LABEL
            .captures(tag)
            .map(|c| c[1].trim().to_string())
            .filter(|s| !s.is_empty());
        let lang_raw = RE_LANG
            .captures(tag)
            .map(|c| c[1].trim().to_string())
            .filter(|s| !s.is_empty());

        let label = label_raw
            .clone()
            .or_else(|| lang_raw.clone())
            .unwrap_or_else(|| "Altyazı".to_string());
        let language = guess_language_code(lang_raw.as_deref().unwrap_or(&label));
        let default = RE_DEF.is_match(tag) || language == "tr";
        tracks.push(SubtitleTrack {
            file,
            label,
            language,
            default,
        });
    }
    normalize_subtitles(tracks)
}

pub fn rot13(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for c in input.chars() {
        let shifted = match c {
            'a'..='z' => (((c as u8 - b'a' + 13) % 26) + b'a') as char,
            'A'..='Z' => (((c as u8 - b'A' + 13) % 26) + b'A') as char,
            _ => c,
        };
        out.push(shifted);
    }
    out
}

fn decode_base64_flexible(raw: &str) -> Option<Vec<u8>> {
    let cleaned: String = raw.trim().chars().filter(|c| !c.is_whitespace()).collect();
    let unpadded = cleaned.trim_end_matches('=');
    STANDARD_NO_PAD.decode(unpadded).ok()
}

pub fn decode_rot13_base64(token: &str) -> Option<String> {
    let r13 = rot13(token.trim());
    let bytes = decode_base64_flexible(&r13)?;
    String::from_utf8(bytes).ok()
}

pub fn decode_rapidvid_av(encoded: &str) -> Option<String> {
    let trimmed = encoded.trim();
    if trimmed.is_empty() {
        return None;
    }
    let rev: String = trimmed.chars().rev().collect();
    let step1_bytes = decode_base64_flexible(&rev)?;

    const KEY: &[u8] = b"K9L";
    let mut shifted = String::with_capacity(step1_bytes.len());
    for (i, &b) in step1_bytes.iter().enumerate() {
        let shift = (KEY[i % 3] % 5) + 1;
        shifted.push(b.wrapping_sub(shift) as char);
    }
    let step2_bytes = decode_base64_flexible(&shifted)?;
    let decoded = String::from_utf8(step2_bytes).ok()?;
    if decoded.is_empty() {
        None
    } else {
        Some(decoded)
    }
}

pub fn decode_indexed_xor(data: &[i32], key: &str) -> String {
    if data.is_empty() || key.is_empty() {
        return String::new();
    }
    let key_units: Vec<u16> = key.encode_utf16().collect();
    let mut out = String::with_capacity(data.len());
    for (i, &d) in data.iter().enumerate() {
        let k = key_units[i % key_units.len()] as i32;
        let mask = ((i * 17 + 13) & 255) as i32;
        let ch = ((d ^ k ^ mask) & 0xffff) as u32;
        if let Some(c) = char::from_u32(ch) {
            out.push(c);
        }
    }
    out
}

pub fn parse_episode_numbers(text: &str, url: &str) -> (u32, u32) {
    static RE_URL_1: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?i)sezon-(\d+)/bolum-(\d+)").unwrap());
    static RE_URL_2: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?i)-(\d+)-sezon-(\d+)-bolum").unwrap());
    static RE_URL_3: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?i)/s(\d+)e(\d+)(?:[/?#]|$)").unwrap());
    static RE_TEXT_SE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(
            r"(?i)(\d+)\s*\.?\s*(?:sezon|season)[\s\S]*?(\d+)\s*\.?\s*(?:bolum|bölüm|episode)",
        )
        .unwrap()
    });
    static RE_TEXT_XE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)(\d+)\s*x\s*(\d+)").unwrap());
    static RE_TEXT_EP_ONLY: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?i)(\d+)\s*\.?\s*(?:bolum|bölüm|episode)").unwrap());

    if let Some(c) = RE_URL_1.captures(url) {
        let s = c[1].parse::<u32>().unwrap_or(1).max(1);
        let e = c[2].parse::<u32>().unwrap_or(1).max(1);
        return (s, e);
    }
    if let Some(c) = RE_URL_2.captures(url) {
        let s = c[1].parse::<u32>().unwrap_or(1).max(1);
        let e = c[2].parse::<u32>().unwrap_or(1).max(1);
        return (s, e);
    }
    if let Some(c) = RE_URL_3.captures(url) {
        let s = c[1].parse::<u32>().unwrap_or(1).max(1);
        let e = c[2].parse::<u32>().unwrap_or(1).max(1);
        return (s, e);
    }
    if let Some(c) = RE_TEXT_SE.captures(text) {
        let s = c[1].parse::<u32>().unwrap_or(1).max(1);
        let e = c[2].parse::<u32>().unwrap_or(1).max(1);
        return (s, e);
    }
    if let Some(c) = RE_TEXT_XE.captures(text) {
        let s = c[1].parse::<u32>().unwrap_or(1).max(1);
        let e = c[2].parse::<u32>().unwrap_or(1).max(1);
        return (s, e);
    }
    if let Some(c) = RE_TEXT_EP_ONLY.captures(text) {
        let e = c[1].parse::<u32>().unwrap_or(1).max(1);
        return (1, e);
    }
    (1, 1)
}

pub fn unpack_dean_edwards(source: &str) -> Option<String> {
    static RE_PACKER: Lazy<Regex> = Lazy::new(|| {
        Regex::new(
            r#"(?i)eval\(function\(p,a,c,k,e,[dr]\)\{[\s\S]*?\}\(\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)")\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)")\.split\(['"]\|['"]\)"#,
        )
        .unwrap()
    });
    static RE_UNESCAPE: Lazy<Regex> = Lazy::new(|| Regex::new(r#"\\(['"\\])"#).unwrap());
    static RE_WORD: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b\w+\b").unwrap());

    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

    fn encode_base(n: usize, radix: usize) -> String {
        let mut buf = Vec::new();
        let mut val = n;
        loop {
            buf.push(DIGITS[val % radix]);
            val /= radix;
            if val == 0 {
                break;
            }
        }
        buf.reverse();
        String::from_utf8(buf).unwrap_or_default()
    }

    let mut all_unpacked = String::new();
    for caps in RE_PACKER.captures_iter(source) {
        let raw_payload = caps
            .get(1)
            .or_else(|| caps.get(2))
            .map(|m| m.as_str())
            .unwrap_or("");
        let payload = RE_UNESCAPE.replace_all(raw_payload, "$1");
        let Ok(radix) = caps[3].parse::<usize>() else {
            continue;
        };
        if !(2..=62).contains(&radix) {
            continue;
        }
        let Ok(count) = caps[4].parse::<usize>() else {
            continue;
        };
        if count > 20_000 {
            continue;
        }
        let raw_symtab = caps
            .get(5)
            .or_else(|| caps.get(6))
            .map(|m| m.as_str())
            .unwrap_or("");
        let symtab: Vec<&str> = raw_symtab.split('|').collect();

        let mut dict = std::collections::HashMap::with_capacity(count);
        for i in (0..count).rev() {
            let key = encode_base(i, radix);
            let val = symtab
                .get(i)
                .copied()
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| key.clone());
            dict.insert(key, val);
        }

        if !all_unpacked.is_empty() {
            all_unpacked.push('\n');
        }
        let unpacked = RE_WORD.replace_all(&payload, |m: &Captures| {
            let w = &m[0];
            dict.get(w).cloned().unwrap_or_else(|| w.to_string())
        });
        all_unpacked.push_str(&unpacked);
    }

    if all_unpacked.is_empty() {
        None
    } else {
        Some(all_unpacked)
    }
}

pub fn decrypt_be_player(cipher_json: &str, passphrase: &str) -> Option<String> {
    let root: Value = serde_json::from_str(cipher_json).ok()?;
    let ct_b64 = root.get("ct")?.as_str()?;
    let iv_hex = root.get("iv")?.as_str()?;
    let s_hex = root.get("s")?.as_str()?;

    let salt = hex::decode(s_hex.trim()).ok()?;
    let iv = hex::decode(iv_hex.trim()).ok()?;
    let mut ct = decode_base64_flexible(ct_b64)?;
    let pass = passphrase.as_bytes();

    let mut derived: Vec<u8> = Vec::with_capacity(48);
    let mut prev: Vec<u8> = Vec::new();
    while derived.len() < 32 {
        let mut hasher = Md5::new();
        hasher.update(&prev);
        hasher.update(pass);
        hasher.update(&salt);
        prev = hasher.finalize().to_vec();
        derived.extend_from_slice(&prev);
    }

    let dec = Aes256CbcDec::new_from_slices(&derived[..32], &iv).ok()?;
    let plain = dec.decrypt_padded_mut::<Pkcs7>(&mut ct).ok()?;
    String::from_utf8(plain.to_vec()).ok()
}

pub fn is_youtube_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.contains("youtube.com")
        || lower.contains("youtube-nocookie.com")
        || lower.contains("youtu.be")
}

pub async fn resolve_fireplayer(embed_url: &str, referer_base: &str) -> Option<StreamResult> {
    let embed_uri = Url::parse(embed_url).ok()?;
    let caps = FIREPLAYER_HASH_RE.captures(embed_url)?;
    let hash = caps[1].to_string();

    let origin = embed_uri.origin().ascii_serialization();
    if origin == "null" {
        return None;
    }
    let effective_ref = if referer_base.trim().is_empty() {
        format!("{origin}/")
    } else {
        referer_base.to_string()
    };
    let api_url = format!("{origin}/player/index.php?data={hash}&do=getVideo");
    let form = [("hash", hash.as_str()), ("r", effective_ref.as_str())];

    let (embed_html_opt, api_json_opt) = tokio::join!(
        get_html(embed_url, Some(&effective_ref)),
        post_form(&api_url, &form, Some(embed_url))
    );

    let api_json = api_json_opt?;
    let root: Value = serde_json::from_str(&api_json).ok()?;
    let raw_stream = try_get_json_string(&root, &["securedLink", "videoSource"])?;
    let stream_url = absolute_url(raw_stream, embed_url);
    if stream_url.is_empty() {
        return None;
    }

    let mut subs = Vec::new();
    if let Some(embed_html) = embed_html_opt {
        subs.extend(parse_playerjs_subtitles(&embed_html, embed_url));
        subs.extend(parse_html_track_tags(&embed_html, embed_url));
    }

    let mut res = StreamResult {
        stream_url,
        referer: embed_url.to_string(),
        quality: "1080p HLS (FirePlayer)".to_string(),
        is_hls: true,
        subtitles: normalize_subtitles(subs),
        sources: Vec::new(),
    };
    res.ensure_primary_source("FirePlayer");
    Some(res)
}

pub fn extract_okru(html: &str, embed_url: &str) -> Option<StreamResult> {
    static RE_DATA_OPT: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"(?i)data-options\s*=\s*(?:"([^"]*)"|'([^']*)')"#).unwrap());
    static RE_HLS_FALLBACK: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#""ondemandHls"\s*:\s*"([^"]+)""#).unwrap());

    if html.is_empty() {
        return None;
    }

    for caps in RE_DATA_OPT.captures_iter(html) {
        let raw_opt = caps
            .get(1)
            .or_else(|| caps.get(2))
            .map(|m| m.as_str())
            .unwrap_or("");
        let unescaped = decode_entities(raw_opt);

        if let Ok(root) = serde_json::from_str::<Value>(&unescaped) {
            let meta_val = root
                .get("flashvars")
                .and_then(|fv| fv.get("metadata"))
                .or_else(|| root.get("metadata"));

            if let Some(meta_el) = meta_val {
                let parsed_meta_storage: Option<Value> = if let Some(meta_str) = meta_el.as_str() {
                    serde_json::from_str(meta_str).ok()
                } else if meta_el.is_object() {
                    Some(meta_el.clone())
                } else {
                    None
                };

                if let Some(meta_obj) = parsed_meta_storage {
                    if let Some(hls_raw) = try_get_json_string(&meta_obj, &["ondemandHls"]) {
                        let cleaned = hls_raw.replace("\\/", "/").replace("\\u0026", "&");
                        let hls_url = absolute_url(&cleaned, embed_url);
                        if !hls_url.is_empty() {
                            let mut res = StreamResult {
                                stream_url: hls_url,
                                referer: embed_url.to_string(),
                                quality: "1080p OkRu".to_string(),
                                is_hls: true,
                                subtitles: Vec::new(),
                                sources: Vec::new(),
                            };
                            res.ensure_primary_source("OkRu");
                            return Some(res);
                        }
                    }

                    if let Some(videos) = meta_obj.get("videos").and_then(|v| v.as_array()) {
                        let mut candidates: Vec<(String, String)> = Vec::new();
                        for v in videos {
                            let Some(raw_u) = try_get_json_string(v, &["url"]) else {
                                continue;
                            };
                            let cleaned = raw_u.replace("\\/", "/").replace("\\u0026", "&");
                            let abs = absolute_url(&cleaned, embed_url);
                            if abs.is_empty() {
                                continue;
                            }
                            let name = try_get_json_string(v, &["name"]).unwrap_or("").to_string();
                            candidates.push((name, abs));
                        }

                        if !candidates.is_empty() {
                            let mut chosen = None;
                            for q in ["ultra", "full", "hd", "sd", "low"] {
                                if let Some((_, u)) =
                                    candidates.iter().find(|(n, _)| n.eq_ignore_ascii_case(q))
                                {
                                    chosen = Some(u.clone());
                                    break;
                                }
                            }
                            let stream_url = chosen.unwrap_or_else(|| candidates[0].1.clone());
                            let mut res = StreamResult {
                                stream_url,
                                referer: embed_url.to_string(),
                                quality: "OkRu MP4".to_string(),
                                is_hls: false,
                                subtitles: Vec::new(),
                                sources: Vec::new(),
                            };
                            res.ensure_primary_source("OkRu MP4");
                            return Some(res);
                        }
                    }
                }
            }
        }

        if let Some(hls_m) = RE_HLS_FALLBACK.captures(&unescaped) {
            let cleaned = hls_m[1].replace("\\/", "/").replace("\\u0026", "&");
            let hls_url = absolute_url(&cleaned, embed_url);
            if !hls_url.is_empty() {
                let mut res = StreamResult {
                    stream_url: hls_url,
                    referer: embed_url.to_string(),
                    quality: "1080p OkRu".to_string(),
                    is_hls: true,
                    subtitles: Vec::new(),
                    sources: Vec::new(),
                };
                res.ensure_primary_source("OkRu");
                return Some(res);
            }
        }
    }

    None
}

pub fn extract_be_player_from_html(html: &str, embed_url: &str) -> Option<StreamResult> {
    static RE_BEPLAYER: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"bePlayer\(\s*'([^']+)'\s*,\s*'([^']+)'"#).unwrap());
    static RE_BEPLAYER_CFG: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"(?i)id=["']be-player-config["'][^>]*\bdata-config=["']([^"']+)["']"#).unwrap()
    });
    static RE_ATTR_JSON: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"="(\{&quot;[^"]+&quot;\})""#).unwrap());
    static RE_AV: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"\bav\(\s*['"]([^'"]{24,})['"]\s*\)"#).unwrap());
    static RE_RAPIDVID_P8: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"\bwindow\._p8\s*=\s*['"]([^'"]{24,})['"]"#).unwrap());
    static RE_JW_TRACKS: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"jwSetup\.tracks\s*=\s*(\[[\s\S]*?\]);").unwrap());
    static RE_SOURCE_M3U8: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"(?i)<source[^>]+src=["'](https?://[^"']+\.m3u8[^"']*)["']"#).unwrap()
    });
    static RE_TR_URL: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"(?i)\btrUrl\s*:\s*['"](https?://[^'"]+\.(?:vtt|srt)[^'"]*)['"]"#).unwrap()
    });
    static RE_EN_URL: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"(?i)\benUrl\s*:\s*['"](https?://[^'"]+\.(?:vtt|srt)[^'"]*)['"]"#).unwrap()
    });
    static RE_DIRECT_M3U8: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"(?i)(?:file|src|video_location)\s*["']?\s*:\s*["'](https?:\\?/\\?/[^"'\s]+\.m3u8[^"'\s]*)["']"#).unwrap()
    });
    static RE_GENERIC_M3U8: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"(?i)https?://[^\s"'<>\\]+\.m3u8[^\s"'<>\\]*"#).unwrap());

    if html.is_empty() {
        return None;
    }

    // 1. OkRu
    if let Some(okru) = extract_okru(html, embed_url) {
        return Some(okru);
    }

    let mut candidates = vec![html.to_string()];
    if html
        .to_ascii_lowercase()
        .contains("eval(function(p,a,c,k,e,")
    {
        if let Some(unpacked) = unpack_dean_edwards(html) {
            candidates.push(unpacked);
        }
    }

    for text in &candidates {
        // 2. bePlayer('pass', '{"ct":...}')
        if let Some(bp) = RE_BEPLAYER.captures(text) {
            if let Some(decrypted_json) = decrypt_be_player(&bp[2], &bp[1]) {
                if let Some(res) =
                    extract_url_from_json_config(&decrypted_json, embed_url, "1080p (BePlayer)")
                {
                    return Some(attach_fallback_subtitles(res, text, embed_url));
                }
            }
        }

        // 2b. <div id="be-player-config" data-config="{&quot;videoId&quot;:...,&quot;settings&quot;:...}">
        if let Some(cfg_cap) = RE_BEPLAYER_CFG.captures(text) {
            let decoded = decode_entities(&cfg_cap[1]);
            if let Ok(cfg) = serde_json::from_str::<Value>(&decoded) {
                if let (Some(vid), Some(settings)) = (
                    cfg.get("videoId").and_then(Value::as_str),
                    cfg.get("settings").and_then(Value::as_str),
                ) {
                    if let Some(decrypted_json) = decrypt_be_player(settings, vid) {
                        if let Some(res) = extract_url_from_json_config(
                            &decrypted_json,
                            embed_url,
                            "1080p (BePlayer)",
                        ) {
                            return Some(attach_fallback_subtitles(res, text, embed_url));
                        }
                    }
                }
            }
        }

        // 3. HotStream / be-player-shell data-config attribute
        if let Some(attr) = RE_ATTR_JSON.captures(text) {
            let decoded_attr = attr[1].replace("&quot;", "\"").replace("&amp;", "&");
            if let Ok(root) = serde_json::from_str::<Value>(&decoded_attr) {
                let video_id = root.get("videoId").and_then(|v| v.as_str()).unwrap_or("");
                let settings = match root.get("settings") {
                    Some(Value::String(s)) => s.clone(),
                    Some(v) if !v.is_null() => v.to_string(),
                    _ => String::new(),
                };
                if !video_id.is_empty() && !settings.is_empty() {
                    if let Some(decrypted) = decrypt_be_player(&settings, video_id) {
                        if let Some(res) =
                            extract_url_from_json_config(&decrypted, embed_url, "1080p (HotStream)")
                        {
                            return Some(attach_fallback_subtitles(res, text, embed_url));
                        }
                    }
                }
            }
        }

        // 4. setup(JSON.parse('...')) (Vidload JWPlayer)
        if let Some(setup_idx) = text.find("setup(JSON.parse('") {
            let from = setup_idx + "setup(JSON.parse('".len();
            if let Some(rel_end) = text[from..].find("')") {
                let cleaned = text[from..from + rel_end]
                    .replace("\\u0022", "\"")
                    .replace("\\/", "/")
                    .replace("\\'", "'");
                if let Some(res) =
                    extract_url_from_json_config(&cleaned, embed_url, "1080p (JWPlayer)")
                {
                    return Some(attach_fallback_subtitles(res, text, embed_url));
                }
            }
        }

        // 5. Vidrame indexed-XOR
        if let Some(xor_res) = extract_xor_obfuscated_player(text, embed_url) {
            return Some(attach_fallback_subtitles(xor_res, text, embed_url));
        }

        // 6a. RapidVid window._p8='...' (decodes to JSON with cm/tm HLS and ct subtitles)
        if let Some(p8_m) = RE_RAPIDVID_P8.captures(text) {
            if let Some(decoded) = decode_rapidvid_av(&p8_m[1]) {
                if let Ok(root) = serde_json::from_str::<Value>(&decoded) {
                    if let Some(raw_url) = try_get_json_string(&root, &["cm", "tm"]) {
                        let stream_url = absolute_url(raw_url, embed_url);
                        if !stream_url.is_empty() {
                            let mut tracks = Vec::new();
                            if let Some(ct_arr) = root.get("ct").and_then(|v| v.as_array()) {
                                if let Ok(ct_json) = serde_json::to_string(ct_arr) {
                                    tracks.extend(parse_tracks_json_array(&ct_json, embed_url));
                                }
                            }
                            let is_hls = stream_url.to_ascii_lowercase().contains(".m3u8")
                                || !stream_url.to_ascii_lowercase().contains(".mp4");
                            let mut res = StreamResult {
                                stream_url,
                                referer: embed_url.to_string(),
                                quality: "1080p (RapidVid)".to_string(),
                                is_hls,
                                subtitles: normalize_subtitles(tracks),
                                sources: Vec::new(),
                            };
                            res.ensure_primary_source("RapidVid");
                            return Some(attach_fallback_subtitles(res, text, embed_url));
                        }
                    }
                }
            }
        }

        // 6b. RapidVid av('...') + jwSetup.tracks
        if let Some(av_m) = RE_AV.captures(text) {
            if let Some(decoded) = decode_rapidvid_av(&av_m[1]) {
                if decoded.to_ascii_lowercase().starts_with("http") {
                    let mut tracks = Vec::new();
                    if let Some(raw_tracks) = RE_JW_TRACKS.captures(text) {
                        tracks.extend(parse_tracks_json_array(&raw_tracks[1], embed_url));
                    }
                    let stream_url = absolute_url(&decoded, embed_url);
                    if !stream_url.is_empty() {
                        let is_hls = stream_url.to_ascii_lowercase().contains(".m3u8");
                        let mut res = StreamResult {
                            stream_url,
                            referer: embed_url.to_string(),
                            quality: "1080p (RapidVid)".to_string(),
                            is_hls,
                            subtitles: normalize_subtitles(tracks),
                            sources: Vec::new(),
                        };
                        res.ensure_primary_source("RapidVid");
                        return Some(attach_fallback_subtitles(res, text, embed_url));
                    }
                }
            }
        }

        // 7. Nuevo/VideoJS <source src="https://...m3u8"> + trUrl/enUrl (DiziYou)
        if let Some(src_m) = RE_SOURCE_M3U8.captures(text) {
            let stream_url = absolute_url(&src_m[1], embed_url);
            if !stream_url.is_empty() {
                let mut tracks = Vec::new();
                if let Some(tr) = RE_TR_URL.captures(text) {
                    let tr_url = absolute_url(&tr[1], embed_url);
                    if !tr_url.is_empty() {
                        tracks.push(SubtitleTrack {
                            file: tr_url,
                            label: "Türkçe".to_string(),
                            language: "tr".to_string(),
                            default: true,
                        });
                    }
                }
                if let Some(en) = RE_EN_URL.captures(text) {
                    let en_url = absolute_url(&en[1], embed_url);
                    if !en_url.is_empty() {
                        tracks.push(SubtitleTrack {
                            file: en_url,
                            label: "İngilizce".to_string(),
                            language: "en".to_string(),
                            default: false,
                        });
                    }
                }
                tracks.extend(parse_html_track_tags(text, embed_url));

                let mut res = StreamResult {
                    stream_url,
                    referer: embed_url.to_string(),
                    quality: "1080p HLS".to_string(),
                    is_hls: true,
                    subtitles: normalize_subtitles(tracks),
                    sources: Vec::new(),
                };
                res.ensure_primary_source("HLS");
                return Some(attach_fallback_subtitles(res, text, embed_url));
            }
        }

        // 8. OkRu inside unpacked candidate
        if let Some(okru) = extract_okru(text, embed_url) {
            return Some(okru);
        }

        // 9. Direct file/src/video_location m3u8
        if let Some(raw_m) = RE_DIRECT_M3U8.captures(text) {
            let stream_url = absolute_url(&raw_m[1], embed_url);
            if !stream_url.is_empty() {
                let mut res = StreamResult {
                    stream_url,
                    referer: embed_url.to_string(),
                    quality: "1080p HLS".to_string(),
                    is_hls: true,
                    subtitles: Vec::new(),
                    sources: Vec::new(),
                };
                res.ensure_primary_source("HLS");
                return Some(attach_fallback_subtitles(res, text, embed_url));
            }
        }

        // 10. Generic m3u8 URL in HTML
        if let Some(m3u8_m) = RE_GENERIC_M3U8.find(text) {
            let stream_url = absolute_url(m3u8_m.as_str(), embed_url);
            if !stream_url.is_empty() {
                let mut res = StreamResult {
                    stream_url,
                    referer: embed_url.to_string(),
                    quality: "1080p HLS".to_string(),
                    is_hls: true,
                    subtitles: Vec::new(),
                    sources: Vec::new(),
                };
                res.ensure_primary_source("HLS");
                return Some(attach_fallback_subtitles(res, text, embed_url));
            }
        }
    }

    None
}

pub fn resolve_embed<'a>(
    embed_url: &'a str,
    referer_url: &'a str,
) -> Pin<Box<dyn Future<Output = Option<StreamResult>> + Send + 'a>> {
    Box::pin(async move {
        // Debrid (if the user set one up) opens the same hoster link in parallel:
        // its direct file is added as an extra source, or is the only one when
        // no resolver knows the host.
        let (res, debrid) = tokio::join!(
            resolve_embed_internal(embed_url, referer_url, 1),
            crate::debrid::unrestrict(embed_url)
        );
        let res = crate::debrid::merge(res, debrid);
        // YouTube is skipped on purpose (it plays in its own player).
        if res.is_none() && !is_youtube_url(embed_url) {
            note_unresolved(embed_url);
        }
        res
    })
}

/// Embed hosts no resolver could open, with counts: `massprobe` lists them so
/// the next resolver to write is the one that fails most.
static UNRESOLVED: Lazy<std::sync::Mutex<std::collections::HashMap<String, u32>>> =
    Lazy::new(Default::default);

fn note_unresolved(embed_url: &str) {
    let Some(host) = Url::parse(embed_url).ok().and_then(|u| {
        u.host_str()
            .map(|h| h.trim_start_matches("www.").to_string())
    }) else {
        return;
    };
    if let Ok(mut map) = UNRESOLVED.lock() {
        if map.len() < 500 || map.contains_key(&host) {
            *map.entry(host).or_default() += 1;
        }
    }
}

/// Hosts that failed to resolve in this run, most failures first.
pub fn unresolved_hosts() -> Vec<(String, u32)> {
    let mut list: Vec<_> = UNRESOLVED
        .lock()
        .map(|m| m.iter().map(|(h, n)| (h.clone(), *n)).collect())
        .unwrap_or_default();
    list.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    list
}

async fn resolve_embed_internal(
    embed_url: &str,
    referer_url: &str,
    remaining_hops: u8,
) -> Option<StreamResult> {
    if embed_url.trim().is_empty() || Url::parse(embed_url).is_err() || is_youtube_url(embed_url) {
        return None;
    }

    // odnoklassniki.ru, ok.ru'nun eski alan adı (aynı video); çözücü ok.ru'yu tanıyor.
    let normalized;
    let embed_url = if let Some(rest) = embed_url
        .strip_prefix("https://odnoklassniki.ru/")
        .or_else(|| embed_url.strip_prefix("https://www.odnoklassniki.ru/"))
        .or_else(|| embed_url.strip_prefix("http://odnoklassniki.ru/"))
    {
        normalized = format!("https://ok.ru/{rest}");
        normalized.as_str()
    } else {
        embed_url
    };

    // Players with their own resolver, known from the address (embeds.rs).
    if let Some(res) = crate::embeds::resolve_by_url(embed_url).await {
        return Some(res);
    }

    // (a) VideoPark players (oplayer inline VIDEO_DATA, vip WORKER_URL API, go WORKER_BASE MP4)
    if embed_url.to_ascii_lowercase().contains("videopark.top") {
        static RE_WORKER: Lazy<Regex> =
            Lazy::new(|| Regex::new(r#"WORKER_BASE\s*=\s*["']([^"']+)["']"#).unwrap());
        static RE_VID: Lazy<Regex> =
            Lazy::new(|| Regex::new(r#"VIDEO_ID\s*=\s*["']?([A-Za-z0-9_-]+)["']?"#).unwrap());

        let vp_html = get_html(embed_url, Some(referer_url)).await?;
        let mut raw_subs = parse_playerjs_subtitles(&vp_html, embed_url);
        raw_subs.extend(parse_html_track_tags(&vp_html, embed_url));
        let subs = normalize_subtitles(raw_subs);

        if let Some(data) = extract_videopark_inline_data(&vp_html) {
            if let Some(res) = parse_videopark_json(&data, embed_url, subs.clone()) {
                return Some(res);
            }
        }

        if let Some(api_url) = extract_videopark_worker_api_url(&vp_html) {
            if let Some(api_body) = get_html(&api_url, Some(embed_url)).await {
                if let Ok(data) = serde_json::from_str::<Value>(&api_body) {
                    if let Some(res) = parse_videopark_json(&data, embed_url, subs.clone()) {
                        return Some(res);
                    }
                }
            }
        }

        if let (Some(wm), Some(vm)) = (RE_WORKER.captures(&vp_html), RE_VID.captures(&vp_html)) {
            let worker_base = wm[1]
                .replace("\\/", "/")
                .replace('\\', "")
                .trim_end_matches('/')
                .to_string();
            let direct_mp4 = absolute_url(&format!("{worker_base}/v/{}", &vm[1]), embed_url);
            if !direct_mp4.is_empty() {
                let mut res = StreamResult {
                    stream_url: direct_mp4,
                    referer: embed_url.to_string(),
                    quality: "1080p MP4 (VideoPark)".to_string(),
                    is_hls: false,
                    subtitles: subs,
                    sources: Vec::new(),
                };
                res.ensure_primary_source("VideoPark");
                return Some(res);
            }
        }

        return extract_be_player_from_html(&vp_html, embed_url)
            .or_else(|| extract_vidmoxy_or_obfuscated_from_html(&vp_html, embed_url));
    }

    // (b) FirePlayer clones (/video/{hex})
    if FIREPLAYER_HASH_RE.is_match(embed_url) {
        if let Some(fp) = resolve_fireplayer(embed_url, referer_url).await {
            if !fp.stream_url.is_empty() {
                return Some(fp);
            }
        }
    }

    // (c) Fetch embed HTML and extract via universal patterns
    let embed_html = get_html(embed_url, Some(referer_url)).await?;
    if let Some(res) = crate::embeds::resolve_from_html(embed_url, referer_url, &embed_html).await {
        return Some(res);
    }
    if let Some(extracted) = extract_be_player_from_html(&embed_html, embed_url) {
        if !extracted.stream_url.is_empty() {
            return Some(extracted);
        }
    }

    if let Some(obf) = extract_vidmoxy_or_obfuscated_from_html(&embed_html, embed_url) {
        if !obf.stream_url.is_empty() {
            return Some(attach_fallback_subtitles(obf, &embed_html, embed_url));
        }
    }

    // (d) Max 1 hop for nested <iframe> or JS player.php endpoint
    if remaining_hops > 0 {
        let nested_candidates = collect_nested_embed_candidates(&embed_html, embed_url);
        for candidate in nested_candidates.into_iter().take(3) {
            if let Some(nested) = Box::pin(resolve_embed_internal(
                &candidate,
                embed_url,
                remaining_hops - 1,
            ))
            .await
            {
                if !nested.stream_url.is_empty() {
                    return Some(attach_fallback_subtitles(nested, &embed_html, embed_url));
                }
            }
        }

        // (e) Runtime WebView iframe fallback for embeds using polymorphic JS obfuscation
        // (e.g. hdfilmcehennemi /rplayer/, closeload.filmmakinesi.to).
        if crate::cloudflare::is_cf_webview_supported() {
            if let Some(resolved) =
                crate::cloudflare::resolve_embed_in_webview(embed_url, referer_url).await
            {
                if !resolved.stream_url.is_empty() {
                    return Some(attach_fallback_subtitles(resolved, &embed_html, embed_url));
                }
            }
        }
    }

    None
}

fn attach_fallback_subtitles(mut res: StreamResult, html: &str, embed_url: &str) -> StreamResult {
    if res.subtitles.is_empty() {
        let mut extra = parse_playerjs_subtitles(html, embed_url);
        extra.extend(parse_html_track_tags(html, embed_url));
        if !extra.is_empty() {
            res.subtitles = normalize_subtitles(extra);
        }
    }
    res.ensure_primary_source("Varsayılan");
    if !res.subtitles.is_empty() {
        for v in &mut res.sources {
            if v.subtitles.is_empty() {
                v.subtitles = res.subtitles.clone();
            }
        }
    }
    res
}

fn extract_xor_obfuscated_player(text: &str, embed_url: &str) -> Option<StreamResult> {
    static RE_XOR: Lazy<Regex> = Lazy::new(|| {
        Regex::new(
            r#"file\s*:\s*\(function\(d,k\)\{[\s\S]{0,260}?\}\)\(\s*\[([\d,\s]+)\]\s*,\s*["']([^"']+)["']\s*\)"#,
        )
        .unwrap()
    });
    static RE_TRACKS: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"configs\.tracks\s*=\s*(\[[\s\S]*?\]);").unwrap());
    static RE_FORCED: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)forced").unwrap());

    if !text.contains("(i*17+13)&255") {
        return None;
    }

    let caps = RE_XOR.captures(text)?;
    let nums: Vec<i32> = caps[1]
        .split(',')
        .filter_map(|s| s.trim().parse::<i32>().ok())
        .collect();
    let decoded = decode_indexed_xor(&nums, &caps[2]);
    if !decoded.to_ascii_lowercase().starts_with("http") {
        return None;
    }

    let stream_url = absolute_url(&decoded, embed_url);
    if stream_url.is_empty() {
        return None;
    }

    let mut tracks = Vec::new();
    if let Some(raw_tracks) = RE_TRACKS.captures(text) {
        if let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(&raw_tracks[1]) {
            for el in arr {
                let label = el
                    .get("label")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let lang_raw = el
                    .get("language")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let combined = format!("{label} {lang_raw}");
                if RE_FORCED.is_match(&combined) {
                    continue;
                }

                let mut file = el
                    .get("file")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if file.is_empty() {
                    if let Some(fx) = el.get("fx").and_then(|v| v.as_object()) {
                        if let (Some(d_arr), Some(k_str)) = (
                            fx.get("d").and_then(|v| v.as_array()),
                            fx.get("k").and_then(|v| v.as_str()),
                        ) {
                            let d_nums: Vec<i32> = d_arr
                                .iter()
                                .filter_map(|n| n.as_i64().map(|x| x as i32))
                                .collect();
                            file = decode_indexed_xor(&d_nums, k_str);
                        }
                    }
                }

                let abs_file = absolute_url(&file, embed_url);
                if abs_file.is_empty() {
                    continue;
                }
                let final_label = if !label.trim().is_empty() {
                    label.clone()
                } else if !lang_raw.trim().is_empty() {
                    lang_raw.clone()
                } else {
                    "Altyazı".to_string()
                };
                let final_lang = guess_language_code(if !lang_raw.trim().is_empty() {
                    &lang_raw
                } else {
                    &final_label
                });
                let default = final_lang == "tr" || is_turkish_label(&combined);
                tracks.push(SubtitleTrack {
                    file: abs_file,
                    label: final_label,
                    language: final_lang,
                    default,
                });
            }
        }
    }

    let is_hls = stream_url.to_ascii_lowercase().contains(".m3u8");
    let mut res = StreamResult {
        stream_url,
        referer: embed_url.to_string(),
        quality: "1080p HLS (Vidrame)".to_string(),
        is_hls,
        subtitles: normalize_subtitles(tracks),
        sources: Vec::new(),
    };
    res.ensure_primary_source("Vidrame");
    Some(res)
}

fn collect_nested_embed_candidates(html: &str, embed_url: &str) -> Vec<String> {
    static RE_IFRAME: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)<iframe\b[^>]*>").unwrap());
    static RE_IFRAME_SRC: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"(?i)\b(?:data-src|vdo-src|src)\s*=\s*(?:"([^"]+)"|'([^']+)')"#).unwrap()
    });
    static RE_PLAYER_PHP: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"(?i)["']([^"'\s<>]*player\.php(?:\?[^"'\s<>]*)?)["']"#).unwrap()
    });

    let mut raw_list = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    seen.insert(embed_url.to_ascii_lowercase());

    let mut try_add = |raw: &str| {
        let abs = absolute_url(raw, embed_url);
        if abs.is_empty() || is_youtube_url(&abs) || AD_TRACKER_RE.is_match(&abs) {
            return;
        }
        if seen.insert(abs.to_ascii_lowercase()) {
            raw_list.push(abs);
        }
    };

    for m in RE_IFRAME.find_iter(html) {
        if let Some(sc) = RE_IFRAME_SRC.captures(m.as_str()) {
            if let Some(v) = sc.get(1).or_else(|| sc.get(2)) {
                try_add(v.as_str());
            }
        }
    }

    for pc in RE_PLAYER_PHP.captures_iter(html) {
        try_add(&pc[1]);
    }

    fn rank(u: &str) -> u8 {
        let lower = u.to_ascii_lowercase();
        if FIREPLAYER_HASH_RE.is_match(&lower)
            || lower.contains("ok.ru")
            || lower.contains("odnoklassniki")
            || lower.contains("vidrame")
            || lower.contains("videopark")
        {
            0
        } else if lower.contains("player.php") {
            1
        } else {
            2
        }
    }

    raw_list.sort_by_key(|u| rank(u));
    raw_list
}

fn extract_vidmoxy_or_obfuscated_from_html(html: &str, embed_url: &str) -> Option<StreamResult> {
    static RE_ATOB: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"(?i)(?:file|src|source|url|video_location)\s*["']?\s*:\s*atob\(\s*["']([A-Za-z0-9+/=]{12,})["']\s*\)"#).unwrap()
    });
    static RE_CHARCODE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"(?i)(?:file|src|source|url|video_location)\s*["']?\s*:\s*String\.fromCharCode\(\s*([\d,\s]+)\s*\)"#).unwrap()
    });
    static RE_QUOTED_FILE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"(?i)(?:sources\s*:\s*\[\s*\{[^}]{0,200}?["']?file["']?\s*:\s*|(?:file|video_location|videoSource|securedLink)\s*["']?\s*:\s*)["']((?:\\.|[^"'\\])+)["']"#).unwrap()
    });
    static RE_SOURCE_TAG: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"(?i)<(?:source|video)\b[^>]+src\s*=\s*["']([^"']+)["']"#).unwrap()
    });

    if html.trim().is_empty() {
        return None;
    }

    if html.trim_start().starts_with('{') {
        if let Some(res) = extract_url_from_json_config(html, embed_url, "1080p (Player)") {
            return Some(res);
        }
    }

    let mut candidates = vec![html.to_string()];
    if html
        .to_ascii_lowercase()
        .contains("eval(function(p,a,c,k,e,")
    {
        if let Some(unpacked) = unpack_dean_edwards(html) {
            // Vidmoxy /fl wraps jwSetup.sources in a second packer.
            if unpacked.contains("eval(function(p,a,c,k,e,") {
                if let Some(inner) = unpack_dean_edwards(&unpacked) {
                    candidates.push(decode_js_escapes(&inner));
                }
            }
            candidates.push(unpacked);
        }
    }

    for text in &candidates {
        if let Some(c) = RE_ATOB.captures(text) {
            if let Some(bytes) = decode_base64_flexible(&c[1]) {
                if let Ok(decoded) = String::from_utf8(bytes) {
                    if let Some(built) =
                        build_candidate_stream_result(&decoded, embed_url, "1080p (Vidmoxy)")
                    {
                        return Some(built);
                    }
                }
            }
        }

        if let Some(c) = RE_CHARCODE.captures(text) {
            let mut decoded = String::new();
            for tok in c[1].split(',') {
                if let Ok(code) = tok.trim().parse::<u32>() {
                    if code > 0 && code <= 0xFFFF {
                        if let Some(ch) = char::from_u32(code) {
                            decoded.push(ch);
                        }
                    }
                }
            }
            if let Some(built) =
                build_candidate_stream_result(&decoded, embed_url, "1080p (Vidmoxy)")
            {
                return Some(built);
            }
        }

        for fm in RE_QUOTED_FILE.captures_iter(text) {
            let decoded = decode_js_escapes(&fm[1]);
            if let Some(built) =
                build_candidate_stream_result(&decoded, embed_url, "1080p (Vidmoxy)")
            {
                return Some(built);
            }
        }

        for sm in RE_SOURCE_TAG.captures_iter(text) {
            let decoded = decode_js_escapes(&sm[1]);
            if let Some(built) = build_candidate_stream_result(&decoded, embed_url, "1080p") {
                return Some(built);
            }
        }
    }

    None
}

fn build_candidate_stream_result(
    raw_url: &str,
    embed_url: &str,
    base_quality: &str,
) -> Option<StreamResult> {
    let url = absolute_url(raw_url, embed_url);
    let lower = url.to_ascii_lowercase();
    if url.is_empty()
        || (!lower.starts_with("http://") && !lower.starts_with("https://"))
        || STATIC_ASSET_RE.is_match(&url)
    {
        return None;
    }

    let is_mp4 = lower.contains(".mp4") || lower.contains(".webm");
    let is_hls = lower.contains(".m3u8") || !is_mp4;
    let quality = if is_hls {
        if base_quality.to_ascii_lowercase().contains("hls") {
            base_quality.to_string()
        } else {
            format!("{base_quality} HLS")
        }
    } else {
        "1080p MP4".to_string()
    };

    let mut res = StreamResult {
        stream_url: url,
        referer: embed_url.to_string(),
        quality,
        is_hls,
        subtitles: Vec::new(),
        sources: Vec::new(),
    };
    res.ensure_primary_source(base_quality);
    Some(res)
}

pub(crate) fn decode_js_escapes(value: &str) -> String {
    static RE_ESC: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"\\x([0-9a-fA-F]{2})|\\u([0-9a-fA-F]{4})").unwrap());
    if value.is_empty() {
        return String::new();
    }
    let result = value.replace("\\/", "/");
    if result.contains("\\x") || result.contains("\\u") {
        RE_ESC
            .replace_all(&result, |caps: &Captures| {
                let hex_str = caps
                    .get(1)
                    .or_else(|| caps.get(2))
                    .map(|m| m.as_str())
                    .unwrap_or("0");
                u32::from_str_radix(hex_str, 16)
                    .ok()
                    .and_then(char::from_u32)
                    .map(|c| c.to_string())
                    .unwrap_or_default()
            })
            .into_owned()
    } else {
        result
    }
}

fn try_get_json_string<'a>(obj: &'a Value, keys: &[&str]) -> Option<&'a str> {
    let map = obj.as_object()?;
    for &key in keys {
        if let Some(val) = map.get(key).and_then(|v| v.as_str()) {
            if !val.trim().is_empty() {
                return Some(val);
            }
        }
    }
    None
}

fn parse_tracks_json_array(json_array: &str, embed_url: &str) -> Vec<SubtitleTrack> {
    let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(json_array) else {
        return Vec::new();
    };
    parse_tracks_json_slice(&arr, embed_url)
}

fn parse_tracks_json_slice(items: &[Value], embed_url: &str) -> Vec<SubtitleTrack> {
    let mut tracks = Vec::new();
    for item in items {
        let Some(raw_file) = item.get("file").and_then(|v| v.as_str()) else {
            continue;
        };
        if raw_file.trim().is_empty() {
            continue;
        }
        let file = absolute_url(raw_file, embed_url);
        if file.is_empty() {
            continue;
        }
        let label_raw = item
            .get("label")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty());
        let lang_raw = item
            .get("language")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty());
        let is_def = item
            .get("default")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        let final_label = label_raw.or(lang_raw).unwrap_or("Altyazı").to_string();
        let final_lang = guess_language_code(lang_raw.unwrap_or(&final_label));
        tracks.push(SubtitleTrack {
            file,
            label: final_label,
            language: final_lang.clone(),
            default: is_def || final_lang == "tr",
        });
    }
    tracks
}

fn extract_url_from_json_config(
    json: &str,
    embed_url: &str,
    quality_label: &str,
) -> Option<StreamResult> {
    if json.trim().is_empty() {
        return None;
    }
    let root: Value = serde_json::from_str(json).ok()?;
    let raw = try_get_json_string(
        &root,
        &[
            "video_location",
            "securedLink",
            "videoSource",
            "file",
            "url",
            "src",
        ],
    )
    .or_else(|| {
        root.get("sources")
            .and_then(|s| s.as_array())
            .and_then(|arr| arr.first())
            .and_then(|first| try_get_json_string(first, &["file", "src", "url"]))
    })?;

    let stream_url = absolute_url(raw, embed_url);
    if stream_url.is_empty() {
        return None;
    }

    let mut tracks = Vec::new();
    if let Some(Value::Array(arr)) = root.get("strSubtitles") {
        tracks.extend(parse_tracks_json_slice(arr, embed_url));
    }
    if let Some(Value::Array(arr)) = root.get("tracks") {
        tracks.extend(parse_tracks_json_slice(arr, embed_url));
    }

    let is_hls = stream_url.to_ascii_lowercase().contains(".m3u8");
    let mut res = StreamResult {
        stream_url,
        referer: embed_url.to_string(),
        quality: quality_label.to_string(),
        is_hls,
        subtitles: normalize_subtitles(tracks),
        sources: Vec::new(),
    };
    res.ensure_primary_source(quality_label);
    Some(res)
}

fn extract_videopark_inline_data(html: &str) -> Option<Value> {
    static RE_DATA: Lazy<Regex> = Lazy::new(|| Regex::new(r#"VIDEO_DATA\s*=\s*"#).unwrap());
    let m = RE_DATA.find(html)?;
    let rest = html[m.end()..].trim_start();
    if !rest.starts_with('{') {
        return None;
    }
    serde_json::Deserializer::from_str(rest)
        .into_iter::<Value>()
        .next()?
        .ok()
}

fn extract_videopark_worker_api_url(html: &str) -> Option<String> {
    static RE_WORKER_URL: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"WORKER_URL\s*=\s*["']([^"']+)["']"#).unwrap());
    static RE_PUB_ID: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"PUB_ID\s*=\s*["']([^"']*)["']"#).unwrap());
    static RE_PUBLISHER_ID: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"PUBLISHER_ID\s*=\s*["']([^"']*)["']"#).unwrap());
    static RE_VIDEO_ID: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"VIDEO_ID\s*=\s*["']?([A-Za-z0-9_-]+)["']?"#).unwrap());
    static RE_VIDEO_TITLE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"VIDEO_TITLE\s*=\s*["']([^"']*)["']"#).unwrap());

    let worker = RE_WORKER_URL
        .captures(html)?
        .get(1)?
        .as_str()
        .replace("\\/", "/")
        .replace('\\', "");
    let worker = worker.trim_end_matches('/');
    if !worker.starts_with("http://") && !worker.starts_with("https://") {
        return None;
    }

    let pub_id = RE_PUB_ID
        .captures(html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().trim())
        .filter(|s| !s.is_empty());
    let video_id = RE_VIDEO_ID
        .captures(html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().trim())
        .filter(|s| !s.is_empty());
    let video_title = RE_VIDEO_TITLE
        .captures(html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().trim())
        .filter(|s| !s.is_empty());
    let publisher_id = RE_PUBLISHER_ID
        .captures(html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().trim())
        .filter(|s| !s.is_empty());

    if let Some(pid) = pub_id {
        let title = video_title.or(video_id).unwrap_or("");
        let mut url = format!(
            "{worker}/api/stream?pubId={}&title={}",
            urlencoding::encode(pid),
            urlencoding::encode(title)
        );
        if let Some(pub_owner) = publisher_id {
            url.push_str("&publisherId=");
            url.push_str(&urlencoding::encode(pub_owner));
        }
        return Some(url);
    }

    if let Some(vid) = video_id {
        return Some(format!(
            "{worker}/api/video?id={}",
            urlencoding::encode(vid)
        ));
    }

    None
}

fn parse_videopark_json(
    data: &Value,
    embed_url: &str,
    subtitles: Vec<SubtitleTrack>,
) -> Option<StreamResult> {
    let mut variants = Vec::new();
    let mut seen = HashSet::new();

    if let Some(raw) = data
        .get("hlsSource")
        .and_then(|h| h.get("file"))
        .and_then(Value::as_str)
    {
        let url = absolute_url(raw, embed_url);
        if !url.is_empty() && seen.insert(url.to_ascii_lowercase()) {
            variants.push(StreamVariant {
                label: "VideoPark HLS".to_string(),
                stream_url: url,
                referer: embed_url.to_string(),
                quality: "HLS (VideoPark)".to_string(),
                is_hls: true,
                subtitles: subtitles.clone(),
            });
        }
    }

    if let Some(arr) = data.get("mp4Sources").and_then(Value::as_array) {
        for item in arr {
            let Some(raw) = item.get("file").and_then(Value::as_str) else {
                continue;
            };
            let url = absolute_url(raw, embed_url);
            if url.is_empty() || !seen.insert(url.to_ascii_lowercase()) {
                continue;
            }
            let lbl = item
                .get("label")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("MP4");
            variants.push(StreamVariant {
                label: format!("VideoPark {lbl}"),
                stream_url: url,
                referer: embed_url.to_string(),
                quality: format!("{lbl} MP4 (VideoPark)"),
                is_hls: false,
                subtitles: subtitles.clone(),
            });
        }
    }

    if let Some(arr) = data.get("sources").and_then(Value::as_array) {
        for item in arr {
            let Some(raw) = item.get("file").and_then(Value::as_str) else {
                continue;
            };
            let url = absolute_url(raw, embed_url);
            if url.is_empty() || !seen.insert(url.to_ascii_lowercase()) {
                continue;
            }
            let is_hls = item
                .get("type")
                .and_then(Value::as_str)
                .is_some_and(|t| t.eq_ignore_ascii_case("hls"))
                || url.to_ascii_lowercase().contains(".m3u8");
            let lbl = item
                .get("label")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(if is_hls { "HLS" } else { "MP4" });
            variants.push(StreamVariant {
                label: format!("VideoPark {lbl}"),
                stream_url: url,
                referer: embed_url.to_string(),
                quality: if is_hls {
                    "HLS (VideoPark)".to_string()
                } else {
                    format!("{lbl} MP4 (VideoPark)")
                },
                is_hls,
                subtitles: subtitles.clone(),
            });
        }
    }

    let primary = variants.first()?;
    Some(StreamResult {
        stream_url: primary.stream_url.clone(),
        referer: primary.referer.clone(),
        quality: primary.quality.clone(),
        is_hls: primary.is_hls,
        subtitles,
        sources: variants,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode_rapidvid_av(plain: &str) -> String {
        let step1 = STANDARD_NO_PAD.encode(plain.as_bytes());
        const KEY: &[u8] = b"K9L";
        let shifted: Vec<u8> = step1
            .bytes()
            .enumerate()
            .map(|(i, b)| {
                let shift = (KEY[i % 3] % 5) + 1;
                b.wrapping_add(shift)
            })
            .collect();
        let step2 = STANDARD_NO_PAD.encode(&shifted);
        step2.chars().rev().collect()
    }

    #[test]
    fn nested_vidmoxy_sources() {
        let page = "https://vidmoxy.net/fl/v1xdb89b33e";
        let res = extract_vidmoxy_or_obfuscated_from_html(
            include_str!("providers/filmanya_player.html"),
            page,
        )
        .unwrap();
        assert!(res.is_hls && res.stream_url.contains(".myimgbox.org/fy/"));
        assert_eq!(res.referer, page);
    }

    #[test]
    fn extracts_rapidvid_p8_json_with_cm_and_subtitles() {
        let payload = r#"{"cm":"https://cdn.example/mv/master.m3u8","tm":"https://cdn.example/ml/master.m3u8","ct":[{"kind":"captions","file":"https://subs.rapidvid.org/1.vtt","label":"Türkçe Altyazı"}]}"#;
        let encoded = encode_rapidvid_av(payload);
        let html = format!("<script>window._p8='{encoded}';</script>");
        let res = extract_be_player_from_html(&html, "https://rapidvid.org/vx/abc").unwrap();
        assert_eq!(res.stream_url, "https://cdn.example/mv/master.m3u8");
        assert!(res.is_hls);
        assert_eq!(res.subtitles.len(), 1);
        assert_eq!(res.subtitles[0].file, "https://subs.rapidvid.org/1.vtt");
        assert_eq!(res.subtitles[0].language, "tr");
    }

    #[test]
    fn parses_videopark_oplayer_inline_data_with_hls_and_mp4() {
        let html = r#"<script>
            const VIDEO_ID = "965027";
            const VIDEO_DATA = {"mp4Sources":[{"file":"https:\/\/ok.example\/p\/1080","label":"1080p","type":"mp4"}],"hlsSource":{"file":"https:\/\/ok.example\/m\/master","type":"hls","label":"Auto"}};
        </script>"#;
        let data = extract_videopark_inline_data(html).unwrap();
        let res = parse_videopark_json(&data, "https://videopark.top/oplayer/?id=965027", vec![])
            .unwrap();
        assert_eq!(res.stream_url, "https://ok.example/m/master");
        assert!(res.is_hls);
        assert_eq!(res.sources.len(), 2);
        assert!(res.sources[0].is_hls);
        assert!(!res.sources[1].is_hls);
        assert_eq!(res.sources[1].stream_url, "https://ok.example/p/1080");
    }

    #[test]
    fn builds_videopark_vip_worker_api_url() {
        let html = r#"<script>
            const WORKER_URL = 'https://dplayer.example.workers.dev';
            const VIDEO_ID = "965014";
            const PUB_ID = "6ad91867";
            const VIDEO_TITLE = "965014";
            const PUBLISHER_ID = "67f40686";
        </script>"#;
        assert_eq!(
            extract_videopark_worker_api_url(html).as_deref(),
            Some("https://dplayer.example.workers.dev/api/stream?pubId=6ad91867&title=965014&publisherId=67f40686")
        );

        let vid_only = r#"<script>
            const WORKER_URL = 'https://dplayer.example.workers.dev/';
            const VIDEO_ID = "965014";
            const PUB_ID = "";
        </script>"#;
        assert_eq!(
            extract_videopark_worker_api_url(vid_only).as_deref(),
            Some("https://dplayer.example.workers.dev/api/video?id=965014")
        );
    }

    #[test]
    fn guesses_turkish_dotted_i_language_codes() {
        assert_eq!(guess_language_code("İngilizce Altyazı"), "en");
        assert_eq!(guess_language_code("İspanyolca"), "es");
        assert_eq!(guess_language_code("Türkçe Altyazı"), "tr");
    }
}
