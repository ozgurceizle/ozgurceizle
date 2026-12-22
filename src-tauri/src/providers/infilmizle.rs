use super::{common::*, trait_def::MediaProvider};
use crate::{
    models::{EpisodeItem, MediaItem, MediaType, StreamResult},
    net,
};
use std::collections::HashSet;

const BASE: &str = "https://infilmizle.com";
const NAME: &str = "Filmci Abi";
pub struct InfilmizleProvider;

fn item(url: String, title: String, poster: String) -> MediaItem {
    let media_type = if url.contains("-sezon") || title.to_lowercase().contains("sezon") {
        MediaType::Series
    } else {
        MediaType::Movie
    };
    MediaItem {
        url,
        title,
        poster,
        media_type,
        provider_name: NAME.into(),
        ..Default::default()
    }
}
fn cards(html: &str) -> Vec<MediaItem> {
    let mut seen = HashSet::new();
    doc(html)
        .select(&sel("a[href^='https://infilmizle.com/filmlerss/']"))
        .filter_map(|a| {
            let img = first(&a, "img[alt]")?;
            let title = attr(&img, "alt");
            let url = attr(&a, "href");
            if title.trim().is_empty() || !seen.insert(url.clone()) {
                return None;
            }
            Some(item(url, title, image_of(Some(img), BASE)))
        })
        .collect()
}

fn details(html: &str, url: &str) -> Option<MediaItem> {
    let d = doc(html);
    let meta = |key: &str| {
        doc_first(&d, key)
            .map(|e| attr(&e, "content"))
            .unwrap_or_default()
    };
    let title = meta("meta[property='og:title']");
    let title = title.trim_end_matches(" - Filmci Abi").trim();
    if title.is_empty() {
        return None;
    }
    let mut it = item(url.into(), title.into(), meta("meta[property='og:image']"));
    let season = url
        .split_once("-sezon")
        .and_then(|(prefix, _)| prefix.rsplit('-').next()?.parse().ok())
        .unwrap_or(1);
    let mut seen = HashSet::new();
    // WordPress numbers pages by language variant, not by episode.
    for el in d.select(&sel(".current_dil, a.post-page-numbers")) {
        let title = text_of(&el);
        let Some((num, label)) = title.split_once('.') else {
            continue;
        };
        if !label.trim().to_lowercase().starts_with("bölüm") {
            continue;
        }
        let Ok(episode) = num.trim().parse() else {
            continue;
        };
        let href = if el.value().name() == "a" {
            attr(&el, "href")
        } else {
            url.into()
        };
        if href.starts_with(url) && seen.insert(episode) {
            it.episodes.push(EpisodeItem {
                title,
                url: href,
                season,
                episode,
            });
            it.media_type = MediaType::Series;
        }
    }
    it.episodes.sort_by_key(|e| e.episode);
    Some(it)
}

fn embed(html: &str) -> Option<String> {
    let d = doc(html);
    let src = iframe_src(&doc_first(&d, ".video-container iframe")?);
    src.starts_with("https://").then_some(src)
}

#[async_trait::async_trait]
impl MediaProvider for InfilmizleProvider {
    fn id(&self) -> &'static str {
        "infilmizle"
    }
    fn name(&self) -> &'static str {
        NAME
    }
    fn priority(&self) -> u8 {
        8
    }
    fn supports_series(&self) -> bool {
        true
    }
    async fn search(&self, q: &str) -> Vec<MediaItem> {
        if q.trim().is_empty() {
            return vec![];
        }
        net::get_html(&format!("{BASE}/?s={}", enc(q.trim())), Some(BASE))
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
    const HOUSE: &str = "https://infilmizle.com/filmlerss/house-of-the-dragon-3-sezon-2026-s/";
    #[test]
    fn parse_fixture() {
        let h = include_str!("infilmizle_fixture.html");
        assert_eq!(cards(h)[0].title, "The Batman 2022");
        let it = details(h, HOUSE).unwrap();
        assert_eq!(it.episodes[0].url, HOUSE);
        assert_eq!((it.episodes[1].season, it.episodes[1].episode), (3, 2));
        assert_eq!(it.episodes.iter().filter(|e| e.episode == 3).count(), 1);
        assert!(embed(h).unwrap().contains("hotstream.club"));
        assert!(details("", HOUSE).is_none());
        assert!(embed("").is_none());
    }
    #[tokio::test]
    #[ignore]
    async fn live_search_and_play() {
        let p = InfilmizleProvider;
        assert!(!p.get_popular().await.is_empty());
        assert!(p
            .search("batman")
            .await
            .iter()
            .any(|i| i.title.contains("Batman")));
        let movie = p
            .search("drive")
            .await
            .into_iter()
            .find(|i| i.url.contains("drive-the-pretenders"))
            .unwrap();
        assert!(p.get_details(&movie.url).await.is_some());
        let series = p.get_details(HOUSE).await.unwrap();
        assert!(series.episodes.len() >= 3);
        for page in [&movie.url, &series.episodes[0].url] {
            let s = p.extract_stream(page).await.unwrap();
            assert!(net::get_html(&s.stream_url, Some(&s.referer))
                .await
                .unwrap()
                .starts_with("#EXTM3U"));
        }
    }
}
