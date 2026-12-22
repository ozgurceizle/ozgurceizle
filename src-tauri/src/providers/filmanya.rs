use super::{common::*, trait_def::MediaProvider};
use crate::{
    models::{MediaItem, MediaType, StreamResult},
    net,
};
use std::collections::HashSet;

const BASE: &str = "https://filmanya.com";
const NAME: &str = "Filmanya";
pub struct FilmanyaProvider;

fn item(url: String, title: &str, poster: String) -> Option<MediaItem> {
    let title = title.split(" İzle").next()?.trim();
    if title.is_empty() {
        return None;
    }
    Some(MediaItem {
        url,
        title: title.into(),
        poster,
        provider_name: NAME.into(),
        media_type: MediaType::Movie,
        ..Default::default()
    })
}
fn cards(h: &str) -> Vec<MediaItem> {
    let mut seen = HashSet::new();
    doc(h)
        .select(&sel("a.cinema-card-link[href^='/filmler/']"))
        .filter_map(|a| {
            let url = net::absolute_url(&attr(&a, "href"), BASE);
            if !seen.insert(url.clone()) {
                return None;
            }
            item(url, &attr(&a, "title"), image_of(first(&a, "img"), BASE))
        })
        .collect()
}
fn details(h: &str, url: &str) -> Option<MediaItem> {
    let d = doc(h);
    let title = text_of(&doc_first(&d, "h1.cw-watch-head__title")?);
    let poster = doc_first(&d, "meta[property='og:image']")
        .map(|m| attr(&m, "content"))
        .unwrap_or_default();
    item(url.into(), &title, poster)
}
// Only use the current VideoObject. Related films also carry embedCode.
fn embed(h: &str) -> Option<String> {
    let d = doc(h);
    for s in d.select(&sel("script[type='application/ld+json']")) {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&s.inner_html()) else {
            continue;
        };
        for entry in v["@graph"].as_array().into_iter().flatten() {
            if entry["@type"] != "VideoObject" {
                continue;
            }
            if let Some(url) = entry["embedUrl"]
                .as_str()
                .filter(|u| u.starts_with("https://"))
            {
                return Some(url.into());
            }
        }
    }
    None
}
#[async_trait::async_trait]
impl MediaProvider for FilmanyaProvider {
    fn id(&self) -> &'static str {
        "filmanya"
    }
    fn name(&self) -> &'static str {
        NAME
    }
    fn priority(&self) -> u8 {
        9
    }
    fn supports_series(&self) -> bool {
        false
    }
    async fn search(&self, q: &str) -> Vec<MediaItem> {
        if q.trim().is_empty() {
            return vec![];
        }
        net::get_html(&format!("{BASE}/arama?q={}", enc(q.trim())), Some(BASE))
            .await
            .as_deref()
            .map(cards)
            .unwrap_or_default()
    }
    async fn get_popular(&self) -> Vec<MediaItem> {
        net::get_html(&format!("{BASE}/filmler"), Some(BASE))
            .await
            .as_deref()
            .map(cards)
            .unwrap_or_default()
    }
    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        details(&net::get_html(url, Some(BASE)).await?, url)
    }
    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let src = embed(&net::get_html(url, Some(BASE)).await?)?;
        net::resolve_embed(&src, url).await
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fixture() {
        let h = include_str!("filmanya_fixture.html");
        assert_eq!(cards(h).len(), 1);
        assert!(details(h, &cards(h)[0].url).unwrap().title.contains("Uzay"));
        assert_eq!(
            embed(h).as_deref(),
            Some("https://vidmoxy.net/fl/v1xdb89b33e")
        );
        assert!(embed("").is_none());
    }
    #[tokio::test]
    #[ignore]
    async fn live() {
        let p = FilmanyaProvider;
        assert!(!p.get_popular().await.is_empty());
        assert!(p
            .search("Matrix")
            .await
            .iter()
            .any(|i| i.title.contains("Matrix")));
        let m = p
            .search("uzay")
            .await
            .into_iter()
            .find(|i| i.url.ends_with("/bir-uzay-seruveni"))
            .expect("search");
        assert!(p.get_details(&m.url).await.is_some());
        let s = p.extract_stream(&m.url).await.expect("stream");
        use crate::net::ProviderRequest;
        let mut url = s.stream_url;
        for _ in 0..2 {
            let playlist = net::get_html(&url, Some(&s.referer)).await.unwrap();
            assert!(playlist.starts_with("#EXTM3U"));
            let first = playlist
                .lines()
                .map(str::trim)
                .find(|l| !l.is_empty() && !l.starts_with('#'))
                .unwrap();
            url = net::absolute_url(first, &url);
            if playlist.contains("#EXTINF:") {
                break;
            }
        }
        let mut response = net::client()
            .get(&url)
            .header("Referer", s.referer)
            .timeout(std::time::Duration::from_secs(15))
            .send_site()
            .await
            .unwrap()
            .error_for_status()
            .unwrap();
        assert_eq!(
            response.chunk().await.unwrap().unwrap().first(),
            Some(&0x47)
        );
    }
}
