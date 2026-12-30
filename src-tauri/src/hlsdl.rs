//! HLS download engine for offline downloads.
//!
//! * `options()` reads a master playlist: qualities, audio renditions (dubs)
//!   and subtitle renditions, so the user can choose before downloading.
//! * `fetch_track()` downloads a media playlist's segments in order with a few
//!   in flight at once, retries each segment with back-off, and decrypts
//!   AES-128 segments (`#EXT-X-KEY`) on the way. A dropped connection (VPN
//!   switched off, Wi-Fi gone) is waited out for a few minutes, and how far the
//!   file got is kept in a `.resume` file beside it, so "Devam et" continues
//!   from the last written segment instead of starting over.
//! * `fetch_subtitle()` saves a subtitle as WebVTT, joining segmented
//!   (`.m3u8`) WebVTT renditions into one file.

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use bytes::Bytes;
use cbc::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
use futures::StreamExt;
use reqwest::header::{ORIGIN, REFERER};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use url::Url;

use crate::net;
use crate::sites::SendSite;
use crate::util::{read_capped, unless_cancelled};

type Aes128CbcDec = cbc::Decryptor<aes::Aes128>;

/// Segments downloaded in parallel (written in order). Films are split into
/// hundreds or thousands of segments, so per-request latency, not bandwidth,
/// sets the speed. Measured on a JetFilm film (944 segments, 285 MB, gigabit):
/// 4 → 22.6 MB/s, 16 → 51.1 MB/s, 32 → 62.8 MB/s. 24 keeps most of the gain
/// without hammering the host (retries with back-off handle a 429).
pub const PARALLEL: usize = 24;
const RETRIES: u32 = 5;
/// Çalma listesi ve altyazı metindir; adresi .m3u8 olan bir video belleğe alınmasın.
const MAX_TEXT_BYTES: usize = 16 * 1024 * 1024;
/// Bağlantı hatasında (istek gitmedi, gövde yarıda kaldı, 5xx / 429) bu kadar
/// beklenir: VPN kapatılıp açılırken ya da ağ değişirken indirme düşmez.
const WAIT_FOR_NETWORK: Duration = Duration::from_secs(5 * 60);

/* --------------------------------------------------------------- types */

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VariantOption {
    pub url: String,
    pub label: String,
    pub height: Option<u32>,
    pub bandwidth: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackOption {
    pub url: String,
    pub name: String,
    pub language: String,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadOptions {
    /// "hls" or "file" (a direct MP4: nothing to choose).
    pub kind: String,
    pub variants: Vec<VariantOption>,
    pub audio: Vec<TrackOption>,
    pub subtitles: Vec<TrackOption>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackChoice {
    pub url: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub language: String,
}

/// What the user picked in the download dialog. Empty = best quality, the
/// stream's own audio, no extra subtitles.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadChoice {
    #[serde(default)]
    pub variant_url: Option<String>,
    /// Label of the chosen quality ("1080p"), shown in İndirilenler.
    #[serde(default)]
    pub quality: Option<String>,
    #[serde(default)]
    pub audio: Vec<TrackChoice>,
    #[serde(default)]
    pub subtitles: Vec<TrackChoice>,
}

/* ------------------------------------------------------------- parsing */

/// `KEY=value` / `KEY="value, with comma"` from an attribute list.
fn attr(list: &str, key: &str) -> Option<String> {
    let mut rest = list;
    while !rest.is_empty() {
        let (name, after) = rest.split_once('=')?;
        let name = name.trim().trim_start_matches(',').trim();
        let (value, next) = if let Some(quoted) = after.strip_prefix('"') {
            let end = quoted.find('"')?;
            (&quoted[..end], quoted[end + 1..].trim_start_matches(','))
        } else {
            match after.find(',') {
                Some(i) => (&after[..i], &after[i + 1..]),
                None => (after, ""),
            }
        };
        if name.eq_ignore_ascii_case(key) {
            return Some(value.trim().to_string());
        }
        rest = next;
    }
    None
}

/// Track names like "audio_2" / "subs_0" say nothing; use the language then.
pub fn track_name(name: &str, language: &str) -> String {
    let generic = name.is_empty()
        || name
            .trim_start_matches(|c: char| {
                c.is_ascii_alphabetic() || c == '_' || c == '-' || c == ' '
            })
            .chars()
            .all(|c| c.is_ascii_digit())
            && ["audio", "subs", "sub", "track", "stream", "aud", "a", "s"]
                .iter()
                .any(|p| name.to_ascii_lowercase().starts_with(p));
    if !generic {
        return name.to_string();
    }
    let lang = language.to_ascii_lowercase();
    let named = match lang.split('-').next().unwrap_or("") {
        "tr" | "tur" => "Türkçe",
        "en" | "eng" => "İngilizce",
        "de" | "deu" | "ger" => "Almanca",
        "fr" | "fra" | "fre" => "Fransızca",
        "es" | "spa" => "İspanyolca",
        "it" | "ita" => "İtalyanca",
        "ja" | "jpn" => "Japonca",
        "ko" | "kor" => "Korece",
        "ar" | "ara" => "Arapça",
        "ru" | "rus" => "Rusça",
        "" => {
            return if name.is_empty() {
                "Bilinmeyen dil".into()
            } else {
                name.to_string()
            }
        }
        other => return other.to_uppercase(),
    };
    named.to_string()
}

pub fn parse_options(master: &str, base: &Url) -> DownloadOptions {
    let mut variants = Vec::new();
    let mut audio = Vec::new();
    let mut subtitles = Vec::new();
    let mut pending: Option<(u64, Option<u32>)> = None;
    for raw in master.lines() {
        let line = raw.trim();
        if let Some(list) = line.strip_prefix("#EXT-X-STREAM-INF:") {
            let bw = attr(list, "BANDWIDTH")
                .and_then(|v| v.parse().ok())
                .unwrap_or(0);
            let height = attr(list, "RESOLUTION")
                .and_then(|r| r.split('x').nth(1).and_then(|h| h.parse().ok()));
            pending = Some((bw, height));
        } else if let Some(list) = line.strip_prefix("#EXT-X-MEDIA:") {
            let Some(uri) = attr(list, "URI").and_then(|u| base.join(&u).ok()) else {
                continue;
            };
            let language = attr(list, "LANGUAGE").unwrap_or_default();
            let opt = TrackOption {
                url: uri.to_string(),
                name: track_name(&attr(list, "NAME").unwrap_or_default(), &language),
                language,
                is_default: attr(list, "DEFAULT").is_some_and(|d| d.eq_ignore_ascii_case("YES")),
            };
            match attr(list, "TYPE")
                .unwrap_or_default()
                .to_ascii_uppercase()
                .as_str()
            {
                "AUDIO" if !audio.iter().any(|a: &TrackOption| a.url == opt.url) => audio.push(opt),
                "SUBTITLES" if !subtitles.iter().any(|s: &TrackOption| s.url == opt.url) => {
                    subtitles.push(opt)
                }
                _ => {}
            }
        } else if !line.is_empty() && !line.starts_with('#') {
            if let (Some((bandwidth, height)), Ok(url)) = (pending.take(), base.join(line)) {
                let label = match height {
                    Some(h) => format!("{h}p"),
                    None => format!("{} kbps", bandwidth / 1000),
                };
                variants.push(VariantOption {
                    url: url.to_string(),
                    label,
                    height,
                    bandwidth,
                });
            }
        }
    }
    variants.sort_by_key(|v| std::cmp::Reverse(v.bandwidth));
    variants.dedup_by(|a, b| a.label == b.label);
    DownloadOptions {
        kind: "hls".into(),
        variants,
        audio,
        subtitles,
    }
}

#[derive(Debug, Clone)]
pub struct Segment {
    pub url: Url,
    pub key: Option<(Url, Option<[u8; 16]>)>,
    pub seq: u64,
}

#[derive(Debug, Default)]
pub struct MediaPlaylist {
    pub init: Option<Url>,
    pub segments: Vec<Segment>,
    /// SAMPLE-AES / DRM: cannot be saved as a playable file.
    pub unsupported_key: bool,
}

impl MediaPlaylist {
    /// fMP4 segments (concatenate to a playable MP4) rather than TS.
    pub fn is_fmp4(&self) -> bool {
        self.init.is_some()
            || self.segments.first().is_some_and(|s| {
                let p = s.url.path().to_ascii_lowercase();
                p.ends_with(".m4s") || p.ends_with(".mp4") || p.ends_with(".m4a")
            })
    }
}

fn parse_iv(hex: &str) -> Option<[u8; 16]> {
    let h = hex.trim().trim_start_matches("0x").trim_start_matches("0X");
    let bytes = (0..h.len())
        .step_by(2)
        .filter_map(|i| u8::from_str_radix(h.get(i..i + 2)?, 16).ok())
        .collect::<Vec<_>>();
    let mut iv = [0u8; 16];
    if bytes.is_empty() || bytes.len() > 16 {
        return None;
    }
    iv[16 - bytes.len()..].copy_from_slice(&bytes);
    Some(iv)
}

pub fn parse_media_playlist(text: &str, base: &Url) -> MediaPlaylist {
    let mut pl = MediaPlaylist::default();
    let mut seq: u64 = 0;
    let mut key: Option<(Url, Option<[u8; 16]>)> = None;
    for raw in text.lines() {
        let line = raw.trim();
        if let Some(v) = line.strip_prefix("#EXT-X-MEDIA-SEQUENCE:") {
            seq = v.trim().parse().unwrap_or(0);
        } else if let Some(list) = line.strip_prefix("#EXT-X-KEY:") {
            match attr(list, "METHOD")
                .unwrap_or_default()
                .to_ascii_uppercase()
                .as_str()
            {
                "NONE" => key = None,
                "AES-128" => {
                    key = attr(list, "URI")
                        .and_then(|u| base.join(&u).ok())
                        .map(|u| (u, attr(list, "IV").and_then(|iv| parse_iv(&iv))));
                }
                _ => {
                    pl.unsupported_key = true;
                    key = None;
                }
            }
        } else if let Some(list) = line.strip_prefix("#EXT-X-MAP:") {
            pl.init = attr(list, "URI").and_then(|u| base.join(&u).ok());
        } else if !line.is_empty() && !line.starts_with('#') {
            if let Ok(url) = base.join(line) {
                pl.segments.push(Segment {
                    url,
                    key: key.clone(),
                    seq,
                });
            }
            seq += 1;
        }
    }
    pl
}

/* ----------------------------------------------------------- transport */

fn request(url: &Url, referer: &str) -> reqwest::RequestBuilder {
    // Limit silence, not the whole transfer: with PARALLEL segments sharing a
    // home connection one segment can take well over 30 s, and a total timeout
    // would retry it forever and never write a byte.
    let mut req = net::stream_client().get(url.clone());
    if !referer.is_empty() {
        req = req.header(REFERER, referer);
        if let Ok(r) = Url::parse(referer) {
            req = req.header(ORIGIN, r.origin().ascii_serialization());
        }
    }
    req
}

/// GET with retries and exponential back-off; 404 / 410 fail at once.
/// Connection errors, 5xx and 429 keep retrying for up to `WAIT_FOR_NETWORK`
/// (the network may be coming back); other answers (403 …) give up after
/// `RETRIES` tries, since waiting will not change them.
pub async fn get_bytes(url: &Url, referer: &str, cancelled: &AtomicBool) -> Result<Bytes, String> {
    get_limited(url, referer, cancelled, usize::MAX).await
}

async fn get_limited(
    url: &Url,
    referer: &str,
    cancelled: &AtomicBool,
    max: usize,
) -> Result<Bytes, String> {
    // İptal, susan sunucuyu ya da deneme arasındaki beklemeyi de hemen keser.
    unless_cancelled(cancelled, get_with_retries(url, referer, max))
        .await
        .unwrap_or_else(|| Err("iptal edildi".into()))
}

async fn get_with_retries(url: &Url, referer: &str, max: usize) -> Result<Bytes, String> {
    let mut last;
    let mut hard_failures = 0u32;
    let mut first_failure: Option<Instant> = None;
    let mut attempt = 0u32;
    loop {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(400 * (1 << attempt.min(4)))).await;
        }
        attempt += 1;
        let transient = match request(url, referer).send_site().await {
            Ok(resp) if resp.status().is_success() => match read_capped(resp, max).await {
                Ok(Some(b)) => return Ok(b.into()),
                Ok(None) => return Err("yanıt beklenenden çok büyük".into()),
                Err(e) => {
                    last = format!("okunamadı: {e}");
                    true
                }
            },
            Ok(resp) if matches!(resp.status().as_u16(), 404 | 410) => {
                return Err(format!("HTTP {}", resp.status()));
            }
            Ok(resp) => {
                last = format!("HTTP {}", resp.status());
                resp.status().is_server_error() || resp.status().as_u16() == 429
            }
            Err(e) => {
                last = e.to_string();
                true
            }
        };
        if transient {
            let since = *first_failure.get_or_insert_with(Instant::now);
            if since.elapsed() > WAIT_FOR_NETWORK {
                return Err(format!("bağlantı geri gelmedi: {last}"));
            }
        } else {
            hard_failures += 1;
            if hard_failures >= RETRIES {
                return Err(format!("{RETRIES} denemede alınamadı: {last}"));
            }
        }
    }
}

pub async fn get_text(url: &Url, referer: &str, cancelled: &AtomicBool) -> Result<String, String> {
    let bytes = get_limited(url, referer, cancelled, MAX_TEXT_BYTES).await?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Master or media playlist → media playlist of the chosen (or best) quality.
pub async fn resolve_media(
    url: &Url,
    referer: &str,
    variant: Option<&str>,
    cancelled: &AtomicBool,
) -> Result<(Url, MediaPlaylist), String> {
    let mut current = url.clone();
    let mut text = get_text(&current, referer, cancelled).await?;
    for _ in 0..3 {
        if !text.contains("#EXT-X-STREAM-INF") {
            break;
        }
        let opts = parse_options(&text, &current);
        let next = variant
            .and_then(|v| Url::parse(v).ok())
            .filter(|v| opts.variants.iter().any(|o| o.url == v.as_str()))
            .or_else(|| opts.variants.first().and_then(|o| Url::parse(&o.url).ok()))
            .ok_or("HLS kalitesi bulunamadı")?;
        text = get_text(&next, referer, cancelled).await?;
        current = next;
    }
    if !text
        .trim_start_matches('\u{feff}')
        .trim_start()
        .starts_with("#EXTM3U")
    {
        return Err("geçerli bir HLS listesi değil".into());
    }
    Ok((current.clone(), parse_media_playlist(&text, &current)))
}

/* ------------------------------------------------------------ download */

/// Shared progress counters across all tracks of one download.
#[derive(Default)]
pub struct Progress {
    pub done: AtomicU64,
    pub bytes: AtomicU64,
}

fn decrypt(data: &[u8], key: &[u8; 16], iv: [u8; 16]) -> Result<Vec<u8>, String> {
    let mut buf = data.to_vec();
    let dec = Aes128CbcDec::new_from_slices(key, &iv).map_err(|e| e.to_string())?;
    let plain = dec
        .decrypt_padded_mut::<Pkcs7>(&mut buf)
        .map_err(|_| "şifre çözülemedi".to_string())?;
    Ok(plain.to_vec())
}

/// Downloads every segment of `pl` into `out` (in order). `max_bytes`: stop
/// when the file would grow past it (storage limit).
pub async fn fetch_track(
    pl: &MediaPlaylist,
    referer: &str,
    out: &Path,
    progress: &Progress,
    max_bytes: Option<u64>,
    cancelled: &AtomicBool,
) -> Result<(), String> {
    fetch_track_with(pl, referer, out, progress, max_bytes, cancelled, PARALLEL).await
}

/// `fetch_track` with an explicit number of segments in flight.
pub async fn fetch_track_with(
    pl: &MediaPlaylist,
    referer: &str,
    out: &Path,
    progress: &Progress,
    max_bytes: Option<u64>,
    cancelled: &AtomicBool,
    parallel: usize,
) -> Result<(), String> {
    if pl.unsupported_key {
        return Err("bu yayın DRM / SAMPLE-AES ile korunuyor, indirilemez".into());
    }
    // Keys first (usually a single one for the whole playlist).
    let mut keys: HashMap<Url, [u8; 16]> = HashMap::new();
    for seg in &pl.segments {
        if let Some((uri, _)) = &seg.key {
            if !keys.contains_key(uri) {
                let k = get_bytes(uri, referer, cancelled).await?;
                let arr: [u8; 16] = k
                    .as_ref()
                    .try_into()
                    .map_err(|_| "şifre anahtarı geçersiz".to_string())?;
                keys.insert(uri.clone(), arr);
            }
        }
    }
    let keys = Arc::new(keys);

    // Önceki denemeden kalan dosya: yazılan parçalar korunur, kalanlardan devam edilir.
    let resume_path = resume_file(out);
    let total = pl.segments.len();
    let resumed = read_resume(&resume_path, total, out).await;
    let (mut file, skip, mut written) = match resumed {
        Some((segments, bytes)) => {
            let file = tokio::fs::OpenOptions::new()
                .write(true)
                .open(out)
                .await
                .map_err(|e| format!("dosya açılamadı: {e}"))?;
            // Yarım yazılmış son parça kesilir; dosya kaydedilen noktadan sürer.
            file.set_len(bytes)
                .await
                .map_err(|e| format!("dosya hazırlanamadı: {e}"))?;
            let mut file = file;
            tokio::io::AsyncSeekExt::seek(&mut file, std::io::SeekFrom::End(0))
                .await
                .map_err(|e| format!("dosya hazırlanamadı: {e}"))?;
            progress.done.fetch_add(segments as u64, Ordering::Relaxed);
            progress.bytes.fetch_add(bytes, Ordering::Relaxed);
            (file, segments, bytes)
        }
        None => {
            let mut file = tokio::fs::File::create(out)
                .await
                .map_err(|e| format!("dosya oluşturulamadı: {e}"))?;
            let mut written = 0u64;
            if let Some(init) = &pl.init {
                let b = get_bytes(init, referer, cancelled).await?;
                file.write_all(&b)
                    .await
                    .map_err(|e| format!("diske yazılamadı: {e}"))?;
                written = b.len() as u64;
            }
            (file, 0, written)
        }
    };
    let mut segments_written = skip;
    // `max_bytes` is what is still free; bytes already on disk are counted in it.
    let written_before = written;
    let mut stream = futures::stream::iter(pl.segments.iter().skip(skip).cloned())
        .map(|seg| {
            let keys = Arc::clone(&keys);
            async move {
                let data = get_bytes(&seg.url, referer, cancelled).await?;
                // Count on arrival, not when written in order: one slow segment
                // would otherwise hide the ones finished behind it and make the
                // speed / time left look several times worse than it is.
                progress.done.fetch_add(1, Ordering::Relaxed);
                progress
                    .bytes
                    .fetch_add(data.len() as u64, Ordering::Relaxed);
                match &seg.key {
                    Some((uri, iv)) => {
                        let iv = iv.unwrap_or_else(|| (seg.seq as u128).to_be_bytes());
                        decrypt(&data, &keys[uri], iv)
                    }
                    None => Ok(data.to_vec()),
                }
            }
        })
        .buffered(parallel.max(1));
    while let Some(res) = stream.next().await {
        if cancelled.load(Ordering::Relaxed) {
            return Err("iptal edildi".into());
        }
        let data = res?;
        if max_bytes.is_some_and(|m| written - written_before + data.len() as u64 > m) {
            return Err("Depolama sınırı aşıldı".into());
        }
        file.write_all(&data)
            .await
            .map_err(|e| format!("diske yazılamadı: {e}"))?;
        written += data.len() as u64;
        segments_written += 1;
        // Diske inen her parçadan sonra: bağlantı koparsa buradan devam edilir.
        file.flush()
            .await
            .map_err(|e| format!("diske yazılamadı: {e}"))?;
        let _ = tokio::fs::write(
            &resume_path,
            format!("v1 {total} {segments_written} {written}"),
        )
        .await;
    }
    file.flush()
        .await
        .map_err(|e| format!("dosya kapatılamadı: {e}"))?;
    let _ = tokio::fs::remove_file(&resume_path).await;
    Ok(())
}

/// The `.resume` file beside a track: "v1 <segments in playlist> <segments written> <bytes written>".
pub fn resume_file(out: &Path) -> std::path::PathBuf {
    let mut name = out.as_os_str().to_owned();
    name.push(".resume");
    name.into()
}

/// How far a previous try got, if it can be continued: the same playlist
/// length (a different quality or a changed playlist starts over) and the
/// file still holds at least the recorded bytes.
async fn read_resume(resume_path: &Path, total: usize, out: &Path) -> Option<(usize, u64)> {
    let text = tokio::fs::read_to_string(resume_path).await.ok()?;
    let (segments, bytes) = parse_resume(&text, total)?;
    let len = tokio::fs::metadata(out).await.ok()?.len();
    (len >= bytes).then_some((segments, bytes))
}

fn parse_resume(text: &str, total: usize) -> Option<(usize, u64)> {
    let mut it = text.split_whitespace();
    if it.next()? != "v1" {
        return None;
    }
    let saved_total: usize = it.next()?.parse().ok()?;
    let segments: usize = it.next()?.parse().ok()?;
    let bytes: u64 = it.next()?.parse().ok()?;
    (saved_total == total && segments > 0 && segments < total).then_some((segments, bytes))
}

/// Saves a subtitle (single file or segmented WebVTT playlist) as WebVTT.
pub async fn fetch_subtitle(
    url: &Url,
    referer: &str,
    out: &Path,
    cancelled: &AtomicBool,
) -> Result<(), String> {
    let first = get_text(url, referer, cancelled).await?;
    let vtt = if first
        .trim_start_matches('\u{feff}')
        .trim_start()
        .starts_with("#EXTM3U")
    {
        let pl = parse_media_playlist(&first, url);
        let mut joined = String::from("WEBVTT\n\n");
        for seg in &pl.segments {
            let part = get_text(&seg.url, referer, cancelled).await?;
            // Drop each part's own header block (WEBVTT, X-TIMESTAMP-MAP …).
            let body = part.trim_start_matches('\u{feff}');
            let body = match body.find("\n\n") {
                Some(i) if body.trim_start().starts_with("WEBVTT") => &body[i + 2..],
                _ => body,
            };
            joined.push_str(body.trim_end());
            joined.push_str("\n\n");
        }
        joined
    } else {
        crate::download::srt_to_vtt(&first)
    };
    tokio::fs::write(out, vtt)
        .await
        .map_err(|e| format!("altyazı kaydedilemedi: {e}"))
}

/// Download options for a stream URL: HLS qualities / audio / subtitles, or
/// "file" for a direct video.
pub async fn options(url: &Url, referer: &str) -> Result<DownloadOptions, String> {
    let never = AtomicBool::new(false);
    let resp = request(url, referer)
        .send_site()
        .await
        .map_err(|e| format!("akış açılamadı: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    let final_url = resp.url().clone();
    let ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let looks_hls =
        ct.contains("mpegurl") || final_url.path().to_ascii_lowercase().ends_with(".m3u8");
    if !looks_hls {
        // Peek: playlists are small text; a video file is not.
        let mut resp = resp;
        let first = resp.chunk().await.ok().flatten().unwrap_or_default();
        if !String::from_utf8_lossy(&first)
            .trim_start()
            .starts_with("#EXTM3U")
        {
            return Ok(DownloadOptions {
                kind: "file".into(),
                variants: vec![],
                audio: vec![],
                subtitles: vec![],
            });
        }
    }
    let text = get_text(&final_url, referer, &never).await?;
    let mut opts = parse_options(&text, &final_url);
    if opts.variants.is_empty() {
        opts.variants.push(VariantOption {
            url: final_url.to_string(),
            label: "Tek kalite".into(),
            height: None,
            bandwidth: 0,
        });
    }
    Ok(opts)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resume_record_matches_only_the_same_unfinished_playlist() {
        assert_eq!(
            parse_resume("v1 900 250 81920000", 900),
            Some((250, 81_920_000))
        );
        // Başka bir kalite / değişmiş liste: baştan.
        assert_eq!(parse_resume("v1 900 250 81920000", 944), None);
        // Bitmiş ya da hiç başlamamış kayıt devam sayılmaz.
        assert_eq!(parse_resume("v1 900 900 1", 900), None);
        assert_eq!(parse_resume("v1 900 0 0", 900), None);
        assert_eq!(parse_resume("bozuk", 900), None);
    }

    /// Uçtan uca: bağlantı 4. parçada kopar; ikinci deneme yalnız kalan parçaları indirir
    /// ve dosya baştan sona doğru olur.
    #[tokio::test]
    async fn interrupted_track_continues_from_the_last_written_segment() {
        use std::sync::atomic::AtomicUsize;
        use tokio::io::{AsyncReadExt, AsyncWriteExt as _};

        const SEGMENTS: usize = 8;
        let seg_body = |i: usize| vec![b'a' + i as u8; 1000 + i];
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        // Bu sayıdan sonraki parçalar 404 döner (bağlantı koptu); 0 = hepsi çalışır.
        let fail_from = Arc::new(AtomicUsize::new(4));
        let hits: Arc<Vec<AtomicUsize>> =
            Arc::new((0..SEGMENTS).map(|_| AtomicUsize::new(0)).collect());
        {
            let (fail_from, hits) = (Arc::clone(&fail_from), Arc::clone(&hits));
            tokio::spawn(async move {
                loop {
                    let Ok((mut sock, _)) = listener.accept().await else {
                        return;
                    };
                    let (fail_from, hits) = (Arc::clone(&fail_from), Arc::clone(&hits));
                    tokio::spawn(async move {
                        let mut buf = vec![0u8; 2048];
                        let n = sock.read(&mut buf).await.unwrap_or(0);
                        let req = String::from_utf8_lossy(&buf[..n]);
                        let path = req.split_whitespace().nth(1).unwrap_or("");
                        let i: usize = path
                            .trim_start_matches("/s")
                            .trim_end_matches(".ts")
                            .parse()
                            .unwrap_or(99);
                        let limit = fail_from.load(Ordering::SeqCst);
                        let (status, body) = if i < SEGMENTS && (limit == 0 || i < limit) {
                            hits[i].fetch_add(1, Ordering::SeqCst);
                            ("200 OK", seg_body(i))
                        } else {
                            ("404 Not Found", Vec::new())
                        };
                        let head = format!(
                            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        );
                        let _ = sock.write_all(head.as_bytes()).await;
                        let _ = sock.write_all(&body).await;
                    });
                }
            });
        }
        let base = Url::parse(&format!("http://127.0.0.1:{port}/index.m3u8")).unwrap();
        let mut text = String::from("#EXTM3U\n#EXT-X-TARGETDURATION:4\n");
        for i in 0..SEGMENTS {
            text.push_str(&format!("#EXTINF:4,\ns{i}.ts\n"));
        }
        text.push_str("#EXT-X-ENDLIST\n");
        let pl = parse_media_playlist(&text, &base);

        let dir = std::env::temp_dir().join(format!("oz-hls-resume-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let out = dir.join("film.part.ts");
        let never = AtomicBool::new(false);

        // 1. deneme: sıralı (paralel 1) iner, 4. parçada kopar.
        let first = fetch_track_with(&pl, "", &out, &Progress::default(), None, &never, 1).await;
        assert!(first.is_err());
        assert!(resume_file(&out).exists());

        // 2. deneme ("Devam et"): bağlantı geri geldi.
        fail_from.store(0, Ordering::SeqCst);
        let progress = Progress::default();
        fetch_track_with(&pl, "", &out, &progress, None, &never, 1)
            .await
            .unwrap();

        let expected: Vec<u8> = (0..SEGMENTS).flat_map(seg_body).collect();
        assert_eq!(std::fs::read(&out).unwrap(), expected);
        // Kopmadan önce inen parçalar bir daha istenmedi.
        for (i, h) in hits.iter().enumerate() {
            assert_eq!(h.load(Ordering::SeqCst), 1, "parça {i}");
        }
        assert_eq!(progress.done.load(Ordering::Relaxed), SEGMENTS as u64);
        assert!(!resume_file(&out).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Bağlantıyı kabul edip susan sunucu: iptal, 20 sn'lik sessizlik sınırını beklemez.
    #[tokio::test]
    async fn cancel_does_not_wait_for_a_silent_server() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/a.ts", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let mut open = Vec::new();
            while let Ok((sock, _)) = listener.accept().await {
                open.push(sock);
            }
        });
        let cancelled = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&cancelled);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(300)).await;
            flag.store(true, Ordering::SeqCst);
        });
        let started = Instant::now();
        let got = get_bytes(&Url::parse(&url).unwrap(), "", &cancelled).await;
        eprintln!("iptal: {} ms", started.elapsed().as_millis());
        assert!(got.is_err());
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[tokio::test]
    async fn resume_needs_the_bytes_on_disk() {
        let dir = std::env::temp_dir().join(format!("oz-resume-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let out = dir.join("a.part.ts");
        std::fs::write(&out, vec![0u8; 1000]).unwrap();
        let rec = resume_file(&out);
        std::fs::write(&rec, "v1 10 3 900").unwrap();
        assert_eq!(read_resume(&rec, 10, &out).await, Some((3, 900)));
        // Dosya kayıttan kısa: yarıda silinmiş / bozulmuş, devam edilmez.
        std::fs::write(&rec, "v1 10 3 5000").unwrap();
        assert_eq!(read_resume(&rec, 10, &out).await, None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    const MASTER: &str = r#"#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Türkçe Dublaj",LANGUAGE="tr",DEFAULT=YES,URI="audio/tr.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",URI="audio/en.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",NAME="Türkçe",LANGUAGE="tr",URI="subs/tr.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=854x480,CODECS="avc1.64001f,mp4a.40.2",AUDIO="aud"
480/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080,AUDIO="aud"
1080/index.m3u8
"#;

    #[test]
    fn master_options() {
        let base = Url::parse("https://cdn.example.com/v/master.m3u8").unwrap();
        let o = parse_options(MASTER, &base);
        assert_eq!(
            o.variants
                .iter()
                .map(|v| v.label.as_str())
                .collect::<Vec<_>>(),
            ["1080p", "480p"]
        );
        assert_eq!(
            o.variants[0].url,
            "https://cdn.example.com/v/1080/index.m3u8"
        );
        assert_eq!(o.audio.len(), 2);
        assert_eq!(o.audio[0].name, "Türkçe Dublaj");
        assert!(o.audio[0].is_default);
        assert_eq!(o.subtitles[0].url, "https://cdn.example.com/v/subs/tr.m3u8");
    }

    #[test]
    fn generic_track_names_use_language() {
        assert_eq!(track_name("audio_2", "en"), "İngilizce");
        assert_eq!(track_name("audio_3", "tr"), "Türkçe");
        assert_eq!(track_name("Türkçe Dublaj", "tr"), "Türkçe Dublaj");
        assert_eq!(track_name("", ""), "Bilinmeyen dil");
    }

    #[test]
    fn media_playlist_with_keys() {
        let text = "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\n#EXT-X-KEY:METHOD=AES-128,URI=\"k.bin\"\n#EXTINF:6,\na.ts\n#EXT-X-KEY:METHOD=AES-128,URI=\"k.bin\",IV=0x0000000000000000000000000000000A\n#EXTINF:6,\nb.ts\n#EXT-X-KEY:METHOD=NONE\n#EXTINF:6,\nc.ts\n";
        let base = Url::parse("https://cdn.example.com/v/1080/index.m3u8").unwrap();
        let pl = parse_media_playlist(text, &base);
        assert_eq!(pl.segments.len(), 3);
        assert_eq!(pl.segments[0].seq, 7);
        assert_eq!(
            pl.segments[0].key.as_ref().unwrap().0.as_str(),
            "https://cdn.example.com/v/1080/k.bin"
        );
        assert_eq!(pl.segments[1].key.as_ref().unwrap().1.unwrap()[15], 10);
        assert!(pl.segments[2].key.is_none());
        assert!(!pl.is_fmp4());
    }

    #[test]
    fn aes_roundtrip() {
        use cbc::cipher::BlockEncryptMut;
        let key = [7u8; 16];
        let iv = (3u128).to_be_bytes();
        let plain = b"0123456789abcdef-segment".to_vec();
        let enc = cbc::Encryptor::<aes::Aes128>::new_from_slices(&key, &iv)
            .unwrap()
            .encrypt_padded_vec_mut::<Pkcs7>(&plain);
        assert_eq!(decrypt(&enc, &key, iv).unwrap(), plain);
    }
}
