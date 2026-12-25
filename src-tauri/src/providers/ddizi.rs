//! ddizi.tel — Turkish and foreign series provider.
//!
//! Endpoints:
//! - Popular: `/` (homepage cards paired with sidebar `/diziler/` links) with
//!   `/yeni-eklenenler10` fallback.
//! - Search: `POST /arama/` with form field `arama=<query>`.
//! - Details: `/diziler/<id>/<slug>` (paginated via `/sayfa-<n>`), or `/izle/`
//!   episode pages which link back to their parent `/diziler/` page.
//! - Stream: `/izle/<id>/<slug>.htm` (plus optional `.parts` tabs such as
//!   `Türkçe Dublaj` / `Türkçe Altyazılı`) embeds `/player/oynat/<hash>`,
//!   which carries JWPlayer `sources: [{file: "...", label: "...", type: "..."}]`
//!   (and `<meta name="referrer" content="no-referrer">` for CDN hosts like
//!   `video.twimg.com` that reject third-party `Referer` headers).

use std::collections::HashSet;
use std::time::Duration;

use futures::future::join_all;
use futures::stream::{self, StreamExt};
use once_cell::sync::Lazy;
use regex::Regex;
use scraper::{ElementRef, Html};

use crate::models::{
    EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant, SubtitleTrack,
};
use crate::net;
use crate::providers::common::{
    attr, build_result, doc, doc_first, first, guess_is_hls, iframe_src, image_of, sel, text_of,
    variant_from,
};
use crate::providers::trait_def::MediaProvider;

pub struct DdiziProvider;

const BASE: &str = "https://www.ddizi.tel";
const NAME: &str = "DDizi";
// Sayfa başına 10 bölüm: uzun diziler 15+ sayfa tutar.
const MAX_EXTRA_PAGES: usize = 60;
/// Aynı anda çekilen bölüm sayfası sayısı.
const PAGE_FETCHES: usize = 8;
const MAX_PART_TABS: usize = 4;

static TRAILING_SITE_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?i)\s*(?:\|\s*ddizi.*|son\s+b[öo]l[üu]m(?:\s+izle)?(?:\s+hd\d*)?|izle(?:\s+hd\d*)?)$",
    )
    .unwrap()
});
static EP_SE_SUFFIX_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)\s+\d+\.?\s*sezon\b.*$").unwrap());
static EP_NUM_SUFFIX_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)\s+\d+\.?\s*b[öo]l[üu]m\b.*$").unwrap());
static DATE_SUFFIX_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?i)\s+\d{1,2}\s+(?:ocak|[şs]ubat|mart|nisan|may[ıi]s|haziran|temmuz|a[ğg]ustos|eyl[üu]l|ekim|kas[ıi]m|aral[ıi]k)(?:\s+\d{4})?\b.*$",
    )
    .unwrap()
});
static TRAILING_TAG_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)\s+(?:final|sezon\s+finali|fragman[ıi]?|son\s+b[öo]l[üu]m|izle).*$").unwrap()
});
static HAS_EXPLICIT_EP_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)(?:\d+\.?\s*(?:sezon|b[öo]l[üu]m|season|episode)|(?:-sezon-\d+-bolum)|(?:\d+\s*x\s*\d+)|(?:/s\d+e\d+))")
        .unwrap()
});
static PAGE_NUM_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"/sayfa-(\d+)(?:[/?#]|$)").unwrap());
static SOURCES_ARRAY_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?is)\bsources\s*:\s*\[([\s\S]*?)\]").unwrap());
static TRACKS_ARRAY_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?is)\btracks\s*:\s*\[([\s\S]*?)\]").unwrap());
static JS_OBJECT_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\{([^{}]*)\}").unwrap());
static FILE_FIELD_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)\bfile\s*:\s*(?:"([^"]+)"|'([^']+)')"#).unwrap());
static LABEL_FIELD_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)\blabel\s*:\s*(?:"([^"]*)"|'([^']*)')"#).unwrap());
static TYPE_FIELD_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)\btype\s*:\s*(?:"([^"]*)"|'([^']*)')"#).unwrap());
static KIND_FIELD_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)\bkind\s*:\s*(?:"([^"]*)"|'([^']*)')"#).unwrap());
static NO_REFERRER_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r#"(?i)<meta\b[^>]*name\s*=\s*["']referrer["'][^>]*content\s*=\s*["']no-referrer["']"#,
    )
    .unwrap()
});
static LD_IMAGE_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r#""image"\s*:\s*"([^"]+)""#).unwrap());
static LD_DESC_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#""description"\s*:\s*"([^"]+)""#).unwrap());

fn series_item(
    url: String,
    title: String,
    poster: String,
    description: Option<String>,
) -> MediaItem {
    MediaItem {
        title,
        url,
        poster,
        description,
        media_type: MediaType::Series,
        provider_name: NAME.into(),
        ..Default::default()
    }
}

/// Removes DDizi title suffixes like `"son bölüm izle"`, `"izle"`, `"| Ddizi"`.
fn strip_ddizi_suffix(raw: &str) -> String {
    let mut s = net::clean_title(raw);
    loop {
        let next = TRAILING_SITE_RE.replace(&s, "").trim().to_string();
        if next == s {
            break;
        }
        s = next;
    }
    s
}

/// Extracts a clean series title from an episode card title such as
/// `"Yeraltı 26.Bölüm"`, `"Dark 3.Sezon 8.Bölüm"`, or `"Müge Anlı 10 Aralık 2026"`.
fn strip_episode_suffix(raw: &str) -> String {
    let mut s = strip_ddizi_suffix(raw);
    s = EP_SE_SUFFIX_RE.replace(&s, "").trim().to_string();
    s = EP_NUM_SUFFIX_RE.replace(&s, "").trim().to_string();
    s = DATE_SUFFIX_RE.replace(&s, "").trim().to_string();
    s = TRAILING_TAG_RE.replace(&s, "").trim().to_string();
    s
}

/// Bağlantının kendi metni. Küçük resmin üstündeki bölüm etiketi
/// (`span.bolum-etiket`) başlığa karışmasın diye alt öğeler sayılmaz.
fn link_text(a: &ElementRef<'_>) -> String {
    let own = a
        .children()
        .filter_map(|n| n.value().as_text().map(|t| t.to_string()))
        .collect::<Vec<_>>()
        .join(" ");
    let own = own.split_whitespace().collect::<Vec<_>>().join(" ");
    if !own.is_empty() {
        return own;
    }
    let title = attr(a, "title");
    if title.is_empty() {
        text_of(a)
    } else {
        title
    }
}

fn unescape_js_string(raw: &str) -> String {
    net::decode_entities(raw)
        .replace(r"\/", "/")
        .replace(r"\u0026", "&")
        .replace(r"\u002F", "/")
        .replace(r"\u002f", "/")
        .replace(r"\u003d", "=")
        .replace(r"\u003D", "=")
        .replace(r"\u003f", "?")
        .replace(r"\u003F", "?")
        .trim()
        .to_string()
}

fn capture_field(re: &Regex, obj: &str) -> Option<String> {
    let caps = re.captures(obj)?;
    let raw = caps
        .get(1)
        .or_else(|| caps.get(2))
        .map(|m| m.as_str())
        .unwrap_or("");
    let cleaned = unescape_js_string(raw);
    (!cleaned.is_empty()).then_some(cleaned)
}

/// Collects `(normalized_title, clean_title, series_url)` from the sidebar series list.
fn parse_sidebar_series(d: &Html) -> Vec<(String, String, String)> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for a in d.select(&sel("ul.list_ li a[href*='/diziler/']")) {
        let url = net::absolute_url(&attr(&a, "href"), BASE);
        if url.is_empty() || !seen.insert(url.clone()) {
            continue;
        }
        let title = strip_ddizi_suffix(&text_of(&a));
        let norm = net::normalize_title(&title);
        if !title.is_empty() && !norm.is_empty() {
            out.push((norm, title, url));
        }
    }
    out
}

fn fold_words(raw: &str) -> Vec<String> {
    // Unlike `net::normalize_title`, years are kept ("MasterChef 2026" has two words).
    raw.split(|c: char| !c.is_alphanumeric())
        .map(|w| {
            w.chars()
                .map(|ch| match ch {
                    'ı' | 'İ' | 'I' => 'i',
                    'ğ' | 'Ğ' => 'g',
                    'ü' | 'Ü' => 'u',
                    'ş' | 'Ş' => 's',
                    'ö' | 'Ö' => 'o',
                    'ç' | 'Ç' => 'c',
                    other => other.to_ascii_lowercase(),
                })
                .collect::<String>()
        })
        .filter(|w| !w.is_empty())
        .collect()
}

/// Matches a cleaned episode-card title to its canonical sidebar `/diziler/` entry.
fn match_sidebar_series<'a>(
    cleaned_title: &str,
    sidebar: &'a [(String, String, String)],
) -> Option<(&'a str, &'a str)> {
    let norm = net::normalize_title(cleaned_title);
    if norm.is_empty() {
        return None;
    }
    // 1. Exact normalized title match.
    if let Some((_, title, url)) = sidebar.iter().find(|(sn, _, _)| sn == &norm) {
        return Some((title.as_str(), url.as_str()));
    }
    // 2. Multi-word prefix or word-subset match
    //    (e.g. "Müge Anlı" -> "Müge Anlı ile Tatlı Sert",
    //     "MasterChef 2026" -> "MasterChef Türkiye 2026").
    let words = fold_words(cleaned_title);
    if words.len() >= 2 {
        if let Some((_, title, url)) = sidebar.iter().find(|(_, st, _)| {
            let s_words = fold_words(st);
            s_words.starts_with(&words)
        }) {
            return Some((title.as_str(), url.as_str()));
        }
        if let Some((_, title, url)) = sidebar.iter().find(|(_, st, _)| {
            let s_words = fold_words(st);
            words.iter().all(|w| s_words.contains(w))
        }) {
            return Some((title.as_str(), url.as_str()));
        }
    }
    None
}

/// Parses popular cards from `/` (`.dizi-boxpost`) or `/yeni-eklenenler10` (`.dizi-boxpost-cat`).
fn parse_popular(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let sidebar = parse_sidebar_series(&d);
    let mut seen_urls = HashSet::new();
    let mut seen_titles = HashSet::new();
    let mut items = Vec::new();

    for card in d.select(&sel(".dizi-boxpost, .content_ .dizi-boxpost-cat")) {
        let Some(a) = first(&card, "a[href]") else {
            continue;
        };
        let raw_url = net::absolute_url(&attr(&a, "href"), BASE);
        if !(raw_url.contains("/izle/") || raw_url.contains("/diziler/")) {
            continue;
        }
        let poster = image_of(first(&card, "img"), BASE);
        let raw_text = link_text(&a);
        let (title, url) = if raw_url.contains("/diziler/") {
            (strip_ddizi_suffix(&raw_text), raw_url)
        } else {
            let cleaned = strip_episode_suffix(&raw_text);
            if let Some((canon_title, canon_url)) = match_sidebar_series(&cleaned, &sidebar) {
                (canon_title.to_string(), canon_url.to_string())
            } else {
                (cleaned, raw_url)
            }
        };
        let norm = net::normalize_title(&title);
        if title.is_empty()
            || norm.is_empty()
            || !seen_urls.insert(url.clone())
            || !seen_titles.insert(norm)
        {
            continue;
        }
        items.push(series_item(url, title, poster, None));
    }

    items
}

/// Parses search results returned by `POST /arama/` (`arama=<q>`).
fn parse_search(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut seen = HashSet::new();
    let cards: Vec<_> = {
        let scoped: Vec<_> = d.select(&sel(".content_ .dizi-boxpost-cat")).collect();
        if scoped.is_empty() {
            d.select(&sel(".dizi-boxpost-cat")).collect()
        } else {
            scoped
        }
    };

    cards
        .into_iter()
        .filter_map(|card| {
            let a = first(&card, "a[href]")?;
            let url = net::absolute_url(&attr(&a, "href"), BASE);
            if !(url.contains("/diziler/") || url.contains("/izle/")) || !seen.insert(url.clone()) {
                return None;
            }
            let raw_title = link_text(&a);
            let title = if url.contains("/diziler/") {
                strip_ddizi_suffix(&raw_title)
            } else {
                strip_episode_suffix(&raw_title)
            };
            if title.is_empty() {
                return None;
            }
            let poster = image_of(first(&card, "img"), BASE);
            let description = first(&card, "p")
                .map(|p| text_of(&p))
                .filter(|s| !s.is_empty() && !s.starts_with("Toplam "));
            Some(series_item(url, title, poster, description))
        })
        .collect()
}

struct ParsedEpisode {
    title: String,
    url: String,
    season: u32,
    episode: u32,
    has_explicit_num: bool,
}

fn parse_episodes_from_doc(d: &Html) -> (Vec<ParsedEpisode>, String, Option<String>) {
    let mut episodes = Vec::new();
    let mut poster = String::new();
    let mut description = None;
    let cards: Vec<_> = {
        let scoped: Vec<_> = d.select(&sel(".content_ .dizi-boxpost-cat")).collect();
        if scoped.is_empty() {
            d.select(&sel(".dizi-boxpost-cat")).collect()
        } else {
            scoped
        }
    };

    for card in cards {
        let Some(a) = first(&card, "a[href]") else {
            continue;
        };
        let ep_url = net::absolute_url(&attr(&a, "href"), BASE);
        if !ep_url.contains("/izle/") {
            continue;
        }
        if poster.is_empty() {
            poster = image_of(first(&card, "img"), BASE);
        }
        if description.is_none() {
            description = first(&card, "p")
                .map(|p| text_of(&p))
                .filter(|s| !s.is_empty());
        }
        let raw_title = link_text(&a);
        let ep_title = strip_ddizi_suffix(&raw_title);
        if ep_title.is_empty() {
            continue;
        }
        let has_explicit_num =
            HAS_EXPLICIT_EP_RE.is_match(&ep_title) || HAS_EXPLICIT_EP_RE.is_match(&ep_url);
        let (season, episode) = net::parse_episode_numbers(&ep_title, &ep_url);
        episodes.push(ParsedEpisode {
            title: ep_title,
            url: ep_url,
            season,
            episode,
            has_explicit_num,
        });
    }

    (episodes, poster, description)
}

fn parse_pagination_urls(d: &Html, current_url: &str) -> Vec<String> {
    let mut pages: Vec<(u32, String)> = Vec::new();
    let mut seen = HashSet::new();
    seen.insert(current_url.to_string());

    for a in d.select(&sel("ul.pagination a[href]")) {
        let href = net::absolute_url(&attr(&a, "href"), BASE);
        let Some(caps) = PAGE_NUM_RE.captures(&href) else {
            continue;
        };
        let Ok(page_num) = caps[1].parse::<u32>() else {
            continue;
        };
        if page_num == 0 || !seen.insert(href.clone()) {
            continue;
        }
        pages.push((page_num, href));
    }

    pages.sort_by_key(|(n, _)| *n);
    pages
        .into_iter()
        .take(MAX_EXTRA_PAGES)
        .map(|(_, u)| u)
        .collect()
}

fn finalize_episodes(raw: Vec<ParsedEpisode>) -> Vec<EpisodeItem> {
    let mut seen = HashSet::new();
    let unique: Vec<ParsedEpisode> = raw
        .into_iter()
        .filter(|e| seen.insert(e.url.clone()))
        .collect();
    let total = unique.len() as u32;
    let mut out: Vec<EpisodeItem> = unique
        .into_iter()
        .enumerate()
        .map(|(idx, e)| {
            let episode = if e.has_explicit_num {
                e.episode.max(1)
            } else {
                total.saturating_sub(idx as u32).max(1)
            };
            EpisodeItem {
                title: e.title,
                url: e.url,
                season: e.season.max(1),
                episode,
            }
        })
        .collect();
    out.sort_by_key(|e| (e.season, e.episode));
    out
}

/// Parses a `/diziler/<id>/<slug>` series page, returning `(MediaItem, extra_page_urls)`.
fn parse_series_page(html: &str, url: &str) -> (MediaItem, Vec<String>, Vec<ParsedEpisode>) {
    let d = doc(html);
    let breadcrumb_title = d
        .select(&sel(".breadcrumbX li"))
        .next_back()
        .map(|li| strip_ddizi_suffix(&text_of(&li)))
        .filter(|s| !s.is_empty());
    let head_title = doc_first(&d, "title")
        .map(|t| strip_ddizi_suffix(&text_of(&t)))
        .filter(|s| !s.is_empty());
    let title = breadcrumb_title
        .or(head_title)
        .unwrap_or_else(|| "Dizi".into());

    let (parsed_eps, poster, card_desc) = parse_episodes_from_doc(&d);
    let meta_desc = doc_first(&d, "meta[name=description], meta[name=DESCRIPTION]")
        .map(|m| net::decode_entities(&attr(&m, "content")))
        .filter(|s| !s.is_empty() && !s.starts_with("Ddizi, dizi izle"));
    let description = card_desc.or(meta_desc);
    let extra_pages = parse_pagination_urls(&d, url);

    let item = MediaItem {
        title,
        url: url.to_string(),
        poster,
        description,
        media_type: MediaType::Series,
        provider_name: NAME.into(),
        ..Default::default()
    };
    (item, extra_pages, parsed_eps)
}

/// Finds the canonical `/diziler/...` series link on an `/izle/...` episode page.
fn parse_episode_series_link(html: &str) -> Option<String> {
    let d = doc(html);
    doc_first(
        &d,
        ".breadcrumbX a[href*='/diziler/'], .dizi_content a[href*='/diziler/']",
    )
    .map(|a| net::absolute_url(&attr(&a, "href"), BASE))
    .filter(|u| u.contains("/diziler/"))
}

/// Fallback detail parser when an `/izle/...` page has no parent `/diziler/` link.
fn parse_single_episode_details(html: &str, url: &str) -> MediaItem {
    let d = doc(html);
    let raw_h1 = doc_first(&d, ".dizi_content h1, h1")
        .map(|h| strip_ddizi_suffix(&text_of(&h)))
        .unwrap_or_default();
    let title = {
        let s = strip_episode_suffix(&raw_h1);
        if s.is_empty() {
            "Dizi".into()
        } else {
            s
        }
    };
    let poster = LD_IMAGE_RE
        .captures(html)
        .map(|c| net::absolute_url(&unescape_js_string(&c[1]), BASE))
        .unwrap_or_default();
    let description = LD_DESC_RE
        .captures(html)
        .map(|c| unescape_js_string(&c[1]))
        .filter(|s| !s.is_empty());
    let (season, episode) = net::parse_episode_numbers(&raw_h1, url);
    let ep_title = if raw_h1.is_empty() {
        format!("{season}. Sezon {episode}. Bölüm")
    } else {
        raw_h1
    };
    MediaItem {
        title,
        url: url.to_string(),
        poster,
        description,
        media_type: MediaType::Series,
        provider_name: NAME.into(),
        episodes: vec![EpisodeItem {
            title: ep_title,
            url: url.to_string(),
            season,
            episode,
        }],
        ..Default::default()
    }
}

struct EpisodePageEmbeds {
    /// `(embed_url, page_url, label, is_trailer)`
    embeds: Vec<(String, String, String, bool)>,
    /// `(tab_url, tab_label)`
    part_tabs: Vec<(String, String)>,
}

fn is_trailer_label(label: &str) -> bool {
    label.to_lowercase().contains("fragman")
}

fn parse_episode_embeds(
    html: &str,
    page_url: &str,
    override_label: Option<&str>,
) -> EpisodePageEmbeds {
    let d = doc(html);
    let active_label = override_label
        .map(str::to_string)
        .or_else(|| {
            doc_first(&d, ".parts a.active")
                .map(|a| text_of(&a))
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| "Tek Parça".into());
    let is_trailer = is_trailer_label(&active_label);

    let mut seen = HashSet::new();
    let mut embeds = Vec::new();
    let iframes: Vec<_> = {
        let primary: Vec<_> = d.select(&sel(".video-g iframe")).collect();
        if primary.is_empty() {
            d.select(&sel(".content_ iframe")).collect()
        } else {
            primary
        }
    };

    for iframe in iframes {
        let raw = iframe_src(&iframe);
        let abs = net::absolute_url(&raw, page_url);
        if abs.is_empty()
            || abs.contains("/player/telif/")
            || net::is_youtube_url(&abs)
            || !seen.insert(abs.to_ascii_lowercase())
        {
            continue;
        }
        embeds.push((abs, page_url.to_string(), active_label.clone(), is_trailer));
    }

    let mut seen_tabs = HashSet::new();
    seen_tabs.insert(page_url.to_ascii_lowercase());
    let mut part_tabs = Vec::new();
    for a in d.select(&sel(".parts a[href]")) {
        let href = net::absolute_url(&attr(&a, "href"), page_url);
        if href.is_empty()
            || !href.contains("/izle/")
            || !seen_tabs.insert(href.to_ascii_lowercase())
        {
            continue;
        }
        let label = text_of(&a);
        part_tabs.push((
            href,
            if label.is_empty() {
                "Alternatif".into()
            } else {
                label
            },
        ));
    }

    EpisodePageEmbeds { embeds, part_tabs }
}

/// Extracts JWPlayer subtitle tracks (`tracks: [{file: "...", label: "...", kind: "captions"}]`).
fn parse_player_subtitles(html: &str, player_url: &str) -> Vec<SubtitleTrack> {
    let mut subs = net::parse_playerjs_subtitles(html, player_url);
    subs.extend(net::parse_html_track_tags(html, player_url));

    for array_caps in TRACKS_ARRAY_RE.captures_iter(html) {
        let body = &array_caps[1];
        for obj_caps in JS_OBJECT_RE.captures_iter(body) {
            let obj = &obj_caps[1];
            let kind = capture_field(&KIND_FIELD_RE, obj).unwrap_or_default();
            if !kind.is_empty()
                && !kind.eq_ignore_ascii_case("captions")
                && !kind.eq_ignore_ascii_case("subtitles")
            {
                continue;
            }
            let Some(file) = capture_field(&FILE_FIELD_RE, obj) else {
                continue;
            };
            let abs = net::absolute_url(&file, player_url);
            if abs.is_empty() {
                continue;
            }
            let label = capture_field(&LABEL_FIELD_RE, obj).unwrap_or_else(|| "Altyazı".into());
            let language = net::guess_language_code(&label);
            subs.push(SubtitleTrack {
                file: abs,
                label,
                language,
                default: false,
            });
        }
    }

    net::normalize_subtitles(subs)
}

fn should_omit_referer(html: &str, stream_url: &str) -> bool {
    if NO_REFERRER_RE.is_match(html) {
        return true;
    }
    let lower = stream_url.to_ascii_lowercase();
    lower.contains("video.twimg.com") || lower.contains("googlevideo.com")
}

/// Extracts JWPlayer inline `sources: [{file: "...", label: "...", type: "..."}]`
/// from a DDizi `/player/oynat/<hash>` iframe document.
fn parse_player_sources(html: &str, player_url: &str, tab_label: &str) -> Vec<StreamVariant> {
    let subtitles = parse_player_subtitles(html, player_url);
    let mut seen = HashSet::new();
    let mut variants = Vec::new();

    for array_caps in SOURCES_ARRAY_RE.captures_iter(html) {
        let body = &array_caps[1];
        for obj_caps in JS_OBJECT_RE.captures_iter(body) {
            let obj = &obj_caps[1];
            let Some(file) = capture_field(&FILE_FIELD_RE, obj) else {
                continue;
            };
            let abs = net::absolute_url(&file, player_url);
            if abs.is_empty() || net::is_youtube_url(&abs) || !seen.insert(abs.to_ascii_lowercase())
            {
                continue;
            }
            let raw_type = capture_field(&TYPE_FIELD_RE, obj).unwrap_or_default();
            let raw_label = capture_field(&LABEL_FIELD_RE, obj).unwrap_or_default();
            let type_lower = raw_type.to_ascii_lowercase();
            let is_hls =
                if type_lower == "hls" || type_lower == "m3u8" || type_lower.contains("mpegurl") {
                    true
                } else if type_lower == "mp4" || type_lower == "video/mp4" {
                    false
                } else {
                    guess_is_hls(&abs)
                };

            let quality = if !raw_label.is_empty() && !raw_label.eq_ignore_ascii_case("auto") {
                raw_label
            } else if is_hls {
                "HLS".into()
            } else {
                "MP4".into()
            };

            let label = if tab_label.is_empty() || tab_label.eq_ignore_ascii_case("Tek Parça") {
                format!("{NAME} {quality}")
            } else {
                format!("{tab_label} ({quality})")
            };

            let referer = if should_omit_referer(html, &abs) {
                String::new()
            } else {
                player_url.to_string()
            };

            variants.push(StreamVariant {
                label,
                stream_url: abs,
                referer,
                quality,
                is_hls,
                subtitles: subtitles.clone(),
            });
        }
    }

    variants
}

async fn resolve_embed_candidate(
    embed_url: String,
    page_url: String,
    label: String,
) -> Vec<StreamVariant> {
    if embed_url.contains("/player/telif/") || net::is_youtube_url(&embed_url) {
        return Vec::new();
    }

    if embed_url.contains("ddizi.") && embed_url.contains("/player/") {
        if let Some(body) = net::get_html(&embed_url, Some(&page_url)).await {
            let inline = parse_player_sources(&body, &embed_url, &label);
            if !inline.is_empty() {
                return inline;
            }
            // Check for a nested third-party iframe inside the player page.
            let nested: Vec<String> = {
                let d = doc(&body);
                d.select(&sel("iframe"))
                    .map(|f| net::absolute_url(&iframe_src(&f), &embed_url))
                    .filter(|u| {
                        !u.is_empty() && !u.contains("/player/telif/") && !net::is_youtube_url(u)
                    })
                    .collect()
            };
            if let Some(inner) = nested.into_iter().next() {
                if let Ok(Some(res)) = tokio::time::timeout(
                    Duration::from_secs(8),
                    net::resolve_embed(&inner, &embed_url),
                )
                .await
                {
                    return vec![variant_from(res, &label)];
                }
            }
        }
    }

    tokio::time::timeout(
        Duration::from_secs(8),
        net::resolve_embed(&embed_url, &page_url),
    )
    .await
    .ok()
    .flatten()
    .map(|res| vec![variant_from(res, &label)])
    .unwrap_or_default()
}

async fn extract_episode_stream(ep_url: &str, html: &str) -> Option<StreamResult> {
    let primary = parse_episode_embeds(html, ep_url, None);
    let mut all_candidates = primary.embeds;

    // Fetch alternate audio/part tabs (e.g. Türkçe Dublaj + Türkçe Altyazılı) in parallel.
    if !primary.part_tabs.is_empty() {
        let tab_tasks = primary.part_tabs.into_iter().take(MAX_PART_TABS).map(
            |(tab_url, tab_label)| async move {
                let body = net::get_html(&tab_url, Some(ep_url)).await?;
                Some(parse_episode_embeds(&body, &tab_url, Some(&tab_label)).embeds)
            },
        );
        for extra in join_all(tab_tasks).await.into_iter().flatten() {
            all_candidates.extend(extra);
        }
    }

    // Deduplicate candidate embed URLs while keeping order.
    let mut seen_embeds = HashSet::new();
    all_candidates.retain(|(u, _, _, _)| seen_embeds.insert(u.to_ascii_lowercase()));

    let resolve_tasks = all_candidates.into_iter().take(6).map(
        |(embed_url, page_url, label, is_trailer)| async move {
            let variants = resolve_embed_candidate(embed_url, page_url, label).await;
            variants
                .into_iter()
                .map(|v| (is_trailer, v))
                .collect::<Vec<_>>()
        },
    );

    let mut tagged: Vec<(bool, StreamVariant)> = join_all(resolve_tasks)
        .await
        .into_iter()
        .flatten()
        .collect();

    // Prefer non-trailer over trailer, and adaptive HLS over progressive MP4.
    tagged.sort_by_key(|(is_trailer, v)| (*is_trailer, !v.is_hls));
    let variants: Vec<StreamVariant> = tagged.into_iter().map(|(_, v)| v).collect();
    build_result(variants)
}

#[async_trait::async_trait]
impl MediaProvider for DdiziProvider {
    fn id(&self) -> &'static str {
        "ddizi"
    }

    fn name(&self) -> &'static str {
        NAME
    }

    fn priority(&self) -> u8 {
        4
    }

    fn supports_series(&self) -> bool {
        true
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let q = query.trim();
        if q.is_empty() {
            return Vec::new();
        }
        net::post_form(&format!("{BASE}/arama/"), &[("arama", q)], Some(BASE))
            .await
            .map(|h| parse_search(&h))
            .unwrap_or_default()
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let mut items = net::get_html(&format!("{BASE}/"), Some(BASE))
            .await
            .map(|h| parse_popular(&h))
            .unwrap_or_default();

        if items.len() < 5 {
            if let Some(yeni_html) =
                net::get_html(&format!("{BASE}/yeni-eklenenler10"), Some(BASE)).await
            {
                let mut seen: HashSet<String> = items
                    .iter()
                    .map(|i| net::normalize_title(&i.title))
                    .collect();
                for item in parse_popular(&yeni_html) {
                    if seen.insert(net::normalize_title(&item.title)) {
                        items.push(item);
                    }
                }
            }
        }

        items
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(BASE)).await?;

        let (series_url, series_html) = if url.contains("/izle/") {
            if let Some(parent_url) = parse_episode_series_link(&html) {
                match net::get_html(&parent_url, Some(url)).await {
                    Some(parent_html) => (parent_url, parent_html),
                    None => return Some(parse_single_episode_details(&html, url)),
                }
            } else {
                return Some(parse_single_episode_details(&html, url));
            }
        } else {
            (url.to_string(), html)
        };

        let (mut item, extra_pages, mut all_eps) = parse_series_page(&series_html, &series_url);

        if !extra_pages.is_empty() {
            let ref_url = series_url.as_str();
            let page_tasks: Vec<_> = extra_pages
                .iter()
                .map(|p| net::get_html(p, Some(ref_url)))
                .collect();
            let pages: Vec<Option<String>> = stream::iter(page_tasks)
                .buffered(PAGE_FETCHES)
                .collect()
                .await;
            for page_html in pages.into_iter().flatten() {
                let d = doc(&page_html);
                let (more_eps, more_poster, more_desc) = parse_episodes_from_doc(&d);
                if item.poster.is_empty() && !more_poster.is_empty() {
                    item.poster = more_poster;
                }
                if item.description.is_none() && more_desc.is_some() {
                    item.description = more_desc;
                }
                all_eps.extend(more_eps);
            }
        }

        item.episodes = finalize_episodes(all_eps);
        Some(item)
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let html = net::get_html(url, Some(BASE)).await?;

        if url.contains("/diziler/") {
            // Try the newest episodes on the series page first (older episodes may have
            // `/player/telif/` takedown placeholders).
            let ep_urls: Vec<String> = {
                let (_, _, eps) = parse_series_page(&html, url);
                eps.into_iter().take(3).map(|e| e.url).collect()
            };
            for ep_url in ep_urls {
                if let Some(ep_html) = net::get_html(&ep_url, Some(url)).await {
                    if let Some(stream) = extract_episode_stream(&ep_url, &ep_html).await {
                        return Some(stream);
                    }
                }
            }
            return None;
        }

        extract_episode_stream(url, &html).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::common::fixture_support::*;

    const SAMPLE_HOME: &str = r#"<!DOCTYPE html>
<html lang="tr"><body>
<div class="left_sidebar">
  <ul class="list_">
    <li><a href="https://www.ddizi.tel/diziler/2158/yeralti-9-son-bolum-izle" title="Yeraltı son bölüm izle">Yeraltı</a></li>
    <li><a href="https://www.ddizi.tel/diziler/1535/muge-anli-ile-tatli-sert-hd-son-bolum-izle">Müge Anlı ile Tatlı Sert</a></li>
    <li><a href="https://www.ddizi.tel/diziler/2170/masterchef-turkiye-2026-hd1-son-bolum-izle">MasterChef Türkiye 2026</a></li>
    <li><a href="https://www.ddizi.tel/diziler/2160/sevdigim-sensin-son-bolum-izle">Sevdiğim Sensin</a></li>
  </ul>
</div>
<div class="content_">
  <div id="ortaicerik">
    <div class="col-lg-3"><div class="dizi-boxpost"><a href="https://www.ddizi.tel/izle/93670/yeralti-26-bolum-izle-hd2.htm" title="Yeraltı 26.Bölüm izle"><img class="lazyload img-back" data-src="https://www.ddizi.tel/diziresimleri/yeraltikapakmin.jpg" alt="Yeraltı 26.Bölüm" />Yeraltı 26.Bölüm</a></div></div>
    <div class="col-lg-3"><div class="dizi-boxpost"><a href="https://www.ddizi.tel/izle/93671/muge-anli-10-aralik-2026-izle.htm" title="Müge Anlı 10 Aralık 2026 izle"><img class="lazyload img-back" data-src="https://www.ddizi.tel/diziresimleri/mugeanliyeni.jpg" alt="Müge Anlı 10 Aralık 2026" />Müge Anlı 10 Aralık 2026</a></div></div>
    <div class="col-lg-3"><div class="dizi-boxpost"><a href="https://www.ddizi.tel/izle/93668/masterchef-2026-173-bolum-izle-9-aralik.htm"><img class="lazyload img-back" data-src="https://www.ddizi.tel/diziresimleri/masterchefturkiye.jpg" />MasterChef 2026 173.Bölüm 9 Aralık</a></div></div>
    <div class="col-lg-3"><div class="dizi-boxpost"><a href="https://www.ddizi.tel/izle/93678/sevdigim-sensin-28-bolum-izle-hd2.htm"><img class="lazyload img-back" data-src="https://www.ddizi.tel/diziresimleri/sevdigimsensinkapakmin.jpg" />Sevdiğim Sensin 28.Bölüm</a></div></div>
    <div class="col-lg-3"><div class="dizi-boxpost"><a href="https://www.ddizi.tel/izle/93636/sevdigim-sensin-27-bolum-izle-hd2.htm"><img class="lazyload img-back" data-src="https://www.ddizi.tel/diziresimleri/sevdigimsensinkapakmin.jpg" />Sevdiğim Sensin 27.Bölüm</a></div></div>
    <div class="col-lg-3"><div class="dizi-boxpost"><a href="https://www.ddizi.tel/izle/93561/halef-43-bolum-izle-final-hd1.htm"><img class="lazyload img-back" data-src="https://www.ddizi.tel/diziresimleri/halefkapak-min.jpg" />Halef 43.Bölüm Final</a></div></div>
  </div>
</div>
</body></html>"#;

    const SAMPLE_SEARCH: &str = r#"<!DOCTYPE html>
<html lang="tr"><body>
<div class="content_">
  <div class="dizi-boxpost-cat">
    <a href="https://www.ddizi.tel/diziler/2078/uzak-sehir-52-son-bolum-izle" title="Uzak Şehir son bölüm izle">
      <img class="lazyload img-back-cat" data-src="https://www.ddizi.tel/diziresimleri/uzaksehirkapaky-min.jpg" />Uzak Şehir
    </a>
    <p>Uzak Şehir son bölüm izle kanald dizisi.</p>
    <span class="comments-ss"><p>Toplam <b>76</b> bölüm mevcut</p></span>
  </div>
  <div class="dizi-boxpost-cat">
    <a href="https://www.ddizi.tel/diziler/1815/dark-hd3" title="Dark izle">
      <img class="lazyload img-back-cat" data-src="https://www.ddizi.tel/diziresimleri/dark-min.jpg" />Dark
    </a>
    <p>Dark netflix dizisi.</p>
  </div>
</div>
</body></html>"#;

    const SAMPLE_SEARCH_EMPTY: &str = r#"<!DOCTYPE html>
<html lang="tr"><body>
<div class="content_">
  <div class="dizi-boxpost-cat">
    <div class="alert alert-danger" role="alert"><b>Aradığınız kelimeye göre sitemizde sonuç bulunamadı.</div></b>
  </div>
</div>
</body></html>"#;

    const SAMPLE_SERIES: &str = r#"<!DOCTYPE html>
<html lang="tr"><body>
<div class="content_">
  <div class="title_con">
    <ul class="breadcrumbX"><li><a href="/"></a></li><li>Dark son bölüm izle</li></ul>
  </div>
  <div class="dizi-boxpost-cat">
    <a href="https://www.ddizi.tel/izle/72226/dark-3-sezon-8-bolum-izle.htm"><img data-src="https://www.ddizi.tel/diziresimleri/dark-min.jpg" />Dark 3.Sezon 8.Bölüm</a>
    <p>Dark 3.Sezon 8.Bölüm özeti.</p>
  </div>
  <div class="dizi-boxpost-cat">
    <a href="https://www.ddizi.tel/izle/72225/dark-3-sezon-7-bolum-izle.htm"><img data-src="https://www.ddizi.tel/diziresimleri/dark-min.jpg" />Dark 3.Sezon 7.Bölüm</a>
    <p>Dark 3.Sezon 7.Bölüm özeti.</p>
  </div>
  <ul class="pagination">
    <li class="active"><a href="https://www.ddizi.tel/diziler/1815/dark-hd3/sayfa-0">1</a></li>
    <li><a href="https://www.ddizi.tel/diziler/1815/dark-hd3/sayfa-1">2</a></li>
    <li><a href="https://www.ddizi.tel/diziler/1815/dark-hd3/sayfa-2">3</a></li>
  </ul>
</div>
</body></html>"#;

    const SAMPLE_EPISODE: &str = r#"<!DOCTYPE html>
<html lang="tr"><body>
<div class="content_">
  <ul class="breadcrumbX">
    <li><a href="https://www.ddizi.tel"></a></li>
    <li><a href="https://www.ddizi.tel/diziler/1815/dark-hd3">Dark</a></li>
    <li><a href="https://www.ddizi.tel/izle/72226/dark-3-sezon-8-bolum-izle.htm">Dark 3.Sezon 8.Bölüm</a></li>
  </ul>
  <div class="parts">
    <ul>
      <li><a class="active">Türkçe Dublaj</a></li>
      <li><a href="/izle/72226/dark-3-sezon-8-bolum-izle.htm/2">Türkçe Altyazılı</a></li>
    </ul>
  </div>
  <div class="video-g">
    <iframe title="video" src="/player/oynat/f827901dcad74c34ebf7541c2bcb1377"></iframe>
    <iframe title="telif" src="/player/telif/index.php?id=https://www.youtube.com/watch?v=abc"></iframe>
  </div>
</div>
</body></html>"#;

    const SAMPLE_PLAYER_HLS: &str = r#"<!DOCTYPE html>
<html>
<head><meta name="referrer" content="no-referrer"></head>
<body>
<script>
player.setup({
  sources: [{file:"https://video.twimg.com/amplify_video/2130761027482533888/pl/ouVsjUy7ceNDoGFo.m3u8?tag=29", label: "auto", type: "hls", safarihlsjs: isTVDevice ? true : undefined},],
  tracks: [{file: "/player/subs/tr.vtt", label: "Türkçe", kind: "captions"}],
});
</script>
</body></html>"#;

    const SAMPLE_PLAYER_ESCAPED_MP4: &str = r#"<!DOCTYPE html>
<html>
<head><meta name="referrer" content="no-referrer"></head>
<body>
<script>
player.setup({
  sources: [{file:"https:\/\/redirector.googlevideo.com\/videoplayback?itag=18\u0026mime=video\/mp4", label: "360p", type: "mp4"},],
});
</script>
</body></html>"#;

    #[test]
    fn provider_metadata() {
        let p = DdiziProvider;
        assert_eq!(p.id(), "ddizi");
        assert_eq!(p.name(), "DDizi");
        assert_eq!(p.priority(), 4);
        assert!(p.supports_series());
    }

    #[test]
    fn parses_popular_and_maps_sidebar_series() {
        let items = parse_popular(SAMPLE_HOME);
        assert_cards(&items, 5);
        // Duplicate "Sevdiğim Sensin" episodes collapse to one series card.
        assert_eq!(items.len(), 5);
        assert_eq!(items[0].title, "Yeraltı");
        assert_eq!(
            items[0].url,
            "https://www.ddizi.tel/diziler/2158/yeralti-9-son-bolum-izle"
        );
        assert_eq!(items[1].title, "Müge Anlı ile Tatlı Sert");
        assert_eq!(
            items[1].url,
            "https://www.ddizi.tel/diziler/1535/muge-anli-ile-tatli-sert-hd-son-bolum-izle"
        );
        assert_eq!(items[2].title, "MasterChef Türkiye 2026");
        assert_eq!(items[3].title, "Sevdiğim Sensin");
        // Unmatched show keeps its cleaned title and episode URL.
        assert_eq!(items[4].title, "Halef");
        assert!(items[4].url.contains("/izle/93561/"));
    }

    #[test]
    fn parses_search_results_and_handles_empty_alert() {
        let items = parse_search(SAMPLE_SEARCH);
        assert_cards(&items, 2);
        assert_eq!(items[0].title, "Uzak Şehir");
        assert_eq!(
            items[0].description.as_deref(),
            Some("Uzak Şehir son bölüm izle kanald dizisi.")
        );
        assert_eq!(items[1].title, "Dark");
        assert!(parse_search(SAMPLE_SEARCH_EMPTY).is_empty());
    }

    #[test]
    fn parses_series_details_episodes_and_pagination() {
        let (mut item, pages, raw_eps) =
            parse_series_page(SAMPLE_SERIES, "https://www.ddizi.tel/diziler/1815/dark-hd3");
        item.episodes = finalize_episodes(raw_eps);

        assert_eq!(item.title, "Dark");
        assert_eq!(
            item.poster,
            "https://www.ddizi.tel/diziresimleri/dark-min.jpg"
        );
        assert_episodes(&item.episodes);
        assert_eq!(item.episodes.len(), 2);
        // Sorted ascending by (season, episode).
        assert_eq!((item.episodes[0].season, item.episodes[0].episode), (3, 7));
        assert_eq!((item.episodes[1].season, item.episodes[1].episode), (3, 8));
        assert_eq!(
            pages,
            vec![
                "https://www.ddizi.tel/diziler/1815/dark-hd3/sayfa-1",
                "https://www.ddizi.tel/diziler/1815/dark-hd3/sayfa-2",
            ]
        );
    }

    #[test]
    fn episode_badge_stays_out_of_titles() {
        let html = r#"<div class="content_">
  <ul class="breadcrumbX"><li><a href="/"></a></li><li>Yeraltı son bölüm izle</li></ul>
  <div class="dizi-boxpost-cat"><a href="https://www.ddizi.tel/izle/93764/yeralti-28-bolum-izle-hd2.htm" title="Yeraltı 28.Bölüm izle"><span class="img-back-cat"><img class="lazyload" data-src="https://www.ddizi.tel/diziresimleri/yeraltikapakmin.jpg" alt="Yeraltı 28.Bölüm" /><span class="bolum-etiket">28.Bölüm</span></span>Yeraltı 28.Bölüm</a><p>Özet.</p></div>
  <div class="dizi-boxpost-cat"><a href="https://www.ddizi.tel/izle/93700/yeralti-27-bolum-izle-hd2.htm" title="Yeraltı 27.Bölüm izle"><span class="img-back-cat"><img data-src="/diziresimleri/yeraltikapakmin.jpg" /><span class="bolum-etiket">27.Bölüm</span></span></a></div>
</div>"#;
        let (item, _, raw) = parse_series_page(
            html,
            "https://www.ddizi.tel/diziler/2158/yeralti-9-son-bolum-izle",
        );
        let eps = finalize_episodes(raw);
        assert_eq!(item.title, "Yeraltı");
        assert_eq!(eps.len(), 2);
        assert_eq!(eps[0].title, "Yeraltı 27.Bölüm");
        assert_eq!(eps[1].title, "Yeraltı 28.Bölüm");
        assert_eq!((eps[1].season, eps[1].episode), (1, 28));
    }

    #[test]
    fn pagination_keeps_every_page_of_a_long_series() {
        let links: String = (0..16)
            .map(|n| {
                format!(
                    r#"<li><a href="/diziler/1952/kizilcik/sayfa-{n}">{}</a></li>"#,
                    n + 1
                )
            })
            .collect();
        let html = format!(r#"<ul class="pagination pagination-sm">{links}</ul>"#);
        let pages =
            parse_pagination_urls(&doc(&html), "https://www.ddizi.tel/diziler/1952/kizilcik");
        assert_eq!(pages.len(), 15);
        assert!(pages[14].ends_with("/sayfa-15"));
    }

    #[test]
    fn parses_episode_embeds_tabs_and_skips_telif() {
        let ep_url = "https://www.ddizi.tel/izle/72226/dark-3-sezon-8-bolum-izle.htm";
        assert_eq!(
            parse_episode_series_link(SAMPLE_EPISODE).as_deref(),
            Some("https://www.ddizi.tel/diziler/1815/dark-hd3")
        );
        let parsed = parse_episode_embeds(SAMPLE_EPISODE, ep_url, None);
        assert_eq!(parsed.embeds.len(), 1);
        assert_eq!(
            parsed.embeds[0].0,
            "https://www.ddizi.tel/player/oynat/f827901dcad74c34ebf7541c2bcb1377"
        );
        assert_eq!(parsed.embeds[0].2, "Türkçe Dublaj");
        assert!(!parsed.embeds[0].3);
        assert_eq!(parsed.part_tabs.len(), 1);
        assert_eq!(
            parsed.part_tabs[0],
            (
                "https://www.ddizi.tel/izle/72226/dark-3-sezon-8-bolum-izle.htm/2".to_string(),
                "Türkçe Altyazılı".to_string()
            )
        );
    }

    #[test]
    fn parses_player_hls_and_escaped_mp4_sources() {
        let player_url = "https://www.ddizi.tel/player/oynat/14be598f279941b59d6e2dbaef8e0178";
        let hls = parse_player_sources(SAMPLE_PLAYER_HLS, player_url, "Tek Parça");
        assert_eq!(hls.len(), 1);
        assert!(hls[0].is_hls);
        assert_eq!(
            hls[0].stream_url,
            "https://video.twimg.com/amplify_video/2130761027482533888/pl/ouVsjUy7ceNDoGFo.m3u8?tag=29"
        );
        assert!(
            hls[0].referer.is_empty(),
            "no-referrer meta must omit Referer for twimg"
        );
        assert_eq!(hls[0].subtitles.len(), 1);
        assert_eq!(
            hls[0].subtitles[0].file,
            "https://www.ddizi.tel/player/subs/tr.vtt"
        );

        let mp4 = parse_player_sources(SAMPLE_PLAYER_ESCAPED_MP4, player_url, "Türkçe Dublaj");
        assert_eq!(mp4.len(), 1);
        assert!(!mp4[0].is_hls);
        assert_eq!(mp4[0].quality, "360p");
        assert_eq!(mp4[0].label, "Türkçe Dublaj (360p)");
        assert_eq!(
            mp4[0].stream_url,
            "https://redirector.googlevideo.com/videoplayback?itag=18&mime=video/mp4"
        );
        assert!(mp4[0].referer.is_empty());
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_popular_search_details_and_hls_stream() {
        let provider = DdiziProvider;

        let popular = provider.get_popular().await;
        assert_cards(&popular, 10);
        println!(
            "popular count: {}, first: {} ({})",
            popular.len(),
            popular[0].title,
            popular[0].url
        );

        let search = provider.search("yeralti").await;
        assert!(!search.is_empty(), "search('yeralti') returned no results");
        assert_has_title(&search, "yeraltı");
        println!(
            "search('yeralti') count: {}, first: {} ({})",
            search.len(),
            search[0].title,
            search[0].url
        );

        let details = provider
            .get_details(&search[0].url)
            .await
            .expect("get_details failed for search[0]");
        assert!(!details.title.is_empty());
        assert!(is_abs_url(&details.poster), "series poster is not absolute");
        assert_episodes(&details.episodes);
        println!(
            "details: {} | episodes: {} | latest: {} ({})",
            details.title,
            details.episodes.len(),
            details.episodes.last().unwrap().title,
            details.episodes.last().unwrap().url
        );

        assert!(
            details
                .episodes
                .iter()
                .all(|e| e.title.starts_with("Yeraltı")),
            "bölüm başlığına etiket karışmış: {:?}",
            details.episodes.last().map(|e| &e.title)
        );

        // Uzun dizi: bütün sayfalar gelmeli (sayfa başına 10 bölüm).
        let long = provider.search("kizilcik serbeti").await;
        let long = provider
            .get_details(&long.first().expect("kızılcık şerbeti bulunamadı").url)
            .await
            .expect("get_details failed for the long series");
        println!(
            "long series: {} | episodes: {}",
            long.title,
            long.episodes.len()
        );
        assert!(
            long.episodes.len() >= 150,
            "eksik bölüm: {}",
            long.episodes.len()
        );
        assert_eq!(long.episodes[0].episode, 1);

        // Try the latest episode of the searched series first, then fall back to
        // popular series if that specific episode has no HLS stream.
        let mut hls_stream = None;
        let mut probe_urls = vec![details.episodes.last().unwrap().url.clone()];
        probe_urls.extend(popular.iter().take(6).map(|p| p.url.clone()));

        for candidate in probe_urls {
            if let Some(res) = provider.extract_stream(&candidate).await {
                println!(
                    "extracted from {}: primary={} (hls={}, referer={:?}, variants={})",
                    candidate,
                    res.stream_url,
                    res.is_hls,
                    res.referer,
                    res.sources.len()
                );
                if res.is_hls {
                    hls_stream = Some(res);
                    break;
                }
            }
        }

        let stream = hls_stream.expect("no live HLS stream extracted from ddizi");
        assert!(!stream.stream_url.is_empty());
        assert!(!stream.sources.is_empty());

        let mut req = net::client().get(&stream.stream_url);
        if !stream.referer.is_empty() {
            req = req.header("Referer", &stream.referer);
        }
        let resp = req.send().await.expect("HLS playlist request failed");
        let status = resp.status();
        assert_eq!(
            status.as_u16(),
            200,
            "expected HTTP 200 for HLS playlist {}, got {status}",
            stream.stream_url
        );
        let body = resp.text().await.expect("failed to read m3u8 body");
        assert!(
            body.contains("#EXTM3U"),
            "HLS playlist missing #EXTM3U header: {}",
            &body[..body.len().min(200)]
        );
        println!(
            "HLS verified: HTTP 200, {} bytes, starts with #EXTM3U",
            body.len()
        );
    }
}
