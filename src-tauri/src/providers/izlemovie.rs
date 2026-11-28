//! izle.movie — films only. Cards and pages use hashed CSS class names, so
//! everything is read from schema.org `itemprop` and `data-*` attributes.
//! Sources: `/izle/{slug}` lists servers in `data-psrc`; `/go?m=…&s=…&i=…`
//! redirects to a VidMoly embed that the universal resolver handles.

use futures::future::join_all;
use serde_json::Value;

use crate::models::{MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;
use crate::providers::common::{attr, build_result, doc, doc_first, enc, first, sel, text_of, variant_from};
use crate::providers::trait_def::MediaProvider;

pub struct IzleMovieProvider;

const BASE: &str = "https://izle.movie";
const NAME: &str = "İzle.movie";

fn parse_cards(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for card in d.select(&sel("[itemprop=itemListElement][data-film]")) {
        let Some(a) = first(&card, "a[itemprop=url][href]") else { continue };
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
    let path = url::Url::parse(url).ok()?.path().trim_matches('/').to_string();
    let slug = path.strip_prefix("izle/").unwrap_or(&path).to_string();
    (!slug.is_empty() && !slug.contains('/')).then_some(slug)
}

/// `(go URL, label)` for each server listed in the watch page's `data-psrc`.
fn servers(html: &str, slug: &str) -> Vec<(String, String)> {
    let d = doc(html);
    let Some(el) = doc_first(&d, "[data-psrc]") else { return Vec::new() };
    let raw = net::decode_entities(&attr(&el, "data-psrc"));
    let Ok(Value::Array(list)) = serde_json::from_str::<Value>(&raw) else { return Vec::new() };
    list.iter()
        .filter(|s| s["t"].as_str() == Some("go"))
        .filter_map(|s| {
            let kind = s["s"].as_str()?;
            let i = s["i"].as_i64().unwrap_or(0);
            let audio = if kind.contains("dublaj") { "Türkçe Dublaj" } else { "Türkçe Altyazılı" };
            let label = format!("{audio} • {}", s["label"].as_str().unwrap_or("Sunucu"));
            Some((format!("{BASE}/go?m={}&s={}&i={i}", enc(slug), enc(kind)), label))
        })
        .collect()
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
        let (home, trend) = tokio::join!(net::get_html(&home_url, None), net::get_html(&trend_url, Some(BASE)));
        let mut items = trend.map(|h| parse_cards(&h)).unwrap_or_default();
        let mut seen: std::collections::HashSet<String> = items.iter().map(|i| i.url.clone()).collect();
        for i in home.map(|h| parse_cards(&h)).unwrap_or_default() {
            if seen.insert(i.url.clone()) {
                items.push(i);
            }
        }
        items
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(BASE)).await?;
        let d = doc(&html);
        let title = doc_first(&d, "h1").map(|h| net::clean_title(&text_of(&h))).unwrap_or_default();
        let meta = |css: &str| doc_first(&d, css).map(|m| attr(&m, "content")).filter(|s| !s.is_empty());
        Some(MediaItem {
            title: if title.is_empty() { "Film".into() } else { title },
            url: url.to_string(),
            poster: meta("meta[property='og:image']").unwrap_or_default(),
            description: meta("meta[name=description]").map(|s| net::decode_entities(&s)),
            year: meta("meta[property='og:title']").and_then(|t| net::extract_year(&t)),
            media_type: MediaType::Movie,
            provider_name: NAME.into(),
            ..Default::default()
        })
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
                let resp = net::client().get(&go).header("Referer", &watch).send().await.ok()?;
                let embed = resp.url().to_string();
                if embed.starts_with(BASE) {
                    return None;
                }
                let res = tokio::time::timeout(std::time::Duration::from_secs(8), net::resolve_embed(&embed, &watch))
                    .await
                    .ok()??;
                Some(variant_from(res, &label))
            }
        });
        let variants: Vec<StreamVariant> = join_all(tasks).await.into_iter().flatten().collect();
        build_result(variants)
    }
}
