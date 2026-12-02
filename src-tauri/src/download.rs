//! Offline HLS / MP4 downloader and live IPTV HLS recorder.
//!
//! - Offline downloads are stored in `<app_data_dir>/downloads/` as a single
//!   `.ts` (HLS segments concatenated) or `.mp4` (progressive), plus an optional
//!   `.vtt` subtitle file alongside.
//! - User IPTV live recordings are stored in `<app_data_dir>/recordings/` as
//!   `.ts` files, polling the live HLS playlist until stopped or `duration_sec`
//!   elapses.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use reqwest::header::{CONTENT_TYPE, ORIGIN, REFERER};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use tokio::sync::{Mutex, Notify};
use url::Url;

use crate::net;

const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30);
const INDEX_FILE: &str = "index.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DownloadKind {
    Offline,
    Recording,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DownloadStatus {
    Queued,
    Downloading,
    Completed,
    Cancelled,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadItem {
    pub id: String,
    pub title: String,
    pub kind: DownloadKind,
    pub status: DownloadStatus,
    pub file_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle_path: Option<String>,
    pub bytes_downloaded: u64,
    pub total_segments: u32,
    pub completed_segments: u32,
    pub progress: f32,
    pub delete_after_watch: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub created_at: u64,
}

#[derive(Default)]
struct CancelToken {
    cancelled: AtomicBool,
    notify: Notify,
}

impl CancelToken {
    fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
}

#[derive(Clone, Default)]
pub struct DownloadManager {
    items: Arc<Mutex<HashMap<String, DownloadItem>>>,
    tokens: Arc<Mutex<HashMap<String, Arc<CancelToken>>>>,
    loaded: Arc<AtomicBool>,
}

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

/// Keeps only safe filename characters so user-supplied IDs cannot escape directories.
pub fn sanitize_id(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(96)
        .collect();
    let trimmed = cleaned.trim_matches('_');
    if trimmed.is_empty() {
        format!("item_{}", now_unix())
    } else {
        trimmed.to_string()
    }
}

fn dir_size_bytes(dir: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    entries
        .flatten()
        .filter_map(|e| e.metadata().ok())
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .sum()
}

fn with_referer(req: reqwest::RequestBuilder, referer: &str) -> reqwest::RequestBuilder {
    if referer.trim().is_empty() {
        return req;
    }
    let mut req = req.header(REFERER, referer);
    if let Ok(r) = Url::parse(referer) {
        let origin = r.origin().ascii_serialization();
        if origin != "null" {
            req = req.header(ORIGIN, origin);
        }
    }
    req
}

/// Parses a master HLS playlist and picks the highest-bandwidth variant URL.
pub fn pick_best_hls_variant(playlist: &str, base_url: &Url) -> Option<Url> {
    let mut best: Option<(u64, Url)> = None;
    let mut pending_bw: Option<u64> = None;

    for raw in playlist.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix("#EXT-X-STREAM-INF:") {
            let bw = rest
                .split(',')
                .find_map(|part| {
                    let p = part.trim();
                    p.strip_prefix("BANDWIDTH=")
                        .and_then(|v| v.trim_matches('"').parse::<u64>().ok())
                })
                .unwrap_or(0);
            pending_bw = Some(bw);
            continue;
        }
        if line.starts_with('#') {
            continue;
        }
        if let Some(bw) = pending_bw.take() {
            if let Ok(resolved) = base_url.join(line) {
                if best.as_ref().map(|(b, _)| bw > *b).unwrap_or(true) {
                    best = Some((bw, resolved));
                }
            }
        }
    }
    best.map(|(_, u)| u)
}

/// Extracts optional `#EXT-X-MAP:URI="..."` init segment and all media segment URLs.
pub fn parse_media_segments(playlist: &str, base_url: &Url) -> Vec<Url> {
    let mut out = Vec::new();
    for raw in playlist.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix("#EXT-X-MAP:") {
            if let Some(uri_part) = rest.split("URI=\"").nth(1) {
                if let Some(uri) = uri_part.split('"').next() {
                    if let Ok(u) = base_url.join(uri) {
                        out.push(u);
                    }
                }
            }
            continue;
        }
        if line.starts_with('#') {
            continue;
        }
        if let Ok(u) = base_url.join(line) {
            out.push(u);
        }
    }
    out
}

fn parse_target_duration(playlist: &str) -> u64 {
    for line in playlist.lines() {
        if let Some(rest) = line.trim().strip_prefix("#EXT-X-TARGETDURATION:") {
            if let Ok(v) = rest.trim().parse::<u64>() {
                return v.clamp(2, 12);
            }
        }
    }
    4
}

/// Converts SRT subtitles to WebVTT if not already WebVTT.
pub fn srt_to_vtt(raw: &str) -> String {
    let trimmed = raw.trim_start_matches('\u{feff}').trim_start();
    if trimmed.starts_with("WEBVTT") {
        return trimmed.to_string();
    }
    let mut out = String::with_capacity(trimmed.len() + 16);
    out.push_str("WEBVTT\n\n");
    for line in trimmed.replace("\r\n", "\n").lines() {
        if line.contains("-->") {
            out.push_str(&line.replace(',', "."));
        } else {
            out.push_str(line);
        }
        out.push('\n');
    }
    out
}

async fn fetch_text(url: &Url, referer: &str) -> Result<(Url, String), String> {
    let resp = with_referer(net::client().get(url.clone()), referer)
        .timeout(DOWNLOAD_TIMEOUT)
        .send()
        .await
        .map_err(|e| format!("istek başarısız: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    let final_url = resp.url().clone();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    Ok((final_url, text))
}

async fn resolve_media_playlist(start_url: &Url, referer: &str) -> Result<(Url, String), String> {
    let (mut final_url, mut body) = fetch_text(start_url, referer).await?;
    for _ in 0..3 {
        if !body.contains("#EXT-X-STREAM-INF") {
            break;
        }
        let next = pick_best_hls_variant(&body, &final_url)
            .ok_or_else(|| "HLS varyantı bulunamadı".to_string())?;
        let (u2, b2) = fetch_text(&next, referer).await?;
        final_url = u2;
        body = b2;
    }
    if !body
        .trim_start_matches('\u{feff}')
        .trim_start()
        .starts_with("#EXTM3U")
    {
        return Err("geçerli bir HLS listesi değil".into());
    }
    Ok((final_url, body))
}

impl DownloadManager {
    async fn ensure_loaded(&self, base_dir: &Path) {
        if self.loaded.swap(true, Ordering::SeqCst) {
            return;
        }
        let index_path = base_dir.join("downloads").join(INDEX_FILE);
        let Ok(raw) = tokio::fs::read_to_string(&index_path).await else {
            return;
        };
        let Ok(saved) = serde_json::from_str::<Vec<DownloadItem>>(&raw) else {
            return;
        };
        let mut map = self.items.lock().await;
        for mut item in saved {
            // Any item left in Downloading/Queued from a prior crash is marked Failed.
            if matches!(
                item.status,
                DownloadStatus::Downloading | DownloadStatus::Queued
            ) {
                item.status = DownloadStatus::Failed;
                item.error = Some("Önceki oturumda yarım kaldı".into());
            }
            map.entry(item.id.clone()).or_insert(item);
        }
    }

    async fn persist(&self, base_dir: &Path) {
        let dir = base_dir.join("downloads");
        let _ = tokio::fs::create_dir_all(&dir).await;
        let list: Vec<DownloadItem> = {
            let map = self.items.lock().await;
            map.values().cloned().collect()
        };
        if let Ok(json) = serde_json::to_string_pretty(&list) {
            let _ = tokio::fs::write(dir.join(INDEX_FILE), json).await;
        }
    }

    pub async fn list(&self, base_dir: Option<PathBuf>) -> Vec<DownloadItem> {
        if let Some(dir) = base_dir.as_deref() {
            self.ensure_loaded(dir).await;
        }
        let map = self.items.lock().await;
        let mut out: Vec<DownloadItem> = map.values().cloned().collect();
        out.sort_by_key(|a| std::cmp::Reverse(a.created_at));
        out
    }

    pub async fn cancel(&self, id: &str) -> bool {
        let token = self.tokens.lock().await.get(id).cloned();
        if let Some(tok) = token {
            tok.cancel();
            if let Some(item) = self.items.lock().await.get_mut(id) {
                if matches!(
                    item.status,
                    DownloadStatus::Queued | DownloadStatus::Downloading
                ) {
                    item.status = DownloadStatus::Cancelled;
                }
            }
            true
        } else {
            false
        }
    }

    pub async fn stop_recording(&self, id: &str) -> bool {
        let token = self.tokens.lock().await.get(id).cloned();
        if let Some(tok) = token {
            tok.cancel();
            true
        } else {
            false
        }
    }

    pub async fn delete(&self, base_dir: Option<PathBuf>, id: &str) -> bool {
        if let Some(dir) = base_dir.as_deref() {
            self.ensure_loaded(dir).await;
        }
        self.cancel(id).await;
        let removed = self.items.lock().await.remove(id);
        self.tokens.lock().await.remove(id);
        if let Some(item) = removed {
            if !item.file_path.is_empty() {
                let _ = tokio::fs::remove_file(&item.file_path).await;
            }
            if let Some(sub) = item.subtitle_path {
                let _ = tokio::fs::remove_file(sub).await;
            }
            if let Some(dir) = base_dir.as_deref() {
                self.persist(dir).await;
            }
            true
        } else {
            false
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn start_download(
        &self,
        base_dir: PathBuf,
        id: String,
        title: String,
        url: String,
        referer: String,
        subtitle_url: Option<String>,
        max_mb: Option<u64>,
        delete_after_watch: bool,
    ) -> Result<DownloadItem, String> {
        self.ensure_loaded(&base_dir).await;
        let parsed_url = Url::parse(url.trim()).map_err(|_| "geçersiz akış adresi".to_string())?;
        let dl_dir = base_dir.join("downloads");
        tokio::fs::create_dir_all(&dl_dir)
            .await
            .map_err(|e| format!("indirme klasörü oluşturulamadı: {e}"))?;

        let safe = sanitize_id(&id);
        let is_hls_hint = parsed_url.path().to_ascii_lowercase().ends_with(".m3u8")
            || parsed_url.path().to_ascii_lowercase().ends_with(".m3u");
        let ext = if is_hls_hint { "ts" } else { "mp4" };
        let file_path = dl_dir.join(format!("{safe}.{ext}"));

        // Cancel any previous active task with the same id.
        self.cancel(&id).await;

        let item = DownloadItem {
            id: id.clone(),
            title: title.clone(),
            kind: DownloadKind::Offline,
            status: DownloadStatus::Queued,
            file_path: file_path.display().to_string(),
            subtitle_path: None,
            bytes_downloaded: 0,
            total_segments: 0,
            completed_segments: 0,
            progress: 0.0,
            delete_after_watch,
            error: None,
            created_at: now_unix(),
        };

        let token = Arc::new(CancelToken::default());
        self.items.lock().await.insert(id.clone(), item.clone());
        self.tokens.lock().await.insert(id.clone(), token.clone());
        self.persist(&base_dir).await;

        let mgr = self.clone();
        let cap_bytes = max_mb
            .filter(|&m| m > 0)
            .map(|m| m.saturating_mul(1024 * 1024));
        tokio::spawn(async move {
            let res = run_offline_download(
                &mgr,
                &base_dir,
                &dl_dir,
                &id,
                &safe,
                parsed_url,
                &referer,
                subtitle_url.as_deref(),
                cap_bytes,
                &token,
            )
            .await;

            {
                let mut map = mgr.items.lock().await;
                if let Some(entry) = map.get_mut(&id) {
                    match res {
                        Ok(()) => {
                            if token.is_cancelled() {
                                entry.status = DownloadStatus::Cancelled;
                            } else {
                                entry.status = DownloadStatus::Completed;
                                entry.progress = 100.0;
                            }
                        }
                        Err(err) => {
                            if token.is_cancelled() {
                                entry.status = DownloadStatus::Cancelled;
                            } else {
                                entry.status = DownloadStatus::Failed;
                                entry.error = Some(err);
                            }
                        }
                    }
                }
            }
            mgr.tokens.lock().await.remove(&id);
            mgr.persist(&base_dir).await;
        });

        Ok(item)
    }

    pub async fn start_recording(
        &self,
        base_dir: PathBuf,
        id: String,
        title: String,
        url: String,
        referer: String,
        duration_sec: Option<u64>,
    ) -> Result<DownloadItem, String> {
        self.ensure_loaded(&base_dir).await;
        let parsed_url = Url::parse(url.trim()).map_err(|_| "geçersiz yayın adresi".to_string())?;
        let rec_dir = base_dir.join("recordings");
        tokio::fs::create_dir_all(&rec_dir)
            .await
            .map_err(|e| format!("kayıt klasörü oluşturulamadı: {e}"))?;

        let safe = sanitize_id(&id);
        let file_path = rec_dir.join(format!("{safe}.ts"));

        self.cancel(&id).await;

        let item = DownloadItem {
            id: id.clone(),
            title,
            kind: DownloadKind::Recording,
            status: DownloadStatus::Downloading,
            file_path: file_path.display().to_string(),
            subtitle_path: None,
            bytes_downloaded: 0,
            total_segments: 0,
            completed_segments: 0,
            progress: 0.0,
            delete_after_watch: false,
            error: None,
            created_at: now_unix(),
        };

        let token = Arc::new(CancelToken::default());
        self.items.lock().await.insert(id.clone(), item.clone());
        self.tokens.lock().await.insert(id.clone(), token.clone());
        self.persist(&base_dir).await;

        let mgr = self.clone();
        tokio::spawn(async move {
            let res = run_iptv_recording(
                &mgr,
                &id,
                parsed_url,
                &referer,
                &file_path,
                duration_sec.filter(|&d| d > 0),
                &token,
            )
            .await;

            {
                let mut map = mgr.items.lock().await;
                if let Some(entry) = map.get_mut(&id) {
                    match res {
                        Ok(bytes) => {
                            if bytes > 0 {
                                entry.status = DownloadStatus::Completed;
                                entry.progress = 100.0;
                            } else {
                                entry.status = DownloadStatus::Cancelled;
                            }
                        }
                        Err(err) => {
                            if entry.bytes_downloaded > 0 && token.is_cancelled() {
                                entry.status = DownloadStatus::Completed;
                                entry.progress = 100.0;
                            } else {
                                entry.status = DownloadStatus::Failed;
                                entry.error = Some(err);
                            }
                        }
                    }
                }
            }
            mgr.tokens.lock().await.remove(&id);
            mgr.persist(&base_dir).await;
        });

        Ok(item)
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_offline_download(
    mgr: &DownloadManager,
    _base_dir: &Path,
    dl_dir: &Path,
    id: &str,
    safe_id: &str,
    start_url: Url,
    referer: &str,
    subtitle_url: Option<&str>,
    cap_bytes: Option<u64>,
    token: &Arc<CancelToken>,
) -> Result<(), String> {
    if let Some(entry) = mgr.items.lock().await.get_mut(id) {
        entry.status = DownloadStatus::Downloading;
    }

    let existing_bytes = dir_size_bytes(dl_dir);
    if let Some(cap) = cap_bytes {
        if existing_bytes >= cap {
            return Err("Depolama sınırı dolu".into());
        }
    }

    // Download optional subtitle alongside first.
    if let Some(sub_raw) = subtitle_url.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(sub_url) = Url::parse(sub_raw) {
            if let Ok((_, sub_text)) = fetch_text(&sub_url, referer).await {
                let vtt = srt_to_vtt(&sub_text);
                let sub_path = dl_dir.join(format!("{safe_id}.vtt"));
                if tokio::fs::write(&sub_path, vtt).await.is_ok() {
                    if let Some(entry) = mgr.items.lock().await.get_mut(id) {
                        entry.subtitle_path = Some(sub_path.display().to_string());
                    }
                }
            }
        }
    }

    // Probe initial response to distinguish HLS playlist from direct MP4.
    let mut resp = with_referer(net::client().get(start_url.clone()), referer)
        .timeout(DOWNLOAD_TIMEOUT)
        .send()
        .await
        .map_err(|e| format!("akış açılamadı: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    let final_url = resp.url().clone();
    let ct = resp
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let content_len = resp.content_length();

    let first_chunk = resp
        .chunk()
        .await
        .map_err(|e| format!("veri okunamadı: {e}"))?
        .unwrap_or_default();

    let looks_hls = ct.contains("mpegurl")
        || final_url.path().to_ascii_lowercase().ends_with(".m3u8")
        || String::from_utf8_lossy(&first_chunk)
            .trim_start_matches('\u{feff}')
            .trim_start()
            .starts_with("#EXTM3U");

    if looks_hls {
        let mut buf = first_chunk.to_vec();
        while let Ok(Some(c)) = resp.chunk().await {
            buf.extend_from_slice(&c);
            if buf.len() > 8 * 1024 * 1024 {
                break;
            }
        }
        let mut playlist_text = String::from_utf8_lossy(&buf).into_owned();
        let mut media_base = final_url;
        if playlist_text.contains("#EXT-X-STREAM-INF") {
            let (u2, b2) = resolve_media_playlist(&media_base, referer).await?;
            media_base = u2;
            playlist_text = b2;
        }
        let segments = parse_media_segments(&playlist_text, &media_base);
        if segments.is_empty() {
            return Err("HLS listesinde parça bulunamadı".into());
        }

        let out_path = dl_dir.join(format!("{safe_id}.ts"));
        let mut file = tokio::fs::File::create(&out_path)
            .await
            .map_err(|e| format!("dosya oluşturulamadı: {e}"))?;

        let total = segments.len() as u32;
        if let Some(entry) = mgr.items.lock().await.get_mut(id) {
            entry.file_path = out_path.display().to_string();
            entry.total_segments = total;
        }

        let mut written: u64 = 0;
        for (idx, seg_url) in segments.into_iter().enumerate() {
            if token.is_cancelled() {
                drop(file);
                let _ = tokio::fs::remove_file(&out_path).await;
                return Ok(());
            }
            let seg_resp = with_referer(net::client().get(seg_url), referer)
                .timeout(DOWNLOAD_TIMEOUT)
                .send()
                .await
                .map_err(|e| format!("parça indirilemedi: {e}"))?;
            if !seg_resp.status().is_success() {
                return Err(format!("parça HTTP {}", seg_resp.status()));
            }
            let bytes = seg_resp
                .bytes()
                .await
                .map_err(|e| format!("parça okunamadı: {e}"))?;
            written = written.saturating_add(bytes.len() as u64);
            if let Some(cap) = cap_bytes {
                if existing_bytes.saturating_add(written) > cap {
                    drop(file);
                    let _ = tokio::fs::remove_file(&out_path).await;
                    return Err("Depolama sınırı aşıldı".into());
                }
            }
            file.write_all(&bytes)
                .await
                .map_err(|e| format!("diske yazılamadı: {e}"))?;

            let done = (idx + 1) as u32;
            if let Some(entry) = mgr.items.lock().await.get_mut(id) {
                entry.completed_segments = done;
                entry.bytes_downloaded = written;
                entry.progress = (done as f32 / total.max(1) as f32) * 100.0;
            }
        }
        file.flush()
            .await
            .map_err(|e| format!("dosya kapatılamadı: {e}"))?;
        Ok(())
    } else {
        // Direct progressive MP4 download.
        let out_path = dl_dir.join(format!("{safe_id}.mp4"));
        let mut file = tokio::fs::File::create(&out_path)
            .await
            .map_err(|e| format!("dosya oluşturulamadı: {e}"))?;
        if let Some(entry) = mgr.items.lock().await.get_mut(id) {
            entry.file_path = out_path.display().to_string();
            entry.total_segments = 1;
        }
        let mut written: u64 = 0;
        if !first_chunk.is_empty() {
            written = written.saturating_add(first_chunk.len() as u64);
            if let Some(cap) = cap_bytes {
                if existing_bytes.saturating_add(written) > cap {
                    drop(file);
                    let _ = tokio::fs::remove_file(&out_path).await;
                    return Err("Depolama sınırı aşıldı".into());
                }
            }
            file.write_all(&first_chunk)
                .await
                .map_err(|e| format!("diske yazılamadı: {e}"))?;
        }
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|e| format!("indirme kesildi: {e}"))?
        {
            if token.is_cancelled() {
                drop(file);
                let _ = tokio::fs::remove_file(&out_path).await;
                return Ok(());
            }
            written = written.saturating_add(chunk.len() as u64);
            if let Some(cap) = cap_bytes {
                if existing_bytes.saturating_add(written) > cap {
                    drop(file);
                    let _ = tokio::fs::remove_file(&out_path).await;
                    return Err("Depolama sınırı aşıldı".into());
                }
            }
            file.write_all(&chunk)
                .await
                .map_err(|e| format!("diske yazılamadı: {e}"))?;
            if let Some(entry) = mgr.items.lock().await.get_mut(id) {
                entry.bytes_downloaded = written;
                if let Some(total_len) = content_len.filter(|&l| l > 0) {
                    entry.progress = ((written as f64 / total_len as f64) * 100.0).min(99.9) as f32;
                }
            }
        }
        file.flush()
            .await
            .map_err(|e| format!("dosya kapatılamadı: {e}"))?;
        if let Some(entry) = mgr.items.lock().await.get_mut(id) {
            entry.completed_segments = 1;
            entry.bytes_downloaded = written;
        }
        Ok(())
    }
}

async fn run_iptv_recording(
    mgr: &DownloadManager,
    id: &str,
    start_url: Url,
    referer: &str,
    out_path: &Path,
    duration_sec: Option<u64>,
    token: &Arc<CancelToken>,
) -> Result<u64, String> {
    let (media_url, mut playlist) = resolve_media_playlist(&start_url, referer).await?;
    let mut file = tokio::fs::File::create(out_path)
        .await
        .map_err(|e| format!("kayıt dosyası oluşturulamadı: {e}"))?;

    let started = Instant::now();
    let deadline = duration_sec.map(|s| started + Duration::from_secs(s));
    let mut seen_order: VecDeque<String> = VecDeque::new();
    let mut seen_set: HashSet<String> = HashSet::new();
    let mut written: u64 = 0;
    let mut seg_count: u32 = 0;

    loop {
        if token.is_cancelled() {
            break;
        }
        if let Some(end) = deadline {
            if Instant::now() >= end {
                break;
            }
        }

        let target_dur = parse_target_duration(&playlist);
        let segments = parse_media_segments(&playlist, &media_url);
        let ended = playlist.contains("#EXT-X-ENDLIST");

        for seg_url in segments {
            if token.is_cancelled() {
                break;
            }
            if let Some(end) = deadline {
                if Instant::now() >= end {
                    break;
                }
            }
            let key = seg_url.as_str().to_string();
            if !seen_set.insert(key.clone()) {
                continue;
            }
            seen_order.push_back(key);
            while seen_order.len() > 256 {
                if let Some(old) = seen_order.pop_front() {
                    seen_set.remove(&old);
                }
            }

            if let Ok(resp) = with_referer(net::client().get(seg_url), referer)
                .timeout(DOWNLOAD_TIMEOUT)
                .send()
                .await
            {
                if resp.status().is_success() {
                    if let Ok(bytes) = resp.bytes().await {
                        file.write_all(&bytes)
                            .await
                            .map_err(|e| format!("kayıt yazılamadı: {e}"))?;
                        written = written.saturating_add(bytes.len() as u64);
                        seg_count = seg_count.saturating_add(1);
                        if let Some(entry) = mgr.items.lock().await.get_mut(id) {
                            entry.bytes_downloaded = written;
                            entry.completed_segments = seg_count;
                            if let Some(total_s) = duration_sec.filter(|&d| d > 0) {
                                let pct =
                                    (started.elapsed().as_secs_f32() / total_s as f32) * 100.0;
                                entry.progress = pct.min(99.9);
                            }
                        }
                    }
                }
            }
        }

        if ended || token.is_cancelled() {
            break;
        }
        if let Some(end) = deadline {
            if Instant::now() >= end {
                break;
            }
        }

        let poll_wait = Duration::from_secs((target_dur / 2).clamp(1, 5));
        let wait = match deadline {
            Some(end) => poll_wait.min(end.saturating_duration_since(Instant::now())),
            None => poll_wait,
        };
        tokio::select! {
            _ = token.notify.notified() => break,
            _ = tokio::time::sleep(wait) => {}
        }

        match fetch_text(&media_url, referer).await {
            Ok((_, next_body)) => playlist = next_body,
            Err(_) if token.is_cancelled() => break,
            Err(_) => continue,
        }
    }

    let _ = file.flush().await;
    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn master_playlist_picks_highest_bandwidth() {
        let base = Url::parse("https://cdn.example.com/hls/master.m3u8").unwrap();
        let master = "#EXTM3U\n\
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\n\
low/index.m3u8\n\
#EXT-X-STREAM-INF:BANDWIDTH=3500000,RESOLUTION=1920x1080\n\
hd/index.m3u8\n\
#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720\n\
mid/index.m3u8\n";
        let picked = pick_best_hls_variant(master, &base).unwrap();
        assert_eq!(picked.as_str(), "https://cdn.example.com/hls/hd/index.m3u8");
    }

    #[test]
    fn media_playlist_parses_init_and_segments() {
        let base = Url::parse("https://cdn.example.com/hls/hd/index.m3u8").unwrap();
        let media = "#EXTM3U\n\
#EXT-X-TARGETDURATION:6\n\
#EXT-X-MAP:URI=\"init.mp4\"\n\
#EXTINF:6.0,\n\
seg001.ts\n\
#EXTINF:6.0,\n\
https://other.example.com/seg002.ts\n";
        let segs = parse_media_segments(media, &base);
        assert_eq!(segs.len(), 3);
        assert_eq!(segs[0].as_str(), "https://cdn.example.com/hls/hd/init.mp4");
        assert_eq!(segs[1].as_str(), "https://cdn.example.com/hls/hd/seg001.ts");
        assert_eq!(segs[2].as_str(), "https://other.example.com/seg002.ts");
        assert_eq!(parse_target_duration(media), 6);
    }

    #[test]
    fn srt_to_vtt_converts_commas() {
        let srt = "1\r\n00:00:01,500 --> 00:00:03,200\r\nMerhaba dünya\r\n";
        let vtt = srt_to_vtt(srt);
        assert!(vtt.starts_with("WEBVTT\n\n"));
        assert!(vtt.contains("00:00:01.500 --> 00:00:03.200"));
        assert!(vtt.contains("Merhaba dünya"));
    }

    #[test]
    fn sanitize_id_blocks_path_traversal() {
        assert_eq!(sanitize_id("../etc/passwd"), "etc_passwd");
        assert_eq!(sanitize_id("movie-123_hd"), "movie-123_hd");
    }
}
