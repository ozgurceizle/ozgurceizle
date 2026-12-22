//! Minika GO WebTV. Only numbered episodes, excluding channel promos.
use super::{common::*, trait_def::MediaProvider};
use crate::{
    models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant},
    net,
};
use once_cell::sync::Lazy;
use regex::Regex;

pub struct MinikaGo;
const BASE: &str = "https://www.minikago.com.tr/";
static EP: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"^/webtv/([a-z0-9-]+)/bolum/[a-z0-9-]*?-(?:(\d+)-sezon-)?(\d+)-?bolum(?:-[a-z0-9-]+)?$",
    )
    .unwrap()
});
static VIDEO: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r#""contentUrl"\s*:\s*"(https://minikago-vod\.ercdn\.net/video/[a-zA-Z0-9_./-]+\.mp4)""#,
    )
    .unwrap()
});

fn parse(html: &str) -> Vec<MediaItem> {
    let mut items: Vec<MediaItem> = Vec::new();
    for link in doc(html).select(&sel("a[href*='/bolum/']")) {
        let href = attr(&link, "href");
        let Some(c) = EP.captures(&href) else {
            continue;
        };
        let Some(card) = link
            .parent()
            .and_then(|p| p.parent())
            .and_then(scraper::ElementRef::wrap)
        else {
            continue;
        };
        let Some(title) = first(&card, "h4")
            .map(|h| text_of(&h))
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let url = format!("{BASE}webtv/{}", &c[1]);
        let index = items
            .iter()
            .position(|item| item.url == url)
            .unwrap_or_else(|| {
                items.push(MediaItem {
                    title,
                    url,
                    poster: image_of(first(&link, "img"), BASE),
                    provider_id: MinikaGo.id().into(),
                    provider_name: MinikaGo.name().into(),
                    media_type: MediaType::Series,
                    ..Default::default()
                });
                items.len() - 1
            });
        let season = c
            .get(2)
            .map_or(1, |n| n.as_str().parse().unwrap_or_default());
        let episode = c[3].parse().unwrap_or_default();
        if season > 0 && episode > 0 {
            items[index].episodes.push(EpisodeItem {
                season,
                episode,
                url: net::absolute_url(&href, BASE),
                title: first(&card, ".showcase-text span")
                    .map(|s| text_of(&s))
                    .unwrap_or_else(|| format!("{episode}. Bölüm")),
            });
        }
    }
    items.retain(|i| !i.episodes.is_empty());
    for item in &mut items {
        item.episodes.sort_by_key(|e| (e.season, e.episode));
        item.episodes.dedup_by_key(|e| (e.season, e.episode));
    }
    items
}

#[async_trait::async_trait]
impl MediaProvider for MinikaGo {
    fn id(&self) -> &'static str {
        "minikago"
    }
    fn name(&self) -> &'static str {
        "Minika GO"
    }
    fn priority(&self) -> u8 {
        92
    }
    fn supports_series(&self) -> bool {
        true
    }
    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let q = net::normalize_title(query);
        if q.is_empty() {
            return vec![];
        }
        self.get_popular()
            .await
            .into_iter()
            .filter(|i| net::normalize_title(&i.title).contains(&q))
            .collect()
    }
    async fn get_popular(&self) -> Vec<MediaItem> {
        let Some(html) = net::get_html(&format!("{BASE}webtv"), Some(BASE)).await else {
            return vec![];
        };
        let mut items = parse(&html);
        for item in &mut items {
            item.episodes.clear()
        }
        items
    }
    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let slug = url.strip_prefix(BASE)?.strip_prefix("webtv/")?;
        if slug.is_empty() || !slug.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
            return None;
        }
        parse(&net::get_html(url, Some(BASE)).await?)
            .into_iter()
            .find(|item| item.url == url)
    }
    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        if !EP.is_match(&format!("/{}", url.strip_prefix(BASE)?)) {
            return None;
        }
        let html = net::get_html(url, Some(BASE)).await?;
        build_result(vec![StreamVariant {
            label: self.name().into(),
            stream_url: VIDEO.captures(&html)?[1].into(),
            referer: BASE.into(),
            quality: "MP4".into(),
            is_hls: false,
            subtitles: vec![],
        }])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cards() {
        let items = parse(include_str!("minikago.html"));
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].episodes.len(), 1);
        assert_eq!(items[0].episodes[0].episode, 11);
        assert!(parse("").is_empty());
    }
    #[tokio::test]
    #[ignore]
    async fn live_minika() {
        for q in ["Alpman", "Altın Öğütler"] {
            let hits = MinikaGo.search(q).await;
            let item = MinikaGo.get_details(&hits[0].url).await.unwrap();
            let stream = MinikaGo
                .extract_stream(&item.episodes[0].url)
                .await
                .unwrap();
            let bytes = net::stream_client()
                .get(stream.stream_url)
                .header("Referer", stream.referer)
                .header("Range", "bytes=0-63")
                .send()
                .await
                .unwrap()
                .error_for_status()
                .unwrap()
                .chunk()
                .await
                .unwrap()
                .unwrap();
            assert_eq!(bytes.get(4..8), Some(b"ftyp".as_slice()));
            eprintln!("{} {} episodes", item.title, item.episodes.len());
        }
    }
}
