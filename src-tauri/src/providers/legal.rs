//! Public-domain & legal video archive provider: NASA Images and Video Library.
//!
//! Uses only the official, keyless NASA Images & Video API:
//! - search/listing: `https://images-api.nasa.gov/search?media_type=video&q=...`
//! - stream assets:  `https://images-api.nasa.gov/asset/{nasa_id}` (direct MP4 + VTT/SRT)

use std::time::Duration;

use serde_json::Value;
use url::Url;

use crate::models::{MediaItem, MediaType, StreamResult, StreamVariant, SubtitleTrack};
use crate::net;
use crate::net::ProviderRequest;
use crate::providers::common::{build_result, enc};
use crate::providers::trait_def::MediaProvider;

pub struct LegalArchiveProvider;

const API_BASE: &str = "https://images-api.nasa.gov";
const WEB_BASE: &str = "https://images.nasa.gov";
const NAME: &str = "NASA & Belgesel";
const REFERER: &str = "https://images.nasa.gov/";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(12);

async fn get_json(url: &str) -> Option<Value> {
    let res = net::client()
        .get(url)
        .header("Referer", REFERER)
        .timeout(REQUEST_TIMEOUT)
        .send_site()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    res.json::<Value>()
        .await
        .inspect_err(crate::net::record_error)
        .ok()
}

fn ensure_https(url: &str) -> String {
    let trimmed = url.trim();
    if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        trimmed.to_string()
    }
}

/// Extracts the `nasa_id` from `https://images.nasa.gov/details/{id}` or
/// `https://images-api.nasa.gov/asset/{id}`.
pub fn parse_nasa_id(raw_url: &str) -> Option<String> {
    let parsed = Url::parse(raw_url).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    if !host.ends_with("nasa.gov") {
        return None;
    }
    let mut segs = parsed.path_segments()?.filter(|s| !s.is_empty());
    let first = segs.next()?;
    if !matches!(first, "details" | "asset" | "video") {
        return None;
    }
    let raw_id = segs.next()?;
    let decoded = urlencoding::decode(raw_id)
        .map(|c| c.into_owned())
        .unwrap_or_else(|_| raw_id.to_string());
    (!decoded.trim().is_empty()).then_some(decoded)
}

fn item_from_collection_entry(entry: &Value) -> Option<MediaItem> {
    let data = entry["data"].as_array()?.first()?;
    if data["media_type"].as_str().unwrap_or("video") != "video" {
        return None;
    }
    let nasa_id = data["nasa_id"].as_str()?.trim();
    if nasa_id.is_empty() {
        return None;
    }
    let raw_title = data["title"].as_str().unwrap_or(nasa_id);
    let title = net::clean_title(raw_title);
    let year = data["date_created"].as_str().and_then(net::extract_year);
    let description = data["description"]
        .as_str()
        .or_else(|| data["description_508"].as_str())
        .map(|s| {
            net::decode_entities(s)
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
        })
        .filter(|s| !s.is_empty());

    let poster = entry["links"]
        .as_array()
        .and_then(|links| {
            links
                .iter()
                .find(|l| {
                    l["rel"].as_str() == Some("preview") || l["render"].as_str() == Some("image")
                })
                .and_then(|l| l["href"].as_str())
        })
        .map(ensure_https)
        .unwrap_or_default();

    Some(MediaItem {
        title: if title.is_empty() {
            nasa_id.to_string()
        } else {
            title
        },
        url: format!("{WEB_BASE}/details/{}", enc(nasa_id)),
        poster,
        year,
        description,
        media_type: MediaType::Movie,
        provider_id: "nasa".into(),
        provider_name: NAME.into(),
        ..Default::default()
    })
}

/// Parses a NASA Images & Video `/search` JSON response into `MediaItem` cards.
pub fn parse_search(json: &Value) -> Vec<MediaItem> {
    json["collection"]["items"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(item_from_collection_entry)
                .collect()
        })
        .unwrap_or_default()
}

fn mp4_rank_and_label(url: &str) -> (u8, &'static str, &'static str) {
    let lower = url.to_ascii_lowercase();
    if lower.contains("~orig.") || lower.contains("1080") {
        (0, "1080p", "NASA MP4 (Orig)")
    } else if lower.contains("~large.") || lower.contains("720") {
        (1, "720p", "NASA MP4 (Large)")
    } else if lower.contains("~medium.") || lower.contains("480") {
        (2, "480p", "NASA MP4 (Medium)")
    } else if lower.contains("~mobile.") || lower.contains("360") {
        (3, "360p", "NASA MP4 (Mobile)")
    } else {
        (2, "HD", "NASA MP4")
    }
}

/// Parses a NASA `/asset/{nasa_id}` manifest into direct MP4 stream variants
/// and any accompanying `.vtt` / `.srt` caption files.
pub fn parse_asset_manifest(json: &Value) -> Option<StreamResult> {
    let items = json["collection"]["items"].as_array()?;
    let mut mp4s: Vec<(u8, &'static str, &'static str, String)> = Vec::new();
    let mut subs: Vec<SubtitleTrack> = Vec::new();

    for entry in items {
        let Some(raw_href) = entry["href"].as_str() else {
            continue;
        };
        let href = ensure_https(raw_href);
        let lower = href.to_ascii_lowercase();
        let path_part = lower.split('?').next().unwrap_or(&lower);
        if path_part.ends_with(".mp4") {
            // Skip preview/thumbnail clips if a full video exists.
            if path_part.contains("preview") {
                continue;
            }
            let (rank, quality, label) = mp4_rank_and_label(&href);
            if !mp4s.iter().any(|(_, _, _, u)| u == &href) {
                mp4s.push((rank, quality, label, href));
            }
        } else if path_part.ends_with(".vtt") || path_part.ends_with(".srt") {
            subs.push(SubtitleTrack {
                file: href,
                label: "İngilizce".into(),
                language: "en".into(),
                default: false,
            });
        }
    }

    mp4s.sort_by_key(|(rank, _, _, _)| *rank);
    let subtitles = net::normalize_subtitles(subs);

    let variants: Vec<StreamVariant> = mp4s
        .into_iter()
        .take(5)
        .map(|(_, quality, label, stream_url)| StreamVariant {
            label: label.into(),
            stream_url,
            referer: REFERER.into(),
            quality: quality.into(),
            is_hls: false,
            subtitles: subtitles.clone(),
        })
        .collect();

    build_result(variants)
}

#[async_trait::async_trait]
impl MediaProvider for LegalArchiveProvider {
    fn id(&self) -> &'static str {
        "nasa"
    }

    fn name(&self) -> &'static str {
        NAME
    }

    fn priority(&self) -> u8 {
        5
    }

    fn supports_series(&self) -> bool {
        false
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let q = query.trim();
        if q.is_empty() {
            return Vec::new();
        }
        let url = format!(
            "{API_BASE}/search?media_type=video&q={}&page_size=24",
            enc(q)
        );
        get_json(&url)
            .await
            .map(|j| parse_search(&j))
            .unwrap_or_default()
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let url = format!(
            "{API_BASE}/search?media_type=video&q={}&page_size=20",
            enc("documentary")
        );
        get_json(&url)
            .await
            .map(|j| parse_search(&j))
            .unwrap_or_default()
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let id = parse_nasa_id(url)?;
        let api_url = format!("{API_BASE}/search?nasa_id={}&media_type=video", enc(&id));
        let json = get_json(&api_url).await?;
        parse_search(&json).into_iter().next()
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let id = parse_nasa_id(url)?;
        let api_url = format!("{API_BASE}/asset/{}", enc(&id));
        let json = get_json(&api_url).await?;
        parse_asset_manifest(&json)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_nasa_id_from_urls() {
        assert_eq!(
            parse_nasa_id("https://images.nasa.gov/details/GSFC_20171208_Archive_e000393"),
            Some("GSFC_20171208_Archive_e000393".to_string())
        );
        assert_eq!(
            parse_nasa_id("https://images-api.nasa.gov/asset/NHQ_2019_0311_Go%20Forward"),
            Some("NHQ_2019_0311_Go Forward".to_string())
        );
        assert_eq!(parse_nasa_id("https://example.com/details/abc"), None);
    }

    #[test]
    fn parses_search_response() {
        let payload = json!({
            "collection": {
                "items": [
                    {
                        "data": [{
                            "nasa_id": "JPL-20210218-M2020-0001",
                            "title": "Perseverance Mars Rover Landing",
                            "description": "Official NASA documentary footage of Mars landing.",
                            "date_created": "2021-02-18T20:55:00Z",
                            "media_type": "video"
                        }],
                        "links": [{
                            "href": "http://images-assets.nasa.gov/video/JPL-20210218-M2020-0001/thumb.jpg",
                            "rel": "preview",
                            "render": "image"
                        }]
                    }
                ]
            }
        });
        let items = parse_search(&payload);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "Perseverance Mars Rover Landing");
        assert_eq!(items[0].year.as_deref(), Some("2021"));
        assert_eq!(
            items[0].url,
            "https://images.nasa.gov/details/JPL-20210218-M2020-0001"
        );
        assert_eq!(
            items[0].poster,
            "https://images-assets.nasa.gov/video/JPL-20210218-M2020-0001/thumb.jpg"
        );
        assert_eq!(items[0].media_type, MediaType::Movie);
    }

    #[test]
    fn parses_asset_manifest_and_ranks_mp4() {
        let manifest = json!({
            "collection": {
                "items": [
                    { "href": "http://images-assets.nasa.gov/video/test/test~mobile.mp4" },
                    { "href": "http://images-assets.nasa.gov/video/test/test~orig.mp4" },
                    { "href": "https://images-assets.nasa.gov/video/test/test~medium.mp4" },
                    { "href": "https://images-assets.nasa.gov/video/test/test.vtt" },
                    { "href": "https://images-assets.nasa.gov/video/test/test~thumb.jpg" }
                ]
            }
        });
        let res = parse_asset_manifest(&manifest).unwrap();
        assert!(!res.is_hls);
        assert_eq!(
            res.stream_url,
            "https://images-assets.nasa.gov/video/test/test~orig.mp4"
        );
        assert_eq!(res.quality, "1080p");
        assert_eq!(res.sources.len(), 3);
        assert_eq!(res.subtitles.len(), 1);
        assert_eq!(
            res.subtitles[0].file,
            "https://images-assets.nasa.gov/video/test/test.vtt"
        );
    }
}
