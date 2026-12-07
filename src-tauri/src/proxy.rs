use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Query, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use once_cell::sync::Lazy;
use regex::{Captures, Regex};
use reqwest::header::{ACCEPT, ORIGIN, RANGE, REFERER, USER_AGENT};
use serde::Deserialize;
use tokio::sync::RwLock;
use url::Url;

use futures::future::{BoxFuture, FutureExt, Shared};
use futures::StreamExt;

use crate::net;
use crate::sites::SendSite;

const IMG_CACHE_MAX_ENTRIES: usize = 160;
const IMG_CACHE_MAX_ITEM_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone)]
struct CachedImage {
    content_type: String,
    bytes: Vec<u8>,
}

#[derive(Default)]
struct ImageCache {
    map: HashMap<String, CachedImage>,
    order: VecDeque<String>,
}

impl ImageCache {
    fn get(&self, key: &str) -> Option<CachedImage> {
        self.map.get(key).cloned()
    }

    fn insert(&mut self, key: String, item: CachedImage) {
        if item.bytes.len() > IMG_CACHE_MAX_ITEM_BYTES {
            return;
        }
        if !self.map.contains_key(&key) {
            while self.map.len() >= IMG_CACHE_MAX_ENTRIES {
                if let Some(oldest) = self.order.pop_front() {
                    self.map.remove(&oldest);
                } else {
                    break;
                }
            }
            self.order.push_back(key.clone());
        }
        self.map.insert(key, item);
    }
}

#[derive(Clone)]
struct ProxyState {
    /// Origin the rewritten playlist URIs point at: `http://127.0.0.1:PORT`
    /// for the app itself, the LAN address for a Cast device / TV.
    public_base: String,
    /// Every request must carry `k=<token>`; rewritten URIs carry it on. The
    /// LAN door has a token of its own.
    token: Arc<str>,
    active_referer: Arc<RwLock<String>>,
    img_cache: Arc<RwLock<ImageCache>>,
    segments: Arc<Mutex<SegmentCache>>,
    local_files: LocalFiles,
}

/// Downloaded files the player may open offline: random id → path. Only files
/// registered here are served (never an arbitrary path from the request).
type LocalFiles = Arc<RwLock<HashMap<String, std::path::PathBuf>>>;

/// The proxy's second, LAN-facing listener, opened the first time something is cast.
#[derive(Clone)]
struct LanDoor {
    base: String,
    token: Arc<str>,
}

#[derive(Clone)]
pub struct StreamProxy {
    port: u16,
    token: Arc<str>,
    active_referer: Arc<RwLock<String>>,
    img_cache: Arc<RwLock<ImageCache>>,
    segments: Arc<Mutex<SegmentCache>>,
    local_files: LocalFiles,
    lan: Arc<tokio::sync::Mutex<Option<LanDoor>>>,
}

/// Order matters: CORS wraps the token check, so a refused request from a
/// foreign page gets no CORS headers and its script cannot read it. The LAN
/// door (`open_cors`) serves a Cast receiver / TV browser whose origin is not
/// the app's; there the token alone keeps others out.
fn router(state: ProxyState, open_cors: bool) -> Router {
    let app = Router::new()
        .route(
            "/proxy",
            get(handle_stream_proxy)
                .head(handle_stream_proxy)
                .options(handle_options),
        )
        .route("/sub", get(handle_subtitle_proxy).options(handle_options))
        .route("/img", get(handle_image_proxy).options(handle_options))
        .route(
            "/local",
            get(handle_local_file)
                .head(handle_local_file)
                .options(handle_options),
        )
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            token_middleware,
        ));
    if open_cors {
        app.layer(axum::middleware::from_fn(any_origin_cors))
            .with_state(state)
    } else {
        app.layer(axum::middleware::from_fn(cors_middleware))
            .with_state(state)
    }
}

/// Tried in order for the LAN door, so the TV page keeps one address.
const LAN_PORTS: std::ops::Range<u16> = 47300..47320;

/// LAN door CORS: any origin may read (Cast receivers fetch HLS with XHR).
async fn any_origin_cors(req: Request, next: Next) -> Response {
    let origin = Some(HeaderValue::from_static("*"));
    if req.method() == Method::OPTIONS {
        return apply_cors_headers(StatusCode::NO_CONTENT.into_response(), origin);
    }
    let resp = next.run(req).await;
    apply_cors_headers(resp, origin)
}

impl StreamProxy {
    pub async fn start() -> Result<Self, std::io::Error> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();
        let token: Arc<str> = new_token()?.into();
        let active_referer = Arc::new(RwLock::new(String::new()));
        let img_cache = Arc::new(RwLock::new(ImageCache::default()));
        let segments = Arc::new(Mutex::new(SegmentCache::default()));
        let local_files: LocalFiles = Arc::default();

        let state = ProxyState {
            public_base: format!("http://127.0.0.1:{port}"),
            token: Arc::clone(&token),
            active_referer: Arc::clone(&active_referer),
            img_cache: Arc::clone(&img_cache),
            segments: Arc::clone(&segments),
            local_files: Arc::clone(&local_files),
        };
        let app = router(state, false);

        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        Ok(Self {
            port,
            token,
            active_referer,
            img_cache,
            segments,
            local_files,
            lan: Arc::new(tokio::sync::Mutex::new(None)),
        })
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    /// Makes a downloaded file playable through the proxy (Range supported)
    /// and returns its URL. The id is random, so a URL does not reveal or
    /// reach any other file.
    pub async fn local_file_url(&self, path: std::path::PathBuf) -> Result<String, String> {
        let id = new_token().map_err(|e| e.to_string())?;
        let name = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| format!("file.{e}"))
            .unwrap_or_else(|| "file".into());
        self.local_files.write().await.insert(id.clone(), path);
        Ok(format!(
            "http://127.0.0.1:{}/local?k={}&f={id}&n={name}",
            self.port, self.token
        ))
    }

    /// The LAN door (started on first use): a second listener on the local
    /// network for Cast devices and the TV page. It tries a fixed port range
    /// first so the TV page address stays the same between app starts.
    pub async fn lan_door(&self) -> Result<(String, Arc<str>), String> {
        let mut guard = self.lan.lock().await;
        if let Some(d) = guard.as_ref() {
            return Ok((d.base.clone(), d.token.clone()));
        }
        let ip = crate::transfer::lan_ipv4()?;
        let mut listener = None;
        for port in LAN_PORTS {
            if let Ok(l) = tokio::net::TcpListener::bind(("0.0.0.0", port)).await {
                listener = Some(l);
                break;
            }
        }
        let listener = match listener {
            Some(l) => l,
            None => tokio::net::TcpListener::bind(("0.0.0.0", 0))
                .await
                .map_err(|e| format!("ağ kapısı açılamadı: {e}"))?,
        };
        let lan_port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let door = LanDoor {
            base: format!("http://{ip}:{lan_port}"),
            token: Arc::from(new_token().map_err(|e| e.to_string())?),
        };
        let state = ProxyState {
            public_base: door.base.clone(),
            token: door.token.clone(),
            active_referer: Arc::clone(&self.active_referer),
            img_cache: Arc::clone(&self.img_cache),
            segments: Arc::clone(&self.segments),
            local_files: Arc::clone(&self.local_files),
        };
        // Streams need the token; the TV page has its own code check.
        let app = router(state, true).merge(crate::tvpage::router());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        *guard = Some(door.clone());
        Ok((door.base, door.token))
    }

    /// Turns one of this proxy's local URLs into one a device on the same
    /// network can open (Cast device, TV page), starting the LAN door if needed.
    pub async fn lan_url(&self, local_url: &str) -> Result<String, String> {
        let local_base = format!("http://127.0.0.1:{}", self.port);
        let rest = local_url
            .strip_prefix(&local_base)
            .ok_or_else(|| "Bu yayın yerel aktarıcıdan geçmiyor".to_string())?;
        let (base, token) = self.lan_door().await?;
        // Swap the app's key for the door's.
        let (path, query) = rest.split_once('?').unwrap_or((rest, ""));
        let mut out = format!("{base}{path}?k={token}");
        for p in query
            .split('&')
            .filter(|p| !p.is_empty() && !p.starts_with("k="))
        {
            out.push('&');
            out.push_str(p);
        }
        Ok(out)
    }

    pub async fn set_active_referer(&self, referer: &str) {
        let mut guard = self.active_referer.write().await;
        *guard = referer.to_string();
    }

    pub fn proxy_stream_url(&self, target_url: &str, referer: Option<&str>) -> String {
        self.proxy_stream_url_with_ua(target_url, referer, None)
    }

    pub fn proxy_stream_url_with_ua(
        &self,
        target_url: &str,
        referer: Option<&str>,
        user_agent: Option<&str>,
    ) -> String {
        build_proxied_url_with_ua(
            self.port,
            &self.token,
            "proxy",
            target_url,
            referer,
            user_agent,
        )
    }

    /// If `raw_url` is one of this proxy's local `/proxy?...` URLs, extracts
    /// `(upstream_url, referer, user_agent)`. Otherwise returns `(raw_url, None, None)`.
    pub fn unwrap_proxied_url(&self, raw_url: &str) -> (String, Option<String>, Option<String>) {
        let prefix = format!("http://127.0.0.1:{}/proxy?", self.port);
        if let Some(query) = raw_url.trim().strip_prefix(&prefix) {
            let mut target = None;
            let mut referer = None;
            let mut ua = None;
            for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
                let val = v.trim().to_string();
                if val.is_empty() {
                    continue;
                }
                match k.as_ref() {
                    "u" => target = Some(val),
                    "r" => referer = Some(val),
                    "ua" => ua = Some(val),
                    _ => {}
                }
            }
            if let Some(u) = target {
                return (u, referer, ua);
            }
        }
        (raw_url.trim().to_string(), None, None)
    }

    pub fn proxy_subtitle_url(&self, subtitle_url: &str, referer: Option<&str>) -> String {
        build_proxied_url(self.port, &self.token, "sub", subtitle_url, referer)
    }

    pub fn proxy_image_url(&self, image_url: &str, referer: Option<&str>) -> String {
        build_proxied_url(self.port, &self.token, "img", image_url, referer)
    }
}

/// 128 random bits from the OS, as hex. Every proxy URL carries it, so only
/// this app can use the proxy: a web page open in the user's browser can
/// reach 127.0.0.1 too, but cannot guess the key.
fn new_token() -> Result<String, std::io::Error> {
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes).map_err(|e| std::io::Error::other(e.to_string()))?;
    Ok(hex::encode(bytes))
}

fn build_proxied_url(
    port: u16,
    token: &str,
    route: &str,
    target_url: &str,
    referer: Option<&str>,
) -> String {
    build_proxied_url_with_ua(port, token, route, target_url, referer, None)
}

fn build_proxied_url_with_ua(
    port: u16,
    token: &str,
    route: &str,
    target_url: &str,
    referer: Option<&str>,
    user_agent: Option<&str>,
) -> String {
    let trimmed = target_url.trim();
    if trimmed.is_empty() || port == 0 {
        return String::new();
    }
    if trimmed.starts_with(&format!("http://127.0.0.1:{port}/")) {
        return trimmed.to_string();
    }
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return trimmed.to_string();
    }
    let encoded_u = urlencoding::encode(trimmed);
    let mut out = format!("http://127.0.0.1:{port}/{route}?k={token}&u={encoded_u}");
    if let Some(r) = referer.map(str::trim).filter(|r| !r.is_empty()) {
        out.push_str("&r=");
        out.push_str(&urlencoding::encode(r));
    }
    if let Some(ua) = user_agent.map(str::trim).filter(|s| !s.is_empty()) {
        out.push_str("&ua=");
        out.push_str(&urlencoding::encode(ua));
    }
    out
}

#[derive(Deserialize)]
struct ProxyQuery {
    u: Option<String>,
    r: Option<String>,
    ua: Option<String>,
}

/// Refuses every request whose `k` query parameter is not this run's key.
async fn token_middleware(State(state): State<ProxyState>, req: Request, next: Next) -> Response {
    let given = req.uri().query().and_then(|q| {
        url::form_urlencoded::parse(q.as_bytes())
            .find(|(name, _)| name == "k")
            .map(|(_, value)| value.into_owned())
    });
    match given {
        Some(k) if same_secret(k.as_bytes(), state.token.as_bytes()) => next.run(req).await,
        _ => StatusCode::FORBIDDEN.into_response(),
    }
}

/// Compares without stopping at the first different byte, so response time
/// does not tell how much of a guess was right.
fn same_secret(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Origins of the app's own webview: `tauri://localhost` on macOS/Linux,
/// `http(s)://tauri.localhost` on Windows and Android, the Vite dev server
/// during `tauri dev`.
fn is_app_origin(origin: &str) -> bool {
    matches!(
        origin,
        "tauri://localhost"
            | "http://tauri.localhost"
            | "https://tauri.localhost"
            | "http://127.0.0.1:1420"
            | "http://localhost:1420"
    )
}

async fn cors_middleware(req: Request, next: Next) -> Response {
    let origin = req
        .headers()
        .get(header::ORIGIN)
        .filter(|o| o.to_str().is_ok_and(is_app_origin))
        .cloned();
    if req.method() == Method::OPTIONS {
        return apply_cors_headers(StatusCode::NO_CONTENT.into_response(), origin);
    }
    let resp = next.run(req).await;
    apply_cors_headers(resp, origin)
}

/// CORS headers only for the app's own origin; other pages get none, so
/// their scripts cannot read what the proxy returns.
fn apply_cors_headers(mut resp: Response, origin: Option<HeaderValue>) -> Response {
    let headers = resp.headers_mut();
    headers.insert(header::VARY, HeaderValue::from_static("Origin"));
    let Some(origin) = origin else { return resp };
    headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("*"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, HEAD, OPTIONS"),
    );
    resp
}

async fn handle_options() -> StatusCode {
    StatusCode::NO_CONTENT
}

fn parse_http_url(raw: Option<&str>) -> Option<Url> {
    let s = raw?.trim();
    if s.is_empty() {
        return None;
    }
    let u = Url::parse(s).ok()?;
    if matches!(u.scheme(), "http" | "https") && is_public_host(&u) {
        Some(u)
    } else {
        None
    }
}

/// False for addresses inside this machine or the local network (127.x,
/// 10.x, 192.168.x, link-local, `localhost` …). Streams always come from the
/// internet; the proxy must not become a way into the user's LAN.
///
/// Only literal addresses are checked: a public name that resolves to a
/// private address is not caught here.
/// Test-only: the Range tests run a fake video host on one loopback port.
/// Only that exact port is let through, so the LAN tests still see 127.x refused.
#[cfg(test)]
static TEST_LOOPBACK_PORT: std::sync::atomic::AtomicU16 = std::sync::atomic::AtomicU16::new(0);

fn is_public_host(u: &Url) -> bool {
    use std::net::{Ipv4Addr, Ipv6Addr};
    use url::Host;

    #[cfg(test)]
    {
        let port = TEST_LOOPBACK_PORT.load(std::sync::atomic::Ordering::Relaxed);
        if port != 0 && u.host_str() == Some("127.0.0.1") && u.port() == Some(port) {
            return true;
        }
    }

    fn v4_ok(ip: Ipv4Addr) -> bool {
        !(ip.is_private()
            || ip.is_loopback()
            || ip.is_link_local()
            || ip.is_unspecified()
            || ip.is_broadcast()
            // 100.64.0.0/10, carrier-grade NAT
            || (ip.octets()[0] == 100 && (ip.octets()[1] & 0xC0) == 64))
    }
    fn v6_ok(ip: Ipv6Addr) -> bool {
        if let Some(v4) = ip.to_ipv4_mapped() {
            return v4_ok(v4);
        }
        let first = ip.segments()[0];
        !(ip.is_loopback()
            || ip.is_unspecified()
            || (first & 0xFE00) == 0xFC00 // fc00::/7, unique local
            || (first & 0xFFC0) == 0xFE80) // fe80::/10, link-local
    }

    match u.host() {
        Some(Host::Domain(d)) => {
            let d = d.trim_end_matches('.').to_ascii_lowercase();
            d != "localhost" && !d.ends_with(".localhost")
        }
        Some(Host::Ipv4(ip)) => v4_ok(ip),
        Some(Host::Ipv6(ip)) => v6_ok(ip),
        None => false,
    }
}

fn apply_referer_and_origin(
    mut req: reqwest::RequestBuilder,
    referer: &str,
) -> reqwest::RequestBuilder {
    if !referer.trim().is_empty() {
        if let Ok(hv) = HeaderValue::from_str(referer) {
            req = req.header(REFERER, hv);
        }
        if let Ok(ref_url) = Url::parse(referer) {
            let origin = ref_url.origin().ascii_serialization();
            if origin != "null" {
                if let Ok(ohv) = HeaderValue::from_str(&origin) {
                    req = req.header(ORIGIN, ohv);
                }
            }
        }
    }
    req
}

fn apply_user_agent(
    mut req: reqwest::RequestBuilder,
    user_agent: Option<&str>,
) -> reqwest::RequestBuilder {
    if let Some(ua) = user_agent.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(hv) = HeaderValue::from_str(ua) {
            req = req.header(USER_AGENT, hv);
        }
    }
    req
}

async fn handle_stream_proxy(
    State(state): State<ProxyState>,
    method: Method,
    req_headers: HeaderMap,
    Query(query): Query<ProxyQuery>,
) -> Response {
    let Some(target_uri) = parse_http_url(query.u.as_deref()) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let target_str = target_uri.as_str().to_string();

    let referer = match query.r.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(r) => r.to_string(),
        None => state.active_referer.read().await.clone(),
    };
    let user_agent = query
        .ua
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    // Segments the read-ahead already downloaded are answered from memory, and
    // every segment request starts downloading the next few in the background.
    let wanted_range = req_headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(parse_range);
    if method != Method::HEAD && !req_headers.contains_key(header::RANGE) {
        prefetch_after(&state.segments, &target_str);
        if let Some(seg) = take_segment(&state.segments, &target_str).await {
            return segment_response(&seg);
        }
    }
    // A Range request for a segment the read-ahead already holds: answer the
    // slice from memory instead of asking a CDN that may not do ranges.
    if method != Method::HEAD {
        if let Some((start, end)) = wanted_range {
            prefetch_after(&state.segments, &target_str);
            if let Some(seg) = peek_segment(&state.segments, &target_str) {
                return ranged_segment_response(&seg, start, end);
            }
        }
    }

    let req_method = if method == Method::HEAD {
        reqwest::Method::HEAD
    } else {
        reqwest::Method::GET
    };

    let mut req = net::client()
        .request(req_method.clone(), target_uri.clone())
        .header(ACCEPT, "*/*");
    req = apply_referer_and_origin(req, &referer);
    req = apply_user_agent(req, user_agent.as_deref());

    if let Some(range_val) = req_headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        if !range_val.is_empty() {
            req = req.header(RANGE, range_val);
        }
    }

    // One retry on a connection-level failure (reset, timeout): CDNs drop
    // connections now and then, and a single failed playlist stalls playback.
    let retry = req.try_clone();
    let first_try = match req.send_site().await {
        Ok(r) => Some(r),
        Err(_) => match retry {
            Some(retry) => {
                tokio::time::sleep(std::time::Duration::from_millis(300)).await;
                retry.send_site().await.ok()
            }
            None => None,
        },
    };
    let mut upstream = match first_try {
        Some(r) => r,
        // Some CDNs drop the connection on a Range request they cannot serve:
        // ask once more for the whole file; it is cut to the range below.
        None if wanted_range.is_some() => {
            match whole_file(&target_uri, &req_method, &referer, user_agent.as_deref()).await {
                Some(r) => r,
                None => return StatusCode::BAD_GATEWAY.into_response(),
            }
        }
        None => return StatusCode::BAD_GATEWAY.into_response(),
    };
    // Same for a 5xx from the edge: one more attempt before giving up.
    if upstream.status().is_server_error() {
        let mut again = net::client()
            .request(req_method.clone(), target_uri.clone())
            .header(ACCEPT, "*/*");
        again = apply_referer_and_origin(again, &referer);
        again = apply_user_agent(again, user_agent.as_deref());
        if let Some(range_val) = req_headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
            again = again.header(RANGE, range_val);
        }
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        if let Ok(r) = again.send_site().await {
            if !r.status().is_server_error() {
                upstream = r;
            }
        }
    }
    // Still failing (or 416) with a Range: the whole file usually works.
    if wanted_range.is_some()
        && (upstream.status().is_server_error()
            || upstream.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE)
    {
        if let Some(r) = whole_file(&target_uri, &req_method, &referer, user_agent.as_deref()).await
        {
            upstream = r;
        }
    }

    let status =
        StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let final_uri = upstream.url().clone();
    let content_type = upstream
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let content_range = upstream
        .headers()
        .get(header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let accept_ranges = upstream
        .headers()
        .get(header::ACCEPT_RANGES)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let content_length = upstream.content_length();

    let target_lower = target_str.to_ascii_lowercase();
    let ct_lower = content_type.to_ascii_lowercase();
    let is_m3u8_candidate = req_method == reqwest::Method::GET
        && (target_lower.contains(".m3u8")
            || ct_lower.contains("mpegurl")
            || target_lower.contains("/mt/")
            || target_lower.contains("/mi/"));

    if is_m3u8_candidate {
        let Ok(raw_bytes) = upstream.bytes().await else {
            return StatusCode::BAD_GATEWAY.into_response();
        };

        if is_genuine_hls_playlist(&raw_bytes) {
            return playlist_response(
                &state,
                &raw_bytes,
                &final_uri,
                &referer,
                user_agent.as_deref(),
                status,
            );
        }

        let resolved_ct = if raw_bytes.first() == Some(&0x47) || target_lower.contains(".ts") {
            "video/mp2t".to_string()
        } else {
            content_type
        };

        let mut resp = Response::new(Body::from(raw_bytes));
        *resp.status_mut() = status;
        if let Ok(hv) = HeaderValue::from_str(&resolved_ct) {
            resp.headers_mut().insert(header::CONTENT_TYPE, hv);
        }
        copy_range_headers(
            resp.headers_mut(),
            content_range.as_deref(),
            accept_ranges.as_deref(),
        );
        return resp;
    }

    // Some hosts serve playlists from extension-less URLs as text/plain or
    // octet-stream. Peek at the first chunk: a playlist must be rewritten, or
    // its nested URLs would bypass the proxy (and fail CORS in the webview).
    // The host answered a Range request with the whole file. A player asking
    // for "bytes=N-" would read the wrong bytes; skip to N and answer 206.
    if let Some((start, end)) = wanted_range {
        if req_method == reqwest::Method::GET
            && status == StatusCode::OK
            && (start > 0 || end.is_some())
        {
            return cut_to_range(upstream, &content_type, start, end, content_length);
        }
    }

    let body = if req_method == reqwest::Method::HEAD {
        Body::empty()
    } else {
        let first = match upstream.chunk().await {
            Ok(chunk) => chunk,
            Err(_) => return StatusCode::BAD_GATEWAY.into_response(),
        };
        if let Some(first_chunk) = first.as_ref().filter(|c| is_genuine_hls_playlist(c)) {
            let mut raw = first_chunk.to_vec();
            while let Ok(Some(chunk)) = upstream.chunk().await {
                raw.extend_from_slice(&chunk);
                if raw.len() > MAX_PLAYLIST_BYTES {
                    return StatusCode::BAD_GATEWAY.into_response();
                }
            }
            return playlist_response(
                &state,
                &raw,
                &final_uri,
                &referer,
                user_agent.as_deref(),
                status,
            );
        }
        match first {
            Some(first_chunk) => Body::from_stream(
                futures::stream::once(async move { Ok::<_, reqwest::Error>(first_chunk) })
                    .chain(upstream.bytes_stream()),
            ),
            None => Body::empty(),
        }
    };

    let mut resp = Response::new(body);
    *resp.status_mut() = status;
    if let Ok(hv) = HeaderValue::from_str(&content_type) {
        resp.headers_mut().insert(header::CONTENT_TYPE, hv);
    }
    if let Some(len) = content_length {
        if let Ok(hv) = HeaderValue::from_str(&len.to_string()) {
            resp.headers_mut().insert(header::CONTENT_LENGTH, hv);
        }
    }
    copy_range_headers(
        resp.headers_mut(),
        content_range.as_deref(),
        accept_ranges.as_deref(),
    );
    resp
}

/// "bytes=100-199" → (100, Some(199)), "bytes=100-" → (100, None). Suffix
/// ("bytes=-500") and multi-part ranges are left to the host.
#[derive(Deserialize)]
struct LocalQuery {
    f: Option<String>,
}

/// Serves a registered downloaded file with HTTP Range support (seeking).
async fn handle_local_file(
    State(state): State<ProxyState>,
    Query(query): Query<LocalQuery>,
    method: Method,
    headers: HeaderMap,
) -> Response {
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    let Some(path) = (match query.f {
        Some(id) => state.local_files.read().await.get(&id).cloned(),
        None => None,
    }) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Ok(mut file) = tokio::fs::File::open(&path).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let size = match file.metadata().await {
        Ok(m) => m.len(),
        Err(_) => return StatusCode::NOT_FOUND.into_response(),
    };
    let content_type = match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .as_deref()
    {
        Some("mp4") | Some("m4v") => "video/mp4",
        Some("ts") => "video/mp2t",
        Some("vtt") => "text/vtt; charset=utf-8",
        Some("m4a") => "audio/mp4",
        _ => "application/octet-stream",
    };
    let range = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(parse_range);
    let (status, start, end) = match range {
        Some((start, _)) if start >= size => {
            let mut resp = StatusCode::RANGE_NOT_SATISFIABLE.into_response();
            if let Ok(v) = HeaderValue::from_str(&format!("bytes */{size}")) {
                resp.headers_mut().insert(header::CONTENT_RANGE, v);
            }
            return resp;
        }
        Some((start, end)) => (
            StatusCode::PARTIAL_CONTENT,
            start,
            end.unwrap_or(size - 1).min(size - 1),
        ),
        None => (StatusCode::OK, 0, size.saturating_sub(1)),
    };
    let len = if size == 0 { 0 } else { end - start + 1 };
    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, len.to_string());
    if status == StatusCode::PARTIAL_CONTENT {
        builder = builder.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
    }
    if method == Method::HEAD || len == 0 {
        return builder
            .body(Body::empty())
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }
    if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    let stream = tokio_util::io::ReaderStream::with_capacity(file.take(len), 256 * 1024);
    builder
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn parse_range(value: &str) -> Option<(u64, Option<u64>)> {
    let spec = value.trim().strip_prefix("bytes=")?;
    if spec.contains(',') {
        return None;
    }
    let (a, b) = spec.split_once('-')?;
    let start: u64 = a.trim().parse().ok()?;
    let end = match b.trim() {
        "" => None,
        e => Some(e.parse::<u64>().ok().filter(|e| *e >= start)?),
    };
    Some((start, end))
}

/// The same request without Range.
async fn whole_file(
    target: &Url,
    method: &reqwest::Method,
    referer: &str,
    user_agent: Option<&str>,
) -> Option<reqwest::Response> {
    let req = apply_referer_and_origin(
        net::client()
            .request(method.clone(), target.clone())
            .header(ACCEPT, "*/*"),
        referer,
    );
    let req = apply_user_agent(req, user_agent);
    let resp = req.send_site().await.ok()?;
    resp.status().is_success().then_some(resp)
}

fn peek_segment(cache: &Mutex<SegmentCache>, url: &str) -> Option<Arc<CachedSegment>> {
    cache.lock().ok()?.ready.get(url).cloned()
}

fn ranged_segment_response(seg: &CachedSegment, start: u64, end: Option<u64>) -> Response {
    let total = seg.bytes.len() as u64;
    if start >= total {
        let mut resp = StatusCode::RANGE_NOT_SATISFIABLE.into_response();
        if let Ok(hv) = HeaderValue::from_str(&format!("bytes */{total}")) {
            resp.headers_mut().insert(header::CONTENT_RANGE, hv);
        }
        return resp;
    }
    let last = end.unwrap_or(total - 1).min(total - 1);
    let mut resp = Response::new(Body::from(seg.bytes.slice(start as usize..=last as usize)));
    *resp.status_mut() = StatusCode::PARTIAL_CONTENT;
    let h = resp.headers_mut();
    if let Ok(hv) = HeaderValue::from_str(&seg.content_type) {
        h.insert(header::CONTENT_TYPE, hv);
    }
    if let Ok(hv) = HeaderValue::from_str(&format!("bytes {start}-{last}/{total}")) {
        h.insert(header::CONTENT_RANGE, hv);
    }
    h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    resp
}

/// Turns a whole-file 200 into the 206 the player asked for, streaming: the
/// first `start` bytes are read and dropped, the rest is passed on.
fn cut_to_range(
    upstream: reqwest::Response,
    content_type: &str,
    start: u64,
    end: Option<u64>,
    total: Option<u64>,
) -> Response {
    if let Some(total) = total {
        if start >= total {
            let mut resp = StatusCode::RANGE_NOT_SATISFIABLE.into_response();
            if let Ok(hv) = HeaderValue::from_str(&format!("bytes */{total}")) {
                resp.headers_mut().insert(header::CONTENT_RANGE, hv);
            }
            return resp;
        }
    }
    let last = match (end, total) {
        (Some(e), Some(t)) => Some(e.min(t - 1)),
        (Some(e), None) => Some(e),
        (None, Some(t)) => Some(t - 1),
        (None, None) => None,
    };
    let length = last.map(|l| l - start + 1);
    let stream = upstream
        .bytes_stream()
        .scan((start, length), |(skip, left), chunk| {
            let out = match chunk {
                Err(e) => Some(Some(Err(e))),
                Ok(mut bytes) => {
                    if *left == Some(0) {
                        None
                    } else {
                        let n = bytes.len() as u64;
                        if *skip >= n {
                            *skip -= n;
                            Some(None)
                        } else {
                            bytes = bytes.slice(*skip as usize..);
                            *skip = 0;
                            if let Some(l) = left.as_mut() {
                                if (bytes.len() as u64) > *l {
                                    bytes = bytes.slice(..*l as usize);
                                }
                                *l -= bytes.len() as u64;
                            }
                            Some(Some(Ok(bytes)))
                        }
                    }
                }
            };
            futures::future::ready(out)
        })
        .filter_map(futures::future::ready);
    let mut resp = Response::new(Body::from_stream(stream));
    *resp.status_mut() = StatusCode::PARTIAL_CONTENT;
    let h = resp.headers_mut();
    if let Ok(hv) = HeaderValue::from_str(content_type) {
        h.insert(header::CONTENT_TYPE, hv);
    }
    let total_txt = total.map(|t| t.to_string()).unwrap_or_else(|| "*".into());
    let range_txt = match last {
        Some(l) => format!("bytes {start}-{l}/{total_txt}"),
        None => format!("bytes {start}-/{total_txt}"),
    };
    if let Ok(hv) = HeaderValue::from_str(&range_txt) {
        h.insert(header::CONTENT_RANGE, hv);
    }
    if let Some(len) = length {
        if let Ok(hv) = HeaderValue::from_str(&len.to_string()) {
            h.insert(header::CONTENT_LENGTH, hv);
        }
    }
    h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    resp
}

fn copy_range_headers(
    headers: &mut HeaderMap,
    content_range: Option<&str>,
    accept_ranges: Option<&str>,
) {
    if let Some(cr) = content_range {
        if let Ok(hv) = HeaderValue::from_str(cr) {
            headers.insert(header::CONTENT_RANGE, hv);
        }
    }
    if let Some(ar) = accept_ranges {
        if let Ok(hv) = HeaderValue::from_str(ar) {
            headers.insert(header::ACCEPT_RANGES, hv);
        }
    }
}

async fn handle_subtitle_proxy(
    State(state): State<ProxyState>,
    Query(query): Query<ProxyQuery>,
) -> Response {
    let Some(target_uri) = parse_http_url(query.u.as_deref()) else {
        return StatusCode::BAD_REQUEST.into_response();
    };

    let mut referer = query
        .r
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_default();

    if referer.is_empty() {
        referer = state.active_referer.read().await.clone();
    }
    if referer.is_empty() {
        let origin = target_uri.origin().ascii_serialization();
        if origin != "null" {
            referer = format!("{origin}/");
        }
    }

    let mut req = net::client()
        .get(target_uri)
        .header(ACCEPT, "text/vtt, text/plain, */*");
    req = apply_referer_and_origin(req, &referer);

    let Ok(upstream) = req.send_site().await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if !upstream.status().is_success() {
        let status =
            StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::NOT_FOUND);
        return status.into_response();
    }

    let Ok(raw_bytes) = upstream.bytes().await else {
        return StatusCode::NOT_FOUND.into_response();
    };

    let decoded = decode_subtitle_bytes(&raw_bytes);
    let vtt = ensure_webvtt(&decoded);

    let mut resp = Response::new(Body::from(vtt.into_bytes()));
    *resp.status_mut() = StatusCode::OK;
    resp.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/vtt; charset=utf-8"),
    );
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=3600"),
    );
    resp
}

async fn handle_image_proxy(
    State(state): State<ProxyState>,
    Query(query): Query<ProxyQuery>,
) -> Response {
    let Some(target_uri) = parse_http_url(query.u.as_deref()) else {
        return StatusCode::NOT_FOUND.into_response();
    };

    let referer = query
        .r
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            let origin = target_uri.origin().ascii_serialization();
            if origin != "null" {
                format!("{origin}/")
            } else {
                String::new()
            }
        });

    let cache_key = format!("{}\n{}", target_uri.as_str(), referer);
    if let Some(hit) = state.img_cache.read().await.get(&cache_key) {
        let mut resp = Response::new(Body::from(hit.bytes));
        *resp.status_mut() = StatusCode::OK;
        if let Ok(hv) = HeaderValue::from_str(&hit.content_type) {
            resp.headers_mut().insert(header::CONTENT_TYPE, hv);
        }
        resp.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=86400"),
        );
        return resp;
    }

    let mut req = net::client()
        .get(target_uri)
        .header(ACCEPT, "image/avif,image/webp,image/apng,image/*,*/*;q=0.8");
    if !referer.is_empty() {
        if let Ok(hv) = HeaderValue::from_str(&referer) {
            req = req.header(REFERER, hv);
        }
    }

    let Ok(upstream) = req.send_site().await else {
        return StatusCode::NOT_FOUND.into_response();
    };

    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::NOT_FOUND);
    let content_type = upstream
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/jpeg")
        .to_string();

    let Ok(bytes) = upstream.bytes().await else {
        return StatusCode::NOT_FOUND.into_response();
    };

    if status.is_success() && !bytes.is_empty() {
        state.img_cache.write().await.insert(
            cache_key,
            CachedImage {
                content_type: content_type.clone(),
                bytes: bytes.to_vec(),
            },
        );
    }

    let mut resp = Response::new(Body::from(bytes));
    *resp.status_mut() = status;
    if let Ok(hv) = HeaderValue::from_str(&content_type) {
        resp.headers_mut().insert(header::CONTENT_TYPE, hv);
    }
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=86400"),
    );
    resp
}

/// Largest playlist the proxy buffers for rewriting (a long film's VOD playlist is ~1 MB).
const MAX_PLAYLIST_BYTES: usize = 8 * 1024 * 1024;

fn playlist_response(
    state: &ProxyState,
    raw_bytes: &[u8],
    final_uri: &Url,
    referer: &str,
    user_agent: Option<&str>,
    status: StatusCode,
) -> Response {
    let offset = if raw_bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        3
    } else {
        0
    };
    let text = String::from_utf8_lossy(&raw_bytes[offset..]);
    let manifest = text.trim_start_matches(['\u{FEFF}', ' ', '\t', '\r', '\n']);
    let ref_opt = Some(referer).filter(|r| !r.trim().is_empty());
    let rewritten = rewrite_playlist(
        manifest,
        final_uri,
        &state.public_base,
        &state.token,
        ref_opt,
        user_agent,
    );
    remember_segments(
        &state.segments,
        media_segments(manifest, final_uri),
        referer,
        user_agent,
    );

    let mut resp = Response::new(Body::from(rewritten.into_bytes()));
    *resp.status_mut() = status;
    resp.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/vnd.apple.mpegurl; charset=utf-8"),
    );
    resp
}

pub fn is_genuine_hls_playlist(raw_bytes: &[u8]) -> bool {
    if raw_bytes.is_empty() || raw_bytes[0] == 0x47 {
        return false;
    }
    let mut offset = if raw_bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        3
    } else {
        0
    };
    while offset < raw_bytes.len() && matches!(raw_bytes[offset], b' ' | b'\t' | b'\r' | b'\n') {
        offset += 1;
    }
    raw_bytes[offset..].starts_with(b"#EXTM3U")
}

pub fn rewrite_m3u8(
    manifest: &str,
    base_url: &Url,
    port: u16,
    token: &str,
    referer: Option<&str>,
) -> String {
    rewrite_playlist(
        manifest,
        base_url,
        &format!("http://127.0.0.1:{port}"),
        token,
        referer,
        None,
    )
}

/// Points every URI in an HLS playlist back at the proxy (`public_base`), so
/// segments and keys get the site's headers too; each carries the key.
fn rewrite_playlist(
    manifest: &str,
    base_url: &Url,
    public_base: &str,
    token: &str,
    referer: Option<&str>,
    user_agent: Option<&str>,
) -> String {
    static RE_URI_ATTR: Lazy<Regex> = Lazy::new(|| Regex::new(r#"URI="([^"]+)""#).unwrap());

    let mut extra_params = String::new();
    if let Some(r) = referer.map(str::trim).filter(|s| !s.is_empty()) {
        extra_params.push_str("&r=");
        extra_params.push_str(&urlencoding::encode(r));
    }
    if let Some(ua) = user_agent.map(str::trim).filter(|s| !s.is_empty()) {
        extra_params.push_str("&ua=");
        extra_params.push_str(&urlencoding::encode(ua));
    }

    let mut out = String::with_capacity(manifest.len() * 2);
    for line in manifest.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            out.push('\n');
            continue;
        }
        if trimmed.starts_with('#') {
            let rewritten = RE_URI_ATTR.replace_all(trimmed, |caps: &Captures| {
                if let Ok(abs) = base_url.join(&caps[1]) {
                    format!(
                        "URI=\"{public_base}/proxy?k={token}&u={}{}\"",
                        urlencoding::encode(abs.as_str()),
                        extra_params
                    )
                } else {
                    caps[0].to_string()
                }
            });
            out.push_str(&rewritten);
            out.push('\n');
        } else if let Ok(abs) = base_url.join(trimmed) {
            out.push_str(&format!(
                "{public_base}/proxy?k={token}&u={}{}\n",
                urlencoding::encode(abs.as_str()),
                extra_params
            ));
        } else {
            out.push_str(trimmed);
            out.push('\n');
        }
    }
    out
}

pub fn decode_subtitle_bytes(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(&bytes[3..]).into_owned();
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (cow, _) = encoding_rs::UTF_16LE.decode_without_bom_handling(&bytes[2..]);
        return cow.into_owned();
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (cow, _) = encoding_rs::UTF_16BE.decode_without_bom_handling(&bytes[2..]);
        return cow.into_owned();
    }
    if let Ok(utf8) = std::str::from_utf8(bytes) {
        return utf8.to_string();
    }
    let (cow, _) = encoding_rs::WINDOWS_1254.decode_without_bom_handling(bytes);
    cow.into_owned()
}

/// SubStation Alpha (.ass / .ssa), the usual anime subtitle format, to
/// WebVTT: the `[Events]` dialogue lines with their times, override tags
/// (`{\\i1}`, karaoke, positioning) removed and `\\N` turned into line breaks.
pub fn ass_to_webvtt(raw: &str) -> Option<String> {
    static TAGS: Lazy<Regex> = Lazy::new(|| Regex::new(r"\{[^}]*\}").unwrap());
    fn vtt_time(t: &str) -> Option<String> {
        // "0:00:09.64" (centiseconds) -> "00:00:09.640"
        let (hms, frac) = t.trim().split_once('.')?;
        let mut parts = hms.split(':').map(|p| p.parse::<u32>());
        let (h, m, sec) = (
            parts.next()?.ok()?,
            parts.next()?.ok()?,
            parts.next()?.ok()?,
        );
        let ms: u32 = format!("{frac:0<3}")[..3].parse().ok()?;
        Some(format!("{h:02}:{m:02}:{sec:02}.{ms:03}"))
    }

    let events = raw.find("[Events]")?;
    let mut fields: Vec<String> = Vec::new();
    let mut cues: Vec<(String, String, String)> = Vec::new();
    for line in raw[events..].lines() {
        let line = line.trim_start_matches('\u{feff}').trim();
        if let Some(f) = line.strip_prefix("Format:") {
            fields = f
                .split(',')
                .map(|x| x.trim().to_ascii_lowercase())
                .collect();
        } else if let Some(d) = line.strip_prefix("Dialogue:") {
            if fields.is_empty() {
                fields = [
                    "layer", "start", "end", "style", "name", "marginl", "marginr", "marginv",
                    "effect", "text",
                ]
                .map(String::from)
                .to_vec();
            }
            let parts: Vec<&str> = d.splitn(fields.len(), ',').collect();
            let get = |name: &str| {
                fields
                    .iter()
                    .position(|f| f == name)
                    .and_then(|i| parts.get(i))
                    .copied()
            };
            let (Some(start), Some(end), Some(text)) = (get("start"), get("end"), get("text"))
            else {
                continue;
            };
            let text = TAGS
                .replace_all(text, "")
                .replace("\\N", "\n")
                .replace("\\n", "\n")
                .replace("\\h", " ");
            let text = text.trim();
            if text.is_empty() {
                continue;
            }
            if let (Some(a), Some(b)) = (vtt_time(start), vtt_time(end)) {
                cues.push((a, b, text.to_string()));
            }
        } else if line.starts_with('[') && !line.starts_with("[Events]") {
            break;
        }
    }
    if cues.is_empty() {
        return None;
    }
    // Same text at the same time (karaoke / sign layers) only once.
    cues.sort();
    cues.dedup();
    let mut out = String::from("WEBVTT\n\n");
    for (a, b, text) in cues {
        out.push_str(&format!("{a} --> {b}\n{text}\n\n"));
    }
    Some(out)
}

pub fn ensure_webvtt(raw: &str) -> String {
    if raw.contains("[Events]") && raw.contains("Dialogue:") {
        if let Some(vtt) = ass_to_webvtt(raw) {
            return vtt;
        }
    }
    static RE_SRT_FULL: Lazy<Regex> = Lazy::new(|| {
        Regex::new(
            r"^(\d{1,2}:\d{2}:\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}:\d{2}:\d{2})[,.](\d{1,3})(.*)$",
        )
        .unwrap()
    });
    static RE_SRT_SHORT: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"^(\d{2}:\d{2})[,.](\d{1,3})\s*-->\s*(\d{2}:\d{2})[,.](\d{1,3})(.*)$").unwrap()
    });

    fn pad_hours(hms: &str) -> String {
        if hms.find(':') == Some(1) {
            format!("0{hms}")
        } else {
            hms.to_string()
        }
    }

    fn pad_ms(ms: &str) -> String {
        let mut s = ms.to_string();
        while s.len() < 3 {
            s.push('0');
        }
        s
    }

    let normalized = raw
        .trim_start_matches('\u{FEFF}')
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let trimmed = normalized.trim();
    if trimmed.is_empty() {
        return "WEBVTT\n\n".to_string();
    }

    let lines: Vec<&str> = trimmed.lines().collect();
    let already_vtt = lines
        .first()
        .map(|l| l.trim_start().to_ascii_uppercase().starts_with("WEBVTT"))
        .unwrap_or(false);

    let mut out = String::with_capacity(trimmed.len() + 32);
    if !already_vtt {
        out.push_str("WEBVTT\n\n");
    }

    for (i, line) in lines.iter().enumerate() {
        let t = line.trim();
        if !already_vtt
            && t.chars().all(|c| c.is_ascii_digit())
            && !t.is_empty()
            && i + 1 < lines.len()
        {
            let next_t = lines[i + 1].trim();
            if RE_SRT_FULL.is_match(next_t) || RE_SRT_SHORT.is_match(next_t) {
                continue;
            }
        }

        if let Some(m) = RE_SRT_FULL.captures(t) {
            let t1 = pad_hours(&m[1]);
            let ms1 = pad_ms(&m[2]);
            let t2 = pad_hours(&m[3]);
            let ms2 = pad_ms(&m[4]);
            let rest = &m[5];
            out.push_str(&format!("{t1}.{ms1} --> {t2}.{ms2}{rest}\n"));
            continue;
        }
        if let Some(m) = RE_SRT_SHORT.captures(t) {
            let t1 = &m[1];
            let ms1 = pad_ms(&m[2]);
            let t2 = &m[3];
            let ms2 = pad_ms(&m[4]);
            let rest = &m[5];
            out.push_str(&format!("00:{t1}.{ms1} --> 00:{t2}.{ms2}{rest}\n"));
            continue;
        }

        out.push_str(line);
        out.push('\n');
    }

    out
}

// ------------------------------------------------------- segment read-ahead
//
// hls.js loads one segment at a time, so every segment pays the full round
// trip to a (often slow, far away) CDN. The proxy knows the playlist order:
// while one segment plays, the next few are already downloading, and hls.js
// gets them straight from memory.

/// Segments fetched ahead of the one being requested.
const PREFETCH_AHEAD: usize = 4;
/// Memory the read-ahead may hold; phones and TV boxes get less.
const SEG_CACHE_MAX_BYTES: usize = if cfg!(target_os = "android") { 64 } else { 192 } * 1024 * 1024;
const MAX_SEGMENT_BYTES: usize = 24 * 1024 * 1024;
const SEGMENT_TIMEOUT: Duration = Duration::from_secs(25);
const MAX_KNOWN_SEGMENTS: usize = 60_000;

pub struct CachedSegment {
    bytes: axum::body::Bytes,
    content_type: String,
}

type SegmentFuture = Shared<BoxFuture<'static, Option<Arc<CachedSegment>>>>;

#[derive(Default)]
struct SegmentCache {
    /// Segment URL -> (the segments after it, referer, optional user-agent).
    next: HashMap<String, (Vec<String>, String, Option<String>)>,
    ready: HashMap<String, Arc<CachedSegment>>,
    order: VecDeque<String>,
    bytes: usize,
    inflight: HashMap<String, SegmentFuture>,
}

impl SegmentCache {
    fn insert(&mut self, url: String, seg: Arc<CachedSegment>) {
        self.bytes += seg.bytes.len();
        if let Some(old) = self.ready.insert(url.clone(), seg) {
            self.bytes -= old.bytes.len();
        }
        self.order.push_back(url);
        while self.bytes > SEG_CACHE_MAX_BYTES {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            if let Some(old) = self.ready.remove(&oldest) {
                self.bytes -= old.bytes.len();
            }
        }
    }

    fn take(&mut self, url: &str) -> Option<Arc<CachedSegment>> {
        let seg = self.ready.remove(url)?;
        self.bytes -= seg.bytes.len();
        Some(seg)
    }
}

/// Absolute segment URLs of a media playlist, in play order. Byte-range
/// playlists (one big file) are skipped: those are fetched with Range.
fn media_segments(manifest: &str, base: &Url) -> Vec<String> {
    if !manifest.contains("#EXTINF") || manifest.contains("#EXT-X-BYTERANGE") {
        return Vec::new();
    }
    manifest
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .filter_map(|l| base.join(l).ok())
        .filter(is_public_host)
        .map(|u| u.as_str().to_string())
        .collect()
}

fn remember_segments(
    cache: &Mutex<SegmentCache>,
    segments: Vec<String>,
    referer: &str,
    user_agent: Option<&str>,
) {
    if segments.len() < 2 {
        return;
    }
    let Ok(mut c) = cache.lock() else { return };
    if c.next.len() + segments.len() > MAX_KNOWN_SEGMENTS {
        c.next.clear();
    }
    let ua = user_agent
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    for (i, url) in segments.iter().enumerate() {
        let following: Vec<String> = segments[i + 1..]
            .iter()
            .filter(|u| *u != url)
            .take(PREFETCH_AHEAD)
            .cloned()
            .collect();
        c.next
            .insert(url.clone(), (following, referer.to_string(), ua.clone()));
    }
}

fn prefetch_after(cache: &Arc<Mutex<SegmentCache>>, url: &str) {
    let Ok(mut c) = cache.lock() else { return };
    let Some((following, referer, user_agent)) = c.next.get(url).cloned() else {
        return;
    };
    for next_url in following {
        if c.ready.contains_key(&next_url) || c.inflight.contains_key(&next_url) {
            continue;
        }
        let fut = fetch_segment(next_url.clone(), referer.clone(), user_agent.clone())
            .boxed()
            .shared();
        c.inflight.insert(next_url.clone(), fut.clone());
        let cache = Arc::clone(cache);
        tokio::spawn(async move {
            let seg = fut.await;
            if let Ok(mut c) = cache.lock() {
                c.inflight.remove(&next_url);
                if let Some(seg) = seg {
                    c.insert(next_url, seg);
                }
            }
        });
    }
}

/// A finished read-ahead segment, or the one still downloading (joined
/// instead of being requested a second time).
async fn take_segment(cache: &Mutex<SegmentCache>, url: &str) -> Option<Arc<CachedSegment>> {
    let pending = {
        let mut c = cache.lock().ok()?;
        if let Some(seg) = c.take(url) {
            return Some(seg);
        }
        c.inflight.get(url).cloned()?
    };
    let seg = pending.await?;
    if let Ok(mut c) = cache.lock() {
        c.take(url);
    }
    Some(seg)
}

async fn fetch_segment(
    url: String,
    referer: String,
    user_agent: Option<String>,
) -> Option<Arc<CachedSegment>> {
    for attempt in 0..2 {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(400)).await;
        }
        let req = apply_referer_and_origin(net::client().get(&url).header(ACCEPT, "*/*"), &referer);
        let req = apply_user_agent(req, user_agent.as_deref());
        let Ok(Ok(mut resp)) = tokio::time::timeout(SEGMENT_TIMEOUT, req.send_site()).await else {
            continue;
        };
        if resp.status().is_server_error() {
            continue;
        }
        if !resp.status().is_success()
            || resp
                .content_length()
                .is_some_and(|n| n as usize > MAX_SEGMENT_BYTES)
        {
            return None;
        }
        let content_type = resp
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_string();
        let capacity = resp.content_length().unwrap_or(1 << 20) as usize;
        let body = tokio::time::timeout(SEGMENT_TIMEOUT, async {
            let mut buf = Vec::with_capacity(capacity);
            while let Some(chunk) = resp.chunk().await.ok()? {
                buf.extend_from_slice(&chunk);
                if buf.len() > MAX_SEGMENT_BYTES {
                    return None;
                }
            }
            Some(buf)
        })
        .await;
        let Ok(Some(buf)) = body else { continue };
        if buf.is_empty() || is_genuine_hls_playlist(&buf) {
            return None;
        }
        let content_type = if buf[0] == 0x47 {
            "video/mp2t".to_string()
        } else {
            content_type
        };
        return Some(Arc::new(CachedSegment {
            bytes: axum::body::Bytes::from(buf),
            content_type,
        }));
    }
    None
}

fn segment_response(seg: &CachedSegment) -> Response {
    let mut resp = Response::new(Body::from(seg.bytes.clone()));
    if let Ok(hv) = HeaderValue::from_str(&seg.content_type) {
        resp.headers_mut().insert(header::CONTENT_TYPE, hv);
    }
    resp.headers_mut()
        .insert(header::CONTENT_LENGTH, HeaderValue::from(seg.bytes.len()));
    resp
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn proxied_urls_carry_the_key() {
        let url = build_proxied_url(
            4000,
            TOKEN,
            "img",
            "https://cdn.example.com/a.jpg",
            Some("https://site.example/"),
        );
        assert!(url.starts_with(&format!("http://127.0.0.1:4000/img?k={TOKEN}&u=")));

        let base = Url::parse("https://cdn.example.com/hls/index.m3u8").unwrap();
        let manifest = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXTINF:6,\nseg1.ts\n";
        let out = rewrite_m3u8(manifest, &base, 4000, TOKEN, None);
        assert_eq!(
            out.matches(&format!("/proxy?k={TOKEN}&u=")).count(),
            2,
            "{out}"
        );

        let with_ua = build_proxied_url_with_ua(
            4000,
            TOKEN,
            "proxy",
            "https://cdn.example.com/live.m3u8",
            Some("https://ref.example/"),
            Some("VLC/3.0"),
        );
        assert!(with_ua.contains("&r=https%3A%2F%2Fref.example%2F"));
        assert!(with_ua.contains("&ua=VLC%2F3.0"));

        let out_ua = rewrite_playlist(
            manifest,
            &base,
            "http://127.0.0.1:4000",
            TOKEN,
            Some("https://ref.example/"),
            Some("VLC/3.0"),
        );
        assert_eq!(out_ua.matches("&ua=VLC%2F3.0").count(), 2, "{out_ua}");
    }

    #[test]
    fn local_network_targets_are_refused() {
        for bad in [
            "http://127.0.0.1:8080/",
            "http://localhost/",
            "http://app.localhost/",
            "http://192.168.1.1/",
            "http://10.0.0.5/",
            "http://172.16.0.1/",
            "http://169.254.169.254/latest/meta-data/",
            "http://100.64.0.1/",
            "http://0.0.0.0/",
            "http://2130706433/",
            "http://[::1]/",
            "http://[fd00::1]/",
            "http://[fe80::1]/",
            "http://[::ffff:192.168.1.1]/",
            "file:///etc/passwd",
        ] {
            assert!(
                parse_http_url(Some(bad)).is_none(),
                "{bad} should be refused"
            );
        }
        for good in [
            "https://cdn.example.com/x.m3u8",
            "http://93.184.215.14/a.ts",
            "https://[2606:4700::1111]/",
        ] {
            assert!(
                parse_http_url(Some(good)).is_some(),
                "{good} should be allowed"
            );
        }
    }

    #[test]
    fn secret_comparison() {
        assert!(same_secret(TOKEN.as_bytes(), TOKEN.as_bytes()));
        assert!(!same_secret(b"0123", TOKEN.as_bytes()));
        assert!(!same_secret(
            &TOKEN.as_bytes()[..31],
            &TOKEN.as_bytes()[1..]
        ));
    }

    #[tokio::test]
    async fn requests_without_the_key_are_refused() {
        let proxy = StreamProxy::start().await.unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let port = proxy.port();

        // No key, or a wrong one: refused, and no CORS headers for a foreign page.
        for path in [
            "/img?u=https%3A%2F%2Fexample.com%2F",
            "/proxy?k=00&u=https%3A%2F%2Fexample.com%2F",
        ] {
            let resp = client
                .get(format!("http://127.0.0.1:{port}{path}"))
                .header("Origin", "https://evil.example")
                .send_site()
                .await
                .unwrap();
            assert_eq!(resp.status(), reqwest::StatusCode::FORBIDDEN, "{path}");
            assert!(resp.headers().get("access-control-allow-origin").is_none());
        }

        // With the key the request gets through; a LAN target is still refused
        // (the image route answers 404 for a URL it will not fetch).
        let lan = proxy.proxy_image_url("http://192.168.1.1/admin", None);
        let resp = client
            .get(&lan)
            .header("Origin", "http://tauri.localhost")
            .send_site()
            .await
            .unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::NOT_FOUND);
        assert_eq!(
            resp.headers()["access-control-allow-origin"],
            "http://tauri.localhost"
        );

        // A foreign origin gets no CORS header even with a valid key.
        let resp = client
            .get(&lan)
            .header("Origin", "https://evil.example")
            .send_site()
            .await
            .unwrap();
        assert!(resp.headers().get("access-control-allow-origin").is_none());
    }
}

#[cfg(test)]
mod range_tests {
    use super::*;

    #[test]
    fn parses_ranges() {
        assert_eq!(parse_range("bytes=0-"), Some((0, None)));
        assert_eq!(parse_range("bytes=100-199"), Some((100, Some(199))));
        assert_eq!(parse_range("bytes=-500"), None);
        assert_eq!(parse_range("bytes=0-1,5-9"), None);
        assert_eq!(parse_range("bytes=200-100"), None);
    }

    #[test]
    fn slices_cached_segment() {
        let seg = CachedSegment {
            bytes: axum::body::Bytes::from_static(b"0123456789"),
            content_type: "video/mp2t".into(),
        };
        let resp = ranged_segment_response(&seg, 2, Some(5));
        assert_eq!(resp.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(resp.headers()[header::CONTENT_RANGE], "bytes 2-5/10");
        let resp = ranged_segment_response(&seg, 4, None);
        assert_eq!(resp.headers()[header::CONTENT_RANGE], "bytes 4-9/10");
        assert_eq!(
            ranged_segment_response(&seg, 10, None).status(),
            StatusCode::RANGE_NOT_SATISFIABLE
        );
    }

    /// A host that ignores Range (always 200 + whole file) and one that fails
    /// on Range (500): through the proxy both give the player a correct 206.
    #[tokio::test]
    async fn range_through_proxy() {
        let data: Vec<u8> = (0..2000u32).map(|i| (i % 251) as u8).collect();
        let whole = axum::body::Bytes::from(data.clone());
        let ignores = whole.clone();
        let fails = whole.clone();
        let app = Router::new()
            .route(
                "/ignores.mp4",
                get(move || {
                    let b = ignores.clone();
                    async move { ([(header::CONTENT_TYPE, "video/mp4")], b) }
                }),
            )
            .route(
                "/fails.mp4",
                get(move |h: HeaderMap| {
                    let b = fails.clone();
                    async move {
                        if h.contains_key(header::RANGE) {
                            StatusCode::INTERNAL_SERVER_ERROR.into_response()
                        } else {
                            ([(header::CONTENT_TYPE, "video/mp4")], b).into_response()
                        }
                    }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        // The proxy refuses loopback targets (#10); let this test host's port through.
        TEST_LOOPBACK_PORT.store(
            listener.local_addr().unwrap().port(),
            std::sync::atomic::Ordering::Relaxed,
        );
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let proxy = StreamProxy::start().await.unwrap();
        for path in ["ignores.mp4", "fails.mp4"] {
            let url = proxy.proxy_stream_url(&format!("{origin}/{path}"), None);
            let resp = reqwest::Client::new()
                .get(&url)
                .header("Range", "bytes=1000-1099")
                .send_site()
                .await
                .unwrap();
            assert_eq!(resp.status().as_u16(), 206, "{path}");
            assert_eq!(
                resp.headers()["content-range"],
                "bytes 1000-1099/2000",
                "{path}"
            );
            let body = resp.bytes().await.unwrap();
            assert_eq!(&body[..], &data[1000..1100], "{path}");
        }
    }
}

#[cfg(test)]
mod ass_tests {
    use super::*;

    #[test]
    fn ass_becomes_vtt() {
        let ass = "[Script Info]\nTitle: x\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n\
Dialogue: 0,0:00:15.89,0:00:18.85,Default,,0,0,0,,Şu paltolular mı?\\NKaptanlar mı?\n\
Dialogue: 0,0:00:09.64,0:00:11.60,Default,,0,0,0,,{\\i1}Çok fazla var!{\\i0}\n\
Comment: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,not shown\n";
        let vtt = ensure_webvtt(ass);
        assert!(vtt.starts_with("WEBVTT"));
        let first = vtt
            .find("00:00:09.640 --> 00:00:11.600\nÇok fazla var!")
            .unwrap();
        let second = vtt
            .find("00:00:15.890 --> 00:00:18.850\nŞu paltolular mı?\nKaptanlar mı?")
            .unwrap();
        assert!(first < second, "cues sorted by time");
        assert!(!vtt.contains("not shown"));
    }
}
