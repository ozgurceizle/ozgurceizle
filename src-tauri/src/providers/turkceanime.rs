//! Türkçe Anime (`turkceanime.com` / Toruko): Türkçe altyazılı ve dublajlı anime.
//!
//! - Ana sayfa `/`: popüler/güncel animeler (`a.tile-link[href^='/anime/']`).
//! - Arama `/ara/?q=<sorgu>`: aynı kart yapısı.
//! - Dizi sayfası `/anime/<slug>/`: başlık (`h1.hero-title`) ve sezon/bölüm kartları
//!   (`a.ep-card[href]`). Sayfa sezon başına ilk 24 bölümü gösterir; kalanı
//!   `/anime/<slug>/<s>-sezon/?sayfa=<n>` sayfalarından (48'er bölüm) tamamlanır.
//!   Filmler tek `/anime/<slug>/izle/` sayfasıyla oynar.
//! - Oynatma: bölüm sayfasındaki `article.watch-room[data-episode-id]` kimliğiyle
//!   `/api/episode/<id>/sources` sorgulanır. Yalnızca `premium: false` ve kilitli
//!   olmayan (`locked != true`) açık kaynaklar `/player/<token>` üzerinden çözülür:
//!   - Tau Video gömmesi (`iframe[data-src]`): `common::resolve_tau_video` ile MP4.
//!   - Doğrudan HLS (`script#stream-url` JSON): `/hls?u=...` m3u8 akışı.
//!   - Diğer gömmeler: `net::resolve_embed` genel çözücüsü.

use std::collections::{BTreeMap, HashSet};
use std::time::Duration;

use futures::future::join_all;
use futures::StreamExt;
use once_cell::sync::Lazy;
use regex::Regex;
use scraper::Html;
use serde_json::Value;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;

const ID: &str = "turkceanime";
const NAME: &str = "Türkçe Anime";
const BASE: &str = "https://turkceanime.com";
const MAX_SOURCES: usize = 6;
/// Sezon sayfasındaki bölüm sayısı.
const SEASON_PAGE: u32 = 48;
const MAX_SEASON_PAGES: u32 = 40;
const SEASON_FETCH_PARALLEL: usize = 8;
const SEASON_FETCH_LIMIT: Duration = Duration::from_secs(9);

static TOTAL_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(\d+)\s*bölüm").unwrap());

pub struct TurkceanimeProvider;

#[derive(Debug, Clone, PartialEq, Eq)]
struct OpenSource {
    token: String,
    label: String,
    quality: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum PlayerTarget {
    Embed(String),
    Hls(String),
}

fn build_series_item(title: String, url: String, poster: String) -> Option<MediaItem> {
    let title = net::decode_entities(&title).trim().to_string();
    (!title.is_empty()).then(|| MediaItem {
        title,
        url,
        poster,
        media_type: MediaType::Series,
        provider_id: ID.into(),
        provider_name: NAME.into(),
        ..Default::default()
    })
}

fn parse_cards(html: &str) -> Vec<MediaItem> {
    let mut seen = HashSet::new();
    doc(html)
        .select(&sel("a.tile-link[href^='/anime/']"))
        .filter_map(|a| {
            let path = attr(&a, "href");
            // Yalnızca `/anime/<slug>/` kartlarını al; bölüm bağlantılarını atla.
            if path.trim_matches('/').split('/').count() != 2 || !seen.insert(path.clone()) {
                return None;
            }
            let img = first(&a, "img[alt]");
            let title = img
                .as_ref()
                .map(|i| attr(i, "alt"))
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| text_of(&a));
            let poster = image_of(img, BASE);
            let mut item = build_series_item(title, net::absolute_url(&path, BASE), poster)?;
            // Alt satır yıl ya da "12 izlenme" olabilir; yalnızca yıl alınır.
            item.year = first(&a, ".tile-sub")
                .map(|e| text_of(&e))
                .filter(|t| t.len() == 4)
                .and_then(|t| net::extract_year(&t));
            Some(item)
        })
        .collect()
}

fn episode_title(season: u32, episode: u32, name: Option<String>) -> String {
    match name {
        Some(n) => format!("{season}. Sezon {episode}. Bölüm · {n}"),
        None => format!("{season}. Sezon {episode}. Bölüm"),
    }
}

/// `a.ep-card` bölüm kartları; `/izle/` (film) bağlantıları atlanır.
fn parse_episode_cards(d: &Html) -> Vec<EpisodeItem> {
    d.select(&sel("a.ep-card[href]"))
        .filter_map(|a| {
            let path = attr(&a, "href");
            let mut parts = path
                .strip_prefix("/anime/")?
                .trim_end_matches('/')
                .split('/');
            let _slug = parts.next()?;
            let season = parts.next()?.strip_suffix("-sezon")?.parse::<u32>().ok()?;
            let episode = parts.next()?.strip_suffix("-bolum")?.parse::<u32>().ok()?;
            let name = first(&a, ".ep-t")
                .map(|e| text_of(&e))
                .filter(|t| !t.is_empty());
            (season >= 1 && episode >= 1).then(|| EpisodeItem {
                season,
                episode,
                title: episode_title(season, episode, name),
                url: net::absolute_url(&path, BASE),
            })
        })
        .collect()
}

/// Dizi sayfasında kırpılmış sezonlar: `(sezon, toplam bölüm)`
/// ("1. Sezon: tüm 28 bölüm ›" bağlantısından).
fn parse_season_totals(html: &str) -> Vec<(u32, u32)> {
    doc(html)
        .select(&sel("p.more a[href$='-sezon/']"))
        .filter_map(|a| {
            let href = attr(&a, "href");
            let season = href
                .trim_end_matches('/')
                .rsplit('/')
                .next()?
                .strip_suffix("-sezon")?
                .parse::<u32>()
                .ok()?;
            let total = TOTAL_RE.captures(&text_of(&a))?[1].parse::<u32>().ok()?;
            (season >= 1 && total >= 1).then_some((season, total))
        })
        .collect()
}

/// Bölümleri `(sezon, bölüm)` ile birleştirir; adı olan kart kazanır.
fn merge_episodes(lists: impl IntoIterator<Item = EpisodeItem>) -> Vec<EpisodeItem> {
    let mut map: BTreeMap<(u32, u32), EpisodeItem> = BTreeMap::new();
    for ep in lists {
        match map.get_mut(&(ep.season, ep.episode)) {
            Some(old) if old.title.contains(" · ") || !ep.title.contains(" · ") => {}
            Some(old) => *old = ep,
            None => {
                map.insert((ep.season, ep.episode), ep);
            }
        }
    }
    map.into_values().collect()
}

/// Film sayfasındaki oynatma bağlantısı (`/anime/<slug>/izle/`).
fn parse_movie_watch_url(d: &Html) -> Option<String> {
    d.select(&sel(
        "a.ep-card[href$='/izle/'], a.btn-primary[href$='/izle/']",
    ))
    .map(|a| net::absolute_url(&attr(&a, "href"), BASE))
    .find(|u| u.starts_with("https://turkceanime.com/anime/"))
}

fn hero_text(d: &Html, css: &str) -> Option<String> {
    doc_first(d, css)
        .map(|e| text_of(&e))
        .filter(|t| !t.is_empty())
}

fn parse_details(html: &str, url: &str) -> Option<MediaItem> {
    let d = doc(html);
    let title = text_of(&doc_first(&d, "h1.hero-title")?);
    let poster = image_of(doc_first(&d, "img[src*='/anime/afis/']"), BASE);
    let poster = if poster.is_empty() {
        doc_first(&d, "meta[property='og:image']")
            .map(|el| net::absolute_url(&attr(&el, "content"), BASE))
            .unwrap_or_default()
    } else {
        poster
    };

    let mut media = build_series_item(title, url.into(), poster)?;
    // Sayfadaki özet; yoksa SEO açıklaması.
    media.description = hero_text(&d, "p.room-desc").or_else(|| {
        doc_first(&d, "meta[name='description']")
            .map(|el| {
                net::decode_entities(&attr(&el, "content"))
                    .trim()
                    .to_string()
            })
            .filter(|s| !s.is_empty())
    });
    media.year = hero_text(&d, ".hero-meta a[href^='/yil/']").and_then(|y| net::extract_year(&y));
    media.rating = hero_text(&d, ".hero-meta .score").and_then(|raw| {
        let n: f64 = raw
            .trim_start_matches(|c: char| !c.is_ascii_digit())
            .replace(',', ".")
            .parse()
            .ok()?;
        (n > 0.0 && n <= 10.0).then(|| format!("{n:.1}"))
    });
    // "Frieren: Beyond Journey's End · Türkçe altyazılı anime izle"
    media.original_title = hero_text(&d, ".hero-aka")
        .and_then(|aka| aka.split(" · ").next().map(|s| s.trim().to_string()))
        .filter(|aka| {
            !aka.is_empty()
                && !aka.to_lowercase().contains("izle")
                && !aka.eq_ignore_ascii_case(&media.title)
        });

    media.episodes = merge_episodes(parse_episode_cards(&d));

    let is_movie = doc_first(&d, "meta[property='og:type']")
        .is_some_and(|m| attr(&m, "content").eq_ignore_ascii_case("video.movie"));
    if is_movie && parse_movie_watch_url(&d).is_some() {
        media.media_type = MediaType::Movie;
        media.episodes.clear();
        return Some(media);
    }

    (!media.episodes.is_empty()).then_some(media)
}

fn parse_episode_id(html: &str) -> Option<u64> {
    let d = doc(html);
    attr(
        &doc_first(&d, "article.watch-room[data-episode-id]")?,
        "data-episode-id",
    )
    .parse::<u64>()
    .ok()
}

fn is_valid_token(token: &str) -> bool {
    !token.is_empty()
        && token
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}

/// Açık kaynaklar, çevirmenler arasında sırayla: önce her çevirmenin en iyi
/// kaynağı, sonra aynı çevirmenlerin öteki sunucuları. Böylece ilk çevirmenin
/// kalite kopyaları (1080p/720p/480p) öteki fansubların yerini kaplamaz.
fn parse_open_sources(v: &Value) -> Vec<OpenSource> {
    let mut seen = HashSet::new();
    let mut groups: Vec<Vec<OpenSource>> = Vec::new();

    for translator in v["translators"].as_array().into_iter().flatten() {
        let translator_name = translator["name"]
            .as_str()
            .map(str::trim)
            .filter(|n| !n.is_empty() && !n.eq_ignore_ascii_case("Bilinmeyen çevirmen"));
        // Sunucu başına ilk (en yüksek kaliteli) kaynak öne, kalite kopyaları arkaya.
        let mut hosts = HashSet::new();
        let (mut firsts, mut rest) = (Vec::new(), Vec::new());

        for source in translator["sources"].as_array().into_iter().flatten() {
            if source["premium"] != false || source["locked"] == true {
                continue;
            }
            let Some(token) = source["token"].as_str().map(str::trim) else {
                continue;
            };
            if !is_valid_token(token) || !seen.insert(token.to_string()) {
                continue;
            }

            let host = source["host"].as_str().unwrap_or("Kaynak").trim();
            let label = match translator_name {
                Some(name) => {
                    let short: String = name.chars().take(32).collect();
                    format!("{host} · {short}")
                }
                None => host.to_string(),
            };
            let quality = source["quality"]
                .as_str()
                .map(str::trim)
                .filter(|q| !q.is_empty() && *q != "standard")
                .unwrap_or("Auto")
                .to_string();

            let open = OpenSource {
                token: token.to_string(),
                label,
                quality,
            };
            if hosts.insert(host.to_lowercase()) {
                firsts.push(open);
            } else {
                rest.push(open);
            }
        }
        firsts.extend(rest);
        if !firsts.is_empty() {
            groups.push(firsts);
        }
    }

    let mut out = Vec::new();
    let longest = groups.iter().map(Vec::len).max().unwrap_or(0);
    for round in 0..longest {
        for group in &groups {
            if let Some(src) = group.get(round) {
                out.push(src.clone());
                if out.len() >= MAX_SOURCES {
                    return out;
                }
            }
        }
    }
    out
}

fn parse_player_target(html: &str) -> Option<PlayerTarget> {
    let d = doc(html);
    if let Some(iframe) = doc_first(&d, "iframe[data-src], iframe[src]") {
        let src = iframe_src(&iframe);
        if !src.is_empty() {
            return Some(PlayerTarget::Embed(net::absolute_url(&src, BASE)));
        }
    }

    if let Some(script) = doc_first(&d, "script#stream-url") {
        let raw = script.text().collect::<String>();
        if let Ok(path) = serde_json::from_str::<String>(raw.trim()) {
            let abs = net::absolute_url(path.trim(), BASE);
            if !abs.is_empty() {
                return Some(PlayerTarget::Hls(abs));
            }
        }
    }

    None
}

async fn resolve_source(source: OpenSource, page_url: &str) -> Vec<StreamVariant> {
    let player_url = format!("{BASE}/player/{}", source.token);
    let Some(player_html) = net::get_html(&player_url, Some(page_url)).await else {
        return Vec::new();
    };
    let Some(target) = parse_player_target(&player_html) else {
        return Vec::new();
    };

    match target {
        PlayerTarget::Embed(embed_url) => {
            let tau = resolve_tau_video(&embed_url, &source.label).await;
            if !tau.is_empty() {
                return tau;
            }
            if net::is_youtube_url(&embed_url) {
                return Vec::new();
            }
            net::resolve_embed(&embed_url, &player_url)
                .await
                .map(|r| vec![variant_from(r, &source.label)])
                .unwrap_or_default()
        }
        PlayerTarget::Hls(stream_url) => {
            if !stream_url.starts_with("https://")
                || (!stream_url.starts_with("https://turkceanime.com/hls")
                    && !stream_url.contains(".m3u8"))
            {
                return Vec::new();
            }
            vec![StreamVariant {
                label: source.label,
                quality: source.quality,
                stream_url,
                referer: player_url,
                is_hls: true,
                subtitles: Vec::new(),
            }]
        }
    }
}

async fn season_page(base: &str, referer: &str, season: u32, page: u32) -> Vec<EpisodeItem> {
    let url = if page == 1 {
        format!("{base}/{season}-sezon/")
    } else {
        format!("{base}/{season}-sezon/?sayfa={page}")
    };
    match net::get_html(&url, Some(referer)).await {
        Some(html) => parse_episode_cards(&doc(&html)),
        None => Vec::new(),
    }
}

/// Kırpılmış sezonların kalan bölümlerini sezon sayfalarından toplar. Süre
/// dolarsa ya da bir sayfa gelmezse eksik numaralar adres kalıbıyla doldurulur.
async fn complete_seasons(
    series_url: &str,
    shown: Vec<EpisodeItem>,
    truncated: &[(u32, u32)],
) -> Vec<EpisodeItem> {
    let base = series_url.trim_end_matches('/');
    let pages: Vec<(u32, u32)> = truncated
        .iter()
        .flat_map(|&(season, total)| {
            (1..=total.div_ceil(SEASON_PAGE).min(MAX_SEASON_PAGES)).map(move |page| (season, page))
        })
        .collect();
    let jobs: Vec<_> = pages
        .into_iter()
        .map(|(season, page)| season_page(base, series_url, season, page))
        .collect();
    let mut fetches = futures::stream::iter(jobs).buffer_unordered(SEASON_FETCH_PARALLEL);

    let mut all = shown;
    let deadline = tokio::time::Instant::now() + SEASON_FETCH_LIMIT;
    while let Ok(Some(eps)) = tokio::time::timeout_at(deadline, fetches.next()).await {
        all.extend(eps);
    }
    let mut merged = merge_episodes(all);

    for &(season, total) in truncated {
        let have: HashSet<u32> = merged
            .iter()
            .filter(|e| e.season == season)
            .map(|e| e.episode)
            .collect();
        if have.len() >= total as usize {
            continue;
        }
        merged.extend(
            (1..=total)
                .filter(|n| !have.contains(n))
                .map(|n| EpisodeItem {
                    season,
                    episode: n,
                    title: episode_title(season, n, None),
                    url: format!("{base}/{season}-sezon/{n}-bolum/"),
                }),
        );
    }
    merged.sort_by_key(|e| (e.season, e.episode));
    merged
}

async fn fetch_listing(url: &str) -> Vec<MediaItem> {
    net::get_html(url, Some(BASE))
        .await
        .as_deref()
        .map(parse_cards)
        .unwrap_or_default()
}

#[async_trait::async_trait]
impl MediaProvider for TurkceanimeProvider {
    fn id(&self) -> &'static str {
        ID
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
        fetch_listing(&format!("{BASE}/ara/?q={}", enc(q))).await
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        fetch_listing(BASE).await
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        if !url.starts_with("https://turkceanime.com/anime/") {
            return None;
        }
        let html = net::get_html(url, Some(BASE)).await?;
        let mut item = parse_details(&html, url)?;
        if item.media_type == MediaType::Series {
            let truncated: Vec<(u32, u32)> = parse_season_totals(&html)
                .into_iter()
                .filter(|&(season, total)| {
                    item.episodes.iter().filter(|e| e.season == season).count() < total as usize
                })
                .collect();
            if !truncated.is_empty() {
                let shown = std::mem::take(&mut item.episodes);
                item.episodes = complete_seasons(url, shown, &truncated).await;
            }
        }
        Some(item)
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        if !url.starts_with("https://turkceanime.com/anime/") {
            return None;
        }
        let mut url = url.to_string();
        let mut page = net::get_html(&url, Some(BASE)).await?;
        if parse_episode_id(&page).is_none() {
            // Film sayfası: oynatıcı `/izle/` alt sayfasında.
            let watch = parse_movie_watch_url(&doc(&page))?;
            page = net::get_html(&watch, Some(&url)).await?;
            url = watch;
        }
        let url = url.as_str();
        let episode_id = parse_episode_id(&page)?;
        let api_url = format!("{BASE}/api/episode/{episode_id}/sources");
        let data = net::get_html(&api_url, Some(url)).await?;
        let json = net::parse_json(&data).ok()?;
        let sources = parse_open_sources(&json);
        if sources.is_empty() {
            return None;
        }

        let tasks = sources.into_iter().map(|s| resolve_source(s, url));
        let mut variants: Vec<StreamVariant> =
            join_all(tasks).await.into_iter().flatten().collect();
        // Yüksek kaliteli MP4 (Tau Video) kaynaklarını HLS öncesine al.
        variants.sort_by_key(|v| v.is_hls);
        build_result(variants)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_fixture_pages() {
        let html = include_str!("turkceanime_sample.html");
        let list = parse_cards(html);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].title, "Ranma 1/2");
        assert_eq!(list[0].year.as_deref(), Some("2024"));
        assert!(list[1].year.is_none());
        assert_eq!(list[0].provider_id, "turkceanime");
        assert_eq!(list[0].provider_name, "Türkçe Anime");
        assert_eq!(list[0].url, "https://turkceanime.com/anime/ranma-1-2-2024/");

        let details = parse_details(html, &list[0].url).expect("details should parse");
        assert_eq!(details.episodes.len(), 2);
        assert_eq!(
            (details.episodes[0].season, details.episodes[0].episode),
            (1, 1)
        );
        assert_eq!(
            (details.episodes[1].season, details.episodes[1].episode),
            (3, 9)
        );
        assert_eq!(details.episodes[0].title, "1. Sezon 1. Bölüm · İşte Ranma");
        assert_eq!(details.episodes[1].title, "3. Sezon 9. Bölüm");
        assert_eq!(
            details.description.as_deref(),
            Some("Saotome Ranma, soğuk suyla kıza dönüşen bir dövüş sanatçısıdır.")
        );
        assert_eq!(details.year.as_deref(), Some("2024"));
        assert_eq!(details.rating.as_deref(), Some("8.2"));
        assert_eq!(details.original_title.as_deref(), Some("Ranma ½ (2024)"));
        assert_eq!(details.media_type, MediaType::Series);
        assert_eq!(parse_season_totals(html), vec![(1, 26)]);
        assert_eq!(parse_episode_id(html), Some(74427));

        // Özet yoksa meta açıklaması.
        let bare = r#"<meta name="description" content="3 sezon, 37 bölüm."><h1 class="hero-title">X</h1>
            <a class="ep-card" href="/anime/x/1-sezon/1-bolum/"></a>"#;
        let d = parse_details(bare, "https://turkceanime.com/anime/x/").unwrap();
        assert_eq!(d.description.as_deref(), Some("3 sezon, 37 bölüm."));

        // Film: bölüm yok, `/izle/` sayfası oynar.
        let film = r#"<meta property="og:type" content="video.movie"><h1 class="hero-title">Film</h1>
            <a class="ep-card" href="/anime/film/izle/" data-episode="3848"></a>
            <a class="ep-card" href="/anime/film/1-sezon/1-bolum/"></a>"#;
        let f = parse_details(film, "https://turkceanime.com/anime/film/").unwrap();
        assert_eq!(f.media_type, MediaType::Movie);
        assert!(f.episodes.is_empty());
        assert_eq!(
            parse_movie_watch_url(&doc(film)).as_deref(),
            Some("https://turkceanime.com/anime/film/izle/")
        );

        assert!(parse_cards("").is_empty());
        assert!(parse_details("", BASE).is_none());
        assert!(parse_episode_id("").is_none());
    }

    #[test]
    fn filters_open_sources_and_parses_player_targets() {
        let json = serde_json::json!({
            "translators": [
                {
                    "name": "Bilinmeyen çevirmen",
                    "sources": [
                        {"host": "Premium Sunucu 3", "premium": true, "token": "hidden"},
                        {"host": "Premium Sunucu 2", "premium": false, "locked": true, "token": "locked"},
                        {"host": "Premium Sunucu 1", "premium": false, "token": "bad/token"},
                        {"host": "Premium Sunucu 2", "premium": false, "quality": "standard", "token": "open_1"}
                    ]
                },
                {
                    "name": "Morioh Fansub",
                    "sources": [
                        {"host": "Premium Sunucu 1", "premium": false, "quality": "480p", "token": "open_2"},
                        {"host": "Premium Sunucu 1", "premium": false, "quality": "480p", "token": "open_2"}
                    ]
                }
            ]
        });

        // Çevirmenler sırayla: A'nın 720p kopyası B ve C'den sonra gelir.
        let spread = serde_json::json!({"translators": [
            {"name": "A", "sources": [
                {"host": "S1", "premium": false, "quality": "1080p", "token": "a1"},
                {"host": "S1", "premium": false, "quality": "720p", "token": "a2"},
                {"host": "Sibnet", "premium": false, "quality": "standard", "token": "a3"}]},
            {"name": "B", "sources": [{"host": "S1", "premium": false, "quality": "1080p", "token": "b1"}]},
            {"name": "C", "sources": [{"host": "S2", "premium": false, "quality": "standard", "token": "c1"}]}
        ]});
        let order: Vec<String> = parse_open_sources(&spread)
            .into_iter()
            .map(|s| s.token)
            .collect();
        assert_eq!(order, ["a1", "b1", "c1", "a3", "a2"]);

        let open = parse_open_sources(&json);
        assert_eq!(open.len(), 2);
        assert_eq!(open[0].token, "open_1");
        assert_eq!(open[0].label, "Premium Sunucu 2");
        assert_eq!(open[0].quality, "Auto");
        assert_eq!(open[1].token, "open_2");
        assert_eq!(open[1].label, "Premium Sunucu 1 · Morioh Fansub");
        assert_eq!(open[1].quality, "480p");

        let tau_html = r#"<iframe data-src="https://tau-video.xyz/embed/abc123?vid=1"></iframe>"#;
        assert_eq!(
            parse_player_target(tau_html),
            Some(PlayerTarget::Embed(
                "https://tau-video.xyz/embed/abc123?vid=1".into()
            ))
        );

        let hls_html = r#"<script id="stream-url" type="application/json">"/hls?u=https%3A%2F%2Fcdn.example%2F480p.m3u8"</script>"#;
        assert_eq!(
            parse_player_target(hls_html),
            Some(PlayerTarget::Hls(
                "https://turkceanime.com/hls?u=https%3A%2F%2Fcdn.example%2F480p.m3u8".into()
            ))
        );

        assert!(parse_player_target("<html></html>").is_none());
    }

    async fn verify_stream_bytes(variant: &StreamVariant) {
        let host = url::Url::parse(&variant.stream_url)
            .ok()
            .and_then(|u| u.host_str().map(str::to_string));
        println!(
            "  variant label={:?} is_hls={} quality={} host={host:?}",
            variant.label, variant.is_hls, variant.quality
        );

        if !variant.is_hls {
            let mut resp = net::stream_client()
                .get(&variant.stream_url)
                .header("Referer", &variant.referer)
                .header("Range", "bytes=0-31")
                .send()
                .await
                .unwrap()
                .error_for_status()
                .unwrap();
            let mut buf = Vec::new();
            while buf.len() < 8 {
                let chunk = resp.chunk().await.unwrap().expect("mp4 bytes");
                buf.extend_from_slice(&chunk);
            }
            assert_eq!(buf.get(4..8), Some(&b"ftyp"[..]));
            return;
        }

        let manifest = net::get_html(&variant.stream_url, Some(&variant.referer))
            .await
            .expect("hls manifest");
        assert!(
            manifest
                .trim_start_matches('\u{feff}')
                .starts_with("#EXTM3U"),
            "expected #EXTM3U"
        );
        let segment = manifest
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty() && !l.starts_with('#'))
            .expect("hls segment line");
        let seg_url = net::absolute_url(segment, &variant.stream_url);
        let bytes = net::stream_client()
            .get(&seg_url)
            .header("Referer", &variant.referer)
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .bytes()
            .await
            .unwrap();
        assert_eq!(bytes.first(), Some(&0x47));
    }

    #[tokio::test]
    #[ignore = "live"]
    async fn live_turkceanime() {
        let provider = TurkceanimeProvider;
        let popular = provider.get_popular().await;
        assert!(!popular.is_empty(), "popular should not be empty");
        println!("popular count: {}", popular.len());

        let ranma = provider
            .search("Ranma")
            .await
            .into_iter()
            .find(|m| m.url.ends_with("/ranma-1-2-2024/"))
            .expect("Ranma search hit");
        let ranma_details = provider
            .get_details(&ranma.url)
            .await
            .expect("Ranma details");
        let ranma_ep = ranma_details
            .episodes
            .iter()
            .find(|e| e.season == 3 && e.episode == 9)
            .expect("Ranma S3E9");
        println!("Ranma details: {} eps", ranma_details.episodes.len());

        // Uzun dizi: sezon sayfalarından tamamlanır (dizi sayfası 24 bölüm gösterir).
        let started = std::time::Instant::now();
        let op = provider
            .get_details("https://turkceanime.com/anime/one-piece/")
            .await
            .expect("One Piece details");
        println!(
            "One Piece: {} eps in {:?}, named {}",
            op.episodes.len(),
            started.elapsed(),
            op.episodes
                .iter()
                .filter(|e| e.title.contains(" · "))
                .count()
        );
        assert!(op.episodes.len() > 1000, "{}", op.episodes.len());

        let film_url = "https://turkceanime.com/anime/the-last-naruto-the-movie/";
        let film = provider.get_details(film_url).await.expect("film details");
        assert_eq!(film.media_type, MediaType::Movie);
        let film_stream = provider
            .extract_stream(film_url)
            .await
            .expect("film stream");
        println!("film sources: {}", film_stream.sources.len());
        let ranma_stream = provider
            .extract_stream(&ranma_ep.url)
            .await
            .expect("Ranma stream");
        for variant in &ranma_stream.sources {
            verify_stream_bytes(variant).await;
        }

        let naruto = provider
            .search("Naruto")
            .await
            .into_iter()
            .find(|m| m.title.contains("Naruto"))
            .expect("Naruto search hit");
        let naruto_details = provider
            .get_details(&naruto.url)
            .await
            .expect("Naruto details");
        println!(
            "Naruto ({}) details: {} eps",
            naruto_details.title,
            naruto_details.episodes.len()
        );
        let naruto_stream = provider
            .extract_stream(&naruto_details.episodes[0].url)
            .await
            .expect("Naruto stream");
        assert!(!naruto_stream.sources.is_empty());
        for variant in &naruto_stream.sources {
            verify_stream_bytes(variant).await;
        }
    }
}
