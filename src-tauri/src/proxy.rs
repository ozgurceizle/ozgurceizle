use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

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

use futures::StreamExt;
use tokio::sync::{oneshot, Semaphore};
use tokio_util::sync::CancellationToken;

use crate::net::{self, is_public_host};
use crate::sites::SendSite;

const IMG_CACHE_MAX_ENTRIES: usize = 400;
/// Memory the poster cache may hold. The limit used to be a count (160
/// images of up to 2 MB each); now it is the bytes themselves.
const IMG_CACHE_MAX_BYTES: usize = if cfg!(target_os = "android") { 8 } else { 24 } * 1024 * 1024;
/// Larger images are passed on without being kept.
const IMG_CACHE_MAX_ITEM_BYTES: usize = 1024 * 1024;
/// Largest subtitle file the proxy converts.
const MAX_SUBTITLE_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone)]
struct CachedImage {
    content_type: String,
    /// Shared with the responses that serve it: a hit copies no bytes.
    bytes: axum::body::Bytes,
}

#[derive(Default)]
struct ImageCache {
    map: HashMap<String, CachedImage>,
    order: VecDeque<String>,
    bytes: usize,
}

impl ImageCache {
    fn get(&self, key: &str) -> Option<CachedImage> {
        self.map.get(key).cloned()
    }

    fn insert(&mut self, key: String, item: CachedImage) {
        if item.bytes.len() > IMG_CACHE_MAX_ITEM_BYTES {
            return;
        }
        self.bytes += item.bytes.len();
        match self.map.insert(key.clone(), item) {
            Some(old) => self.bytes -= old.bytes.len(),
            None => self.order.push_back(key),
        }
        while self.map.len() > IMG_CACHE_MAX_ENTRIES || self.bytes > IMG_CACHE_MAX_BYTES {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            if let Some(old) = self.map.remove(&oldest) {
                self.bytes -= old.bytes.len();
            }
        }
    }
}

/// Reads a body of at most `limit` bytes. `Err` carries what was read when
/// the body turned out larger, so the caller can still pass it on.
async fn read_up_to(
    resp: &mut reqwest::Response,
    limit: usize,
) -> Option<Result<Vec<u8>, Vec<u8>>> {
    let mut buf = Vec::with_capacity(resp.content_length().map_or(0, |n| (n as usize).min(limit)));
    while let Some(chunk) = resp.chunk().await.ok()? {
        buf.extend_from_slice(&chunk);
        if buf.len() > limit {
            return Some(Err(buf));
        }
    }
    Some(Ok(buf))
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
    /// Home bridge only (kopru.rs): `k` is a signature for one address of one TV
    /// instead of `token`.
    signer: Option<Arc<dyn UrlSigner>>,
}

impl ProxyState {
    /// What a TV of the home bridge asks for stays out of the local network; the
    /// app itself may play from a server at home (IPTV).
    fn page_client(&self) -> &'static reqwest::Client {
        if self.signer.is_some() {
            net::client()
        } else {
            net::home_client()
        }
    }

    fn stream_client(&self) -> &'static reqwest::Client {
        media_client(self.signer.is_some())
    }

    /// The `k` of an address inside a playlist that was itself asked for with `request_key`.
    fn nested_key(&self, request_key: &str, target: &ProxyTarget) -> String {
        match &self.signer {
            Some(s) => s.sign(request_key.split('.').next().unwrap_or(""), target),
            None => self.token.to_string(),
        }
    }
}

fn media_client(public_only: bool) -> &'static reqwest::Client {
    if public_only {
        net::public_stream_client()
    } else {
        net::stream_client()
    }
}

/// What a proxy address points at.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ProxyTarget {
    /// "proxy", "sub" or "img".
    pub route: String,
    pub url: String,
    pub referer: Option<String>,
    pub user_agent: Option<String>,
}

impl ProxyTarget {
    /// Reads `/<route>` and its query; the second value is `k`.
    fn read(path: &str, query: &str) -> Option<(Self, String)> {
        let route = path.strip_prefix('/')?;
        if !matches!(route, "proxy" | "sub" | "img") {
            return None;
        }
        let get = |name: &str| {
            url::form_urlencoded::parse(query.as_bytes())
                .find(|(k, _)| k == name)
                .map(|(_, v)| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };
        let target = Self {
            route: route.to_string(),
            url: get("u")?,
            referer: get("r"),
            user_agent: get("ua"),
        };
        Some((target, get("k")?))
    }

    /// The target and key of an address on any host (the bridge's IP may have changed).
    pub(crate) fn from_url(raw: &str) -> Option<(Self, String)> {
        let u = Url::parse(raw.trim()).ok()?;
        Self::read(u.path(), u.query()?)
    }

    pub(crate) fn to_url(&self, base: &str, key: &str) -> String {
        let mut out = format!(
            "{base}/{}?k={key}&u={}",
            self.route,
            urlencoding::encode(&self.url)
        );
        for (name, value) in [("r", &self.referer), ("ua", &self.user_agent)] {
            if let Some(v) = value {
                out.push_str(&format!("&{name}={}", urlencoding::encode(v)));
            }
        }
        out
    }
}

/// Signs proxy addresses for one TV of the home bridge, so a TV can open only
/// the addresses it was given.
pub(crate) trait UrlSigner: Send + Sync {
    /// Empty when the TV is not known any more.
    fn sign(&self, tv: &str, target: &ProxyTarget) -> String;
    /// `None` refuses the request.
    fn verify(&self, key: &str, target: &ProxyTarget) -> Option<Access>;
}

/// What a signed address opens.
pub(crate) struct Access {
    /// Cancelled when the TV loses access.
    pub ended: CancellationToken,
    /// How many of these the TV may have open at once.
    pub slots: Arc<Semaphore>,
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
            signer: None,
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
            signer: None,
        };
        // Streams need the token; the TV page has its own code check.
        let app = router(state, true).merge(crate::tvpage::router());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        *guard = Some(door.clone());
        Ok((door.base, door.token))
    }

    /// Stream routes for the home bridge's own listener: every address needs a
    /// signature, playlists point back with root-relative addresses.
    pub(crate) fn signed_router(&self, signer: Arc<dyn UrlSigner>) -> Router {
        router(
            ProxyState {
                public_base: String::new(),
                token: Arc::clone(&self.token),
                // The TV must not change what the app itself is playing, nor read it.
                active_referer: Arc::default(),
                img_cache: Arc::clone(&self.img_cache),
                // Its own, so a busy TV does not push out what the app is playing.
                segments: Arc::new(Mutex::new(SegmentCache {
                    public_only: true,
                    ..Default::default()
                })),
                local_files: Arc::default(),
                signer: Some(signer),
            },
            true,
        )
    }

    fn local_base(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    /// True for any address of this proxy's app-only door.
    pub(crate) fn is_local_url(&self, raw: &str) -> bool {
        raw.strip_prefix(&self.local_base())
            .is_some_and(|rest| rest.starts_with('/'))
    }

    /// The target of an address this proxy made itself (its key is checked).
    pub(crate) fn local_target(&self, raw: &str) -> Option<ProxyTarget> {
        if !self.is_local_url(raw) {
            return None;
        }
        let (target, key) = ProxyTarget::from_url(raw)?;
        same_secret(key.as_bytes(), self.token.as_bytes()).then_some(target)
    }

    pub(crate) fn local_url(&self, target: &ProxyTarget) -> String {
        target.to_url(&self.local_base(), &self.token)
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
    k: Option<String>,
    u: Option<String>,
    r: Option<String>,
    ua: Option<String>,
}

/// Refuses every request whose `k` query parameter is not this run's key.
async fn token_middleware(State(state): State<ProxyState>, req: Request, next: Next) -> Response {
    if let Some(signer) = &state.signer {
        let access = ProxyTarget::read(req.uri().path(), req.uri().query().unwrap_or(""))
            .and_then(|(target, key)| signer.verify(&key, &target));
        return match access {
            Some(access) => run_until(access, req, next).await,
            None => StatusCode::FORBIDDEN.into_response(),
        };
    }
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

/// Runs the request, and cuts it (also a body already on its way) once access ends.
async fn run_until(access: Access, req: Request, next: Next) -> Response {
    let Access { ended, slots } = access;
    let Ok(slot) = slots.try_acquire_owned() else {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    };
    let head = req.method() == Method::HEAD;
    let resp = tokio::select! {
        biased;
        _ = ended.cancelled() => return StatusCode::FORBIDDEN.into_response(),
        resp = next.run(req) => resp,
    };
    if head {
        return resp;
    }
    let (mut parts, body) = resp.into_parts();
    // A wrapped body has no known length any more; keep the one it had.
    if let Some(len) = axum::body::HttpBody::size_hint(&body).exact() {
        parts
            .headers
            .entry(header::CONTENT_LENGTH)
            .or_insert(HeaderValue::from(len));
    }
    // The slot is held for as long as the body is on its way.
    let stream = body
        .into_data_stream()
        .take_until(ended.cancelled_owned())
        .map(move |chunk| {
            let _slot = &slot;
            chunk
        });
    Response::from_parts(parts, Body::from_stream(stream))
}

/// Compares without stopping at the first different byte, so response time
/// does not tell how much of a guess was right.
pub(crate) fn same_secret(a: &[u8], b: &[u8]) -> bool {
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

/// An http(s) address outside this machine and the local network.
pub(crate) fn is_public_http_url(raw: &str) -> bool {
    parse_http_url(Some(raw)).is_some()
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
        let takeover = {
            let Ok(mut cache) = state.segments.lock() else {
                return StatusCode::INTERNAL_SERVER_ERROR.into_response();
            };
            cache.sweep(Instant::now());
            if let Some(seg) = cache.take(&target_str) {
                return segment_response(&seg);
            }
            cache.inflight.get_mut(&target_str).and_then(Option::take)
        };
        if let Some(request) = takeover {
            let (tx, rx) = oneshot::channel();
            if request.send(tx).is_ok() {
                if let Ok((upstream, prefix, content_type)) = rx.await {
                    let mut response = Response::new(segment_body(
                        upstream,
                        prefix,
                        state.segments,
                        target_str,
                        content_type.clone(),
                        SEGMENT_IDLE,
                    ));
                    if let Ok(value) = HeaderValue::from_str(&content_type) {
                        response.headers_mut().insert(header::CONTENT_TYPE, value);
                    }
                    return response;
                }
            }
            // A speculative failure must not mask the normal status/retry path.
            if let Some(seg) = peek_segment(&state.segments, &target_str) {
                return segment_response(&seg);
            }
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

    let mut req = state
        .stream_client()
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
            match whole_file(
                state.stream_client(),
                &target_uri,
                &req_method,
                &referer,
                user_agent.as_deref(),
            )
            .await
            {
                Some(r) => r,
                None => return StatusCode::BAD_GATEWAY.into_response(),
            }
        }
        None => return StatusCode::BAD_GATEWAY.into_response(),
    };
    // Same for a 5xx from the edge: one more attempt before giving up.
    if upstream.status().is_server_error() {
        let mut again = state
            .stream_client()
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
        if let Some(r) = whole_file(
            state.stream_client(),
            &target_uri,
            &req_method,
            &referer,
            user_agent.as_deref(),
        )
        .await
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

    // The host answered a Range request with the whole file. A player asking
    // for "bytes=N-" would read the wrong bytes; skip to N and answer 206.
    if let Some((start, end)) = wanted_range {
        if req_method == reqwest::Method::GET
            && status == StatusCode::OK
            && (start > 0 || end.is_some())
            && !is_m3u8_candidate
        {
            return cut_to_range(upstream, &content_type, start, end, content_length);
        }
    }

    // A playlist must be rewritten, or its nested URLs would bypass the proxy
    // (and fail CORS in the webview). Some hosts serve playlists from
    // extension-less URLs as text/plain or octet-stream, and some serve video
    // from URLs that look like playlists, so the body decides: its first bytes
    // are read, a playlist is buffered (up to MAX_PLAYLIST_BYTES), and
    // everything else is streamed through without being held in memory.
    let cacheable = req_method == reqwest::Method::GET
        && status == StatusCode::OK
        && !req_headers.contains_key(header::RANGE)
        && content_range.is_none()
        && state
            .segments
            .lock()
            .is_ok_and(|c| c.index.contains_key(target_str.as_str()));
    let mut content_type = content_type;
    let body = if req_method == reqwest::Method::HEAD {
        Body::empty()
    } else {
        let mut head: Vec<u8> = Vec::new();
        let mut ended = false;
        while head.len() < PLAYLIST_SNIFF_BYTES {
            let Ok(result) = tokio::time::timeout(SEGMENT_FIRST, upstream.chunk()).await else {
                return StatusCode::GATEWAY_TIMEOUT.into_response();
            };
            match result {
                Ok(Some(chunk)) => {
                    head.extend_from_slice(&chunk);
                    if head
                        .first()
                        .is_some_and(|b| !matches!(b, b'#' | 0xef | b' ' | b'\t' | b'\r' | b'\n'))
                    {
                        break;
                    }
                }
                Ok(None) => {
                    ended = true;
                    break;
                }
                Err(_) => return StatusCode::BAD_GATEWAY.into_response(),
            }
        }
        if is_genuine_hls_playlist(&head) {
            while !ended {
                match upstream.chunk().await {
                    Ok(Some(chunk)) => head.extend_from_slice(&chunk),
                    Ok(None) => ended = true,
                    Err(_) => return StatusCode::BAD_GATEWAY.into_response(),
                }
                if head.len() > MAX_PLAYLIST_BYTES {
                    return StatusCode::BAD_GATEWAY.into_response();
                }
            }
            return playlist_response(
                &state,
                query.k.as_deref().unwrap_or(""),
                &head,
                &target_str,
                &final_uri,
                &referer,
                user_agent.as_deref(),
                status,
            );
        }
        // A TV gets media, not web pages (kopru.rs).
        if state.signer.is_some() && is_page(&content_type, &head) {
            return StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response();
        }
        if is_m3u8_candidate && (head.first() == Some(&0x47) || target_lower.contains(".ts")) {
            content_type = "video/mp2t".to_string();
        }
        if head.is_empty() {
            Body::empty()
        } else if cacheable {
            segment_body(
                upstream,
                head,
                state.segments,
                target_str,
                content_type.clone(),
                SEGMENT_IDLE,
            )
        } else if ended {
            Body::from(head)
        } else {
            let first = axum::body::Bytes::from(head);
            Body::from_stream(
                futures::stream::once(async move { Ok::<_, reqwest::Error>(first) })
                    .chain(upstream.bytes_stream()),
            )
        }
    };

    let mut resp = Response::new(body);
    *resp.status_mut() = status;
    if let Ok(hv) = HeaderValue::from_str(&content_type) {
        resp.headers_mut().insert(header::CONTENT_TYPE, hv);
    }
    // Drive the cache tee through EOF even when the origin sent a length.
    if let Some(len) = content_length.filter(|_| !cacheable) {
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

/// A text answer that also reads as text. Some hosts send segments as
/// `text/html`, so the type alone does not decide.
fn is_page(content_type: &str, head: &[u8]) -> bool {
    !net::is_media_content_type(content_type)
        && !head.starts_with(b"WEBVTT")
        && head
            .iter()
            .take(512)
            .all(|b| *b >= 0x80 || b.is_ascii_graphic() || b.is_ascii_whitespace())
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
    client: &reqwest::Client,
    target: &Url,
    method: &reqwest::Method,
    referer: &str,
    user_agent: Option<&str>,
) -> Option<reqwest::Response> {
    let req = apply_referer_and_origin(
        client
            .request(method.clone(), target.clone())
            .header(ACCEPT, "*/*"),
        referer,
    );
    let req = apply_user_agent(req, user_agent);
    let resp = req.send_site().await.ok()?;
    resp.status().is_success().then_some(resp)
}

fn peek_segment(cache: &Mutex<SegmentCache>, url: &str) -> Option<Arc<CachedSegment>> {
    let mut c = cache.lock().ok()?;
    c.sweep(Instant::now());
    c.ready.get(url).map(|(seg, _)| Arc::clone(seg))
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
    let length = last.map(|l| l.saturating_sub(start).saturating_add(1));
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

/// Files of a site that only answers a real browser are read through its hidden window.
fn served_by_webview(url: &Url) -> bool {
    crate::cloudflare::is_cf_webview_supported() && crate::cloudflare::is_cf_host(url.as_str())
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

    let raw_bytes = if served_by_webview(&target_uri) {
        match crate::cloudflare::fetch_bytes(target_uri.as_str(), &referer).await {
            Some(file) if (200..300).contains(&file.status) => file.body,
            _ => return StatusCode::NOT_FOUND.into_response(),
        }
    } else {
        let mut req = state
            .page_client()
            .get(target_uri)
            .header(ACCEPT, "text/vtt, text/plain, */*");
        req = apply_referer_and_origin(req, &referer);

        let Ok(mut upstream) = req.send_site().await else {
            return StatusCode::NOT_FOUND.into_response();
        };
        if !upstream.status().is_success() {
            let status =
                StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::NOT_FOUND);
            return status.into_response();
        }
        match read_up_to(&mut upstream, MAX_SUBTITLE_BYTES).await {
            Some(Ok(bytes)) => bytes,
            Some(Err(_)) => return StatusCode::PAYLOAD_TOO_LARGE.into_response(),
            None => return StatusCode::NOT_FOUND.into_response(),
        }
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

    if served_by_webview(&target_uri) {
        let Some(file) = crate::cloudflare::fetch_bytes(target_uri.as_str(), &referer)
            .await
            .filter(|f| (200..300).contains(&f.status) && f.content_type.starts_with("image/"))
        else {
            return StatusCode::NOT_FOUND.into_response();
        };
        let bytes = axum::body::Bytes::from(file.body);
        if bytes.len() <= IMG_CACHE_MAX_ITEM_BYTES {
            state.img_cache.write().await.insert(
                cache_key,
                CachedImage {
                    content_type: file.content_type.clone(),
                    bytes: bytes.clone(),
                },
            );
        }
        let mut resp = Response::new(Body::from(bytes));
        if let Ok(hv) = HeaderValue::from_str(&file.content_type) {
            resp.headers_mut().insert(header::CONTENT_TYPE, hv);
        }
        resp.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=86400"),
        );
        return resp;
    }

    let mut req = state
        .page_client()
        .get(target_uri)
        .header(ACCEPT, "image/avif,image/webp,image/apng,image/*,*/*;q=0.8");
    if !referer.is_empty() {
        if let Ok(hv) = HeaderValue::from_str(&referer) {
            req = req.header(REFERER, hv);
        }
    }

    let Ok(mut upstream) = req.send_site().await else {
        return StatusCode::NOT_FOUND.into_response();
    };

    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::NOT_FOUND);
    let content_type = upstream
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/jpeg")
        .to_string();

    // An image that fits the cache is read whole and kept; a larger one is
    // passed on as it arrives, never held in memory.
    let body = match read_up_to(&mut upstream, IMG_CACHE_MAX_ITEM_BYTES).await {
        Some(Ok(buf)) => {
            let bytes = axum::body::Bytes::from(buf);
            if status.is_success() && !bytes.is_empty() {
                state.img_cache.write().await.insert(
                    cache_key,
                    CachedImage {
                        content_type: content_type.clone(),
                        bytes: bytes.clone(),
                    },
                );
            }
            Body::from(bytes)
        }
        Some(Err(start)) => {
            let first = axum::body::Bytes::from(start);
            Body::from_stream(
                futures::stream::once(async move { Ok::<_, reqwest::Error>(first) })
                    .chain(upstream.bytes_stream()),
            )
        }
        None => return StatusCode::NOT_FOUND.into_response(),
    };

    let mut resp = Response::new(body);
    *resp.status_mut() = status;
    if let Ok(hv) = HeaderValue::from_str(&content_type) {
        resp.headers_mut().insert(header::CONTENT_TYPE, hv);
    }
    // Geçici hata saklanırsa afiş bir gün boyunca boş kalır.
    let keep = if status.is_success() {
        "public, max-age=86400"
    } else {
        "no-store"
    };
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static(keep));
    resp
}

/// Largest playlist the proxy buffers for rewriting (a long film's VOD playlist is ~1 MB).
const MAX_PLAYLIST_BYTES: usize = 8 * 1024 * 1024;
/// Bytes read before deciding whether a body is a playlist (`#EXTM3U`, after
/// an optional BOM and blank lines).
const PLAYLIST_SNIFF_BYTES: usize = 16;

#[allow(clippy::too_many_arguments)]
fn playlist_response(
    state: &ProxyState,
    request_key: &str,
    raw_bytes: &[u8],
    requested: &str,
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
        &|target| state.nested_key(request_key, target),
        ref_opt,
        user_agent,
    );
    remember_segments(
        &state.segments,
        requested,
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
        &|_| token.to_string(),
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
    key: &dyn Fn(&ProxyTarget) -> String,
    referer: Option<&str>,
    user_agent: Option<&str>,
) -> String {
    static RE_URI_ATTR: Lazy<Regex> = Lazy::new(|| Regex::new(r#"URI="([^"]+)""#).unwrap());

    let clean = |v: Option<&str>| {
        v.map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    let (referer, user_agent) = (clean(referer), clean(user_agent));
    let through_proxy = |abs: &Url| {
        let target = ProxyTarget {
            route: "proxy".into(),
            url: abs.to_string(),
            referer: referer.clone(),
            user_agent: user_agent.clone(),
        };
        target.to_url(public_base, &key(&target))
    };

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
                    format!("URI=\"{}\"", through_proxy(&abs))
                } else {
                    caps[0].to_string()
                }
            });
            out.push_str(&rewritten);
            out.push('\n');
        } else if let Ok(abs) = base_url.join(trimmed) {
            out.push_str(&through_proxy(&abs));
            out.push('\n');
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
        // Bayt yerine karakter: bozuk dosyada buraya Türkçe harf de gelebilir.
        let ms: String = frac.chars().chain("000".chars()).take(3).collect();
        let ms: u32 = ms.parse().ok()?;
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
const SEG_CACHE_MAX_BYTES: usize = if cfg!(target_os = "android") { 16 } else { 96 } * 1024 * 1024;
const MAX_SEGMENT_BYTES: usize = if cfg!(target_os = "android") { 6 } else { 24 } * 1024 * 1024;
const SEGMENT_FIRST: Duration = Duration::from_secs(10);
const SEGMENT_IDLE: Duration = Duration::from_secs(10);
const MAX_PREFETCH: usize = if cfg!(target_os = "android") {
    2
} else {
    PREFETCH_AHEAD
};
/// A read-ahead segment nobody asked for in this long is dropped: the viewer
/// seeked away, paused, or closed the player. Without it such segments stayed
/// until the byte limit pushed them out, which a stopped player never does.
const SEG_STALE_AFTER: Duration = Duration::from_secs(90);
/// Playlists whose segment order is remembered (the playing level, its audio
/// track, the timeline preview, a level or two from quality switches).
const MAX_PLAYLISTS: usize = 8;
/// Longer playlists play without read-ahead.
const MAX_PLAYLIST_SEGMENTS: usize = 30_000;

pub struct CachedSegment {
    bytes: axum::body::Bytes,
    content_type: String,
}

type Handoff = oneshot::Sender<(reqwest::Response, Vec<u8>, String)>;

/// The segments of one media playlist in play order, and the headers its
/// host wants. Every segment's index entry points here, so the order is
/// stored once per playlist, not once per segment.
struct Playlist {
    segments: Vec<Arc<str>>,
    referer: String,
    user_agent: Option<String>,
}

#[derive(Default)]
struct SegmentCache {
    /// Requested playlist URL -> its segments, oldest first.
    playlists: VecDeque<(String, Arc<Playlist>)>,
    /// Segment URL -> its playlist and its place in it.
    index: HashMap<Arc<str>, (Arc<Playlist>, usize)>,
    ready: HashMap<String, (Arc<CachedSegment>, Instant)>,
    order: VecDeque<String>,
    bytes: usize,
    inflight: HashMap<String, Option<oneshot::Sender<Handoff>>>,
    /// Read-ahead for the home bridge stays out of the local network.
    public_only: bool,
}

impl SegmentCache {
    fn insert(&mut self, url: String, seg: Arc<CachedSegment>) {
        self.insert_at(url, seg, Instant::now());
    }

    fn insert_at(&mut self, url: String, seg: Arc<CachedSegment>, now: Instant) {
        self.sweep(now);
        self.bytes += seg.bytes.len();
        if let Some((old, _)) = self.ready.insert(url.clone(), (seg, now)) {
            self.bytes -= old.bytes.len();
        }
        self.order.retain(|key| key != &url);
        self.order.push_back(url);
        while self.bytes > SEG_CACHE_MAX_BYTES {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            if let Some((old, _)) = self.ready.remove(&oldest) {
                self.bytes -= old.bytes.len();
            }
        }
    }

    /// Drops what the oldest entries of `order` name when it is already gone
    /// (played) or stale. `order` is by insertion time, so the walk stops at
    /// the first segment still fresh.
    fn sweep(&mut self, now: Instant) {
        while let Some(oldest) = self.order.front() {
            match self.ready.get(oldest) {
                Some((_, at)) if now.saturating_duration_since(*at) < SEG_STALE_AFTER => break,
                Some(_) => {
                    if let Some((old, _)) = self.ready.remove(oldest) {
                        self.bytes -= old.bytes.len();
                    }
                }
                None => {}
            }
            self.order.pop_front();
        }
    }

    fn take(&mut self, url: &str) -> Option<Arc<CachedSegment>> {
        let (seg, _) = self.ready.remove(url)?;
        self.bytes -= seg.bytes.len();
        Some(seg)
    }

    /// Removes a playlist's index entries (those another playlist has not
    /// taken over since).
    fn forget(&mut self, playlist: &Arc<Playlist>) {
        for url in &playlist.segments {
            if self
                .index
                .get(&**url)
                .is_some_and(|(owner, _)| Arc::ptr_eq(owner, playlist))
            {
                self.index.remove(&**url);
            }
        }
    }

    /// Records a playlist's segment order. A playlist fetched again (live
    /// streams, every few seconds) replaces its earlier copy, and only the
    /// newest few playlists are kept, so the index cannot grow with time.
    fn remember(
        &mut self,
        playlist_url: &str,
        segments: Vec<String>,
        referer: &str,
        user_agent: Option<&str>,
    ) {
        if let Some(i) = self.playlists.iter().position(|(u, _)| u == playlist_url) {
            if let Some((_, old)) = self.playlists.remove(i) {
                self.forget(&old);
            }
        }
        if segments.len() < 2 || segments.len() > MAX_PLAYLIST_SEGMENTS {
            return;
        }
        while self.playlists.len() >= MAX_PLAYLISTS {
            let Some((_, old)) = self.playlists.pop_front() else {
                break;
            };
            self.forget(&old);
        }
        let playlist = Arc::new(Playlist {
            segments: segments.into_iter().map(Arc::from).collect(),
            referer: referer.to_string(),
            user_agent: user_agent
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
        });
        for (i, url) in playlist.segments.iter().enumerate() {
            self.index
                .insert(Arc::clone(url), (Arc::clone(&playlist), i));
        }
        self.playlists
            .push_back((playlist_url.to_string(), playlist));
    }

    /// The next few segments after `url`, with the headers to fetch them.
    fn following(&self, url: &str) -> Option<(Vec<String>, Arc<Playlist>)> {
        let (playlist, i) = self.index.get(url)?;
        let next = playlist.segments[i + 1..]
            .iter()
            .filter(|u| &***u != url)
            .take(PREFETCH_AHEAD)
            .map(|u| u.to_string())
            .collect();
        Some((next, Arc::clone(playlist)))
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
    playlist_url: &str,
    segments: Vec<String>,
    referer: &str,
    user_agent: Option<&str>,
) {
    if let Ok(mut c) = cache.lock() {
        c.remember(playlist_url, segments, referer, user_agent);
    }
}

fn prefetch_after(cache: &Arc<Mutex<SegmentCache>>, url: &str) {
    let Ok(mut c) = cache.lock() else { return };
    let Some((following, playlist)) = c.following(url) else {
        return;
    };
    let client = media_client(c.public_only);
    for next_url in following {
        if c.ready.contains_key(&next_url) || c.inflight.contains_key(&next_url) {
            continue;
        }
        if c.inflight.len() >= MAX_PREFETCH {
            break;
        }
        let (tx, rx) = oneshot::channel();
        c.inflight.insert(next_url.clone(), Some(tx));
        let cache = Arc::clone(cache);
        let playlist = Arc::clone(&playlist);
        tokio::spawn(async move {
            let seg = fetch_segment(client, &next_url, &playlist, rx).await;
            let kept = match cache.lock() {
                Ok(mut c) => {
                    c.inflight.remove(&next_url);
                    match seg {
                        Some(seg) => {
                            c.insert(next_url, seg);
                            true
                        }
                        None => false,
                    }
                }
                Err(_) => false,
            };
            // Nothing else runs when the player stops asking, so the segment
            // just stored gets its own check once it would be stale.
            if kept {
                tokio::time::sleep(SEG_STALE_AFTER + Duration::from_secs(1)).await;
                if let Ok(mut c) = cache.lock() {
                    c.sweep(Instant::now());
                }
            }
        });
    }
}

/// Transfer the live response and bytes already read, without restarting the
/// CDN request. The downstream body owns the socket, so dropping it cancels I/O.
async fn fetch_segment(
    client: &reqwest::Client,
    url: &str,
    playlist: &Playlist,
    mut request: oneshot::Receiver<Handoff>,
) -> Option<Arc<CachedSegment>> {
    let req = apply_referer_and_origin(client.get(url).header(ACCEPT, "*/*"), &playlist.referer);
    let req = apply_user_agent(req, playlist.user_agent.as_deref());
    let mut resp = tokio::time::timeout(SEGMENT_FIRST, req.send_site())
        .await
        .ok()?
        .ok()?;
    if resp.status() != StatusCode::OK
        || resp.headers().contains_key(header::CONTENT_RANGE)
        || resp
            .content_length()
            .is_some_and(|n| n > MAX_SEGMENT_BYTES as u64)
    {
        return None;
    }
    let mut content_type = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_owned();
    let mut buf = Vec::new();
    loop {
        tokio::select! {
            biased;
            handoff = &mut request, if !buf.is_empty() => {
                let _ = handoff.ok()?.send((resp, buf, content_type));
                return None;
            }
            result = tokio::time::timeout(SEGMENT_IDLE, resp.chunk()) => {
                let Some(chunk) = result.ok()?.ok()? else {break};
                if chunk.len() > MAX_SEGMENT_BYTES - buf.len() {return None;}
                buf.extend_from_slice(&chunk);
                if is_genuine_hls_playlist(&buf[..buf.len().min(PLAYLIST_SNIFF_BYTES)]) {return None;}
                if buf.first() == Some(&0x47) && content_type != "video/mp2t" {content_type = "video/mp2t".into();}
            }
        }
    }
    (!buf.is_empty()).then(|| {
        Arc::new(CachedSegment {
            bytes: buf.into(),
            content_type,
        })
    })
}

/// Tee only bounded, complete segments into the cache. An error after headers
/// must abort the body, since an ordinary EOF would accept truncated media.
fn segment_body(
    upstream: reqwest::Response,
    prefix: Vec<u8>,
    cache: Arc<Mutex<SegmentCache>>,
    url: String,
    content_type: String,
    idle: Duration,
) -> Body {
    let saved = (prefix.len() <= MAX_SEGMENT_BYTES
        && upstream
            .content_length()
            .is_none_or(|n| n <= MAX_SEGMENT_BYTES as u64))
    .then(Vec::new);
    let prefix = Some(axum::body::Bytes::from(prefix));
    let cache_state = (cache, url, content_type);
    Body::from_stream(futures::stream::try_unfold(
        (upstream, prefix, saved, cache_state),
        move |(mut resp, first, mut saved, state)| async move {
            let chunk = match first {
                Some(bytes) => Some(bytes),
                None => tokio::time::timeout(idle, resp.chunk())
                    .await
                    .map_err(|_| std::io::Error::from(std::io::ErrorKind::TimedOut))?
                    .map_err(std::io::Error::other)?,
            };
            let Some(bytes) = chunk else {
                let (cache, url, content_type) = state;
                if let Some(buf) = saved {
                    if let Ok(mut c) = cache.lock() {
                        c.insert(
                            url,
                            Arc::new(CachedSegment {
                                bytes: buf.into(),
                                content_type,
                            }),
                        );
                    }
                }
                return Ok::<_, std::io::Error>(None);
            };
            if let Some(buf) = &mut saved {
                if bytes.len() <= MAX_SEGMENT_BYTES - buf.len() {
                    buf.extend_from_slice(&bytes);
                } else {
                    saved = None;
                }
            }
            Ok(Some((bytes, (resp, None, saved, state))))
        },
    ))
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
            &|_| TOKEN.to_string(),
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
mod memory_tests {
    use super::*;

    fn seg(len: usize) -> Arc<CachedSegment> {
        Arc::new(CachedSegment {
            bytes: axum::body::Bytes::from(vec![0u8; len]),
            content_type: "video/mp2t".into(),
        })
    }

    fn urls(prefix: &str, n: usize) -> Vec<String> {
        (0..n)
            .map(|i| format!("https://cdn.example/{prefix}/{i}.ts"))
            .collect()
    }

    #[test]
    fn image_cache_is_limited_by_bytes() {
        let mut cache = ImageCache::default();
        let item = |len: usize| CachedImage {
            content_type: "image/jpeg".into(),
            bytes: axum::body::Bytes::from(vec![0u8; len]),
        };
        for i in 0..200 {
            cache.insert(format!("k{i}"), item(512 * 1024));
            assert!(cache.bytes <= IMG_CACHE_MAX_BYTES);
            assert_eq!(cache.map.len(), cache.order.len());
        }
        assert!(cache.get("k199").is_some());
        assert!(cache.get("k0").is_none(), "oldest image is dropped first");
        // The same key again replaces the image and keeps the count right.
        let before = cache.bytes;
        cache.insert("k199".into(), item(1024));
        assert_eq!(cache.bytes, before - 512 * 1024 + 1024);
        assert_eq!(cache.map.len(), cache.order.len());
        // An image over the item limit is not kept.
        cache.insert("big".into(), item(IMG_CACHE_MAX_ITEM_BYTES + 1));
        assert!(cache.get("big").is_none());
    }

    #[test]
    fn played_and_stale_segments_leave_the_cache() {
        let mut cache = SegmentCache::default();
        let t0 = Instant::now();
        for i in 0..1000 {
            let url = format!("https://cdn.example/a/{i}.ts");
            cache.insert_at(url.clone(), seg(1000), t0);
            assert!(cache.take(&url).is_some());
            assert!(
                cache.order.len() <= 1,
                "a played segment's name does not stay behind"
            );
        }
        assert_eq!(cache.bytes, 0);

        // Segments nobody asks for: gone once they are stale.
        cache.insert_at("https://cdn.example/b/0.ts".into(), seg(1000), t0);
        cache.insert_at("https://cdn.example/b/1.ts".into(), seg(1000), t0);
        cache.sweep(t0 + SEG_STALE_AFTER / 2);
        assert_eq!(cache.ready.len(), 2);
        cache.sweep(t0 + SEG_STALE_AFTER);
        assert!(cache.ready.is_empty());
        assert!(cache.order.is_empty());
        assert_eq!(cache.bytes, 0);
    }

    #[test]
    fn segment_cache_keeps_its_byte_limit() {
        let mut cache = SegmentCache::default();
        let t0 = Instant::now();
        let each = 8 * 1024 * 1024;
        for i in 0..40 {
            cache.insert_at(format!("https://cdn.example/c/{i}.ts"), seg(each), t0);
            assert!(cache.bytes <= SEG_CACHE_MAX_BYTES);
        }
        assert_eq!(cache.bytes, cache.ready.len() * each);
        assert!(cache.ready.contains_key("https://cdn.example/c/39.ts"));
    }

    #[test]
    fn playlist_index_does_not_grow_with_refreshes() {
        let mut cache = SegmentCache::default();
        // A live playlist: a window of 6 segments that moves by one each fetch.
        for step in 0..500 {
            let window: Vec<String> = (step..step + 6)
                .map(|i| format!("https://cdn.example/live/{i}.ts"))
                .collect();
            cache.remember(
                "https://cdn.example/live/index.m3u8",
                window,
                "https://site.example/",
                None,
            );
            assert_eq!(cache.index.len(), 6);
            assert_eq!(cache.playlists.len(), 1);
        }
        let (next, playlist) = cache
            .following("https://cdn.example/live/499.ts")
            .expect("known segment");
        assert_eq!(
            next,
            [
                "https://cdn.example/live/500.ts",
                "https://cdn.example/live/501.ts",
                "https://cdn.example/live/502.ts",
                "https://cdn.example/live/503.ts",
            ]
        );
        assert_eq!(playlist.referer, "https://site.example/");
        assert!(cache.following("https://cdn.example/live/10.ts").is_none());

        // Many different playlists: only the newest few stay.
        for n in 0..50 {
            cache.remember(
                &format!("https://cdn.example/vod{n}/index.m3u8"),
                urls(&format!("vod{n}"), 100),
                "",
                Some(" VLC/3.0 "),
            );
        }
        assert_eq!(cache.playlists.len(), MAX_PLAYLISTS);
        assert_eq!(cache.index.len(), MAX_PLAYLISTS * 100);
        assert!(cache.following("https://cdn.example/vod0/0.ts").is_none());
        let (next, playlist) = cache.following("https://cdn.example/vod49/98.ts").unwrap();
        assert_eq!(next, ["https://cdn.example/vod49/99.ts"]);
        assert_eq!(playlist.user_agent.as_deref(), Some("VLC/3.0"));
        assert!(cache
            .following("https://cdn.example/vod49/99.ts")
            .unwrap()
            .0
            .is_empty());

        // A playlist that became empty (stream ended) forgets its segments.
        cache.remember("https://cdn.example/vod49/index.m3u8", Vec::new(), "", None);
        assert!(cache.following("https://cdn.example/vod49/98.ts").is_none());
        assert_eq!(cache.index.len(), (MAX_PLAYLISTS - 1) * 100);
    }

    #[test]
    fn broken_ass_time_is_skipped() {
        let ass = "[Events]\nFormat: Start, End, Text\nDialogue: 0:00:01.5é,0:00:02.00,bozuk\nDialogue: 0:00:03.5,0:00:04.25,sağlam\n";
        let vtt = ass_to_webvtt(ass).unwrap();
        assert!(vtt.contains("00:00:03.500 --> 00:00:04.250"), "{vtt}");
        assert!(!vtt.contains("bozuk"));
    }

    /// Bir anlık 503: tarayıcı bunu saklamaz, afiş sonraki istekte gelir.
    #[tokio::test]
    async fn failed_poster_is_not_cached() {
        let hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let app = Router::new().route(
            "/a.jpg",
            get(move || {
                let first = hits.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0;
                async move {
                    let status = if first {
                        StatusCode::SERVICE_UNAVAILABLE
                    } else {
                        StatusCode::OK
                    };
                    (status, [(header::CONTENT_TYPE, "image/jpeg")], "x")
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        net::allow_test_host(&listener);
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let proxy = StreamProxy::start().await.unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let url = proxy.proxy_image_url(&format!("{origin}/a.jpg"), None);
        for keep in ["no-store", "public, max-age=86400"] {
            let resp = client.get(&url).send().await.unwrap();
            assert_eq!(resp.headers()["cache-control"], keep);
        }
    }

    /// A URL that looks like a playlist but is a large video file is passed
    /// through as it arrives (it used to be read whole into memory first),
    /// and a real playlist at an extension-less URL is still rewritten.
    #[tokio::test]
    async fn playlist_lookalike_is_streamed_and_real_playlist_rewritten() {
        let video: Vec<u8> = std::iter::once(0x47u8)
            .chain((0..300_000u32).map(|i| (i % 251) as u8))
            .collect();
        let body = axum::body::Bytes::from(video.clone());
        let app = Router::new()
            .route(
                "/mi/video.m3u8",
                get(move || {
                    let b = body.clone();
                    async move { ([(header::CONTENT_TYPE, "application/octet-stream")], b) }
                }),
            )
            .route(
                "/plain",
                get(|| async {
                    (
                        [(header::CONTENT_TYPE, "text/plain")],
                        "\u{feff}\n#EXTM3U\n#EXTINF:4,\na.ts\n#EXTINF:4,\nb.ts\n",
                    )
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        net::allow_test_host(&listener);
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let proxy = StreamProxy::start().await.unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();

        let resp = client
            .get(proxy.proxy_stream_url(&format!("{origin}/mi/video.m3u8"), None))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status().as_u16(), 200);
        assert_eq!(resp.headers()["content-type"], "video/mp2t");
        assert_eq!(&resp.bytes().await.unwrap()[..], &video[..]);

        let resp = client
            .get(proxy.proxy_stream_url(&format!("{origin}/plain"), None))
            .send()
            .await
            .unwrap();
        assert!(resp.headers()["content-type"]
            .to_str()
            .unwrap()
            .contains("mpegurl"));
        let text = resp.text().await.unwrap();
        assert_eq!(text.matches("/proxy?k=").count(), 2, "{text}");
        let known = proxy.segments.lock().unwrap().index.len();
        assert_eq!(known, 2);
    }
}

#[cfg(test)]
mod stream_timeout_tests {
    use super::*;

    #[tokio::test]
    async fn segment_caches_only_after_eof() {
        let app = Router::new().route("/complete", get(|| async { "tail" }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/complete", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let resp = reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .get(&url)
            .send()
            .await
            .unwrap();
        let cache = Arc::new(Mutex::new(SegmentCache::default()));
        let mut stream = segment_body(
            resp,
            b"head".to_vec(),
            cache.clone(),
            url.clone(),
            "video/mp2t".into(),
            SEGMENT_IDLE,
        )
        .into_data_stream();
        assert_eq!(stream.next().await.unwrap().unwrap(), "head");
        assert!(peek_segment(&cache, &url).is_none());
        assert_eq!(stream.next().await.unwrap().unwrap(), "tail");
        assert!(stream.next().await.is_none());
        assert_eq!(peek_segment(&cache, &url).unwrap().bytes, "headtail");
    }

    #[tokio::test]
    async fn segment_forwards_prefix_then_errors_on_idle_without_caching() {
        let app = Router::new().route(
            "/slow",
            get(|| async {
                Body::from_stream(
                    futures::stream::once(async { Ok::<_, std::io::Error>("G") })
                        .chain(futures::stream::pending()),
                )
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/slow", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let mut resp = reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .get(&url)
            .send()
            .await
            .unwrap();
        let prefix = resp.chunk().await.unwrap().unwrap();
        let cache = Arc::new(Mutex::new(SegmentCache::default()));
        let mut stream = segment_body(
            resp,
            prefix.to_vec(),
            cache.clone(),
            url,
            "video/mp2t".into(),
            Duration::from_millis(100),
        )
        .into_data_stream();
        assert_eq!(stream.next().await.unwrap().unwrap(), "G");
        let error = tokio::time::timeout(Duration::from_secs(2), stream.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap_err();
        assert_eq!(
            error
                .into_inner()
                .downcast::<axum::Error>()
                .unwrap()
                .into_inner()
                .downcast::<std::io::Error>()
                .unwrap()
                .kind(),
            std::io::ErrorKind::TimedOut
        );
        assert!(cache.lock().unwrap().ready.is_empty());
    }

    async fn read_all(client: &reqwest::Client, url: &str) -> Result<usize, reqwest::Error> {
        let mut resp = client.get(url).send().await?;
        let mut total = 0;
        while let Some(chunk) = resp.chunk().await? {
            total += chunk.len();
        }
        Ok(total)
    }

    /// A body that needs longer than the page client's 15 s to arrive (a film
    /// served as one file, a large segment on a slow line): the page client
    /// gives up part-way, the stream client reads all of it. Slow on purpose,
    /// so it runs only when asked: `cargo test --lib -- --ignored slow_body`.
    #[tokio::test]
    #[ignore = "takes about 20 seconds"]
    async fn slow_body_is_cut_by_the_page_client_only() {
        const PIECES: u32 = 18;
        let app = Router::new().route(
            "/slow",
            get(|| async {
                Body::from_stream(futures::stream::unfold(0u32, |i| async move {
                    if i >= PIECES {
                        return None;
                    }
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    let piece = axum::body::Bytes::from(vec![b'x'; 1000]);
                    Some((Ok::<_, std::io::Error>(piece), i + 1))
                }))
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/slow", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let (page, stream) = tokio::join!(
            read_all(net::client(), &url),
            read_all(net::stream_client(), &url)
        );
        assert!(
            page.is_err_and(|e| e.is_timeout()),
            "the 15 s limit cuts it"
        );
        assert_eq!(stream.unwrap(), PIECES as usize * 1000);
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
        net::allow_test_host(&listener);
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
