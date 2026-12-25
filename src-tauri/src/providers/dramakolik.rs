//! DramaKolik: Türkçe altyazılı ve dublajlı kısa Asya dizileri.
//!
//! - Ana sayfa `/`: popüler/güncel diziler (`a[href^='/dizi/']`).
//! - Arama `/ara?q=<sorgu>`: aynı kart yapısı.
//! - Dizi sayfası `/dizi/<slug>`: sayfadaki DOM yalnızca ilk birkaç kaydırılabilir
//!   slaytı (`[data-slug][data-ep]`) içerir; toplam bölüm sayısı `TVSeries`
//!   JSON-LD kaydındaki `numberOfEpisodes` alanından alınır.
//! - Oynatıcı `/embed/<slug>` ve `/embed/<slug>?ep=<n>`: doğrudan HLS
//!   (`live.php?...m3u8`) veya MP4 (`/video/...`) ile Türkçe `.vtt` altyazı verir.

use std::collections::{BTreeSet, HashSet};
use std::time::Duration;

use scraper::Html;
use serde_json::Value;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{
    EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant, SubtitleTrack,
};
use crate::net::{self, ProviderRequest};

const ID: &str = "dramakolik";
const NAME: &str = "DramaKolik";
const BASE: &str = "https://dramakolik.co";
const MAX_EPISODES: u32 = 500;
const MAX_CARDS: usize = 30;
/// Oynatıcı sayfası kaynağı sunucuda çözer; ilk bayt 6–10 sn sürer.
const EMBED_TIMEOUT: Duration = Duration::from_secs(25);

pub struct DramaKolikProvider;

fn build_series_item(title: String, url: String, poster: String) -> MediaItem {
    MediaItem {
        title,
        url,
        poster,
        media_type: MediaType::Series,
        provider_id: ID.into(),
        provider_name: NAME.into(),
        ..Default::default()
    }
}

fn parse_cards(html: &str) -> Vec<MediaItem> {
    let mut seen = HashSet::new();
    doc(html)
        .select(&sel("a[href^='/dizi/']"))
        .filter_map(|a| {
            let img = first(&a, "img[alt]")?;
            let title = net::decode_entities(&attr(&img, "alt")).trim().to_string();
            let path = attr(&a, "href");
            // Yalnızca `/dizi/<slug>` bağlantılarını al; alt yolları ele.
            if title.is_empty()
                || path.trim_end_matches('/').matches('/').count() != 2
                || !seen.insert(path.clone())
            {
                return None;
            }
            let url = net::absolute_url(&path, BASE);
            let poster = image_of(Some(img), BASE);
            Some(build_series_item(title, url, poster))
        })
        .take(MAX_CARDS)
        .collect()
}

/// Sayfadaki `<script type="application/ld+json">` bloklarından `TVSeries` nesnesini bulur.
/// Spekülatif JSON ayrıştırması olduğu için `net::parse_json` kullanılmaz.
fn parse_tv_series_ld_json(d: &Html) -> Option<Value> {
    for script in d.select(&sel("script[type='application/ld+json']")) {
        let raw = script.text().collect::<String>();
        let Ok(value) = serde_json::from_str::<Value>(raw.trim()) else {
            continue;
        };
        if value["@type"].as_str() == Some("TVSeries") {
            return Some(value);
        }
    }
    None
}

fn parse_details(html: &str, url: &str) -> Option<MediaItem> {
    let slug = url
        .strip_prefix("https://dramakolik.co/dizi/")?
        .trim_end_matches('/');
    if slug.is_empty() || slug.contains('/') {
        return None;
    }

    let d = doc(html);
    let ld = parse_tv_series_ld_json(&d);

    let ld_ep_count = ld
        .as_ref()
        .and_then(|v| {
            v["numberOfEpisodes"]
                .as_u64()
                .or_else(|| v["numberOfEpisodes"].as_str()?.trim().parse::<u64>().ok())
        })
        .and_then(|n| u32::try_from(n).ok())
        .map(|n| n.min(MAX_EPISODES))
        .unwrap_or(0);

    let ld_name = ld
        .as_ref()
        .and_then(|v| v["name"].as_str())
        .map(|s| net::decode_entities(s).trim().to_string())
        .filter(|s| !s.is_empty());
    let ld_desc = ld
        .as_ref()
        .and_then(|v| v["description"].as_str())
        .map(|s| net::decode_entities(s).trim().to_string())
        .filter(|s| !s.is_empty());
    let ld_year = ld
        .as_ref()
        .and_then(|v| v["datePublished"].as_str())
        .and_then(net::extract_year);
    let ld_poster = ld
        .as_ref()
        .and_then(|v| v["image"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| net::absolute_url(s, BASE));

    let mut numbers: BTreeSet<u32> = (1..=ld_ep_count).collect();
    for el in d.select(&sel("[data-slug][data-ep]")) {
        if attr(&el, "data-slug") != slug {
            continue;
        }
        if let Ok(n) = attr(&el, "data-ep").parse::<u32>() {
            if (1..=MAX_EPISODES).contains(&n) {
                numbers.insert(n);
            }
        }
    }

    let episodes: Vec<EpisodeItem> = numbers
        .into_iter()
        .map(|n| {
            let suffix = if n == 1 {
                String::new()
            } else {
                format!("?ep={n}")
            };
            EpisodeItem {
                season: 1,
                episode: n,
                title: format!("{n}. Bölüm"),
                url: format!("{BASE}/embed/{slug}{suffix}"),
            }
        })
        .collect();

    let title = doc_first(&d, "h1")
        .map(|el| net::decode_entities(&text_of(&el)).trim().to_string())
        .filter(|s| !s.is_empty())
        .or(ld_name)?;

    if episodes.is_empty() {
        return None;
    }

    let poster = doc_first(&d, "[data-cover]")
        .map(|el| attr(&el, "data-cover"))
        .filter(|s| !s.is_empty())
        .map(|s| net::absolute_url(&s, BASE))
        .or(ld_poster)
        .or_else(|| {
            doc_first(&d, "meta[property='og:image']")
                .map(|el| attr(&el, "content"))
                .filter(|s| !s.is_empty())
                .map(|s| net::absolute_url(&s, BASE))
        })
        .unwrap_or_default();

    let description = ld_desc.or_else(|| {
        doc_first(&d, ".i-desc")
            .map(|el| net::decode_entities(&text_of(&el)).trim().to_string())
            .filter(|s| !s.is_empty())
    });

    Some(MediaItem {
        description,
        year: ld_year,
        episodes,
        ..build_series_item(title, url.into(), poster)
    })
}

/// Oynatıcı sayfasını uzun süre sınırıyla çeker: paylaşılan sayfa istemcisinin
/// 7 sn'lik okuma sınırı bu sayfaya çoğu zaman yetmez.
async fn fetch_embed(url: &str) -> Option<String> {
    let res = net::stream_client()
        .get(url)
        .header(reqwest::header::REFERER, BASE)
        .timeout(EMBED_TIMEOUT)
        .send_site()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    res.text().await.ok()
}

fn parse_stream(html: &str, page_url: &str) -> Option<StreamResult> {
    let d = doc(html);
    let src = attr(
        &doc_first(&d, "video source[src]").or_else(|| doc_first(&d, "video[src]"))?,
        "src",
    );
    let stream_url = net::absolute_url(&src, BASE);
    if !stream_url.starts_with("https://dramakolik.co/live.php?")
        && !stream_url.starts_with("https://dramakolik.co/video/")
    {
        return None;
    }

    let subtitles = d
        .select(&sel("track[srclang='tr'][src]"))
        .filter_map(|el| {
            let path = attr(&el, "src");
            (!path.is_empty()).then(|| SubtitleTrack {
                file: net::absolute_url(&path, BASE),
                label: "Türkçe".into(),
                language: "tr".into(),
                default: true,
            })
        })
        .collect();

    build_result(vec![StreamVariant {
        label: NAME.into(),
        is_hls: stream_url.contains(".m3u8"),
        stream_url,
        referer: page_url.into(),
        quality: "Auto".into(),
        subtitles,
    }])
}

#[async_trait::async_trait]
impl MediaProvider for DramaKolikProvider {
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
        let url = format!("{BASE}/ara?q={}", enc(q));
        net::get_html(&url, Some(BASE))
            .await
            .as_deref()
            .map(parse_cards)
            .unwrap_or_default()
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        net::get_html(BASE, None)
            .await
            .as_deref()
            .map(parse_cards)
            .unwrap_or_default()
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        if !url.starts_with("https://dramakolik.co/dizi/") {
            return None;
        }
        let html = net::get_html(url, Some(BASE)).await?;
        parse_details(&html, url)
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        if !url.starts_with("https://dramakolik.co/embed/") {
            return None;
        }
        let html = match fetch_embed(url).await {
            Some(html) => html,
            None => net::get_html(url, Some(BASE)).await?,
        };
        parse_stream(&html, url)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_fixture_and_ld_json() {
        let html = include_str!("dramakolik_sample.html");
        let items = parse_cards(html);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "Yengenin İntikamı");
        assert_eq!(items[0].provider_id, "dramakolik");
        assert_eq!(items[0].media_type, MediaType::Series);

        let item = parse_details(html, &items[0].url).expect("details should parse");
        assert_eq!(item.title, "Yengenin İntikamı");
        assert_eq!(item.year.as_deref(), Some("2026"));
        assert!(item
            .description
            .as_deref()
            .unwrap_or("")
            .contains("kısa bir dizidir"));
        assert_eq!(
            item.poster,
            "https://dramakolik.co/public/posters/dd/yengenin-intikami.webp?a=4"
        );
        assert_eq!(item.episodes.len(), 5);
        assert_eq!(
            item.episodes[0].url,
            "https://dramakolik.co/embed/yengenin-intikami"
        );
        assert_eq!(
            item.episodes[1].url,
            "https://dramakolik.co/embed/yengenin-intikami?ep=2"
        );
        assert_eq!(
            item.episodes[4].url,
            "https://dramakolik.co/embed/yengenin-intikami?ep=5"
        );

        let result = parse_stream(html, &item.episodes[0].url).expect("stream should parse");
        assert!(result.is_hls);
        assert_eq!(result.subtitles.len(), 1);
        assert_eq!(result.subtitles[0].language, "tr");
    }

    #[test]
    fn falls_back_to_dom_episodes_without_ld_json() {
        let html = r#"
            <h1>Örnek Dizi</h1>
            <button data-slug="ornek-dizi" data-ep="1"></button>
            <button data-slug="ornek-dizi" data-ep="2"></button>
            <button data-slug="baska-dizi" data-ep="3"></button>
        "#;
        let item =
            parse_details(html, "https://dramakolik.co/dizi/ornek-dizi").expect("dom fallback");
        assert_eq!(item.episodes.len(), 2);
        assert_eq!(item.episodes[1].episode, 2);

        assert!(parse_cards("").is_empty());
        assert!(parse_details("", "https://dramakolik.co/dizi/ornek-dizi").is_none());
        assert!(parse_stream("", BASE).is_none());

        // `<source>` yoksa `<video src>` kullanılır; site dışı adres kabul edilmez.
        let page = "https://dramakolik.co/embed/ornek-dizi";
        let mp4 = parse_stream(
            r#"<video src="/live.php?url=eA&amp;t=mp4&amp;ext=.mp4"></video>"#,
            page,
        )
        .expect("video[src] fallback");
        assert!(!mp4.is_hls);
        assert_eq!(
            mp4.stream_url,
            "https://dramakolik.co/live.php?url=eA&t=mp4&ext=.mp4"
        );
        assert!(
            parse_stream(r#"<video src="https://evil.example/a.mp4"></video>"#, page).is_none()
        );
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_dramakolik() {
        let provider = DramaKolikProvider;
        let popular = provider.get_popular().await;
        assert!(!popular.is_empty(), "popular should not be empty");
        println!("popular count: {}", popular.len());

        for (query, expected_title, check_ep10) in [
            ("yengenin", "Yengenin İntikamı", true),
            ("tabuttaki", "Tabuttaki Öpücük", false),
        ] {
            let card = provider
                .search(query)
                .await
                .into_iter()
                .find(|i| i.title == expected_title)
                .expect("expected search hit");
            let item = provider
                .get_details(&card.url)
                .await
                .expect("expected details");
            assert!(
                item.episodes.len() > 10,
                "expected full episode list for {expected_title}, got {}",
                item.episodes.len()
            );

            let mut to_check = vec![&item.episodes[0]];
            if check_ep10 {
                if let Some(ep10) = item.episodes.iter().find(|e| e.episode == 10) {
                    to_check.push(ep10);
                }
            }

            for ep in to_check {
                let res = provider
                    .extract_stream(&ep.url)
                    .await
                    .expect("expected stream");
                let host = url::Url::parse(&res.stream_url)
                    .ok()
                    .and_then(|u| u.host_str().map(str::to_string));
                println!(
                    "{expected_title} ep={} total_eps={} host={host:?} is_hls={} subs={}",
                    ep.episode,
                    item.episodes.len(),
                    res.is_hls,
                    res.subtitles.len()
                );

                if !res.is_hls {
                    let bytes = net::stream_client()
                        .get(&res.stream_url)
                        .header("Referer", &res.referer)
                        .header("Range", "bytes=0-31")
                        .send()
                        .await
                        .unwrap()
                        .error_for_status()
                        .unwrap()
                        .bytes()
                        .await
                        .unwrap();
                    assert_eq!(bytes.get(4..8), Some(&b"ftyp"[..]));
                    continue;
                }

                let mut playlist_url = res.stream_url.clone();
                let segment_url = loop {
                    let manifest = net::get_html(&playlist_url, Some(&res.referer))
                        .await
                        .expect("manifest fetch");
                    assert!(
                        manifest
                            .trim_start_matches('\u{feff}')
                            .starts_with("#EXTM3U"),
                        "expected #EXTM3U"
                    );
                    let next = manifest
                        .lines()
                        .map(str::trim)
                        .find(|s| !s.is_empty() && !s.starts_with('#'))
                        .expect("playlist entry");
                    let abs = net::absolute_url(next, &playlist_url);
                    if abs.contains(".m3u8") && !abs.contains(".ts") {
                        playlist_url = abs;
                        continue;
                    }
                    break abs;
                };

                let bytes = net::stream_client()
                    .get(&segment_url)
                    .header("Referer", &res.referer)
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
        }
    }
}
