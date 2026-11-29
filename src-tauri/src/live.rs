//! Canlı TV: iptv-org'un herkese açık Türkçe kanal listesi (M3U).
//!
//! Liste yalnızca herkese açık yayınların bağlantılarını toplar; yine de
//! içinde ücretli kanalların izinsiz aktarımları da bulunabiliyor. Burada
//! yalnızca açık (şifresiz) yayın yapan kanallar kalsın diye bilinen ücretli
//! markalar elenir.

use std::time::{Duration, Instant};

use futures::stream::{self, StreamExt};
use once_cell::sync::Lazy;
use serde::Serialize;
use tokio::sync::Mutex;

use crate::net;

const PLAYLIST_URL: &str = "https://iptv-org.github.io/iptv/languages/tur.m3u";
const CACHE_TTL: Duration = Duration::from_secs(60 * 60);
/// Yayın denetimi: kanal başına süre ve aynı anda kaç kanal.
const CHECK_TIMEOUT: Duration = Duration::from_secs(7);
const CHECK_CONCURRENCY: usize = 24;

/// Ücretli / şifreli yayın yapan markalar (küçük harfle, ad içinde aranır).
const PAY_BRANDS: &[&str] = &[
    "bein",
    "s sport",
    "eurosport",
    "disney",
    "cartoon network",
    "nickelodeon",
    "babytv",
    "babyfirst",
    "national geographic",
    "viasat",
    "fx (",
    "moviesmart",
    "love nature",
    "stingray",
    "automoto",
    "chasse & peche",
    "science & vie",
    "persiana",
    "tod ",
    "tivibu",
    "digiturk",
    "d-smart",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveChannel {
    pub id: String,
    pub name: String,
    pub logo: String,
    /// Türkçe kategori adı ("Haber", "Spor", …).
    pub group: String,
    pub quality: String,
    pub url: String,
    /// `#EXTVLCOPT:http-referrer`, bazı yayınlar bunu ister (vekil ekler).
    #[serde(skip)]
    pub referer: String,
    /// Kaynak listesinde "[Not 24/7]": her saat yayında olmayabilir.
    pub is_part_time: bool,
    /// "[Geo-blocked]": yalnızca Türkiye'den açılır.
    pub is_geo_blocked: bool,
}

static CACHE: Lazy<Mutex<Option<(Instant, Vec<LiveChannel>)>>> = Lazy::new(|| Mutex::new(None));

pub async fn channels(force_refresh: bool) -> Result<Vec<LiveChannel>, String> {
    let mut cache = CACHE.lock().await;
    if !force_refresh {
        if let Some((at, list)) = cache.as_ref() {
            if at.elapsed() < CACHE_TTL {
                return Ok(list.clone());
            }
        }
    }
    let resp = net::client()
        .get(PLAYLIST_URL)
        .send()
        .await
        .map_err(|e| format!("kanal listesi alınamadı: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("kanal listesi alınamadı: HTTP {}", resp.status()));
    }
    let text = resp.text().await.map_err(|e| e.to_string())?;
    let parsed = parse(&text);
    let total = parsed.len();
    // Only channels that actually answer with a playable HLS list are kept.
    let list: Vec<LiveChannel> = stream::iter(parsed)
        .map(|c| async move { if is_playing(&c).await { Some(c) } else { None } })
        .buffered(CHECK_CONCURRENCY)
        .filter_map(|c| async move { c })
        .collect()
        .await;
    eprintln!("canlı tv: {total} kanaldan {} tanesi yayında", list.len());
    *cache = Some((Instant::now(), list.clone()));
    Ok(list)
}

async fn fetch_text(url: &str, referer: &str) -> Option<(reqwest::Url, String)> {
    let mut req = net::client().get(url).timeout(CHECK_TIMEOUT);
    if !referer.is_empty() {
        req = req.header(reqwest::header::REFERER, referer);
    }
    let resp = req.send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let final_url = resp.url().clone();
    Some((final_url, resp.text().await.ok()?))
}

/// The master list answers, its first variant answers and that variant lists
/// at least one segment, and the newest segment downloads.
async fn is_playing(channel: &LiveChannel) -> bool {
    let check = async {
        let (base, body) = fetch_text(&channel.url, &channel.referer).await?;
        if !body.contains("#EXTM3U") {
            return None;
        }
        let first = body.lines().map(str::trim).find(|l| !l.is_empty() && !l.starts_with('#'))?;
        let mut target = base.join(first).ok()?;
        if body.contains("#EXT-X-STREAM-INF") {
            let (base2, body2) = fetch_text(target.as_str(), &channel.referer).await?;
            let last = body2.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')).last()?;
            target = base2.join(last).ok()?;
        }
        let mut req = net::client().get(target).timeout(CHECK_TIMEOUT);
        if !channel.referer.is_empty() {
            req = req.header(reqwest::header::REFERER, channel.referer.as_str());
        }
        let resp = req.send().await.ok()?;
        resp.status().is_success().then_some(())
    };
    tokio::time::timeout(CHECK_TIMEOUT * 3, check).await.ok().flatten().is_some()
}

fn attr(line: &str, name: &str) -> String {
    let key = format!("{name}=\"");
    line.find(&key)
        .and_then(|start| {
            let rest = &line[start + key.len()..];
            rest.find('"').map(|end| rest[..end].to_string())
        })
        .unwrap_or_default()
}

fn group_label(raw: &str) -> &'static str {
    let first = raw.split(';').next().unwrap_or("").trim().to_lowercase();
    match first.as_str() {
        "news" => "Haber",
        "sports" => "Spor",
        "kids" | "animation" => "Çocuk",
        "music" => "Müzik",
        "documentary" | "outdoor" | "science" => "Belgesel",
        "religious" => "Dini",
        "business" => "Ekonomi",
        "movies" | "series" | "entertainment" => "Film ve dizi",
        "education" => "Eğitim",
        "legislative" => "Meclis",
        _ => "Genel",
    }
}

/// `#EXTINF:-1 tvg-id=".." tvg-logo=".." group-title="News",TRT Haber (720p) [Not 24/7]`
/// followed by optional `#EXTVLCOPT` lines and then the stream URL.
pub fn parse(text: &str) -> Vec<LiveChannel> {
    let mut out: Vec<LiveChannel> = Vec::new();
    let mut pending: Option<(String, String, String, String)> = None;
    let mut referer = String::new();
    for line in text.lines().map(str::trim) {
        if let Some(value) = line.strip_prefix("#EXTVLCOPT:http-referrer=") {
            referer = value.trim().to_string();
        } else if line.starts_with("#EXTINF") {
            referer.clear();
            let title = line.rsplit_once(',').map(|(_, t)| t.trim()).unwrap_or("");
            pending = Some((
                attr(line, "tvg-id"),
                attr(line, "tvg-logo"),
                attr(line, "group-title"),
                title.to_string(),
            ));
        } else if line.is_empty() || line.starts_with('#') {
            continue;
        } else if let Some((id, logo, group, title)) = pending.take() {
            let lower = title.to_lowercase();
            if PAY_BRANDS.iter().any(|b| lower.contains(b)) {
                continue;
            }
            let is_part_time = title.contains("[Not 24/7]");
            let is_geo_blocked = title.contains("[Geo-blocked]");
            // "TRT 1 (1440p) [Not 24/7]" → name "TRT 1", quality "1440p".
            let mut name = title.split(" [").next().unwrap_or(&title).trim().to_string();
            let mut quality = String::new();
            if let Some(open) = name.rfind(" (") {
                let inner = name[open + 2..].trim_end_matches(')');
                if inner.ends_with('p') && inner[..inner.len() - 1].chars().all(|c| c.is_ascii_digit()) {
                    quality = inner.to_string();
                    name.truncate(open);
                }
            }
            let name = name.replace(" (Turkiye)", "").trim().to_string();
            if out.iter().any(|c| c.url == line || (c.name == name && c.group == group_label(&group))) {
                continue;
            }
            out.push(LiveChannel {
                id: if id.is_empty() { name.clone() } else { id },
                name,
                logo,
                group: group_label(&group).to_string(),
                quality,
                url: line.to_string(),
                referer: std::mem::take(&mut referer),
                is_part_time,
                is_geo_blocked,
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_filters() {
        let text = "#EXTM3U\n\
#EXTINF:-1 tvg-id=\"TRT1.tr@HD\" tvg-logo=\"https://x/trt1.png\" group-title=\"Undefined\",TRT 1 (1440p)\n\
https://tv-trt1.medya.trt.com.tr/master.m3u8\n\
#EXTINF:-1 tvg-id=\"beIN.tr\" group-title=\"Sports\",beIN Sports 1 Turk (1080p)\n\
https://example.com/bein.m3u8\n\
#EXTINF:-1 tvg-id=\"Haber.tr\" group-title=\"News\",Haber Global (720p) [Not 24/7]\n\
#EXTVLCOPT:http-referrer=https://example.com/\n\
https://example.com/haber.m3u8\n\
#EXTINF:-1 tvg-id=\"ATV.tr\" group-title=\"General\",ATV (Turkiye) (1080p)\n\
https://example.com/atv.m3u8\n";
        let list = parse(text);
        let names: Vec<&str> = list.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["TRT 1", "Haber Global", "ATV"]);
        assert_eq!(list[0].quality, "1440p");
        assert_eq!(list[0].group, "Genel");
        assert!(list[1].is_part_time);
        assert_eq!(list[1].group, "Haber");
        assert_eq!(list[1].referer, "https://example.com/");
    }
}
