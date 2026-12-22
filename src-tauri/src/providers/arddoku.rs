//! ARD Mediathek — Almanca belgesel dizileri. INFINITE_SERIES
//! yayınlarında sezon ve bölüm numarası yoktur, yayın sırası kullanılır.
use super::{common::*, trait_def::MediaProvider};
use crate::{
    models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant},
    net,
};
use serde_json::Value;
use std::collections::HashSet;

pub struct ArdDoku;
const PAGES: &str = "https://api.ardmediathek.de/page-gateway/pages/";
const ASSET: &str = "https://api.ardmediathek.de/page-gateway/widgets/ard/asset/";
const REFERER: &str = "https://www.ardmediathek.de/";

async fn fetch(url: &str) -> Option<Value> {
    serde_json::from_str(&net::get_html(url, Some(REFERER)).await?).ok()
}
fn item(title: &str, url: &str, poster: &str) -> MediaItem {
    MediaItem {
        title: title.into(),
        url: url.into(),
        poster: poster.replace("{width}", "640"),
        media_type: MediaType::Series,
        provider_id: "arddoku".into(),
        provider_name: "ARD Doku".into(),
        ..Default::default()
    }
}
fn parse_cards(data: &Value) -> Vec<MediaItem> {
    data["showResults"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| {
            if v["coreAssetType"] != "INFINITE_SERIES"
                || v["isChildContent"] == true
                || v["publicationService"]["partner"] == "kika"
            {
                return None;
            }
            let title = v["shortTitle"].as_str()?;
            if !title.to_lowercase().contains("doku")
                && !matches!(
                    title,
                    "Erlebnis Erde"
                        | "Abenteuer Erde"
                        | "Faszination Erde"
                        | "Weltspiegel"
                        | "Natur im Bild"
                        | "Expeditionen ins Tierreich"
                        | "Tierisch wild"
                        | "Wildes Deutschland"
                        | "Weltreisen"
                        | "Universum"
                        | "NaturNah"
                        | "mareTV"
                        | "Die Nordreportage"
                        | "Landesschau Geschichten"
                )
            {
                return None;
            }
            let id = v["id"].as_str()?;
            if id.is_empty()
                || !id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_=".contains(&b))
            {
                return None;
            }
            Some(item(
                title,
                &format!("{ASSET}{id}"),
                v["images"]["aspect16x9"]["src"].as_str()?,
            ))
        })
        .collect()
}

async fn find(query: &str) -> Vec<MediaItem> {
    if query.trim().is_empty() {
        return vec![];
    }
    let Some(data) = fetch(&format!("{PAGES}ard/search?searchString={}", enc(query))).await else {
        return vec![];
    };
    let needle = net::normalize_title(query);
    parse_cards(&data)
        .into_iter()
        .filter(|i| net::normalize_title(&i.title).contains(&needle))
        .collect()
}

fn episode(v: &Value) -> Option<(String, EpisodeItem)> {
    let url = v["links"]["target"]["href"].as_str()?;
    if !url.strip_prefix(PAGES)?.contains("/item/") || v["isChildContent"] == true {
        return None;
    }
    Some((
        v["broadcastedOn"].as_str()?.into(),
        EpisodeItem {
            title: v["shortTitle"].as_str()?.into(),
            url: url.into(),
            season: 1,
            episode: 0,
        },
    ))
}

fn streams(widget: &Value) -> Option<StreamResult> {
    if ["geoblocked", "blockedByLoginOnly", "blockedByFsk"]
        .iter()
        .any(|key| widget[*key] == true)
    {
        return None;
    }
    let mut videos: Vec<_> = widget["mediaCollection"]["embedded"]["streams"]
        .as_array()?
        .iter()
        .filter_map(|s| s["media"].as_array())
        .flatten()
        .filter_map(|m| {
            let url = m["url"].as_str()?;
            if m["mimeType"] != "video/mp4"
                || !url.starts_with("https://")
                || m["audios"][0]["kind"] != "standard"
            {
                return None;
            }
            let height = m["maxVResolutionPx"].as_u64()?;
            Some((
                height,
                StreamVariant {
                    label: format!("ARD {height}p"),
                    quality: format!("{height}p"),
                    stream_url: url.into(),
                    referer: REFERER.into(),
                    ..Default::default()
                },
            ))
        })
        .collect();
    videos.sort_by_key(|(height, _)| std::cmp::Reverse(*height));
    build_result(videos.into_iter().map(|(_, v)| v).collect())
}

#[async_trait::async_trait]
impl MediaProvider for ArdDoku {
    fn id(&self) -> &'static str {
        "arddoku"
    }
    fn name(&self) -> &'static str {
        "ARD Doku"
    }
    fn priority(&self) -> u8 {
        96
    }
    fn supports_series(&self) -> bool {
        true
    }
    async fn search(&self, query: &str) -> Vec<MediaItem> {
        find(query).await
    }
    async fn get_popular(&self) -> Vec<MediaItem> {
        let (mut items, earth) = tokio::join!(find("Doku"), find("Erde"));
        items.extend(earth);
        let mut seen = HashSet::new();
        items.retain(|i| seen.insert(i.url.clone()));
        items
    }
    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        url.strip_prefix(ASSET)?;
        let mut result = None;
        let mut episodes = Vec::new();
        let mut seen = HashSet::new();
        for page in 0..40u64 {
            let data = fetch(&format!(
                "{url}?pageNumber={page}&pageSize=100&embedded=true"
            ))
            .await?;
            let teasers = data["teasers"].as_array()?;
            if page == 0 {
                let show = &teasers.first()?["show"];
                let mut card = item(
                    data["title"].as_str()?,
                    url,
                    show["images"]["16x9"]["src"].as_str().unwrap_or_default(),
                );
                card.description = show["synopsis"].as_str().map(str::to_owned);
                result = Some(card);
            }
            let count = episodes.len();
            episodes.extend(
                teasers
                    .iter()
                    .filter_map(episode)
                    .filter(|(_, e)| seen.insert(e.url.clone())),
            );
            let p = &data["pagination"];
            if episodes.len() == count
                || (page + 1) * p["pageSize"].as_u64()? >= p["totalElements"].as_u64()?
            {
                break;
            }
        }
        let mut card = result?;
        episodes.sort_by(|a, b| a.0.cmp(&b.0));
        for (i, (_, mut e)) in episodes.into_iter().enumerate() {
            e.episode = i as u32 + 1;
            card.episodes.push(e);
        }
        (!card.episodes.is_empty()).then_some(card)
    }
    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        if !url.strip_prefix(PAGES)?.contains("/item/") {
            return None;
        }
        fetch(url).await?["widgets"]
            .as_array()?
            .iter()
            .find_map(streams)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn archive() {
        let data: Value = serde_json::from_str(include_str!("arddoku_fixture.json")).unwrap();
        assert_eq!(parse_cards(&data)[0].title, "Erlebnis Erde");
        assert!(episode(&data["teaser"]).is_some());
        assert!(streams(&data["widget"])
            .unwrap()
            .stream_url
            .contains(".mp4"));
        assert!(streams(&Value::Null).is_none());
    }
    #[tokio::test]
    #[ignore]
    async fn live_arddoku_flow() {
        assert!(!ArdDoku.get_popular().await.is_empty());
        for title in ["Erlebnis Erde", "Weltspiegel Doku"] {
            let items = ArdDoku.search(title).await;
            let card = items.iter().find(|i| i.title == title).unwrap();
            let detail = ArdDoku.get_details(&card.url).await.unwrap();
            let ep = detail.episodes.last().unwrap();
            let stream = ArdDoku.extract_stream(&ep.url).await.unwrap();
            let response = net::client()
                .get(&stream.stream_url)
                .header("Referer", REFERER)
                .header("Range", "bytes=0-31")
                .send()
                .await
                .unwrap();
            assert_eq!(response.status(), 206);
            assert_eq!(&response.bytes().await.unwrap()[4..8], b"ftyp");
            println!(
                "{title}: {} episodes, {}",
                detail.episodes.len(),
                stream.stream_url
            );
        }
    }
}
