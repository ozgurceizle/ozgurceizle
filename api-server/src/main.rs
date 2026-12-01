//! Headless, stealth, Origin-locked, encrypted Rust API for Özgürce İzle.
//!
//! Directly reuses the live `src-tauri/src/` provider, aggregator, proxy and
//! live TV modules so every GitHub update to `zersjs/ozgurceizle` is
//! automatically reflected here with zero code duplication.
//!
//! Security model:
//! - Mounted ONLY under a random secret URL prefix (`API_SECRET_PREFIX`).
//! - Locked strictly to `ALLOWED_ORIGIN` (`https://zersjs.github.io`) and
//!   `ALLOWED_REFERER_PREFIX` (`https://zersjs.github.io/ozgurceizle/site`).
//! - Every unauthorized, wrong-origin, malformed, replayed or unknown request
//!   returns a silent `404 Not Found` with empty body (stealth mode).
//! - API endpoints require `X-Api-Key` (constant-time), `X-Ts` (±60s window),
//!   unique `X-Nonce` (anti-replay) and `X-Sig` (HMAC-SHA256 over method, path,
//!   timestamp, nonce and body SHA-256).
//! - POST request bodies and ALL JSON responses are AES-256-GCM encrypted with
//!   AAD binding to `"{METHOD}:{PATH_AND_QUERY}:{TS}"`.
//! - Media/HLS/poster/subtitle proxy is exposed ONLY under `/{SECRET}/m/...`
//!   and locked to `ALLOWED_ORIGIN` / `ALLOWED_REFERER_PREFIX`.

#[path = "../../src-tauri/src/dns.rs"]
pub mod dns;
#[path = "../../src-tauri/src/models.rs"]
pub mod models;
#[path = "../../src-tauri/src/net.rs"]
pub mod net;
#[path = "../../src-tauri/src/providers/mod.rs"]
pub mod providers;
#[path = "../../src-tauri/src/aggregator.rs"]
pub mod aggregator;
#[path = "../../src-tauri/src/iptv.rs"]
pub mod iptv;
#[path = "../../src-tauri/src/live.rs"]
pub mod live;
#[path = "../../src-tauri/src/proxy.rs"]
pub mod proxy;

// Stubs for LAN-only desktop helpers referenced by proxy.rs (unused in headless API mode).
pub mod transfer {
    pub fn lan_ipv4() -> Result<std::net::Ipv4Addr, String> {
        Err("LAN transfer disabled in headless API".into())
    }
}
pub mod tvpage {
    pub fn router<S: Clone + Send + Sync + 'static>() -> axum::Router<S> {
        axum::Router::new()
    }
}

mod crypto;

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;

use axum::body::{to_bytes, Body};
use axum::extract::{DefaultBodyLimit, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use axum::Router;
use serde::{Deserialize, Serialize};
use serde_json::json;

use aggregator::Aggregator;
use crypto::{is_fresh_timestamp, BanGuard, EncryptedEnvelope, RateLimiter, ReplayGuard, SecurityConfig};
use models::{EpisodeItem, MediaItem, StreamResult, SubtitleTrack};
use proxy::StreamProxy;

const MAX_BODY_BYTES: usize = 64 * 1024;

struct ApiState {
    aggregator: Arc<Aggregator>,
    proxy: StreamProxy,
    local_proxy_base: String,
    public_media_base: String,
    http: reqwest::Client,
    sec: SecurityConfig,
    replay: ReplayGuard,
    rate: RateLimiter,
    ban: BanGuard,
}

impl ApiState {
    fn to_public_media(&self, local_url: String) -> String {
        if let Some(rest) = local_url.strip_prefix(&self.local_proxy_base) {
            format!("{}{}", self.public_media_base, rest)
        } else {
            local_url
        }
    }

    fn proxify_item(&self, mut item: MediaItem) -> MediaItem {
        if !item.poster.is_empty() {
            let local = self.proxy.proxy_image_url(&item.poster, Some(&item.url));
            item.poster = self.to_public_media(local);
        }
        item
    }

    fn proxify_items(&self, items: Vec<MediaItem>) -> Vec<MediaItem> {
        items.into_iter().map(|i| self.proxify_item(i)).collect()
    }

    fn proxify_subs(&self, subs: &mut [SubtitleTrack], referer: &str) {
        for s in subs {
            let local = self.proxy.proxy_subtitle_url(&s.file, Some(referer));
            s.file = self.to_public_media(local);
        }
    }

    async fn proxify_stream(&self, mut res: StreamResult) -> StreamResult {
        self.proxy.set_active_referer(&res.referer).await;
        let top_referer = res.referer.clone();
        for v in &mut res.sources {
            let referer = if v.referer.is_empty() {
                top_referer.clone()
            } else {
                v.referer.clone()
            };
            let local = self.proxy.proxy_stream_url(&v.stream_url, Some(&referer));
            v.stream_url = self.to_public_media(local);
            self.proxify_subs(&mut v.subtitles, &referer);
        }
        let local_top = self
            .proxy
            .proxy_stream_url(&res.stream_url, Some(&top_referer));
        res.stream_url = self.to_public_media(local_top);
        self.proxify_subs(&mut res.subtitles, &top_referer);
        res
    }

    fn proxify_channels(&self, list: Vec<live::LiveChannel>) -> Vec<live::LiveChannel> {
        list.into_iter()
            .map(|mut c| {
                let referer = if c.referer.is_empty() {
                    None
                } else {
                    Some(c.referer.as_str())
                };
                c.url = self.to_public_media(self.proxy.proxy_stream_url(&c.url, referer));
                if !c.logo.is_empty() {
                    c.logo = self.to_public_media(self.proxy.proxy_image_url(&c.logo, None));
                }
                c
            })
            .collect()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MovieStreamReq {
    item: MediaItem,
    #[serde(default)]
    force_refresh: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EpisodeStreamReq {
    series: MediaItem,
    episode: EpisodeItem,
    #[serde(default)]
    force_refresh: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct IptvLoadReq {
    source: iptv::IptvSource,
    #[serde(default)]
    force_refresh: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TmdbReq {
    path: String,
    #[serde(default)]
    params: HashMap<String, String>,
    #[serde(default)]
    key: Option<String>,
}

fn is_non_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.is_documentation()
                // CGNAT 100.64.0.0/10
                || (o[0] == 100 && (o[1] & 0b1100_0000) == 64)
                // Benchmarking 198.18.0.0/15
                || (o[0] == 198 && (o[1] == 18 || o[1] == 19))
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_non_public_ip(IpAddr::V4(v4));
            }
            let s = v6.segments();
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                // Unique local fc00::/7
                || (s[0] & 0xfe00) == 0xfc00
                // Link-local fe80::/10
                || (s[0] & 0xffc0) == 0xfe80
        }
    }
}

/// Strict SSRF guard: only public `http(s)` URLs whose DNS resolves exclusively
/// to globally routable public IP addresses are permitted.
async fn is_safe_public_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return false;
    }
    let Ok(parsed) = url::Url::parse(trimmed) else {
        return false;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let lower = host.trim_end_matches('.').to_ascii_lowercase();
    if lower.is_empty()
        || lower == "localhost"
        || lower.ends_with(".localhost")
        || lower.ends_with(".local")
        || lower.ends_with(".internal")
        || lower.ends_with(".arpa")
    {
        return false;
    }
    if let Ok(ip) = lower.parse::<IpAddr>() {
        return !is_non_public_ip(ip);
    }
    let port = parsed.port_or_known_default().unwrap_or(443);
    let Ok(addrs) = tokio::net::lookup_host((lower.as_str(), port)).await else {
        return false;
    };
    let mut found = false;
    for addr in addrs {
        found = true;
        if is_non_public_ip(addr.ip()) {
            return false;
        }
    }
    found
}

async fn validate_media_item_urls(item: &MediaItem) -> bool {
    if !is_safe_public_url(&item.url).await {
        return false;
    }
    for alt in &item.alternate_matches {
        if !alt.url.is_empty() && !is_safe_public_url(&alt.url).await {
            return false;
        }
    }
    true
}

fn is_valid_tmdb_path(path: &str) -> bool {
    if !path.starts_with('/') || path.len() > 128 || path.contains("..") || path.contains("//") {
        return false;
    }
    path.bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'-' | b'_'))
}

fn stealth_404() -> Response {
    (StatusCode::NOT_FOUND, Body::empty()).into_response()
}

fn client_ip(headers: &HeaderMap) -> String {
    headers
        .get("x-real-ip")
        .or_else(|| headers.get("cf-connecting-ip"))
        .and_then(|v| v.to_str().ok())
        .unwrap_or("unknown")
        .trim()
        .to_string()
}

fn origin_matches(headers: &HeaderMap, sec: &SecurityConfig, allow_referer_only: bool) -> bool {
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .map(str::trim);
    let referer = headers
        .get(header::REFERER)
        .and_then(|v| v.to_str().ok())
        .map(str::trim);

    if let Some(o) = origin {
        if o != sec.allowed_origin {
            return false;
        }
        // If Referer is also sent, verify it matches the allowed site prefix (or root origin).
        if let Some(r) = referer {
            if !r.starts_with(&sec.allowed_referer_prefix) && r != sec.allowed_origin && r != format!("{}/", sec.allowed_origin) {
                return false;
            }
        }
        return true;
    }

    if allow_referer_only {
        if let Some(r) = referer {
            return r.starts_with(&sec.allowed_referer_prefix)
                || r == sec.allowed_origin
                || r == format!("{}/", sec.allowed_origin);
        }
    }

    !sec.require_origin
}

fn attach_cors(resp: &mut Response, sec: &SecurityConfig) {
    if let Ok(origin_val) = HeaderValue::from_str(&sec.allowed_origin) {
        let h = resp.headers_mut();
        h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin_val);
        h.insert(header::VARY, HeaderValue::from_static("Origin"));
        h.insert(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            HeaderValue::from_static("X-Enc, Content-Length, Content-Range, Accept-Ranges"),
        );
    }
}

fn parse_query(query: Option<&str>) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Some(q) = query else {
        return out;
    };
    for pair in q.split('&') {
        if pair.is_empty() {
            continue;
        }
        let mut it = pair.splitn(2, '=');
        let k = it.next().unwrap_or("");
        let v = it.next().unwrap_or("");
        if let (Ok(kd), Ok(vd)) = (urlencoding::decode(k), urlencoding::decode(v)) {
            out.insert(kd.into_owned(), vd.into_owned());
        }
    }
    out
}

fn encode_response<T: Serialize>(
    sec: &SecurityConfig,
    aad: &[u8],
    encrypt: bool,
    value: &T,
) -> Response {
    let Ok(plain) = serde_json::to_vec(value) else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let body_bytes = if encrypt {
        let Ok(env) = sec.encrypt_json(&plain, aad) else {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        };
        let Ok(b) = serde_json::to_vec(&env) else {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        };
        b
    } else {
        plain
    };

    let mut resp = Response::new(Body::from(body_bytes));
    *resp.status_mut() = StatusCode::OK;
    let h = resp.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    if encrypt {
        h.insert("x-enc", HeaderValue::from_static("aes-256-gcm"));
    }
    attach_cors(&mut resp, sec);
    resp
}

/// Forwards `/{SECRET}/m/<rest>` to the internal `StreamProxy`, rewriting
/// local `127.0.0.1:<port>` URLs inside HLS playlists back to the stealth public base.
async fn handle_media_proxy(state: &ApiState, req: Request, sub_path: &str) -> Response {
    let headers = req.headers();
    // Strictly lock media/poster/HLS proxy to our GitHub Pages origin/referer.
    if !origin_matches(headers, &state.sec, true) {
        return stealth_404();
    }

    if req.method() == Method::OPTIONS {
        let mut resp = Response::new(Body::empty());
        *resp.status_mut() = StatusCode::NO_CONTENT;
        attach_cors(&mut resp, &state.sec);
        let h = resp.headers_mut();
        h.insert(
            header::ACCESS_CONTROL_ALLOW_METHODS,
            HeaderValue::from_static("GET, HEAD, OPTIONS"),
        );
        h.insert(
            header::ACCESS_CONTROL_ALLOW_HEADERS,
            HeaderValue::from_static("Range"),
        );
        return resp;
    }

    if req.method() != Method::GET && req.method() != Method::HEAD {
        return stealth_404();
    }

    let rest = sub_path.strip_prefix("/m").unwrap_or("");
    let query = req
        .uri()
        .query()
        .map(|q| format!("?{q}"))
        .unwrap_or_default();
    let target = format!("{}{}{}", state.local_proxy_base, rest, query);

    let mut upstream_req = state.http.get(&target);
    if let Some(range) = headers.get(header::RANGE) {
        upstream_req = upstream_req.header(header::RANGE, range);
    }

    let Ok(upstream) = upstream_req.send().await else {
        return StatusCode::BAD_GATEWAY.into_response();
    };

    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let content_type = upstream
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let content_range = upstream.headers().get(header::CONTENT_RANGE).cloned();
    let accept_ranges = upstream.headers().get(header::ACCEPT_RANGES).cloned();
    let cache_control = upstream.headers().get(header::CACHE_CONTROL).cloned();

    let is_playlist = content_type.contains("mpegurl") || rest.ends_with(".m3u8");

    let mut resp = if is_playlist {
        let Ok(bytes) = upstream.bytes().await else {
            return StatusCode::BAD_GATEWAY.into_response();
        };
        let text = String::from_utf8_lossy(&bytes);
        let rewritten = text.replace(&state.local_proxy_base, &state.public_media_base);
        Response::new(Body::from(rewritten.into_bytes()))
    } else {
        let stream = upstream.bytes_stream();
        Response::new(Body::from_stream(stream))
    };

    *resp.status_mut() = status;
    let h = resp.headers_mut();
    if let Ok(ct) = HeaderValue::from_str(&content_type) {
        h.insert(header::CONTENT_TYPE, ct);
    }
    if let Some(v) = content_range {
        h.insert(header::CONTENT_RANGE, v);
    }
    if let Some(v) = accept_ranges {
        h.insert(header::ACCEPT_RANGES, v);
    }
    if let Some(v) = cache_control {
        h.insert(header::CACHE_CONTROL, v);
    }
    h.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    attach_cors(&mut resp, &state.sec);
    resp
}

async fn handle_request(State(state): State<Arc<ApiState>>, req: Request) -> Response {
    let ip = client_ip(req.headers());
    if state.ban.is_banned(&ip) {
        return stealth_404();
    }

    // 1. Stealth prefix check — anything outside the secret prefix is a bare 404.
    let path = req.uri().path().to_string();
    let Some(sub_path) = path.strip_prefix(&state.sec.secret_prefix).map(str::to_string) else {
        state.ban.record_strike(&ip, 1);
        return stealth_404();
    };

    // 1b. Media/HLS/Poster/Subtitle proxy under `/{SECRET}/m/...` (locked to ALLOWED_ORIGIN).
    if sub_path.starts_with("/m/") {
        return handle_media_proxy(&state, req, &sub_path).await;
    }

    // 2. CORS preflight — ONLY respond for the exact allowed origin; bare 404 for everyone else.
    if req.method() == Method::OPTIONS {
        if !origin_matches(req.headers(), &state.sec, false) {
            state.ban.record_strike(&ip, 1);
            return stealth_404();
        }
        let mut resp = Response::new(Body::empty());
        *resp.status_mut() = StatusCode::NO_CONTENT;
        attach_cors(&mut resp, &state.sec);
        let h = resp.headers_mut();
        h.insert(
            header::ACCESS_CONTROL_ALLOW_METHODS,
            HeaderValue::from_static("GET, POST, OPTIONS"),
        );
        h.insert(
            header::ACCESS_CONTROL_ALLOW_HEADERS,
            HeaderValue::from_static("Content-Type, X-Api-Key, X-Ts, X-Nonce, X-Sig, X-Plain"),
        );
        h.insert(header::ACCESS_CONTROL_MAX_AGE, HeaderValue::from_static("600"));
        return resp;
    }

    // 3. Strict Origin check for API calls.
    if !origin_matches(req.headers(), &state.sec, false) {
        state.ban.record_strike(&ip, 2);
        return stealth_404();
    }

    let path_and_query = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str().to_string())
        .unwrap_or_else(|| path.clone());
    let query_map = parse_query(req.uri().query());

    // 4. Per-IP rate limit (stealth 404).
    if !state.rate.allow(&ip) {
        state.ban.record_strike(&ip, 1);
        return stealth_404();
    }

    // 5. Extract & verify auth headers (all failures return bare 404 + strike).
    let method = req.method().clone();
    let headers = req.headers();
    let Some(api_key) = headers.get("x-api-key").and_then(|v| v.to_str().ok()) else {
        state.ban.record_strike(&ip, 2);
        return stealth_404();
    };
    if !state.sec.verify_api_key(api_key) {
        state.ban.record_strike(&ip, 2);
        return stealth_404();
    }

    let Some(ts) = headers.get("x-ts").and_then(|v| v.to_str().ok()).map(str::to_string) else {
        state.ban.record_strike(&ip, 2);
        return stealth_404();
    };
    if !is_fresh_timestamp(&ts) {
        state.ban.record_strike(&ip, 1);
        return stealth_404();
    }

    let Some(nonce) = headers.get("x-nonce").and_then(|v| v.to_str().ok()).map(str::to_string) else {
        state.ban.record_strike(&ip, 2);
        return stealth_404();
    };
    let Some(sig) = headers.get("x-sig").and_then(|v| v.to_str().ok()).map(str::to_string) else {
        state.ban.record_strike(&ip, 2);
        return stealth_404();
    };

    let want_plain = !state.sec.require_encryption
        && headers
            .get("x-plain")
            .and_then(|v| v.to_str().ok())
            .map(|v| v == "1")
            .unwrap_or(false);
    let encrypt = !want_plain;

    // 6. Read bounded body and verify HMAC-SHA256 over canonical request.
    let Ok(raw_body) = to_bytes(req.into_body(), MAX_BODY_BYTES).await else {
        state.ban.record_strike(&ip, 1);
        return stealth_404();
    };
    if !state
        .sec
        .verify_hmac(method.as_str(), &path_and_query, &ts, &nonce, &raw_body, &sig)
    {
        state.ban.record_strike(&ip, 2);
        return stealth_404();
    }

    // 7. Anti-replay nonce check (only record after signature verified).
    if !state.replay.check_and_record(&nonce) {
        state.ban.record_strike(&ip, 2);
        return stealth_404();
    }

    // 8. Decrypt POST payload when encryption is active.
    let aad = format!("{}:{}:{}", method.as_str(), path_and_query, ts);
    let plain_body: Vec<u8> = if method == Method::POST && !raw_body.is_empty() {
        if encrypt {
            let Ok(env) = serde_json::from_slice::<EncryptedEnvelope>(&raw_body) else {
                state.ban.record_strike(&ip, 2);
                return stealth_404();
            };
            let Ok(dec) = state.sec.decrypt_json(&env, aad.as_bytes()) else {
                state.ban.record_strike(&ip, 2);
                return stealth_404();
            };
            dec
        } else {
            raw_body.to_vec()
        }
    } else {
        Vec::new()
    };

    // 9. Dispatch API routes under `/{API_SECRET_PREFIX}/v1/...`.
    match (method, sub_path.as_str()) {
        (Method::GET, "/v1/health") => {
            let providers = state.aggregator.provider_infos().len();
            encode_response(
                &state.sec,
                aad.as_bytes(),
                encrypt,
                &json!({
                    "ok": true,
                    "version": env!("CARGO_PKG_VERSION"),
                    "providers": providers,
                    "encrypted": encrypt,
                }),
            )
        }
        (Method::GET, "/v1/providers") => {
            let list = state.aggregator.provider_infos();
            encode_response(&state.sec, aad.as_bytes(), encrypt, &list)
        }
        (Method::GET, "/v1/popular") => {
            let refresh = matches!(
                query_map.get("refresh").map(String::as_str),
                Some("1" | "true")
            );
            let list = state.proxify_items(state.aggregator.popular_all(refresh).await);
            encode_response(&state.sec, aad.as_bytes(), encrypt, &list)
        }
        (Method::GET, "/v1/search") => {
            let q = query_map.get("q").map(String::as_str).unwrap_or("");
            if q.trim().is_empty() {
                return encode_response(&state.sec, aad.as_bytes(), encrypt, &Vec::<MediaItem>::new());
            }
            let list = state.proxify_items(state.aggregator.search_all(q).await);
            encode_response(&state.sec, aad.as_bytes(), encrypt, &list)
        }
        (Method::POST, "/v1/details") => {
            let Ok(item) = serde_json::from_slice::<MediaItem>(&plain_body) else {
                return stealth_404();
            };
            if !validate_media_item_urls(&item).await {
                state.ban.record_strike(&ip, 4);
                return stealth_404();
            }
            let details = state
                .aggregator
                .details(&item)
                .await
                .map(|d| state.proxify_item(d));
            encode_response(&state.sec, aad.as_bytes(), encrypt, &details)
        }
        (Method::POST, "/v1/stream/movie") => {
            let Ok(payload) = serde_json::from_slice::<MovieStreamReq>(&plain_body) else {
                return stealth_404();
            };
            if !validate_media_item_urls(&payload.item).await {
                state.ban.record_strike(&ip, 4);
                return stealth_404();
            }
            let res = match state
                .aggregator
                .movie_stream(&payload.item, payload.force_refresh)
                .await
            {
                Some(r) => Some(state.proxify_stream(r).await),
                None => None,
            };
            encode_response(&state.sec, aad.as_bytes(), encrypt, &res)
        }
        (Method::POST, "/v1/stream/episode") => {
            let Ok(payload) = serde_json::from_slice::<EpisodeStreamReq>(&plain_body) else {
                return stealth_404();
            };
            if !validate_media_item_urls(&payload.series).await
                || !is_safe_public_url(&payload.episode.url).await
            {
                state.ban.record_strike(&ip, 4);
                return stealth_404();
            }
            let res = match state
                .aggregator
                .episode_stream(&payload.series, &payload.episode, payload.force_refresh)
                .await
            {
                Some(r) => Some(state.proxify_stream(r).await),
                None => None,
            };
            encode_response(&state.sec, aad.as_bytes(), encrypt, &res)
        }
        (Method::GET, "/v1/live") => {
            let refresh = matches!(
                query_map.get("refresh").map(String::as_str),
                Some("1" | "true")
            );
            match live::channels(refresh).await {
                Ok(list) => {
                    let proxied = state.proxify_channels(list);
                    encode_response(&state.sec, aad.as_bytes(), encrypt, &proxied)
                }
                Err(e) => encode_response(
                    &state.sec,
                    aad.as_bytes(),
                    encrypt,
                    &json!({"ok": false, "error": e}),
                ),
            }
        }
        (Method::POST, "/v1/iptv/load") => {
            let Ok(payload) = serde_json::from_slice::<IptvLoadReq>(&plain_body) else {
                return stealth_404();
            };
            let url_ok = match &payload.source {
                iptv::IptvSource::M3u { url: Some(u), .. } if !u.trim().is_empty() => {
                    is_safe_public_url(u).await
                }
                iptv::IptvSource::M3u { .. } => true,
                iptv::IptvSource::Xtream { server, .. } => is_safe_public_url(server).await,
            };
            if !url_ok {
                state.ban.record_strike(&ip, 4);
                return stealth_404();
            }
            match iptv::load(payload.source, payload.force_refresh).await {
                Ok(mut list) => {
                    list.channels = state.proxify_channels(std::mem::take(&mut list.channels));
                    encode_response(&state.sec, aad.as_bytes(), encrypt, &list)
                }
                Err(e) => encode_response(
                    &state.sec,
                    aad.as_bytes(),
                    encrypt,
                    &json!({"ok": false, "error": e}),
                ),
            }
        }
        (Method::POST, "/v1/tmdb") => {
            let Ok(payload) = serde_json::from_slice::<TmdbReq>(&plain_body) else {
                return stealth_404();
            };
            if !is_valid_tmdb_path(&payload.path) {
                state.ban.record_strike(&ip, 4);
                return stealth_404();
            }
            let effective_key = payload
                .key
                .as_deref()
                .map(str::trim)
                .filter(|k| !k.is_empty() && *k != "server-managed")
                .map(str::to_string)
                .or_else(|| state.sec.tmdb_api_key.clone());
            let Some(tmdb_key) = effective_key else {
                return stealth_404();
            };
            let mut target = format!("https://api.themoviedb.org/3{}", payload.path);
            let mut qs: Vec<(String, String)> = payload.params.into_iter().collect();
            let is_v4_token = tmdb_key.len() > 60 || tmdb_key.contains('.');
            if !is_v4_token {
                qs.push(("api_key".into(), tmdb_key.clone()));
            }
            if !qs.is_empty() {
                let encoded: Vec<String> = qs
                    .into_iter()
                    .map(|(k, v)| format!("{}={}", urlencoding::encode(&k), urlencoding::encode(&v)))
                    .collect();
                target.push('?');
                target.push_str(&encoded.join("&"));
            }
            let mut req_b = state.http.get(&target).header(header::ACCEPT, "application/json");
            if is_v4_token {
                req_b = req_b.bearer_auth(&tmdb_key);
            }
            let Ok(resp) = req_b.send().await else {
                return StatusCode::BAD_GATEWAY.into_response();
            };
            if !resp.status().is_success() {
                return StatusCode::BAD_GATEWAY.into_response();
            }
            let Ok(val) = resp.json::<serde_json::Value>().await else {
                return StatusCode::BAD_GATEWAY.into_response();
            };
            encode_response(&state.sec, aad.as_bytes(), encrypt, &val)
        }
        _ => stealth_404(),
    }
}

#[tokio::main]
async fn main() {
    let sec = SecurityConfig::from_env().unwrap_or_else(|e| {
        eprintln!("ozgurceizle-api config error: {e}");
        std::process::exit(1);
    });

    let bind_addr: SocketAddr = std::env::var("API_BIND")
        .unwrap_or_else(|_| "127.0.0.1:4190".to_string())
        .parse()
        .unwrap_or_else(|e| {
            eprintln!("invalid API_BIND: {e}");
            std::process::exit(1);
        });

    let proxy = StreamProxy::start().await.unwrap_or_else(|e| {
        eprintln!("failed to start internal StreamProxy: {e}");
        std::process::exit(1);
    });
    let local_proxy_base = format!("http://127.0.0.1:{}", proxy.port());
    let public_media_base = format!("{}{}/m", sec.public_base_url, sec.secret_prefix);

    let rate = RateLimiter::new(sec.rate_limit_per_min);
    let state = Arc::new(ApiState {
        aggregator: Arc::new(Aggregator::new()),
        proxy,
        local_proxy_base,
        public_media_base,
        http: reqwest::Client::new(),
        sec,
        replay: ReplayGuard::new(),
        rate,
        ban: BanGuard::new(),
    });

    let app = Router::new()
        .fallback(any(handle_request))
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(bind_addr)
        .await
        .unwrap_or_else(|e| {
            eprintln!("bind {bind_addr} failed: {e}");
            std::process::exit(1);
        });

    eprintln!(
        "ozgurceizle-api listening on http://{bind_addr} (Origin-locked + stealth + AES-256-GCM + HMAC-SHA256 + media proxy)"
    );
    axum::serve(listener, app).await.unwrap_or_else(|e| {
        eprintln!("server error: {e}");
        std::process::exit(1);
    });
}
