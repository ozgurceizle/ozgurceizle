//! Headless, stealth, encrypted Rust API for Özgürce İzle.
//!
//! Directly reuses the live `src-tauri/src/` provider, aggregator and live TV
//! modules so every GitHub update to `zersjs/ozgurceizle` is automatically
//! reflected here with zero code duplication.
//!
//! Security model:
//! - Mounted ONLY under a random secret URL prefix (`API_SECRET_PREFIX`).
//! - Every unauthorized, malformed, replayed or unknown request returns a
//!   silent `404 Not Found` with empty body (stealth mode).
//! - Requires `X-Api-Key` (constant-time), `X-Ts` (±60s window), unique
//!   `X-Nonce` (anti-replay) and `X-Sig` (HMAC-SHA256 over method, path,
//!   timestamp, nonce and body SHA-256).
//! - Request bodies (POST) and ALL JSON responses are AES-256-GCM encrypted
//!   with AAD binding to `"{METHOD}:{PATH_AND_QUERY}:{TS}"`.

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

mod crypto;

use std::collections::HashMap;
use std::net::SocketAddr;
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
use crypto::{is_fresh_timestamp, EncryptedEnvelope, RateLimiter, ReplayGuard, SecurityConfig};
use models::{EpisodeItem, MediaItem};

const MAX_BODY_BYTES: usize = 64 * 1024;

struct ApiState {
    aggregator: Arc<Aggregator>,
    sec: SecurityConfig,
    replay: ReplayGuard,
    rate: RateLimiter,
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
    resp
}

async fn handle_request(State(state): State<Arc<ApiState>>, req: Request) -> Response {
    // 1. Stealth prefix check — anything outside the secret prefix is a bare 404.
    let path = req.uri().path().to_string();
    let Some(sub_path) = path.strip_prefix(&state.sec.secret_prefix) else {
        return stealth_404();
    };
    let path_and_query = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str().to_string())
        .unwrap_or_else(|| path.clone());
    let query_map = parse_query(req.uri().query());

    // 2. Per-IP rate limit (still returns stealth 404 to avoid fingerprinting).
    let ip = client_ip(req.headers());
    if !state.rate.allow(&ip) {
        return stealth_404();
    }

    // 3. Extract & verify auth headers (all failures return bare 404).
    let method = req.method().clone();
    let headers = req.headers();
    let Some(api_key) = headers.get("x-api-key").and_then(|v| v.to_str().ok()) else {
        return stealth_404();
    };
    if !state.sec.verify_api_key(api_key) {
        return stealth_404();
    }

    let Some(ts) = headers.get("x-ts").and_then(|v| v.to_str().ok()).map(str::to_string) else {
        return stealth_404();
    };
    if !is_fresh_timestamp(&ts) {
        return stealth_404();
    }

    let Some(nonce) = headers.get("x-nonce").and_then(|v| v.to_str().ok()).map(str::to_string) else {
        return stealth_404();
    };
    let Some(sig) = headers.get("x-sig").and_then(|v| v.to_str().ok()).map(str::to_string) else {
        return stealth_404();
    };

    let want_plain = !state.sec.require_encryption
        && headers
            .get("x-plain")
            .and_then(|v| v.to_str().ok())
            .map(|v| v == "1")
            .unwrap_or(false);
    let encrypt = !want_plain;

    // 4. Read bounded body and verify HMAC-SHA256 over canonical request.
    let Ok(raw_body) = to_bytes(req.into_body(), MAX_BODY_BYTES).await else {
        return stealth_404();
    };
    if !state
        .sec
        .verify_hmac(method.as_str(), &path_and_query, &ts, &nonce, &raw_body, &sig)
    {
        return stealth_404();
    }

    // 5. Anti-replay nonce check (only record after signature verified).
    if !state.replay.check_and_record(&nonce) {
        return stealth_404();
    }

    // 6. Decrypt POST payload when encryption is active.
    let aad = format!("{}:{}:{}", method.as_str(), path_and_query, ts);
    let plain_body: Vec<u8> = if method == Method::POST && !raw_body.is_empty() {
        if encrypt {
            let Ok(env) = serde_json::from_slice::<EncryptedEnvelope>(&raw_body) else {
                return stealth_404();
            };
            let Ok(dec) = state.sec.decrypt_json(&env, aad.as_bytes()) else {
                return stealth_404();
            };
            dec
        } else {
            raw_body.to_vec()
        }
    } else {
        Vec::new()
    };

    // 7. Dispatch API routes under `/{API_SECRET_PREFIX}/v1/...`.
    match (method, sub_path) {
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
            let list = state.aggregator.popular_all(refresh).await;
            encode_response(&state.sec, aad.as_bytes(), encrypt, &list)
        }
        (Method::GET, "/v1/search") => {
            let q = query_map.get("q").map(String::as_str).unwrap_or("");
            if q.trim().is_empty() {
                return encode_response(&state.sec, aad.as_bytes(), encrypt, &Vec::<MediaItem>::new());
            }
            let list = state.aggregator.search_all(q).await;
            encode_response(&state.sec, aad.as_bytes(), encrypt, &list)
        }
        (Method::POST, "/v1/details") => {
            let Ok(item) = serde_json::from_slice::<MediaItem>(&plain_body) else {
                return stealth_404();
            };
            let details = state.aggregator.details(&item).await;
            encode_response(&state.sec, aad.as_bytes(), encrypt, &details)
        }
        (Method::POST, "/v1/stream/movie") => {
            let Ok(payload) = serde_json::from_slice::<MovieStreamReq>(&plain_body) else {
                return stealth_404();
            };
            let res = state
                .aggregator
                .movie_stream(&payload.item, payload.force_refresh)
                .await;
            encode_response(&state.sec, aad.as_bytes(), encrypt, &res)
        }
        (Method::POST, "/v1/stream/episode") => {
            let Ok(payload) = serde_json::from_slice::<EpisodeStreamReq>(&plain_body) else {
                return stealth_404();
            };
            let res = state
                .aggregator
                .episode_stream(&payload.series, &payload.episode, payload.force_refresh)
                .await;
            encode_response(&state.sec, aad.as_bytes(), encrypt, &res)
        }
        (Method::GET, "/v1/live") => {
            let refresh = matches!(
                query_map.get("refresh").map(String::as_str),
                Some("1" | "true")
            );
            match live::channels(refresh).await {
                Ok(list) => encode_response(&state.sec, aad.as_bytes(), encrypt, &list),
                Err(e) => encode_response(
                    &state.sec,
                    aad.as_bytes(),
                    encrypt,
                    &json!({"ok": false, "error": e}),
                ),
            }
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

    let rate = RateLimiter::new(sec.rate_limit_per_min);
    let state = Arc::new(ApiState {
        aggregator: Arc::new(Aggregator::new()),
        sec,
        replay: ReplayGuard::new(),
        rate,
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

    eprintln!("ozgurceizle-api listening on http://{bind_addr} (stealth + AES-256-GCM + HMAC-SHA256)");
    axum::serve(listener, app).await.unwrap_or_else(|e| {
        eprintln!("server error: {e}");
        std::process::exit(1);
    });
}
