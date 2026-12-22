use super::{common::build_result, trait_def::MediaProvider};
use crate::{
    models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant},
    net,
};
use serde_json::Value;
use std::collections::HashSet;

pub struct TrtCocuk;
const BASE: &str = "https://www.trtcocuk.net.tr";
async fn api(endpoint: &str) -> Option<Value> {
    let raw = net::get_html(&format!("{BASE}/api/{endpoint}"), Some(BASE)).await?;
    net::parse_json(&raw).ok()
}
fn show(v: &Value) -> Option<MediaItem> {
    let title = v["title"].as_str()?.trim();
    let path = v["path"].as_str()?;
    if title.is_empty() || !path.starts_with('/') || path.contains(['?', '#', '&']) {
        return None;
    }
    Some(MediaItem {
        title: title.into(),
        url: format!("{BASE}{path}"),
        poster: v["artWork"].as_str().unwrap_or_default().into(),
        description: v["description"].as_str().map(str::to_owned),
        media_type: MediaType::Series,
        provider_id: TrtCocuk.id().into(),
        provider_name: TrtCocuk.name().into(),
        ..Default::default()
    })
}
fn episode(v: &Value) -> Option<EpisodeItem> {
    let path = v["path"].as_str()?.strip_prefix("/video/")?;
    let number = u32::try_from(v["episodeNo"].as_u64()?).ok()?;
    if path.is_empty() || number == 0 {
        return None;
    }
    Some(EpisodeItem {
        title: v["title"].as_str()?.into(),
        url: format!("{BASE}/video/{path}"),
        episode: number,
        season: v["season"]
            .as_u64()
            .and_then(|n| n.try_into().ok())
            .unwrap_or(1),
    })
}
#[async_trait::async_trait]
impl MediaProvider for TrtCocuk {
    fn id(&self) -> &'static str {
        "trtcocuk"
    }
    fn name(&self) -> &'static str {
        "TRT Çocuk"
    }
    fn priority(&self) -> u8 {
        93
    }
    fn supports_series(&self) -> bool {
        true
    }
    async fn search(&self, q: &str) -> Vec<MediaItem> {
        let q = net::normalize_title(q);
        self.get_popular()
            .await
            .into_iter()
            .filter(|s| net::normalize_title(&s.title).contains(&q))
            .collect()
    }
    async fn get_popular(&self) -> Vec<MediaItem> {
        let Some(home) = api("homepage").await else {
            return vec![];
        };
        let mut seen = HashSet::new();
        home["most_watched_shows"]
            .as_array()
            .into_iter()
            .flatten()
            .chain(
                home["characters"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .flat_map(|v| v["show"].as_array().into_iter().flatten()),
            )
            .filter_map(show)
            .filter(|s| seen.insert(s.url.clone()))
            .collect()
    }
    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let path = url.strip_prefix(BASE)?;
        if !path.starts_with('/') || path.contains(['?', '#', '&']) {
            return None;
        }
        let endpoint = format!("detail?path={path}&limit=200");
        let mut page = api(&format!("{endpoint}&offset=0")).await?;
        let mut item = show(&page)?;
        let mut seen = HashSet::new();
        for offset in (200..=2000).step_by(200) {
            let Some(rows) = page["videos"].as_array() else {
                break;
            };
            let before = seen.len();
            item.episodes.extend(
                rows.iter()
                    .filter_map(episode)
                    .filter(|e| seen.insert(e.url.clone())),
            );
            if rows.len() < 200 || before == seen.len() {
                break;
            }
            let Some(next) = api(&format!("{endpoint}&offset={offset}")).await else {
                break;
            };
            page = next;
        }
        item.episodes.sort_by_key(|e| (e.season, e.episode));
        (!item.episodes.is_empty()).then_some(item)
    }
    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let path = url.strip_prefix(BASE)?;
        if !path.starts_with("/video/") || path.contains(['?', '#', '&']) {
            return None;
        }
        let data = api(&format!("detail?path={path}")).await?;
        let src = data["video"].as_str()?;
        if !src.starts_with("https://") || !src.contains(".m3u8") {
            return None;
        }
        build_result(vec![StreamVariant {
            stream_url: src.into(),
            referer: format!("{BASE}/"),
            label: self.name().into(),
            is_hls: true,
            ..Default::default()
        }])
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parse_show() {
        let v: Value = serde_json::from_str(include_str!("trtcocuk.json")).unwrap();
        assert_eq!(show(&v).unwrap().title, "Rafadan Tayfa");
        assert_eq!(episode(&v["videos"][0]).unwrap().episode, 112);
        assert!(episode(&v).is_none());
    }
    #[tokio::test]
    #[ignore = "live"]
    async fn live_trtcocuk() {
        for title in ["Rafadan Tayfa", "İbi"] {
            let hit = TrtCocuk
                .search(title)
                .await
                .into_iter()
                .find(|s| s.title == title)
                .unwrap();
            let item = TrtCocuk.get_details(&hit.url).await.unwrap();
            println!("{title} {}", item.episodes.len());
            assert!(item.episodes.len() > 20);
            let src = TrtCocuk
                .extract_stream(&item.episodes.last().unwrap().url)
                .await
                .unwrap();
            let mut url = url::Url::parse(&src.stream_url).unwrap();
            for _ in 0..2 {
                let raw = net::get_html(url.as_str(), Some(&src.referer))
                    .await
                    .unwrap();
                assert!(raw.starts_with("#EXTM3U"));
                url = url
                    .join(
                        raw.lines()
                            .find(|l| !l.is_empty() && !l.starts_with('#'))
                            .unwrap(),
                    )
                    .unwrap();
            }
            let bytes = net::client()
                .get(url)
                .header("Referer", src.referer)
                .send()
                .await
                .unwrap()
                .bytes()
                .await
                .unwrap();
            assert_eq!(bytes.first(), Some(&0x47));
        }
    }
}
