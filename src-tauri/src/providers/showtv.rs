//! Show TV: yasal, ücretsiz yerli diziler.
//!
//! - Popüler / katalog: `/diziler` (güncel diziler) + `/diziler/arsivdeki-diziler`
//!   (arşiv dizileri; devamı `/daha-fazla?page=2..N` JSON `html` + `hasMore`); kartlar `a[href*="/dizi/tanitim/"]` ve JSON-LD `ItemList` içinden okunur.
//! - Arama: `/arama?ara={sorgu}` HTML (`#search-pane-series ul#search-grid-series`) ve
//!   boş kalırsa `/arama/oneriler?q={sorgu}` JSON yedeği.
//! - Dizi ayrıntısı ve bölümler: `/dizi/tanitim/{slug}/{id}` sayfasındaki sezon
//!   `<option value="/dizi/tum_bolumler/...">` listesi + JSON-LD `ItemList` birleştirilir;
//!   sezon/bölüm numaraları `-sezon-(\d+)-bolum-(\d+)-` kalıbından çıkarılır.
//! - Oynatma: bölüm sayfasındaki `div.hope-video[data-hope-video]` JSON verisinden
//!   `media.m3u8` / `media.mp4` ve `subtitles` okunur (`Referer: https://www.showtv.com.tr/`).

use std::collections::{HashMap, HashSet};

use once_cell::sync::Lazy;
use regex::Regex;
use scraper::Html;
use serde_json::Value;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{
    EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant, SubtitleTrack,
};
use crate::net;
use crate::net::ProviderRequest;

const BASE: &str = "https://www.showtv.com.tr";
const NAME: &str = "Show TV";
const REFERER: &str = "https://www.showtv.com.tr/";
const ARCHIVE_URL: &str = "https://www.showtv.com.tr/diziler/arsivdeki-diziler";
const ARCHIVE_BATCH: u32 = 8;
const ARCHIVE_MAX_PAGE: u32 = 24;

static RE_SE_URL: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)-sezon-(\d+)-bolum-(\d+)(?:-|/|$)").unwrap());
static RE_SERIES_SLUG: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)/dizi/tanitim/([^/?#]+)").unwrap());
static RE_QUALITY_P: Lazy<Regex> = Lazy::new(|| Regex::new(r"(\d{3,4})p").unwrap());

pub struct ShowtvProvider;

fn canonical_url(raw: &str) -> String {
    let abs = net::absolute_url(raw, BASE);
    if abs.is_empty() {
        return String::new();
    }
    abs.split(['?', '#']).next().unwrap_or(&abs).to_string()
}

fn is_ignored_link_title(title: &str) -> bool {
    let t = title.trim();
    t.is_empty() || t.eq_ignore_ascii_case("detaylar")
}

fn collect_json_ld_blocks(doc: &Html) -> Vec<Value> {
    doc.select(&sel(r#"script[type="application/ld+json"]"#))
        .filter_map(|el| {
            let raw: String = el.text().collect();
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return None;
            }
            serde_json::from_str::<Value>(trimmed).ok()
        })
        .collect()
}

fn walk_json_ld<'a>(val: &'a Value, out: &mut Vec<&'a serde_json::Map<String, Value>>) {
    match val {
        Value::Object(map) => {
            out.push(map);
            if let Some(graph) = map.get("@graph") {
                walk_json_ld(graph, out);
            }
        }
        Value::Array(arr) => {
            for item in arr {
                walk_json_ld(item, out);
            }
        }
        _ => {}
    }
}

fn json_ld_objects(doc: &Html) -> Vec<Value> {
    collect_json_ld_blocks(doc)
}

fn has_ld_type(map: &serde_json::Map<String, Value>, expected: &str) -> bool {
    match map.get("@type") {
        Some(Value::String(s)) => s.eq_ignore_ascii_case(expected),
        Some(Value::Array(arr)) => arr
            .iter()
            .any(|v| v.as_str().is_some_and(|s| s.eq_ignore_ascii_case(expected))),
        _ => false,
    }
}

fn parse_popular_html(html: &str) -> Vec<MediaItem> {
    let doc = doc(html);
    let mut items: Vec<MediaItem> = Vec::new();
    let mut index_by_url: HashMap<String, usize> = HashMap::new();

    for el in doc.select(&sel(r#"a[href*="/dizi/tanitim/"]"#)) {
        let url = canonical_url(&attr(&el, "href"));
        if url.is_empty() {
            continue;
        }
        let img = first(&el, "img");
        let poster = image_of(img, BASE);
        let title_attr = net::decode_entities(&attr(&el, "title"));
        let img_alt = img
            .map(|i| net::decode_entities(&attr(&i, "alt")))
            .unwrap_or_default();
        let text_title = net::decode_entities(&text_of(&el));

        let title = [title_attr, img_alt, text_title]
            .into_iter()
            .find(|t| !is_ignored_link_title(t))
            .map(|t| t.trim().to_string())
            .unwrap_or_default();

        let key = url.to_ascii_lowercase();
        if let Some(&idx) = index_by_url.get(&key) {
            if items[idx].title.is_empty() && !title.is_empty() {
                items[idx].title = title;
            }
            if items[idx].poster.is_empty() && !poster.is_empty() {
                items[idx].poster = poster;
            }
        } else {
            let idx = items.len();
            index_by_url.insert(key, idx);
            items.push(MediaItem {
                title,
                url,
                poster,
                media_type: MediaType::Series,
                provider_name: NAME.into(),
                ..Default::default()
            });
        }
    }

    items.retain(|i| !i.title.trim().is_empty());
    if !items.is_empty() {
        return items;
    }

    // Yedek: sayfa kartları yoksa JSON-LD ItemList içinden `/dizi/tanitim/` öğelerini oku.
    let blocks = json_ld_objects(&doc);
    let mut maps = Vec::new();
    for b in &blocks {
        walk_json_ld(b, &mut maps);
    }
    let mut seen = HashSet::new();
    for map in maps {
        if !has_ld_type(map, "ItemList") {
            continue;
        }
        let Some(elems) = map.get("itemListElement").and_then(Value::as_array) else {
            continue;
        };
        for elem in elems {
            let Some(raw_url) = elem
                .get("url")
                .or_else(|| elem.get("item").and_then(|i| i.get("url")))
                .and_then(Value::as_str)
            else {
                continue;
            };
            if !raw_url.contains("/dizi/tanitim/") {
                continue;
            }
            let url = canonical_url(raw_url);
            let title = elem
                .get("name")
                .or_else(|| elem.get("item").and_then(|i| i.get("name")))
                .and_then(Value::as_str)
                .map(|s| net::decode_entities(s).trim().to_string())
                .unwrap_or_default();
            if !url.is_empty() && !title.is_empty() && seen.insert(url.to_ascii_lowercase()) {
                items.push(MediaItem {
                    title,
                    url,
                    media_type: MediaType::Series,
                    provider_name: NAME.into(),
                    ..Default::default()
                });
            }
        }
    }
    items
}

/// "Daha Fazla Göster" yanıtı: kart HTML'i ve devam bayrağı.
fn parse_archive_more(json: &str) -> (Vec<MediaItem>, bool) {
    let Ok(val) = crate::net::parse_json(json) else {
        return (Vec::new(), false);
    };
    let items = val
        .get("html")
        .and_then(Value::as_str)
        .map(parse_popular_html)
        .unwrap_or_default();
    let has_more = val.get("hasMore").and_then(Value::as_bool).unwrap_or(false);
    (items, has_more)
}

/// Arşivin 2. sayfadan sonrasını gruplar halinde aynı anda çeker.
async fn fetch_archive_rest() -> Vec<MediaItem> {
    let mut out = Vec::new();
    let mut page = 2;
    while page <= ARCHIVE_MAX_PAGE {
        let batch = futures::future::join_all((page..page + ARCHIVE_BATCH).map(|p| async move {
            let url = format!("{ARCHIVE_URL}/daha-fazla?page={p}");
            net::get_html(&url, Some(ARCHIVE_URL))
                .await
                .map(|json| parse_archive_more(&json))
        }))
        .await;
        let mut more = true;
        for res in batch {
            let (items, has_more) = res.unwrap_or_default();
            more &= has_more;
            out.extend(items);
        }
        if !more {
            break;
        }
        page += ARCHIVE_BATCH;
    }
    out
}

fn parse_search_html(html: &str) -> Vec<MediaItem> {
    let doc = doc(html);
    let mut items = Vec::new();
    let mut seen = HashSet::new();

    let primary_sel =
        sel(r#"#search-pane-series ul#search-grid-series li a[href*="/dizi/tanitim/"]"#);
    let mut anchors: Vec<_> = doc.select(&primary_sel).collect();
    if anchors.is_empty() {
        anchors = doc
            .select(&sel(r#"#search-pane-series a[href*="/dizi/tanitim/"]"#))
            .collect();
    }

    for el in anchors {
        let url = canonical_url(&attr(&el, "href"));
        if url.is_empty() || !seen.insert(url.to_ascii_lowercase()) {
            continue;
        }
        let img = first(&el, "img");
        let poster = image_of(img, BASE);
        let spans: Vec<String> = el
            .select(&sel("figcaption span"))
            .map(|s| net::decode_entities(&text_of(&s)))
            .filter(|s| !is_ignored_link_title(s))
            .collect();

        let title = spans
            .first()
            .cloned()
            .or_else(|| {
                let t = net::decode_entities(&attr(&el, "title"));
                (!is_ignored_link_title(&t)).then_some(t)
            })
            .or_else(|| {
                img.map(|i| net::decode_entities(&attr(&i, "alt")))
                    .filter(|t| !is_ignored_link_title(t))
            })
            .unwrap_or_default();

        if title.trim().is_empty() {
            continue;
        }

        let description = spans
            .get(1)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        items.push(MediaItem {
            title: title.trim().to_string(),
            url,
            poster,
            description,
            media_type: MediaType::Series,
            provider_name: NAME.into(),
            ..Default::default()
        });
    }
    items
}

fn parse_suggest_json(json: &str) -> Vec<MediaItem> {
    let Ok(val) = crate::net::parse_json(json) else {
        return Vec::new();
    };
    let Some(arr) = val.get("items").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    for entry in arr {
        let Some(raw_url) = entry.get("url").and_then(Value::as_str) else {
            continue;
        };
        if !raw_url.contains("/dizi/tanitim/") {
            continue;
        }
        let url = canonical_url(raw_url);
        let title = entry
            .get("title")
            .and_then(Value::as_str)
            .map(|s| net::decode_entities(s).trim().to_string())
            .unwrap_or_default();
        if !url.is_empty() && !title.is_empty() && seen.insert(url.to_ascii_lowercase()) {
            items.push(MediaItem {
                title,
                url,
                media_type: MediaType::Series,
                provider_name: NAME.into(),
                ..Default::default()
            });
        }
    }
    items
}

fn parse_showtv_episode_numbers(text: &str, url: &str, fallback_season: Option<u32>) -> (u32, u32) {
    if let Some(caps) = RE_SE_URL.captures(url) {
        let s = caps[1].parse::<u32>().unwrap_or(1).max(1);
        let e = caps[2].parse::<u32>().unwrap_or(1).max(1);
        return (s, e);
    }
    let (s, e) = net::parse_episode_numbers(text, url);
    (fallback_season.filter(|&n| n >= 1).unwrap_or(s), e)
}

fn meta_content(doc: &Html, css: &str) -> Option<String> {
    doc_first(doc, css)
        .map(|el| net::decode_entities(&attr(&el, "content")))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn clean_og_title(raw: &str) -> String {
    raw.trim()
        .strip_suffix("| Show TV")
        .or_else(|| raw.trim().strip_suffix("- Show TV"))
        .unwrap_or(raw)
        .trim()
        .to_string()
}

fn ld_image_url(val: &Value) -> Option<String> {
    match val {
        Value::String(s) => Some(s.clone()),
        Value::Object(m) => m.get("url").and_then(Value::as_str).map(str::to_string),
        Value::Array(a) => a.iter().find_map(ld_image_url),
        _ => None,
    }
}

fn push_episode(
    episodes: &mut Vec<EpisodeItem>,
    seen: &mut HashSet<String>,
    raw_url: &str,
    raw_title: &str,
    fallback_season: Option<u32>,
) {
    let url = canonical_url(raw_url);
    if url.is_empty()
        || !url.contains("/dizi/tum_bolumler/")
        || !seen.insert(url.to_ascii_lowercase())
    {
        return;
    }
    let decoded_title = net::decode_entities(raw_title).trim().to_string();
    let (season, episode) = parse_showtv_episode_numbers(&decoded_title, &url, fallback_season);
    let title = if decoded_title.is_empty() {
        format!("{season}. Sezon {episode}. Bölüm")
    } else {
        decoded_title
    };
    episodes.push(EpisodeItem {
        title,
        url,
        season,
        episode,
    });
}

fn parse_details(html: &str, page_url: &str) -> Option<MediaItem> {
    let doc = doc(html);
    let blocks = json_ld_objects(&doc);
    let mut maps = Vec::new();
    for b in &blocks {
        walk_json_ld(b, &mut maps);
    }

    let mut ld_title = None;
    let mut ld_desc = None;
    let mut ld_poster = None;
    let mut ld_episodes: Vec<(String, String)> = Vec::new();

    for map in maps {
        if has_ld_type(map, "TVSeries") {
            if ld_title.is_none() {
                ld_title = map
                    .get("name")
                    .and_then(Value::as_str)
                    .map(|s| net::decode_entities(s).trim().to_string())
                    .filter(|s| !s.is_empty());
            }
            if ld_desc.is_none() {
                ld_desc = map
                    .get("description")
                    .and_then(Value::as_str)
                    .map(|s| net::decode_entities(s).trim().to_string())
                    .filter(|s| !s.is_empty());
            }
            if ld_poster.is_none() {
                ld_poster = map
                    .get("image")
                    .and_then(ld_image_url)
                    .map(|u| net::absolute_url(&u, BASE))
                    .filter(|u| !u.is_empty());
            }
        } else if has_ld_type(map, "ItemList") {
            if let Some(elems) = map.get("itemListElement").and_then(Value::as_array) {
                for elem in elems {
                    let Some(ep_url) = elem.get("url").and_then(Value::as_str) else {
                        continue;
                    };
                    if !ep_url.contains("/dizi/tum_bolumler/") {
                        continue;
                    }
                    let ep_name = elem.get("name").and_then(Value::as_str).unwrap_or("");
                    ld_episodes.push((ep_url.to_string(), ep_name.to_string()));
                }
            }
        }
    }

    let h1_title = doc_first(&doc, "h1")
        .map(|el| net::decode_entities(&text_of(&el)))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let og_title = meta_content(&doc, r#"meta[property="og:title"]"#)
        .map(|s| clean_og_title(&s))
        .filter(|s| !s.is_empty());

    let title = ld_title.or(h1_title).or(og_title)?;

    let poster = meta_content(&doc, r#"meta[property="og:image"]"#)
        .map(|u| net::absolute_url(&u, BASE))
        .filter(|u| !u.is_empty())
        .or(ld_poster)
        .unwrap_or_default();

    let description = ld_desc.or_else(|| meta_content(&doc, r#"meta[name="description"]"#));

    let mut episodes = Vec::new();
    let mut seen_eps = HashSet::new();

    // 1) Sezon/bölüm seçicisi (`<option value="/dizi/tum_bolumler/...">`) tüm sezonları taşır.
    for opt in doc.select(&sel(r#"option[value*="/dizi/tum_bolumler/"]"#)) {
        let raw_url = attr(&opt, "value");
        let season_attr = attr(&opt, "data-season-id").parse::<u32>().ok();
        let raw_title = text_of(&opt);
        push_episode(
            &mut episodes,
            &mut seen_eps,
            &raw_url,
            &raw_title,
            season_attr,
        );
    }

    // 2) JSON-LD ItemList (son bölümler / seçim listesi olmayan sayfalar).
    for (ep_url, ep_name) in ld_episodes {
        push_episode(&mut episodes, &mut seen_eps, &ep_url, &ep_name, None);
    }

    // 3) Son çare: yalnızca bu dizinin slug'ını içeren HTML bölüm bağlantıları.
    if episodes.is_empty() {
        let series_slug = RE_SERIES_SLUG
            .captures(page_url)
            .map(|c| c[1].to_ascii_lowercase());
        for a in doc.select(&sel(r#"a[href*="/dizi/tum_bolumler/"]"#)) {
            let raw_url = attr(&a, "href");
            if let Some(ref slug) = series_slug {
                if !raw_url.to_ascii_lowercase().contains(slug) {
                    continue;
                }
            }
            let raw_title = {
                let t = attr(&a, "title");
                if t.is_empty() {
                    text_of(&a)
                } else {
                    t
                }
            };
            push_episode(&mut episodes, &mut seen_eps, &raw_url, &raw_title, None);
        }
    }

    episodes.sort_by_key(|e| (e.season, e.episode));

    Some(MediaItem {
        title,
        url: canonical_url(page_url),
        poster,
        description,
        media_type: MediaType::Series,
        provider_name: NAME.into(),
        episodes,
        ..Default::default()
    })
}

fn quality_rank(quality: &str) -> u32 {
    RE_QUALITY_P
        .captures(quality)
        .and_then(|c| c[1].parse::<u32>().ok())
        .unwrap_or(0)
}

fn parse_hope_video(html: &str) -> Option<StreamResult> {
    let doc = doc(html);
    let el = doc_first(&doc, "div.hope-video[data-hope-video]")
        .or_else(|| doc_first(&doc, "[data-hope-video]"))?;
    let raw = attr(&el, "data-hope-video");
    if raw.is_empty() {
        return None;
    }

    let root: Value = serde_json::from_str(&raw)
        .or_else(|_| serde_json::from_str(&net::decode_entities(&raw)))
        .ok()?;

    let raw_subs: Vec<SubtitleTrack> = root
        .get("subtitles")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|s| {
            let file = net::absolute_url(s.get("src")?.as_str()?, BASE);
            if file.is_empty() {
                return None;
            }
            let label = s
                .get("label")
                .and_then(Value::as_str)
                .map(|l| l.trim().to_string())
                .filter(|l| !l.is_empty())
                .unwrap_or_else(|| "Türkçe".to_string());
            let language = s
                .get("srclang")
                .and_then(Value::as_str)
                .filter(|l| !l.trim().is_empty())
                .map(net::guess_language_code)
                .unwrap_or_else(|| net::guess_language_code(&label));
            let default = s.get("default").and_then(Value::as_bool).unwrap_or(false);
            Some(SubtitleTrack {
                file,
                label,
                language,
                default,
            })
        })
        .collect();
    let subs = net::normalize_subtitles(raw_subs);

    let mut variants: Vec<StreamVariant> = Vec::new();
    let media = root.get("media")?;

    if let Some(m3u8_list) = media.get("m3u8").and_then(Value::as_array) {
        for item in m3u8_list {
            let Some(raw_src) = item.get("src").and_then(Value::as_str) else {
                continue;
            };
            let stream_url = net::absolute_url(raw_src, BASE);
            if stream_url.is_empty() {
                continue;
            }
            let raw_label = item
                .get("label")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let quality = if raw_label.is_empty() || raw_label.eq_ignore_ascii_case("auto") {
                "HLS".to_string()
            } else {
                format!("{raw_label} HLS")
            };
            variants.push(StreamVariant {
                label: format!("{NAME} ({quality})"),
                stream_url,
                referer: REFERER.to_string(),
                quality,
                is_hls: true,
                subtitles: subs.clone(),
            });
        }
    }

    if let Some(mp4_list) = media.get("mp4").and_then(Value::as_array) {
        let mut mp4_variants: Vec<(u32, StreamVariant)> = mp4_list
            .iter()
            .filter_map(|item| {
                let raw_src = item.get("src")?.as_str()?;
                let stream_url = net::absolute_url(raw_src, BASE);
                if stream_url.is_empty() {
                    return None;
                }
                let quality = item
                    .get("label")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("MP4")
                    .to_string();
                let rank = quality_rank(&quality);
                Some((
                    rank,
                    StreamVariant {
                        label: format!("{NAME} {quality}"),
                        stream_url,
                        referer: REFERER.to_string(),
                        quality,
                        is_hls: false,
                        subtitles: subs.clone(),
                    },
                ))
            })
            .collect();
        mp4_variants.sort_by_key(|a| std::cmp::Reverse(a.0));
        variants.extend(mp4_variants.into_iter().map(|(_, v)| v));
    }

    build_result(variants)
}

#[async_trait::async_trait]
impl MediaProvider for ShowtvProvider {
    fn id(&self) -> &'static str {
        "showtv"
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
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Vec::new();
        }
        let html_url = format!("{BASE}/arama?ara={}", enc(trimmed));
        let mut results = match net::get_html(&html_url, Some(BASE)).await {
            Some(html) => parse_search_html(&html),
            None => Vec::new(),
        };

        if results.is_empty() {
            let suggest_url = format!("{BASE}/arama/oneriler?q={}", enc(trimmed));
            if let Ok(parsed) = reqwest::Url::parse(&suggest_url) {
                if let Ok(resp) = net::client()
                    .get(parsed)
                    .header("X-Requested-With", "XMLHttpRequest")
                    .header(reqwest::header::REFERER, REFERER)
                    .send_site()
                    .await
                {
                    if resp.status().is_success() {
                        if let Ok(body) = resp.text().await {
                            results = parse_suggest_json(&body);
                        }
                    }
                }
            }
        }
        results
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let main_url = format!("{BASE}/diziler");
        let (main_html, archive_html, archive_rest) = tokio::join!(
            net::get_html(&main_url, Some(BASE)),
            net::get_html(ARCHIVE_URL, Some(BASE)),
            fetch_archive_rest()
        );
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        let pages = [main_html, archive_html].into_iter().flatten();
        for item in pages
            .flat_map(|html| parse_popular_html(&html))
            .chain(archive_rest)
        {
            if seen.insert(item.url.to_ascii_lowercase()) {
                out.push(item);
            }
        }
        out
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(BASE)).await?;
        parse_details(&html, url)
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let html = net::get_html(url, Some(BASE)).await?;
        if let Some(res) = parse_hope_video(&html) {
            return Some(res);
        }
        // Dizi tanıtım sayfası doğrudan verildiyse en güncel bölüme geç.
        if url.contains("/dizi/tanitim/") {
            let item = parse_details(&html, url)?;
            let ep = item.episodes.last()?;
            let ep_html = net::get_html(&ep.url, Some(url)).await?;
            return parse_hope_video(&ep_html);
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn popular_merges_duplicate_detaylar_links() {
        let html = r#"
        <html><body>
          <div class="slider">
            <a href="/dizi/tanitim/sevdan-bir-ates/3087" title="Sevdan Bir Ateş">
              <img src="https://mo.ciner.com.tr/showtv/iu/300x300/sevdan-bir-ates.jpg" alt="Sevdan Bir Ateş">
            </a>
            <a href="/dizi/tanitim/sevdan-bir-ates/3087" title="Detaylar">Detaylar</a>
            <a href="/dizi/tanitim/kizilcik-serbeti/2875" title="Detaylar">Detaylar</a>
            <a href="/dizi/tanitim/kizilcik-serbeti/2875">
              <img src="//mo.ciner.com.tr/showtv/iu/300x300/kizilcik-serbeti.jpg" alt="Kızılcık Şerbeti">
            </a>
          </div>
        </body></html>
        "#;
        let items = parse_popular_html(html);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].title, "Sevdan Bir Ateş");
        assert_eq!(
            items[0].url,
            "https://www.showtv.com.tr/dizi/tanitim/sevdan-bir-ates/3087"
        );
        assert_eq!(
            items[0].poster,
            "https://mo.ciner.com.tr/showtv/iu/300x300/sevdan-bir-ates.jpg"
        );
        assert_eq!(items[0].media_type, MediaType::Series);

        assert_eq!(items[1].title, "Kızılcık Şerbeti");
        assert_eq!(
            items[1].poster,
            "https://mo.ciner.com.tr/showtv/iu/300x300/kizilcik-serbeti.jpg"
        );
    }

    #[test]
    fn popular_falls_back_to_json_ld() {
        let html = r#"
        <html><head>
        <script type="application/ld+json">
        {"@context":"https://schema.org","@graph":[
          {"@type":"ItemList","itemListElement":[
            {"@type":"ListItem","position":1,"name":"Çukur","url":"https://www.showtv.com.tr/dizi/tanitim/cukur/2076"},
            {"@type":"ListItem","position":2,"name":"Ana Sayfa","url":"https://www.showtv.com.tr/"}
          ]}
        ]}
        </script>
        </head><body></body></html>
        "#;
        let items = parse_popular_html(html);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "Çukur");
        assert_eq!(
            items[0].url,
            "https://www.showtv.com.tr/dizi/tanitim/cukur/2076"
        );
    }

    #[test]
    fn search_html_and_suggest_json() {
        let html = r#"
        <html><body>
          <div id="search-pane-series">
            <ul id="search-grid-series">
              <li>
                <a title="Kızılcık Şerbeti" href="/dizi/tanitim/kizilcik-serbeti/2875">
                  <figure>
                    <img src="https://mo.ciner.com.tr/showtv/iu/300x300/kizilcik-serbeti.jpg" alt="Kızılcık Şerbeti">
                    <figcaption>
                      <span class="font-bold">Kızılcık Şerbeti</span>
                      <span class="text-sm">Kadrosunda Barış Kılıç...</span>
                    </figcaption>
                  </figure>
                </a>
              </li>
            </ul>
          </div>
          <div id="search-pane-programs">
            <ul id="search-grid-programs">
              <li><a href="/programlar/tanitim/test/1" title="Program">Program</a></li>
            </ul>
          </div>
        </body></html>
        "#;
        let items = parse_search_html(html);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "Kızılcık Şerbeti");
        assert_eq!(
            items[0].url,
            "https://www.showtv.com.tr/dizi/tanitim/kizilcik-serbeti/2875"
        );
        assert_eq!(
            items[0].description.as_deref(),
            Some("Kadrosunda Barış Kılıç...")
        );

        let more = r#"{"html":"<div data-box=\"type1\"><a href=\"\/dizi\/tanitim\/alev-alev\/2754\" title=\"Alev Alev\"><img src=\"https:\/\/mo.ciner.com.tr\/showtv\/iu\/300x300\/alev-alev.jpg\" alt=\"Alev Alev\"><\/a><a href=\"\/dizi\/tanitim\/alev-alev\/2754\" title=\"Detaylar\">Detaylar<\/a><\/div>","hasMore":true,"page":3}"#;
        let (archive, has_more) = parse_archive_more(more);
        assert!(has_more);
        assert_eq!(archive.len(), 1);
        assert_eq!(archive[0].title, "Alev Alev");
        assert_eq!(
            archive[0].url,
            "https://www.showtv.com.tr/dizi/tanitim/alev-alev/2754"
        );
        assert!(archive[0].poster.ends_with("/alev-alev.jpg"));
        let (empty, has_more) = parse_archive_more(r#"{"html":"","hasMore":false,"page":30}"#);
        assert!(empty.is_empty() && !has_more);

        let json = r#"{"items":[
          {"title":"\u00c7ukur Final B\u00f6l\u00fcm\u00fc","url":"\/dizi\/tanitim\/cukur\/2076","type":""},
          {"title":"\u00c7ukur T\u00fcm B\u00f6l\u00fcmleri","url":"\/dizi\/tum_bolumler\/cukur-sezon-4-bolum-131-izle\/96610","type":""}
        ]}"#;
        let suggested = parse_suggest_json(json);
        assert_eq!(suggested.len(), 1);
        assert_eq!(suggested[0].title, "Çukur Final Bölümü");
        assert_eq!(
            suggested[0].url,
            "https://www.showtv.com.tr/dizi/tanitim/cukur/2076"
        );
    }

    #[test]
    fn details_merges_options_and_json_ld_and_orders_episodes() {
        let html = r#"
        <html>
        <head>
          <meta property="og:image" content="https://mo.ciner.com.tr/showtv/iu/1070x600/cukur.jpg">
          <meta name="description" content="Kısa meta açıklama">
          <script type="application/ld+json">
          {"@context":"https://schema.org","@graph":[
            {"@type":"BreadcrumbList","itemListElement":[
              {"@type":"ListItem","position":1,"name":"Anasayfa","item":"https://www.showtv.com.tr/"}
            ]},
            {"@type":"TVSeries","name":"Çukur","description":"Koçovalı ailesinin hikayesi."},
            {"@type":"ItemList","itemListElement":[
              {"@type":"ListItem","position":1,"name":"Çukur 131. Bölüm","url":"https://www.showtv.com.tr/dizi/tum_bolumler/cukur-sezon-4-bolum-131-izle/96610"},
              {"@type":"ListItem","position":2,"name":"Çukur 130. Bölüm","url":"https://www.showtv.com.tr/dizi/tum_bolumler/cukur-sezon-4-bolum-130-izle/96464"}
            ]}
          ]}
          </script>
        </head>
        <body>
          <h1>ÇUKUR</h1>
          <select>
            <option value="">Bölüm seçiniz</option>
            <option value="/dizi/tum_bolumler/cukur-sezon-4-bolum-131-izle/96610" data-season-id="4">131. Bölüm</option>
            <option value="/dizi/tum_bolumler/cukur-sezon-1-bolum-1-izle/44332" data-season-id="1">1. Bölüm</option>
          </select>
          <a href="/dizi/tum_bolumler/baska-dizi-sezon-1-bolum-5-izle/99999">Başka Dizi</a>
        </body>
        </html>
        "#;
        let item =
            parse_details(html, "https://www.showtv.com.tr/dizi/tanitim/cukur/2076").unwrap();
        assert_eq!(item.title, "Çukur");
        assert_eq!(
            item.poster,
            "https://mo.ciner.com.tr/showtv/iu/1070x600/cukur.jpg"
        );
        assert_eq!(
            item.description.as_deref(),
            Some("Koçovalı ailesinin hikayesi.")
        );
        assert_eq!(item.episodes.len(), 3);
        assert_eq!((item.episodes[0].season, item.episodes[0].episode), (1, 1));
        assert_eq!(item.episodes[0].title, "1. Bölüm");
        assert_eq!(
            (item.episodes[1].season, item.episodes[1].episode),
            (4, 130)
        );
        assert_eq!(
            (item.episodes[2].season, item.episodes[2].episode),
            (4, 131)
        );
    }

    #[test]
    fn hope_video_extracts_hls_mp4_and_subtitles() {
        let html = r#"
        <html><body>
          <div class="hope-video" data-hope-video="{&quot;title&quot;:&quot;Kızılcık Şerbeti 149. Bölüm&quot;,&quot;media&quot;:{&quot;m3u8&quot;:[{&quot;label&quot;:&quot;Auto&quot;,&quot;src&quot;:&quot;https:\/\/vmcdn.ciner.com.tr\/ht\/2026\/12\/04\/TEST.m3u8&quot;,&quot;type&quot;:&quot;application\/x-mpegURL&quot;}],&quot;mp4&quot;:[{&quot;label&quot;:&quot;240p&quot;,&quot;src&quot;:&quot;https:\/\/vmcdn.ciner.com.tr\/ht\/2026\/12\/04\/TEST_426x240.mp4&quot;},{&quot;label&quot;:&quot;1080p&quot;,&quot;src&quot;:&quot;https:\/\/vmcdn.ciner.com.tr\/ht\/2026\/12\/04\/TEST_1920x1080.mp4&quot;}]},&quot;subtitles&quot;:[{&quot;src&quot;:&quot;https:\/\/vmcdn.ciner.com.tr\/ht\/2026\/12\/04\/TEST_tr.vtt?v=1&quot;,&quot;srclang&quot;:&quot;tr&quot;,&quot;label&quot;:&quot;Alt Yazı Açık&quot;,&quot;default&quot;:false}]}"></div>
        </body></html>
        "#;
        let res = parse_hope_video(html).unwrap();
        assert_eq!(
            res.stream_url,
            "https://vmcdn.ciner.com.tr/ht/2026/12/04/TEST.m3u8"
        );
        assert!(res.is_hls);
        assert_eq!(res.referer, "https://www.showtv.com.tr/");
        assert_eq!(res.subtitles.len(), 1);
        assert_eq!(
            res.subtitles[0].file,
            "https://vmcdn.ciner.com.tr/ht/2026/12/04/TEST_tr.vtt?v=1"
        );
        assert_eq!(res.subtitles[0].language, "tr");
        assert!(res.subtitles[0].default);
        assert_eq!(res.sources.len(), 3);
        assert_eq!(res.sources[0].quality, "HLS");
        assert_eq!(res.sources[1].quality, "1080p");
        assert!(!res.sources[1].is_hls);
        assert_eq!(res.sources[2].quality, "240p");
    }

    #[tokio::test]
    #[ignore = "canlı Show TV sitesi"]
    async fn live_showtv_flow() {
        let popular = ShowtvProvider.get_popular().await;
        assert!(!popular.is_empty(), "popüler dizi listesi boş");

        let found = ShowtvProvider.search("kızılcık").await;
        assert!(!found.is_empty(), "arama sonucu boş");
        let target = found[0].clone();

        let details = ShowtvProvider
            .get_details(&target.url)
            .await
            .expect("dizi ayrıntısı alınamadı");
        assert!(!details.episodes.is_empty(), "bölüm listesi boş");

        let latest = details.episodes.last().unwrap();
        let stream = ShowtvProvider
            .extract_stream(&latest.url)
            .await
            .expect("akış çıkarılamadı");
        assert!(!stream.stream_url.is_empty());
        let resp = net::client()
            .get(&stream.stream_url)
            .header(reqwest::header::REFERER, &stream.referer)
            .send()
            .await
            .expect("akış isteği başarısız");
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        assert!(
            popular.len() > 60,
            "arşiv sayfaları eksik: {}",
            popular.len()
        );
        println!(
            "popüler={}, dizi={}, {} bölüm, akış={} ({} kaynak, HTTP 200)",
            popular.len(),
            details.title,
            details.episodes.len(),
            stream.stream_url,
            stream.sources.len()
        );
    }
}
