//! DiziBOX (https://www.dizibox.live). The `dizipub` id is kept from the
//! original C# provider for compatibility.

use std::collections::HashSet;
use std::time::{Duration, Instant};

use base64::Engine;
use cbc::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
use futures::future::join_all;
use md5::{Digest, Md5};
use once_cell::sync::Lazy;
use regex::Regex;
use tokio::sync::Mutex;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;

type Aes256CbcDec = cbc::Decryptor<aes::Aes256>;

const BASE_URL: &str = "https://www.dizibox.live";
const NAME: &str = "DiziBOX";

struct IndexEntry {
    title: String,
    norm: String,
    url: String,
}

struct IndexCache {
    entries: Vec<IndexEntry>,
    expires: Option<Instant>,
}

static INDEX: Lazy<Mutex<IndexCache>> = Lazy::new(|| {
    Mutex::new(IndexCache {
        entries: Vec::new(),
        expires: None,
    })
});

static OG_IMAGE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?i)<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']"#).unwrap()
});
static RELEASE_YEAR: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r#"(?i)<div[^>]+class=["'][^"']*release[^"']*"[^>]*>[\s\S]{0,120}?\b((?:19|20)\d{2})\b"#,
    )
    .unwrap()
});
static SERIES_SLUG: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)/diziler/([^/]+)/?$").unwrap());
static SLUG_SUFFIX: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)-izle(?:-(?:hd|\d+))?$").unwrap());
static NUM: Lazy<Regex> = Lazy::new(|| Regex::new(r"(\d+(?:\.\d+)?)").unwrap());
static YEAR: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b((?:19|20)\d{2})\b").unwrap());
static EP_URL: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)(\d+)-sezon-(\d+)-bolum").unwrap());
static EP_TEXT: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(\d+)\s*\.?\s*Sezon\s*(\d+)\s*\.?\s*B[öo]l[üu]m").unwrap());
static V_PARAM: Lazy<Regex> = Lazy::new(|| Regex::new(r"[?&]v=([^&]+)").unwrap());
static OK_ID: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)ok\.ru/video(?:embed)?/(\d+)").unwrap());
static VIDMOLY_SRC: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?i)sources\s*:\s*\[\s*\{[^}]*?file\s*:\s*['"](https?://[^'"]+\.m3u8[^'"]*)['"]"#)
        .unwrap()
});
static ANY_M3U8: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)https?://[^\s"'<>\\]+\.m3u8[^\s"'<>\\]*"#).unwrap());
static CRYPTO_AES: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"CryptoJS\.AES\.decrypt\(\s*"([^"]+)"\s*,\s*"([^"]+)"\s*\)"#).unwrap()
});
static FILE_URL: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)file\s*:\s*['"](https?://[^'"]+)['"]"#).unwrap());
static SEASON_SUFFIX: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\s+\d+\.\s*Sezon\s*$").unwrap());
static SITE_SUFFIX: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\s*\|\s*DiziBOX.*$").unwrap());
static NON_ALNUM: Lazy<Regex> = Lazy::new(|| Regex::new(r"[^a-z0-9]+").unwrap());
static SEASON_NO: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)/(\d+)-sezon-[^/]*/?$").unwrap());
static WRITE_ATOB: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"document\.write\(\s*atob\(\s*unescape\(\s*["']([^"']+)["']\s*\)\s*\)\s*\)"#)
        .unwrap()
});

/// Uzun dizilerde (The Simpsons: 38 sezon) üst sınır.
const MAX_SEASONS: usize = 60;
/// Sezon sayfaları ~900 KB; hepsi birden istenmez.
const SEASON_BATCH: usize = 8;

const EP_LINKS: &str = "#category-posts a[href*='bolum']";

pub struct DizipubProvider;

fn clean(raw: &str) -> String {
    let s = net::clean_title(raw);
    let s = SEASON_SUFFIX.replace(&s, "");
    SITE_SUFFIX.replace(&s, "").trim().to_string()
}

fn normalize_for_match(raw: &str) -> String {
    let s: String = net::decode_entities(raw)
        .to_lowercase()
        .chars()
        .map(|c| match c {
            'ı' => 'i',
            'ğ' => 'g',
            'ü' => 'u',
            'ş' => 's',
            'ö' => 'o',
            'ç' => 'c',
            o => o,
        })
        .collect();
    NON_ALNUM
        .replace_all(&s, " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn fallback_poster(series_url: &str) -> String {
    let Some(m) = SERIES_SLUG.captures(series_url) else {
        return String::new();
    };
    let slug = SLUG_SUFFIX.replace(&m[1], "");
    if slug.is_empty() {
        String::new()
    } else {
        format!("{BASE_URL}/wp-content/uploads/afisler/{slug}-200x290.jpg")
    }
}

fn parse_index(html: &str) -> Vec<IndexEntry> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let root = format!("{BASE_URL}/diziler").to_lowercase();
    for a in d.select(&sel("a[href*='/diziler/']")) {
        let href = net::absolute_url(&attr(&a, "href"), BASE_URL);
        let lower = href.to_lowercase();
        if href.is_empty()
            || lower.contains("-bolum")
            || lower.trim_end_matches('/') == root
            || !seen.insert(lower)
        {
            continue;
        }
        let title = clean(net::decode_entities(&text_of(&a)).trim());
        if title.chars().count() < 2 {
            continue;
        }
        let norm = normalize_for_match(&title);
        if norm.is_empty() {
            continue;
        }
        out.push(IndexEntry {
            title,
            norm,
            url: href,
        });
    }
    out
}

/// Returns up to 8 best `(title, url)` matches from the cached series index.
async fn search_index(query: &str) -> Vec<(String, String)> {
    let mut cache = INDEX.lock().await;
    let fresh = cache.expires.map(|e| Instant::now() < e).unwrap_or(false);
    if !fresh || cache.entries.is_empty() {
        if let Some(html) = net::get_html(
            &format!("{BASE_URL}/diziler/"),
            Some(&format!("{BASE_URL}/")),
        )
        .await
        {
            let parsed = parse_index(&html);
            if !parsed.is_empty() {
                cache.entries = parsed;
                cache.expires = Some(Instant::now() + Duration::from_secs(30 * 60));
            }
        }
    }

    let q = normalize_for_match(query);
    let words: Vec<&str> = q.split_whitespace().collect();
    if words.is_empty() {
        return Vec::new();
    }
    let mut scored: Vec<(u8, usize, &IndexEntry)> = cache
        .entries
        .iter()
        .filter_map(|e| {
            let score = if e.norm == q {
                0
            } else if e.norm.starts_with(&q) {
                1
            } else if e.norm.contains(&q) {
                2
            } else if words.len() > 1 && words.iter().all(|w| e.norm.contains(w)) {
                3
            } else {
                return None;
            };
            Some((score, e.title.chars().count(), e))
        })
        .collect();
    scored.sort_by_key(|(s, l, _)| (*s, *l));
    scored
        .into_iter()
        .take(8)
        .map(|(_, _, e)| (e.title.clone(), e.url.clone()))
        .collect()
}

fn parse_popular(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for art in d.select(&sel("article[class*='article-series-poster']")) {
        let link = art
            .select(&sel("a[href*='/diziler/']"))
            .find(|a| first(a, "img").is_some())
            .or_else(|| first(&art, "a[href*='/diziler/']"));
        let Some(link) = link else { continue };
        let href = net::absolute_url(&attr(&link, "href"), BASE_URL);
        if href.is_empty() || !seen.insert(href.to_lowercase()) {
            continue;
        }
        let title_link = first(&art, "a[class*='poster-title']");
        let img = first(&art, "img");
        let mut raw = title_link.map(|t| attr(&t, "title")).unwrap_or_default();
        if raw.trim().is_empty() {
            raw = title_link.map(|t| text_of(&t)).unwrap_or_default();
        }
        if raw.trim().is_empty() {
            raw = img.map(|i| attr(&i, "alt")).unwrap_or_default();
        }
        let title = clean(&raw);
        let poster = image_of(img, BASE_URL);
        if title.is_empty() || poster.is_empty() {
            continue;
        }
        let rating = first(&art, "[class*='imdb']")
            .and_then(|n| NUM.captures(&text_of(&n)).map(|c| c[1].to_string()));
        let year = first(&art, "[class*='release']")
            .and_then(|n| YEAR.captures(&text_of(&n)).map(|c| c[1].to_string()));
        out.push(MediaItem {
            url: href,
            title,
            poster,
            rating,
            year,
            provider_name: NAME.into(),
            media_type: MediaType::Series,
            ..Default::default()
        });
    }

    for a in d.select(&sel("a[href*='/diziler/']")) {
        if out.len() >= 24 {
            break;
        }
        let Some(img) = first(&a, "img") else {
            continue;
        };
        let href = net::absolute_url(&attr(&a, "href"), BASE_URL);
        if href.is_empty()
            || href.to_lowercase().contains("-bolum")
            || !seen.insert(href.to_lowercase())
        {
            continue;
        }
        let mut raw = attr(&a, "title");
        if raw.is_empty() {
            raw = attr(&img, "alt");
        }
        if raw.is_empty() {
            raw = text_of(&a);
        }
        let title = clean(&raw);
        let poster = net::get_image_src(&img, BASE_URL);
        if title.is_empty() || poster.is_empty() {
            continue;
        }
        out.push(MediaItem {
            url: href,
            title,
            poster,
            provider_name: NAME.into(),
            media_type: MediaType::Series,
            ..Default::default()
        });
    }
    out
}

fn collect_episodes(
    html: &str,
    page_url: &str,
    eps: &mut Vec<EpisodeItem>,
    seen: &mut HashSet<String>,
) {
    let d = doc(html);
    for a in d.select(&sel(EP_LINKS)) {
        let href = net::absolute_url(&attr(&a, "href"), page_url);
        if href.is_empty() || !seen.insert(href.to_lowercase()) {
            continue;
        }
        let txt = net::decode_entities(&text_of(&a));
        let nums = EP_URL
            .captures(&href)
            .or_else(|| EP_TEXT.captures(&txt))
            .map(|m| {
                (
                    m[1].parse::<u32>().unwrap_or(1),
                    m[2].parse::<u32>().unwrap_or(1),
                )
            });
        let Some((s, e)) = nums else { continue };
        let (s, e) = (s.max(1), e.max(1));
        eps.push(EpisodeItem {
            title: format!("{s}. Sezon {e}. Bölüm"),
            url: href,
            season: s,
            episode: e,
        });
    }
}

fn parse_details_head(html: &str, url: &str) -> (MediaItem, Vec<String>) {
    let d = doc(html);
    let mut raw = doc_first(&d, "meta[property='og:title']")
        .map(|m| attr(&m, "content"))
        .unwrap_or_default();
    if raw.trim().is_empty() {
        raw = doc_first(&d, "h1").map(|h| text_of(&h)).unwrap_or_default();
    }
    let title = clean(if raw.trim().is_empty() { "Dizi" } else { &raw });
    let mut poster = net::absolute_url(
        &doc_first(&d, "meta[property='og:image']")
            .map(|m| attr(&m, "content"))
            .unwrap_or_default(),
        url,
    );
    if poster.is_empty() {
        poster = fallback_poster(url);
    }
    // Meta açıklaması yalnız SEO metni; gerçek özet `.tv-story` içinde.
    let desc = doc_first(&d, "div.tv-story")
        .map(|n| text_of(&n))
        .filter(|s| !s.is_empty())
        .or_else(|| doc_first(&d, "meta[name='description']").map(|m| attr(&m, "content")))
        .unwrap_or_default();
    let desc = net::decode_entities(&desc).trim().to_string();
    let year = doc_first(&d, ".title-terms a[href*='/yil/']")
        .and_then(|a| YEAR.captures(&text_of(&a)).map(|c| c[1].to_string()));
    let rating = doc_first(&d, ".title-terms .label-imdb")
        .and_then(|n| NUM.captures(&text_of(&n)).map(|c| c[1].to_string()));

    let mut seasons = Vec::new();
    let mut seen = HashSet::new();
    for a in d.select(&sel("a[href*='-sezon']")) {
        let href = net::absolute_url(&attr(&a, "href"), url);
        let lower = href.to_lowercase();
        if href.is_empty()
            || lower.contains("bolum")
            || !lower.contains("/dizi/")
            || href.eq_ignore_ascii_case(url)
            || !seen.insert(lower)
        {
            continue;
        }
        seasons.push(href);
    }

    (
        MediaItem {
            url: url.into(),
            title,
            poster,
            description: (!desc.is_empty()).then_some(desc),
            year,
            rating,
            provider_name: NAME.into(),
            media_type: MediaType::Series,
            ..Default::default()
        },
        seasons,
    )
}

/// Bölümleri zaten elde olan sezonların sayfalarını listeden çıkarır.
fn missing_seasons(seasons: Vec<String>, eps: &[EpisodeItem]) -> Vec<String> {
    let have: HashSet<u32> = eps.iter().map(|e| e.season).collect();
    seasons
        .into_iter()
        .filter(|s| {
            let no = SEASON_NO.captures(s).and_then(|c| c[1].parse::<u32>().ok());
            !matches!(no, Some(n) if have.contains(&n))
        })
        .take(MAX_SEASONS)
        .collect()
}

fn first_episode(html: &str, page_url: &str) -> Option<String> {
    let d = doc(html);
    doc_first(&d, EP_LINKS)
        .map(|a| net::absolute_url(&attr(&a, "href"), page_url))
        .filter(|s| !s.is_empty())
}

struct PlayerOption {
    url: String,
    label: String,
    rank: u8,
    preloaded: bool,
}

fn player_options(html: &str, target_url: &str) -> Vec<PlayerOption> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for opt in d.select(&sel("select option")) {
        let text = net::decode_entities(&text_of(&opt)).trim().to_string();
        if text.to_lowercase().contains("fragman") {
            continue;
        }
        let mut raw = attr(&opt, "value");
        if raw.is_empty() {
            raw = attr(&opt, "href");
        }
        if raw.is_empty() {
            continue;
        }
        let abs = net::absolute_url(&raw, target_url);
        if abs.is_empty() || !seen.insert(abs.to_lowercase()) {
            continue;
        }
        let is_current = abs
            .trim_end_matches('/')
            .eq_ignore_ascii_case(target_url.trim_end_matches('/'))
            || opt.value().attr("selected").is_some();
        let lower = text.to_lowercase();
        let rank = if lower.contains("moly+") {
            0
        } else if lower.contains("odnok") {
            1
        } else {
            2
        };
        out.push(PlayerOption {
            url: abs,
            label: if text.is_empty() {
                "Alternatif".into()
            } else {
                text
            },
            rank,
            preloaded: is_current,
        });
    }
    out
}

fn page_iframes(html: &str, page_url: &str) -> Vec<String> {
    let d = doc(html);
    d.select(&sel("iframe"))
        .map(|i| net::absolute_url(&iframe_src(&i), page_url))
        .filter(|u| {
            let l = u.to_lowercase();
            !u.is_empty() && !l.contains("youtube") && !l.contains("youtu.be")
        })
        .collect()
}

/// Moly+ sayfası gövdesini `document.write(atob(unescape("%50%43...")))` ile yazar.
fn unwrap_written_html(html: &str) -> Option<String> {
    let c = WRITE_ATOB.captures(html)?;
    let b64 = urlencoding::decode(&c[1]).ok()?;
    let decoded = try_decode_base64_utf8(&b64);
    (!decoded.is_empty()).then_some(decoded)
}

fn try_decode_base64_utf8(input: &str) -> String {
    let s = input.trim().trim_end_matches('=');
    base64::engine::general_purpose::STANDARD_NO_PAD
        .decode(s)
        .ok()
        .and_then(|b| String::from_utf8(b).ok())
        .unwrap_or_default()
}

/// Decrypts an OpenSSL `Salted__` base64 payload (CryptoJS passphrase mode).
fn decrypt_openssl_salted(b64: &str, passphrase: &str) -> Option<String> {
    let raw = base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .ok()?;
    if raw.len() < 17 || &raw[..8] != b"Salted__" {
        return None;
    }
    let salt = &raw[8..16];
    let mut ct = raw[16..].to_vec();
    let mut derived = Vec::with_capacity(48);
    let mut prev: Vec<u8> = Vec::new();
    while derived.len() < 48 {
        let mut h = Md5::new();
        h.update(&prev);
        h.update(passphrase.as_bytes());
        h.update(salt);
        prev = h.finalize().to_vec();
        derived.extend_from_slice(&prev);
    }
    let dec = Aes256CbcDec::new_from_slices(&derived[..32], &derived[32..48]).ok()?;
    let plain = dec.decrypt_padded_mut::<Pkcs7>(&mut ct).ok()?;
    String::from_utf8(plain.to_vec()).ok()
}

async fn extract_vidmoly(embed_url: &str, referer: &str) -> Option<StreamResult> {
    let html = net::get_html(embed_url, Some(referer)).await?;
    let found = VIDMOLY_SRC
        .captures(&html)
        .map(|c| c[1].to_string())
        .or_else(|| ANY_M3U8.find(&html).map(|m| m.as_str().to_string()));
    if let Some(raw) = found {
        let stream_url = net::absolute_url(&raw, embed_url);
        if !stream_url.is_empty() {
            let mut subs = net::parse_playerjs_subtitles(&html, embed_url);
            subs.extend(net::parse_html_track_tags(&html, embed_url));
            return Some(StreamResult {
                stream_url,
                referer: embed_url.into(),
                quality: "1080p HLS (VidMoly)".into(),
                is_hls: true,
                subtitles: net::normalize_subtitles(subs),
                sources: Vec::new(),
            });
        }
    }
    // Genel çözücüyü çağıran taraf dener.
    None
}

async fn extract_molystream(embed_url: &str, referer: &str) -> Option<StreamResult> {
    let html = net::get_html(embed_url, Some(referer)).await?;
    let decrypted = match CRYPTO_AES.captures(&html) {
        Some(c) => decrypt_openssl_salted(&c[1], &c[2])?,
        None => html,
    };
    let raw = FILE_URL.captures(&decrypted)?[1].to_string();
    let stream_url = net::absolute_url(&raw, embed_url);
    if stream_url.is_empty() {
        return None;
    }
    Some(StreamResult {
        stream_url,
        referer: embed_url.into(),
        quality: "1080p HLS (MolyStream)".into(),
        is_hls: true,
        subtitles: Vec::new(),
        sources: Vec::new(),
    })
}

fn labelled(res: StreamResult, label: String, fallback_ref: &str) -> StreamVariant {
    let mut v = variant_from(res, &label);
    if v.referer.is_empty() {
        v.referer = fallback_ref.to_string();
    }
    v
}

async fn resolve_option(page_url: &str, label: &str, page_html: &str) -> Option<StreamVariant> {
    for outer_url in page_iframes(page_html, page_url) {
        if outer_url.to_lowercase().contains("haydi.php") {
            if let Some(v) = V_PARAM.captures(&outer_url) {
                let unescaped = urlencoding::decode(&v[1])
                    .map(|c| c.into_owned())
                    .unwrap_or_default();
                let decoded = try_decode_base64_utf8(&unescaped);
                if let Some(ok) = OK_ID.captures(&decoded) {
                    let ok_embed = format!("https://ok.ru/videoembed/{}", &ok[1]);
                    if let Some(r) = net::resolve_embed(&ok_embed, &outer_url).await {
                        return Some(labelled(r, format!("{label} (OkRu)"), &ok_embed));
                    }
                }
            }
        }

        let Some(outer_html) = net::get_html(&outer_url, Some(page_url)).await else {
            continue;
        };
        let outer_html = unwrap_written_html(&outer_html).unwrap_or(outer_html);
        let inner = page_iframes(&outer_html, &outer_url).into_iter().next();

        if let Some(inner_url) = inner {
            let lower = inner_url.to_lowercase();
            if lower.contains("vidmoly") {
                if let Some(r) = extract_vidmoly(&inner_url, &outer_url).await {
                    let mut v = labelled(r, format!("{label} (VidMoly)"), &inner_url);
                    v.referer = inner_url.clone();
                    return Some(v);
                }
            } else if lower.contains("molystream") {
                if let Some(r) = extract_molystream(&inner_url, &outer_url).await {
                    return Some(labelled(r, format!("{label} (MolyStream)"), &inner_url));
                }
            }
            if let Some(r) = net::resolve_embed(&inner_url, &outer_url).await {
                return Some(labelled(r, label.to_string(), &inner_url));
            }
        }

        if let Some(r) = net::extract_be_player_from_html(&outer_html, &outer_url) {
            return Some(labelled(r, label.to_string(), &outer_url));
        }
    }
    None
}

#[async_trait::async_trait]
impl MediaProvider for DizipubProvider {
    fn id(&self) -> &'static str {
        "dizipub"
    }
    fn name(&self) -> &'static str {
        NAME
    }
    fn priority(&self) -> u8 {
        2
    }
    fn supports_series(&self) -> bool {
        true
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        if query.trim().is_empty() {
            return Vec::new();
        }
        let matches = search_index(query).await;
        let base = format!("{BASE_URL}/");
        let base_ref = base.as_str();
        let tasks = matches.into_iter().map(|(title, url)| async move {
            let html =
                tokio::time::timeout(Duration::from_secs(4), net::get_html(&url, Some(base_ref)))
                    .await
                    .ok()
                    .flatten()
                    .unwrap_or_default();
            let mut poster = OG_IMAGE
                .captures(&html)
                .map(|c| net::absolute_url(&c[1], &url))
                .unwrap_or_default();
            if poster.is_empty() {
                poster = fallback_poster(&url);
            }
            let year = RELEASE_YEAR.captures(&html).map(|c| c[1].to_string());
            MediaItem {
                url,
                title,
                poster,
                year,
                provider_name: NAME.into(),
                media_type: MediaType::Series,
                ..Default::default()
            }
        });
        join_all(tasks).await
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        match net::get_html(&format!("{BASE_URL}/"), None).await {
            Some(h) => parse_popular(&h),
            None => Vec::new(),
        }
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(&format!("{BASE_URL}/"))).await?;
        let (mut item, seasons) = parse_details_head(&html, url);
        let mut eps = Vec::new();
        let mut seen = HashSet::new();
        collect_episodes(&html, url, &mut eps, &mut seen);

        let seasons = missing_seasons(seasons, &eps);
        for batch in seasons.chunks(SEASON_BATCH) {
            let pages = join_all(batch.iter().map(|s| net::get_html(s, Some(url)))).await;
            for (s, h) in batch.iter().zip(pages) {
                if let Some(h) = h {
                    collect_episodes(&h, s, &mut eps, &mut seen);
                }
            }
        }
        eps.sort_by_key(|e| (e.season, e.episode));
        item.episodes = eps;
        Some(item)
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut target_url = url.to_string();
        let mut html = net::get_html(&target_url, Some(&format!("{BASE_URL}/"))).await?;

        let lower = target_url.to_lowercase();
        if lower.contains("/diziler/") || lower.contains("/dizi/") {
            if let Some(ep) = first_episode(&html, &target_url) {
                if let Some(ep_html) = net::get_html(&ep, Some(&target_url)).await {
                    if !ep_html.is_empty() {
                        html = ep_html;
                        target_url = ep;
                    }
                }
            }
        }

        let mut options = player_options(&html, &target_url);
        if options.is_empty() {
            options.push(PlayerOption {
                url: target_url.clone(),
                label: "DiziBOX Player".into(),
                rank: 0,
                preloaded: true,
            });
        }
        options.sort_by_key(|o| o.rank);

        let target_ref = target_url.as_str();
        let html_ref = html.as_str();
        let tasks = options.into_iter().take(4).map(|opt| async move {
            let page_html = if opt.preloaded {
                html_ref.to_string()
            } else {
                net::get_html(&opt.url, Some(target_ref)).await?
            };
            let v = tokio::time::timeout(
                Duration::from_secs(10),
                resolve_option(&opt.url, &opt.label, &page_html),
            )
            .await
            .ok()??;
            Some((v, opt.rank))
        });
        let mut resolved: Vec<(StreamVariant, u8)> =
            join_all(tasks).await.into_iter().flatten().collect();
        resolved.sort_by_key(|(_, r)| *r);

        let mut variants = Vec::new();
        for (v, rank) in resolved {
            // Prefer VidMoly / OkRu over the DBX Pro raw-playlist wrapper.
            if rank == 2 && !variants.is_empty() {
                continue;
            }
            variants.push(v);
        }
        build_result(variants)
    }
}

/// Parsers run on saved pages (`cargo run --example fixturegrab` refreshes them).
#[cfg(test)]
mod fixture_tests {
    use super::*;
    use crate::providers::common::fixture_support::*;

    const HOME: &str = include_str!("../../tests/fixtures/dizipub/home.html");
    const SERIES: &str = include_str!("../../tests/fixtures/dizipub/series.html");
    const EPISODE: &str = include_str!("../../tests/fixtures/dizipub/episode.html");
    const SERIES_URL: &str = "https://www.dizibox.live/diziler/fool-night/";
    const EPISODE_URL: &str = "https://www.dizibox.live/fool-night-1-sezon-1-bolum-izle/";

    #[test]
    fn home_cards() {
        let cards = parse_popular(HOME);
        assert_cards(&cards, 5);
        assert!(
            cards.iter().any(|c| c.url == SERIES_URL),
            "the saved series is not on the home page"
        );
    }

    #[test]
    fn series_page() {
        let (item, seasons) = parse_details_head(SERIES, SERIES_URL);
        assert_eq!(item.title, "Fool Night");
        assert!(is_abs_url(&item.poster));
        assert!(item.year.is_some(), "no year");
        let desc = item.description.unwrap_or_default();
        assert!(!desc.is_empty() && !desc.contains("Full HD izle"), "{desc}");
        let mut eps = Vec::new();
        collect_episodes(SERIES, SERIES_URL, &mut eps, &mut HashSet::new());
        assert_episodes(&eps);
        // Sayfadaki sezon yeniden istenmez.
        assert!(missing_seasons(seasons, &eps).is_empty());
    }

    #[test]
    fn season_pages_to_fetch() {
        let ep = |season| EpisodeItem {
            season,
            episode: 1,
            ..Default::default()
        };
        let all: Vec<String> = (1..=70)
            .map(|n| format!("https://www.dizibox.live/dizi/x/{n}-sezon-x/"))
            .collect();
        let rest = missing_seasons(all, &[ep(1), ep(3)]);
        assert_eq!(rest.len(), MAX_SEASONS);
        assert!(rest[0].contains("/2-sezon-") && rest[1].contains("/4-sezon-"));
    }

    #[test]
    fn moly_wrapper_is_decoded() {
        // "<iframe src="https://vidmoly.biz/embed-abc.html"></iframe>"
        let page = r#"<script type="text/javascript">document.write(atob(unescape("%50%47%6c%6d%63%6d%46%74%5a%53%42%7a%63%6d%4d%39%49%6d%68%30%64%48%42%7a%4f%69%38%76%64%6d%6c%6b%62%57%39%73%65%53%35%69%61%58%6f%76%5a%57%31%69%5a%57%51%74%59%57%4a%6a%4c%6d%68%30%62%57%77%69%50%6a%77%76%61%57%5a%79%59%57%31%6c%50%67%3d%3d")));</script>"#;
        let html = unwrap_written_html(page).expect("wrapper not decoded");
        assert_eq!(
            page_iframes(&html, "https://www.dizibox.live/player/moly/moly.php"),
            vec!["https://vidmoly.biz/embed-abc.html".to_string()]
        );
        assert!(unwrap_written_html("<iframe src='x'></iframe>").is_none());
    }

    #[test]
    fn episode_players() {
        let options = player_options(EPISODE, EPISODE_URL);
        assert!(!options.is_empty(), "no player options");
        assert!(options
            .iter()
            .all(|o| is_abs_url(&o.url) && !o.label.is_empty()));
        assert!(
            !page_iframes(EPISODE, EPISODE_URL).is_empty(),
            "no player iframe"
        );
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_dizibox() {
        let p = DizipubProvider;
        let t = std::time::Instant::now();
        let popular = p.get_popular().await;
        println!("popüler: {} ({:?})", popular.len(), t.elapsed());
        assert_cards(&popular, 5);

        let t = std::time::Instant::now();
        let found = p.search("Grey's Anatomy").await;
        println!("arama: {} ({:?})", found.len(), t.elapsed());
        assert_cards(&found, 1);

        let t = std::time::Instant::now();
        let item = p.get_details(&found[0].url).await.expect("ayrıntı yok");
        let seasons: HashSet<u32> = item.episodes.iter().map(|e| e.season).collect();
        println!(
            "{}: {} bölüm, {} sezon, yıl {:?}, afiş {} ({:?})",
            item.title,
            item.episodes.len(),
            seasons.len(),
            item.year,
            item.poster,
            t.elapsed()
        );
        assert_episodes(&item.episodes);

        let t = std::time::Instant::now();
        // Eski bölümlerin VidMoly kopyaları silinmiş olabiliyor; son bölüm denenir.
        let last = item.episodes.last().expect("bölüm yok");
        let res = p.extract_stream(&last.url).await.expect("akış yok");
        println!("akış: {} kaynak ({:?})", res.sources.len(), t.elapsed());
        for v in &res.sources {
            let status = net::client()
                .get(&v.stream_url)
                .header(reqwest::header::REFERER, &v.referer)
                .send()
                .await
                .map(|r| r.status().as_u16())
                .unwrap_or(0);
            println!(
                "  {} [{}] alt yazı {} → HTTP {status} {}",
                v.label,
                v.quality,
                v.subtitles.len(),
                v.stream_url
            );
            assert!(is_abs_url(&v.stream_url));
        }
    }
}
