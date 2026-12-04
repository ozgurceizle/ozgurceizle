//! Official YouTube channels of rights holders that publish full films and series for free
//! (production companies, TRT's archive).
//!
//! Only public endpoints are used. Each channel has two lists: its most watched videos and its
//! latest long videos (YouTube's own `UULP…` and `UULF…` playlists, which leave Shorts out).
//! - without a key: the Atom feed of each list (`/feeds/videos.xml`), 15 videos each;
//! - with a YouTube Data API v3 key (entered in settings, or `YOUTUBE_API_KEY` at build time):
//!   `playlistItems` on the same lists, several pages deep.
//!
//! Nothing is extracted or downloaded: `extract_stream` returns nothing and the app plays the
//! video in YouTube's own embedded player.

use std::collections::HashSet;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use futures::future::{join, join_all};
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;
use url::Url;

use crate::models::{MediaItem, MediaType, StreamResult};
use crate::net;
use crate::providers::trait_def::MediaProvider;

pub struct YoutubeProvider;

const NAME: &str = "YouTube (resmî kanallar)";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(8);
const CACHE_TTL: Duration = Duration::from_secs(30 * 60);
/// Data API pages read per channel for the latest videos (50 videos each).
const API_PAGES: usize = 6;
const POPULAR_LIST: &str = "UULP";
const LATEST_LIST: &str = "UULF";
const SUMMARY_CHARS: usize = 400;

/// Channel id and display name.
const CHANNELS: &[(&str, &str)] = &[
    ("UCUALYmnkEmx8vlxIbpr2gmw", "Arzu Film"),
    ("UCUX_iQoFXw2nYzIuuYdeWhg", "Erler Film"),
    ("UChD4Ze8tFI2uC-furyH-3wg", "Full Yeşilçam Filmleri"),
    ("UCcpY8WNM1xHPb8t2rjjZmwg", "Avşar Film"),
    ("UCUd3o920A_ijCRaTRRg8LSg", "Türk Filmleri"),
    ("UCQkPrgNhhdOJR3OzTdWd5lQ", "TRT Arşiv"),
    ("UCUX4LSFpNfeTxRC3smQfELw", "Unutulmayan Diziler"),
];

static ENTRY_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)<entry>(.*?)</entry>").unwrap());
static VIDEO_ID_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"<yt:videoId>([A-Za-z0-9_-]{6,20})</yt:videoId>").unwrap());
static TITLE_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)<title>(.*?)</title>").unwrap());
static DESCRIPTION_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?s)<media:description>(.*?)</media:description>").unwrap());

type Cache = Mutex<Option<(Instant, Vec<MediaItem>)>>;
static CACHE: Lazy<Cache> = Lazy::new(|| Mutex::new(None));

/// Key the user entered in settings; empty means the built-in one (if any).
static USER_KEY: Lazy<Mutex<String>> = Lazy::new(|| Mutex::new(String::new()));

/// Sets the Data API key entered in settings and forgets the cached list.
pub fn set_api_key(key: &str) {
    if let Ok(mut guard) = USER_KEY.lock() {
        *guard = key.trim().to_string();
    }
    if let Ok(mut guard) = CACHE.lock() {
        *guard = None;
    }
}

fn api_key() -> String {
    let user = USER_KEY
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_default();
    if user.is_empty() {
        option_env!("YOUTUBE_API_KEY")
            .unwrap_or("")
            .trim()
            .to_string()
    } else {
        user
    }
}

fn one_line(raw: &str) -> String {
    net::decode_entities(raw)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Lowercases and drops Turkish diacritics, so a search for "sener sen" finds "ŞENER ŞEN".
fn fold(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            'İ' | 'I' | 'ı' => 'i',
            'Ş' | 'ş' => 's',
            'Ğ' | 'ğ' => 'g',
            'Ü' | 'ü' => 'u',
            'Ö' | 'ö' => 'o',
            'Ç' | 'ç' => 'c',
            other => other.to_ascii_lowercase(),
        })
        .collect()
}

/// Shorts, trailers and removed videos are not something to sit down and watch.
fn is_skipped(title: &str) -> bool {
    let folded = fold(title);
    folded.contains("#short")
        || folded.contains("fragman")
        || folded == "private video"
        || folded == "deleted video"
}

pub fn watch_url(id: &str) -> String {
    format!("https://www.youtube.com/watch?v={id}")
}

/// The video id of a `youtube.com/watch?v=…` address.
pub fn video_id(raw_url: &str) -> Option<String> {
    let parsed = Url::parse(raw_url).ok()?;
    if !net::is_youtube_url(raw_url) {
        return None;
    }
    parsed
        .query_pairs()
        .find(|(name, _)| name == "v")
        .map(|(_, value)| value.into_owned())
        .filter(|id| !id.is_empty())
}

fn video_item(
    id: &str,
    raw_title: &str,
    raw_description: &str,
    channel: &str,
) -> Option<MediaItem> {
    let title = one_line(raw_title);
    if id.is_empty() || title.is_empty() || is_skipped(&title) {
        return None;
    }
    let summary: String = one_line(raw_description)
        .chars()
        .take(SUMMARY_CHARS)
        .collect();
    let description = if summary.is_empty() {
        format!("{channel} · YouTube")
    } else {
        format!("{channel} · YouTube — {summary}")
    };
    Some(MediaItem {
        title,
        url: watch_url(id),
        poster: format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg"),
        description: Some(description),
        media_type: MediaType::Movie,
        provider_id: "youtube".into(),
        provider_name: NAME.into(),
        ..Default::default()
    })
}

/// Parses a channel's Atom feed.
pub fn parse_feed(xml: &str, channel: &str) -> Vec<MediaItem> {
    ENTRY_RE
        .captures_iter(xml)
        .filter_map(|entry| {
            let body = entry.get(1)?.as_str();
            let id = VIDEO_ID_RE.captures(body)?.get(1)?.as_str();
            let title = TITLE_RE.captures(body)?.get(1)?.as_str();
            let description = DESCRIPTION_RE
                .captures(body)
                .and_then(|found| found.get(1))
                .map_or("", |found| found.as_str());
            video_item(id, title, description, channel)
        })
        .collect()
}

/// Parses a Data API `playlistItems` response.
pub fn parse_playlist(json: &Value, channel: &str) -> Vec<MediaItem> {
    json["items"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|entry| {
                    let snippet = &entry["snippet"];
                    let id = snippet["resourceId"]["videoId"].as_str()?;
                    let title = snippet["title"].as_str()?;
                    let description = snippet["description"].as_str().unwrap_or("");
                    video_item(id, title, description, channel)
                })
                .collect()
        })
        .unwrap_or_default()
}

async fn get_text(url: &str) -> Option<String> {
    let res = net::client()
        .get(url)
        .timeout(REQUEST_TIMEOUT)
        .send()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    res.text().await.ok()
}

async fn api_videos(playlist: &str, channel: &str, key: &str, pages: usize) -> Vec<MediaItem> {
    let mut out = Vec::new();
    let mut page = String::new();
    for _ in 0..pages {
        let mut url = format!(
            "https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&maxResults=50&playlistId={playlist}&key={key}"
        );
        if !page.is_empty() {
            url.push_str("&pageToken=");
            url.push_str(&page);
        }
        let Some(text) = get_text(&url).await else {
            break;
        };
        let Ok(json) = serde_json::from_str::<Value>(&text) else {
            break;
        };
        out.extend(parse_playlist(&json, channel));
        match json["nextPageToken"].as_str() {
            Some(next) if !next.is_empty() => page = next.to_string(),
            _ => break,
        }
    }
    out
}

async fn feed_videos(playlist: &str, channel: &str) -> Vec<MediaItem> {
    let url = format!("https://www.youtube.com/feeds/videos.xml?playlist_id={playlist}");
    get_text(&url)
        .await
        .map(|xml| parse_feed(&xml, channel))
        .unwrap_or_default()
}

/// Most watched first, then the latest; a video in both lists appears once.
fn merge_lists(popular: Vec<MediaItem>, latest: Vec<MediaItem>) -> Vec<MediaItem> {
    let mut seen = HashSet::new();
    popular
        .into_iter()
        .chain(latest)
        .filter(|item| seen.insert(item.url.clone()))
        .collect()
}

async fn channel_videos(channel_id: &str, channel: &str) -> Vec<MediaItem> {
    // A channel's lists carry the channel's id with another prefix in place of "UC".
    let Some(rest) = channel_id.strip_prefix("UC") else {
        return Vec::new();
    };
    let popular_list = format!("{POPULAR_LIST}{rest}");
    let latest_list = format!("{LATEST_LIST}{rest}");
    let key = api_key();
    if !key.is_empty() {
        let (popular, latest) = join(
            api_videos(&popular_list, channel, &key, 1),
            api_videos(&latest_list, channel, &key, API_PAGES),
        )
        .await;
        let items = merge_lists(popular, latest);
        if !items.is_empty() {
            return items;
        }
    }
    let (popular, latest) = join(
        feed_videos(&popular_list, channel),
        feed_videos(&latest_list, channel),
    )
    .await;
    merge_lists(popular, latest)
}

fn cached() -> Option<Vec<MediaItem>> {
    let guard = CACHE.lock().ok()?;
    let (at, items) = guard.as_ref()?;
    (at.elapsed() < CACHE_TTL).then(|| items.clone())
}

/// Takes one video from each channel in turn, so no single channel fills the front of the list.
fn interleave(lists: &[Vec<MediaItem>]) -> Vec<MediaItem> {
    let longest = lists.iter().map(Vec::len).max().unwrap_or(0);
    let mut out = Vec::new();
    for index in 0..longest {
        out.extend(lists.iter().filter_map(|list| list.get(index).cloned()));
    }
    out
}

async fn all_videos() -> Vec<MediaItem> {
    if let Some(items) = cached() {
        return items;
    }
    let lists = join_all(CHANNELS.iter().map(|(id, name)| channel_videos(id, name))).await;
    let out = interleave(&lists);
    if !out.is_empty() {
        if let Ok(mut guard) = CACHE.lock() {
            *guard = Some((Instant::now(), out.clone()));
        }
    }
    out
}

fn matches(item: &MediaItem, words: &[String]) -> bool {
    let haystack = fold(&item.title);
    words.iter().all(|word| haystack.contains(word.as_str()))
}

#[async_trait::async_trait]
impl MediaProvider for YoutubeProvider {
    fn id(&self) -> &'static str {
        "youtube"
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
        let words: Vec<String> = fold(query).split_whitespace().map(String::from).collect();
        if words.is_empty() {
            return Vec::new();
        }
        all_videos()
            .await
            .into_iter()
            .filter(|item| matches(item, &words))
            .collect()
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        all_videos().await
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let id = video_id(url)?;
        all_videos()
            .await
            .into_iter()
            .find(|item| video_id(&item.url).as_deref() == Some(id.as_str()))
    }

    /// Played in YouTube's own embedded player; there is no stream to hand out.
    async fn extract_stream(&self, _url: &str) -> Option<StreamResult> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const FEED: &str = r#"<feed>
 <title>Unutulmayan Diziler</title>
 <entry>
  <yt:videoId>cE0RrzvxJPc</yt:videoId>
  <title>AKASYA DURAĞI 108. BÖLÜM | 4K</title>
  <media:group>
   <media:title>AKASYA DURAĞI 108. BÖLÜM | 4K</media:title>
   <media:description>Akasya Durağı 108. Bölüm Özeti

Ünlü film yıldızı İstanbul&#39;a gelmiştir.</media:description>
  </media:group>
 </entry>
 <entry>
  <yt:videoId>AAAAAAAAAAA</yt:videoId>
  <title>Komik an #shorts</title>
 </entry>
 <entry>
  <yt:videoId>BBBBBBBBBBB</yt:videoId>
  <title>Yeni Film | FRAGMAN</title>
 </entry>
</feed>"#;

    #[test]
    fn parses_feed_and_skips_shorts_and_trailers() {
        let items = parse_feed(FEED, "Unutulmayan Diziler");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "AKASYA DURAĞI 108. BÖLÜM | 4K");
        assert_eq!(items[0].url, "https://www.youtube.com/watch?v=cE0RrzvxJPc");
        assert_eq!(
            items[0].poster,
            "https://i.ytimg.com/vi/cE0RrzvxJPc/hqdefault.jpg"
        );
        assert_eq!(items[0].provider_id, "youtube");
        assert_eq!(
            items[0].description.as_deref(),
            Some("Unutulmayan Diziler · YouTube — Akasya Durağı 108. Bölüm Özeti Ünlü film yıldızı İstanbul'a gelmiştir.")
        );
    }

    #[test]
    fn parses_playlist_response() {
        let payload = json!({
            "nextPageToken": "abc",
            "items": [
                {"snippet": {"title": "Tosun Paşa", "description": "", "resourceId": {"videoId": "CCCCCCCCCCC"}}},
                {"snippet": {"title": "Private video", "resourceId": {"videoId": "DDDDDDDDDDD"}}}
            ]
        });
        let items = parse_playlist(&payload, "Arzu Film");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "Tosun Paşa");
        assert_eq!(items[0].description.as_deref(), Some("Arzu Film · YouTube"));
    }

    #[test]
    fn reads_video_id_only_from_youtube() {
        assert_eq!(
            video_id("https://www.youtube.com/watch?v=cE0RrzvxJPc&t=10"),
            Some("cE0RrzvxJPc".to_string())
        );
        assert_eq!(video_id("https://example.com/watch?v=cE0RrzvxJPc"), None);
        assert_eq!(video_id("https://www.youtube.com/watch"), None);
    }

    #[test]
    fn search_ignores_case_and_diacritics() {
        let items = parse_feed(FEED, "Unutulmayan Diziler");
        let words = |query: &str| -> Vec<String> {
            fold(query).split_whitespace().map(String::from).collect()
        };
        assert!(matches(&items[0], &words("akasya duragi")));
        assert!(!matches(&items[0], &words("akasya 109")));
    }

    #[test]
    fn merges_popular_and_latest_without_repeats() {
        let list = |ids: &[&str]| -> Vec<MediaItem> {
            ids.iter()
                .filter_map(|id| video_item(id, id, "", "A"))
                .collect()
        };
        let titles: Vec<String> = merge_lists(list(&["p1", "x"]), list(&["x", "n1"]))
            .into_iter()
            .map(|item| item.title)
            .collect();
        assert_eq!(titles, ["p1", "x", "n1"]);
    }

    #[test]
    fn interleaves_channels() {
        let a = parse_playlist(
            &json!({"items": [
                {"snippet": {"title": "A1", "resourceId": {"videoId": "a1"}}},
                {"snippet": {"title": "A2", "resourceId": {"videoId": "a2"}}}
            ]}),
            "A",
        );
        let b = parse_playlist(
            &json!({"items": [{"snippet": {"title": "B1", "resourceId": {"videoId": "b1"}}}]}),
            "B",
        );
        let titles: Vec<String> = interleave(&[a, b]).into_iter().map(|i| i.title).collect();
        assert_eq!(titles, ["A1", "B1", "A2"]);
    }
}
