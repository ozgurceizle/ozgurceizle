//! Public-domain & legal video archive provider: NASA Images and Video Library.
//!
//! Uses only the official, keyless NASA Images & Video API:
//! - search/listing: `https://images-api.nasa.gov/search?media_type=video&q=...`
//! - stream assets:  `https://images-api.nasa.gov/asset/{nasa_id}` (direct MP4 + VTT/SRT)
//! - en çok izlenenler: `https://images-assets.nasa.gov/popular.json` (sitenin ana sayfası)
//! - kaynak çözünürlüğü: `https://images-assets.nasa.gov/video/{nasa_id}/metadata.json`

use std::collections::HashSet;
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
const ASSET_BASE: &str = "https://images-assets.nasa.gov";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(12);
/// Kaynak çözünürlüğü yalnız etiket içindir; akışı bekletmemeli.
const METADATA_TIMEOUT: Duration = Duration::from_secs(5);

async fn get_json(url: &str) -> Option<Value> {
    get_json_within(url, REQUEST_TIMEOUT).await
}

async fn get_json_within(url: &str, timeout: Duration) -> Option<Value> {
    let res = net::client()
        .get(url)
        .header("Referer", REFERER)
        .timeout(timeout)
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

/// https'e çevirir ve boşluk gibi karakterleri yüzde kodlar (NASA kimliklerinde
/// boşluk olur: `…/video/Planetary Defenders Full Documentary/…`).
fn asset_url(url: &str) -> String {
    let https = ensure_https(url);
    Url::parse(&https).map(String::from).unwrap_or(https)
}

/// Dosya adı gibi başlıkları ("Apollo_11_Intro_720p") okunur yapar.
fn readable_title(raw: &str) -> String {
    let raw = raw.trim();
    if raw.contains('_') && !raw.contains(char::is_whitespace) {
        raw.replace('_', " ")
    } else {
        raw.to_string()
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
    let title = net::clean_title(&readable_title(raw_title));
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

    // En geniş görsel (~large 800px); sıra kayıttan kayda değişir.
    let poster = entry["links"]
        .as_array()
        .and_then(|links| {
            links
                .iter()
                .filter(|l| {
                    l["rel"].as_str() == Some("preview") || l["render"].as_str() == Some("image")
                })
                .max_by_key(|l| l["width"].as_u64().unwrap_or(0))
                .and_then(|l| l["href"].as_str())
        })
        .map(asset_url)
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

/// `(sıra, kalite, etiket)`; dosya adındaki `~boyut` ekine göre. Ölçülen
/// kodlamalar: large 1080p (~5 Mb/s), medium 720p, small 360p, mobile 180p.
/// Kaynak daha küçükse hepsi kaynağın yüksekliğinde kalır. `~orig` yüklenen
/// ham dosyadır (20–80 Mb/s, onlarca GB olabilir): listede sonda durur.
fn mp4_variant(path_lower: &str, source_height: Option<u32>) -> Option<(u8, String, String)> {
    let name = path_lower.rsplit('/').next().unwrap_or(path_lower);
    let size = name
        .strip_suffix(".mp4")
        .and_then(|stem| stem.rsplit_once('~'))
        .map(|(_, size)| size);
    let (rank, nominal, tag) = match size {
        Some("large") => (0, 1080, "Large"),
        Some("medium") => (1, 720, "Medium"),
        Some("small") => (2, 360, "Small"),
        Some("mobile") => (3, 180, "Mobile"),
        Some("orig") => {
            return Some(match source_height {
                Some(h) => (5, format!("{h}p"), format!("NASA {h}p (Orijinal)")),
                None => (5, "Orijinal".into(), "NASA Orijinal".into()),
            })
        }
        // Tam uzunlukta ama 270p önizleme kopyası.
        Some("preview") => return None,
        _ => return Some((4, "MP4".into(), "NASA MP4".into())),
    };
    let height = source_height.map_or(nominal, |h| h.min(nominal));
    Some((
        rank,
        format!("{height}p"),
        format!("NASA {height}p ({tag})"),
    ))
}

/// Kaynak videonun yüksekliği (`metadata.json`: `QuickTime:ImageHeight` vb.).
pub fn parse_source_height(metadata: &Value) -> Option<u32> {
    let map = metadata.as_object()?;
    map.iter()
        .filter(|(key, _)| key.ends_with(":ImageHeight") || key.ends_with(":SourceImageHeight"))
        .find_map(|(_, v)| {
            v.as_u64()
                .or_else(|| v.as_str()?.trim().parse().ok())
                .and_then(|h| u32::try_from(h).ok())
                .filter(|h| (100..=8640).contains(h))
        })
}

/// Parses a NASA `/asset/{nasa_id}` manifest into direct MP4 stream variants
/// and any accompanying `.vtt` / `.srt` caption files.
pub fn parse_asset_manifest(json: &Value, source_height: Option<u32>) -> Option<StreamResult> {
    let items = json["collection"]["items"].as_array()?;
    let mut mp4s: Vec<(u8, String, String, String)> = Vec::new();
    let mut subs: Vec<SubtitleTrack> = Vec::new();

    for entry in items {
        let Some(raw_href) = entry["href"].as_str() else {
            continue;
        };
        let href = asset_url(raw_href);
        let lower = href.to_ascii_lowercase();
        let path_part = lower.split('?').next().unwrap_or(&lower);
        if path_part.ends_with(".mp4") {
            let Some((rank, quality, label)) = mp4_variant(path_part, source_height) else {
                continue;
            };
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
            label,
            stream_url,
            referer: REFERER.into(),
            quality,
            is_hls: false,
            subtitles: subtitles.clone(),
        })
        .collect();

    build_result(variants)
}

/// Belgeseller önce, ardından sitenin en çok izlenen videoları; fragman yok.
fn merge_popular(docs: Vec<MediaItem>, popular: Vec<MediaItem>) -> Vec<MediaItem> {
    let mut seen = HashSet::new();
    docs.into_iter()
        .chain(popular)
        .filter(|item| !item.title.to_lowercase().contains("trailer"))
        .filter(|item| seen.insert(item.url.clone()))
        .collect()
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
        let docs_url = format!(
            "{API_BASE}/search?media_type=video&q={}&page_size=20",
            enc("documentary")
        );
        let popular_url = format!("{ASSET_BASE}/popular.json");
        let (docs, popular) = tokio::join!(get_json(&docs_url), get_json(&popular_url));
        merge_popular(
            docs.map(|j| parse_search(&j)).unwrap_or_default(),
            popular.map(|j| parse_search(&j)).unwrap_or_default(),
        )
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
        let metadata_url = format!("{ASSET_BASE}/video/{}/metadata.json", enc(&id));
        let (json, metadata) = tokio::join!(
            get_json(&api_url),
            get_json_within(&metadata_url, METADATA_TIMEOUT)
        );
        let source_height = metadata.as_ref().and_then(parse_source_height);
        parse_asset_manifest(&json?, source_height)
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
        let res = parse_asset_manifest(&manifest, None).unwrap();
        assert!(!res.is_hls);
        // Ham dosya sonda; ilk sırada oynatılabilir en iyi kodlama.
        assert_eq!(
            res.stream_url,
            "https://images-assets.nasa.gov/video/test/test~medium.mp4"
        );
        assert_eq!(res.quality, "720p");
        assert_eq!(res.sources.len(), 3);
        assert_eq!(res.sources[1].quality, "180p");
        assert_eq!(res.sources[2].label, "NASA Orijinal");
        assert_eq!(res.subtitles.len(), 1);
        assert_eq!(
            res.subtitles[0].file,
            "https://images-assets.nasa.gov/video/test/test.vtt"
        );
    }

    /// Canlı `asset/SecretsofArctic_1080` ve `asset/Planetary Defenders Full
    /// Documentary` yanıtlarının biçimi: addaki "1080" kaliteyi belirlemez,
    /// boşluklar kodlanır, önizleme atılır.
    #[test]
    fn labels_follow_size_suffix_and_source_height() {
        let hrefs = |id: &str| -> Value {
            let items: Vec<Value> = [
                "~orig.mp4",
                ".srt",
                "~large.mp4",
                "~medium.mp4",
                "~mobile.mp4",
                "~preview.mp4",
                "~small.mp4",
                "~orig.mp4",
            ]
            .iter()
            .map(|s| json!({"href": format!("http://images-assets.nasa.gov/video/{id}/{id}{s}")}))
            .collect();
            json!({"collection": {"items": items}})
        };
        let res = parse_asset_manifest(&hrefs("SecretsofArctic_1080"), Some(1080)).unwrap();
        let got: Vec<(&str, &str)> = res
            .sources
            .iter()
            .map(|v| {
                (
                    v.quality.as_str(),
                    v.stream_url.rsplit('~').next().unwrap_or(""),
                )
            })
            .collect();
        assert_eq!(
            got,
            [
                ("1080p", "large.mp4"),
                ("720p", "medium.mp4"),
                ("360p", "small.mp4"),
                ("180p", "mobile.mp4"),
                ("1080p", "orig.mp4"),
            ]
        );
        assert_eq!(res.sources[0].label, "NASA 1080p (Large)");
        assert_eq!(res.sources[4].label, "NASA 1080p (Orijinal)");

        // 720p kaynak: large de 720p kalır; 4K kaynak yalnız ham dosyada 2160p.
        let sd = parse_asset_manifest(&hrefs("x"), Some(720)).unwrap();
        assert_eq!(sd.quality, "720p");
        assert_eq!(sd.sources[0].label, "NASA 720p (Large)");
        let uhd = parse_asset_manifest(&hrefs("Planetary Defenders Full Documentary"), Some(2160))
            .unwrap();
        assert_eq!(uhd.quality, "1080p");
        assert_eq!(uhd.sources[4].quality, "2160p");
        assert_eq!(
            uhd.stream_url,
            "https://images-assets.nasa.gov/video/Planetary%20Defenders%20Full%20Documentary/Planetary%20Defenders%20Full%20Documentary~large.mp4"
        );
        assert_eq!(
            uhd.subtitles[0].file,
            "https://images-assets.nasa.gov/video/Planetary%20Defenders%20Full%20Documentary/Planetary%20Defenders%20Full%20Documentary.srt"
        );
    }

    #[test]
    fn reads_source_height() {
        let md = json!({"File:FileSize": "41 GiB", "QuickTime:ImageHeight": 2160, "QuickTime:ImageWidth": 3840});
        assert_eq!(parse_source_height(&md), Some(2160));
        assert_eq!(
            parse_source_height(&json!({"XMP:ImageHeight": "720"})),
            Some(720)
        );
        assert_eq!(parse_source_height(&json!({"File:FileSize": "1 MB"})), None);
        assert_eq!(parse_source_height(&json!([])), None);
    }

    #[test]
    fn poster_is_widest_image_and_title_is_readable() {
        let payload = json!({"collection": {"items": [{
            "data": [{"nasa_id": "Apollo 11 Intro", "title": "Apollo_11_Intro_720p", "media_type": "video"}],
            "links": [
                {"href": "https://images-assets.nasa.gov/video/Apollo 11 Intro/a~medium.jpg", "rel": "alternate", "render": "image", "width": 400},
                {"href": "https://images-assets.nasa.gov/video/Apollo 11 Intro/a~thumb.jpg", "rel": "preview", "render": "image", "width": 300},
                {"href": "https://images-assets.nasa.gov/video/Apollo 11 Intro/a~large.jpg", "rel": "alternate", "render": "image", "width": 800},
                {"href": "https://images-assets.nasa.gov/video/Apollo 11 Intro/a.srt", "rel": "captions"}
            ]
        }]}});
        let items = parse_search(&payload);
        assert_eq!(items[0].title, "Apollo 11 Intro 720p");
        assert_eq!(
            items[0].poster,
            "https://images-assets.nasa.gov/video/Apollo%2011%20Intro/a~large.jpg"
        );
        assert_eq!(
            items[0].url,
            "https://images.nasa.gov/details/Apollo%2011%20Intro"
        );
    }

    #[test]
    fn popular_keeps_documentaries_first_without_trailers_or_repeats() {
        let item = |id: &str, title: &str| MediaItem {
            title: title.into(),
            url: format!("{WEB_BASE}/details/{id}"),
            ..Default::default()
        };
        let merged = merge_popular(
            vec![
                item("a", "Mars Documentary"),
                item("t", "Official NASA Trailer"),
            ],
            vec![item("b", "Earth Views"), item("a", "Mars Documentary")],
        );
        let titles: Vec<&str> = merged.iter().map(|i| i.title.as_str()).collect();
        assert_eq!(titles, ["Mars Documentary", "Earth Views"]);
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_nasa() {
        let p = LegalArchiveProvider;
        let started = std::time::Instant::now();
        let popular = p.get_popular().await;
        println!("popüler: {} ({:?})", popular.len(), started.elapsed());
        assert!(popular.len() >= 20, "popüler az: {}", popular.len());
        let with_poster = popular
            .iter()
            .filter(|i| i.poster.starts_with("https://"))
            .count();
        assert_eq!(with_poster, popular.len());

        let found = p.search("apollo 11").await;
        println!("arama: {}", found.len());
        assert!(found
            .iter()
            .any(|i| i.title.to_lowercase().contains("apollo 11")));

        for id in [
            "Planetary Defenders Full Documentary",
            "SecretsofArctic_1080",
        ] {
            let url = format!("{WEB_BASE}/details/{}", enc(id));
            let detail = p.get_details(&url).await.expect("detay yok");
            assert!(detail.year.is_some() && detail.description.is_some());
            let started = std::time::Instant::now();
            let stream = p.extract_stream(&url).await.expect("akış yok");
            println!("{id}: {:?}", started.elapsed());
            for v in &stream.sources {
                println!("  {} | {} | {}", v.label, v.quality, v.stream_url);
            }
            assert_eq!(stream.quality, "1080p");
            assert!(stream.stream_url.ends_with("~large.mp4"));
            assert!(!stream.subtitles.is_empty());
            let res = net::client()
                .get(&stream.stream_url)
                .header("Referer", &stream.referer)
                .header("Range", "bytes=0-31")
                .timeout(Duration::from_secs(15))
                .send_site()
                .await
                .expect("akış isteği");
            assert_eq!(res.status().as_u16(), 206);
            let head = res.bytes().await.expect("akış gövdesi");
            assert_eq!(head.get(4..8), Some(b"ftyp".as_slice()));
        }
    }
}
