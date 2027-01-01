//! TV sayfası: Chromecast'i olmayan akıllı televizyonlar (Samsung, LG…) için.
//!
//! Televizyonun tarayıcısı `http://<bilgisayar>:<port>/tv/<kod>` adresini
//! açar (bir kez "web servisi" ya da yer imi olarak eklenir). Sayfa birkaç
//! saniyede bir uygulamaya "ne oynatayım?" diye sorar; uygulamada
//! "Televizyona gönder" denince videoyu kendi tarayıcısında oynatır ve
//! durumunu geri bildirir. Kod, ağdaki başkalarının sayfaya erişmesini önler.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use axum::extract::{Path, Query};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Mutex;

const PAGE: &str = include_str!("tvpage.html");
/// A TV that has not asked for a while counts as gone.
const CLIENT_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TvMedia {
    pub url: String,
    pub title: String,
    pub poster: String,
    pub is_hls: bool,
    pub is_live: bool,
    pub start_at: f64,
    /// Only this TV plays it (others ignore it).
    pub target: String,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TvClient {
    pub id: String,
    pub name: String,
    #[serde(skip)]
    last_seen: Option<Instant>,
    pub state: String,
    pub position: f64,
    pub duration: f64,
    pub error: Option<String>,
}

#[derive(Default)]
struct TvState {
    code: Option<String>,
    seq: u64,
    media: Option<TvMedia>,
    command: Option<(u64, String, f64)>,
    clients: HashMap<String, TvClient>,
}

static STATE: Lazy<Mutex<TvState>> = Lazy::new(|| Mutex::new(TvState::default()));

pub async fn set_code(code: Option<&str>) {
    let mut s = STATE.lock().await;
    s.code = code.map(str::to_string);
    if s.code.is_none() {
        s.clients.clear();
        s.media = None;
    }
}

async fn code_ok(code: &str) -> bool {
    STATE.lock().await.code.as_deref() == Some(code)
}

pub(crate) fn device_name(user_agent: &str) -> String {
    let ua = user_agent.to_lowercase();
    let name = if ua.contains("tizen") || ua.contains("smart-tv") && ua.contains("samsung") {
        "Samsung TV"
    } else if ua.contains("web0s") || ua.contains("webos") {
        "LG TV"
    } else if ua.contains("android") && (ua.contains("tv") || ua.contains("aft")) {
        "Android TV"
    } else if ua.contains("android") {
        "Android tarayıcı"
    } else if ua.contains("iphone") || ua.contains("ipad") {
        "iPhone / iPad"
    } else {
        "Tarayıcı"
    };
    name.to_string()
}

async fn page(Path(code): Path<String>) -> Response {
    if !code_ok(&code).await {
        return (
            StatusCode::NOT_FOUND,
            "Bu TV adresi artık geçerli değil. Uygulamadaki güncel adresi aç.",
        )
            .into_response();
    }
    (
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        PAGE,
    )
        .into_response()
}

#[derive(Deserialize)]
struct Hello {
    id: String,
}

async fn state(
    Path(code): Path<String>,
    Query(q): Query<Hello>,
    headers: axum::http::HeaderMap,
) -> Response {
    if !code_ok(&code).await {
        return StatusCode::NOT_FOUND.into_response();
    }
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let mut s = STATE.lock().await;
    let client = s.clients.entry(q.id.clone()).or_insert_with(|| TvClient {
        id: q.id.clone(),
        name: device_name(ua),
        ..Default::default()
    });
    client.last_seen = Some(Instant::now());
    let media = s
        .media
        .clone()
        .filter(|m| m.target.is_empty() || m.target == q.id);
    let command = s
        .command
        .clone()
        .map(|(seq, action, seconds)| json!({"seq": seq, "action": action, "seconds": seconds}));
    Json(json!({"seq": s.seq, "media": media, "command": command})).into_response()
}

#[derive(Deserialize)]
struct Report {
    id: String,
    #[serde(default)]
    state: String,
    #[serde(default)]
    position: f64,
    #[serde(default)]
    duration: f64,
    #[serde(default)]
    error: Option<String>,
}

async fn status(Path(code): Path<String>, Json(r): Json<Report>) -> StatusCode {
    if !code_ok(&code).await {
        return StatusCode::NOT_FOUND;
    }
    let mut s = STATE.lock().await;
    if let Some(c) = s.clients.get_mut(&r.id) {
        c.last_seen = Some(Instant::now());
        c.state = r.state;
        c.position = r.position;
        c.duration = r.duration;
        c.error = r.error;
    }
    StatusCode::NO_CONTENT
}

pub fn router() -> Router {
    Router::new()
        .route("/tv/:code", get(page))
        .route("/tv/:code/state", get(state))
        .route("/tv/:code/status", post(status))
}

/// TVs that asked within the last few seconds.
pub async fn clients() -> Vec<TvClient> {
    let s = STATE.lock().await;
    let mut list: Vec<TvClient> = s
        .clients
        .values()
        .filter(|c| c.last_seen.is_some_and(|t| t.elapsed() < CLIENT_TIMEOUT))
        .cloned()
        .collect();
    list.sort_by(|a, b| a.name.cmp(&b.name).then(a.id.cmp(&b.id)));
    list
}

pub async fn play(media: TvMedia) {
    let mut s = STATE.lock().await;
    s.seq += 1;
    if let Some(c) = s.clients.get_mut(&media.target) {
        c.state = "LOADING".into();
        c.position = media.start_at;
        c.error = None;
    }
    s.media = Some(media);
    s.command = None;
}

/// "play", "pause", "stop" or "seek".
pub async fn command(action: &str, seconds: f64) {
    let mut s = STATE.lock().await;
    s.seq += 1;
    let seq = s.seq;
    if action == "stop" {
        s.media = None;
    }
    s.command = Some((seq, action.to_string(), seconds));
}

/// What the app's "on the TV" bar shows: the TV that was sent the current media.
pub async fn session() -> Value {
    let s = STATE.lock().await;
    let Some(media) = s.media.as_ref() else {
        return json!({"active": false});
    };
    let client = s.clients.get(&media.target);
    let alive = client.is_some_and(|c| c.last_seen.is_some_and(|t| t.elapsed() < CLIENT_TIMEOUT));
    json!({
        "active": alive,
        "device": client.map(|c| c.name.clone()).unwrap_or_default(),
        "title": media.title,
        "state": client.map(|c| c.state.clone()).unwrap_or_default(),
        // A live stream's "duration" is only its DVR window; the app shows no time for it.
        "position": if media.is_live { 0.0 } else { client.map(|c| c.position).unwrap_or(0.0) },
        "duration": if media.is_live { 0.0 } else { client.map(|c| c.duration).unwrap_or(0.0) },
        "error": if alive { client.and_then(|c| c.error.clone()) } else { Some("Televizyon sayfası kapandı".to_string()) },
    })
}
