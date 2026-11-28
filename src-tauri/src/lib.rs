pub mod aggregator;
pub mod dns;
pub mod live;
pub mod models;
pub mod net;
pub mod providers;
pub mod proxy;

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
            let referer = if v.referer.is_empty() { top_referer.clone() } else { v.referer.clone() };
            v.stream_url = self.proxy.proxy_stream_url(&v.stream_url, Some(&referer));
            self.proxify_subs(&mut v.subtitles, &referer);
        }
        res.stream_url = self.proxy.proxy_stream_url(&res.stream_url, Some(&top_referer));
        self.proxify_subs(&mut res.subtitles, &top_referer);
        res
    }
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
    let items = state.aggregator.popular_all(force_refresh.unwrap_or(false)).await;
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
    Ok(state.aggregator.details(&item).await.map(|d| state.proxify_item(d)))
}

#[tauri::command]
async fn extract_movie_stream(
    state: State<'_, AppState>,
    item: MediaItem,
) -> Result<Option<StreamResult>, String> {
    match state.aggregator.movie_stream(&item).await {
        Some(res) => Ok(Some(state.proxify_stream(res).await)),
        None => Ok(None),
    }
}

#[tauri::command]
async fn extract_episode_stream(
    state: State<'_, AppState>,
    series: MediaItem,
    episode: EpisodeItem,
) -> Result<Option<StreamResult>, String> {
    match state.aggregator.episode_stream(&series, &episode).await {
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
    Ok(list
        .into_iter()
        .map(|mut c| {
            let referer = if c.referer.is_empty() { None } else { Some(c.referer.as_str()) };
            c.url = state.proxy.proxy_stream_url(&c.url, referer);
            if !c.logo.is_empty() {
                c.logo = state.proxy.proxy_image_url(&c.logo, None);
            }
            c
        })
        .collect())
}

/// Where releases are published; the update check reads the newest one.
const RELEASES_API: &str = "https://api.github.com/repos/zersjs/ozgurceizle/releases/latest";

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
                    url: a["browser_download_url"].as_str().unwrap_or_default().to_string(),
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

#[tauri::command]
fn panic_shortcut(state: State<'_, PanicShortcut>) -> Option<String> {
    state.0.lock().ok().and_then(|s| s.clone())
}

/// Panic key: hides the whole app at once and brings it back on the next press.
/// The webview gets a `panic` event first so it can pause and later resume.
#[cfg(desktop)]
mod panic_key {
    use tauri::{AppHandle, Emitter, Manager, Runtime};
    use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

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

    fn toggle<R: Runtime>(app: &AppHandle<R>) {
        let Some(window) = app.get_webview_window("main") else { return };
        let visible = window.is_visible().unwrap_or(true);
        if visible {
            // Pause first so the sound stops with the picture.
            let _ = window.emit("panic", true);
            let _ = window.hide();
        } else {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
            let _ = window.emit("panic", false);
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let proxy = tauri::async_runtime::block_on(StreamProxy::start())
        .expect("yerel akış proxy'si başlatılamadı");

    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(panic_key::plugin())
        .setup(|app| {
            panic_key::register(app.handle());
            Ok(())
        });

    builder
        .manage(PanicShortcut::default())
        .manage(AppState {
            aggregator: Arc::new(Aggregator::new()),
            proxy,
        })
        .invoke_handler(tauri::generate_handler![
            get_providers,
            get_popular,
            search_media,
            get_media_details,
            extract_movie_stream,
            extract_episode_stream,
            latest_release,
            panic_shortcut,
            live_channels
        ])
        .run(tauri::generate_context!())
        .expect("Özgürce İzle başlatılırken hata oluştu");
}
