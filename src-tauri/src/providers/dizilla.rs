//! DiziGOM (https://dizigom2.biz; dizigom.news redirects there). The `dizilla` id is kept from the
//! original C# provider for compatibility.

use std::collections::HashSet;
use std::sync::atomic::{AtomicUsize, Ordering};

use futures::future::join_all;
use futures::stream::{self, StreamExt};
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;
use url::Url;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{
    EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant, SubtitleTrack,
};
use crate::net;

const NAME: &str = "DiziGOM";
const MIRRORS: [&str; 3] = [
    "https://dizigom2.biz",
    "https://www.dizigom.news",
    "https://dizigom.news",
];
static ACTIVE_MIRROR: AtomicUsize = AtomicUsize::new(0);
const MAX_SEASONS: usize = 40;
/// Aynı anda çekilen sezon sayfası sayısı.
const SEASON_FETCHES: usize = 6;

static NUM: Lazy<Regex> = Lazy::new(|| Regex::new(r"(\d+(?:\.\d+)?)").unwrap());
static YEAR: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b((?:19|20)\d{2})\b").unwrap());
static EP_NUMS: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)-(\d+)-sezon-(\d+)-bolum").unwrap());
static SEASON_NO: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)[?&]sezon=(\d+)").unwrap());
static PAREN_YEAR: Lazy<Regex> = Lazy::new(|| Regex::new(r"\(((?:19|20)\d{2})\)").unwrap());
static CORE_JS: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?i)<script[^>]+src=["'](https?://[^"']+/(?:assets/js/core|e/c)\.js[^"']*)["']"#)
        .unwrap()
});
static PLAYER_JSON_A: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)window\.__PLAYER__\s*=\s*(\{[\s\S]*?\});\s*</script>").unwrap());
static PLAYER_JSON_B: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)window\.__PLAYER__\s*=\s*(\{[^\n]+\});").unwrap());
static SUFFIX_IZLE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)\s+(?:Dizi|Film)\s+izle.*$").unwrap());
static SUFFIX_SITE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\s*\|\s*Dizigom.*$").unwrap());

pub struct DizillaProvider;

fn active_base() -> &'static str {
    MIRRORS[ACTIVE_MIRROR.load(Ordering::Relaxed) % MIRRORS.len()]
}

async fn fetch_with_mirror(path: &str) -> Option<(String, &'static str)> {
    let primary = ACTIVE_MIRROR.load(Ordering::Relaxed) % MIRRORS.len();
    let order = std::iter::once(primary).chain((0..MIRRORS.len()).filter(move |i| *i != primary));
    for idx in order {
        let base = MIRRORS[idx];
        if let Some(h) = net::get_html(&format!("{base}{path}"), Some(&format!("{base}/"))).await {
            if !h.is_empty() {
                ACTIVE_MIRROR.store(idx, Ordering::Relaxed);
                return Some((h, base));
            }
        }
    }
    None
}

fn clean(raw: &str) -> String {
    let s = net::clean_title(raw);
    let s = SUFFIX_IZLE.replace(&s, "");
    SUFFIX_SITE.replace(&s, "").trim().to_string()
}

fn strip_hash(u: &str) -> String {
    u.split('#').next().unwrap_or("").to_string()
}

fn parse_cards(html: &str, base: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for a in d.select(&sel("a[href*='/diziler/'], a[href*='/film/']")) {
        let Some(img) = first(&a, "img") else {
            continue;
        };
        let href = net::absolute_url(&attr(&a, "href"), base);
        let lower = href.to_lowercase();
        if href.is_empty()
            || lower.contains("/tur/")
            || lower.contains("/platform/")
            || !seen.insert(lower.clone())
        {
            continue;
        }
        let mut raw = first(&a, "h3")
            .map(|h| net::decode_entities(&text_of(&h)).trim().to_string())
            .unwrap_or_default();
        if raw.is_empty() {
            raw = attr(&img, "alt");
        }
        if raw.is_empty() {
            raw = attr(&a, "title");
        }
        let title = clean(&raw);
        let poster = net::get_image_src(&img, base);
        if title.is_empty() || poster.is_empty() {
            continue;
        }
        let rating = first(&a, "[class*='badge-rating']")
            .and_then(|n| NUM.captures(&text_of(&n)).map(|c| c[1].to_string()));
        let year =
            first(&a, "p").and_then(|n| YEAR.captures(&text_of(&n)).map(|c| c[1].to_string()));
        let is_movie = lower.contains("/film/");
        out.push(MediaItem {
            url: href,
            title,
            poster,
            rating,
            year,
            provider_name: NAME.into(),
            media_type: if is_movie {
                MediaType::Movie
            } else {
                MediaType::Series
            },
            ..Default::default()
        });
        if out.len() >= 24 {
            break;
        }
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
    for a in d.select(&sel("a[href*='-bolum']")) {
        let abs = strip_hash(&net::absolute_url(&attr(&a, "href"), page_url));
        let Some(m) = EP_NUMS.captures(&abs) else {
            continue;
        };
        if abs.is_empty() || !seen.insert(abs.to_lowercase()) {
            continue;
        }
        let s = m[1].parse().ok().filter(|v| *v > 0).unwrap_or(1u32);
        let e = m[2].parse().ok().filter(|v| *v > 0).unwrap_or(1u32);
        eps.push(EpisodeItem {
            title: format!("{s}. Sezon {e}. Bölüm"),
            url: abs,
            season: s,
            episode: e,
        });
    }
}

/// Returns `(item without episodes, season page urls)`.
fn parse_details_head(html: &str, url: &str) -> (MediaItem, Vec<String>) {
    let d = doc(html);
    let mut raw = doc_first(&d, "h1").map(|h| text_of(&h)).unwrap_or_default();
    if raw.trim().is_empty() {
        raw = doc_first(&d, "meta[property='og:title']")
            .map(|m| attr(&m, "content"))
            .unwrap_or_default();
    }
    let title = clean(if raw.trim().is_empty() { "Dizi" } else { &raw });
    let meta = |css: &str| {
        doc_first(&d, css)
            .map(|m| attr(&m, "content"))
            .unwrap_or_default()
    };
    // `og:image` yatay kapaktır; dikey afiş başlığın yanındadır.
    let mut poster = image_of(doc_first(&d, ".shadow-poster img"), url);
    if poster.is_empty() {
        poster = net::absolute_url(&meta("meta[property='og:image']"), url);
    }
    // Meta açıklaması kırpılmıştır; tam özet başlığın altındaki paragraftır.
    let mut desc = doc_first(&d, "h1 ~ p.leading-relaxed")
        .map(|p| text_of(&p))
        .unwrap_or_default();
    if desc.is_empty() {
        desc = net::decode_entities(&meta("meta[name='description']"))
            .trim()
            .to_string();
    }
    let year = PAREN_YEAR
        .captures(&format!(
            "{} {}",
            meta("meta[property='og:image:alt']"),
            meta("meta[name='description']")
        ))
        .map(|c| c[1].to_string());
    let rating = doc_first(&d, "dd .text-star")
        .and_then(|n| NUM.captures(&text_of(&n)).map(|c| c[1].to_string()));
    let is_movie = url.to_lowercase().contains("/film/");

    let mut seasons = Vec::new();
    let mut seen = HashSet::new();
    if !is_movie {
        for a in d.select(&sel("a[href*='?sezon=']")) {
            let abs = strip_hash(&net::absolute_url(&attr(&a, "href"), url));
            if !abs.is_empty() && seen.insert(abs.to_lowercase()) {
                seasons.push(abs);
            }
        }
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
            media_type: if is_movie {
                MediaType::Movie
            } else {
                MediaType::Series
            },
            ..Default::default()
        },
        seasons,
    )
}

/// Dizi sayfasında bölümleri zaten listelenen sezonları ayıklar. Sayfadaki
/// "İlk Bölüm" düğmesi tek başına bir sezonu listelenmiş saydırmaz.
fn missing_seasons(season_urls: Vec<String>, listed: &[EpisodeItem]) -> Vec<String> {
    season_urls
        .into_iter()
        .filter(|u| {
            let Some(n) = SEASON_NO.captures(u).and_then(|c| c[1].parse::<u32>().ok()) else {
                return true;
            };
            listed.iter().filter(|e| e.season == n).count() < 2
        })
        .take(MAX_SEASONS)
        .collect()
}

/// Sayfaları sırasını koruyarak, aynı anda en çok `SEASON_FETCHES` istekle çeker.
async fn fetch_pages(urls: &[String], referer: &str) -> Vec<Option<String>> {
    let tasks: Vec<_> = urls
        .iter()
        .map(|u| net::get_html(u, Some(referer)))
        .collect();
    stream::iter(tasks).buffered(SEASON_FETCHES).collect().await
}

/// Returns `(first episode url, pilavyer slugs, core.js url, iframe urls)`.
fn page_players(
    html: &str,
    page_url: &str,
) -> (Option<String>, Vec<String>, Option<String>, Vec<String>) {
    let d = doc(html);
    let first_ep = doc_first(&d, "a[href*='-sezon-'][href*='-bolum']")
        .map(|a| net::absolute_url(&attr(&a, "href"), page_url))
        .filter(|s| !s.is_empty());
    let mut slugs: Vec<String> = Vec::new();
    for n in d.select(&sel("[data-pv]")) {
        let s = attr(&n, "data-pv");
        if !s.is_empty() && !slugs.contains(&s) {
            slugs.push(s);
        }
    }
    let core = CORE_JS.captures(html).map(|c| c[1].to_string());
    let mut iframes: Vec<String> = Vec::new();
    for ifr in d.select(&sel("iframe")) {
        let abs = net::absolute_url(&iframe_src(&ifr), page_url);
        let l = abs.to_lowercase();
        if !abs.is_empty()
            && !l.contains("youtube")
            && !l.contains("youtu.be")
            && !iframes.contains(&abs)
        {
            iframes.push(abs);
        }
    }
    (first_ep, slugs, core, iframes)
}

fn parse_pilavyer(player_html: &str, play_origin: &str) -> Option<StreamVariant> {
    let json = PLAYER_JSON_A
        .captures(player_html)
        .or_else(|| PLAYER_JSON_B.captures(player_html))?[1]
        .to_string();
    let root: Value = crate::net::parse_json(&json).ok()?;
    let stream_url = net::absolute_url(root.get("stream")?.as_str()?, play_origin);
    if stream_url.is_empty() {
        return None;
    }
    let s = |v: &Value, k: &str| {
        v.get(k)
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .trim()
            .to_string()
    };

    let mut subs = Vec::new();
    if let Some(arr) = root.get("subs").and_then(|v| v.as_array()) {
        for sub in arr {
            let file = net::absolute_url(&s(sub, "src"), play_origin);
            if file.is_empty() {
                continue;
            }
            let label = Some(s(sub, "label"))
                .filter(|x| !x.is_empty())
                .unwrap_or_else(|| "Altyazı".into());
            let lang_raw = s(sub, "lang");
            let lang = net::guess_language_code(if lang_raw.is_empty() {
                &label
            } else {
                &lang_raw
            });
            let is_def = match sub.get("default") {
                Some(Value::Bool(b)) => *b,
                Some(Value::Number(n)) => n.as_i64() == Some(1),
                _ => false,
            };
            subs.push(SubtitleTrack {
                file,
                label,
                default: is_def || lang == "tr",
                language: lang,
            });
        }
    }

    let mut label = "DiziGOM HLS".to_string();
    if let Some(auds) = root.get("audios").and_then(|v| v.as_array()) {
        let has_tr = auds.iter().any(|a| {
            s(a, "lang").eq_ignore_ascii_case("tr")
                || s(a, "label").to_lowercase().contains("dublaj")
        });
        label = if auds.len() > 1 && has_tr {
            "Dual (TR+EN)".into()
        } else if has_tr {
            "Türkçe Dublaj".into()
        } else if !subs.is_empty() {
            "Türkçe Altyazılı".into()
        } else {
            label
        };
    }

    Some(StreamVariant {
        label,
        stream_url,
        referer: format!("{play_origin}/"),
        quality: "1080p HLS (DiziGOM)".into(),
        is_hls: true,
        subtitles: net::normalize_subtitles(subs),
    })
}

async fn extract_pilavyer(
    play_origin: &str,
    slug: &str,
    episode_url: &str,
) -> Option<StreamVariant> {
    let player_url = format!("{play_origin}/assets/js/s.php?s={}", enc(slug));
    let html = net::get_html(&player_url, Some(episode_url)).await?;
    parse_pilavyer(&html, play_origin)
}

#[async_trait::async_trait]
impl MediaProvider for DizillaProvider {
    fn id(&self) -> &'static str {
        "dizilla"
    }
    fn name(&self) -> &'static str {
        NAME
    }
    fn priority(&self) -> u8 {
        3
    }
    fn supports_series(&self) -> bool {
        true
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        if query.trim().is_empty() {
            return Vec::new();
        }
        match fetch_with_mirror(&format!("/ara?q={}", enc(query.trim()))).await {
            Some((h, base)) => parse_cards(&h, base),
            None => Vec::new(),
        }
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let mut items = match fetch_with_mirror("/").await {
            Some((h, base)) => parse_cards(&h, base),
            None => Vec::new(),
        };
        if items.len() < 8 {
            if let Some((h, base)) = fetch_with_mirror("/dizi-izle/").await {
                let mut seen: HashSet<String> =
                    items.iter().map(|i| i.url.to_lowercase()).collect();
                items.extend(
                    parse_cards(&h, base)
                        .into_iter()
                        .filter(|i| seen.insert(i.url.to_lowercase())),
                );
            }
        }
        items
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(&format!("{}/", active_base()))).await?;
        let (mut item, season_urls) = parse_details_head(&html, url);
        if item.media_type == MediaType::Movie {
            return Some(item);
        }

        let mut eps = Vec::new();
        let mut seen = HashSet::new();
        collect_episodes(&html, url, &mut eps, &mut seen);
        let season_urls = missing_seasons(season_urls, &eps);
        let pages = fetch_pages(&season_urls, url).await;
        for (u, h) in season_urls.iter().zip(pages) {
            if let Some(h) = h {
                collect_episodes(&h, u, &mut eps, &mut seen);
            }
        }
        eps.sort_by_key(|e| (e.season, e.episode));
        item.episodes = eps;
        Some(item)
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut target_url = url.to_string();
        let mut html = net::get_html(&target_url, Some(&format!("{}/", active_base()))).await?;
        let mut players = page_players(&html, &target_url);

        if target_url.to_lowercase().contains("/diziler/") {
            if let Some(ep) = players.0.clone() {
                if let Some(ep_html) = net::get_html(&ep, Some(&target_url)).await {
                    if !ep_html.is_empty() {
                        html = ep_html;
                        players = page_players(&html, &ep);
                        target_url = ep;
                    }
                }
            }
        }
        let (_, slugs, core, iframes) = players;
        let target_ref = target_url.as_str();

        let mut variants: Vec<StreamVariant> = Vec::new();
        if let Some(origin) = core
            .as_deref()
            .and_then(|c| Url::parse(c).ok())
            .map(|u| u.origin().ascii_serialization())
            .filter(|o| o != "null")
        {
            if !slugs.is_empty() {
                let origin_ref = origin.as_str();
                let tasks = slugs
                    .iter()
                    .take(3)
                    .map(|s| extract_pilavyer(origin_ref, s, target_ref));
                variants.extend(join_all(tasks).await.into_iter().flatten());
            }
        }

        if variants.is_empty() {
            let tasks = iframes.into_iter().take(3).map(|em| async move {
                let r = net::resolve_embed(&em, target_ref).await?;
                let mut v = variant_from(r, "DiziGOM Player");
                if v.referer.is_empty() {
                    v.referer = em.clone();
                }
                Some(v)
            });
            variants.extend(join_all(tasks).await.into_iter().flatten());
        }
        build_result(variants)
    }
}

/// Parsers run on saved pages (`cargo run --example fixturegrab` refreshes them).
#[cfg(test)]
mod fixture_tests {
    use super::*;
    use crate::providers::common::fixture_support::*;

    const HOME: &str = include_str!("../../tests/fixtures/dizilla/home.html");
    const SERIES: &str = include_str!("../../tests/fixtures/dizilla/series.html");
    const EPISODE: &str = include_str!("../../tests/fixtures/dizilla/episode.html");
    const SERIES_URL: &str = "https://www.dizigom.news/diziler/carrie/";
    const EPISODE_URL: &str = "https://www.dizigom.news/carrie-1-sezon-1-bolum/";

    #[test]
    fn home_cards() {
        let cards = parse_cards(HOME, MIRRORS[0]);
        assert_cards(&cards, 5);
        assert!(
            cards.iter().any(|c| c.url == SERIES_URL),
            "the saved series is not on the home page"
        );
    }

    #[test]
    fn series_page() {
        let (item, _seasons) = parse_details_head(SERIES, SERIES_URL);
        assert_eq!(item.title, "Carrie");
        assert_eq!(item.media_type, MediaType::Series);
        assert_eq!(item.year.as_deref(), Some("2026"));
        assert_eq!(item.rating.as_deref(), Some("7.5"));
        assert!(
            item.poster.contains("/posters/"),
            "poster: {:?}",
            item.poster
        );
        assert!(item
            .description
            .as_deref()
            .is_some_and(|d| !d.ends_with("....")));
        let mut eps = Vec::new();
        collect_episodes(SERIES, SERIES_URL, &mut eps, &mut HashSet::new());
        assert_episodes(&eps);
    }

    #[test]
    fn season_pages_to_fetch() {
        let ep = |season, episode| EpisodeItem {
            season,
            episode,
            ..Default::default()
        };
        let urls: Vec<String> = (1..=12)
            .map(|n| format!("https://dizigom2.biz/diziler/x/?sezon={n}"))
            .collect();
        // 1. sezon sayfada listeli; 3. sezondan yalnız tek bağlantı var.
        let listed = vec![ep(1, 1), ep(1, 2), ep(1, 3), ep(3, 1)];
        let left = missing_seasons(urls, &listed);
        assert_eq!(left.len(), 11);
        assert!(!left.iter().any(|u| u.ends_with("sezon=1")));
        for n in [3, 10, 11, 12] {
            assert!(left.iter().any(|u| u.ends_with(&format!("sezon={n}"))));
        }
    }

    #[test]
    fn episode_players() {
        let (_, slugs, core, iframes) = page_players(EPISODE, EPISODE_URL);
        assert!(
            (core.is_some() && !slugs.is_empty()) || !iframes.is_empty(),
            "no player: slugs {slugs:?}, core {core:?}, iframes {iframes:?}"
        );
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_popular_search_details_and_stream() {
        let p = DizillaProvider;
        let popular = p.get_popular().await;
        assert_cards(&popular, 10);
        println!("popular: {}", popular.len());

        let found = p.search("the walking dead").await;
        let hit = found
            .iter()
            .find(|i| i.url.ends_with("/diziler/the-walking-dead/"))
            .expect("dizi bulunamadı");
        println!(
            "search: {} sonuç, {} -> {}",
            found.len(),
            hit.title,
            hit.url
        );

        let details = p.get_details(&hit.url).await.expect("ayrıntı yok");
        assert_episodes(&details.episodes);
        let seasons: HashSet<u32> = details.episodes.iter().map(|e| e.season).collect();
        println!(
            "details: {} ({:?}, {:?}), {} bölüm, {} sezon, poster {}",
            details.title,
            details.year,
            details.rating,
            details.episodes.len(),
            seasons.len(),
            details.poster
        );
        assert!(seasons.len() >= 11, "eksik sezon: {seasons:?}");
        assert!(details.year.is_some());

        let ep = details
            .episodes
            .iter()
            .find(|e| e.season == 10)
            .expect("10. sezon yok");
        let res = p.extract_stream(&ep.url).await.expect("akış yok");
        let resp = net::client()
            .get(&res.stream_url)
            .header("Referer", &res.referer)
            .send()
            .await
            .expect("akış isteği başarısız");
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        println!(
            "stream {}: HTTP {status} kaynak={} altyazı={} m3u8={}",
            ep.url,
            res.sources.len(),
            res.subtitles.len(),
            body.contains("#EXTM3U")
        );
        assert_eq!(status, 200);
        assert!(body.contains("#EXTM3U"));
    }
}
