use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use reqwest::header::{
    HeaderMap, HeaderValue, ACCEPT, ACCEPT_LANGUAGE, COOKIE, ORIGIN, REFERER, SET_COOKIE,
};
use scraper::{Html, Selector};
use serde_json::Value;
use tokio::sync::{Mutex, RwLock};
use url::Url;

use crate::models::{
    EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant, SubtitleTrack,
};
use crate::net;
use crate::providers::trait_def::MediaProvider;
use crate::sites::SendSite;

pub struct FilmmoduProvider;

const PRIMARY_BASE: &str = "https://filmmodu.cc";
const FALLBACK_BASE: &str = "https://www.filmmodu.one";
const SESSION_TTL: Duration = Duration::from_secs(20 * 60);
const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

#[derive(Clone)]
struct CachedSession {
    csrf: String,
    cookie: String,
    base_url: String,
    expires_at: Instant,
}

static SESSION_CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    let mut headers = HeaderMap::new();
    headers.insert(
        ACCEPT_LANGUAGE,
        HeaderValue::from_static("tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7"),
    );

    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .default_headers(headers)
        .timeout(Duration::from_secs(12))
        .connect_timeout(Duration::from_secs(8))
        .gzip(true)
        .brotli(true)
        .deflate(true)
        .redirect(reqwest::redirect::Policy::limited(8))
        .pool_max_idle_per_host(16)
        .build()
        .expect("failed to build Filmmodu session client")
});

static CACHED_SESSION: Lazy<RwLock<Option<CachedSession>>> = Lazy::new(|| RwLock::new(None));
static SESSION_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));
static ACTIVE_BASE: Lazy<RwLock<String>> = Lazy::new(|| RwLock::new(PRIMARY_BASE.to_string()));

static CSRF_RE_1: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?i)name=["']csrf-token["'][^>]+content=["']([^"']+)["']"#).unwrap()
});
static CSRF_RE_2: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?i)content=["']([^"']+)["'][^>]+name=["']csrf-token["']"#).unwrap()
});
static EPISODE_URL_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)/sezon-(\d+)/bolum-(\d+)").unwrap());
static MOVIE_ID_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?i)(?:movie_id|video_id|film_id)\s*[:=]\s*['"]?(\d+)['"]?"#).unwrap()
});
static WS_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());

static SEL_ARTICLE_CARDS: Lazy<Selector> = Lazy::new(|| {
    Selector::parse(r#"article a[href*="/film/"], article a[href*="/dizi/"]"#).unwrap()
});
static SEL_SERIES_CARDS: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"a.yd-afis, a[href*="/dizi/"]"#).unwrap());
static SEL_ALL_CARDS: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"a[href*="/film/"], a[href*="/dizi/"]"#).unwrap());
static SEL_IMG: Lazy<Selector> = Lazy::new(|| Selector::parse("img").unwrap());
static SEL_SOURCE_SRCSET: Lazy<Selector> =
    Lazy::new(|| Selector::parse("picture source[srcset]").unwrap());
static SEL_YD_TITLE: Lazy<Selector> = Lazy::new(|| Selector::parse("b.yd-afis-ad").unwrap());
static SEL_LD_JSON: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"script[type="application/ld+json"]"#).unwrap());
static SEL_H1: Lazy<Selector> = Lazy::new(|| Selector::parse("h1").unwrap());
static SEL_OG_IMG: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"meta[property="og:image"]"#).unwrap());
static SEL_FL_AFIS_IMG: Lazy<Selector> = Lazy::new(|| Selector::parse("div.fl-afis img").unwrap());
static SEL_FL_OZET: Lazy<Selector> = Lazy::new(|| Selector::parse("div.fl-ozet").unwrap());
static SEL_META_DESC: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"meta[name="description"]"#).unwrap());
static SEL_FL_YEAR: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"div.fl-kunye a[href*="/yil/"]"#).unwrap());
static SEL_EP_LINK: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"a[href*="/sezon-"]"#).unwrap());
static SEL_DATA_K: Lazy<Selector> = Lazy::new(|| Selector::parse("[data-k]").unwrap());
static SEL_PSEC: Lazy<Selector> = Lazy::new(|| Selector::parse("li.psec[data-k]").unwrap());

fn read_csrf(html: &str) -> String {
    if let Some(c) = CSRF_RE_1
        .captures(html)
        .or_else(|| CSRF_RE_2.captures(html))
    {
        return net::decode_entities(&c[1]).trim().to_string();
    }
    String::new()
}

fn read_cookies(headers: &HeaderMap) -> String {
    let mut parts = Vec::new();
    for val in headers.get_all(SET_COOKIE) {
        if let Ok(raw) = val.to_str() {
            let pair = raw.split(';').next().unwrap_or("").trim();
            if !pair.is_empty() {
                parts.push(pair.to_string());
            }
        }
    }
    parts.join("; ")
}

async fn observe_base(final_url: &str) {
    if let Ok(parsed) = Url::parse(final_url) {
        let host = parsed.host_str().unwrap_or("");
        if host.to_ascii_lowercase().contains("filmmodu.") {
            let origin = parsed.origin().ascii_serialization();
            if origin != "null" {
                let mut w = ACTIVE_BASE.write().await;
                *w = origin.trim_end_matches('/').to_string();
            }
        }
    }
}

async fn get_active_base() -> String {
    ACTIVE_BASE.read().await.clone()
}

async fn clear_cached_session() {
    let mut w = CACHED_SESSION.write().await;
    *w = None;
}

async fn get_session(force: bool) -> Option<CachedSession> {
    if !force {
        let r = CACHED_SESSION.read().await;
        if let Some(existing) = r.as_ref() {
            if existing.expires_at > Instant::now() {
                return Some(existing.clone());
            }
        }
    }

    let _guard = SESSION_LOCK.lock().await;
    if !force {
        let r = CACHED_SESSION.read().await;
        if let Some(existing) = r.as_ref() {
            if existing.expires_at > Instant::now() {
                return Some(existing.clone());
            }
        }
    }

    let current_base = get_active_base().await;
    let candidates = if current_base.eq_ignore_ascii_case(FALLBACK_BASE) {
        [FALLBACK_BASE, PRIMARY_BASE]
    } else {
        [PRIMARY_BASE, FALLBACK_BASE]
    };

    for base_candidate in candidates {
        let Ok(res) = SESSION_CLIENT
            .get(format!("{base_candidate}/"))
            .send_site()
            .await
        else {
            continue;
        };
        if !res.status().is_success() {
            continue;
        }
        let final_url = res.url().as_str().to_string();
        let cookie = read_cookies(res.headers());
        let Ok(html) = res.text().await else {
            continue;
        };
        let csrf = read_csrf(&html);
        if csrf.is_empty() {
            continue;
        }

        observe_base(&final_url).await;
        let effective_base = Url::parse(&final_url)
            .ok()
            .filter(|u| {
                u.host_str()
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .contains("filmmodu.")
            })
            .map(|u| {
                u.origin()
                    .ascii_serialization()
                    .trim_end_matches('/')
                    .to_string()
            })
            .filter(|s| s != "null")
            .unwrap_or_else(|| base_candidate.to_string());

        let fresh = CachedSession {
            csrf,
            cookie,
            base_url: effective_base.clone(),
            expires_at: Instant::now() + SESSION_TTL,
        };
        {
            let mut w = CACHED_SESSION.write().await;
            *w = Some(fresh.clone());
        }
        {
            let mut ab = ACTIVE_BASE.write().await;
            *ab = effective_base;
        }
        return Some(fresh);
    }

    CACHED_SESSION.read().await.clone()
}

struct PageFetch {
    html: String,
    final_url: String,
    csrf: String,
    cookie: String,
}

async fn fetch_page(url: &str, referer: Option<&str>) -> Option<PageFetch> {
    let mut targets = vec![url.to_string()];
    let lower = url.to_ascii_lowercase();
    if lower.starts_with(&PRIMARY_BASE.to_ascii_lowercase()) {
        targets.push(format!("{FALLBACK_BASE}{}", &url[PRIMARY_BASE.len()..]));
    } else if lower.starts_with(&FALLBACK_BASE.to_ascii_lowercase()) {
        targets.push(format!("{PRIMARY_BASE}{}", &url[FALLBACK_BASE.len()..]));
    }

    let cached_cookie = CACHED_SESSION
        .read()
        .await
        .as_ref()
        .map(|s| s.cookie.clone())
        .unwrap_or_default();

    for target in targets {
        let Ok(parsed) = Url::parse(&target) else {
            continue;
        };
        let mut req = SESSION_CLIENT.get(parsed);
        if let Some(r) = referer.filter(|s| !s.trim().is_empty()) {
            if let Ok(hv) = HeaderValue::from_str(r) {
                req = req.header(REFERER, hv);
            }
        }
        if !cached_cookie.is_empty() {
            if let Ok(hv) = HeaderValue::from_str(&cached_cookie) {
                req = req.header(COOKIE, hv);
            }
        }

        let Ok(res) = req.send_site().await else {
            continue;
        };
        if !res.status().is_success() {
            continue;
        }
        let final_url = res.url().as_str().to_string();
        let mut cookie = read_cookies(res.headers());
        if cookie.is_empty() {
            cookie = cached_cookie.clone();
        }
        let Ok(html) = res.text().await else {
            continue;
        };
        if html.is_empty() {
            continue;
        }

        observe_base(&final_url).await;
        let csrf = read_csrf(&html);
        return Some(PageFetch {
            html,
            final_url,
            csrf,
            cookie,
        });
    }

    None
}

fn read_psec_labels(doc: &Html) -> HashMap<usize, String> {
    let mut map = HashMap::new();
    for li in doc.select(&SEL_PSEC) {
        let Some(idx_str) = li.value().attr("data-k") else {
            continue;
        };
        let Ok(idx) = idx_str.trim().parse::<usize>() else {
            continue;
        };
        let raw_txt = li.text().collect::<String>();
        let clean = net::decode_entities(WS_RE.replace_all(&raw_txt, " ").trim());
        if !clean.trim().is_empty() {
            map.insert(idx, clean.trim().to_string());
        }
    }
    map
}

fn parse_data_k_sources(json: &str) -> Vec<(usize, String, String)> {
    let mut list = Vec::new();
    let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(json) else {
        return list;
    };

    for (idx, el) in arr.into_iter().enumerate() {
        let Some(obj) = el.as_object() else {
            continue;
        };
        // Skip YouTube trailer entries ({ "y": "..." })
        if let Some(y_val) = obj.get("y") {
            let has_y = match y_val {
                Value::String(s) => !s.trim().is_empty(),
                Value::Null => false,
                other => !other.to_string().trim().is_empty(),
            };
            if has_y {
                continue;
            }
        }

        let id = obj.get("i").and_then(|v| match v {
            Value::String(s) => Some(s.clone()),
            Value::Number(n) => Some(n.to_string()),
            _ => None,
        });
        let sig = obj.get("s").and_then(|v| v.as_str()).map(str::to_string);

        if let (Some(i), Some(s)) = (id, sig) {
            if !i.trim().is_empty() && !s.trim().is_empty() {
                list.push((idx, i, s));
            }
        }
    }

    list
}

async fn fetch_px_embed_url(
    page_base: &str,
    referer_url: &str,
    id: &str,
    signature: &str,
    csrf: &str,
    cookie: &str,
) -> Option<String> {
    for attempt in 0..2 {
        let (use_csrf, use_cookie, use_base) = if attempt == 0 {
            (csrf.to_string(), cookie.to_string(), page_base.to_string())
        } else {
            let fresh = get_session(true).await?;
            (fresh.csrf, fresh.cookie, fresh.base_url)
        };

        let mut req = SESSION_CLIENT
            .post(format!("{use_base}/px"))
            .form(&[("i", id), ("s", signature)])
            .header(ACCEPT, "application/json")
            .header("X-Requested-With", "XMLHttpRequest");

        if !use_csrf.is_empty() {
            if let Ok(hv) = HeaderValue::from_str(&use_csrf) {
                req = req.header("X-CSRF-TOKEN", hv);
            }
        }
        if let Ok(hv) = HeaderValue::from_str(referer_url) {
            req = req.header(REFERER, hv);
        }
        if let Ok(hv) = HeaderValue::from_str(&use_base) {
            req = req.header(ORIGIN, hv);
        }
        if !use_cookie.is_empty() {
            if let Ok(hv) = HeaderValue::from_str(&use_cookie) {
                req = req.header(COOKIE, hv);
            }
        }

        let Ok(res) = req.send_site().await else {
            continue;
        };
        let status = res.status().as_u16();
        if (status == 419 || status == 502) && attempt == 0 {
            continue;
        }
        if !res.status().is_success() {
            return None;
        }
        let Ok(body) = res.text().await else {
            return None;
        };
        if body.trim().is_empty() {
            return None;
        }
        let Ok(doc) = serde_json::from_str::<Value>(&body) else {
            return None;
        };
        if let Some(raw_u) = doc.get("u").and_then(|v| v.as_str()) {
            let abs = net::absolute_url(raw_u, &format!("{use_base}/"));
            if !abs.is_empty() {
                return Some(abs);
            }
        }
        return None;
    }
    None
}

#[async_trait::async_trait]
impl MediaProvider for FilmmoduProvider {
    fn id(&self) -> &'static str {
        "filmmodu"
    }

    fn name(&self) -> &'static str {
        "Filmmodu"
    }

    fn priority(&self) -> u8 {
        2
    }

    fn supports_series(&self) -> bool {
        true
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let q = query.trim();
        if q.is_empty() {
            return Vec::new();
        }

        for attempt in 0..2 {
            let Some(session) = get_session(attempt > 0).await else {
                break;
            };

            let mut req = SESSION_CLIENT
                .post(format!("{}/arama/oneri", session.base_url))
                .json(&serde_json::json!({ "q": q }))
                .header(ACCEPT, "application/json")
                .header("X-Requested-With", "XMLHttpRequest");

            if let Ok(hv) = HeaderValue::from_str(&session.csrf) {
                req = req.header("X-CSRF-TOKEN", hv);
            }
            if let Ok(hv) = HeaderValue::from_str(&format!("{}/", session.base_url)) {
                req = req.header(REFERER, hv);
            }
            if let Ok(hv) = HeaderValue::from_str(&session.base_url) {
                req = req.header(ORIGIN, hv);
            }
            if !session.cookie.is_empty() {
                if let Ok(hv) = HeaderValue::from_str(&session.cookie) {
                    req = req.header(COOKIE, hv);
                }
            }

            let Ok(res) = req.send_site().await else {
                if attempt == 0 {
                    clear_cached_session().await;
                    continue;
                }
                break;
            };

            let status = res.status().as_u16();
            if matches!(status, 419 | 502 | 403) && attempt == 0 {
                clear_cached_session().await;
                continue;
            }
            if !res.status().is_success() {
                break;
            }

            let Ok(json_text) = res.text().await else {
                break;
            };
            if json_text.trim().is_empty() || json_text.trim_start().starts_with('<') {
                if attempt == 0 {
                    clear_cached_session().await;
                    continue;
                }
                break;
            }

            let Ok(root) = serde_json::from_str::<Value>(&json_text) else {
                if attempt == 0 {
                    clear_cached_session().await;
                    continue;
                }
                break;
            };

            let mut results = Vec::new();
            let mut seen = HashSet::new();
            let base_slash = format!("{}/", session.base_url);

            for (prop, media_type) in [("films", MediaType::Movie), ("series", MediaType::Series)] {
                let Some(arr) = root.get(prop).and_then(|v| v.as_array()) else {
                    continue;
                };
                for el in arr {
                    let raw_title = el.get("title").and_then(|v| v.as_str()).unwrap_or("");
                    let raw_url = el.get("url").and_then(|v| v.as_str()).unwrap_or("");
                    let title = net::clean_title(raw_title);
                    let abs_url = net::absolute_url(raw_url, &base_slash);
                    if title.is_empty()
                        || abs_url.is_empty()
                        || !seen.insert(abs_url.to_ascii_lowercase())
                    {
                        continue;
                    }

                    let raw_poster = el.get("poster").and_then(|v| v.as_str()).unwrap_or("");
                    let poster = net::absolute_url(raw_poster, &base_slash);
                    let year = el.get("year").and_then(|v| match v {
                        Value::Number(n) => Some(n.to_string()),
                        Value::String(s) if !s.trim().is_empty() => Some(s.clone()),
                        _ => None,
                    });
                    let rating = el.get("rating").and_then(|v| match v {
                        Value::Number(n) => Some(n.to_string()),
                        Value::String(s) if !s.trim().is_empty() => Some(s.clone()),
                        _ => None,
                    });

                    results.push(MediaItem {
                        title,
                        original_title: None,
                        url: abs_url,
                        poster,
                        year,
                        rating,
                        description: None,
                        media_type,
                        provider_id: self.id().to_string(),
                        provider_name: self.name().to_string(),
                        episodes: Vec::new(),
                        alternate_matches: Vec::new(),
                        tmdb_id: None,
                    });
                }
            }

            return results;
        }

        Vec::new()
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let base_url = get_active_base().await;
        let home_url = format!("{base_url}/");
        let series_url = format!("{base_url}/yabanci-dizi-izle-hd");

        let (home_res, series_res) = tokio::join!(
            fetch_page(&home_url, None),
            fetch_page(&series_url, Some(&home_url))
        );

        let mut movies = Vec::new();
        let mut series = Vec::new();
        let mut seen = HashSet::new();

        let mut collect_from_html = |page: &PageFetch,
                                     selector: &Selector,
                                     skip_search_thumbs: bool| {
            let doc = Html::parse_document(&page.html);
            for a in doc.select(selector) {
                if skip_search_thumbs
                    && a.value()
                        .attr("class")
                        .unwrap_or("")
                        .to_ascii_lowercase()
                        .contains("search_s")
                {
                    continue;
                }

                let href = net::absolute_url(a.value().attr("href").unwrap_or(""), &page.final_url);
                let href_lower = href.to_ascii_lowercase();
                if href.is_empty()
                    || (!href_lower.contains("/film/") && !href_lower.contains("/dizi/"))
                    || EPISODE_URL_RE.is_match(&href)
                    || !seen.insert(href_lower.clone())
                {
                    continue;
                }

                let img = a.select(&SEL_IMG).next();
                let mut poster = img
                    .map(|i| net::get_image_src(&i, &page.final_url))
                    .unwrap_or_default();
                if poster.is_empty() {
                    if let Some(srcset) = a
                        .select(&SEL_SOURCE_SRCSET)
                        .next()
                        .and_then(|s| s.value().attr("srcset"))
                    {
                        let first = srcset
                            .split(',')
                            .next()
                            .unwrap_or("")
                            .split_whitespace()
                            .next()
                            .unwrap_or("");
                        poster = net::absolute_url(first, &page.final_url);
                    }
                }
                if poster.is_empty() {
                    continue;
                }

                let yd_title = a
                    .select(&SEL_YD_TITLE)
                    .next()
                    .map(|b| b.text().collect::<String>())
                    .unwrap_or_default();
                let mut raw_title = if !yd_title.trim().is_empty() {
                    yd_title
                } else {
                    a.value().attr("title").unwrap_or("").to_string()
                };
                if raw_title.trim().is_empty() {
                    raw_title = img
                        .and_then(|i| i.value().attr("alt"))
                        .unwrap_or("")
                        .to_string();
                }

                let title = net::clean_title(&raw_title);
                if title.is_empty() {
                    continue;
                }

                let is_series = href_lower.contains("/dizi/");
                let item = MediaItem {
                    title,
                    original_title: None,
                    url: href,
                    poster,
                    year: None,
                    rating: None,
                    description: None,
                    media_type: if is_series {
                        MediaType::Series
                    } else {
                        MediaType::Movie
                    },
                    provider_id: self.id().to_string(),
                    provider_name: self.name().to_string(),
                    episodes: Vec::new(),
                    alternate_matches: Vec::new(),
                    tmdb_id: None,
                };

                if is_series {
                    series.push(item);
                } else {
                    movies.push(item);
                }
            }
        };

        if let Some(ref home_page) = home_res {
            collect_from_html(home_page, &SEL_ARTICLE_CARDS, true);
        }
        if let Some(ref series_page) = series_res {
            collect_from_html(series_page, &SEL_SERIES_CARDS, true);
        }
        if let Some(ref home_page) = home_res {
            collect_from_html(home_page, &SEL_ALL_CARDS, false);
        }

        let mut combined = Vec::with_capacity(32);
        let movie_first: Vec<MediaItem> = movies.iter().take(22).cloned().collect();
        combined.extend(movie_first);
        combined.extend(series.into_iter().take(10));
        if combined.len() < 32 {
            let need = 32 - combined.len();
            combined.extend(movies.into_iter().skip(22).take(need));
        }
        combined
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let base_ref = format!("{}/", get_active_base().await);
        let page = fetch_page(url, Some(&base_ref)).await?;
        let doc = Html::parse_document(&page.html);

        let mut ld_type = String::new();
        let mut ld_name = String::new();
        let mut ld_alt_name = String::new();
        let mut ld_image = String::new();
        let mut ld_desc = String::new();
        let mut ld_year: Option<String> = None;

        for script in doc.select(&SEL_LD_JSON) {
            let raw_json = script.text().collect::<String>();
            let Ok(root) = serde_json::from_str::<Value>(&raw_json) else {
                continue;
            };
            let Some(type_val) = root.get("@type").and_then(|v| v.as_str()) else {
                continue;
            };
            if type_val != "Movie" && type_val != "TVSeries" {
                continue;
            }

            ld_type = type_val.to_string();
            ld_name = root
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            ld_alt_name = root
                .get("alternateName")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            ld_desc = root
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if let Some(img_str) = root.get("image").and_then(|v| v.as_str()) {
                ld_image = img_str.to_string();
            }
            if let Some(raw_date) = root
                .get("dateCreated")
                .or_else(|| root.get("startDate"))
                .or_else(|| root.get("datePublished"))
                .and_then(|v| v.as_str())
            {
                ld_year = net::extract_year(raw_date);
            }
            break;
        }

        let is_series = ld_type.eq_ignore_ascii_case("TVSeries")
            || page.final_url.to_ascii_lowercase().contains("/dizi/");

        let h1_text = doc
            .select(&SEL_H1)
            .next()
            .map(|n| n.text().collect::<String>())
            .unwrap_or_default();
        let mut title = net::clean_title(if !h1_text.trim().is_empty() {
            &h1_text
        } else {
            &ld_name
        });
        if title.is_empty() {
            title = "İçerik".to_string();
        }

        let poster_raw = if !ld_image.is_empty() {
            ld_image
        } else {
            doc.select(&SEL_OG_IMG)
                .next()
                .and_then(|m| m.value().attr("content"))
                .map(str::to_string)
                .or_else(|| {
                    doc.select(&SEL_FL_AFIS_IMG)
                        .next()
                        .map(|img| net::get_image_src(&img, &page.final_url))
                        .filter(|s| !s.is_empty())
                })
                .unwrap_or_default()
        };
        let poster = net::absolute_url(&poster_raw, &page.final_url);

        let desc_raw = if !ld_desc.is_empty() {
            ld_desc
        } else {
            doc.select(&SEL_FL_OZET)
                .next()
                .map(|n| n.text().collect::<String>())
                .filter(|s| !s.trim().is_empty())
                .or_else(|| {
                    doc.select(&SEL_META_DESC)
                        .next()
                        .and_then(|m| m.value().attr("content"))
                        .map(str::to_string)
                })
                .unwrap_or_default()
        };
        let description = {
            let cleaned = net::decode_entities(WS_RE.replace_all(&desc_raw, " ").trim());
            let trimmed = cleaned.trim().to_string();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        };

        let year = ld_year.or_else(|| {
            doc.select(&SEL_FL_YEAR)
                .next()
                .and_then(|n| net::extract_year(&n.text().collect::<String>()))
        });

        let original_title = {
            let c = net::clean_title(&ld_alt_name);
            if c.is_empty() {
                None
            } else {
                Some(c)
            }
        };

        let mut episodes = Vec::new();
        if is_series {
            let mut seen_ep = HashSet::new();
            for ep in doc.select(&SEL_EP_LINK) {
                let href =
                    net::absolute_url(ep.value().attr("href").unwrap_or(""), &page.final_url);
                if href.is_empty() {
                    continue;
                }
                let Some(caps) = EPISODE_URL_RE.captures(&href) else {
                    continue;
                };
                if !seen_ep.insert(href.to_ascii_lowercase()) {
                    continue;
                }
                let s = caps[1].parse::<u32>().unwrap_or(1).max(1);
                let e = caps[2].parse::<u32>().unwrap_or(1).max(1);
                episodes.push(EpisodeItem {
                    title: format!("{s}. Sezon {e}. Bölüm"),
                    url: href,
                    season: s,
                    episode: e,
                });
            }
            episodes.sort_by_key(|ep| (ep.season, ep.episode));
        }

        Some(MediaItem {
            title,
            original_title,
            url: page.final_url,
            poster,
            year,
            rating: None,
            description,
            media_type: if is_series {
                MediaType::Series
            } else {
                MediaType::Movie
            },
            provider_id: self.id().to_string(),
            provider_name: self.name().to_string(),
            episodes,
            alternate_matches: Vec::new(),
            tmdb_id: None,
        })
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let base_ref = format!("{}/", get_active_base().await);
        let mut page = fetch_page(url, Some(&base_ref)).await?;

        // If passed a series root page without data-k, jump to the first episode
        let first_ep_url = {
            let doc = Html::parse_document(&page.html);
            if doc.select(&SEL_DATA_K).next().is_none()
                && page.final_url.to_ascii_lowercase().contains("/dizi/")
            {
                doc.select(&SEL_EP_LINK)
                    .filter_map(|a| {
                        let h = net::absolute_url(
                            a.value().attr("href").unwrap_or(""),
                            &page.final_url,
                        );
                        if EPISODE_URL_RE.is_match(&h) {
                            Some(h)
                        } else {
                            None
                        }
                    })
                    .next()
            } else {
                None
            }
        };

        if let Some(ep_url) = first_ep_url {
            page = fetch_page(&ep_url, Some(&page.final_url)).await?;
        }

        let page_base = Url::parse(&page.final_url)
            .ok()
            .map(|u| {
                u.origin()
                    .ascii_serialization()
                    .trim_end_matches('/')
                    .to_string()
            })
            .filter(|s| s != "null")
            .unwrap_or_else(|| PRIMARY_BASE.to_string());

        let session_opt = if page.csrf.is_empty() || page.cookie.is_empty() {
            get_session(false).await
        } else {
            None
        };
        let csrf = if !page.csrf.is_empty() {
            page.csrf.clone()
        } else {
            session_opt
                .as_ref()
                .map(|s| s.csrf.clone())
                .unwrap_or_default()
        };
        let cookie = if !page.cookie.is_empty() {
            page.cookie.clone()
        } else {
            session_opt
                .as_ref()
                .map(|s| s.cookie.clone())
                .unwrap_or_default()
        };

        let (sources, label_map, movie_id) = {
            let doc = Html::parse_document(&page.html);
            let raw_k = doc
                .select(&SEL_DATA_K)
                .next()
                .and_then(|n| n.value().attr("data-k"))
                .map(net::decode_entities)
                .unwrap_or_default();
            let labels = read_psec_labels(&doc);
            let parsed_sources = if !raw_k.trim().is_empty() {
                parse_data_k_sources(&raw_k)
            } else {
                Vec::new()
            };
            let movie_id = MOVIE_ID_RE.captures(&page.html).map(|c| c[1].to_string());
            (parsed_sources, labels, movie_id)
        };

        let mut embed_targets: Vec<(String, String)> = Vec::new();
        let mut seen_embeds: HashSet<String> = HashSet::new();

        // 1. Primary data-k -> POST /px
        if !sources.is_empty() {
            let final_url_ref = &page.final_url;
            let page_base_ref = &page_base;
            let csrf_ref = &csrf;
            let cookie_ref = &cookie;

            let px_tasks =
                sources
                    .into_iter()
                    .take(4)
                    .enumerate()
                    .map(|(pos, (src_idx, id, sig))| {
                        let label = label_map.get(&src_idx).cloned().unwrap_or_else(|| {
                            if pos == 0 {
                                "Filmmodu".to_string()
                            } else {
                                format!("Alternatif {}", pos + 1)
                            }
                        });
                        async move {
                            let embed = fetch_px_embed_url(
                                page_base_ref,
                                final_url_ref,
                                &id,
                                &sig,
                                csrf_ref,
                                cookie_ref,
                            )
                            .await?;
                            Some((embed, label))
                        }
                    });

            for res in join_all(px_tasks).await.into_iter().flatten() {
                if !res.0.is_empty() && seen_embeds.insert(res.0.to_ascii_lowercase()) {
                    embed_targets.push(res);
                }
            }
        }

        // 2. Classic /get-source fallback if data-k omitted or failed
        if embed_targets.is_empty() {
            if let Some(mid) = movie_id {
                let pairs = [("tr", "Türkçe Dublaj"), ("en", "Türkçe Altyazılı")];
                let final_url_ref = &page.final_url;
                let page_base_ref = &page_base;
                let mid = &mid;

                let gs_tasks = pairs.iter().map(|&(typ, label)| async move {
                    let gs_url = format!(
                        "{page_base_ref}/get-source?movie_id={}&type={typ}",
                        urlencoding::encode(mid)
                    );
                    let gs_page = fetch_page(&gs_url, Some(final_url_ref)).await?;
                    let doc = serde_json::from_str::<Value>(&gs_page.html).ok()?;
                    let raw = doc
                        .get("src")
                        .or_else(|| doc.get("u"))
                        .and_then(|v| v.as_str())?;
                    let abs = net::absolute_url(raw, final_url_ref);
                    if abs.is_empty() {
                        None
                    } else {
                        Some((abs, label.to_string()))
                    }
                });

                for res in join_all(gs_tasks).await.into_iter().flatten() {
                    if seen_embeds.insert(res.0.to_ascii_lowercase()) {
                        embed_targets.push(res);
                    }
                }
            }
        }

        if embed_targets.is_empty() {
            return None;
        }

        let referer_base = format!("{page_base}/");
        let resolve_tasks = embed_targets.into_iter().map(|(embed_url, label)| {
            let ref_clone = referer_base.clone();
            async move {
                let resolved = net::resolve_embed(&embed_url, &ref_clone).await?;
                if resolved.stream_url.is_empty() {
                    return None;
                }
                Some(StreamVariant {
                    label,
                    stream_url: resolved.stream_url,
                    referer: if resolved.referer.trim().is_empty() {
                        embed_url
                    } else {
                        resolved.referer
                    },
                    quality: if resolved.quality.trim().is_empty() {
                        "1080p HLS".to_string()
                    } else {
                        resolved.quality
                    },
                    is_hls: resolved.is_hls,
                    subtitles: resolved.subtitles,
                })
            }
        });

        let mut variants = Vec::new();
        let mut seen_streams = HashSet::new();
        for v in join_all(resolve_tasks).await.into_iter().flatten() {
            if !v.stream_url.is_empty() && seen_streams.insert(v.stream_url.to_ascii_lowercase()) {
                variants.push(v);
            }
        }

        if variants.is_empty() {
            return None;
        }

        let all_subs_raw: Vec<SubtitleTrack> = variants
            .iter()
            .flat_map(|v| v.subtitles.iter().cloned())
            .collect();
        let all_subs = net::normalize_subtitles(all_subs_raw);
        let primary = &variants[0];

        Some(StreamResult {
            stream_url: primary.stream_url.clone(),
            referer: primary.referer.clone(),
            quality: primary.quality.clone(),
            is_hls: primary.is_hls,
            subtitles: if !primary.subtitles.is_empty() {
                primary.subtitles.clone()
            } else {
                all_subs
            },
            sources: variants,
        })
    }
}

/// Parsers run on saved pages (`cargo run --example fixturegrab` refreshes them).
/// The listing and detail parsing lives inside the async methods, so these
/// check the selectors and helpers those methods use.
#[cfg(test)]
mod fixture_tests {
    use super::*;
    use crate::providers::common::fixture_support::*;

    const HOME: &str = include_str!("../../tests/fixtures/filmmodu/home.html");
    const SERIES_LIST: &str = include_str!("../../tests/fixtures/filmmodu/series_list.html");
    const SERIES: &str = include_str!("../../tests/fixtures/filmmodu/series.html");
    const MOVIE: &str = include_str!("../../tests/fixtures/filmmodu/movie.html");

    /// Card links with a poster image, as `get_popular` collects them.
    fn card_links(html: &str, selector: &Selector) -> Vec<(String, String)> {
        let doc = Html::parse_document(html);
        doc.select(selector)
            .filter_map(|a| {
                let href = net::absolute_url(a.value().attr("href").unwrap_or(""), PRIMARY_BASE);
                let img = a.select(&SEL_IMG).next()?;
                let poster = net::get_image_src(&img, PRIMARY_BASE);
                (!href.is_empty() && !EPISODE_URL_RE.is_match(&href)).then_some((href, poster))
            })
            .collect()
    }

    #[test]
    fn home_and_series_listings() {
        let home = card_links(HOME, &SEL_ARTICLE_CARDS);
        assert!(home.len() >= 5, "home cards: {}", home.len());
        assert!(home.iter().all(|(h, p)| is_abs_url(h) && is_abs_url(p)));
        let series = card_links(SERIES_LIST, &SEL_SERIES_CARDS);
        assert!(series.iter().filter(|(h, _)| h.contains("/dizi/")).count() >= 5);
    }

    #[test]
    fn series_page() {
        let doc = Html::parse_document(SERIES);
        let ld_types: Vec<String> = doc
            .select(&SEL_LD_JSON)
            .filter_map(|s| serde_json::from_str::<Value>(&s.text().collect::<String>()).ok())
            .filter_map(|v| v.get("@type").and_then(|t| t.as_str()).map(str::to_string))
            .collect();
        assert!(
            ld_types.iter().any(|t| t == "TVSeries"),
            "JSON-LD types: {ld_types:?}"
        );
        let h1 = doc
            .select(&SEL_H1)
            .next()
            .map(|n| n.text().collect::<String>())
            .unwrap_or_default();
        assert_eq!(net::clean_title(&h1), "Breaking Bad");
        let eps: Vec<(u32, u32)> = doc
            .select(&SEL_EP_LINK)
            .filter_map(|a| {
                let c = EPISODE_URL_RE.captures(a.value().attr("href")?)?;
                Some((c[1].parse().ok()?, c[2].parse().ok()?))
            })
            .collect();
        assert!(!eps.is_empty(), "no episode links");
        assert!(eps.iter().all(|(s, e)| *s >= 1 && *e >= 1));
    }

    /// `extract_stream` reads the sources from `data-k` and their labels
    /// from `li.psec`.
    #[test]
    fn movie_sources() {
        assert!(!read_csrf(MOVIE).is_empty(), "no csrf-token meta");
        let doc = Html::parse_document(MOVIE);
        let raw_k = doc
            .select(&SEL_DATA_K)
            .next()
            .and_then(|n| n.value().attr("data-k"))
            .map(net::decode_entities)
            .unwrap_or_default();
        let sources = parse_data_k_sources(&raw_k);
        assert!(!sources.is_empty(), "no data-k sources in {raw_k:?}");
        // The page has no `li.psec` labels any more; sources get generic names.
        let _ = read_psec_labels(&doc);
    }
}
