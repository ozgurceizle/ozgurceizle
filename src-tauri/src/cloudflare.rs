//! Cloudflare-protected site requests via a persistent hidden WebView.
//!
//! Some sites pass Cloudflare in a real browser engine (WebView2 / WKWebView /
//! WebKitGTK) without issuing a `cf_clearance` cookie, while `reqwest` / `curl`
//! hit "Just a moment" due to TLS/HTTP2 fingerprinting. Keeping a hidden
//! per-host WebView window (`cf-<slug>`) loaded at the site's origin and running
//! same-origin `fetch()` inside it uses the browser's own TLS stack, cookies,
//! and JS environment for HTML, JSON, POST, and AJAX requests.
//!
//! If the origin shows an interactive Cloudflare / Turnstile challenge on first
//! load, the window is shown so the user can complete it, then hidden again.
//!
//! On Android/iOS, Tauri cannot open secondary WebView windows; [`is_cf_webview_supported`]
//! returns `false` so CF-only providers can be gated cleanly and builds stay green.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use once_cell::sync::{Lazy, OnceCell};
use url::Url;

use crate::models::StreamResult;

/// Request executed inside a host's hidden WebView via `fetch()`.
#[derive(Debug, Clone)]
pub struct FetchRequest {
    pub url: String,
    pub method: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
    pub referer: Option<String>,
}

/// Response returned from the hidden WebView's `fetch()` call.
#[derive(Debug, Clone)]
pub struct FetchResponse {
    pub status: u16,
    pub body: String,
    pub final_url: String,
}

/// Platform-specific WebView fetch backend installed by `lib.rs` on desktop.
pub type Fetcher = Arc<
    dyn Fn(FetchRequest) -> Pin<Box<dyn Future<Output = Option<FetchResponse>> + Send>>
        + Send
        + Sync,
>;

/// Platform-specific WebView iframe embed resolver installed by `lib.rs` on desktop.
/// Used as a fallback by `net::resolve_embed` when an embed player uses runtime
/// polymorphic JS obfuscation that static HTML extractors cannot decode.
pub type EmbedResolver = Arc<
    dyn Fn(String, String) -> Pin<Box<dyn Future<Output = Option<StreamResult>> + Send>>
        + Send
        + Sync,
>;

const FAIL_COOLDOWN: Duration = Duration::from_secs(10 * 60);

static FETCHER: OnceCell<Fetcher> = OnceCell::new();
static EMBED_RESOLVER: OnceCell<EmbedResolver> = OnceCell::new();
static CF_HOSTS: Lazy<RwLock<HashSet<String>>> = Lazy::new(Default::default);
static LOCKS: Lazy<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> =
    Lazy::new(Default::default);
static FAILED: Lazy<Mutex<HashMap<String, Instant>>> = Lazy::new(Default::default);

/// Returns `true` on platforms that support hidden Cloudflare WebView windows
/// (desktop: Windows, macOS, Linux) and `false` on mobile (Android, iOS).
///
/// Safe to call during startup (e.g. `Aggregator::new()`) before Tauri's
/// `setup` hook installs the runtime fetcher.
pub const fn is_cf_webview_supported() -> bool {
    !cfg!(any(target_os = "android", target_os = "ios"))
}

/// Installs the desktop WebView fetch backend. Called once from `lib.rs`.
pub fn set_fetcher(fetcher: Fetcher) {
    let _ = FETCHER.set(fetcher);
}

/// Installs the desktop WebView iframe embed resolver. Called once from `lib.rs`.
pub fn set_embed_resolver(resolver: EmbedResolver) {
    let _ = EMBED_RESOLVER.set(resolver);
}

/// Registers a host or URL as Cloudflare-protected so `net` routes its
/// requests directly through the hidden WebView fetch engine.
pub fn register_cf_host(host_or_url: &str) {
    let Some(site) = site_of(host_or_url) else {
        return;
    };
    if let Ok(mut set) = CF_HOSTS.write() {
        set.insert(site);
    }
}

/// Convenience helper to register multiple Cloudflare-protected hosts/URLs.
pub fn register_cf_hosts(hosts: &[&str]) {
    if let Ok(mut set) = CF_HOSTS.write() {
        for h in hosts {
            if let Some(site) = site_of(h) {
                set.insert(site);
            }
        }
    }
}

fn site_matches(host: &str, registered: &str) -> bool {
    host == registered || host.ends_with(&format!(".{registered}"))
}

/// Returns `true` if `url_or_host` belongs to a statically registered or
/// dynamically detected Cloudflare-protected host (also respecting `sites.json`
/// domain aliases).
pub fn is_cf_host(url_or_host: &str) -> bool {
    let Some(site) = site_of(url_or_host) else {
        return false;
    };
    let Ok(set) = CF_HOSTS.read() else {
        return false;
    };
    if set.iter().any(|s| site_matches(&site, s)) {
        return true;
    }
    // Check if any registered canonical host currently maps to `site` via sites.json.
    for reg in set.iter() {
        if let Some(current) = crate::sites::current_host(reg) {
            let current_bare = current.strip_prefix("www.").unwrap_or(&current);
            if site_matches(&site, current_bare) {
                return true;
            }
        }
    }
    false
}

/// Is this HTTP response Cloudflare's challenge/interstitial page rather than the site?
pub fn is_challenge(status: u16, mitigated: bool, body: &str) -> bool {
    if mitigated {
        return true;
    }
    if !matches!(status, 403 | 429 | 503) {
        return false;
    }
    let head = &body[..body.len().min(20_000)];
    head.contains("challenge-platform")
        || head.contains("cf-chl")
        || head.contains("<title>Just a moment")
        || head.contains("cf_chl_opt")
        || head.contains("__CF$cv$params")
        || head.contains("challenges.cloudflare.com")
        || head.contains("Attention Required! | Cloudflare")
}

/// Extracts the normalized site name (`www.` stripped, lowercase) from a full
/// URL or bare hostname.
pub fn site_of(url_or_host: &str) -> Option<String> {
    let trimmed = url_or_host.trim();
    if trimmed.is_empty() {
        return None;
    }
    let host = if trimmed.contains("://") {
        Url::parse(trimmed).ok()?.host_str()?.to_ascii_lowercase()
    } else {
        let candidate = format!("https://{trimmed}");
        Url::parse(&candidate)
            .ok()?
            .host_str()?
            .to_ascii_lowercase()
    };
    if !host.contains('.') {
        return None;
    }
    Some(host.strip_prefix("www.").unwrap_or(&host).to_string())
}

/// Returns a per-site async mutex used to serialize window initialization and
/// challenge solving for the same host.
pub fn lock_for(site: &str) -> Arc<tokio::sync::Mutex<()>> {
    let mut locks = LOCKS.lock().unwrap_or_else(|e| e.into_inner());
    locks.entry(site.to_string()).or_default().clone()
}

/// Returns `true` if `site` recently failed Cloudflare verification and is in
/// cooldown (`FAIL_COOLDOWN`).
pub fn is_in_cooldown(site: &str) -> bool {
    FAILED
        .lock()
        .ok()
        .and_then(|m| m.get(site).map(|t| t.elapsed() < FAIL_COOLDOWN))
        .unwrap_or(false)
}

/// Marks `site` as failed so we do not repeatedly pop up challenge windows.
pub fn mark_failed(site: &str) {
    if let Ok(mut m) = FAILED.lock() {
        m.insert(site.to_string(), Instant::now());
    }
}

/// Clears any failure backoff for `site` (called after a successful fetch).
pub fn clear_failed(site: &str) {
    if let Ok(mut m) = FAILED.lock() {
        m.remove(site);
    }
}

/// Executes an HTTP request through the host's hidden Cloudflare WebView.
///
/// Rewrites the URL/Referer through `sites.rs` first. Returns `None` if the
/// WebView backend is unavailable (Android/tests), the site is in failure
/// backoff, or the fetch fails.
pub async fn fetch(mut req: FetchRequest) -> Option<FetchResponse> {
    let fetcher = FETCHER.get()?.clone();
    req.url = crate::sites::rewrite(&req.url);
    if let Some(ref r) = req.referer {
        if !r.trim().is_empty() {
            req.referer = Some(crate::sites::rewrite(r));
        }
    }
    let site = site_of(&req.url)?;
    if is_in_cooldown(&site) {
        return None;
    }
    let resp = fetcher(req).await?;
    clear_failed(&site);
    Some(resp)
}

/// Resolves an obfuscated embed player URL by loading it in a hidden same-origin
/// `<iframe>` inside the host's ready CF WebView and reading the runtime media URL
/// (`jwplayer` playlist / `<video>` / resource timing entries).
///
/// Returns `None` on platforms without WebView support (Android/iOS/tests), when
/// the host is in failure cooldown, or if no stream URL is detected.
pub async fn resolve_embed_in_webview(embed_url: &str, referer_url: &str) -> Option<StreamResult> {
    if !is_cf_webview_supported() {
        return None;
    }
    let resolver = EMBED_RESOLVER.get()?.clone();
    let rewritten_embed = crate::sites::rewrite(embed_url);
    let rewritten_ref = if referer_url.trim().is_empty() {
        String::new()
    } else {
        crate::sites::rewrite(referer_url)
    };
    let site = site_of(&rewritten_embed)?;
    if is_in_cooldown(&site) {
        return None;
    }
    resolver(rewritten_embed, rewritten_ref).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognises_challenge_pages() {
        let page = r#"<!DOCTYPE html><html><head><title>Just a moment...</title></head>
            <body><script src="/cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1"></script></body></html>"#;
        assert!(is_challenge(403, false, page));
        assert!(is_challenge(503, false, "x window._cf_chl_opt={} y"));
        assert!(is_challenge(
            403,
            false,
            "<title>Erişim yok · FilmMakinesi</title><script>window.__CF$cv$params={r:'abc'}</script>"
        ));
        assert!(is_challenge(
            429,
            false,
            "challenges.cloudflare.com/turnstile"
        ));
        assert!(is_challenge(200, true, ""));
        assert!(!is_challenge(200, false, page), "200 is the site itself");
        assert!(!is_challenge(403, false, "<h1>Forbidden</h1>"));
    }

    #[test]
    fn sites_drop_www_and_accept_bare_hosts() {
        assert_eq!(
            site_of("https://www.hdfilmcehennemi.nl/film/x").as_deref(),
            Some("hdfilmcehennemi.nl")
        );
        assert_eq!(
            site_of("https://Filmmakinesi.to/").as_deref(),
            Some("filmmakinesi.to")
        );
        assert_eq!(
            site_of("www.hdfilmcehennemi.nl").as_deref(),
            Some("hdfilmcehennemi.nl")
        );
        assert_eq!(
            site_of("hdfilmcehennemi.nl").as_deref(),
            Some("hdfilmcehennemi.nl")
        );
        assert!(site_of("yok").is_none());
        assert!(site_of("").is_none());
    }

    #[test]
    fn registers_and_matches_cf_hosts() {
        register_cf_host("https://www.cf-test-example.nl/foo");
        assert!(is_cf_host("https://cf-test-example.nl/bar"));
        assert!(is_cf_host("https://www.cf-test-example.nl/baz"));
        assert!(is_cf_host("https://sub.cf-test-example.nl/api"));
        assert!(!is_cf_host("https://not-cf-test-example.nl/"));
    }

    #[test]
    fn failure_cooldown_tracks_and_clears() {
        let site = "cooldown-test.example";
        clear_failed(site);
        assert!(!is_in_cooldown(site));
        mark_failed(site);
        assert!(is_in_cooldown(site));
        clear_failed(site);
        assert!(!is_in_cooldown(site));
    }
}
