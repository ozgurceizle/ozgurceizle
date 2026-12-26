use std::collections::HashSet;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use reqwest::header::{HeaderValue, ACCEPT, REFERER};
use scraper::{Html, Selector};
use serde_json::Value;
use tokio::sync::RwLock;
use url::Url;

use crate::models::{
    EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant, SubtitleTrack,
};
use crate::net;
use crate::net::ProviderRequest;
use crate::providers::trait_def::MediaProvider;

pub struct HdfilmVipProvider;

const PRIMARY_BASE: &str = "https://hdfilmcehennemi.vip";
const FALLBACK_BASE: &str = "https://hdfilmcehennemi.mobi";
const VIDLOAD_BASE: &str = "https://vidload.top";

static ACTIVE_BASE: Lazy<RwLock<String>> = Lazy::new(|| RwLock::new(PRIMARY_BASE.to_string()));

static SPLIT_DASH_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+-\s+").unwrap());
static SERIES_ROOT_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)^(https?://[^/]+/dizi/[^/]+)").unwrap());
static EPISODE_URL_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)/sezon-(\d+)/bolum-(\d+)").unwrap());
static TPL_SRC_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)(?:data-src|src)\s*=\s*["']([^"']+)["']"#).unwrap());
static WS_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());

static SEL_FILM_LINK: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"a[href*="/film/"]"#).unwrap());
static SEL_SERIES_LINK: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"a[href*="/dizi/"]"#).unwrap());
static SEL_IMG: Lazy<Selector> = Lazy::new(|| Selector::parse("img").unwrap());
static SEL_H1: Lazy<Selector> = Lazy::new(|| Selector::parse("h1").unwrap());
static SEL_POSTER_IMG: Lazy<Selector> = Lazy::new(|| {
    Selector::parse(
        r#"img[src*="/uploads/posters/"], img[data-src*="/uploads/posters/"], img[src*="/uploads/backdrops/"], img[data-src*="/uploads/backdrops/"]"#,
    )
    .unwrap()
});
static SEL_OG_IMG: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"meta[property="og:image"]"#).unwrap());
static SEL_META_DESC: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"meta[name="description"]"#).unwrap());
static SEL_EP_LINK: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"a[href*="/sezon-"][href*="/bolum-"]"#).unwrap());

static FILM_SLUG_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"/film/([A-Za-z0-9_-]+)").unwrap());
static SEL_LD_JSON: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"script[type="application/ld+json"]"#).unwrap());
static SEL_SPAN: Lazy<Selector> = Lazy::new(|| Selector::parse("span").unwrap());
static CARD_YEAR_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(?:19|20)\d{2}$").unwrap());
static CARD_RATING_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\d{1,2}\.\d$").unwrap());
// "Ölüm Defteri 1 izle, Death Note (2006) | hdfilmcehennemi"
static LD_ORIGINAL_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)\bizle,\s*(.+?)\s*\((?:19|20)\d{2}\)").unwrap());

fn rating_text(value: f64) -> Option<String> {
    (value > 0.0 && value <= 10.0).then(|| format!("{value:.1}"))
}

/// Karttaki yıl ("2017") ve IMDb puanı ("4.5"); ikisi de yalın `<span>` içinde.
fn card_year_rating(a: &scraper::ElementRef<'_>) -> (Option<String>, Option<String>) {
    let mut year = None;
    let mut rating = None;
    for span in a.select(&SEL_SPAN) {
        let text = span.text().collect::<String>();
        let text = text.trim();
        if year.is_none() && CARD_YEAR_RE.is_match(text) {
            year = Some(text.to_string());
        } else if rating.is_none() && CARD_RATING_RE.is_match(text) {
            rating = text.parse::<f64>().ok().and_then(rating_text);
        }
    }
    (year, rating)
}

/// Detay sayfasının JSON-LD `Movie` / `TVSeries` düğümünden okunanlar.
#[derive(Default)]
struct LdMeta {
    poster: String,
    year: Option<String>,
    rating: Option<String>,
    original_title: Option<String>,
}

fn ld_meta(doc: &Html) -> LdMeta {
    let Some(node) = doc
        .select(&SEL_LD_JSON)
        .filter_map(|s| serde_json::from_str::<Value>(s.text().collect::<String>().trim()).ok())
        .find(|v| matches!(v["@type"].as_str(), Some("Movie" | "TVSeries")))
    else {
        return LdMeta::default();
    };
    let rating = match &node["aggregateRating"]["ratingValue"] {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse::<f64>().ok(),
        _ => None,
    };
    LdMeta {
        poster: node["image"].as_str().unwrap_or("").trim().to_string(),
        year: node["dateCreated"].as_str().and_then(net::extract_year),
        rating: rating.and_then(rating_text),
        original_title: node["name"]
            .as_str()
            .and_then(|n| LD_ORIGINAL_RE.captures(n))
            .map(|c| net::clean_title(&c[1]))
            .filter(|t| !t.is_empty()),
    }
}

/// Bölüm bağlantısının metni bölüm adıdır ("Common People").
fn episode_title(season: u32, episode: u32, name: &str) -> String {
    let name = WS_RE.replace_all(name.trim(), " ");
    let lower = name.to_lowercase();
    if name.is_empty() || name.chars().count() > 80 || lower.contains("bölüm") {
        format!("{season}. Sezon {episode}. Bölüm")
    } else {
        format!("{season}. Sezon {episode}. Bölüm · {name}")
    }
}

/// The film's slug from a link (`…/film/clayface/` → `clayface`).
fn film_slug(href: &str) -> Option<String> {
    FILM_SLUG_RE
        .captures(href)
        .map(|c| c[1].to_ascii_lowercase())
}

/// Drops the "Yakında Gelecekler" (coming soon) sections and returns the
/// slugs of the films listed there. Those films only have a trailer (or a
/// placeholder) and never play, but the site also lists them under other
/// headings such as "Son Eklenen Filmler", so callers skip those slugs
/// everywhere on the page.
fn strip_upcoming(html: &str) -> (String, HashSet<String>) {
    let mut out = html.to_string();
    let mut upcoming = HashSet::new();
    while let Some(mark) = out
        .find("Yakında Gelecekler")
        .or_else(|| out.find("trailerModal.openTrailer"))
    {
        let Some(start) = out[..mark].rfind("<section") else {
            break;
        };
        let Some(end_rel) = out[mark..].find("</section>") else {
            break;
        };
        let end = mark + end_rel + "</section>".len();
        for c in FILM_SLUG_RE.captures_iter(&out[start..end]) {
            upcoming.insert(c[1].to_ascii_lowercase());
        }
        out.replace_range(start..end, "");
    }
    (out, upcoming)
}

async fn get_with_fallback(
    path_or_url: &str,
    referer: Option<&str>,
    accept_json: bool,
) -> Option<(String, String)> {
    let active = ACTIVE_BASE.read().await.clone();
    let candidates = if active.eq_ignore_ascii_case(FALLBACK_BASE) {
        [FALLBACK_BASE, PRIMARY_BASE]
    } else {
        [PRIMARY_BASE, FALLBACK_BASE]
    };

    for base_candidate in candidates {
        let target_url = if path_or_url.to_ascii_lowercase().starts_with("http") {
            if base_candidate != candidates[0] {
                if let (Ok(mut u), Ok(cand_u)) =
                    (Url::parse(path_or_url), Url::parse(base_candidate))
                {
                    if let Some(host) = cand_u.host_str() {
                        let _ = u.set_host(Some(host));
                    }
                    u.into()
                } else {
                    path_or_url.to_string()
                }
            } else {
                path_or_url.to_string()
            }
        } else {
            format!("{base_candidate}{path_or_url}")
        };

        let Ok(parsed) = Url::parse(&target_url) else {
            continue;
        };
        let mut req = net::client().get(parsed);

        let effective_ref = referer
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("{base_candidate}/"));
        if let Ok(hv) = HeaderValue::from_str(&effective_ref) {
            req = req.header(REFERER, hv);
        }
        if accept_json {
            req = req.header(ACCEPT, "application/json");
        }

        let Ok(res) = req.send_site().await else {
            continue;
        };
        if !res.status().is_success() {
            continue;
        }
        let final_url = res.url().as_str().to_string();
        let Ok(text) = res.text().await else {
            continue;
        };
        if text.trim().is_empty() {
            continue;
        }

        // Reject parked/dead placeholder pages
        if text
            .to_ascii_lowercase()
            .contains("<title>closeload</title>")
            && text.len() < 15000
        {
            continue;
        }

        let final_base = Url::parse(&final_url)
            .ok()
            .filter(|u| {
                u.host_str()
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .contains("hdfilmcehennemi.")
            })
            .map(|u| {
                u.origin()
                    .ascii_serialization()
                    .trim_end_matches('/')
                    .to_string()
            })
            .filter(|s| s != "null")
            .unwrap_or_else(|| base_candidate.to_string());

        {
            let mut w = ACTIVE_BASE.write().await;
            *w = final_base.clone();
        }
        return Some((text, final_base));
    }

    None
}

fn extract_embedded_json(html: &str, marker: &str) -> Option<String> {
    let start = html.find(marker)?;
    let from = start + marker.len();
    let bytes = html.as_bytes();
    let mut i = from;
    while i + 1 < bytes.len() {
        if bytes[i] == b'\'' && bytes[i + 1] == b')' {
            // Check not escaped by odd number of preceding backslashes
            let mut backslashes = 0usize;
            let mut j = i;
            while j > from && bytes[j - 1] == b'\\' {
                backslashes += 1;
                j -= 1;
            }
            if backslashes.is_multiple_of(2) {
                return Some(
                    html[from..i]
                        .replace("\\u0022", "\"")
                        .replace("\\/", "/")
                        .replace("\\'", "'"),
                );
            }
        }
        i += 1;
    }
    None
}

fn resolve_entry_embed_url(
    link: &str,
    service_slug: &str,
    template_b64: Option<&str>,
    base_used: &str,
) -> String {
    if service_slug.eq_ignore_ascii_case("vip") {
        return format!("{VIDLOAD_BASE}/player/{}", urlencoding::encode(link));
    }

    if let Some(b64) = template_b64.filter(|s| !s.trim().is_empty()) {
        if let Ok(bytes) = STANDARD.decode(b64.trim()) {
            if let Ok(tpl_html) = String::from_utf8(bytes) {
                let encoded_link = urlencoding::encode(link);
                let replaced = tpl_html
                    .replace("{url}", &encoded_link)
                    .replace("{URL}", &encoded_link);
                if let Some(caps) = TPL_SRC_RE.captures(&replaced) {
                    let abs = net::absolute_url(&caps[1], &format!("{base_used}/"));
                    if !abs.is_empty() {
                        return abs;
                    }
                }
            }
        }
    }

    if service_slug.eq_ignore_ascii_case("moly") {
        return format!(
            "https://vidmoly.net/embed-{}.html",
            urlencoding::encode(link)
        );
    }

    format!("{VIDLOAD_BASE}/player/{}", urlencoding::encode(link))
}

struct PlayerCandidate {
    embed_url: String,
    label: String,
    quality_hint: String,
}

fn collect_player_candidates(vp_json: &str, base_used: &str) -> Vec<PlayerCandidate> {
    let mut list = Vec::new();
    let mut seen_embeds = HashSet::new();

    let Ok(Value::Object(root_map)) = serde_json::from_str::<Value>(vp_json) else {
        return list;
    };

    let mut ordered_props: Vec<(u8, String, &Vec<Value>)> = root_map
        .iter()
        .filter_map(|(k, v)| {
            let arr = v.as_array()?;
            let lower = k.to_ascii_lowercase();
            if lower.contains("fragman") || lower.contains("trailer") {
                return None;
            }
            let rank = match lower.as_str() {
                "dual" => 0,
                "tr" | "dublaj" => 1,
                "en" | "sub" | "altyazi" | "altyazili" => 2,
                _ => 3,
            };
            Some((rank, k.clone(), arr))
        })
        .collect();

    ordered_props.sort_by_key(|(rank, _, _)| *rank);

    for (_, prop_name, arr) in ordered_props {
        let key_lower = prop_name.to_ascii_lowercase();
        let base_label = match key_lower.as_str() {
            "dual" => "Dual (TR+EN)".to_string(),
            "tr" | "dublaj" => "Türkçe Dublaj".to_string(),
            "en" | "sub" | "altyazi" | "altyazili" => "Türkçe Altyazılı".to_string(),
            _ => prop_name,
        };

        let mut entries: Vec<&serde_json::Map<String, Value>> =
            arr.iter().filter_map(|e| e.as_object()).collect();
        entries.sort_by_key(|e| {
            let slug = e.get("service_slug").and_then(|v| v.as_str()).unwrap_or("");
            if slug.eq_ignore_ascii_case("vip") {
                0
            } else {
                1
            }
        });

        let mut idx_in_lang = 0usize;
        for entry in entries {
            let Some(link) = entry
                .get("link")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
            else {
                continue;
            };

            let service_slug = entry
                .get("service_slug")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let service_name = entry
                .get("service_name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let quality_hint = entry
                .get("quality")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("1080p")
                .to_string();
            let template_b64 = entry.get("template").and_then(|v| v.as_str());

            let embed_url = resolve_entry_embed_url(link, service_slug, template_b64, base_used);
            if embed_url.is_empty() || !seen_embeds.insert(embed_url.to_ascii_lowercase()) {
                continue;
            }

            let label = if idx_in_lang == 0 {
                base_label.clone()
            } else if !service_name.is_empty() {
                format!("{base_label} ({service_name})")
            } else {
                format!("{base_label} #{}", idx_in_lang + 1)
            };
            idx_in_lang += 1;

            list.push(PlayerCandidate {
                embed_url,
                label,
                quality_hint,
            });
        }
    }

    list
}

#[async_trait::async_trait]
impl MediaProvider for HdfilmVipProvider {
    fn id(&self) -> &'static str {
        "hdfilmvip"
    }

    fn name(&self) -> &'static str {
        "HDFilm VIP"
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

        let path = format!("/api/search?q={}", urlencoding::encode(q));
        let Some((json, base_used)) = get_with_fallback(&path, None, true).await else {
            return Vec::new();
        };
        if json.trim_start().starts_with('<') {
            return Vec::new();
        }

        let Ok(root) = crate::net::parse_json(&json) else {
            return Vec::new();
        };
        let Some(data) = root.get("data").and_then(|v| v.as_array()) else {
            return Vec::new();
        };

        let mut results = Vec::new();
        let mut seen = HashSet::new();
        let base_slash = format!("{base_used}/");

        for item in data {
            let Some(obj) = item.as_object() else {
                continue;
            };
            let slug = obj
                .get("slug")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim_matches('/');
            let raw_title = obj.get("title").and_then(|v| v.as_str()).unwrap_or("");
            let clean_raw = net::clean_title(raw_title);
            if slug.is_empty() || clean_raw.is_empty() {
                continue;
            }

            let parts: Vec<&str> = SPLIT_DASH_RE.split(&clean_raw).collect();
            let mut title = net::clean_title(parts[0]);
            if title.is_empty() {
                title = clean_raw.clone();
            }
            let original_title = if parts.len() > 1 {
                let joined = parts[1..].join(" - ");
                let cleaned = net::clean_title(&joined);
                if cleaned.is_empty() {
                    None
                } else {
                    Some(cleaned)
                }
            } else {
                None
            };

            let kind = obj
                .get("contentableType")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let is_series = kind.contains("series")
                || kind.contains("tv")
                || kind.contains("dizi")
                || slug.to_ascii_lowercase().starts_with("dizi/");

            let url = net::absolute_url(&format!("{slug}/"), &base_slash);
            if url.is_empty() || !seen.insert(url.to_ascii_lowercase()) {
                continue;
            }

            let poster = obj
                .get("posterUrl")
                .and_then(|v| v.as_str())
                .map(|p| net::absolute_url(p, &base_slash))
                .unwrap_or_default();

            let year = obj.get("releaseYear").and_then(|v| match v {
                Value::Number(n) => Some(n.to_string()),
                Value::String(s) if !s.trim().is_empty() => Some(s.clone()),
                _ => None,
            });
            let rating = obj.get("imdbRating").and_then(|v| match v {
                Value::Number(n) => Some(n.to_string()),
                Value::String(s) if !s.trim().is_empty() => Some(s.clone()),
                _ => None,
            });

            results.push(MediaItem {
                title,
                original_title,
                url,
                poster,
                year,
                rating,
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
            });
        }

        results
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let (films_res, series_res) = tokio::join!(
            get_with_fallback("/", None, false),
            get_with_fallback("/diziler/", None, false)
        );

        let mut movies = Vec::new();
        let mut series = Vec::new();
        let mut seen = HashSet::new();

        let mut parse_listing = |html: &str,
                                 base_used: &str,
                                 selector: &Selector,
                                 is_series: bool,
                                 target: &mut Vec<MediaItem>| {
            let (html, upcoming) = strip_upcoming(html);
            let doc = Html::parse_document(&html);
            let base_slash = format!("{base_used}/");

            for a in doc.select(selector) {
                let mut href = net::absolute_url(a.value().attr("href").unwrap_or(""), &base_slash);
                if href.is_empty() || film_slug(&href).is_some_and(|s| upcoming.contains(&s)) {
                    continue;
                }
                if is_series {
                    let Some(caps) = SERIES_ROOT_RE.captures(&href) else {
                        continue;
                    };
                    href = format!("{}/", &caps[1]);
                }

                let Some(img) = a.select(&SEL_IMG).next() else {
                    continue;
                };
                let poster = net::get_image_src(&img, &base_slash);
                let raw_title = img
                    .value()
                    .attr("alt")
                    .or_else(|| a.value().attr("title"))
                    .unwrap_or("");
                let title = net::clean_title(raw_title);
                if title.is_empty() || poster.is_empty() || !seen.insert(href.to_ascii_lowercase())
                {
                    continue;
                }

                let (year, rating) = card_year_rating(&a);
                target.push(MediaItem {
                    title,
                    original_title: None,
                    url: href,
                    poster,
                    year,
                    rating,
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
                });
            }
        };

        if let Some((html, base_used)) = films_res {
            parse_listing(&html, &base_used, &SEL_FILM_LINK, false, &mut movies);
        }
        if let Some((html, base_used)) = series_res {
            parse_listing(&html, &base_used, &SEL_SERIES_LINK, true, &mut series);
        }

        let mut combined = Vec::with_capacity(24);
        let first_movies: Vec<MediaItem> = movies.iter().take(18).cloned().collect();
        combined.extend(first_movies);
        combined.extend(series.into_iter().take(6));
        if combined.len() < 24 {
            let need = 24 - combined.len();
            combined.extend(movies.into_iter().skip(18).take(need));
        }
        combined
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let (html, base_used) = get_with_fallback(url, None, false).await?;
        let doc = Html::parse_document(&html);
        let base_slash = format!("{base_used}/");

        let raw_h1 = doc
            .select(&SEL_H1)
            .next()
            .map(|n| n.text().collect::<String>())
            .unwrap_or_default();
        let mut title = net::clean_title(&raw_h1);
        if title.is_empty() {
            title = "İçerik".to_string();
        }

        // Sayfadaki ilk görsel yatay arka plan (backdrops); afiş JSON-LD'de.
        let ld = ld_meta(&doc);
        let poster = Some(net::absolute_url(&ld.poster, &base_slash))
            .filter(|s| !s.is_empty())
            .or_else(|| {
                doc.select(&SEL_POSTER_IMG)
                    .map(|img| net::get_image_src(&img, &base_slash))
                    .filter(|s| !s.is_empty())
                    .min_by_key(|s| s.contains("/backdrops/"))
            })
            .or_else(|| {
                doc.select(&SEL_OG_IMG)
                    .next()
                    .and_then(|m| m.value().attr("content"))
                    .map(|c| net::absolute_url(c, &base_slash))
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or_default();

        let description = doc
            .select(&SEL_META_DESC)
            .next()
            .and_then(|m| m.value().attr("content"))
            .map(|c| {
                net::decode_entities(WS_RE.replace_all(c, " ").trim())
                    .trim()
                    .to_string()
            })
            .filter(|s| !s.is_empty());

        let mut is_series = url.to_ascii_lowercase().contains("/dizi/");
        let mut episodes = Vec::new();
        let mut seen_ep = HashSet::new();

        for a in doc.select(&SEL_EP_LINK) {
            let href = net::absolute_url(a.value().attr("href").unwrap_or(""), &base_slash);
            if href.is_empty() {
                continue;
            }
            let Some(caps) = EPISODE_URL_RE.captures(&href) else {
                continue;
            };
            if !seen_ep.insert(href.to_ascii_lowercase()) {
                continue;
            }

            is_series = true;
            let s = caps[1].parse::<u32>().unwrap_or(1).max(1);
            let e = caps[2].parse::<u32>().unwrap_or(1).max(1);
            episodes.push(EpisodeItem {
                title: episode_title(s, e, &a.text().collect::<String>()),
                url: href,
                season: s,
                episode: e,
            });
        }
        episodes.sort_by_key(|ep| (ep.season, ep.episode));

        Some(MediaItem {
            original_title: ld
                .original_title
                .filter(|o| !o.eq_ignore_ascii_case(&title)),
            title,
            url: url.to_string(),
            poster,
            year: net::extract_year(&raw_h1).or(ld.year),
            rating: ld.rating,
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
        let (mut html, mut base_used) = get_with_fallback(url, None, false).await?;
        let mut vp_json = extract_embedded_json(&html, "videoPlayerData(JSON.parse('");

        // If series root page was passed, navigate to first episode
        if vp_json.is_none()
            && url.to_ascii_lowercase().contains("/dizi/")
            && !crate::matching::is_episode_url(url)
        {
            let first_ep = {
                let doc = Html::parse_document(&html);
                let base_slash = format!("{base_used}/");
                doc.select(&SEL_EP_LINK)
                    .filter_map(|a| {
                        let h =
                            net::absolute_url(a.value().attr("href").unwrap_or(""), &base_slash);
                        if h.is_empty() {
                            None
                        } else {
                            Some(h)
                        }
                    })
                    .next()
            };

            if let Some(ep_url) = first_ep {
                if let Some((ep_html, ep_base)) = get_with_fallback(&ep_url, Some(url), false).await
                {
                    html = ep_html;
                    base_used = ep_base;
                    vp_json = extract_embedded_json(&html, "videoPlayerData(JSON.parse('");
                }
            }
        }

        let vp_json = vp_json?;
        let candidates = collect_player_candidates(&vp_json, &base_used);
        if candidates.is_empty() {
            return None;
        }

        let referer_base = format!("{base_used}/");
        let tasks = candidates.into_iter().take(6).map(|c| {
            let ref_clone = referer_base.clone();
            async move {
                let resolved = net::resolve_embed(&c.embed_url, &ref_clone).await?;
                if resolved.stream_url.is_empty() {
                    return None;
                }
                Some(StreamVariant {
                    label: c.label,
                    stream_url: resolved.stream_url,
                    referer: if resolved.referer.trim().is_empty() {
                        c.embed_url
                    } else {
                        resolved.referer
                    },
                    quality: if resolved.quality.trim().is_empty() {
                        c.quality_hint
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
        for v in join_all(tasks).await.into_iter().flatten() {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upcoming_films_are_skipped_everywhere() {
        let html = r#"<section><h2>Yakında Gelecekler</h2>
            <a href="/film/digger">Digger</a><button onclick="trailerModal.openTrailer(1)">Fragman</button></section>
            <section><h2>Son Eklenen Filmler</h2>
            <a href="https://hdfilmcehennemi.vip/film/digger/">Digger</a>
            <a href="https://hdfilmcehennemi.vip/film/hizli-ve-ofkeli-7/">Hızlı ve Öfkeli 7</a></section>"#;
        let (rest, upcoming) = strip_upcoming(html);
        assert!(!rest.contains("Yakında Gelecekler"));
        assert!(upcoming.contains("digger"));
        assert_eq!(
            film_slug("https://hdfilmcehennemi.vip/film/hizli-ve-ofkeli-7/").as_deref(),
            Some("hizli-ve-ofkeli-7")
        );
        assert!(!upcoming.contains("hizli-ve-ofkeli-7"));
    }

    /// Akış adresinin durum kodu; gövde HLS listesi mi, onu da yazar.
    async fn stream_status(s: &StreamResult) -> u16 {
        let Ok(mut r) = net::client()
            .get(&s.stream_url)
            .header(reqwest::header::REFERER, &s.referer)
            .header(reqwest::header::RANGE, "bytes=0-2047")
            .send()
            .await
        else {
            return 0;
        };
        let status = r.status().as_u16();
        let kind = r
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        let head = r.chunk().await.ok().flatten();
        let head = head.map(|b| b.starts_with(b"#EXTM3U"));
        println!("  içerik: {kind} | m3u={head:?} | is_hls={}", s.is_hls);
        status
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_popular_search_details_and_stream() {
        let p = HdfilmVipProvider;

        let t = std::time::Instant::now();
        let popular = p.get_popular().await;
        println!(
            "popular: {} ({} ms), yıl: {}, puan: {}, dizi: {}",
            popular.len(),
            t.elapsed().as_millis(),
            popular.iter().filter(|i| i.year.is_some()).count(),
            popular.iter().filter(|i| i.rating.is_some()).count(),
            popular
                .iter()
                .filter(|i| i.media_type == MediaType::Series)
                .count()
        );

        for q in ["matrix", "black mirror"] {
            let t = std::time::Instant::now();
            let found = p.search(q).await;
            println!(
                "search({q}): {} ({} ms) ilk: {:?}",
                found.len(),
                t.elapsed().as_millis(),
                found
                    .first()
                    .map(|i| (&i.title, &i.url, &i.year, &i.rating))
            );
            assert!(!found.is_empty(), "search({q}) boş");
        }
        assert!(popular.len() >= 10, "popular: {}", popular.len());

        let mut played = None;
        for item in popular.iter().take(6) {
            let t = std::time::Instant::now();
            let Some(d) = p.get_details(&item.url).await else {
                println!("details yok: {}", item.url);
                continue;
            };
            println!(
                "details: {} | orj {:?} | {:?} | puan {:?} | afiş {} | özet {} | bölüm {} ({} ms)",
                d.title,
                d.original_title,
                d.year,
                d.rating,
                d.poster,
                d.description.as_deref().map(str::len).unwrap_or(0),
                d.episodes.len(),
                t.elapsed().as_millis()
            );
            let target = d.episodes.first().map(|e| e.url.clone()).unwrap_or(d.url);
            let t = std::time::Instant::now();
            let Some(s) = p.extract_stream(&target).await else {
                println!("akış yok: {target} ({} ms)", t.elapsed().as_millis());
                continue;
            };
            println!("akış: {target} ({} ms)", t.elapsed().as_millis());
            for v in &s.sources {
                println!(
                    "  {} | {} | hls={} | altyazı {} | {}",
                    v.label,
                    v.quality,
                    v.is_hls,
                    v.subtitles.len(),
                    v.stream_url
                );
            }
            let status = stream_status(&s).await;
            println!("  durum: {status}");
            if matches!(status, 200 | 206) {
                played = Some(target);
                break;
            }
        }

        if let Some(series) = popular.iter().find(|i| i.media_type == MediaType::Series) {
            let d = p.get_details(&series.url).await.expect("dizi detayı yok");
            println!(
                "dizi: {} | {:?} | puan {:?} | bölüm {} | ilk: {:?}",
                d.title,
                d.year,
                d.rating,
                d.episodes.len(),
                d.episodes.first().map(|e| (&e.title, &e.url))
            );
            assert!(!d.episodes.is_empty(), "bölüm listesi boş: {}", d.url);
            let t = std::time::Instant::now();
            match p.extract_stream(&d.episodes[0].url).await {
                Some(s) => {
                    println!("bölüm akışı ({} ms)", t.elapsed().as_millis());
                    for v in &s.sources {
                        println!(
                            "  {} | {} | altyazı {}",
                            v.label,
                            v.quality,
                            v.subtitles.len()
                        );
                    }
                    println!("  durum: {}", stream_status(&s).await);
                }
                None => println!("bölüm akışı yok ({} ms)", t.elapsed().as_millis()),
            }
        }
        assert!(played.is_some(), "hiçbir akış 200/206 dönmedi");
    }
}

/// Parsers run on saved pages (`cargo run --example fixturegrab` refreshes them).
/// The listing and detail parsing lives inside the async methods, so these
/// check the selectors and helpers those methods use.
#[cfg(test)]
mod fixture_tests {
    use super::*;

    const HOME: &str = include_str!("../../tests/fixtures/hdfilmvip/home.html");
    const SERIES_LIST: &str = include_str!("../../tests/fixtures/hdfilmvip/series_list.html");
    const SERIES: &str = include_str!("../../tests/fixtures/hdfilmvip/series.html");
    const MOVIE: &str = include_str!("../../tests/fixtures/hdfilmvip/movie.html");

    /// `(href, title, poster)` of the cards `get_popular` would keep.
    fn cards(html: &str, selector: &Selector) -> Vec<(String, String, String)> {
        let (html, upcoming) = strip_upcoming(html);
        let doc = Html::parse_document(&html);
        let base = format!("{PRIMARY_BASE}/");
        doc.select(selector)
            .filter_map(|a| {
                let href = net::absolute_url(a.value().attr("href").unwrap_or(""), &base);
                if film_slug(&href).is_some_and(|s| upcoming.contains(&s)) {
                    return None;
                }
                let img = a.select(&SEL_IMG).next()?;
                let alt = img.value().attr("alt").or_else(|| a.value().attr("title"));
                let title = net::clean_title(alt.unwrap_or(""));
                let poster = net::get_image_src(&img, &base);
                (!title.is_empty() && !poster.is_empty()).then_some((href, title, poster))
            })
            .collect()
    }

    #[test]
    fn home_and_series_listings() {
        let films = cards(HOME, &SEL_FILM_LINK);
        assert!(films.len() >= 5, "film cards: {}", films.len());
        let series = cards(SERIES_LIST, &SEL_SERIES_LINK);
        assert!(
            series
                .iter()
                .filter(|(h, _, _)| SERIES_ROOT_RE.is_match(h))
                .count()
                >= 5
        );
        assert!(series.iter().any(|(_, t, _)| t == "Black Mirror"));
    }

    #[test]
    fn series_page() {
        let doc = Html::parse_document(SERIES);
        let h1 = doc
            .select(&SEL_H1)
            .next()
            .map(|n| n.text().collect::<String>())
            .unwrap_or_default();
        assert_eq!(net::clean_title(&h1), "Black Mirror");
        let eps: Vec<(u32, u32)> = doc
            .select(&SEL_EP_LINK)
            .filter_map(|a| {
                let c = EPISODE_URL_RE.captures(a.value().attr("href")?)?;
                Some((c[1].parse().ok()?, c[2].parse().ok()?))
            })
            .collect();
        assert!(eps.len() >= 3, "episode links: {}", eps.len());
        assert!(eps.iter().all(|(s, e)| *s >= 1 && *e >= 1));
        assert!(
            doc.select(&SEL_POSTER_IMG).next().is_some()
                || doc.select(&SEL_OG_IMG).next().is_some()
        );
    }

    /// `get_details` takes the poster, year, rating and original title from JSON-LD.
    #[test]
    fn details_from_json_ld() {
        let ld = ld_meta(&Html::parse_document(MOVIE));
        assert!(ld.poster.contains("/uploads/posters/"), "{}", ld.poster);
        assert_eq!(ld.year.as_deref(), Some("2023"));
        assert_eq!(ld.original_title.as_deref(), Some("Fast X"));
        assert!(ld.rating.is_some());

        let ld = ld_meta(&Html::parse_document(SERIES));
        assert!(ld.poster.contains("/uploads/posters/"), "{}", ld.poster);
        assert_eq!(ld.year.as_deref(), Some("2011"));
        assert_eq!(ld.original_title.as_deref(), Some("Black Mirror"));
    }

    #[test]
    fn card_year_rating_and_episode_names() {
        let html = r#"<a href="/film/olum-defteri/"><img src="/p.webp" alt="Ölüm Defteri">
            <h3>Ölüm Defteri</h3><div><span class="text-gray-300 text-sm">2017</span>
            <span class="text-accent"><span>4.5</span></span></div></a>"#;
        let doc = Html::parse_fragment(html);
        let a = doc.select(&SEL_FILM_LINK).next().unwrap();
        assert_eq!(
            card_year_rating(&a),
            (Some("2017".to_string()), Some("4.5".to_string()))
        );
        assert_eq!(
            episode_title(7, 1, "\n  Common People \n"),
            "7. Sezon 1. Bölüm · Common People"
        );
        assert_eq!(
            episode_title(1, 2, "1. Sezon 2. Bölüm"),
            "1. Sezon 2. Bölüm"
        );
        assert_eq!(episode_title(1, 2, ""), "1. Sezon 2. Bölüm");
    }

    /// `extract_stream` reads the players from the embedded `videoPlayerData`.
    #[test]
    fn movie_players() {
        let json = extract_embedded_json(MOVIE, "videoPlayerData(JSON.parse('")
            .expect("no videoPlayerData");
        let players = collect_player_candidates(&json, PRIMARY_BASE);
        assert!(!players.is_empty(), "no player in {json:?}");
        assert!(players
            .iter()
            .all(|p| p.embed_url.starts_with("http") && !p.label.is_empty()));
    }
}
