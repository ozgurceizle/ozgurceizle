//! ATV: yasal, ücretsiz yerli diziler.
//!
//! - Katalog ve arama: `/diziler` (güncel) ve `/eski-diziler` (arşiv) sayfaları
//!   bellekte TTL ile önbelleğe alınır; arama haber gürültüsü olmadan yalnız
//!   diziler üzerinde çalışır.
//! - Ayrıntılar ve bölümler: `/{slug}` (başlık, açıklama; `og:image` boşsa
//!   katalog afişi korunur) ve `/{slug}/bolumler` (`select#episode-combobox`
//!   veya gerekirse `/ajax/get-season-episode-list`).
//! - Oynatma: bölüm sayfasındaki `data-websiteid` ve `data-videoid` değerleri
//!   ile `videojs.tmgrup.com.tr/getvideo/{websiteId}/{videoId}` (`Referer:
//!   https://www.atv.com.tr/`) → `VideoSmilUrl` / `VideoMobileUrl` / `VideoUrl`
//!   ve `VideoSrtFile`.

use std::collections::HashSet;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{
    EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant, SubtitleTrack,
};
use crate::net;

const BASE: &str = "https://www.atv.com.tr";
const VIDEO_API: &str = "https://videojs.tmgrup.com.tr/getvideo";
const NAME: &str = "ATV";
const CATALOG_TTL: Duration = Duration::from_secs(6 * 60 * 60);
const POPULAR_LIMIT: usize = 36;
const SEARCH_LIMIT: usize = 20;

static EP_NUM_URL: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(?:/|-)(\d+)-bolum(?:/|$)").unwrap());
static EP_NUM_TEXT: Lazy<Regex> = Lazy::new(|| Regex::new(r"(\d+)\.\s*[Bb]ölüm").unwrap());
static MP4_QUALITY: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)_(\d{3,4}p)(?:_|\.)").unwrap());
static SERIES_SUFFIX: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"\s+[Dd][iİıI][Zz][iİıI][Ss][iİıI]\s*$").unwrap());

type CatalogCache = Option<(Instant, Vec<MediaItem>)>;
static CATALOG: Lazy<Mutex<CatalogCache>> = Lazy::new(|| Mutex::new(None));

pub struct AtvProvider;

fn normalize_url(url: &str) -> String {
    url.trim().trim_end_matches('/').to_ascii_lowercase()
}

fn series_slug(url: &str) -> Option<String> {
    let trimmed = url.trim().trim_end_matches('/');
    let after_base = trimmed
        .strip_prefix(BASE)
        .or_else(|| trimmed.strip_prefix("http://www.atv.com.tr"))
        .unwrap_or(trimmed);
    let seg = after_base
        .trim_start_matches('/')
        .split('/')
        .next()
        .unwrap_or("")
        .trim();
    if seg.is_empty() {
        None
    } else {
        Some(seg.to_string())
    }
}

fn fold(s: &str) -> String {
    net::decode_entities(s)
        .chars()
        .flat_map(|c| match c {
            'ç' | 'Ç' => vec!['c'],
            'ğ' | 'Ğ' => vec!['g'],
            'ı' | 'I' | 'İ' | 'i' => vec!['i'],
            'ö' | 'Ö' => vec!['o'],
            'ş' | 'Ş' => vec!['s'],
            'ü' | 'Ü' => vec!['u'],
            c if c.is_alphanumeric() => c.to_lowercase().collect(),
            _ => vec![' '],
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn title_case(raw: &str) -> String {
    let raw = net::decode_entities(raw);
    let lower: String = raw
        .chars()
        .map(|c| match c {
            'I' => "ı".to_string(),
            'İ' => "i".to_string(),
            c => c.to_lowercase().collect(),
        })
        .collect();
    lower
        .split_whitespace()
        .map(|w| {
            let mut cs = w.chars();
            match cs.next() {
                Some('i') => format!("İ{}", cs.as_str()),
                Some('ı') => format!("I{}", cs.as_str()),
                Some(c) => c.to_uppercase().collect::<String>() + cs.as_str(),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn is_series_path(raw_href: &str) -> bool {
    let path = raw_href
        .trim()
        .strip_prefix(BASE)
        .unwrap_or(raw_href.trim());
    let clean = path.trim_matches('/');
    !clean.is_empty()
        && !clean.contains('/')
        && !matches!(
            clean,
            "diziler" | "eski-diziler" | "programlar" | "canli-yayin" | "haberler" | "yayin-akisi"
        )
}

fn parse_catalog_page(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for a in d.select(&sel("div.category-classic-item a[href]")) {
        let raw_href = attr(&a, "href");
        if !is_series_path(&raw_href) {
            continue;
        }
        let abs = net::absolute_url(&raw_href, BASE);
        if abs.is_empty() || !seen.insert(normalize_url(&abs)) {
            continue;
        }
        let Some(img) = first(&a, "img") else {
            continue;
        };
        let alt = net::decode_entities(&attr(&img, "alt")).trim().to_string();
        let title = if !alt.is_empty() {
            alt
        } else if let Some(h) = first(&a, "h2.title, h3.title, .title") {
            title_case(&text_of(&h))
        } else {
            continue;
        };
        if title.is_empty() {
            continue;
        }
        let poster = net::get_image_src(&img, BASE);
        out.push(MediaItem {
            url: abs,
            title,
            poster,
            media_type: MediaType::Series,
            provider_name: NAME.into(),
            ..Default::default()
        });
    }
    out
}

fn merge_catalogs(current: Vec<MediaItem>, classic: Vec<MediaItem>) -> Vec<MediaItem> {
    let mut out = Vec::with_capacity(current.len() + classic.len());
    let mut seen = HashSet::new();
    for item in current.into_iter().chain(classic) {
        if seen.insert(normalize_url(&item.url)) {
            out.push(item);
        }
    }
    out
}

fn search_catalog(items: &[MediaItem], query: &str) -> Vec<MediaItem> {
    let q = fold(query);
    let words: Vec<&str> = q.split(' ').filter(|w| !w.is_empty()).collect();
    if words.is_empty() {
        return Vec::new();
    }
    let mut hits: Vec<(u8, usize, usize, &MediaItem)> = items
        .iter()
        .enumerate()
        .filter_map(|(idx, item)| {
            let title_f = fold(&item.title);
            let slug_f = series_slug(&item.url)
                .map(|s| fold(&s.replace('-', " ")))
                .unwrap_or_default();
            let title_toks: Vec<&str> = title_f.split(' ').collect();
            let slug_toks: Vec<&str> = slug_f.split(' ').collect();

            let title_tok_match = words
                .iter()
                .all(|w| title_toks.iter().any(|t| t.starts_with(w)));
            let slug_tok_match = words
                .iter()
                .all(|w| slug_toks.iter().any(|t| t.starts_with(w)));
            let substr_match = title_f.contains(&q) || slug_f.contains(&q);

            if !title_tok_match && !slug_tok_match && !substr_match {
                return None;
            }

            let rank = if title_f == q || slug_f == q {
                0
            } else if title_f.starts_with(&q) || slug_f.starts_with(&q) {
                1
            } else if title_tok_match {
                2
            } else {
                3
            };
            Some((rank, title_f.len(), idx, item))
        })
        .collect();
    hits.sort_by_key(|(rank, len, idx, _)| (*rank, *len, *idx));
    hits.into_iter()
        .take(SEARCH_LIMIT)
        .map(|(_, _, _, item)| item.clone())
        .collect()
}

fn cached_catalog_only() -> Option<Vec<MediaItem>> {
    let g = CATALOG.lock().ok()?;
    let (at, list) = g.as_ref()?;
    (at.elapsed() < CATALOG_TTL).then(|| list.clone())
}

async fn get_catalog() -> Vec<MediaItem> {
    if let Some(list) = cached_catalog_only() {
        return list;
    }
    let (current_html, classic_html) = futures::future::join(
        net::get_html(&format!("{BASE}/diziler"), Some(BASE)),
        net::get_html(&format!("{BASE}/eski-diziler"), Some(BASE)),
    )
    .await;
    let current = current_html
        .as_deref()
        .map(parse_catalog_page)
        .unwrap_or_default();
    let classic = classic_html
        .as_deref()
        .map(parse_catalog_page)
        .unwrap_or_default();
    let merged = merge_catalogs(current, classic);
    if !merged.is_empty() {
        if let Ok(mut g) = CATALOG.lock() {
            *g = Some((Instant::now(), merged.clone()));
        }
    }
    merged
}

fn find_in_catalog(catalog: &[MediaItem], url: &str) -> Option<MediaItem> {
    let target = series_slug(url).map(|s| s.to_ascii_lowercase())?;
    catalog
        .iter()
        .find(|item| {
            series_slug(&item.url)
                .map(|s| s.eq_ignore_ascii_case(&target))
                .unwrap_or(false)
        })
        .cloned()
}

fn parse_detail_meta(html: &str, url: &str, cached: Option<&MediaItem>) -> MediaItem {
    let d = doc(html);
    let catalog_title = cached
        .map(|c| c.title.trim().to_string())
        .filter(|t| !t.is_empty());
    let title = catalog_title
        .or_else(|| {
            doc_first(&d, "h1").map(|h| {
                let raw = net::decode_entities(&text_of(&h));
                let stripped = SERIES_SUFFIX.replace(raw.trim(), "");
                title_case(stripped.trim())
            })
        })
        .filter(|t| !t.is_empty())
        .or_else(|| series_slug(url).map(|s| title_case(&s.replace('-', " "))))
        .unwrap_or_else(|| NAME.into());

    let mut poster = doc_first(&d, "meta[property='og:image']")
        .map(|og| net::absolute_url(&attr(&og, "content"), url))
        .unwrap_or_default();
    if poster.is_empty() {
        if let Some(c) = cached {
            poster = c.poster.clone();
        }
    }

    let description = doc_first(&d, "meta[name='description']")
        .map(|desc| {
            net::decode_entities(&attr(&desc, "content"))
                .trim()
                .to_string()
        })
        .filter(|s| !s.is_empty());

    MediaItem {
        url: url.to_string(),
        title,
        poster,
        description,
        media_type: MediaType::Series,
        provider_name: NAME.into(),
        ..Default::default()
    }
}

fn parse_episode_number(ep_url: &str, text: &str, fallback: u32) -> u32 {
    EP_NUM_URL
        .captures(ep_url)
        .and_then(|c| c[1].parse::<u32>().ok())
        .or_else(|| {
            EP_NUM_TEXT
                .captures(text)
                .and_then(|c| c[1].parse::<u32>().ok())
        })
        .filter(|&n| n > 0)
        .unwrap_or(fallback)
}

fn parse_episodes_html(html: &str) -> Vec<EpisodeItem> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for opt in d.select(&sel("select#episode-combobox option[value]")) {
        let val = attr(&opt, "value");
        if val.is_empty()
            || val.eq_ignore_ascii_case("bolum")
            || val.contains("data.list")
            || (!val.starts_with('/') && !val.starts_with("http"))
        {
            continue;
        }
        let abs_url = net::absolute_url(&val, BASE);
        if abs_url.is_empty() || !seen.insert(normalize_url(&abs_url)) {
            continue;
        }
        let raw_text = net::decode_entities(&text_of(&opt)).trim().to_string();
        let ep_num = parse_episode_number(&val, &raw_text, out.len() as u32 + 1);
        let title = if raw_text.is_empty() {
            format!("{ep_num}. Bölüm")
        } else {
            raw_text
        };
        out.push(EpisodeItem {
            title,
            url: abs_url,
            season: 1,
            episode: ep_num,
        });
    }
    out.sort_by_key(|e| (e.season, e.episode));
    out
}

fn parse_season_ajax_params(html: &str) -> Option<(String, String, Vec<u32>)> {
    let d = doc(html);
    let series_id = doc_first(&d, "input#category-id[value]")
        .map(|el| attr(&el, "value"))
        .filter(|s| !s.is_empty())?;
    let video_type_id = doc_first(&d, "input#video-type-id[value]")
        .map(|el| attr(&el, "value"))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "10".into());
    let seasons: Vec<u32> = d
        .select(&sel("select#season-combobox option[value]"))
        .filter_map(|opt| attr(&opt, "value").parse::<u32>().ok())
        .filter(|&s| s > 0)
        .collect();
    Some((series_id, video_type_id, seasons))
}

fn parse_ajax_episodes(json: &str, season: u32) -> Vec<EpisodeItem> {
    let Ok(v) = crate::net::parse_json(json) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for item in v["list"].as_array().into_iter().flatten() {
        let Some(val) = item["Value"].as_str().map(str::trim) else {
            continue;
        };
        if val.is_empty() || (!val.starts_with('/') && !val.starts_with("http")) {
            continue;
        }
        let abs_url = net::absolute_url(val, BASE);
        if abs_url.is_empty() || !seen.insert(normalize_url(&abs_url)) {
            continue;
        }
        let raw_text = item["Text"]
            .as_str()
            .map(|t| net::decode_entities(t).trim().to_string())
            .unwrap_or_default();
        let ep_num = parse_episode_number(val, &raw_text, out.len() as u32 + 1);
        let title = if raw_text.is_empty() {
            format!("{ep_num}. Bölüm")
        } else {
            raw_text
        };
        out.push(EpisodeItem {
            title,
            url: abs_url,
            season: season.max(1),
            episode: ep_num,
        });
    }
    out.sort_by_key(|e| (e.season, e.episode));
    out
}

fn extract_video_ids(html: &str) -> Option<(String, String)> {
    let d = doc(html);
    let el = doc_first(&d, "[data-websiteid][data-videoid]")?;
    let website_id = attr(&el, "data-websiteid");
    let video_id = attr(&el, "data-videoid");
    if website_id.is_empty() || video_id.is_empty() {
        None
    } else {
        Some((website_id, video_id))
    }
}

fn parse_getvideo(json: &str) -> Option<StreamResult> {
    let v: Value = crate::net::parse_json(json).ok()?;
    if v["success"].as_bool() == Some(false) {
        return None;
    }
    let video = v.get("video").filter(|x| x.is_object())?;
    let subtitles: Vec<SubtitleTrack> = video["VideoSrtFile"]
        .as_str()
        .map(str::trim)
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        .map(|file| {
            vec![SubtitleTrack {
                file: file.to_string(),
                label: "Türkçe".into(),
                language: "tr".into(),
                default: true,
            }]
        })
        .unwrap_or_default();

    let referer = format!("{BASE}/");
    let mut variants = Vec::new();

    if let Some(u) = video["VideoSmilUrl"]
        .as_str()
        .map(str::trim)
        .filter(|s| s.starts_with("http"))
    {
        variants.push(StreamVariant {
            label: "ATV · HLS".into(),
            stream_url: u.to_string(),
            referer: referer.clone(),
            quality: "HLS".into(),
            is_hls: true,
            subtitles: subtitles.clone(),
        });
    }
    if let Some(u) = video["VideoMobileUrl"]
        .as_str()
        .map(str::trim)
        .filter(|s| s.starts_with("http"))
    {
        variants.push(StreamVariant {
            label: "ATV · Mobil HLS".into(),
            stream_url: u.to_string(),
            referer: referer.clone(),
            quality: "HLS (Mobil)".into(),
            is_hls: true,
            subtitles: subtitles.clone(),
        });
    }
    if let Some(u) = video["VideoUrl"]
        .as_str()
        .map(str::trim)
        .filter(|s| s.starts_with("http"))
    {
        let quality = MP4_QUALITY
            .captures(u)
            .map(|c| c[1].to_ascii_lowercase())
            .unwrap_or_else(|| "MP4".into());
        variants.push(StreamVariant {
            label: format!("ATV · {quality}"),
            stream_url: u.to_string(),
            referer,
            quality,
            is_hls: false,
            subtitles,
        });
    }

    build_result(variants)
}

#[async_trait::async_trait]
impl MediaProvider for AtvProvider {
    fn id(&self) -> &'static str {
        "atv"
    }

    fn name(&self) -> &'static str {
        NAME
    }

    fn priority(&self) -> u8 {
        1
    }

    fn supports_series(&self) -> bool {
        true
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let catalog = get_catalog().await;
        search_catalog(&catalog, query)
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        get_catalog()
            .await
            .into_iter()
            .take(POPULAR_LIMIT)
            .collect()
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let slug = series_slug(url)?;
        let detail_url = format!("{BASE}/{slug}");
        let episodes_url = format!("{BASE}/{slug}/bolumler");

        let (detail_html, episodes_html) = futures::future::join(
            net::get_html(&detail_url, Some(BASE)),
            net::get_html(&episodes_url, Some(&detail_url)),
        )
        .await;
        let detail_html = detail_html?;

        let cached = cached_catalog_only().and_then(|cat| find_in_catalog(&cat, &detail_url));
        let mut item = parse_detail_meta(&detail_html, &detail_url, cached.as_ref());

        // `og:image` is commonly empty on ATV series pages; fall back to catalog poster.
        if item.poster.is_empty() {
            let catalog = get_catalog().await;
            if let Some(entry) = find_in_catalog(&catalog, &detail_url) {
                item.poster = entry.poster;
                if !entry.title.is_empty() {
                    item.title = entry.title;
                }
            }
        }

        if let Some(ep_html) = episodes_html {
            let mut episodes = parse_episodes_html(&ep_html);
            if let Some((series_id, video_type_id, seasons)) = parse_season_ajax_params(&ep_html) {
                if episodes.is_empty() || seasons.len() > 1 {
                    let target_seasons = if seasons.is_empty() { vec![1] } else { seasons };
                    let tasks = target_seasons.into_iter().map(|season| {
                        let sid = series_id.clone();
                        let vtype = video_type_id.clone();
                        let ref_url = episodes_url.clone();
                        async move {
                            let ajax_url = format!(
                                "{BASE}/ajax/get-season-episode-list?seriesid={sid}&season={season}&type={vtype}"
                            );
                            net::get_html(&ajax_url, Some(&ref_url))
                                .await
                                .map(|j| parse_ajax_episodes(&j, season))
                                .unwrap_or_default()
                        }
                    });
                    let ajax_eps: Vec<EpisodeItem> = futures::future::join_all(tasks)
                        .await
                        .into_iter()
                        .flatten()
                        .collect();
                    if !ajax_eps.is_empty() {
                        episodes = ajax_eps;
                    }
                }
            }
            episodes.sort_by_key(|e| (e.season, e.episode));
            item.episodes = episodes;
        }

        Some(item)
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut page = url.to_string();
        if !page.contains("/izle") {
            if let Some(details) = self.get_details(&page).await {
                if let Some(first_ep) = details.episodes.into_iter().next() {
                    page = first_ep.url;
                }
            }
        }
        let html = net::get_html(&page, Some(BASE)).await?;
        let (website_id, video_id) = extract_video_ids(&html)?;
        let api_url = format!("{VIDEO_API}/{website_id}/{video_id}");
        let referer = format!("{BASE}/");
        let json = net::get_html(&api_url, Some(&referer)).await?;
        parse_getvideo(&json)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::common::fixture_support::*;

    const CURRENT_HTML: &str = r#"<html><body>
        <div class="category-classic-item type-02">
            <a href="/alti-ustu-istanbul" class="blankpage">
                <div class="wrap-295x410">
                    <picture class="img">
                        <img src="https://iaatv.tmgrup.com.tr/8275f3/295/410/0/0/600/834?u=https://iatv.tmgrup.com.tr/2026/08/12/1786534585837.jpg" alt="Altı &#220;st&#252; İstanbul">
                    </picture>
                </div>
                <h3 class="title">ALTI ÜSTÜ İSTANBUL</h3>
            </a>
            <a href="/eski-diziler">Arşiv</a>
        </div>
    </body></html>"#;

    const CLASSIC_HTML: &str = r#"<html><body>
        <div class="category-classic-item">
            <a href="/kurulus-osman" class="blankpage">
                <div class="wrap-295x123">
                    <picture class="img">
                        <img src="https://iaatv.tmgrup.com.tr/kurulus.jpg" alt="Kuruluş Osman">
                    </picture>
                </div>
                <h2 class="title">KURULUŞ OSMAN</h2>
            </a>
        </div>
        <div class="category-classic-item">
            <a href="/eskiya-dunyaya-hukumdar-olmaz" class="blankpage">
                <div class="wrap-295x123">
                    <picture class="img">
                        <img src="https://iaatv.tmgrup.com.tr/edho.jpg" alt="Eşkıya Dünyaya Hükümdar Olmaz">
                    </picture>
                </div>
                <h2 class="title">EŞKIYA DÜNYAYA HÜKÜMDAR OLMAZ</h2>
            </a>
        </div>
    </body></html>"#;

    #[test]
    fn catalog_and_search() {
        let current = parse_catalog_page(CURRENT_HTML);
        let classic = parse_catalog_page(CLASSIC_HTML);
        assert_eq!(current.len(), 1);
        assert_eq!(current[0].title, "Altı Üstü İstanbul");
        assert_eq!(current[0].url, "https://www.atv.com.tr/alti-ustu-istanbul");

        let catalog = merge_catalogs(current, classic);
        assert_cards(&catalog, 3);
        assert_eq!(count_of(&catalog, MediaType::Series), 3);
        assert_has_title(&catalog, "Kuruluş Osman");

        let hits = search_catalog(&catalog, "kurulus osman");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].title, "Kuruluş Osman");

        let hits_folded = search_catalog(&catalog, "eskiya hukumdar");
        assert_eq!(hits_folded.len(), 1);
        assert_eq!(hits_folded[0].title, "Eşkıya Dünyaya Hükümdar Olmaz");

        assert!(search_catalog(&catalog, "   ").is_empty());
        assert!(search_catalog(&catalog, "olmayan-dizi").is_empty());
    }

    #[test]
    fn details_preserves_catalog_poster_and_parses_episodes() {
        let detail_html = r#"<html><head>
            <meta property="og:image" content="" />
            <meta name="description" content="Kuruluş Osman dizisi &amp; bölümleri atv.com.tr&#39;de." />
        </head><body>
            <h1>KURULUŞ OSMAN DİZİSİ</h1>
        </body></html>"#;

        let catalog = parse_catalog_page(CLASSIC_HTML);
        let cached = find_in_catalog(&catalog, "https://www.atv.com.tr/kurulus-osman");
        let item = parse_detail_meta(
            detail_html,
            "https://www.atv.com.tr/kurulus-osman",
            cached.as_ref(),
        );
        assert_eq!(item.title, "Kuruluş Osman");
        assert_eq!(item.poster, "https://iaatv.tmgrup.com.tr/kurulus.jpg");
        assert_eq!(
            item.description.as_deref(),
            Some("Kuruluş Osman dizisi & bölümleri atv.com.tr'de.")
        );

        let no_cache_item =
            parse_detail_meta(detail_html, "https://www.atv.com.tr/kurulus-osman", None);
        assert_eq!(no_cache_item.title, "Kuruluş Osman");
        assert!(no_cache_item.poster.is_empty());

        let bolumler_html = r#"<html><body>
            <input type="text" id="category-id" value="8e8dd321-1e95-42e0-b968-41dba6d8d13b" hidden />
            <input type="text" id="video-type-id" value="10" hidden />
            <select id="episode-combobox">
                <option disabled selected value="bolum">Bölüm Seçiniz</option>
                <option value="/kurulus-osman/194-bolum/izle">194. Bölüm</option>
                <option value="/kurulus-osman/1-bolum/izle">1. Bölüm</option>
                <option value="/kurulus-osman/2-bolum/izle">2. B&#246;l&#252;m</option>
            </select>
            <script>var tpl = '<option value="' + data.list[i].Value + '">';</script>
        </body></html>"#;

        let eps = parse_episodes_html(bolumler_html);
        assert_episodes(&eps);
        assert_eq!(eps.len(), 3);
        assert_eq!((eps[0].season, eps[0].episode), (1, 1));
        assert_eq!(
            eps[0].url,
            "https://www.atv.com.tr/kurulus-osman/1-bolum/izle"
        );
        assert_eq!((eps[2].season, eps[2].episode), (1, 194));

        let (sid, vtype, seasons) = parse_season_ajax_params(bolumler_html).unwrap();
        assert_eq!(sid, "8e8dd321-1e95-42e0-b968-41dba6d8d13b");
        assert_eq!(vtype, "10");
        assert!(seasons.is_empty());

        let ajax_json = r#"{"list":[
            {"Text":"2. Bölüm / 27.11.2019, Çarşamba","Value":"/kurulus-osman/2-bolum/izle"},
            {"Text":"1. Bölüm / 20.11.2019, Çarşamba","Value":"/kurulus-osman/1-bolum/izle"}
        ]}"#;
        let ajax_eps = parse_ajax_episodes(ajax_json, 1);
        assert_episodes(&ajax_eps);
        assert_eq!(ajax_eps.len(), 2);
        assert_eq!(ajax_eps[0].episode, 1);
        assert_eq!(ajax_eps[1].episode, 2);
    }

    #[test]
    fn episode_video_ids_and_getvideo_stream() {
        let ep_html = r#"<html><body>
            <div data-autoplay="true" data-type="playerseries"
                 data-videoid="3938f87eey4459426edo8cc0aa0el45652480"
                 data-websiteid="0fe2a405-8afa-4238-b429-e5f96aec3a5c"
                 id="tmdVp3938f87eey4459426edo8cc0aa0el45652480"></div>
        </body></html>"#;
        let (wid, vid) = extract_video_ids(ep_html).unwrap();
        assert_eq!(wid, "0fe2a405-8afa-4238-b429-e5f96aec3a5c");
        assert_eq!(vid, "3938f87eey4459426edo8cc0aa0el45652480");

        let getvideo_json = r#"{
            "success": true,
            "video": {
                "VideoUrl": "https://cdn.example.com/vms/abc/abc_1080p_3000k.mp4",
                "VideoMobileUrl": "https://cdn.example.com/vms/abc/abc.lb.smil/.m3u8",
                "VideoSmilUrl": "https://cdn.example.com/vms/abc/abc.smil/.m3u8",
                "VideoSrtFile": "https://i.tmgrup.com.tr/atv/subtitles/test.srt"
            }
        }"#;
        let res = parse_getvideo(getvideo_json).unwrap();
        assert!(res.is_hls);
        assert_eq!(
            res.stream_url,
            "https://cdn.example.com/vms/abc/abc.smil/.m3u8"
        );
        assert_eq!(res.referer, "https://www.atv.com.tr/");
        assert_eq!(res.sources.len(), 3);
        assert_eq!(res.sources[2].quality, "1080p");
        assert!(!res.sources[2].is_hls);
        assert_eq!(res.subtitles.len(), 1);
        assert_eq!(
            res.subtitles[0].file,
            "https://i.tmgrup.com.tr/atv/subtitles/test.srt"
        );
        assert_eq!(res.subtitles[0].language, "tr");

        assert!(parse_getvideo(r#"{"success":false,"video":null}"#).is_none());
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_atv_kurulus_osman() {
        let popular = AtvProvider.get_popular().await;
        assert!(!popular.is_empty(), "popüler listesi boş");

        let found = AtvProvider.search("kuruluş osman").await;
        let first = found.first().expect("arama boş").clone();
        assert!(!first.poster.is_empty(), "katalog afişi boş");

        let details = AtvProvider
            .get_details(&first.url)
            .await
            .expect("ayrıntı yok");
        assert!(!details.poster.is_empty(), "ayrıntı afişi boş");
        assert!(!details.episodes.is_empty(), "bölümler boş");

        let last_ep = details.episodes.last().unwrap();
        let stream = AtvProvider
            .extract_stream(&last_ep.url)
            .await
            .expect("akış yok");
        assert!(!stream.stream_url.is_empty(), "akış adresi boş");

        let resp = net::client()
            .get(&stream.stream_url)
            .header(reqwest::header::REFERER, &stream.referer)
            .send()
            .await
            .expect("HLS isteği başarısız");
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        let playlist = resp.text().await.expect("HLS gövdesi okunamadı");
        assert!(playlist.trim_start().starts_with("#EXTM3U"));
        println!(
            "ATV: {} popüler, '{}' için {} bölüm; akışlar: {:#?}",
            popular.len(),
            details.title,
            details.episodes.len(),
            stream.sources
        );
    }
}
