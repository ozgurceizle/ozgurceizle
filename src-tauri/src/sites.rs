//! Site adresleri, sürüm çıkarmadan.
//!
//! Sağlayıcı kodu her sitenin bilinen (kanonik) adresini kullanır. Bir site
//! taşınınca depodaki `sites.json` eski adı yenisine eşler; uygulama açılışta
//! dosyayı çeker, diske saklar ve paylaşılan istemcinin bütün istekleri (adres,
//! `Referer`, `Origin`) yeni adrese gider. Kod değişmeden çalışmaya devam eder.
//!
//! Dosya biçimi:
//! ```json
//! { "version": 1, "hosts": { "kultfilmler.net": "kultfilmler.org" } }
//! ```

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::time::Duration;

use once_cell::sync::Lazy;
use reqwest::header::{HeaderValue, ORIGIN, REFERER};
use serde::Deserialize;
use url::Url;

/// Depodaki eşleme dosyası. Değiştirmek için `sites.json` düzenlenip main'e itilir.
pub const REMOTE_URL: &str =
    "https://raw.githubusercontent.com/ozgurceizle/ozgurceizle/main/sites.json";
const FETCH_TIMEOUT: Duration = Duration::from_secs(6);
const CACHE_FILE: &str = "sites.json";
/// Hatalı ya da kötü niyetli bir dosya sınırsız eşleme getiremez.
const MAX_ENTRIES: usize = 200;

static ALIASES: Lazy<RwLock<HashMap<String, String>>> = Lazy::new(Default::default);

/// Each provider's own addresses. A paired TV sends page addresses back to us
/// (kopru.rs); one that is not on its provider's site is not opened. New
/// addresses need no entry to work: [`learn`] adds what the listings return.
const SITES: &[(&str, &[&str])] = &[
    ("animecix", &["animecix.tv"]),
    ("animeizle", &["animeizle.net"]),
    ("anizm", &["anizm.com.tr", "anizm.net"]),
    ("archive", &["archive.org"]),
    ("atv", &["atv.com.tr"]),
    ("belgeselx", &["belgeselx.com"]),
    ("blender", &["video.blender.org"]),
    ("ddizi", &["ddizi.tel"]),
    ("diziasya", &["diziasya.com"]),
    ("dizifilmizle", &["dizifilmizle.cc"]),
    ("dizifon", &["dizifon.cc"]),
    ("dizilla", &["dizigom2.biz", "dizigom.news"]),
    ("dizipub", &["dizibox.live"]),
    ("dizirella", &["dizirella.one"]),
    ("diziyou", &["diziyou.love"]),
    ("dramakolik", &["dramakolik.co"]),
    ("drfilm", &["drfilmizle.com"]),
    ("filmanya", &["filmanya.com"]),
    ("filmcix", &["filmcix.com"]),
    ("filmizleyin", &["filmizleyin.net"]),
    ("filmkovasi", &["filmkovasi.co"]),
    ("filmmodu", &["filmmodu.cc", "filmmodu.one"]),
    ("hdfilmcehennemi", &["hdfilmcehennemi.is"]),
    (
        "hdfilmvip",
        &["hdfilmcehennemi.vip", "hdfilmcehennemi.mobi"],
    ),
    ("infilmizle", &["infilmizle.com"]),
    ("izlemovie", &["izle.movie"]),
    ("jetfilm", &["jetfilmizle.uk"]),
    ("kanald", &["kanald.com.tr"]),
    ("koreanturk", &["koreanturk.tv"]),
    ("kultfilmler", &["kultfilmler.net"]),
    ("minikago", &["minikago.com.tr"]),
    (
        "nasa",
        &[
            "images.nasa.gov",
            "images-api.nasa.gov",
            "images-assets.nasa.gov",
        ],
    ),
    ("nowtv", &["nowtv.com.tr"]),
    ("puhutv", &["puhutv.com"]),
    ("rarefilmm", &["rarefilmm.com"]),
    ("showtv", &["showtv.com.tr"]),
    ("sinemaizle", &["sinemaizle.org"]),
    ("startv", &["startv.com.tr"]),
    ("tranimeizle", &["tranimeizle.live"]),
    ("trtcocuk", &["trtcocuk.net.tr"]),
    ("turkceanime", &["turkceanime.com"]),
    ("tv2", &["tv2.com.tr"]),
    ("tv8", &["tv8.com.tr"]),
    ("youtube", &["youtube.com", "youtu.be"]),
];

static LEARNED: Lazy<RwLock<HashMap<String, HashSet<String>>>> = Lazy::new(Default::default);

fn host_of(url: &str) -> Option<String> {
    Url::parse(url).ok()?.host_str().map(bare)
}

/// Keeps the host of a page that `provider` itself listed.
pub fn learn(provider: &str, url: &str) {
    let Some(host) = host_of(url).filter(|h| valid_host(h)) else {
        return;
    };
    if LEARNED
        .read()
        .is_ok_and(|m| m.get(provider).is_some_and(|s| s.contains(&host)))
    {
        return;
    }
    if let Ok(mut m) = LEARNED.write() {
        let hosts = m.entry(provider.to_string()).or_default();
        if hosts.len() < MAX_ENTRIES {
            hosts.insert(host);
        }
    }
}

/// True when `url` is a page of `provider`'s site (or a subdomain of it).
pub fn belongs(provider: &str, url: &str) -> bool {
    let Some(host) = host_of(url) else {
        return false;
    };
    let under = |site: &str| {
        host.strip_suffix(site)
            .is_some_and(|rest| rest.is_empty() || rest.ends_with('.'))
    };
    SITES
        .iter()
        .filter(|(id, _)| *id == provider)
        .flat_map(|(_, sites)| *sites)
        .any(|site| under(site) || current_host(site).is_some_and(|now| under(&bare(&now))))
        || LEARNED
            .read()
            .is_ok_and(|m| m.get(provider).is_some_and(|s| s.contains(&host)))
}

#[derive(Deserialize)]
struct SitesFile {
    #[serde(default)]
    hosts: HashMap<String, String>,
}

/// A plain public host name: letters, digits, dots and dashes, with a dot,
/// not an IP address. Anything else in the file is ignored.
fn valid_host(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 253
        && host.contains('.')
        && host.parse::<IpAddr>().is_err()
        && !host.starts_with(['.', '-'])
        && !host.ends_with(['.', '-'])
        && !host.ends_with(".local")
        && !host.ends_with(".localhost")
        && host
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-')
}

fn bare(host: &str) -> String {
    host.trim()
        .trim_end_matches('.')
        .to_ascii_lowercase()
        .trim_start_matches("www.")
        .to_string()
}

/// Parses a sites file; returns the usable `canonical -> current` pairs.
pub fn parse(text: &str) -> Option<HashMap<String, String>> {
    let file: SitesFile = serde_json::from_str(text).ok()?;
    let map = file
        .hosts
        .into_iter()
        .map(|(from, to)| (bare(&from), bare(&to)))
        .filter(|(from, to)| valid_host(from) && valid_host(to) && from != to)
        .take(MAX_ENTRIES)
        .collect();
    Some(map)
}

/// Replaces the active mapping.
pub fn set(map: HashMap<String, String>) {
    if let Ok(mut w) = ALIASES.write() {
        *w = map;
    }
}

/// The host a request for `host` should go to now, if the site moved.
/// `www.` is kept: `www.site.net` becomes `www.newsite.org`.
pub fn current_host(host: &str) -> Option<String> {
    let host = host.to_ascii_lowercase();
    let (www, rest) = match host.strip_prefix("www.") {
        Some(rest) => ("www.", rest),
        None => ("", host.as_str()),
    };
    let map = ALIASES.read().ok()?;
    map.get(rest).map(|to| format!("{www}{to}"))
}

/// `url` pointed at the site's current address; unchanged when it did not move.
pub fn rewrite_url(url: &mut Url) -> bool {
    let Some(to) = url.host_str().and_then(current_host) else {
        return false;
    };
    url.set_host(Some(&to)).is_ok()
}

/// String form of [`rewrite_url`].
pub fn rewrite(url: &str) -> String {
    match Url::parse(url) {
        Ok(mut u) => {
            if rewrite_url(&mut u) {
                u.to_string()
            } else {
                url.to_string()
            }
        }
        Err(_) => url.to_string(),
    }
}

/// True when `url` belongs to the site whose canonical address is `base`,
/// whether the page still uses the old address or the new one.
pub fn same_site(url: &str, base: &str) -> bool {
    let host = |s: &str| Url::parse(s).ok().and_then(|u| u.host_str().map(bare));
    let (Some(a), Some(b)) = (host(url), host(base)) else {
        return false;
    };
    a == b || current_host(&b).map(|c| bare(&c)) == Some(a)
}

fn rewrite_header(req: &mut reqwest::Request, name: reqwest::header::HeaderName) {
    let Some(value) = req.headers().get(&name).and_then(|v| v.to_str().ok()) else {
        return;
    };
    let Ok(mut u) = Url::parse(value) else { return };
    if !rewrite_url(&mut u) {
        return;
    }
    // An Origin has no path; Url adds "/" when serialized.
    let text = if name == ORIGIN {
        u.origin().ascii_serialization()
    } else {
        u.to_string()
    };
    if let Ok(hv) = HeaderValue::from_str(&text) {
        req.headers_mut().insert(name, hv);
    }
}

/// Points a built request (address, `Referer`, `Origin`) at the current addresses.
pub fn rewrite_request(req: &mut reqwest::Request) {
    rewrite_url(req.url_mut());
    rewrite_header(req, REFERER);
    rewrite_header(req, ORIGIN);
}

/// `.send_site()` in place of `.send()`: the request goes to the site's current address.
pub trait SendSite {
    fn send_site(self) -> impl Future<Output = reqwest::Result<reqwest::Response>> + Send;
}

impl SendSite for reqwest::RequestBuilder {
    fn send_site(self) -> impl Future<Output = reqwest::Result<reqwest::Response>> + Send {
        let (client, req) = self.build_split();
        async move {
            let mut req = req?;
            rewrite_request(&mut req);
            client.execute(req).await
        }
    }
}

fn cache_path(dir: &Path) -> PathBuf {
    dir.join(CACHE_FILE)
}

/// Loads the copy kept on disk, then fetches the current file. A failed fetch
/// keeps the disk copy; a good one replaces it. Never blocks playback on errors.
pub async fn refresh(cache_dir: Option<PathBuf>) {
    if let Some(dir) = cache_dir.as_deref() {
        if let Some(map) = tokio::fs::read_to_string(cache_path(dir))
            .await
            .ok()
            .and_then(|t| parse(&t))
        {
            set(map);
        }
    }
    let fetched = tokio::time::timeout(FETCH_TIMEOUT, async {
        let resp = crate::net::client().get(REMOTE_URL).send().await.ok()?;
        if !resp.status().is_success() {
            return None;
        }
        resp.text().await.ok()
    })
    .await
    .ok()
    .flatten();
    let Some(text) = fetched else { return };
    let Some(map) = parse(&text) else { return };
    set(map);
    if let Some(dir) = cache_dir {
        let _ = tokio::fs::create_dir_all(&dir).await;
        let _ = tokio::fs::write(cache_path(&dir), text).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Tests share the global map: they hold this lock while they use it.
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[test]
    fn parse_drops_bad_entries() {
        let map = parse(
            r#"{"version":1,"hosts":{
                "Old.example":"new.example",
                "www.a.example":"www.b.example",
                "lan.example":"192.168.1.10",
                "x.example":"localhost",
                "y.example":"evil.local",
                "same.example":"same.example",
                "bad host.example":"ok.example"
            }}"#,
        )
        .unwrap();
        assert_eq!(
            map.get("old.example").map(String::as_str),
            Some("new.example")
        );
        assert_eq!(map.get("a.example").map(String::as_str), Some("b.example"));
        assert_eq!(map.len(), 2, "{map:?}");
        assert!(parse("not json").is_none());
    }

    #[test]
    fn rewrites_url_and_keeps_www_and_path() {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        set(HashMap::from([(
            "film1.example".into(),
            "film2.example".into(),
        )]));
        assert_eq!(
            rewrite("https://www.film1.example/arama?q=a"),
            "https://www.film2.example/arama?q=a"
        );
        assert_eq!(
            rewrite("https://film1.example/x"),
            "https://film2.example/x"
        );
        assert_eq!(
            rewrite("https://other.example/x"),
            "https://other.example/x"
        );
        assert!(same_site(
            "https://film2.example/a",
            "https://film1.example"
        ));
        assert!(same_site(
            "https://www.film1.example/a",
            "https://film1.example"
        ));
        assert!(!same_site(
            "https://other.example/a",
            "https://film1.example"
        ));
    }

    #[test]
    fn pages_belong_to_their_own_provider_only() {
        assert!(belongs("archive", "https://archive.org/details/x"));
        assert!(belongs("dizifon", "https://www.dizifon.cc/dizi/x/"));
        assert!(belongs("youtube", "https://m.youtube.com/watch?v=x"));
        for bad in [
            "https://evil.example/",
            "https://archive.org.evil.example/",
            "https://evilarchive.org/",
            "https://archive.org@evil.example/",
            "https://archive.org/",
            "",
        ] {
            assert!(!belongs("izlemovie", bad), "{bad}");
        }
        assert!(!belongs("t-new", "https://t-new.example/a"));
        learn("t-new", "https://www.t-new.example/list");
        assert!(belongs("t-new", "https://t-new.example/a"));
        assert!(!belongs("t-new", "https://x.t-new.example/a"));
        learn("t-new", "http://192.168.1.1/");
        assert!(!belongs("t-new", "http://192.168.1.1/"));
    }

    /// A provider without an entry would work in the app but lose its saved
    /// titles on the TV, and a stale entry would hide that its site moved.
    #[test]
    fn every_provider_has_its_address() {
        let code: String = std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/src/providers"))
            .unwrap()
            .map(|f| f.unwrap().path())
            .filter(|f| f.extension().is_some_and(|e| e == "rs"))
            .map(|f| std::fs::read_to_string(f).unwrap())
            .collect();
        for p in crate::aggregator::Aggregator::new().provider_infos() {
            let entry = SITES.iter().find(|(id, _)| *id == p.id);
            let (_, hosts) = entry.unwrap_or_else(|| panic!("{} has no address", p.id));
            for h in *hosts {
                assert!(code.contains(h), "{}: {h} is not in its code", p.id);
            }
        }
    }

    #[test]
    fn request_headers_follow() {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        set(HashMap::from([(
            "dizi1.example".into(),
            "dizi2.example".into(),
        )]));
        let mut req = reqwest::Client::new()
            .get("https://dizi1.example/api")
            .header(REFERER, "https://dizi1.example/sayfa")
            .header(ORIGIN, "https://dizi1.example")
            .build()
            .unwrap();
        rewrite_request(&mut req);
        assert_eq!(req.url().as_str(), "https://dizi2.example/api");
        assert_eq!(req.headers()[REFERER], "https://dizi2.example/sayfa");
        assert_eq!(req.headers()[ORIGIN], "https://dizi2.example");
    }
}
