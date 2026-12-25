//! izle.movie — films only. Cards and pages use hashed CSS class names, so
//! everything is read from schema.org `itemprop` and `data-*` attributes.
//! Sources: `/izle/{slug}` lists servers in `data-psrc`; `/go?m=…&s=…&i=…`
//! redirects to a VidMoly embed that the universal resolver handles.

use futures::future::join_all;
use serde_json::Value;

use crate::models::{MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;
use crate::net::ProviderRequest;
use crate::providers::common::{
    attr, build_result, doc, doc_first, enc, first, sel, text_of, variant_from,
};
use crate::providers::trait_def::MediaProvider;

pub struct IzleMovieProvider;

const BASE: &str = "https://izle.movie";
const NAME: &str = "İzle.movie";

fn parse_cards(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for card in d.select(&sel("[itemprop=itemListElement][data-film]")) {
        let Some(a) = first(&card, "a[itemprop=url][href]") else {
            continue;
        };
        let url = net::absolute_url(&attr(&a, "href"), BASE);
        if url.is_empty() || !seen.insert(url.clone()) {
            continue;
        }
        let poster = first(&card, "img[itemprop=image]")
            .map(|i| net::get_image_src(&i, BASE))
            .unwrap_or_default();
        let title = net::clean_title(&attr(&card, "data-film"));
        if title.is_empty() {
            continue;
        }
        let year = Some(attr(&card, "data-year")).filter(|y| !y.is_empty());
        let rating = Some(attr(&card, "data-imdb")).filter(|r| !r.is_empty());
        out.push(MediaItem {
            title,
            url,
            poster,
            year,
            rating,
            media_type: MediaType::Movie,
            provider_name: NAME.into(),
            ..Default::default()
        });
    }
    out
}

fn slug_of(url: &str) -> Option<String> {
    let path = url::Url::parse(url)
        .ok()?
        .path()
        .trim_matches('/')
        .to_string();
    let slug = path.strip_prefix("izle/").unwrap_or(&path).to_string();
    (!slug.is_empty() && !slug.contains('/')).then_some(slug)
}

/// `(go URL, label)` for each server listed in the watch page's `data-psrc`.
fn servers(html: &str, slug: &str) -> Vec<(String, String)> {
    let d = doc(html);
    let Some(el) = doc_first(&d, "[data-psrc]") else {
        return Vec::new();
    };
    let raw = net::decode_entities(&attr(&el, "data-psrc"));
    let Ok(Value::Array(list)) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    list.iter()
        .filter(|s| s["t"].as_str() == Some("go"))
        .filter_map(|s| {
            let kind = s["s"].as_str()?;
            let i = s["i"].as_i64().unwrap_or(0);
            // "fragman" YouTube'a gider; film kaynağı değildir.
            let audio = if kind.contains("dublaj") {
                "Türkçe Dublaj"
            } else if kind.contains("altyaz") {
                "Türkçe Altyazılı"
            } else {
                return None;
            };
            let label = format!("{audio} • {}", s["label"].as_str().unwrap_or("Sunucu"));
            Some((
                format!("{BASE}/go?m={}&s={}&i={i}", enc(slug), enc(kind)),
                label,
            ))
        })
        .collect()
}

fn parse_details(html: &str, url: &str) -> MediaItem {
    let d = doc(html);
    let title = doc_first(&d, "h1")
        .map(|h| net::clean_title(&text_of(&h)))
        .unwrap_or_default();
    let meta = |css: &str| {
        doc_first(&d, css)
            .map(|m| attr(&m, "content"))
            .filter(|s| !s.is_empty())
    };
    // og:image yatay arka plan; afiş sayfadaki ilk `/img/poster/` görseli.
    let poster = doc_first(&d, "img[itemprop=image][src*='/img/poster/']")
        .map(|i| net::get_image_src(&i, BASE))
        .filter(|p| !p.is_empty())
        .or_else(|| meta("meta[property='og:image']"))
        .unwrap_or_default();
    // meta description kırpılmış; tam özet gövdede.
    let description = doc_first(&d, "p[itemprop=description]")
        .map(|p| text_of(&p))
        .filter(|t| !t.is_empty())
        .or_else(|| meta("meta[name=description]").map(|s| net::decode_entities(&s)));
    let year = meta("meta[itemprop=datePublished]")
        .and_then(|t| net::extract_year(&t))
        .or_else(|| meta("meta[property='og:title']").and_then(|t| net::extract_year(&t)));
    MediaItem {
        title: if title.is_empty() {
            "Film".into()
        } else {
            title
        },
        url: url.to_string(),
        poster,
        description,
        year,
        media_type: MediaType::Movie,
        provider_name: NAME.into(),
        ..Default::default()
    }
}

#[async_trait::async_trait]
impl MediaProvider for IzleMovieProvider {
    fn id(&self) -> &'static str {
        "izlemovie"
    }
    fn name(&self) -> &'static str {
        NAME
    }
    fn priority(&self) -> u8 {
        3
    }
    fn supports_series(&self) -> bool {
        false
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
        let (home_url, trend_url) = (format!("{BASE}/"), format!("{BASE}/trend"));
        let (home, trend) = tokio::join!(
            net::get_html(&home_url, None),
            net::get_html(&trend_url, Some(BASE))
        );
        let mut items = trend.map(|h| parse_cards(&h)).unwrap_or_default();
        let mut seen: std::collections::HashSet<String> =
            items.iter().map(|i| i.url.clone()).collect();
        for i in home.map(|h| parse_cards(&h)).unwrap_or_default() {
            if seen.insert(i.url.clone()) {
                items.push(i);
            }
        }
        items
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(BASE)).await?;
        Some(parse_details(&html, url))
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let slug = slug_of(url)?;
        let watch = format!("{BASE}/izle/{slug}");
        let html = net::get_html(&watch, Some(url)).await?;
        let list = servers(&html, &slug);
        let tasks = list.into_iter().take(4).map(|(go, label)| {
            let watch = watch.clone();
            async move {
                // /go answers with a redirect to the real embed; its final URL is
                // the referer the video host expects.
                let resp = net::client()
                    .get(&go)
                    .header("Referer", &watch)
                    .send_site()
                    .await
                    .ok()?;
                let embed = resp.url().to_string();
                if crate::sites::same_site(&embed, BASE) {
                    return None;
                }
                let res = tokio::time::timeout(
                    std::time::Duration::from_secs(8),
                    net::resolve_embed(&embed, &watch),
                )
                .await
                .ok()??;
                Some(variant_from(res, &label))
            }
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

    const HOME: &str = include_str!("../../tests/fixtures/izlemovie/home.html");
    const TREND: &str = include_str!("../../tests/fixtures/izlemovie/trend.html");
    const MOVIE: &str = include_str!("../../tests/fixtures/izlemovie/movie.html");
    const WATCH: &str = include_str!("../../tests/fixtures/izlemovie/watch.html");
    const MOVIE_URL: &str = "https://izle.movie/forrest-gump";

    #[test]
    fn listings() {
        let home = parse_cards(HOME);
        assert_cards(&home, 5);
        let trend = parse_cards(TREND);
        assert_cards(&trend, 5);
        assert!(trend.iter().chain(home.iter()).any(|c| c.url == MOVIE_URL));
    }

    #[test]
    fn movie_page_and_servers() {
        let it = parse_details(MOVIE, MOVIE_URL);
        assert_eq!(it.title, "Forrest Gump");
        assert_eq!(it.year.as_deref(), Some("1994"));
        assert!(
            it.poster.contains("/img/poster/forrest-gump"),
            "{}",
            it.poster
        );
        let desc = it.description.expect("özet yok");
        assert!(desc.len() > 200 && !desc.ends_with('…'), "{desc}");
        let slug = slug_of(MOVIE_URL).expect("slug");
        let list = servers(WATCH, &slug);
        // Fragman ve henüz çözülmeyen "mobi" oynatıcı listeye girmez.
        let labels: Vec<_> = list.iter().map(|(_, l)| l.as_str()).collect();
        assert_eq!(
            labels,
            ["Türkçe Dublaj • Sunucu 1", "Türkçe Altyazılı • Sunucu 2"]
        );
        assert!(list.iter().all(|(u, _)| u.starts_with(BASE)));
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_search_details_and_stream() {
        let p = IzleMovieProvider;
        let popular = p.get_popular().await;
        assert!(popular.len() >= 20, "popüler: {}", popular.len());
        let found = p.search("batman").await;
        assert!(found.iter().any(|i| i.title.contains("Batman")));
        let info = p.get_details(MOVIE_URL).await.expect("ayrıntı yok");
        assert_eq!(info.year.as_deref(), Some("1994"));
        let started = std::time::Instant::now();
        let res = p.extract_stream(MOVIE_URL).await.expect("akış yok");
        println!("{} kaynak, {:?}", res.sources.len(), started.elapsed());
        for s in &res.sources {
            let status = net::stream_client()
                .get(&s.stream_url)
                .header("Referer", &s.referer)
                .send()
                .await
                .map(|r| r.status().as_u16())
                .unwrap_or(0);
            println!(
                "{} | {} | hls={} | alt yazı={} | HTTP {status}",
                s.label,
                s.quality,
                s.is_hls,
                s.subtitles.len()
            );
        }
        assert!(res.sources.iter().any(|s| s.label.contains("Dublaj")));
    }
}
