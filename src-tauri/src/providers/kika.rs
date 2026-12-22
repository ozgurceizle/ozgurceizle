//! KiKA'nın Almanca dizi kataloğu. Yayın hakları bölüme göre değişir.
use super::{common::build_result, trait_def::MediaProvider};
use crate::{
    models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant},
    net,
};
use serde_json::Value;
use std::collections::HashSet;
pub struct Kika;
const API: &str = "https://www.kika.de/ackley/v1/";
const SITE: &str = "https://www.kika.de/";
async fn fetch(url: &str) -> Option<Value> {
    if !url.starts_with(API) {
        return None;
    }
    net::parse_json(&net::get_html(url, Some(SITE)).await?).ok()
}
fn series(v: &Value, url: &str) -> Option<MediaItem> {
    let title = v["title"].as_str()?.trim();
    if title.is_empty() || !url.starts_with(&format!("{API}brands/")) {
        return None;
    }
    let poster = v["teaserImage"]["urlScheme"]
        .as_str()
        .map(|s| {
            net::absolute_url(
                &s.replace("**imageVariant**", "tsmall169")
                    .replace("**width**", "640"),
                SITE,
            )
        })
        .unwrap_or_default();
    Some(MediaItem {
        title: title.into(),
        url: url.into(),
        poster,
        description: v["teaserText"].as_str().map(str::to_owned),
        media_type: MediaType::Series,
        provider_id: Kika.id().into(),
        provider_name: Kika.name().into(),
        ..Default::default()
    })
}
fn episode(v: &Value) -> Option<EpisodeItem> {
    let info = &v["videoDetails"];
    if info["videoType"] != "mainContent" || info["hasAssets"] != true {
        return None;
    }
    let episode = info["episodeNumber"].as_str()?.parse().ok()?;
    let season = info["season"]
        .as_str()
        .and_then(|s| s.parse().ok())
        .unwrap_or(1);
    let url = v["api"]["url"].as_str()?;
    if episode == 0 || !url.starts_with(&format!("{API}videos/")) {
        return None;
    }
    Some(EpisodeItem {
        title: v["title"].as_str()?.into(),
        url: url.into(),
        episode,
        season,
    })
}
#[async_trait::async_trait]
impl MediaProvider for Kika {
    fn id(&self) -> &'static str {
        "kika"
    }
    fn name(&self) -> &'static str {
        "KiKA (Almanca)"
    }
    fn priority(&self) -> u8 {
        98
    }
    fn supports_series(&self) -> bool {
        true
    }
    async fn search(&self, q: &str) -> Vec<MediaItem> {
        let q = q.trim().to_lowercase();
        self.get_popular()
            .await
            .into_iter()
            .filter(|s| s.title.to_lowercase().contains(&q))
            .collect()
    }
    async fn get_popular(&self) -> Vec<MediaItem> {
        let Some(d) = fetch(&format!("{API}channels/kinderserien-100")).await else {
            return vec![];
        };
        let mut seen = HashSet::new();
        d["plusContent"]
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|b| b["teasers"].as_array().into_iter().flatten())
            .filter(|v| {
                v["docType"] == "broadcastSeries"
                    && v["brandDetails"]["videoSubchannel"]["id"].is_string()
            })
            .filter_map(|v| series(v, v["api"]["url"].as_str()?))
            .filter(|s| seen.insert(s.url.clone()))
            .collect()
    }
    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let d = fetch(url).await?;
        let mut item = series(&d, url)?;
        let mut next = d["videoSubchannel"]["videosPageUrl"].as_str()?.to_owned();
        let mut seen = HashSet::new();
        for _ in 0..100 {
            if !seen.insert(next.clone()) {
                break;
            }
            let Some(page) = fetch(&next).await else {
                break;
            };
            let Some(rows) = page["content"].as_array() else {
                break;
            };
            item.episodes.extend(rows.iter().filter_map(episode));
            let Some(link) = page["links"]["next"].as_str() else {
                break;
            };
            next = link.into();
        }
        item.episodes.sort_by_key(|e| (e.season, e.episode));
        item.episodes.dedup_by_key(|e| (e.season, e.episode));
        (!item.episodes.is_empty()).then_some(item)
    }
    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let data = fetch(&format!("{url}/assets")).await?;
        let mut streams: Vec<_> = data["assets"]
            .as_array()?
            .iter()
            .filter(|v| v["type"] == "progressive")
            .filter_map(|v| Some((v["frameHeight"].as_u64()?, v["url"].as_str()?)))
            .filter(|(_, u)| u.starts_with("https://") && u.contains(".mp4"))
            .collect();
        streams.sort_unstable_by_key(|s| std::cmp::Reverse(s.0));
        let (_, first) = streams.first()?;
        let response = net::client()
            .get(*first)
            .header("Referer", SITE)
            .header("Range", "bytes=0-31")
            .timeout(std::time::Duration::from_secs(7))
            .send()
            .await
            .ok()?;
        if !response.status().is_success() {
            return None;
        }
        build_result(
            streams
                .into_iter()
                .map(|(h, src)| StreamVariant {
                    label: format!("Almanca {h}p"),
                    quality: format!("{h}p"),
                    stream_url: src.into(),
                    referer: SITE.into(),
                    ..Default::default()
                })
                .collect(),
        )
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn numbered() {
        let v: Value = serde_json::from_str(include_str!("kika.json")).unwrap();
        let e = episode(&v).unwrap();
        assert_eq!((e.season, e.episode), (4, 50));
        assert!(episode(&Value::Null).is_none());
    }
    #[tokio::test]
    #[ignore = "live"]
    async fn live_kika() {
        assert!(!Kika.get_popular().await.is_empty());
        for q in ["Gong!", "Die Pfefferkörner"] {
            let hit = Kika
                .search(q)
                .await
                .into_iter()
                .find(|s| s.title.starts_with(q))
                .unwrap();
            let item = Kika.get_details(&hit.url).await.unwrap();
            println!("{q} {}", item.episodes.len());
            let src = Kika.extract_stream(&item.episodes[0].url).await.unwrap();
            let mut res = net::client()
                .get(&src.stream_url)
                .header("Range", "bytes=0-31")
                .header("Referer", SITE)
                .send()
                .await
                .unwrap();
            println!("{}", res.url().host_str().unwrap());
            let bytes = res.chunk().await.unwrap().unwrap();
            assert_eq!(&bytes[4..8], b"ftyp");
        }
    }
}
