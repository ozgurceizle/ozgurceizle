//! dizifilmizle.cc (dizifilmizle.to buraya yönlenir) — film ve dizi. Sayfalar
//! düz HTML: kartlar `.kart`, arama `/arama?q=`, dizi sayfası bütün sezonların
//! bölümlerini (`a.item-ep`) tek seferde verir. Oynatıcı düğmesi
//! (`[data-parca][data-src]`) VidMixi gömmesini taşır; evrensel çözücü
//! VidMixi'nin bePlayer ayarını çözer (çift ses + TR/EN altyazı).

use std::collections::HashSet;
use std::time::Duration;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;

use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;
use crate::providers::common::{
    attr, build_result, doc, doc_first, enc, first, sel, text_of, variant_from,
};
use crate::providers::trait_def::MediaProvider;

pub struct DizifilmizleProvider;

const BASE: &str = "https://dizifilmizle.cc";
const NAME: &str = "DiziFilmizle";
const MAX_SOURCES: usize = 4;

static EP_URL_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"/sezon-(\d+)/bolum-(\d+)").unwrap());
static ALT_NAME_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#""alternateName"\s*:\s*"([^"\\]+)""#).unwrap());
static RATING_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\d+(?:[.,]\d+)?").unwrap());

fn kind_of(url: &str) -> MediaType {
    if url.contains("/dizi/") {
        MediaType::Series
    } else {
        MediaType::Movie
    }
}

fn rating_of(text: &str) -> Option<String> {
    let raw = RATING_RE.find(text)?.as_str().replace(',', ".");
    (raw.parse::<f64>().ok()? > 0.0).then_some(raw)
}

/// Kart afişi 160 px gelir; aynı görselin 230 px'lik hali de yayında.
fn bigger_poster(url: String) -> String {
    match url.strip_suffix("-160.webp") {
        Some(stem) => format!("{stem}-230.webp"),
        None => url,
    }
}

/// Ana sayfa, liste ve arama sayfalarındaki `.kart` kutuları.
fn parse_cards(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut seen = HashSet::new();
    d.select(&sel(".kart > a[href]"))
        .filter_map(|a| {
            let url = net::absolute_url(&attr(&a, "href"), BASE);
            if !(url.contains("/film/") || url.contains("/dizi/")) || !seen.insert(url.clone()) {
                return None;
            }
            let img = first(&a, "img");
            let mut title = first(&a, ".item-footer b")
                .map(|b| net::clean_title(&text_of(&b)))
                .unwrap_or_default();
            if title.is_empty() {
                title = net::clean_title(&img.map(|i| attr(&i, "alt")).unwrap_or_default());
            }
            if title.is_empty() {
                return None;
            }
            Some(MediaItem {
                media_type: kind_of(&url),
                title,
                url,
                poster: bigger_poster(
                    img.map(|i| net::get_image_src(&i, BASE))
                        .unwrap_or_default(),
                ),
                year: first(&a, ".item-footer span span")
                    .and_then(|s| net::extract_year(&text_of(&s))),
                rating: first(&a, ".rating").and_then(|r| rating_of(&text_of(&r))),
                provider_name: NAME.into(),
                ..Default::default()
            })
        })
        .collect()
}

fn parse_episodes(d: &scraper::Html) -> Vec<EpisodeItem> {
    let mut seen = HashSet::new();
    let mut episodes: Vec<EpisodeItem> = d
        .select(&sel("a.item-ep[href]"))
        .filter_map(|a| {
            let url = net::absolute_url(&attr(&a, "href"), BASE);
            let caps = EP_URL_RE.captures(&url)?;
            let season: u32 = caps[1].parse().ok().filter(|n| *n > 0)?;
            let episode: u32 = caps[2].parse().ok().filter(|n| *n > 0)?;
            if !seen.insert((season, episode)) {
                return None;
            }
            let name = first(&a, "small").map(|s| text_of(&s)).unwrap_or_default();
            Some(EpisodeItem {
                title: if name.is_empty() {
                    format!("{season}. Sezon {episode}. Bölüm")
                } else {
                    format!("{season}. Sezon {episode}. Bölüm - {name}")
                },
                url,
                season,
                episode,
            })
        })
        .collect();
    episodes.sort_by_key(|e| (e.season, e.episode));
    episodes
}

fn parse_details(html: &str, url: &str) -> MediaItem {
    let d = doc(html);
    let title = doc_first(&d, "#info--box h1, h1")
        .map(|h| net::clean_title(&text_of(&h)))
        .unwrap_or_default();
    let meta = |css: &str| {
        doc_first(&d, css)
            .map(|m| net::decode_entities(&attr(&m, "content")))
            .filter(|s| !s.trim().is_empty())
    };
    // `og:image` yatay kapaktır; afiş bilgi kutusundadır.
    let poster = doc_first(&d, "#info--box .cover img")
        .map(|i| net::get_image_src(&i, BASE))
        .filter(|p| !p.is_empty())
        .or_else(|| meta("meta[property='og:image']").map(|p| net::absolute_url(&p, BASE)))
        .unwrap_or_default();
    let description = doc_first(&d, "#konu p")
        .map(|p| text_of(&p))
        .filter(|s| !s.is_empty())
        .or_else(|| meta("meta[name=description]"));
    let original_title = ALT_NAME_RE
        .captures(html)
        .map(|c| net::decode_entities(&c[1]).trim().to_string())
        .filter(|o| !o.is_empty() && !o.eq_ignore_ascii_case(&title));
    MediaItem {
        title: if title.is_empty() {
            "İçerik".into()
        } else {
            title
        },
        original_title,
        url: url.to_string(),
        poster,
        year: doc_first(&d, "#info--box .date").and_then(|s| net::extract_year(&text_of(&s))),
        rating: doc_first(&d, "#info--box .imdb + b").and_then(|b| rating_of(&text_of(&b))),
        description,
        media_type: kind_of(url),
        provider_name: NAME.into(),
        episodes: parse_episodes(&d),
        ..Default::default()
    }
}

/// Bir film ya da bölüm sayfasındaki `(gömme, etiket)` çiftleri. Üyelik ya da
/// bölge kilitli parçalar (`data-ozel`, `data-bolge`) ve fragmanlar atlanır.
fn embeds_of(html: &str) -> Vec<(String, String)> {
    let d = doc(html);
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for b in d.select(&sel("[data-parca][data-src]")) {
        let v = b.value();
        if ["data-ozel", "data-bolge", "data-fragmandir"]
            .iter()
            .any(|a| v.attr(a).is_some())
        {
            continue;
        }
        let embed = net::absolute_url(&attr(&b, "data-src"), BASE);
        if embed.is_empty() || net::is_youtube_url(&embed) || !seen.insert(embed.clone()) {
            continue;
        }
        let text = text_of(&b);
        let label = if text.is_empty() {
            format!("Kaynak {}", out.len() + 1)
        } else {
            text
        };
        out.push((embed, label));
    }
    out
}

#[async_trait::async_trait]
impl MediaProvider for DizifilmizleProvider {
    fn id(&self) -> &'static str {
        "dizifilmizle"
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
        let q = query.trim();
        if q.is_empty() {
            return Vec::new();
        }
        net::get_html(&format!("{BASE}/arama?q={}", enc(q)), Some(BASE))
            .await
            .map(|h| parse_cards(&h))
            .unwrap_or_default()
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        // Ana sayfa film ağırlıklıdır; dizi listesi ayrı sayfadadır.
        let home_url = format!("{BASE}/");
        let series_url = format!("{BASE}/yabanci-dizi-izle");
        let (home, series) = tokio::join!(
            net::get_html(&home_url, None),
            net::get_html(&series_url, Some(BASE)),
        );
        let mut seen = HashSet::new();
        [home, series]
            .into_iter()
            .flatten()
            .flat_map(|h| parse_cards(&h))
            .filter(|i| seen.insert(i.url.clone()))
            .take(80)
            .collect()
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(BASE)).await?;
        Some(parse_details(&html, url))
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut page = url.to_string();
        let mut html = net::get_html(&page, Some(BASE)).await?;
        if kind_of(&page) == MediaType::Series && !EP_URL_RE.is_match(&page) {
            page = parse_episodes(&doc(&html)).into_iter().next()?.url;
            html = net::get_html(&page, Some(url)).await?;
        }
        let page_ref = page.as_str();
        let tasks =
            embeds_of(&html)
                .into_iter()
                .take(MAX_SOURCES)
                .map(|(embed, label)| async move {
                    let res = tokio::time::timeout(
                        Duration::from_secs(8),
                        net::resolve_embed(&embed, page_ref),
                    )
                    .await
                    .ok()??;
                    Some(variant_from(res, &label))
                });
        let variants: Vec<StreamVariant> = join_all(tasks).await.into_iter().flatten().collect();
        build_result(variants)
    }
}

/// Parsers run on saved pages (`tests/fixtures/dizifilmizle/sources.txt` lists them).
#[cfg(test)]
mod fixture_tests {
    use super::*;
    use crate::providers::common::fixture_support::*;

    const HOME: &str = include_str!("../../tests/fixtures/dizifilmizle/home.html");
    const SEARCH: &str = include_str!("../../tests/fixtures/dizifilmizle/search.html");
    const SERIES: &str = include_str!("../../tests/fixtures/dizifilmizle/series.html");
    const MOVIE: &str = include_str!("../../tests/fixtures/dizifilmizle/movie.html");
    const EPISODE: &str = include_str!("../../tests/fixtures/dizifilmizle/episode.html");
    const SERIES_URL: &str = "https://dizifilmizle.cc/dizi/breaking-bad-hd2";
    const MOVIE_URL: &str = "https://dizifilmizle.cc/film/resident-evil-izle";

    #[test]
    fn home_cards() {
        let cards = parse_cards(HOME);
        assert_cards(&cards, 30);
        assert!(count_of(&cards, MediaType::Movie) >= 5);
        assert!(count_of(&cards, MediaType::Series) >= 3);
        let with_year = cards.iter().filter(|c| c.year.is_some()).count();
        assert!(with_year * 2 >= cards.len(), "few years: {with_year}");
        assert!(cards
            .iter()
            .all(|c| !c.title.to_lowercase().ends_with(" izle")));
        assert!(cards.iter().all(|c| !c.poster.ends_with("-160.webp")));
    }

    #[test]
    fn search_cards() {
        let cards = parse_cards(SEARCH);
        assert_cards(&cards, 10);
        let bb = cards
            .iter()
            .find(|c| c.url == SERIES_URL)
            .expect("Breaking Bad is not in the saved search");
        assert_eq!(bb.title, "Breaking Bad");
        assert_eq!(bb.media_type, MediaType::Series);
        assert_eq!(bb.year.as_deref(), Some("2008"));
        assert_eq!(bb.rating.as_deref(), Some("9.5"));
    }

    #[test]
    fn series_page() {
        let item = parse_details(SERIES, SERIES_URL);
        assert_eq!(item.title, "Breaking Bad");
        assert_eq!(item.media_type, MediaType::Series);
        assert_eq!(item.year.as_deref(), Some("2008"));
        assert_eq!(item.rating.as_deref(), Some("9.5"));
        assert!(
            item.poster.ends_with("-230.webp"),
            "poster: {}",
            item.poster
        );
        assert!(item.description.as_deref().is_some_and(|d| d.len() > 80));
        assert_episodes(&item.episodes);
        assert_eq!(item.episodes.len(), 62);
        let seasons: HashSet<u32> = item.episodes.iter().map(|e| e.season).collect();
        assert_eq!(seasons.len(), 5);
        let first = &item.episodes[0];
        assert_eq!((first.season, first.episode), (1, 1));
        assert_eq!(first.title, "1. Sezon 1. Bölüm - Pilot Bölüm");
        assert_eq!(
            first.url,
            "https://dizifilmizle.cc/dizi/breaking-bad-hd2/sezon-1/bolum-1"
        );
    }

    #[test]
    fn movie_and_episode_embeds() {
        let item = parse_details(MOVIE, MOVIE_URL);
        assert_eq!(item.title, "Resident Evil");
        assert_eq!(item.media_type, MediaType::Movie);
        assert_eq!(item.year.as_deref(), Some("2026"));
        assert!(item.episodes.is_empty());
        let film = embeds_of(MOVIE);
        assert_eq!(film.len(), 1, "film sources: {film:?}");
        assert!(film[0].0.starts_with("https://vidmixi.com/embed/"));
        let eps = embeds_of(EPISODE);
        assert_eq!(eps.len(), 1, "episode sources: {eps:?}");
        assert!(eps.iter().all(|(u, _)| is_abs_url(u)));
    }

    #[test]
    fn locked_and_trailer_parts_are_skipped() {
        let html = r#"<div class="video-parts">
            <button class="btn active" data-parca="0" data-src="https://vidmixi.com/embed/aaa">Dublaj</button>
            <button class="btn" data-parca="1" data-src="//vidmixi.com/embed/bbb">Altyazı</button>
            <button class="btn" data-parca="2" data-src="https://vidmixi.com/embed/ccc" data-ozel="1">Üye</button>
            <button class="btn" data-parca="3" data-src="https://vidmixi.com/embed/ddd" data-fragmandir="1">Fragman</button>
            <button class="btn" data-parca="4" data-src="https://vidmixi.com/embed/aaa">Tekrar</button>
        </div>"#;
        assert_eq!(
            embeds_of(html),
            vec![
                (
                    "https://vidmixi.com/embed/aaa".to_string(),
                    "Dublaj".to_string()
                ),
                (
                    "https://vidmixi.com/embed/bbb".to_string(),
                    "Altyazı".to_string()
                ),
            ]
        );
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_popular_search_details_and_stream() {
        use crate::net::ProviderRequest;

        let p = DizifilmizleProvider;
        let popular = p.get_popular().await;
        assert_cards(&popular, 30);
        println!(
            "popular: {} ({} dizi)",
            popular.len(),
            count_of(&popular, MediaType::Series)
        );
        assert!(count_of(&popular, MediaType::Series) >= 10);

        let found = p.search("breaking bad").await;
        assert_has_title(&found, "Breaking Bad");
        let hit = found
            .iter()
            .find(|i| i.media_type == MediaType::Series && i.title == "Breaking Bad")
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
            "details: {} ({:?}), {} bölüm, {} sezon",
            details.title,
            details.year,
            details.episodes.len(),
            seasons.len()
        );
        assert!(seasons.len() >= 5 && details.episodes.len() >= 60);

        for url in [
            details.episodes[details.episodes.len() / 2].url.clone(),
            popular
                .iter()
                .find(|i| i.media_type == MediaType::Movie)
                .expect("film yok")
                .url
                .clone(),
        ] {
            let res = p.extract_stream(&url).await.expect("akış yok");
            let mut req = net::client().get(&res.stream_url);
            if !res.referer.is_empty() {
                req = req.header("Referer", &res.referer);
            }
            let resp = req.send_site().await.expect("akış isteği başarısız");
            let status = resp.status().as_u16();
            let body = resp.text().await.unwrap_or_default();
            println!(
                "stream {url}: HTTP {status} hls={} kaynak={} altyazı={} m3u8={}",
                res.is_hls,
                res.sources.len(),
                res.subtitles.len(),
                body.contains("#EXTM3U")
            );
            assert!(status == 200 || status == 206, "akış HTTP {status}");
        }
    }
}
