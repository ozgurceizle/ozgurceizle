use super::{common::*, trait_def::MediaProvider};
use crate::{
    models::{MediaItem, MediaType, StreamResult},
    net,
};
use std::collections::HashSet;
const BASE: &str = "https://filmizleyin.net";
const NAME: &str = "Film İzleyin";
pub struct FilmizleyinProvider;

fn movie(url: String, title: String, poster: String) -> MediaItem {
    MediaItem {
        url,
        title,
        poster,
        media_type: MediaType::Movie,
        provider_name: NAME.into(),
        ..Default::default()
    }
}
fn cards(html: &str) -> Vec<MediaItem> {
    let mut seen = HashSet::new();
    doc(html)
        .select(&sel("a.card[href]"))
        .filter_map(|a| {
            let url = net::absolute_url(&attr(&a, "href"), BASE);
            let title = text_of(&first(&a, ".card-title")?);
            if title.is_empty()
                || !url.starts_with("https://filmizleyin.net/film/")
                || !seen.insert(url.clone())
            {
                return None;
            }
            Some(movie(url, title, image_of(first(&a, "img"), BASE)))
        })
        .collect()
}
fn details(html: &str, url: &str) -> Option<MediaItem> {
    let d = doc(html);
    let h = doc_first(&d, "h1")?;
    let title = h.text().map(str::trim).find(|s| !s.is_empty())?;
    let meta = |css: &str| {
        doc_first(&d, css)
            .map(|e| attr(&e, "content"))
            .filter(|v| !v.is_empty())
    };
    let mut item = movie(
        url.into(),
        title.into(),
        meta("meta[property='og:image']").unwrap_or_default(),
    );
    item.description = meta("meta[property='og:description']");
    item.year = first(&h, "span").map(|e| text_of(&e).trim_matches(['(', ')']).to_string());
    Some(item)
}
fn embed(html: &str) -> Option<String> {
    let src = iframe_src(&doc_first(&doc(html), "iframe#player")?);
    (!src.is_empty() && !net::is_youtube_url(&src)).then_some(src)
}
#[async_trait::async_trait]
impl MediaProvider for FilmizleyinProvider {
    fn id(&self) -> &'static str {
        "filmizleyin"
    }
    fn name(&self) -> &'static str {
        NAME
    }
    fn priority(&self) -> u8 {
        8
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
        net::get_html(BASE, None)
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
    fn bone_lake() {
        let h = include_str!("filmizleyin_fixture.html");
        let items = cards(h);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "Bone Lake");
        let item = details(h, &items[0].url).unwrap();
        assert_eq!(item.title, items[0].title);
        assert_eq!(item.year.as_deref(), Some("2025"));
        assert_eq!(
            embed(h).as_deref(),
            Some("https://ok.ru/videoembed/9865286781545?nochat=1")
        );
        assert!(embed("").is_none());
    }
    #[tokio::test]
    #[ignore]
    async fn live_search_and_play() {
        let p = FilmizleyinProvider;
        assert!(!p.get_popular().await.is_empty());
        for title in ["Odyssey", "Bone Lake"] {
            let item = p
                .search(title)
                .await
                .into_iter()
                .find(|i| i.title == title)
                .unwrap();
            assert_eq!(p.get_details(&item.url).await.unwrap().title, title);
            if title == "Bone Lake" {
                let s = p.extract_stream(&item.url).await.unwrap();
                assert!(net::get_html(&s.stream_url, Some(&s.referer))
                    .await
                    .unwrap()
                    .starts_with("#EXTM3U"));
            }
        }
    }
}
