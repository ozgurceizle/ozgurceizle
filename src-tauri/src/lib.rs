pub mod aggregator;
pub mod cast;
pub mod cloudflare;
pub mod debrid;
pub mod discord;
pub mod dns;
pub mod download;
pub mod embeds;
pub mod health;
pub mod hlsdl;
pub mod iptv;
pub mod live;
pub mod meta;
pub mod models;
pub mod net;
pub mod providers;
pub mod proxy;
pub mod remote;
pub mod remux;
pub mod sites;
pub mod subtitles;
pub mod tmdb;
pub mod together;
pub mod transfer;
#[cfg(desktop)]
mod tray;
pub mod tvpage;

use std::collections::BTreeMap;
use std::sync::Arc;

use tauri::State;

use aggregator::Aggregator;
use models::{EpisodeItem, MediaItem, ProviderInfo, StreamResult, SubtitleTrack};
use proxy::StreamProxy;

pub struct AppState {
    aggregator: Arc<Aggregator>,
    proxy: StreamProxy,
}

impl AppState {
    /// Routes posters through the local `/img` proxy (adds Referer + caching).
    fn proxify_items(&self, items: Vec<MediaItem>) -> Vec<MediaItem> {
        items.into_iter().map(|i| self.proxify_item(i)).collect()
    }

    fn proxify_item(&self, mut item: MediaItem) -> MediaItem {
        if !item.poster.is_empty() {
            item.poster = self.proxy.proxy_image_url(&item.poster, Some(&item.url));
        }
        item
    }

    fn proxify_subs(&self, subs: &mut [SubtitleTrack], referer: &str) {
        for s in subs {
            s.file = self.proxy.proxy_subtitle_url(&s.file, Some(referer));
        }
    }

    /// Rewrites stream and subtitle URLs so the webview plays them through the
    /// local proxy (CORS, Referer/Origin, HLS rewriting, SRT -> WebVTT).
    async fn proxify_stream(&self, mut res: StreamResult) -> StreamResult {
        self.proxy.set_active_referer(&res.referer).await;
        let top_referer = res.referer.clone();
        for v in &mut res.sources {
            let referer = if v.referer.is_empty() {
                top_referer.clone()
            } else {
                v.referer.clone()
            };
            v.stream_url = self.proxy.proxy_stream_url(&v.stream_url, Some(&referer));
            self.proxify_subs(&mut v.subtitles, &referer);
        }
        res.stream_url = self
            .proxy
            .proxy_stream_url(&res.stream_url, Some(&top_referer));
        self.proxify_subs(&mut res.subtitles, &top_referer);
        res
    }
}

/// Birlikte İzle: birlikteizlee.com'u sistem tarayıcısında açar (adres sabit;
/// başlık verilirse o adla yeni film odası).
#[tauri::command]
fn open_watch_together(title: Option<String>) -> Result<(), String> {
    together::open(title.as_deref())
}

#[tauri::command]
fn suggest_site(site: String, note: Option<String>) -> Result<(), String> {
    if site.trim().is_empty() {
        return Err("site adresi boş".into());
    }
    together::open_url(together::site_suggestion_url(&site, note.as_deref().unwrap_or("")).as_str())
}

#[tauri::command]
fn get_providers(state: State<'_, AppState>) -> Vec<ProviderInfo> {
    state.aggregator.provider_infos()
}

#[tauri::command]
async fn get_popular(
    state: State<'_, AppState>,
    force_refresh: Option<bool>,
) -> Result<Vec<MediaItem>, String> {
    let items = state
        .aggregator
        .popular_all(force_refresh.unwrap_or(false))
        .await;
    Ok(state.proxify_items(items))
}

#[tauri::command]
async fn search_media(state: State<'_, AppState>, query: String) -> Result<Vec<MediaItem>, String> {
    let items = state.aggregator.search_all(&query).await;
    Ok(state.proxify_items(items))
}

#[tauri::command]
async fn get_media_details(
    state: State<'_, AppState>,
    item: MediaItem,
) -> Result<Option<MediaItem>, String> {
    if iptv::is_iptv_provider(&item.provider_id) {
        let poster = item.poster.clone();
        let mut details = iptv::vod_details(item).await?;
        // The poster is already a proxy address; keep it as it is.
        details.poster = poster;
        return Ok(Some(details));
    }
    Ok(state
        .aggregator
        .details(&item)
        .await
        .map(|d| state.proxify_item(d)))
}

#[tauri::command]
async fn extract_movie_stream(
    state: State<'_, AppState>,
    item: MediaItem,
    force_refresh: Option<bool>,
) -> Result<Option<StreamResult>, String> {
    if iptv::is_iptv_provider(&item.provider_id) {
        return match iptv::vod_stream(&item.url) {
            Some(res) => Ok(Some(state.proxify_stream(res).await)),
            None => Ok(None),
        };
    }
    match state
        .aggregator
        .movie_stream(&item, force_refresh.unwrap_or(false))
        .await
    {
        Some(res) => Ok(Some(state.proxify_stream(res).await)),
        None => Ok(None),
    }
}

#[tauri::command]
async fn extract_episode_stream(
    state: State<'_, AppState>,
    series: MediaItem,
    episode: EpisodeItem,
    force_refresh: Option<bool>,
) -> Result<Option<StreamResult>, String> {
    if iptv::is_iptv_provider(&series.provider_id) {
        return match iptv::vod_stream(&episode.url) {
            Some(res) => Ok(Some(state.proxify_stream(res).await)),
            None => Ok(None),
        };
    }
    match state
        .aggregator
        .episode_stream(&series, &episode, force_refresh.unwrap_or(false))
        .await
    {
        Some(res) => Ok(Some(state.proxify_stream(res).await)),
        None => Ok(None),
    }
}

/// Free-to-air Turkish live channels; stream and logo URLs go through the
/// local proxy like everything else (CORS, Referer, HLS rewriting).
#[tauri::command]
async fn live_channels(
    state: State<'_, AppState>,
    force_refresh: Option<bool>,
) -> Result<Vec<live::LiveChannel>, String> {
    let list = live::channels(force_refresh.unwrap_or(false)).await?;
    Ok(proxify_channels(&state, list))
}

fn proxify_channels(state: &AppState, list: Vec<live::LiveChannel>) -> Vec<live::LiveChannel> {
    list.into_iter()
        .map(|mut c| {
            let referer = if c.referer.is_empty() {
                None
            } else {
                Some(c.referer.as_str())
            };
            let user_agent = if c.user_agent.is_empty() {
                None
            } else {
                Some(c.user_agent.as_str())
            };
            c.url = state
                .proxy
                .proxy_stream_url_with_ua(&c.url, referer, user_agent);
            if !c.logo.is_empty() {
                c.logo = state.proxy.proxy_image_url(&c.logo, None);
            }
            c
        })
        .collect()
}

/// The user's own IPTV list (M3U address / pasted text, or Xtream Codes
/// login). Credentials only travel from this device to the user's server.
#[tauri::command]
async fn iptv_load(
    state: State<'_, AppState>,
    source: iptv::IptvSource,
    force_refresh: Option<bool>,
) -> Result<iptv::IptvList, String> {
    let mut list = iptv::load(source, force_refresh.unwrap_or(false)).await?;
    list.channels = proxify_channels(&state, std::mem::take(&mut list.channels));
    Ok(list)
}

/// "Now / next" from an XMLTV guide (plain or .gz), cached on disk for a day.
#[tauri::command]
async fn iptv_epg<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    url: String,
    channels: Vec<iptv::EpgQuery>,
    force_refresh: Option<bool>,
) -> Result<std::collections::HashMap<String, Vec<iptv::Programme>>, String> {
    use tauri::Manager;
    let dir = app.path().app_cache_dir().ok();
    iptv::epg(&url, channels, dir, force_refresh.unwrap_or(false)).await
}

/// Builds a proxied catch-up / timeshift stream URL for an IPTV channel.
#[tauri::command]
fn iptv_catchup_url(
    state: State<'_, AppState>,
    channel_url: String,
    catchup_mode: Option<String>,
    catchup_source: Option<String>,
    start_ts: i64,
    duration_sec: u32,
) -> Result<String, String> {
    let (raw_url, referer, user_agent) = state.proxy.unwrap_proxied_url(&channel_url);
    let catchup = iptv::build_catchup_url(
        &raw_url,
        catchup_mode.as_deref(),
        catchup_source.as_deref(),
        start_ts,
        duration_sec,
    )?;
    Ok(state
        .proxy
        .proxy_stream_url_with_ua(&catchup, referer.as_deref(), user_agent.as_deref()))
}

/// Probes user IPTV channels with bounded concurrency + short timeout.
/// Returns `id -> is_alive` so the UI can mark dead channels without hiding them.
#[tauri::command]
async fn iptv_check_channels(
    state: State<'_, AppState>,
    channels: Vec<iptv::ChannelProbe>,
) -> Result<std::collections::HashMap<String, bool>, String> {
    let resolved = channels
        .into_iter()
        .map(|probe| {
            let (id, url, referer, user_agent) = probe.into_parts();
            let (raw_url, p_ref, p_ua) = state.proxy.unwrap_proxied_url(&url);
            let final_ref = if !referer.trim().is_empty() {
                referer
            } else {
                p_ref.unwrap_or_default()
            };
            let final_ua = if !user_agent.trim().is_empty() {
                user_agent
            } else {
                p_ua.unwrap_or_default()
            };
            (id, raw_url, final_ref, final_ua)
        })
        .collect();
    Ok(iptv::check_channels(resolved).await)
}

/// Films and series of the user's IPTV list (Xtream VOD, or M3U file entries).
#[tauri::command]
async fn iptv_vod(
    state: State<'_, AppState>,
    source: iptv::IptvSource,
    force_refresh: Option<bool>,
) -> Result<Vec<iptv::IptvVodItem>, String> {
    let items = iptv::vod(source, force_refresh.unwrap_or(false)).await?;
    Ok(items
        .into_iter()
        .map(|mut v| {
            v.item = state.proxify_item(v.item);
            v
        })
        .collect())
}

/// Device-to-device transfer on the local network (see transfer.rs).
#[tauri::command]
async fn transfer_receive_start() -> Result<transfer::ReceiveInfo, String> {
    transfer::receive_start().await
}

#[tauri::command]
async fn transfer_receive_poll() -> Option<String> {
    transfer::receive_poll().await
}

#[tauri::command]
async fn transfer_receive_stop() {
    transfer::receive_stop().await
}

/// Writes a backup (lists, history, followed series) to the Downloads folder
/// and returns the full path. `name` is a bare file name chosen by the page.
#[tauri::command]
fn save_backup<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    name: String,
    contents: String,
) -> Result<String, String> {
    use tauri::Manager;
    if name.is_empty() || name.contains(['/', '\\', ':']) || !name.ends_with(".json") {
        return Err("geçersiz dosya adı".into());
    }
    let dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().document_dir())
        .or_else(|_| app.path().app_data_dir())
        .map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(name);
    std::fs::write(&path, contents).map_err(|e| format!("yazılamadı: {e}"))?;
    Ok(path.display().to_string())
}

#[tauri::command]
async fn transfer_send(code: String, payload: String) -> Result<(), String> {
    transfer::send(&code, payload).await
}

/// Genres, cast, director, runtime and plot from the titles' own pages.
#[tauri::command]
async fn media_meta(
    requests: Vec<meta::MetaRequest>,
) -> std::collections::HashMap<String, meta::MediaMeta> {
    meta::fetch_many(requests).await
}

#[tauri::command]
async fn tmdb_request(
    app: tauri::AppHandle,
    key: String,
    path: String,
    params: BTreeMap<String, String>,
) -> Result<serde_json::Value, String> {
    tmdb::request(&app, key, path, params).await
}

/// Chromecast: devices on the local network.
#[tauri::command]
async fn cast_discover() -> Result<Vec<cast::CastDevice>, String> {
    cast::discover(3500).await
}

/// Sends a stream (one of the proxy's local URLs) to a Cast device. The URL is
/// turned into the proxy's LAN door address so the TV can open it.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn cast_play(
    state: State<'_, AppState>,
    device: cast::CastDevice,
    url: String,
    title: String,
    poster: Option<String>,
    is_hls: bool,
    is_live: Option<bool>,
    start_at: Option<f64>,
) -> Result<(), String> {
    let lan_url = state.proxy.lan_url(&url).await?;
    let poster = match poster.filter(|p| !p.is_empty()) {
        Some(p) => state.proxy.lan_url(&p).await.unwrap_or_default(),
        None => String::new(),
    };
    cast::play(
        device,
        cast::LoadRequest {
            url: lan_url,
            content_type: if is_hls {
                "application/x-mpegurl".into()
            } else {
                "video/mp4".into()
            },
            title,
            poster,
            is_live: is_live.unwrap_or(false),
            start_at: start_at.unwrap_or(0.0),
        },
    )
    .await
}

/// "play", "pause", "stop" or "seek" (with `seconds`).
#[tauri::command]
async fn cast_command(action: String, seconds: Option<f64>) -> Result<(), String> {
    let cmd = match action.as_str() {
        "play" => cast::Command::Play,
        "pause" => cast::Command::Pause,
        "stop" => cast::Command::Stop,
        "seek" => cast::Command::Seek(seconds.unwrap_or(0.0)),
        other => return Err(format!("bilinmeyen komut: {other}")),
    };
    cast::command(cmd).await
}

#[tauri::command]
async fn cast_status() -> cast::CastStatus {
    cast::status().await
}

/// TV page: opens the LAN door and returns the address to open on the TV.
#[tauri::command]
async fn tv_page_start(state: State<'_, AppState>, code: String) -> Result<String, String> {
    if code.len() < 4 || !code.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("geçersiz TV kodu".into());
    }
    tvpage::set_code(Some(&code)).await;
    let (base, _) = state.proxy.lan_door().await?;
    Ok(format!("{base}/tv/{code}"))
}

/// TV page off: its address stops working.
#[tauri::command]
async fn tv_page_stop() {
    tvpage::set_code(None).await
}

#[tauri::command]
async fn tv_page_clients() -> Vec<tvpage::TvClient> {
    tvpage::clients().await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn tv_page_play(
    state: State<'_, AppState>,
    target: String,
    url: String,
    title: String,
    poster: Option<String>,
    is_hls: bool,
    is_live: Option<bool>,
    start_at: Option<f64>,
) -> Result<(), String> {
    let lan_url = state.proxy.lan_url(&url).await?;
    let poster = match poster.filter(|p| !p.is_empty()) {
        Some(p) => state.proxy.lan_url(&p).await.unwrap_or_default(),
        None => String::new(),
    };
    tvpage::play(tvpage::TvMedia {
        url: lan_url,
        title,
        poster,
        is_hls,
        is_live: is_live.unwrap_or(false),
        start_at: start_at.unwrap_or(0.0),
        target,
    })
    .await;
    Ok(())
}

#[tauri::command]
async fn tv_page_command(action: String, seconds: Option<f64>) {
    tvpage::command(&action, seconds.unwrap_or(0.0)).await
}

#[tauri::command]
async fn tv_page_session() -> serde_json::Value {
    tvpage::session().await
}

/// Where releases are published; the update check reads the newest one.
const RELEASES_API: &str = "https://api.github.com/repos/ozgurceizle/ozgurceizle/releases/latest";

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ReleaseAsset {
    name: String,
    url: String,
    size: u64,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct LatestRelease {
    version: String,
    notes: String,
    page_url: String,
    assets: Vec<ReleaseAsset>,
}

/// The newest published GitHub release. Android uses it to find the APK to
/// install; desktop updates go through the signed Tauri updater instead.
#[tauri::command]
async fn latest_release() -> Result<LatestRelease, String> {
    let resp = net::client()
        .get(RELEASES_API)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "Ozgurceizle-Updater")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("GitHub {}", resp.status()));
    }
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let text = |key: &str| json[key].as_str().unwrap_or_default().to_string();
    let assets = json["assets"]
        .as_array()
        .map(|list| {
            list.iter()
                .map(|a| ReleaseAsset {
                    name: a["name"].as_str().unwrap_or_default().to_string(),
                    url: a["browser_download_url"]
                        .as_str()
                        .unwrap_or_default()
                        .to_string(),
                    size: a["size"].as_u64().unwrap_or_default(),
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(LatestRelease {
        version: text("tag_name").trim_start_matches('v').to_string(),
        notes: text("body"),
        page_url: text("html_url"),
        assets,
    })
}

/// The registered panic shortcut ("F9"), shown in the UI; `None` on mobile or
/// when no shortcut could be registered.
#[derive(Default)]
pub struct PanicShortcut(std::sync::Mutex<Option<String>>);

/// YouTube Data API key from settings; empty goes back to the built-in one. With a key the
/// official channels list far more than the 30 videos their public feeds give.
#[tauri::command]
fn set_youtube_key(key: String) {
    providers::youtube::set_api_key(&key);
}

/// Debrid hizmeti ve anahtarı (ayarlardan); boş anahtar debridi kapatır.
#[tauri::command]
fn set_debrid(service: String, token: String) {
    debrid::configure(&service, &token);
}

/// Debrid anahtarını dener; hesap adını ve üyelik durumunu verir.
#[tauri::command]
async fn debrid_account(service: String, token: String) -> Result<debrid::Account, String> {
    debrid::account(&service, &token).await
}

/// Sitelerin sağlık durumu (puan, deneme sayısı, dinlenme süresi).
#[tauri::command]
fn provider_health() -> Vec<health::HealthInfo> {
    health::snapshot()
}

/// İnternetten altyazı arar (OpenSubtitles, kullanıcının anahtarıyla).
#[tauri::command]
async fn subtitle_search(
    key: String,
    query: subtitles::SubtitleQuery,
) -> Result<Vec<subtitles::SubtitleHit>, String> {
    subtitles::search(&key, &query).await
}

/// Seçilen altyazının metni.
#[tauri::command]
async fn subtitle_download(key: String, file_id: u64) -> Result<String, String> {
    subtitles::download(&key, file_id).await
}

#[tauri::command]
fn panic_shortcut(state: State<'_, PanicShortcut>) -> Option<String> {
    state.0.lock().ok().and_then(|s| s.clone())
}

/// Replaces the panic shortcut ("Ctrl+Shift+H", "F9"); an empty string turns
/// it off. Returns the shortcut now in use. On failure the old one stays.
#[tauri::command]
fn set_panic_shortcut(
    app: tauri::AppHandle,
    state: State<'_, PanicShortcut>,
    shortcut: String,
) -> Result<Option<String>, String> {
    #[cfg(desktop)]
    {
        panic_key::replace(&app, &state, &shortcut)
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, state, shortcut);
        Err("Panik tuşu yalnızca masaüstünde var".into())
    }
}

/// Persistent hidden WebView fetch engine for Cloudflare-protected sites (`cloudflare.rs`).
///
/// Each protected host gets a hidden window (`cf-<slug>`) loaded at its origin.
/// Requests execute via same-origin `fetch()` inside that WebView so they use
/// the real browser TLS stack and cookies. Results return over a minimal
/// inlined Tauri plugin (`cf-bridge`, command `cf_result`) whose capability
/// (`capabilities/cf-fetch.json`) is scoped strictly to `cf-*` windows and
/// exposes zero other app or core commands. Every call is authenticated with a
/// per-request 128-bit random token.
#[cfg(desktop)]
mod cf_window {
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    use once_cell::sync::Lazy;
    use serde::{Deserialize, Serialize};
    use tauri::{
        AppHandle, Manager, Runtime, Webview, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    };
    use tokio::sync::oneshot;
    use url::Url;

    use crate::cloudflare::{EmbedResolver, FetchRequest, FetchResponse, Fetcher};
    use crate::models::{StreamResult, SubtitleTrack};

    const SHOW_AFTER: Duration = Duration::from_secs(5);
    const GIVE_UP: Duration = Duration::from_secs(120);
    const PROBE_TIMEOUT: Duration = Duration::from_millis(2500);
    const FETCH_TIMEOUT: Duration = Duration::from_secs(20);
    const EMBED_TIMEOUT: Duration = Duration::from_secs(12);

    type PendingMap = HashMap<u64, (String, oneshot::Sender<BridgePayload>)>;

    static NEXT_ID: AtomicU64 = AtomicU64::new(1);
    /// Aynı anda en çok kaç site doğrulama aşamasında (yükleniyor ya da doğrulama bekliyor)
    /// pencere tutabilir. Doğrulama sayfası açık kaldıkça bellek tüketir; açılışta sekiz
    /// sitenin penceresi birden açılınca toplam birkaç GB'ı buluyordu.
    const MAX_VERIFYING: usize = 2;
    /// Yer açılması en çok bu kadar beklenir; açılmazsa istek sonuçsuz döner (çağıran
    /// sıradaki kaynağa geçer) ve site `VERIFY_QUEUE_RETRY_AFTER` sonra yeniden denenir.
    const VERIFY_QUEUE_WAIT: Duration = Duration::from_secs(20);
    const VERIFY_QUEUE_RETRY_AFTER: Duration = Duration::from_secs(30);
    /// Hazır (gizli) pencere bu kadar süre kullanılmazsa kapatılır. Çerezler web görünümü
    /// profilinde kaldığı için sonraki istek pencereyi yeniden açar.
    const READY_IDLE_CLOSE: Duration = Duration::from_secs(5 * 60);
    const IDLE_SWEEP_EVERY: Duration = Duration::from_secs(30);

    static VERIFY_SLOTS: Lazy<tokio::sync::Semaphore> =
        Lazy::new(|| tokio::sync::Semaphore::new(MAX_VERIFYING));
    static SITES: Lazy<Mutex<SiteWindows>> = Lazy::new(Default::default);
    static SWEEPER_STARTED: AtomicBool = AtomicBool::new(false);

    /// Hangi sitenin hazır penceresi var, en son ne zaman kullanıldı; hangi site sırada
    /// yer bulamadığı için kısa süreliğine atlanıyor.
    #[derive(Default)]
    struct SiteWindows {
        ready: HashMap<String, Instant>,
        queue_skip: HashMap<String, Instant>,
    }

    impl SiteWindows {
        /// Hazır pencere varsa kullanım zamanını yeniler.
        fn checkout(&mut self, site: &str, now: Instant) -> bool {
            match self.ready.get_mut(site) {
                Some(used) => {
                    *used = now;
                    true
                }
                None => false,
            }
        }

        fn is_ready(&self, site: &str) -> bool {
            self.ready.contains_key(site)
        }

        fn mark_ready(&mut self, site: &str, now: Instant) {
            self.ready.insert(site.to_string(), now);
            self.queue_skip.remove(site);
        }

        fn forget(&mut self, site: &str) {
            self.ready.remove(site);
        }

        fn clear(&mut self) {
            self.ready.clear();
            self.queue_skip.clear();
        }

        /// `idle` süresince kullanılmamış siteleri kayıttan çıkarıp döndürür.
        fn take_idle(&mut self, now: Instant, idle: Duration) -> Vec<String> {
            let stale: Vec<String> = self
                .ready
                .iter()
                .filter(|(_, used)| now.saturating_duration_since(**used) >= idle)
                .map(|(site, _)| site.clone())
                .collect();
            for site in &stale {
                self.ready.remove(site);
            }
            stale
        }

        fn skip_queue(&mut self, site: &str, now: Instant) {
            self.queue_skip.insert(site.to_string(), now);
        }

        fn is_queue_skipped(&mut self, site: &str, now: Instant, retry_after: Duration) -> bool {
            self.queue_skip
                .retain(|_, at| now.saturating_duration_since(*at) < retry_after);
            self.queue_skip.contains_key(site)
        }
    }

    fn sites() -> std::sync::MutexGuard<'static, SiteWindows> {
        SITES.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Kullanılmayan hazır pencereleri kapatan döngü; ilk pencere hazır olunca bir kez başlar.
    fn start_idle_sweeper(app: &AppHandle) {
        if SWEEPER_STARTED.swap(true, Ordering::SeqCst) {
            return;
        }
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(IDLE_SWEEP_EVERY).await;
                let idle = sites().take_idle(Instant::now(), READY_IDLE_CLOSE);
                for site in idle {
                    // Sitenin kilidi alınır: o sırada pencere yeniden açılıyorsa yenisi kapatılmaz.
                    let lock = crate::cloudflare::lock_for(&site);
                    let _guard = lock.lock().await;
                    if sites().is_ready(&site) {
                        continue;
                    }
                    if let Some(window) = app.get_webview_window(&window_label(&site)) {
                        let _ = window.close();
                    }
                }
            }
        });
    }
    static PENDING: Lazy<Mutex<PendingMap>> = Lazy::new(Default::default);

    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct BridgePayload {
        id: u64,
        token: String,
        status: u16,
        body: String,
        #[serde(default)]
        final_url: String,
        #[serde(default)]
        error: Option<String>,
    }

    #[tauri::command]
    fn cf_result<R: Runtime>(webview: Webview<R>, payload: BridgePayload) {
        if !webview.label().starts_with("cf-") {
            return;
        }
        let sender = {
            let Ok(mut map) = PENDING.lock() else {
                return;
            };
            let matches = map
                .get(&payload.id)
                .is_some_and(|(tok, _)| tok == &payload.token);
            if !matches {
                return;
            }
            map.remove(&payload.id).map(|(_, tx)| tx)
        };
        if let Some(tx) = sender {
            let _ = tx.send(payload);
        }
    }

    pub fn bridge_plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
        tauri::plugin::Builder::new("cf-bridge")
            .invoke_handler(tauri::generate_handler![cf_result])
            .build()
    }

    pub fn fetcher(app: AppHandle) -> Fetcher {
        Arc::new(move |req: FetchRequest| {
            let app = app.clone();
            Box::pin(async move { execute_fetch(app, req).await })
        })
    }

    pub fn embed_resolver(app: AppHandle) -> EmbedResolver {
        Arc::new(move |embed_url: String, referer_url: String| {
            let app = app.clone();
            Box::pin(async move { resolve_embed_via_iframe(app, embed_url, referer_url).await })
        })
    }

    pub fn close_all(app: &AppHandle) {
        sites().clear();
        for (label, window) in app.webview_windows() {
            if label.starts_with("cf-") {
                let _ = window.close();
            }
        }
    }

    fn window_label(site: &str) -> String {
        let slug: String = site
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() {
                    c.to_ascii_lowercase()
                } else {
                    '-'
                }
            })
            .collect();
        format!("cf-{slug}")
    }

    fn random_token() -> String {
        let mut bytes = [0u8; 16];
        if getrandom::getrandom(&mut bytes).is_err() {
            let fallback = NEXT_ID.fetch_add(1, Ordering::Relaxed);
            bytes[..8].copy_from_slice(&fallback.to_le_bytes());
        }
        hex::encode(bytes)
    }

    fn register_pending() -> (u64, String, oneshot::Receiver<BridgePayload>) {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let token = random_token();
        let (tx, rx) = oneshot::channel();
        if let Ok(mut map) = PENDING.lock() {
            map.insert(id, (token.clone(), tx));
        }
        (id, token, rx)
    }

    fn clear_pending(id: u64) {
        if let Ok(mut map) = PENDING.lock() {
            map.remove(&id);
        }
    }

    #[derive(Debug, PartialEq, Eq)]
    enum ProbeState {
        Ready,
        Challenge,
        /// Cloudflare'in kesin engel sayfası ("Sorry, you have been blocked"): çözülecek bir
        /// doğrulama yoktur, pencereyi göstermek kullanıcıya yalnızca hata sayfası gösterir.
        Blocked,
        Loading,
    }

    async fn probe_ready(window: &WebviewWindow) -> ProbeState {
        let (id, token, rx) = register_pending();
        #[derive(Serialize)]
        struct ProbeCfg {
            id: u64,
            token: String,
        }
        let Ok(cfg_json) = serde_json::to_string(&ProbeCfg { id, token }) else {
            clear_pending(id);
            return ProbeState::Loading;
        };
        let script = format!(
            r#"(function(cfg){{
                try {{
                    if (!window.__TAURI_INTERNALS__ || typeof window.__TAURI_INTERNALS__.invoke !== 'function') return;
                    const href = String(window.location && window.location.href || '');
                    const ready = document.readyState === 'complete';
                    const title = String(document.title || '').toLowerCase();
                    const html = (document.documentElement ? document.documentElement.innerHTML : '').slice(0, 20000);
                    const hasText = !!(document.body && document.body.textContent && document.body.textContent.trim().length > 0);
                    const isCf = title.includes('just a moment')
                        || title.includes('attention required')
                        || title.includes('erişim yok')
                        || html.includes('cf-chl')
                        || html.includes('cf_chl_opt')
                        || html.includes('challenges.cloudflare.com')
                        || !!document.querySelector('#challenge-running, #challenge-stage, iframe[src*="challenges.cloudflare.com"]');
                    const text = String(document.body && document.body.textContent || '').slice(0, 20000).toLowerCase();
                    const isBlocked = html.includes('block_headline')
                        || text.includes('you have been blocked')
                        || (title.includes('access denied') && html.includes('cf-error-details'));
                    let status = 100;
                    if (isBlocked) {{
                        status = 451;
                    }} else if (isCf) {{
                        status = 403;
                    }} else if (ready && href.startsWith('http') && (html.length > 120 || hasText)) {{
                        status = 200;
                    }}
                    window.__TAURI_INTERNALS__.invoke('plugin:cf-bridge|cf_result', {{
                        payload: {{
                            id: cfg.id,
                            token: cfg.token,
                            status: status,
                            body: '',
                            finalUrl: href,
                            error: null
                        }}
                    }});
                }} catch (_) {{}}
            }})({cfg_json});"#
        );

        if window.eval(&script).is_err() {
            clear_pending(id);
            return ProbeState::Loading;
        }

        match tokio::time::timeout(PROBE_TIMEOUT, rx).await {
            Ok(Ok(payload)) => match payload.status {
                200 => ProbeState::Ready,
                403 => ProbeState::Challenge,
                451 => ProbeState::Blocked,
                _ => ProbeState::Loading,
            },
            _ => {
                clear_pending(id);
                ProbeState::Loading
            }
        }
    }

    /// Kurulu Safari'nin kimliği. WKWebView o Safari'nin motoru; Cloudflare kimlikteki sürümü
    /// motorun özellikleriyle karşılaştırır, sabit eski bir sürüm doğrulamayı döngüye sokar.
    /// Okunamazsa `None`: WKWebView'in kendi kimliği kalır.
    #[cfg(target_os = "macos")]
    fn safari_user_agent() -> Option<String> {
        static UA: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
        UA.get_or_init(|| {
            let plist = std::fs::read_to_string("/Applications/Safari.app/Contents/Info.plist").ok()?;
            let version = safari_version_from_plist(&plist)?;
            Some(format!(
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/{version} Safari/605.1.15"
            ))
        })
        .clone()
    }

    #[cfg(any(target_os = "macos", test))]
    fn safari_version_from_plist(plist: &str) -> Option<String> {
        let rest = &plist[plist.find("<key>CFBundleShortVersionString</key>")?..];
        let start = rest.find("<string>")? + "<string>".len();
        let version = &rest[start..start + rest[start..].find("</string>")?];
        let ok = !version.is_empty() && version.chars().all(|c| c.is_ascii_digit() || c == '.');
        ok.then(|| version.to_string())
    }

    #[cfg(test)]
    #[test]
    fn reads_safari_version() {
        let plist =
            "<dict>\n\t<key>CFBundleShortVersionString</key>\n\t<string>27.2</string>\n</dict>";
        assert_eq!(safari_version_from_plist(plist).as_deref(), Some("27.2"));
        assert_eq!(safari_version_from_plist("<dict></dict>"), None);
    }

    async fn ensure_ready_window(
        app: &AppHandle,
        site: &str,
        origin_url: &Url,
        force_recreate: bool,
    ) -> Option<WebviewWindow> {
        let label = window_label(site);

        if !force_recreate && sites().checkout(site, Instant::now()) {
            if let Some(win) = app.get_webview_window(&label) {
                return Some(win);
            }
        }

        let lock = crate::cloudflare::lock_for(site);
        let _guard = lock.lock().await;

        if crate::cloudflare::is_in_cooldown(site) {
            return None;
        }

        if !force_recreate && sites().checkout(site, Instant::now()) {
            if let Some(win) = app.get_webview_window(&label) {
                return Some(win);
            }
        }

        sites().forget(site);
        if let Some(old) = app.get_webview_window(&label) {
            let _ = old.close();
            tokio::time::sleep(Duration::from_millis(200)).await;
        }

        // Doğrulama aşamasındaki pencere sayısı sınırlıdır; yer, pencere hazır olana ya da
        // vazgeçilene kadar tutulur (hazır pencere yer tutmaz).
        if sites().is_queue_skipped(site, Instant::now(), VERIFY_QUEUE_RETRY_AFTER) {
            return None;
        }
        let _slot = match tokio::time::timeout(VERIFY_QUEUE_WAIT, VERIFY_SLOTS.acquire()).await {
            Ok(Ok(permit)) => permit,
            _ => {
                sites().skip_queue(site, Instant::now());
                return None;
            }
        };

        let title = format!("{site} — site doğrulaması");
        let (app2, label2, target) = (app.clone(), label.clone(), origin_url.clone());
        // Kimlik motorla tutarlı olmalı: WebKit'in "Windows Chrome" demesini Cloudflare bot
        // sayar ve her açılışta etkileşimli doğrulama ister. Linux'ta WebKitGTK'nin kendi kimliği kalır.
        #[cfg(target_os = "macos")]
        let webview_ua: Option<String> = safari_user_agent();
        #[cfg(target_os = "windows")]
        let webview_ua: Option<String> = Some(crate::net::USER_AGENT.to_string());
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let webview_ua: Option<String> = None;
        let window = tauri::async_runtime::spawn_blocking(move || {
            let mut builder =
                WebviewWindowBuilder::new(&app2, &label2, WebviewUrl::External(target))
                    .title(title)
                    .inner_size(520.0, 680.0)
                    .center()
                    .visible(false);
            if let Some(ua) = webview_ua.as_deref() {
                builder = builder.user_agent(ua);
            }
            builder.build()
        })
        .await
        .ok()?
        .ok()?;

        let started = Instant::now();
        let mut shown = false;

        loop {
            tokio::time::sleep(Duration::from_millis(600)).await;
            if app.get_webview_window(&label).is_none() {
                crate::cloudflare::mark_failed(site);
                return None;
            }

            match probe_ready(&window).await {
                ProbeState::Ready => {
                    if shown {
                        let _ = window.hide();
                    }
                    sites().mark_ready(site, Instant::now());
                    start_idle_sweeper(app);
                    crate::cloudflare::clear_failed(site);
                    return Some(window);
                }
                ProbeState::Blocked => {
                    // Beklemek ya da pencereyi göstermek işe yaramaz: site bu bağlantıyı
                    // reddediyor. Hemen vazgeçilir, çağıran sıradaki kaynağa geçer.
                    let _ = window.close();
                    crate::cloudflare::mark_failed(site);
                    return None;
                }
                ProbeState::Challenge | ProbeState::Loading => {
                    if !shown && started.elapsed() >= SHOW_AFTER {
                        shown = true;
                        let _ = window.show();
                        let _ = window.set_focus();
                    }
                }
            }

            if started.elapsed() > GIVE_UP {
                let _ = window.close();
                crate::cloudflare::mark_failed(site);
                return None;
            }
        }
    }

    fn is_forbidden_fetch_header(name: &str) -> bool {
        let lower = name.trim().to_ascii_lowercase();
        matches!(
            lower.as_str(),
            "referer"
                | "origin"
                | "host"
                | "cookie"
                | "user-agent"
                | "content-length"
                | "connection"
                | "accept-encoding"
        ) || lower.starts_with("sec-")
            || lower.starts_with("proxy-")
    }

    enum FetchAttempt {
        Ok(FetchResponse),
        /// Window is alive, but JS `fetch()` failed (e.g. cross-origin redirect / CORS).
        /// Must NOT destroy/recreate the shared window while concurrent tasks use it.
        JsError,
        /// Window `eval` failed or timed out.
        WindowLost,
    }

    async fn run_fetch_in_window(window: &WebviewWindow, req: &FetchRequest) -> FetchAttempt {
        let (id, token, rx) = register_pending();

        let headers: HashMap<String, String> = req
            .headers
            .iter()
            .filter(|(k, _)| !is_forbidden_fetch_header(k))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();

        #[derive(Serialize)]
        struct FetchCfg<'a> {
            id: u64,
            token: &'a str,
            url: &'a str,
            method: &'a str,
            headers: HashMap<String, String>,
            body: Option<&'a str>,
            referrer: Option<&'a str>,
        }

        let Ok(cfg_json) = serde_json::to_string(&FetchCfg {
            id,
            token: &token,
            url: &req.url,
            method: &req.method,
            headers,
            body: req.body.as_deref(),
            referrer: req.referer.as_deref(),
        }) else {
            clear_pending(id);
            return FetchAttempt::JsError;
        };

        let script = format!(
            r#"(async function(cfg){{
                const send = (payload) => {{
                    try {{
                        window.__TAURI_INTERNALS__.invoke('plugin:cf-bridge|cf_result', {{ payload }});
                    }} catch (_) {{}}
                }};
                try {{
                    const stripWww = (h) => String(h || '').toLowerCase().replace(/^www\./, '');
                    let target = cfg.url;
                    try {{
                        const u = new URL(cfg.url);
                        if (stripWww(u.hostname) === stripWww(window.location.hostname)) {{
                            target = window.location.origin + u.pathname + u.search + u.hash;
                        }}
                    }} catch (_) {{}}

                    const init = {{
                        method: cfg.method || 'GET',
                        credentials: 'include',
                        redirect: 'follow'
                    }};
                    if (cfg.headers && Object.keys(cfg.headers).length > 0) {{
                        init.headers = cfg.headers;
                    }}
                    if (cfg.body !== null && cfg.body !== undefined) {{
                        init.body = cfg.body;
                    }}
                    if (cfg.referrer) {{
                        try {{
                            const ru = new URL(cfg.referrer);
                            if (stripWww(ru.hostname) === stripWww(window.location.hostname)) {{
                                init.referrer = window.location.origin + ru.pathname + ru.search;
                            }}
                        }} catch (_) {{}}
                    }}

                    const resp = await fetch(target, init);
                    const text = await resp.text();
                    send({{
                        id: cfg.id,
                        token: cfg.token,
                        status: resp.status,
                        body: text,
                        finalUrl: resp.url || target,
                        error: null
                    }});
                }} catch (err) {{
                    send({{
                        id: cfg.id,
                        token: cfg.token,
                        status: 0,
                        body: '',
                        finalUrl: cfg.url,
                        error: String(err)
                    }});
                }}
            }})({cfg_json});"#
        );

        if window.eval(&script).is_err() {
            clear_pending(id);
            return FetchAttempt::WindowLost;
        }

        let payload = match tokio::time::timeout(FETCH_TIMEOUT, rx).await {
            Ok(Ok(p)) => p,
            _ => {
                clear_pending(id);
                return FetchAttempt::WindowLost;
            }
        };

        if payload.error.is_some() || payload.status == 0 {
            return FetchAttempt::JsError;
        }

        FetchAttempt::Ok(FetchResponse {
            status: payload.status,
            body: payload.body,
            final_url: payload.final_url,
        })
    }

    async fn execute_fetch(app: AppHandle, req: FetchRequest) -> Option<FetchResponse> {
        let parsed = Url::parse(&req.url).ok()?;
        let site = crate::cloudflare::site_of(&req.url)?;
        let origin_str = parsed.origin().ascii_serialization();
        if origin_str == "null" {
            return None;
        }
        let origin_url = Url::parse(&format!("{origin_str}/")).ok()?;

        let window = ensure_ready_window(&app, &site, &origin_url, false).await?;
        match run_fetch_in_window(&window, &req).await {
            FetchAttempt::Ok(resp)
                if !crate::cloudflare::is_challenge(resp.status, false, &resp.body) =>
            {
                return Some(resp);
            }
            FetchAttempt::JsError => return None,
            FetchAttempt::WindowLost | FetchAttempt::Ok(_) => {}
        }

        // Session expired (CF challenge) or window lost — recreate once and retry.
        let window = ensure_ready_window(&app, &site, &origin_url, true).await?;
        match run_fetch_in_window(&window, &req).await {
            FetchAttempt::Ok(resp) => Some(resp),
            FetchAttempt::JsError | FetchAttempt::WindowLost => None,
        }
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ExtractedTrack {
        file: String,
        #[serde(default)]
        label: String,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ExtractedEmbed {
        stream_url: String,
        #[serde(default)]
        subtitles: Vec<ExtractedTrack>,
    }

    async fn resolve_embed_via_iframe(
        app: AppHandle,
        embed_url: String,
        _referer_url: String,
    ) -> Option<StreamResult> {
        let parsed = Url::parse(&embed_url).ok()?;
        let site = crate::cloudflare::site_of(&embed_url)?;
        let origin_str = parsed.origin().ascii_serialization();
        if origin_str == "null" {
            return None;
        }
        let origin_url = Url::parse(&format!("{origin_str}/")).ok()?;

        let window = ensure_ready_window(&app, &site, &origin_url, false).await?;
        let (id, token, rx) = register_pending();

        #[derive(Serialize)]
        struct EmbedCfg<'a> {
            id: u64,
            token: &'a str,
            url: &'a str,
        }

        let cfg_json = serde_json::to_string(&EmbedCfg {
            id,
            token: &token,
            url: &embed_url,
        })
        .ok()?;

        let script = format!(
            r#"(function(cfg){{
                const send = (status, body, finalUrl, error) => {{
                    try {{
                        window.__TAURI_INTERNALS__.invoke('plugin:cf-bridge|cf_result', {{
                            payload: {{
                                id: cfg.id,
                                token: cfg.token,
                                status: status,
                                body: body || '',
                                finalUrl: finalUrl || cfg.url,
                                error: error || null
                            }}
                        }});
                    }} catch (_) {{}}
                }};

                try {{
                    const stripWww = (h) => String(h || '').toLowerCase().replace(/^www\./, '');
                    let target = cfg.url;
                    try {{
                        const u = new URL(cfg.url);
                        if (stripWww(u.hostname) === stripWww(window.location.hostname)) {{
                            target = window.location.origin + u.pathname + u.search + u.hash;
                        }}
                    }} catch (_) {{}}

                    const ifr = document.createElement('iframe');
                    ifr.setAttribute('style', 'position:fixed;width:320px;height:180px;opacity:0;pointer-events:none;border:0;left:-9999px;top:-9999px;');
                    ifr.setAttribute('allow', 'autoplay; encrypted-media');
                    ifr.src = target;
                    (document.body || document.documentElement).appendChild(ifr);

                    const started = Date.now();
                    let foundStream = '';
                    let foundAt = 0;
                    const trackMap = new Map();
                    let done = false;

                    const isMediaUrl = (u) => {{
                        if (!u || typeof u !== 'string') return false;
                        const s = u.trim();
                        if (!/^https?:\/\//i.test(s)) return false;
                        if (/\.(?:js|css|png|jpe?g|webp|gif|svg|ico|woff2?|ttf)(?:[?#]|$)/i.test(s)) return false;
                        return /(?:\.m3u8|\/master\.txt|\/playlist\.m3u8|\/index\.m3u8|\.mp4)(?:[?#]|$)/i.test(s);
                    }};

                    const isSubUrl = (u) => {{
                        if (!u || typeof u !== 'string') return false;
                        const s = u.trim();
                        return /^https?:\/\//i.test(s) && /\.(?:vtt|srt)(?:[?#]|$)/i.test(s);
                    }};

                    const addTrack = (file, label) => {{
                        if (!isSubUrl(file)) return;
                        const key = file.trim().toLowerCase();
                        if (!trackMap.has(key)) {{
                            trackMap.set(key, {{ file: file.trim(), label: String(label || '') }});
                        }}
                    }};

                    const finish = () => {{
                        if (done) return;
                        done = true;
                        clearInterval(timer);
                        try {{ ifr.remove(); }} catch (_) {{}}
                        if (foundStream) {{
                            send(200, JSON.stringify({{
                                streamUrl: foundStream,
                                subtitles: Array.from(trackMap.values())
                            }}), target, null);
                        }} else {{
                            send(404, '', target, null);
                        }}
                    }};

                    const inspect = () => {{
                        if (done) return;
                        try {{
                            const cw = ifr.contentWindow;
                            const cd = ifr.contentDocument;
                            if (cw) {{
                                // 1. jwplayer playlist (primary for RapidRame / CloseLoad)
                                if (typeof cw.jwplayer === 'function') {{
                                    const players = [];
                                    try {{ const p0 = cw.jwplayer(); if (p0) players.push(p0); }} catch (_) {{}}
                                    try {{ const p1 = cw.jwplayer('videoplayer'); if (p1) players.push(p1); }} catch (_) {{}}
                                    if (cd) {{
                                        try {{
                                            cd.querySelectorAll('.jwplayer[id]').forEach((el) => {{
                                                try {{ const p = cw.jwplayer(el.id); if (p) players.push(p); }} catch (_) {{}}
                                            }});
                                        }} catch (_) {{}}
                                    }}
                                    for (const p of players) {{
                                        try {{
                                            const pl = typeof p.getPlaylist === 'function' ? p.getPlaylist() : null;
                                            if (Array.isArray(pl)) {{
                                                for (const item of pl) {{
                                                    if (!item) continue;
                                                    if (Array.isArray(item.sources)) {{
                                                        for (const src of item.sources) {{
                                                            if (src && isMediaUrl(src.file) && !foundStream) {{
                                                                foundStream = src.file.trim();
                                                                foundAt = Date.now();
                                                            }}
                                                        }}
                                                    }}
                                                    if (isMediaUrl(item.file) && !foundStream) {{
                                                        foundStream = item.file.trim();
                                                        foundAt = Date.now();
                                                    }}
                                                    if (Array.isArray(item.tracks)) {{
                                                        for (const tr of item.tracks) {{
                                                            if (tr && tr.file) addTrack(tr.file, tr.label || '');
                                                        }}
                                                    }}
                                                }}
                                            }}
                                        }} catch (_) {{}}
                                    }}
                                }}

                                // 2. DOM <video> / <source> / <track>
                                if (cd) {{
                                    try {{
                                        cd.querySelectorAll('video, source').forEach((el) => {{
                                            const src = el.currentSrc || el.getAttribute('src') || '';
                                            if (isMediaUrl(src) && !foundStream) {{
                                                foundStream = src.trim();
                                                foundAt = Date.now();
                                            }}
                                        }});
                                        cd.querySelectorAll('track[src]').forEach((el) => {{
                                            addTrack(el.getAttribute('src'), el.getAttribute('label') || el.getAttribute('srclang') || '');
                                        }});
                                    }} catch (_) {{}}
                                }}

                                // 3. Performance resource entries
                                try {{
                                    const entries = cw.performance && typeof cw.performance.getEntriesByType === 'function'
                                        ? cw.performance.getEntriesByType('resource')
                                        : [];
                                    for (const e of entries) {{
                                        const name = e && e.name ? String(e.name) : '';
                                        if (!foundStream && isMediaUrl(name)) {{
                                            foundStream = name;
                                            foundAt = Date.now();
                                        }} else if (isSubUrl(name)) {{
                                            addTrack(name, '');
                                        }}
                                    }}
                                }} catch (_) {{}}
                            }}
                        }} catch (_) {{}}

                        const elapsed = Date.now() - started;
                        if (foundStream && (trackMap.size > 0 || (Date.now() - foundAt) >= 800)) {{
                            finish();
                        }} else if (elapsed >= 7500) {{
                            finish();
                        }}
                    }};

                    const timer = setInterval(inspect, 250);
                    setTimeout(inspect, 400);
                }} catch (err) {{
                    send(0, '', cfg.url, String(err));
                }}
            }})({cfg_json});"#
        );

        if window.eval(&script).is_err() {
            clear_pending(id);
            return None;
        }

        let payload = match tokio::time::timeout(EMBED_TIMEOUT, rx).await {
            Ok(Ok(p)) => p,
            _ => {
                clear_pending(id);
                return None;
            }
        };

        if payload.error.is_some() || payload.status != 200 || payload.body.is_empty() {
            return None;
        }

        let extracted: ExtractedEmbed = serde_json::from_str(&payload.body).ok()?;
        let stream_url = crate::net::absolute_url(&extracted.stream_url, &embed_url);
        if stream_url.is_empty() {
            return None;
        }

        let lower = stream_url.to_ascii_lowercase();
        let is_mp4 = lower.contains(".mp4") || lower.contains(".webm");
        let is_hls = !is_mp4;

        let tracks: Vec<SubtitleTrack> = extracted
            .subtitles
            .into_iter()
            .filter_map(|t| {
                let file = crate::net::absolute_url(&t.file, &embed_url);
                if file.is_empty() {
                    return None;
                }
                let label = if t.label.trim().is_empty() {
                    "Altyazı".to_string()
                } else {
                    t.label.trim().to_string()
                };
                let language = crate::net::guess_language_code(&label);
                let default = language == "tr";
                Some(SubtitleTrack {
                    file,
                    label,
                    language,
                    default,
                })
            })
            .collect();

        let mut res = StreamResult {
            stream_url,
            referer: embed_url,
            quality: if is_hls {
                "1080p HLS".to_string()
            } else {
                "1080p MP4".to_string()
            },
            is_hls,
            subtitles: crate::net::normalize_subtitles(tracks),
            sources: Vec::new(),
        };
        res.ensure_primary_source("WebView");
        Some(res)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn idle_ready_windows_are_taken_and_used_ones_kept() {
            let start = Instant::now();
            let idle = Duration::from_secs(300);
            let mut sites = SiteWindows::default();
            sites.mark_ready("a.example", start);
            sites.mark_ready("b.example", start);

            // b is used again four minutes in; a is not.
            assert!(sites.checkout("b.example", start + Duration::from_secs(240)));
            assert!(!sites.checkout("unknown.example", start));

            let taken = sites.take_idle(start + Duration::from_secs(301), idle);
            assert_eq!(taken, vec!["a.example".to_string()]);
            assert!(!sites.is_ready("a.example"));
            assert!(sites.is_ready("b.example"));

            // Nothing is taken twice, and b goes once it has been idle long enough.
            assert!(sites
                .take_idle(start + Duration::from_secs(302), idle)
                .is_empty());
            let taken = sites.take_idle(start + Duration::from_secs(541), idle);
            assert_eq!(taken, vec!["b.example".to_string()]);
        }

        #[test]
        fn queue_skip_expires_and_is_cleared_when_ready() {
            let start = Instant::now();
            let retry = Duration::from_secs(30);
            let mut sites = SiteWindows::default();
            sites.skip_queue("a.example", start);
            sites.skip_queue("b.example", start);

            assert!(sites.is_queue_skipped("a.example", start + Duration::from_secs(29), retry));
            assert!(!sites.is_queue_skipped("c.example", start + Duration::from_secs(29), retry));

            sites.mark_ready("b.example", start + Duration::from_secs(10));
            assert!(!sites.is_queue_skipped("b.example", start + Duration::from_secs(11), retry));

            assert!(!sites.is_queue_skipped("a.example", start + Duration::from_secs(30), retry));
            assert!(sites.queue_skip.is_empty());
        }

        #[test]
        fn forgotten_site_is_not_ready_and_clear_drops_everything() {
            let start = Instant::now();
            let mut sites = SiteWindows::default();
            sites.mark_ready("a.example", start);
            sites.forget("a.example");
            assert!(!sites.checkout("a.example", start));

            sites.mark_ready("b.example", start);
            sites.skip_queue("c.example", start);
            sites.clear();
            assert!(!sites.is_ready("b.example"));
            assert!(!sites.is_queue_skipped("c.example", start, Duration::from_secs(30)));
        }

        #[tokio::test]
        async fn verify_slots_admit_only_the_limit_at_once() {
            let slots = tokio::sync::Semaphore::new(MAX_VERIFYING);
            let mut held = Vec::new();
            for _ in 0..MAX_VERIFYING {
                held.push(slots.acquire().await.unwrap());
            }
            // The next one waits and gives up, exactly as a queued site does.
            let waited = tokio::time::timeout(Duration::from_millis(50), slots.acquire()).await;
            assert!(waited.is_err());
            held.pop();
            let waited = tokio::time::timeout(Duration::from_millis(50), slots.acquire()).await;
            assert!(waited.is_ok());
        }
    }
}

/// Panic key: hides the whole app at once and brings it back on the next press.
/// The webview gets a `panic` event first so it can pause and later resume.
#[cfg(desktop)]
mod panic_key {
    use tauri::{AppHandle, Emitter, Manager, Runtime};
    use tauri_plugin_global_shortcut::{
        Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState,
    };

    /// F9 first: one key, rarely used by other programs. Ctrl+Shift+F9 if F9 is taken.
    fn candidates() -> [Shortcut; 2] {
        [
            Shortcut::new(None, Code::F9),
            Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::F9),
        ]
    }

    pub fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
        tauri_plugin_global_shortcut::Builder::new()
            .with_handler(|app, _shortcut, event| {
                if event.state() == ShortcutState::Pressed {
                    toggle(app);
                }
            })
            .build()
    }

    pub fn register<R: Runtime>(app: &AppHandle<R>) {
        let shortcuts = app.global_shortcut();
        for shortcut in candidates() {
            match shortcuts.register(shortcut) {
                Ok(()) => {
                    if let Ok(mut slot) = app.state::<super::PanicShortcut>().0.lock() {
                        *slot = Some(shortcut.to_string());
                    }
                    return;
                }
                Err(err) => eprintln!("panik kısayolu {shortcut} kaydedilemedi: {err}"),
            }
        }
    }

    pub fn replace<R: Runtime>(
        app: &AppHandle<R>,
        state: &super::PanicShortcut,
        wanted: &str,
    ) -> Result<Option<String>, String> {
        let shortcuts = app.global_shortcut();
        let mut slot = state
            .0
            .lock()
            .map_err(|_| "panik tuşu ayarı kilitli".to_string())?;
        let old: Option<Shortcut> = slot.as_deref().and_then(|s| s.parse().ok());
        let wanted = wanted.trim();
        let new: Option<Shortcut> = if wanted.is_empty() {
            None
        } else {
            Some(
                wanted
                    .parse::<Shortcut>()
                    .map_err(|e| format!("“{wanted}” geçerli bir kısayol değil: {e}"))?,
            )
        };
        if old == new {
            return Ok(slot.clone());
        }
        if let Some(previous) = old {
            let _ = shortcuts.unregister(previous);
        }
        if let Some(next) = new {
            if let Err(err) = shortcuts.register(next) {
                if let Some(previous) = old {
                    let _ = shortcuts.register(previous);
                }
                return Err(format!(
                    "“{wanted}” kullanılamıyor, başka bir program almış olabilir ({err})"
                ));
            }
        }
        *slot = new.map(|s| s.to_string());
        Ok(slot.clone())
    }

    fn toggle<R: Runtime>(app: &AppHandle<R>) {
        let Some(window) = app.get_webview_window("main") else {
            return;
        };
        let visible = window.is_visible().unwrap_or(true);
        if visible {
            // Pause first so the sound stops with the picture.
            let _ = window.emit("panic", true);
            let _ = window.hide();
            app.state::<super::discord::DiscordPresenceState>().clear();
        } else {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
            let _ = window.emit("panic", false);
        }
    }
}

#[tauri::command]
fn set_discord_presence(
    state: State<'_, discord::DiscordPresenceState>,
    payload: discord::PresencePayload,
) -> bool {
    state.set(payload)
}

#[tauri::command]
fn clear_discord_presence(state: State<'_, discord::DiscordPresenceState>) {
    state.clear();
}

/// Offline HLS / MP4 downloader (downloads/) and live IPTV recorder (recordings/).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn download_start<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
    downloads: State<'_, download::DownloadManager>,
    id: String,
    title: String,
    url: String,
    referer: Option<String>,
    subtitle_url: Option<String>,
    max_mb: Option<u64>,
    delete_after_watch: Option<bool>,
    choice: Option<hlsdl::DownloadChoice>,
) -> Result<download::DownloadItem, String> {
    use tauri::Manager;
    let base_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let (raw_url, proxied_ref, _) = state.proxy.unwrap_proxied_url(&url);
    let final_ref = referer
        .filter(|r| !r.trim().is_empty())
        .or(proxied_ref)
        .unwrap_or_default();
    let final_sub = subtitle_url
        .filter(|s| !s.trim().is_empty())
        .map(|s| state.proxy.unwrap_proxied_url(&s).0);
    downloads
        .start_download(
            base_dir,
            id,
            title,
            raw_url,
            final_ref,
            final_sub,
            max_mb,
            delete_after_watch.unwrap_or(false),
            unwrap_choice(&state, choice.unwrap_or_default()),
        )
        .await
}

#[tauri::command]
async fn download_retry<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    downloads: State<'_, download::DownloadManager>,
    id: String,
) -> Result<download::DownloadItem, String> {
    use tauri::Manager;
    let base_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    downloads.retry(base_dir, &id).await
}

/// The dialog sends back URLs from `download_options` (upstream) or from the
/// stream (proxied); the downloader needs the upstream ones.
fn unwrap_choice(state: &AppState, mut choice: hlsdl::DownloadChoice) -> hlsdl::DownloadChoice {
    let raw = |u: &str| state.proxy.unwrap_proxied_url(u).0;
    choice.variant_url = choice.variant_url.map(|v| raw(&v));
    for t in choice.audio.iter_mut().chain(choice.subtitles.iter_mut()) {
        t.url = raw(&t.url);
    }
    choice
}

/// Qualities, audio renditions and subtitles a stream offers for download.
#[tauri::command]
async fn download_options(
    state: State<'_, AppState>,
    url: String,
    referer: Option<String>,
) -> Result<hlsdl::DownloadOptions, String> {
    let (raw_url, proxied_ref, _) = state.proxy.unwrap_proxied_url(&url);
    let referer = referer
        .filter(|r| !r.trim().is_empty())
        .or(proxied_ref)
        .unwrap_or_default();
    let parsed = url::Url::parse(&raw_url).map_err(|_| "geçersiz akış adresi".to_string())?;
    hlsdl::options(&parsed, &referer).await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct OfflinePlayback {
    video_url: String,
    subtitles: Vec<OfflineSubtitle>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct OfflineSubtitle {
    url: String,
    label: String,
    language: String,
}

/// Local URLs (served by the proxy with Range) for playing a finished download offline.
#[tauri::command]
async fn download_play<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
    downloads: State<'_, download::DownloadManager>,
    id: String,
) -> Result<OfflinePlayback, String> {
    use tauri::Manager;
    let base_dir = app.path().app_data_dir().ok();
    let item = downloads
        .list(base_dir)
        .await
        .into_iter()
        .find(|i| i.id == id)
        .ok_or("indirme bulunamadı")?;
    if item.status != download::DownloadStatus::Completed {
        return Err("indirme henüz tamamlanmadı".into());
    }
    let path = std::path::PathBuf::from(&item.file_path);
    if !path.is_file() {
        return Err("dosya bulunamadı (silinmiş ya da taşınmış olabilir)".into());
    }
    let video_url = state.proxy.local_file_url(path).await?;
    let mut subtitles = Vec::new();
    let mut subs = item.subtitles.clone();
    if subs.is_empty() {
        if let Some(p) = item.subtitle_path.clone() {
            subs.push(download::SavedSubtitle {
                path: p,
                label: "Altyazı".into(),
                language: String::new(),
            });
        }
    }
    for sub in subs {
        let p = std::path::PathBuf::from(&sub.path);
        if p.is_file() {
            subtitles.push(OfflineSubtitle {
                url: state.proxy.local_file_url(p).await?,
                label: sub.label,
                language: sub.language,
            });
        }
    }
    Ok(OfflinePlayback {
        video_url,
        subtitles,
    })
}

#[tauri::command]
async fn download_list<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    downloads: State<'_, download::DownloadManager>,
) -> Result<Vec<download::DownloadItem>, String> {
    use tauri::Manager;
    let base_dir = app.path().app_data_dir().ok();
    Ok(downloads.list(base_dir).await)
}

#[tauri::command]
async fn download_cancel(
    downloads: State<'_, download::DownloadManager>,
    id: String,
) -> Result<bool, String> {
    Ok(downloads.cancel(&id).await)
}

/// İndirme klasörünü (ya da `id` verilirse o dosyayı) dosya yöneticisinde gösterir.
/// Yol ön yüzden alınmaz; yalnızca indirme listesindeki kayıtlar açılır.
#[tauri::command]
async fn download_reveal<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    downloads: State<'_, download::DownloadManager>,
    id: Option<String>,
) -> Result<String, String> {
    use tauri::Manager;
    let base_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let dir = base_dir.join("downloads");
    let file = match id {
        Some(id) => downloads
            .list(Some(base_dir))
            .await
            .into_iter()
            .find(|i| i.id == id)
            .map(|i| std::path::PathBuf::from(i.file_path))
            .filter(|p| p.is_file()),
        None => None,
    };
    let shown = file.clone().unwrap_or_else(|| dir.clone());
    if file.is_none() {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("open");
        if file.is_some() {
            cmd.arg("-R");
        }
        cmd.arg(&shown).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "windows")]
    {
        let mut cmd = std::process::Command::new("explorer");
        match &file {
            Some(f) => cmd.arg(format!("/select,{}", f.display())),
            None => cmd.arg(&shown),
        };
        cmd.spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    together::open_url(
        &shown
            .parent()
            .filter(|_| file.is_some())
            .unwrap_or(&shown)
            .display()
            .to_string(),
    )?;
    Ok(shown.display().to_string())
}

/// İndirme klasörünün yolu (arayüzde gösterilir).
#[tauri::command]
fn download_folder<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<String, String> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("downloads");
    Ok(dir.display().to_string())
}

#[tauri::command]
async fn download_delete<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    downloads: State<'_, download::DownloadManager>,
    id: String,
) -> Result<bool, String> {
    use tauri::Manager;
    let base_dir = app.path().app_data_dir().ok();
    Ok(downloads.delete(base_dir, &id).await)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri komutu: argümanlar ön yüzden ayrı ayrı gelir
async fn iptv_record_start<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
    downloads: State<'_, download::DownloadManager>,
    id: String,
    title: String,
    url: String,
    referer: Option<String>,
    duration_sec: Option<u64>,
) -> Result<download::DownloadItem, String> {
    use tauri::Manager;
    let base_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let (raw_url, proxied_ref, _) = state.proxy.unwrap_proxied_url(&url);
    let final_ref = referer
        .filter(|r| !r.trim().is_empty())
        .or(proxied_ref)
        .unwrap_or_default();
    downloads
        .start_recording(base_dir, id, title, raw_url, final_ref, duration_sec)
        .await
}

#[tauri::command]
async fn iptv_record_stop(
    downloads: State<'_, download::DownloadManager>,
    id: String,
) -> Result<bool, String> {
    Ok(downloads.stop_recording(&id).await)
}

/// LAN phone remote control + watch history sync + local watch-party server.
#[tauri::command]
async fn remote_start<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<remote::RemoteInfo, String> {
    use tauri::Emitter;
    let handle = app.clone();
    let emitter: remote::CommandEmitter = Arc::new(move |cmd| {
        let _ = handle.emit("remote-command", cmd);
    });
    remote::start(emitter).await
}

#[tauri::command]
async fn remote_stop() {
    remote::stop().await;
}

/// Menü çubuğu panelindeki "Tümünü gör" (tray.rs); telefonda panel yok.
#[tauri::command]
fn tray_open_downloads(_app: tauri::AppHandle) {
    #[cfg(desktop)]
    tray::open_downloads(&_app);
}

#[tauri::command]
async fn remote_status() -> remote::RemoteInfo {
    remote::status().await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let proxy = tauri::async_runtime::block_on(StreamProxy::start())
        .expect("yerel akış proxy'si başlatılamadı");

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            use tauri::Manager;
            #[cfg(desktop)]
            panic_key::register(app.handle());
            #[cfg(desktop)]
            tray::setup(app.handle());
            #[cfg(desktop)]
            cloudflare::set_fetcher(cf_window::fetcher(app.handle().clone()));
            #[cfg(desktop)]
            cloudflare::set_embed_resolver(cf_window::embed_resolver(app.handle().clone()));
            // Moved sites: the address map from the repository (sites.rs).
            let dir = app.path().app_data_dir().ok();
            // What each site's recent attempts taught (health.rs).
            health::load(dir.clone());
            // Arka plan kaynak doğrulaması: güncel adreslerle her site bir kez denenir,
            // çalışmayan / Cloudflare engelli olanlar dinlenmeye alınır (health.rs).
            let aggregator = app.state::<AppState>().aggregator.clone();
            // Uygulama kapanırken süren indirmeler kaldıkları yerden devam eder.
            if let Some(base) = dir.clone() {
                let downloads = app.state::<download::DownloadManager>().inner().clone();
                tauri::async_runtime::spawn(
                    async move { downloads.resume_interrupted(base).await },
                );
            }
            tauri::async_runtime::spawn(async move {
                sites::refresh(dir).await;
                aggregator.startup_check().await;
            });
            Ok(())
        });
    #[cfg(desktop)]
    let builder = builder
        .plugin(cf_window::bridge_plugin())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(panic_key::plugin())
        .on_window_event(|window, event| {
            use tauri::Manager;
            // İndirme sürerken ✕ uygulamayı kapatmaz: pencere gizlenir, menü çubuğundan geri açılır.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" && tray::keep_running() {
                    api.prevent_close();
                    let _ = window.hide();
                    return;
                }
            }
            if window.label() == "main"
                && matches!(
                    event,
                    tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed
                )
            {
                cf_window::close_all(window.app_handle());
                tray::close_panel(window.app_handle());
            }
        });

    builder
        .manage(PanicShortcut::default())
        .manage(discord::DiscordPresenceState::default())
        .manage(download::DownloadManager::default())
        .manage(AppState {
            aggregator: Arc::new(Aggregator::new()),
            proxy,
        })
        .invoke_handler(tauri::generate_handler![
            tray_open_downloads,
            open_watch_together,
            suggest_site,
            get_providers,
            get_popular,
            search_media,
            get_media_details,
            extract_movie_stream,
            extract_episode_stream,
            latest_release,
            panic_shortcut,
            set_youtube_key,
            set_debrid,
            debrid_account,
            subtitle_search,
            provider_health,
            subtitle_download,
            set_panic_shortcut,
            set_discord_presence,
            clear_discord_presence,
            live_channels,
            iptv_load,
            iptv_epg,
            iptv_catchup_url,
            iptv_check_channels,
            iptv_vod,
            download_start,
            download_options,
            download_play,
            download_list,
            download_cancel,
            download_retry,
            download_delete,
            download_reveal,
            download_folder,
            iptv_record_start,
            iptv_record_stop,
            remote_start,
            remote_stop,
            remote_status,
            media_meta,
            tmdb_request,
            transfer_receive_start,
            transfer_receive_poll,
            transfer_receive_stop,
            transfer_send,
            save_backup,
            cast_discover,
            cast_play,
            cast_command,
            cast_status,
            tv_page_start,
            tv_page_stop,
            tv_page_clients,
            tv_page_play,
            tv_page_command,
            tv_page_session
        ])
        .build(tauri::generate_context!())
        .expect("Özgürce İzle başlatılırken hata oluştu")
        .run(|_app, _event| {
            // macOS: Dock simgesine tıklanınca gizlenen pencere geri gelir.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event {
                tray::show_main(_app);
            }
        });
}
