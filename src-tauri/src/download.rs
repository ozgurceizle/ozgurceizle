//! Offline HLS / MP4 downloader and live IPTV HLS recorder.
//!
//! - Offline downloads are stored in `<app_data_dir>/downloads/`. HLS is
//!   downloaded with the chosen quality, audio renditions (dubs) and
//!   subtitles (see `hlsdl`), then remuxed into one `.mp4` (`remux`); if the
//!   video is not H.264 the `.ts` is kept. Progressive MP4 is downloaded with
//!   resume on dropped connections. Subtitles are saved as `.vtt` alongside.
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
use tokio::sync::{Mutex, Notify, OnceCell};
use url::Url;

use crate::net;
use crate::sites::SendSite;
use crate::util::{text_capped, unless_cancelled, write_atomic, KeyLocks};

const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30);
/// Yayın listesi metindir; adresi video çıkarsa belleğe alınmasın.
const MAX_PLAYLIST_BYTES: usize = 16 * 1024 * 1024;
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
    /// TS → MP4 dönüştürülüyor.
    Converting,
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
    /// Every saved subtitle (the first one is also in `subtitle_path`).
    #[serde(default)]
    pub subtitles: Vec<SavedSubtitle>,
    /// Audio tracks inside the file, in order ("Orijinal", "Türkçe Dublaj" …).
    #[serde(default)]
    pub audio_labels: Vec<String>,
    /// Chosen quality ("1080p").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quality: Option<String>,
    /// Non-fatal remark, e.g. "MP4'e çevrilemedi, .ts olarak kaydedildi".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// Current download speed (bytes/s), while downloading.
    #[serde(default)]
    pub speed_bps: u64,
    /// Estimated seconds left, while downloading.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub eta_sec: Option<u64>,
    /// Yarım kalırsa aynı indirmeyi yeniden başlatmak için (yalnız çevrimdışı indirmeler).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request: Option<DownloadRequest>,
}

/// İndirmeyi yeniden başlatmak için gereken her şey (uygulama kapanınca "Devam et").
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadRequest {
    pub url: String,
    pub referer: String,
    #[serde(default)]
    pub subtitle_url: Option<String>,
    #[serde(default)]
    pub max_mb: Option<u64>,
    #[serde(default)]
    pub choice: crate::hlsdl::DownloadChoice,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedSubtitle {
    pub path: String,
    pub label: String,
    pub language: String,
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
    loaded: Arc<OnceCell<()>>,
    /// Dizin dosyasını aynı anda tek görev yazar; eski liste yenisinin üstüne inmesin.
    saving: Arc<Mutex<()>>,
    /// Aynı dosyalara yazan görevler sıraya girer: iptal edilip yeniden
    /// başlatılan indirme, eskisi durmadan yazmaya başlamaz.
    jobs: Arc<KeyLocks>,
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

fn job_key(dir: &Path, safe_id: &str) -> String {
    dir.join(safe_id).display().to_string()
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
    let resp = with_referer(net::home_client().get(url.clone()), referer)
        .timeout(DOWNLOAD_TIMEOUT)
        .send_site()
        .await
        .map_err(|e| format!("istek başarısız: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    let final_url = resp.url().clone();
    let text = text_capped(resp, MAX_PLAYLIST_BYTES)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("yayın listesi beklenenden çok büyük")?;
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

/// Uygulama indirme sürerken kapandı; açılışta `resume_interrupted` bunları sürdürür.
const INTERRUPTED: &str = "Önceki oturumda yarım kaldı";

impl DownloadManager {
    /// Açılışta: önceki oturumda sürerken uygulama kapanan indirmeleri kaldıkları
    /// yerden sürdürür. Kullanıcının iptal ettikleri ve ağ yüzünden düşenler beklemede kalır.
    pub async fn resume_interrupted(&self, base_dir: PathBuf) {
        self.ensure_loaded(&base_dir).await;
        let ids: Vec<String> = {
            let map = self.items.lock().await;
            map.values()
                .filter(|d| {
                    d.kind == DownloadKind::Offline
                        && d.status == DownloadStatus::Failed
                        && d.error.as_deref() == Some(INTERRUPTED)
                        && d.request.is_some()
                })
                .map(|d| d.id.clone())
                .collect()
        };
        for id in ids {
            let _ = self.retry(base_dir.clone(), &id).await;
        }
    }

    async fn ensure_loaded(&self, base_dir: &Path) {
        // Aynı anda gelen ikinci çağrı da yüklemenin bitmesini bekler.
        self.loaded.get_or_init(|| self.load_index(base_dir)).await;
    }

    async fn load_index(&self, base_dir: &Path) {
        let index_path = base_dir.join("downloads").join(INDEX_FILE);
        let Ok(raw) = tokio::fs::read_to_string(&index_path).await else {
            return;
        };
        let Ok(saved) = serde_json::from_str::<Vec<DownloadItem>>(&raw) else {
            return;
        };
        let mut map = self.items.lock().await;
        for mut item in saved {
            // Anything a previous session left running is marked Failed.
            if matches!(
                item.status,
                DownloadStatus::Downloading | DownloadStatus::Queued | DownloadStatus::Converting
            ) {
                item.status = DownloadStatus::Failed;
                item.error = Some(INTERRUPTED.into());
            }
            map.entry(item.id.clone()).or_insert(item);
        }
    }

    async fn persist(&self, base_dir: &Path) {
        let _saving = self.saving.lock().await;
        let dir = base_dir.join("downloads");
        let _ = tokio::fs::create_dir_all(&dir).await;
        let list: Vec<DownloadItem> = {
            let map = self.items.lock().await;
            map.values().cloned().collect()
        };
        if let Ok(json) = serde_json::to_string_pretty(&list) {
            let path = dir.join(INDEX_FILE);
            let _ = tokio::task::spawn_blocking(move || write_atomic(&path, json.as_bytes())).await;
        }
    }

    /// Sırası gelen görev kaydını tazeler: beklerken eskisi üstüne yazmış olabilir.
    async fn renew(&self, id: &str, token: &CancelToken, item: DownloadItem) {
        if token.is_cancelled() {
            return;
        }
        if let Some(entry) = self.items.lock().await.get_mut(id) {
            *entry = item;
        }
    }

    /// Biten görevin sonucunu yazar. Aynı kimlikle yenisi başladıysa kayıt da
    /// iptal anahtarı da artık onundur, dokunulmaz.
    async fn finish(
        &self,
        base_dir: &Path,
        id: &str,
        token: &Arc<CancelToken>,
        result: impl FnOnce(&mut DownloadItem),
    ) {
        {
            let mut tokens = self.tokens.lock().await;
            if !tokens.get(id).is_some_and(|t| Arc::ptr_eq(t, token)) {
                return;
            }
            if let Some(entry) = self.items.lock().await.get_mut(id) {
                result(entry);
            }
            tokens.remove(id);
        }
        self.persist(base_dir).await;
    }

    /// Süren indirmeler: (adet, ortalama yüzde). Menü çubuğu göstergesi için.
    pub async fn active_summary(&self) -> (usize, f32) {
        let map = self.items.lock().await;
        let active: Vec<f32> = map
            .values()
            .filter(|i| {
                matches!(
                    i.status,
                    DownloadStatus::Queued
                        | DownloadStatus::Downloading
                        | DownloadStatus::Converting
                )
            })
            .map(|i| i.progress.clamp(0.0, 100.0))
            .collect();
        let avg = if active.is_empty() {
            0.0
        } else {
            active.iter().sum::<f32>() / active.len() as f32
        };
        (active.len(), avg)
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

    /// Yarım kalan / iptal edilen / başarısız indirmeyi aynı ayarlarla yeniden başlatır.
    /// Diskte kalan parçalar korunur: HLS `.resume` kaydından, düz dosya Range ile kaldığı yerden sürer.
    pub async fn retry(&self, base_dir: PathBuf, id: &str) -> Result<DownloadItem, String> {
        self.ensure_loaded(&base_dir).await;
        let (title, delete_after_watch, req) = {
            let map = self.items.lock().await;
            let item = map.get(id).ok_or("indirme bulunamadı")?;
            if !matches!(
                item.status,
                DownloadStatus::Failed | DownloadStatus::Cancelled
            ) {
                return Err("bu indirme zaten sürüyor ya da tamamlandı".into());
            }
            let req = item
                .request
                .clone()
                .ok_or("bu indirme eski bir sürümle başlatılmış; oynatıcıdan yeniden indirin")?;
            (item.title.clone(), item.delete_after_watch, req)
        };
        self.start_download(
            base_dir,
            id.to_string(),
            title,
            req.url,
            req.referer,
            req.subtitle_url,
            req.max_mb,
            delete_after_watch,
            req.choice,
        )
        .await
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
        self.tokens.lock().await.remove(id);
        let Some(item) = self.items.lock().await.remove(id) else {
            return false;
        };
        if let Some(dir) = base_dir.as_deref() {
            self.persist(dir).await;
        }
        let folder = match item.kind {
            DownloadKind::Offline => "downloads",
            DownloadKind::Recording => "recordings",
        };
        let safe = sanitize_id(id);
        let job = base_dir
            .as_deref()
            .map(|dir| self.jobs.get(&job_key(&dir.join(folder), &safe)));
        // Süren görev durduktan sonra silinir; yoksa dosyayı yeniden yazardı.
        // Uzun süren dönüştürme arayüzü bekletmesin: silme arkada tamamlanır.
        let cleaning = tokio::spawn(async move {
            let _stopped = match &job {
                Some(job) => Some(job.lock().await),
                None => None,
            };
            if !item.file_path.is_empty() {
                let _ = tokio::fs::remove_file(&item.file_path).await;
            }
            if let Some(sub) = item.subtitle_path {
                let _ = tokio::fs::remove_file(sub).await;
            }
            for sub in item.subtitles {
                let _ = tokio::fs::remove_file(sub.path).await;
            }
            if let Some(dir) = base_dir.as_deref() {
                // Yarım kalan parçalar ve devam kayıtları: "<id>.part.ts", "<id>.audio0.part", "….resume".
                let prefix = format!("{safe}.");
                if let Ok(mut entries) = tokio::fs::read_dir(dir.join("downloads")).await {
                    while let Ok(Some(entry)) = entries.next_entry().await {
                        if entry.file_name().to_string_lossy().starts_with(&prefix) {
                            let _ = tokio::fs::remove_file(entry.path()).await;
                        }
                    }
                }
            }
        });
        let _ = tokio::time::timeout(Duration::from_secs(3), cleaning).await;
        true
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
        choice: crate::hlsdl::DownloadChoice,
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
            subtitles: Vec::new(),
            audio_labels: Vec::new(),
            quality: None,
            note: None,
            speed_bps: 0,
            eta_sec: None,
            request: Some(DownloadRequest {
                url: url.clone(),
                referer: referer.clone(),
                subtitle_url: subtitle_url.clone(),
                max_mb,
                choice: choice.clone(),
            }),
        };

        let token = Arc::new(CancelToken::default());
        // Önce anahtar: eski görev biterken yeni kaydı kendi sonucuyla ezmesin.
        self.tokens.lock().await.insert(id.clone(), token.clone());
        self.items.lock().await.insert(id.clone(), item.clone());
        self.persist(&base_dir).await;

        let mgr = self.clone();
        let job = self.jobs.get(&job_key(&dl_dir, &safe));
        let fresh = item.clone();
        let cap_bytes = max_mb
            .filter(|&m| m > 0)
            .map(|m| m.saturating_mul(1024 * 1024));
        tokio::spawn(async move {
            let _job = job.lock().await;
            mgr.renew(&id, &token, fresh).await;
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
                &choice,
            )
            .await;

            mgr.finish(&base_dir, &id, &token, |entry| match res {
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
            })
            .await;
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
            subtitles: Vec::new(),
            audio_labels: Vec::new(),
            quality: None,
            note: None,
            speed_bps: 0,
            eta_sec: None,
            request: None,
        };

        let token = Arc::new(CancelToken::default());
        // Önce anahtar: eski görev biterken yeni kaydı kendi sonucuyla ezmesin.
        self.tokens.lock().await.insert(id.clone(), token.clone());
        self.items.lock().await.insert(id.clone(), item.clone());
        self.persist(&base_dir).await;

        let mgr = self.clone();
        let job = self.jobs.get(&job_key(&rec_dir, &safe));
        let fresh = item.clone();
        tokio::spawn(async move {
            let _job = job.lock().await;
            mgr.renew(&id, &token, fresh).await;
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

            mgr.finish(&base_dir, &id, &token, |entry| match res {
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
            })
            .await;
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
    choice: &crate::hlsdl::DownloadChoice,
) -> Result<(), String> {
    if token.is_cancelled() {
        return Ok(());
    }
    if let Some(entry) = mgr.items.lock().await.get_mut(id) {
        entry.status = DownloadStatus::Downloading;
    }

    let existing_bytes = dir_size_bytes(dl_dir);
    if let Some(cap) = cap_bytes {
        if existing_bytes >= cap {
            return Err("Depolama sınırı dolu".into());
        }
    }

    // Subtitles first (small): every chosen one, or the stream's default.
    let mut subs: Vec<crate::hlsdl::TrackChoice> = choice.subtitles.clone();
    if subs.is_empty() {
        if let Some(raw) = subtitle_url.map(str::trim).filter(|s| !s.is_empty()) {
            subs.push(crate::hlsdl::TrackChoice {
                url: raw.to_string(),
                name: "Altyazı".into(),
                language: String::new(),
            });
        }
    }
    let mut saved = Vec::new();
    for (i, sub) in subs.iter().enumerate() {
        let Ok(sub_url) = Url::parse(sub.url.trim()) else {
            continue;
        };
        let sub_path = dl_dir.join(format!("{safe_id}.sub{i}.vtt"));
        if crate::hlsdl::fetch_subtitle(&sub_url, referer, &sub_path, &token.cancelled)
            .await
            .is_ok()
        {
            saved.push(SavedSubtitle {
                path: sub_path.display().to_string(),
                label: if sub.name.trim().is_empty() {
                    format!("Altyazı {}", i + 1)
                } else {
                    sub.name.clone()
                },
                language: sub.language.clone(),
            });
        }
    }
    if let Some(entry) = mgr.items.lock().await.get_mut(id) {
        entry.subtitle_path = saved.first().map(|s| s.path.clone());
        entry.subtitles = saved;
    }

    // Probe initial response to distinguish HLS playlist from direct MP4.
    // Whole film body: stream_client limits silence only, not total time.
    let opening = with_referer(net::stream_client().get(start_url.clone()), referer).send_site();
    let Some(opened) = unless_cancelled(&token.cancelled, opening).await else {
        return Ok(());
    };
    let mut resp = opened.map_err(|e| format!("akış açılamadı: {e}"))?;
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

    let Some(first) = unless_cancelled(&token.cancelled, resp.chunk()).await else {
        return Ok(());
    };
    let first_chunk = first
        .map_err(|e| format!("veri okunamadı: {e}"))?
        .unwrap_or_default();

    let looks_hls = ct.contains("mpegurl")
        || final_url.path().to_ascii_lowercase().ends_with(".m3u8")
        || String::from_utf8_lossy(&first_chunk)
            .trim_start_matches('\u{feff}')
            .trim_start()
            .starts_with("#EXTM3U");

    if looks_hls {
        drop(resp);
        let remaining = cap_bytes.map(|cap| cap.saturating_sub(existing_bytes));
        return run_hls_download(
            mgr, dl_dir, id, safe_id, &final_url, referer, remaining, token, choice,
        )
        .await;
    } else {
        // Direct progressive MP4 download.
        let out_path = dl_dir.join(format!("{safe_id}.mp4"));
        if let Some(entry) = mgr.items.lock().await.get_mut(id) {
            entry.file_path = out_path.display().to_string();
            entry.total_segments = 1;
        }
        // Önceki denemeden kalan dosya: sunucu Range destekliyorsa kalınan bayttan devam.
        let existing = tokio::fs::metadata(&out_path)
            .await
            .map(|m| m.len())
            .unwrap_or(0);
        if existing > 0 {
            let ranged = with_referer(net::stream_client().get(start_url.clone()), referer)
                .header(reqwest::header::RANGE, format!("bytes={existing}-"))
                .send_site()
                .await;
            if let Ok(r) = ranged {
                if r.status() == reqwest::StatusCode::PARTIAL_CONTENT {
                    let file = tokio::fs::OpenOptions::new()
                        .append(true)
                        .open(&out_path)
                        .await
                        .map_err(|e| format!("dosya açılamadı: {e}"))?;
                    let total_len = r.content_length().map(|l| l + existing);
                    return download_body(
                        mgr,
                        id,
                        &out_path,
                        file,
                        r,
                        existing,
                        total_len,
                        &start_url,
                        referer,
                        cap_bytes,
                        existing_bytes.saturating_sub(existing),
                        token,
                    )
                    .await;
                }
            }
        }
        let mut file = tokio::fs::File::create(&out_path)
            .await
            .map_err(|e| format!("dosya oluşturulamadı: {e}"))?;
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
        let cap_base = existing_bytes.saturating_sub(existing);
        download_body(
            mgr,
            id,
            &out_path,
            file,
            resp,
            written,
            content_len,
            &start_url,
            referer,
            cap_bytes,
            cap_base,
            token,
        )
        .await
    }
}

/// Writes a direct video's body to `file` (already holding `written` bytes).
/// A dropped connection is retried with `Range` from the bytes on disk for up to
/// five minutes (VPN switched off, network changing); the file is kept, so a
/// later "Devam et" continues from it too.
#[allow(clippy::too_many_arguments)]
async fn download_body(
    mgr: &DownloadManager,
    id: &str,
    out_path: &Path,
    mut file: tokio::fs::File,
    mut resp: reqwest::Response,
    mut written: u64,
    total_len: Option<u64>,
    start_url: &Url,
    referer: &str,
    cap_bytes: Option<u64>,
    cap_base: u64,
    token: &Arc<CancelToken>,
) -> Result<(), String> {
    const WAIT_FOR_NETWORK: Duration = Duration::from_secs(5 * 60);
    loop {
        let chunk = match unless_cancelled(&token.cancelled, resp.chunk()).await {
            None => {
                // Dosya kalır: "Devam et" buradan sürer.
                let _ = file.flush().await;
                return Ok(());
            }
            Some(Ok(Some(c))) => c,
            Some(Ok(None)) => break,
            Some(Err(e)) => {
                // Bağlantı koptu: ağ geri gelene kadar (en çok WAIT_FOR_NETWORK) kalınan bayttan
                // (Range) yeniden istenir. Bozuk yanıt bir daha okunmaz; yarım dosya bitmiş sayılmasın.
                let since = Instant::now();
                let mut tries = 0u32;
                loop {
                    if since.elapsed() > WAIT_FOR_NETWORK || token.is_cancelled() {
                        let _ = file.flush().await;
                        return Err(format!("bağlantı geri gelmedi: {e}"));
                    }
                    tries = (tries + 1).min(6);
                    let retry = unless_cancelled(&token.cancelled, async {
                        tokio::time::sleep(Duration::from_millis(800 * tries as u64)).await;
                        with_referer(net::stream_client().get(start_url.clone()), referer)
                            .header(reqwest::header::RANGE, format!("bytes={written}-"))
                            .send_site()
                            .await
                    })
                    .await;
                    match retry {
                        Some(Ok(r)) if r.status() == reqwest::StatusCode::PARTIAL_CONTENT => {
                            resp = r;
                            break;
                        }
                        Some(Ok(r)) if r.status().is_success() => {
                            // Sunucu Range desteklemiyor: baştan yaz.
                            file = tokio::fs::File::create(out_path)
                                .await
                                .map_err(|e| format!("dosya oluşturulamadı: {e}"))?;
                            written = 0;
                            resp = r;
                            break;
                        }
                        _ => {}
                    }
                }
                continue;
            }
        };
        written = written.saturating_add(chunk.len() as u64);
        if let Some(cap) = cap_bytes {
            if cap_base.saturating_add(written) > cap {
                drop(file);
                let _ = tokio::fs::remove_file(out_path).await;
                return Err("Depolama sınırı aşıldı".into());
            }
        }
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("diske yazılamadı: {e}"))?;
        if let Some(entry) = mgr.items.lock().await.get_mut(id) {
            entry.bytes_downloaded = written;
            if let Some(total_len) = total_len.filter(|&l| l > 0) {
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

        // Listedeki bütün parçalar hatırlanır: kısa tutulursa uzun (DVR) listenin
        // başı her turda "yeni" sayılıp yeniden iner.
        let remember = (segments.len() * 2).max(256);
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
            while seen_order.len() > remember {
                if let Some(old) = seen_order.pop_front() {
                    seen_set.remove(&old);
                }
            }

            if let Ok(resp) = with_referer(net::home_client().get(seg_url), referer)
                .timeout(DOWNLOAD_TIMEOUT)
                .send_site()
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

/// HLS: chosen quality + audio renditions → `.ts` parts → `.mp4` (remux).
#[allow(clippy::too_many_arguments)]
async fn run_hls_download(
    mgr: &DownloadManager,
    dl_dir: &Path,
    id: &str,
    safe_id: &str,
    url: &Url,
    referer: &str,
    max_bytes: Option<u64>,
    token: &Arc<CancelToken>,
    choice: &crate::hlsdl::DownloadChoice,
) -> Result<(), String> {
    use crate::hlsdl;
    let cancelled = &token.cancelled;
    let (_, main) =
        hlsdl::resolve_media(url, referer, choice.variant_url.as_deref(), cancelled).await?;
    if main.segments.is_empty() {
        return Err("HLS listesinde parça bulunamadı".into());
    }
    let quality = choice.quality.clone();

    // Audio renditions (dubs), each as its own media playlist.
    let mut audio_lists = Vec::new();
    for track in &choice.audio {
        let Ok(u) = Url::parse(track.url.trim()) else {
            continue;
        };
        let (_, pl) = hlsdl::resolve_media(&u, referer, None, cancelled).await?;
        if !pl.segments.is_empty() {
            audio_lists.push((track.clone(), pl));
        }
    }
    let fmp4 = main.is_fmp4();
    if fmp4 && !audio_lists.is_empty() {
        audio_lists.clear();
        if let Some(entry) = mgr.items.lock().await.get_mut(id) {
            entry.note = Some(
                "Bu yayında ayrı ses parçaları birleştirilemedi; yalnızca ana ses indirildi."
                    .into(),
            );
        }
    }

    let total = main.segments.len()
        + audio_lists
            .iter()
            .map(|(_, pl)| pl.segments.len())
            .sum::<usize>();
    if let Some(entry) = mgr.items.lock().await.get_mut(id) {
        entry.total_segments = total as u32;
        entry.quality = quality;
    }

    // Progress reporter.
    let progress = Arc::new(hlsdl::Progress::default());
    let finished = Arc::new(AtomicBool::new(false));
    {
        let (mgr, id, progress, finished) = (
            mgr.clone(),
            id.to_string(),
            Arc::clone(&progress),
            Arc::clone(&finished),
        );
        tokio::spawn(async move {
            // Speed over the last ~8 s: segments land in bursts of several MB,
            // so a per-tick rate swings between a few bytes and several MB/s.
            let mut samples: VecDeque<(Instant, u64)> = VecDeque::new();
            while !finished.load(Ordering::Relaxed) {
                tokio::time::sleep(Duration::from_millis(500)).await;
                if finished.load(Ordering::Relaxed) {
                    break;
                }
                let bytes = progress.bytes.load(Ordering::Relaxed);
                let now = Instant::now();
                samples.push_back((now, bytes));
                while samples.len() > 2 && now.duration_since(samples[0].0) > Duration::from_secs(8)
                {
                    samples.pop_front();
                }
                let (t0, b0) = samples[0];
                let dt = now.duration_since(t0).as_secs_f64();
                let speed = if dt > 0.0 {
                    bytes.saturating_sub(b0) as f64 / dt
                } else {
                    0.0
                };
                if let Some(entry) = mgr.items.lock().await.get_mut(&id) {
                    let done = progress.done.load(Ordering::Relaxed) as u32;
                    entry.completed_segments = done;
                    entry.bytes_downloaded = bytes;
                    entry.progress = (done as f32 / total.max(1) as f32 * 100.0).min(99.0);
                    entry.speed_bps = speed as u64;
                    // Parça başına ortalama boyuttan toplam tahmini → kalan süre.
                    entry.eta_sec = (done > 0 && speed > 1.0).then(|| {
                        let est_total = bytes as f64 / done as f64 * total as f64;
                        ((est_total - bytes as f64).max(0.0) / speed) as u64
                    });
                }
            }
        });
    }

    let main_part = dl_dir.join(format!(
        "{safe_id}.part.{}",
        if fmp4 { "mp4" } else { "ts" }
    ));
    let mut parts = vec![main_part.clone()];
    let result: Result<(), String> = async {
        hlsdl::fetch_track(&main, referer, &main_part, &progress, max_bytes, cancelled).await?;
        for (i, (_, pl)) in audio_lists.iter().enumerate() {
            let part = dl_dir.join(format!("{safe_id}.audio{i}.part"));
            parts.push(part.clone());
            hlsdl::fetch_track(pl, referer, &part, &progress, max_bytes, cancelled).await?;
        }
        Ok(())
    }
    .await;
    finished.store(true, Ordering::Relaxed);
    if let Some(entry) = mgr.items.lock().await.get_mut(id) {
        entry.completed_segments = progress.done.load(Ordering::Relaxed) as u32;
        entry.bytes_downloaded = progress.bytes.load(Ordering::Relaxed);
        entry.speed_bps = 0;
        entry.eta_sec = None;
    }
    if let Err(e) = result {
        // Yarım parçalar (ve .resume kayıtları) kalır: "Devam et" kaldığı yerden sürer.
        // Yalnız depolama sınırında silinir; yer açmak için zaten durduruldu.
        if e.contains("Depolama sınırı") {
            for p in &parts {
                let _ = tokio::fs::remove_file(p).await;
                let _ = tokio::fs::remove_file(hlsdl::resume_file(p)).await;
            }
        }
        return Err(e);
    }

    let final_mp4 = dl_dir.join(format!("{safe_id}.mp4"));
    if fmp4 {
        tokio::fs::rename(&main_part, &final_mp4)
            .await
            .map_err(|e| e.to_string())?;
        if let Some(entry) = mgr.items.lock().await.get_mut(id) {
            entry.file_path = final_mp4.display().to_string();
            entry.audio_labels = vec!["Orijinal".into()];
        }
        return Ok(());
    }

    // TS → MP4 (stream copy, no re-encoding).
    if let Some(entry) = mgr.items.lock().await.get_mut(id) {
        entry.status = DownloadStatus::Converting;
        entry.progress = 99.0;
    }
    let extra: Vec<crate::remux::AudioInput> = audio_lists
        .iter()
        .enumerate()
        .map(|(i, (track, _))| crate::remux::AudioInput {
            path: dl_dir.join(format!("{safe_id}.audio{i}.part")),
            language: crate::remux::mp4_language(if track.language.is_empty() {
                &track.name
            } else {
                &track.language
            }),
        })
        .collect();
    let labels: Vec<String> = std::iter::once("Orijinal".to_string())
        .chain(audio_lists.iter().map(|(t, _)| {
            if t.name.is_empty() {
                t.language.clone()
            } else {
                t.name.clone()
            }
        }))
        .collect();
    let (src, out) = (main_part.clone(), final_mp4.clone());
    let remuxed =
        tokio::task::spawn_blocking(move || crate::remux::remux_to_mp4(&src, "und", &extra, &out))
            .await
            .map_err(|e| e.to_string())?;
    match remuxed {
        Ok(info) => {
            for p in &parts {
                let _ = tokio::fs::remove_file(p).await;
            }
            if let Some(entry) = mgr.items.lock().await.get_mut(id) {
                entry.file_path = final_mp4.display().to_string();
                entry.quality = entry
                    .quality
                    .clone()
                    .or_else(|| (info.height > 0).then(|| format!("{}p", info.height)));
                let tracks = info.audio_tracks as usize;
                entry.audio_labels = labels
                    .into_iter()
                    .skip(usize::from(tracks <= audio_lists.len()))
                    .take(tracks)
                    .collect();
            }
        }
        Err(e) => {
            let _ = tokio::fs::remove_file(&final_mp4).await;
            let ts = dl_dir.join(format!("{safe_id}.ts"));
            tokio::fs::rename(&main_part, &ts)
                .await
                .map_err(|e| e.to_string())?;
            for p in parts.iter().skip(1) {
                let _ = tokio::fs::remove_file(p).await;
            }
            if let Some(entry) = mgr.items.lock().await.get_mut(id) {
                entry.file_path = ts.display().to_string();
                entry.note = Some(format!(
                    "MP4'e çevrilemedi ({e}); .ts olarak kaydedildi, uygulamada oynatılabilir."
                ));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Uygulama indirme sürerken kapandı: açılışta yalnız o indirme yeniden başlar;
    /// kullanıcının iptal ettiği beklemede kalır.
    #[tokio::test]
    async fn interrupted_downloads_restart_on_launch() {
        let base = std::env::temp_dir().join(format!("oz-dl-launch-{}", std::process::id()));
        std::fs::create_dir_all(base.join("downloads")).unwrap();
        let item = |id: &str, status: &str| {
            serde_json::json!({
                "id": id, "title": id, "kind": "offline", "status": status, "filePath": "",
                "bytesDownloaded": 0, "totalSegments": 0, "completedSegments": 0, "progress": 0.0,
                "deleteAfterWatch": false, "createdAt": 1,
                // Ulaşılamaz adres: yeniden başlatılan indirme ağa gitmeden düşer.
                "request": {"url": "http://127.0.0.1:9/a.m3u8", "referer": ""}
            })
        };
        let index = serde_json::json!([item("suren", "downloading"), item("iptal", "cancelled")]);
        std::fs::write(base.join("downloads").join(INDEX_FILE), index.to_string()).unwrap();

        let mgr = DownloadManager::default();
        mgr.resume_interrupted(base.clone()).await;
        let list = mgr.list(None).await;
        let status = |id: &str| list.iter().find(|d| d.id == id).unwrap().status;
        assert!(matches!(
            status("suren"),
            DownloadStatus::Queued | DownloadStatus::Downloading | DownloadStatus::Failed
        ));
        assert!(
            list.iter()
                .find(|d| d.id == "suren")
                .unwrap()
                .error
                .as_deref()
                != Some(INTERRUPTED)
        );
        assert_eq!(status("iptal"), DownloadStatus::Cancelled);
        let _ = std::fs::remove_dir_all(&base);
    }

    /// Yavaş video sunucusu: 400 baytı 20'şer bayt gönderir, Range'e uyar.
    async fn slow_video() -> String {
        use tokio::io::AsyncReadExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/film.mp4", listener.local_addr().unwrap());
        tokio::spawn(async move {
            while let Ok((mut sock, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 4096];
                    let n = sock.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]).to_ascii_lowercase();
                    let from: usize = req
                        .split("range: bytes=")
                        .nth(1)
                        .and_then(|r| r.split('-').next()?.parse().ok())
                        .unwrap_or(0);
                    let status = if from > 0 { "206 Partial" } else { "200 OK" };
                    let head = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: video/mp4\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        400 - from
                    );
                    let _ = sock.write_all(head.as_bytes()).await;
                    let body: Vec<u8> = (0..400).map(|i| (i % 251) as u8).collect();
                    for part in body[from..].chunks(20) {
                        if sock.write_all(part).await.is_err() {
                            return;
                        }
                        tokio::time::sleep(Duration::from_millis(30)).await;
                    }
                });
            }
        });
        url
    }

    async fn start(mgr: &DownloadManager, base: &Path, url: &str) {
        mgr.start_download(
            base.to_path_buf(),
            "film".into(),
            "Film".into(),
            url.into(),
            String::new(),
            None,
            None,
            false,
            Default::default(),
        )
        .await
        .unwrap();
    }

    async fn wait_for(mgr: &DownloadManager, what: impl Fn(&DownloadItem) -> bool) -> DownloadItem {
        for _ in 0..300 {
            if let Some(item) = mgr.list(None).await.into_iter().find(|i| what(i)) {
                return item;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("beklenen durum gelmedi: {:?}", mgr.list(None).await);
    }

    /// Sürerken yeniden başlatılan indirme: eski görev yeninin kaydını, iptal
    /// anahtarını ve dosyasını bozmaz.
    #[tokio::test]
    async fn restarted_download_is_not_touched_by_the_old_task() {
        let base = std::env::temp_dir().join(format!("oz-dl-restart-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let url = slow_video().await;
        let mgr = DownloadManager::default();
        start(&mgr, &base, &url).await;
        wait_for(&mgr, |i| i.bytes_downloaded > 40).await;
        start(&mgr, &base, &url).await;
        // Eski görev bitti, yenisi hâlâ iptal edilebilir durumda.
        wait_for(&mgr, |i| i.bytes_downloaded > 100).await;
        assert!(mgr.tokens.lock().await.contains_key("film"));
        let done = wait_for(&mgr, |i| i.status == DownloadStatus::Completed).await;
        let expected: Vec<u8> = (0..400).map(|i| (i % 251) as u8).collect();
        assert_eq!(std::fs::read(&done.file_path).unwrap(), expected);
        assert!(!mgr.tokens.lock().await.contains_key("film"));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn deleting_a_running_download_leaves_no_file() {
        let base = std::env::temp_dir().join(format!("oz-dl-delete-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let url = slow_video().await;
        let mgr = DownloadManager::default();
        start(&mgr, &base, &url).await;
        wait_for(&mgr, |i| i.bytes_downloaded > 40).await;
        assert!(mgr.delete(Some(base.clone()), "film").await);
        let left: Vec<String> = std::fs::read_dir(base.join("downloads"))
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(left, [INDEX_FILE]);
        let _ = std::fs::remove_dir_all(&base);
    }

    /// Açılışta aynı anda gelen iki istek de dolu listeyi görür; dönüştürürken
    /// kapanan indirme "sürüyor" diye takılı kalmaz.
    #[tokio::test]
    async fn every_caller_waits_for_the_index() {
        let base = std::env::temp_dir().join(format!("oz-dl-load-{}", std::process::id()));
        std::fs::create_dir_all(base.join("downloads")).unwrap();
        let index: Vec<_> = (0..200)
            .map(|i| {
                serde_json::json!({
                    "id": format!("f{i}"), "title": "F", "kind": "offline", "status": "converting",
                    "filePath": "", "bytesDownloaded": 0, "totalSegments": 0,
                    "completedSegments": 0, "progress": 0.0, "deleteAfterWatch": false,
                    "createdAt": 1
                })
            })
            .collect();
        std::fs::write(
            base.join("downloads").join(INDEX_FILE),
            serde_json::to_vec(&index).unwrap(),
        )
        .unwrap();
        let mgr = DownloadManager::default();
        let (a, b) = tokio::join!(mgr.list(Some(base.clone())), mgr.list(Some(base.clone())));
        assert_eq!((a.len(), b.len()), (200, 200));
        assert!(a.iter().all(|i| i.status == DownloadStatus::Failed));
        let _ = std::fs::remove_dir_all(&base);
    }

    /// 256'dan uzun canlı liste: her parça bir kez iner.
    #[tokio::test]
    async fn long_live_playlist_is_recorded_once() {
        use std::sync::atomic::AtomicUsize;
        const SEGMENTS: usize = 300;
        let segments = Arc::new(AtomicUsize::new(0));
        let polls = Arc::new(AtomicUsize::new(0));
        let app = {
            let (segments, polls) = (Arc::clone(&segments), Arc::clone(&polls));
            axum::Router::new()
                .route(
                    "/live.m3u8",
                    axum::routing::get(move || {
                        // Üçüncü okumada yayın biter.
                        let end = polls.fetch_add(1, Ordering::SeqCst) >= 2;
                        async move {
                            let mut list = String::from("#EXTM3U\n#EXT-X-TARGETDURATION:2\n");
                            for i in 0..SEGMENTS {
                                list.push_str(&format!("#EXTINF:2,\n/seg/{i}\n"));
                            }
                            if end {
                                list.push_str("#EXT-X-ENDLIST\n");
                            }
                            list
                        }
                    }),
                )
                .route(
                    "/seg/:i",
                    axum::routing::get(move || {
                        segments.fetch_add(1, Ordering::SeqCst);
                        async { "x" }
                    }),
                )
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/live.m3u8", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await });
        let out = std::env::temp_dir().join(format!("oz-rec-{}.ts", std::process::id()));
        let written = run_iptv_recording(
            &DownloadManager::default(),
            "k",
            Url::parse(&url).unwrap(),
            "",
            &out,
            None,
            &Arc::new(CancelToken::default()),
        )
        .await
        .unwrap();
        let _ = std::fs::remove_file(&out);
        assert_eq!(segments.load(Ordering::SeqCst), SEGMENTS);
        assert_eq!(written, SEGMENTS as u64);
    }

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
