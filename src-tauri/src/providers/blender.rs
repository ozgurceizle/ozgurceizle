use super::{common::build_result, trait_def::MediaProvider};
use crate::{
    models::{MediaItem, MediaType, StreamResult, StreamVariant},
    net::{self, ProviderRequest},
};
use serde_json::Value;
use std::time::Duration;

pub struct BlenderProvider;
const BASE: &str = "https://video.blender.org";
const CHANNEL: &str = "blender_open_movies";
const NAME: &str = "Blender Open Movies";

async fn api(path: &str) -> Option<Value> {
    net::client()
        .get(format!("{BASE}/api/v1/{path}"))
        .timeout(Duration::from_secs(12))
        .send_site()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()
}
fn valid_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}
fn movie(v: &Value) -> Option<MediaItem> {
    let id = v["uuid"].as_str()?;
    let title = v["name"].as_str()?.trim();
    let lower = title.to_lowercase();
    if !valid_id(id)
        || v["channel"]["name"] != CHANNEL
        || title.is_empty()
        || ["making of", "teaser", "trailer"]
            .iter()
            .any(|s| lower.contains(s))
    {
        return None;
    }
    // previewPath 850x480, thumbnailPath 280x157.
    let image = v["previewPath"]
        .as_str()
        .or_else(|| v["thumbnailPath"].as_str())
        .filter(|p| p.starts_with('/'))?;
    Some(MediaItem {
        url: format!("{BASE}/videos/watch/{id}"),
        title: title.into(),
        poster: format!("{BASE}{image}"),
        // publishedAt siteye yükleme tarihidir (2008 filmi için 2018); yıl sayılmaz.
        year: v["originallyPublishedAt"]
            .as_str()
            .and_then(|d| d.get(..4))
            .and_then(net::extract_year),
        description: v["description"].as_str().map(str::to_owned),
        media_type: MediaType::Movie,
        provider_name: NAME.into(),
        ..Default::default()
    })
}
async fn video(url: &str) -> Option<Value> {
    let id = url.strip_prefix(&format!("{BASE}/videos/watch/"))?;
    if !valid_id(id) {
        return None;
    }
    let v = api(&format!("videos/{id}")).await?;
    (v["uuid"] == id && v["channel"]["name"] == CHANNEL).then_some(v)
}
fn streams(v: &Value) -> Option<StreamResult> {
    build_result(
        v["files"]
            .as_array()?
            .iter()
            .filter_map(|f| {
                let url = f["fileUrl"].as_str()?;
                if !url.starts_with("https://video.blender.org/") || !url.ends_with(".mp4") {
                    return None;
                }
                let quality = f["resolution"]["label"].as_str()?;
                Some(StreamVariant {
                    label: quality.into(),
                    quality: quality.into(),
                    stream_url: url.into(),
                    referer: format!("{BASE}/"),
                    is_hls: false,
                    subtitles: vec![],
                })
            })
            .collect(),
    )
}
/// Sorgunun her kelimesi başlıkta geçmeli ("sintel blender", "big buck").
fn matches(title: &str, query: &str) -> bool {
    let title = net::normalize_title(title);
    query.split(' ').all(|word| title.contains(word))
}
#[async_trait::async_trait]
impl MediaProvider for BlenderProvider {
    fn id(&self) -> &'static str {
        "blender"
    }
    fn name(&self) -> &'static str {
        NAME
    }
    fn priority(&self) -> u8 {
        94
    }
    fn supports_series(&self) -> bool {
        false
    }
    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let q = net::normalize_title(query);
        if q.is_empty() {
            return vec![];
        }
        self.get_popular()
            .await
            .into_iter()
            .filter(|m| matches(&m.title, &q))
            .collect()
    }
    async fn get_popular(&self) -> Vec<MediaItem> {
        // The entire Open Movies channel fits in a single PeerTube page.
        let Some(v) = api(&format!(
            "video-channels/{CHANNEL}/videos?count=50&sort=-views"
        ))
        .await
        else {
            return vec![];
        };
        v["data"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(movie)
            .collect()
    }
    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        movie(&video(url).await?)
    }
    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        streams(&video(url).await?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn spring() {
        let mut v: Value = serde_json::from_str(include_str!("blender_spring.json")).unwrap();
        assert_eq!(movie(&v).unwrap().title, "Spring - Blender Open Movie");
        assert!(streams(&v).unwrap().stream_url.ends_with("-804.mp4"));
        assert!(movie(&v)
            .unwrap()
            .poster
            .ends_with("/thumbnails/3d95fb3d-c866-42c8-9db1-fe82f48ccb95.jpg"));
        assert_eq!(movie(&v).unwrap().year, None);
        v["files"] = Value::Null;
        v["name"] = "Making Of Spring".into();
        assert!(movie(&v).is_none() && streams(&v).is_none());
    }
    /// Canlı liste kaydı: büyük görsel ayrı bir dosyadır, yıl özgün yayın tarihinden.
    #[test]
    fn preview_image_year_and_search() {
        let v: Value = serde_json::json!({
            "uuid": "bd0084a5-1d26-4816-ab5e-1bad9e2fb990",
            "name": "WING IT! - Blender Open Movie",
            "channel": {"name": "blender_open_movies"},
            "thumbnailPath": "/lazy-static/thumbnails/9b7c0a11-0000-4000-84bc-4dcd30c05749.jpg",
            "previewPath": "/lazy-static/thumbnails/87971309-dcb1-4583-b4f5-f4521dad2fc8.jpg",
            "publishedAt": "2026-06-01T08:00:00.000Z",
            "originallyPublishedAt": "2023-09-12T10:00:26.000Z"
        });
        let m = movie(&v).unwrap();
        assert_eq!(
            m.poster,
            "https://video.blender.org/lazy-static/thumbnails/87971309-dcb1-4583-b4f5-f4521dad2fc8.jpg"
        );
        assert_eq!(m.year.as_deref(), Some("2023"));
        let q = |s: &str| net::normalize_title(s);
        assert!(matches(&m.title, &q("wing it")));
        assert!(matches(&m.title, &q("Blender Wing")));
        assert!(!matches(&m.title, &q("wing sintel")));
    }
    #[tokio::test]
    #[ignore]
    async fn live_movies() {
        let p = BlenderProvider;
        let all = p.get_popular().await;
        assert!(all.len() >= 15, "film az: {}", all.len());
        assert!(all.iter().all(|m| m.poster.starts_with("https://")));
        assert!(all.iter().any(|m| m.year.is_some()));
        assert!(!p.search("sintel blender").await.is_empty());
        for title in ["Spring", "Sintel"] {
            let m = p.search(title).await.into_iter().next().unwrap();
            assert!(p.get_details(&m.url).await.unwrap().title.contains(title));
            let s = p.extract_stream(&m.url).await.unwrap();
            let res = net::client()
                .get(s.stream_url)
                .header("Referer", s.referer)
                .header("Range", "bytes=0-31")
                .timeout(Duration::from_secs(15))
                .send_site()
                .await
                .unwrap();
            assert_eq!(res.status().as_u16(), 206);
            assert_eq!(&res.bytes().await.unwrap()[4..8], b"ftyp");
        }
    }
}
