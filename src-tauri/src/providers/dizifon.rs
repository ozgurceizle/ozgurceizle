use std::collections::HashSet;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use url::Url;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;

const NAME: &str = "DiziFon";
const MIRRORS: [&str; 2] = ["https://www.dizifon.cc", "https://dizifon.cc"];
static ACTIVE_MIRROR: AtomicUsize = AtomicUsize::new(0);

static YEAR: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b((?:19|20)\d{2})\b").unwrap());
static SITE_SUFFIX: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\s*\|\s*Dizifon.*$").unwrap());
static SEASON: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(\d+)\s*[.\-]?\s*(?:sezon|season)").unwrap());
// `-bolum` sonrası ek (`-final`, `-izle-d1`) ve parça yolu (`/2/`) olabilir.
static URL_EP: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)-(\d+)(?:-(\d+))?-bolum(?:-[^/#]*)?/?(?:\d+/?)?(?:#.*)?$").unwrap()
});
static NUM_CELL: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(\d+)(?:\s*-\s*(\d+))?$").unwrap());
static TEXT_EP: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)(\d+)\s*(?:-\s*(\d+))?\s*\.?\s*(?:bölüm|bolum|episode)").unwrap()
});
static PLAIN_EP_LABEL: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)^\d+\s*\.?\s*Bölüm$").unwrap());

const EP_LINKS: &str = "a[href*='-bolum'], a[href*='/bolum/']";
/// Tek sayfada birleştirilmiş en fazla bölüm sayısı (`1-3. Bölüm` gibi).
const MAX_RANGE: u32 = 12;

pub struct DizifonProvider;

fn active_base() -> &'static str {
    MIRRORS[ACTIVE_MIRROR.load(Ordering::Relaxed) % MIRRORS.len()]
}

fn is_dizifon_host(url: &str) -> bool {
    Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_lowercase().contains("dizifon.")))
        .unwrap_or(false)
}

fn clean(raw: &str) -> String {
    SITE_SUFFIX
        .replace(&net::clean_title(raw), "")
        .trim()
        .to_string()
}

async fn fetch_with_mirror(path: &str) -> Option<(String, &'static str)> {
    let primary_idx = ACTIVE_MIRROR.load(Ordering::Relaxed) % MIRRORS.len();
    let order =
        std::iter::once(primary_idx).chain((0..MIRRORS.len()).filter(move |i| *i != primary_idx));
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

fn parse_cards(html: &str, base: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for a in d.select(&sel("a[href*='/dizi/']")) {
        let href = net::absolute_url(&attr(&a, "href"), base);
        if href.is_empty() || !is_dizifon_host(&href) || !seen.insert(href.to_lowercase()) {
            continue;
        }
        let img = first(&a, "img");
        let mut raw = attr(&a, "title");
        if raw.is_empty() {
            raw = img.map(|i| attr(&i, "alt")).unwrap_or_default();
        }
        if raw.is_empty() {
            raw = text_of(&a);
        }
        let title = clean(&raw);
        let poster = image_of(img, base);
        if title.is_empty() || poster.is_empty() {
            continue;
        }
        let year = YEAR
            .captures(&format!("{title} {href}"))
            .map(|c| c[1].to_string());
        out.push(MediaItem {
            url: href,
            title,
            poster,
            year,
            provider_name: NAME.into(),
            media_type: MediaType::Series,
            ..Default::default()
        });
        if out.len() >= 24 {
            break;
        }
    }
    out
}

fn parse_season_episode(text: &str, url: &str) -> (u32, u32, u32) {
    let combined = format!("{text} {url}");
    let season = SEASON
        .captures(&combined)
        .and_then(|c| c[1].parse().ok())
        .filter(|v| *v > 0)
        .unwrap_or(1);
    let (mut ep, mut range_end) = (1u32, 0u32);
    let num = |c: &regex::Captures, i: usize| c.get(i).and_then(|m| m.as_str().parse::<u32>().ok());
    if let Some(c) = URL_EP.captures(url).filter(|c| num(c, 1).unwrap_or(0) > 0) {
        ep = num(&c, 1).unwrap_or(1);
        range_end = num(&c, 2).filter(|r| *r > ep).unwrap_or(0);
    } else if let Some(c) = TEXT_EP
        .captures(&combined)
        .filter(|c| num(c, 1).unwrap_or(0) > 0)
    {
        ep = num(&c, 1).unwrap_or(1);
        range_end = num(&c, 2).filter(|r| *r > ep).unwrap_or(0);
    }
    (season, ep, range_end)
}

fn parse_details(html: &str, url: &str) -> MediaItem {
    let d = doc(html);
    let mut raw_title = doc_first(&d, "h1").map(|h| text_of(&h)).unwrap_or_default();
    if raw_title.trim().is_empty() {
        raw_title = doc_first(&d, "meta[property='og:title']")
            .map(|m| attr(&m, "content"))
            .unwrap_or_default();
    }
    let title = clean(if raw_title.trim().is_empty() {
        "Dizi"
    } else {
        &raw_title
    });
    let mut poster = net::absolute_url(
        &doc_first(&d, "meta[property='og:image']")
            .map(|m| attr(&m, "content"))
            .unwrap_or_default(),
        url,
    );
    if poster.is_empty() {
        poster = image_of(doc_first(&d, "div[class*='poster'] img"), url);
    }
    let desc = doc_first(&d, "meta[name='description']")
        .map(|m| attr(&m, "content"))
        .or_else(|| {
            doc_first(
                &d,
                "div[class*='story'], div[class*='content'], div[class*='synopsis']",
            )
            .map(|n| text_of(&n))
        })
        .unwrap_or_default();
    let desc = net::decode_entities(&desc).trim().to_string();
    let year = YEAR
        .captures(&format!("{title} {url}"))
        .map(|c| c[1].to_string());

    let page_season = SEASON
        .captures(&format!("{title} {url}"))
        .and_then(|c| c[1].parse::<u32>().ok())
        .filter(|v| *v > 0);
    // Bölüm listesi satırları numarayı `.num` hücresinde verir ("07", "01-03").
    let mut rows: Vec<(String, String)> = d
        .select(&sel("li.szn"))
        .filter_map(|li| {
            let a = first(&li, EP_LINKS)?;
            let num = first(&li, ".num").map(|n| text_of(&n)).unwrap_or_default();
            Some((attr(&a, "href"), num))
        })
        .collect();
    if rows.is_empty() {
        rows = d
            .select(&sel(EP_LINKS))
            .map(|a| (attr(&a, "href"), net::decode_entities(&text_of(&a))))
            .collect();
    }

    let mut episodes = Vec::new();
    let mut seen = HashSet::new();
    for (raw_href, text) in rows {
        let href = net::absolute_url(&raw_href, url);
        if href.is_empty() || !is_dizifon_host(&href) || !seen.insert(href.to_lowercase()) {
            continue;
        }
        let (mut s, mut e, mut r) = parse_season_episode(text.trim(), &href);
        if let Some(c) = NUM_CELL.captures(text.trim()) {
            let num = |i: usize| c.get(i).and_then(|m| m.as_str().parse::<u32>().ok());
            if let Some(first_no) = num(1).filter(|n| *n > 0) {
                e = first_no;
                r = num(2).filter(|last| *last > e).unwrap_or(0);
            }
        }
        if let Some(ps) = page_season {
            s = ps;
        }
        episodes.extend(expand_range(&href, s, e, r));
    }
    episodes.sort_by_key(|e| (e.season, e.episode));

    MediaItem {
        url: url.into(),
        title,
        poster,
        description: (!desc.is_empty()).then_some(desc),
        year,
        provider_name: NAME.into(),
        media_type: MediaType::Series,
        episodes,
        ..Default::default()
    }
}

/// Birleşik sayfayı ("1-3. Bölüm") bölümlerine açar: ilk bölüm sayfanın
/// kendisidir, sonrakiler `/2/`, `/3/` parçalarıdır.
fn expand_range(href: &str, season: u32, first_ep: u32, last_ep: u32) -> Vec<EpisodeItem> {
    let last_ep = if last_ep > first_ep && last_ep - first_ep < MAX_RANGE {
        last_ep
    } else {
        first_ep
    };
    (first_ep..=last_ep)
        .map(|n| EpisodeItem {
            title: format!("{season}. Sezon {n}. Bölüm"),
            url: if n == first_ep {
                href.to_string()
            } else {
                format!("{}/{}/", href.trim_end_matches('/'), n - first_ep + 1)
            },
            season,
            episode: n,
        })
        .collect()
}

fn first_episode_link(html: &str, page_url: &str) -> Option<String> {
    let d = doc(html);
    d.select(&sel(EP_LINKS))
        .map(|a| net::absolute_url(&attr(&a, "href"), page_url))
        .find(|c| !c.is_empty() && is_dizifon_host(c))
}

fn collect_page_embeds(
    html: &str,
    page_url: &str,
    out: &mut Vec<(String, String)>,
    seen: &mut HashSet<String>,
    prefix: Option<&str>,
) {
    let d = doc(html);
    for ifr in d.select(&sel("iframe")) {
        let mut raw = attr(&ifr, "vdo-src");
        if raw.is_empty() {
            raw = iframe_src(&ifr);
        }
        let abs = net::absolute_url(&raw, page_url);
        let lower = abs.to_lowercase();
        if abs.is_empty()
            || lower.contains("youtube")
            || lower.contains("youtu.be")
            || !seen.insert(lower.clone())
        {
            continue;
        }
        let label = match prefix.filter(|p| !p.trim().is_empty()) {
            Some(p) => p.to_string(),
            None if lower.contains("ok.ru") || lower.contains("odnoklassniki") => "OkRu".into(),
            None if lower.contains("vidmoly") => "VidMoly".into(),
            None => format!("Kaynak {}", out.len() + 1),
        };
        out.push((abs, label));
    }
}

fn part_links(html: &str, target_url: &str) -> Vec<(String, String)> {
    let d = doc(html);
    let mut out = Vec::new();
    for p in d.select(&sel("a.partsec[href]")) {
        let url = net::absolute_url(&attr(&p, "href"), target_url);
        let label = net::decode_entities(&text_of(&p)).trim().to_string();
        if url.is_empty()
            || url.eq_ignore_ascii_case(target_url)
            || !is_dizifon_host(&url)
            || PLAIN_EP_LABEL.is_match(&label)
        {
            continue;
        }
        out.push((
            url,
            if label.is_empty() {
                "Alternatif".into()
            } else {
                label
            },
        ));
    }
    out
}

#[async_trait::async_trait]
impl MediaProvider for DizifonProvider {
    fn id(&self) -> &'static str {
        "dizifon"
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
        match fetch_with_mirror(&format!("/?s={}", enc(query.trim()))).await {
            Some((h, base)) => parse_cards(&h, base),
            None => Vec::new(),
        }
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        match fetch_with_mirror("/").await {
            Some((h, base)) => parse_cards(&h, base),
            None => Vec::new(),
        }
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(&format!("{}/", active_base()))).await?;
        Some(parse_details(&html, url))
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut target_url = url.to_string();
        let mut html = net::get_html(&target_url, Some(&format!("{}/", active_base()))).await?;

        if target_url.to_lowercase().contains("/dizi/") && !crate::matching::is_episode_url(url) {
            if let Some(cand) = first_episode_link(&html, &target_url) {
                if let Some(ep_html) = net::get_html(&cand, Some(&target_url)).await {
                    if !ep_html.is_empty() {
                        target_url = cand;
                        html = ep_html;
                    }
                }
            }
        }

        let mut embeds = Vec::new();
        let mut seen = HashSet::new();
        collect_page_embeds(&html, &target_url, &mut embeds, &mut seen, None);

        let extra: Vec<(String, String)> =
            part_links(&html, &target_url).into_iter().take(3).collect();
        if !extra.is_empty() {
            let target_ref = target_url.as_str();
            let pages = join_all(
                extra
                    .iter()
                    .map(|(u, _)| net::get_html(u, Some(target_ref))),
            )
            .await;
            for ((u, label), h) in extra.iter().zip(pages) {
                if let Some(h) = h {
                    collect_page_embeds(&h, u, &mut embeds, &mut seen, Some(label));
                }
            }
        }
        if embeds.is_empty() {
            return None;
        }

        let target_ref = target_url.as_str();
        let tasks = embeds.into_iter().take(4).map(|(embed, label)| async move {
            // ok.ru answers an empty player now and then under load: one quiet retry.
            let mut resolved = None;
            for attempt in 0..2 {
                if attempt > 0 {
                    tokio::time::sleep(Duration::from_millis(600)).await;
                }
                resolved = tokio::time::timeout(
                    Duration::from_secs(8),
                    net::resolve_embed(&embed, target_ref),
                )
                .await
                .ok()
                .flatten()
                .filter(|r| !r.stream_url.is_empty());
                if resolved.is_some() {
                    break;
                }
            }
            let r = resolved?;
            let mut v = variant_from(r, &label);
            if v.referer.is_empty() {
                v.referer = embed.clone();
            }
            Some(v)
        });
        let variants: Vec<StreamVariant> = join_all(tasks).await.into_iter().flatten().collect();
        build_result(variants)
    }
}

/// Parsers run on saved pages (`cargo run --example fixturegrab` refreshes them).
#[cfg(test)]
mod fixture_tests {
    use super::*;
    use crate::providers::common::fixture_support::*;

    const HOME: &str = include_str!("../../tests/fixtures/dizifon/home.html");
    const SERIES: &str = include_str!("../../tests/fixtures/dizifon/series.html");
    const EPISODE: &str = include_str!("../../tests/fixtures/dizifon/episode.html");
    const SERIES_URL: &str = "https://www.dizifon.cc/dizi/the-melody-of-love-2026-cin/";
    const EPISODE_URL: &str = "https://www.dizifon.cc/bolum/the-melody-of-love-2026-cin-1-3-bolum/";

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
        let item = parse_details(SERIES, SERIES_URL);
        assert!(
            item.title.contains("The Melody of Love"),
            "title: {:?}",
            item.title
        );
        assert!(is_abs_url(&item.poster));
        assert_episodes(&item.episodes);
        // "01-03" satırı üç bölüme açılır; numaralar tekrarsız ve sıralıdır.
        let nums: Vec<u32> = item.episodes.iter().map(|e| e.episode).collect();
        assert_eq!(nums, (1..=nums.len() as u32).collect::<Vec<_>>());
        assert_eq!(item.episodes[0].url, EPISODE_URL);
        assert_eq!(item.episodes[1].url, format!("{EPISODE_URL}2/"));
        assert_eq!(item.episodes[2].url, format!("{EPISODE_URL}3/"));
    }

    #[test]
    fn episode_numbers_from_urls() {
        let base = "https://www.dizifon.cc/bolum";
        for (slug, want) in [
            (
                "the-melody-of-love-2026-cin-39-40-bolum-final/",
                (1, 39, 40),
            ),
            ("the-melody-of-love-2026-cin-1-3-bolum/3/", (1, 1, 3)),
            ("duty-after-school-6-bolum-izle-d1/", (1, 6, 0)),
            ("family-matters-2-sezon-2026-kore-5-bolum/", (2, 5, 0)),
        ] {
            assert_eq!(
                parse_season_episode("", &format!("{base}/{slug}")),
                want,
                "{slug}"
            );
        }
    }

    #[test]
    fn range_rows_and_season_from_title() {
        let html = r#"<h1>Family Matters 2.Sezon 2026 Kore</h1>
        <ul class="scroll-liste">
          <li class="szn"><div class="num">01-02</div>
            <div class="resim"><a href="/bolum/family-matters-2-sezon-2026-kore-1-2-bolum/"><img alt="x"/></a></div>
            <div class="baslik"><a href="/bolum/family-matters-2-sezon-2026-kore-1-2-bolum/">Family Matters 01-02. Bölüm</a></div></li>
          <li class="szn"><div class="num">03</div>
            <div class="baslik"><a href="/bolum/family-matters-2-sezon-2026-kore-3-bolum-final/">Family Matters 03. Bölüm</a></div></li>
        </ul>"#;
        let item = parse_details(
            html,
            "https://www.dizifon.cc/dizi/family-matters-2-sezon-2026-kore/",
        );
        let got: Vec<(u32, u32, &str)> = item
            .episodes
            .iter()
            .map(|e| (e.season, e.episode, e.url.as_str()))
            .collect();
        assert_eq!(
            got,
            vec![
                (
                    2,
                    1,
                    "https://www.dizifon.cc/bolum/family-matters-2-sezon-2026-kore-1-2-bolum/"
                ),
                (
                    2,
                    2,
                    "https://www.dizifon.cc/bolum/family-matters-2-sezon-2026-kore-1-2-bolum/2/"
                ),
                (
                    2,
                    3,
                    "https://www.dizifon.cc/bolum/family-matters-2-sezon-2026-kore-3-bolum-final/"
                ),
            ]
        );
        assert_eq!(item.episodes[1].title, "2. Sezon 2. Bölüm");
    }

    #[test]
    fn episode_embeds() {
        let mut embeds = Vec::new();
        let mut seen = HashSet::new();
        collect_page_embeds(EPISODE, EPISODE_URL, &mut embeds, &mut seen, None);
        assert!(!embeds.is_empty(), "no player iframe");
        assert!(embeds.iter().all(|(u, _)| is_abs_url(u)));
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_popular_search_details_and_stream() {
        let p = DizifonProvider;
        let popular = p.get_popular().await;
        assert_cards(&popular, 10);
        println!("popular: {}", popular.len());

        let found = p.search("melody of love").await;
        assert_has_title(&found, "The Melody of Love");
        let hit = found
            .iter()
            .find(|i| i.title.contains("The Melody of Love"))
            .expect("dizi bulunamadı");
        println!(
            "search: {} sonuç, {} -> {}",
            found.len(),
            hit.title,
            hit.url
        );

        let details = p.get_details(&hit.url).await.expect("ayrıntı yok");
        assert_episodes(&details.episodes);
        let nums: Vec<u32> = details.episodes.iter().map(|e| e.episode).collect();
        println!("details: {} ({} bölüm)", details.title, nums.len());
        assert_eq!(nums, (1..=nums.len() as u32).collect::<Vec<_>>());

        // Birleşik sayfanın ikinci parçası kendi videosunu vermeli.
        let mut streams = Vec::new();
        for ep in details.episodes.iter().take(2) {
            let res = p.extract_stream(&ep.url).await.expect("akış yok");
            let mut req = net::client()
                .get(&res.stream_url)
                .header("Range", "bytes=0-1023");
            if !res.referer.is_empty() {
                req = req.header("Referer", &res.referer);
            }
            let status = req
                .send()
                .await
                .expect("akış isteği başarısız")
                .status()
                .as_u16();
            println!(
                "stream {}: HTTP {status} hls={} kaynak={} {}",
                ep.url,
                res.is_hls,
                res.sources.len(),
                res.quality
            );
            assert!(status == 200 || status == 206, "akış HTTP {status}");
            streams.push(res.referer);
        }
        assert_ne!(streams[0], streams[1], "iki bölüm aynı videoya çıktı");
    }
}
