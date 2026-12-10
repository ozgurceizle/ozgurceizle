//! HDFilmCenneti: film kataloğu (`/api/catalog`) ve DUAL HLS oynatıcısı (`/api/player`).
//!
//! - Popüler: `GET /api/catalog?limit=20&sort=likes_desc` (JSON)
//! - Arama: `GET /api/catalog?q=<q>&limit=20` (JSON)
//! - Detay: `GET /film/<slug>` (JSON-LD `Movie` + HTML meta yedekleri)
//! - Akış: `GET /api/player?skin=close&lang=dual&type=movie&slug=<slug>` içindeki
//!   `hlsSource` (HLS master playlist) ve `rawTracks` (VTT altyazılar).

use std::collections::HashSet;

use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;
use url::Url;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{MediaItem, MediaType, StreamResult, StreamVariant, SubtitleTrack};
use crate::net;

const BASE: &str = "https://www.hdfilmcenneti.org";
const NAME: &str = "HDFilmCenneti";

static HLS_SOURCE_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)\bvar\s+hlsSource\s*=\s*["']([^"']+)["']"#).unwrap());
static FALLBACK_HLS_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?i)\bfile\s*:\s*["']([^"']*(?:/api/hls|\.m3u8)[^"']*)["']"#).unwrap()
});
static RAW_TRACKS_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)\bvar\s+rawTracks\s*=\s*").unwrap());

pub struct HdfilmcennetiProvider;

fn item(url: String, title: String, poster: String) -> MediaItem {
    MediaItem {
        url,
        title,
        poster,
        provider_name: NAME.into(),
        media_type: MediaType::Movie,
        ..Default::default()
    }
}

fn parse_year(v: &Value) -> Option<String> {
    match v {
        Value::Number(n) => n
            .as_u64()
            .filter(|&y| (1900..=2100).contains(&y))
            .map(|y| y.to_string()),
        Value::String(s) => net::extract_year(s),
        _ => None,
    }
}

fn parse_rating(v: &Value) -> Option<String> {
    match v {
        Value::Number(n) => n
            .as_f64()
            .filter(|&x| x > 0.0 && x <= 10.0)
            .map(|x| format!("{x:.1}")),
        Value::String(s) => s
            .trim()
            .replace(',', ".")
            .parse::<f64>()
            .ok()
            .filter(|&x| x > 0.0 && x <= 10.0)
            .map(|x| format!("{x:.1}")),
        _ => None,
    }
}

/// `/api/catalog` JSON yanıtını film kartlarına dönüştürür.
fn parse_catalog(json: &str) -> Vec<MediaItem> {
    let Ok(v) = serde_json::from_str::<Value>(json) else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    v["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| {
            let slug = r["slug"].as_str()?.trim().trim_matches('/');
            if slug.is_empty() || !seen.insert(slug.to_ascii_lowercase()) {
                return None;
            }
            let title = net::clean_title(r["title"].as_str()?);
            if title.is_empty() {
                return None;
            }
            let poster = r["poster"]
                .as_str()
                .map(|p| net::absolute_url(p, BASE))
                .unwrap_or_default();
            let mut it = item(format!("{BASE}/film/{slug}"), title, poster);
            it.original_title = r["originalTitle"]
                .as_str()
                .map(net::clean_title)
                .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case(&it.title));
            it.year = parse_year(&r["year"]).or_else(|| parse_year(&r["releaseDate"]));
            it.rating = parse_rating(&r["imdbScore"]);
            it.description = r["description"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(net::decode_entities);
            Some(it)
        })
        .collect()
}

fn find_movie_ld_node(v: &Value) -> Option<&Value> {
    match v {
        Value::Object(map) => {
            if let Some(t) = map.get("@type") {
                let is_movie = match t {
                    Value::String(s) => s.eq_ignore_ascii_case("Movie"),
                    Value::Array(arr) => arr
                        .iter()
                        .any(|x| x.as_str().is_some_and(|s| s.eq_ignore_ascii_case("Movie"))),
                    _ => false,
                };
                if is_movie {
                    return Some(v);
                }
            }
            if let Some(graph) = map.get("@graph").and_then(Value::as_array) {
                for node in graph {
                    if let Some(found) = find_movie_ld_node(node) {
                        return Some(found);
                    }
                }
            }
            None
        }
        Value::Array(arr) => arr.iter().find_map(find_movie_ld_node),
        _ => None,
    }
}

fn first_ld_image(v: &Value) -> Option<&str> {
    match v {
        Value::String(s) if !s.trim().is_empty() => Some(s.trim()),
        Value::Array(arr) => arr.iter().find_map(first_ld_image),
        Value::Object(map) => map.get("url").and_then(first_ld_image),
        _ => None,
    }
}

/// `/film/<slug>` detay sayfasını JSON-LD ve meta etiketlerinden çözer.
fn parse_details(html: &str, url: &str) -> MediaItem {
    let d = doc(html);
    let mut it = item(url.to_string(), String::new(), String::new());

    for script in d.select(&sel("script[type='application/ld+json']")) {
        let raw = script.text().collect::<String>();
        let Ok(v) = serde_json::from_str::<Value>(raw.trim()) else {
            continue;
        };
        let Some(movie) = find_movie_ld_node(&v) else {
            continue;
        };
        if let Some(name) = movie["name"].as_str() {
            let clean = net::clean_title(name);
            if !clean.is_empty() {
                it.title = clean;
            }
        }
        if let Some(img) = first_ld_image(&movie["image"]) {
            it.poster = net::absolute_url(img, url);
        }
        if let Some(desc) = movie["description"].as_str().map(str::trim) {
            if !desc.is_empty() {
                it.description = Some(net::decode_entities(desc));
            }
        }
        it.year = parse_year(&movie["datePublished"])
            .or_else(|| parse_year(&movie["dateCreated"]))
            .or_else(|| parse_year(&movie["alternateName"]));
        it.rating = parse_rating(&movie["aggregateRating"]["ratingValue"]);
        break;
    }

    if it.title.is_empty() {
        let fallback_title = doc_first(&d, "h1")
            .map(|h| text_of(&h))
            .filter(|t| !t.is_empty())
            .or_else(|| {
                doc_first(&d, "title").map(|t| {
                    let full = text_of(&t);
                    full.split('|').next().unwrap_or(&full).trim().to_string()
                })
            })
            .map(|raw| net::clean_title(&raw))
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| NAME.into());
        it.title = fallback_title;
    }

    if it.poster.is_empty() {
        if let Some(og) = doc_first(&d, "meta[property='og:image']") {
            it.poster = net::absolute_url(&attr(&og, "content"), url);
        }
    }

    if it.description.is_none() {
        let meta_desc = doc_first(&d, "meta[name='description']")
            .or_else(|| doc_first(&d, "meta[property='og:description']"))
            .map(|m| attr(&m, "content"))
            .filter(|s| !s.is_empty())
            .map(|s| net::decode_entities(&s));
        it.description = meta_desc;
    }

    if it.year.is_none() {
        it.year = doc_first(&d, "title").and_then(|t| net::extract_year(&text_of(&t)));
    }

    it
}

/// Film sayfası veya oynatıcı adresinden `slug` değerini çıkarır.
fn extract_slug(url: &str) -> Option<String> {
    if let Ok(parsed) = Url::parse(url) {
        for (k, v) in parsed.query_pairs() {
            if k == "slug" {
                let s = v.trim().trim_matches('/');
                if !s.is_empty() && !s.chars().any(char::is_whitespace) {
                    return Some(s.to_string());
                }
            }
        }
        let segs: Vec<&str> = parsed
            .path_segments()
            .into_iter()
            .flatten()
            .filter(|s| !s.is_empty())
            .collect();
        if let Some(pos) = segs.iter().position(|s| s.eq_ignore_ascii_case("film")) {
            if let Some(slug) = segs.get(pos + 1) {
                let s = slug.trim();
                if !s.is_empty() {
                    return Some(s.to_string());
                }
            }
        }
        if segs.len() == 1 {
            let s = segs[0].trim();
            if !s.is_empty()
                && !matches!(
                    s.to_ascii_lowercase().as_str(),
                    "filmler" | "diziler" | "arama" | "api" | "tur"
                )
            {
                return Some(s.to_string());
            }
        }
    }
    None
}

/// `var rawTracks = [...]` dizisini dize kaçışlarına saygı duyarak çıkarır.
fn extract_json_array_after(html: &str, start: usize) -> Option<&str> {
    let bytes = html.as_bytes();
    if bytes.get(start) != Some(&b'[') {
        return None;
    }
    let mut depth: usize = 0;
    let mut in_string = false;
    let mut escaped = false;
    for (offset, &b) in bytes[start..].iter().enumerate() {
        if in_string {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_string = false;
            }
            continue;
        }
        match b {
            b'"' => in_string = true,
            b'[' => depth += 1,
            b']' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return Some(&html[start..=start + offset]);
                }
            }
            _ => {}
        }
    }
    None
}

fn parse_raw_tracks(html: &str) -> Vec<SubtitleTrack> {
    let Some(m) = RAW_TRACKS_RE.find(html) else {
        return Vec::new();
    };
    let Some(arr_str) = extract_json_array_after(html, m.end()) else {
        return Vec::new();
    };
    let Ok(Value::Array(entries)) = serde_json::from_str::<Value>(arr_str) else {
        return Vec::new();
    };
    let tracks = entries
        .into_iter()
        .filter_map(|t| {
            let raw_file = t["file"].as_str()?.trim();
            if raw_file.is_empty() {
                return None;
            }
            let file = net::absolute_url(raw_file, BASE);
            let label = t["label"].as_str().unwrap_or("").trim().to_string();
            let language = t["language"].as_str().unwrap_or("").trim().to_string();
            let default = t["default"].as_bool().unwrap_or(false);
            Some(SubtitleTrack {
                file,
                label,
                language,
                default,
            })
        })
        .collect();
    net::normalize_subtitles(tracks)
}

/// `/api/player` HTML sayfasından HLS akışını ve altyazıları çıkarır.
fn parse_player(html: &str, player_url: &str, label: &str) -> Option<StreamResult> {
    let raw_hls = HLS_SOURCE_RE
        .captures(html)
        .or_else(|| FALLBACK_HLS_RE.captures(html))
        .map(|c| net::decode_entities(c[1].trim()))?;
    let stream_url = net::absolute_url(&raw_hls, BASE);
    if !stream_url.starts_with("http://") && !stream_url.starts_with("https://") {
        return None;
    }
    let subtitles = parse_raw_tracks(html);
    let variant = StreamVariant {
        label: label.to_string(),
        is_hls: guess_is_hls(&stream_url),
        stream_url,
        referer: player_url.to_string(),
        quality: "1080p".to_string(),
        subtitles,
    };
    build_result(vec![variant])
}

#[async_trait::async_trait]
impl MediaProvider for HdfilmcennetiProvider {
    fn id(&self) -> &'static str {
        "hdfilmcenneti"
    }

    fn name(&self) -> &'static str {
        NAME
    }

    fn priority(&self) -> u8 {
        3
    }

    fn supports_series(&self) -> bool {
        false
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let q = query.trim();
        if q.is_empty() {
            return Vec::new();
        }
        let url = format!("{BASE}/api/catalog?q={}&limit=20", enc(q));
        match net::get_html(&url, Some(BASE)).await {
            Some(j) => parse_catalog(&j),
            None => Vec::new(),
        }
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let url = format!("{BASE}/api/catalog?limit=20&sort=likes_desc");
        match net::get_html(&url, Some(BASE)).await {
            Some(j) => parse_catalog(&j),
            None => Vec::new(),
        }
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(BASE)).await?;
        Some(parse_details(&html, url))
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let slug = extract_slug(url)?;
        for (lang, label) in [
            ("dual", "Dublaj + Altyazı"),
            ("tr", "Türkçe Dublaj"),
            ("en", "Altyazılı"),
        ] {
            let player_url = format!(
                "{BASE}/api/player?skin=close&lang={lang}&type=movie&slug={}",
                enc(&slug)
            );
            if let Some(html) = net::get_html(&player_url, Some(url)).await {
                if let Some(res) = parse_player(&html, &player_url, label) {
                    return Some(res);
                }
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_json_parsing() {
        let json = r#"{
            "success": true,
            "total": 2,
            "items": [
                {
                    "slug": "the-shawshank-redemption",
                    "title": "Esaretin Bedeli",
                    "originalTitle": "The Shawshank Redemption",
                    "poster": "https://www.hdfilmizle.best/wp-content/uploads/afis/esaretin-bedeli-200x300.webp",
                    "year": 1994,
                    "imdbScore": 9.3,
                    "description": "Andy &amp; Red hikayesi."
                },
                {
                    "slug": "the-shawshank-redemption",
                    "title": "Duplicate",
                    "poster": "/dup.webp"
                },
                {
                    "slug": "the-dark-knight",
                    "title": "The Dark Knight",
                    "originalTitle": "The Dark Knight",
                    "poster": "/afis/tdk.webp",
                    "year": "2008",
                    "imdbScore": 9.0,
                    "description": ""
                },
                {
                    "slug": "",
                    "title": "Empty Slug"
                }
            ]
        }"#;

        let items = parse_catalog(json);
        assert_eq!(items.len(), 2);

        assert_eq!(
            items[0].url,
            "https://www.hdfilmcenneti.org/film/the-shawshank-redemption"
        );
        assert_eq!(items[0].title, "Esaretin Bedeli");
        assert_eq!(
            items[0].original_title.as_deref(),
            Some("The Shawshank Redemption")
        );
        assert_eq!(items[0].year.as_deref(), Some("1994"));
        assert_eq!(items[0].rating.as_deref(), Some("9.3"));
        assert_eq!(
            items[0].description.as_deref(),
            Some("Andy & Red hikayesi.")
        );
        assert_eq!(items[0].media_type, MediaType::Movie);
        assert_eq!(items[0].provider_name, "HDFilmCenneti");

        assert_eq!(
            items[1].url,
            "https://www.hdfilmcenneti.org/film/the-dark-knight"
        );
        assert_eq!(
            items[1].poster,
            "https://www.hdfilmcenneti.org/afis/tdk.webp"
        );
        assert_eq!(items[1].original_title, None);
        assert_eq!(items[1].year.as_deref(), Some("2008"));
        assert_eq!(items[1].rating.as_deref(), Some("9.0"));
        assert_eq!(items[1].description, None);

        assert!(parse_catalog("<html>not json</html>").is_empty());
    }

    #[test]
    fn details_from_ld_json_and_fallback() {
        let html = r#"<html><head>
            <title>The Shawshank Redemption (1994) İzle | HDFilmCenneti</title>
            <script type="application/ld+json">
            {"@context":"https://schema.org","@graph":[
                {"@type":"Movie","name":"The Shawshank Redemption","description":"Umut &amp; özgürlük.",
                 "image":["https://cdn.example/afis.webp","https://cdn.example/bg.webp"],
                 "datePublished":"1994-01-01",
                 "aggregateRating":{"@type":"AggregateRating","ratingValue":9.3}}
            ]}
            </script>
        </head><body></body></html>"#;

        let url = "https://www.hdfilmcenneti.org/film/the-shawshank-redemption";
        let it = parse_details(html, url);
        assert_eq!(it.title, "The Shawshank Redemption");
        assert_eq!(it.poster, "https://cdn.example/afis.webp");
        assert_eq!(it.year.as_deref(), Some("1994"));
        assert_eq!(it.rating.as_deref(), Some("9.3"));
        assert_eq!(it.description.as_deref(), Some("Umut & özgürlük."));
        assert_eq!(it.media_type, MediaType::Movie);

        let fallback_html = r#"<html><head>
            <title>Batman Begins (2005) İzle | HDFilmCenneti</title>
            <meta property="og:image" content="/poster/batman.webp">
            <meta name="description" content="Kara Şövalye başlangıç.">
        </head><body><h1>Batman Begins</h1></body></html>"#;
        let fb = parse_details(
            fallback_html,
            "https://www.hdfilmcenneti.org/film/batman-begins",
        );
        assert_eq!(fb.title, "Batman Begins");
        assert_eq!(
            fb.poster,
            "https://www.hdfilmcenneti.org/poster/batman.webp"
        );
        assert_eq!(fb.year.as_deref(), Some("2005"));
        assert_eq!(fb.description.as_deref(), Some("Kara Şövalye başlangıç."));
    }

    #[test]
    fn slug_extraction_variants() {
        assert_eq!(
            extract_slug("https://www.hdfilmcenneti.org/film/the-dark-knight").as_deref(),
            Some("the-dark-knight")
        );
        assert_eq!(
            extract_slug("https://hdfilmcenneti.org/film/the-dark-knight/?ref=home").as_deref(),
            Some("the-dark-knight")
        );
        assert_eq!(
            extract_slug(
                "https://www.hdfilmcenneti.org/api/player?skin=close&lang=dual&type=movie&slug=fight-club"
            )
            .as_deref(),
            Some("fight-club")
        );
        assert_eq!(extract_slug("https://www.hdfilmcenneti.org/filmler"), None);
    }

    #[test]
    fn player_hls_and_raw_tracks_parsing() {
        let html = r#"<script type="text/javascript">
            (function() {
                var hlsSource = "/api/hls?url=https%3A%2F%2Fwww.hdfilmizle.best%2Fajax%2Fmaster%2F%3Fid%3D1628%26lang%3Dtr%26e%3D.m3u8";
                var rawTracks = [
                    {"file":"/api/hls?url=https%3A%2F%2Fsrv.example%2Feng.vtt","label":"İngilizce [CC]","kind":"captions","language":"en","default":false},
                    {"file":"/api/hls?url=https%3A%2F%2Fsrv.example%2Ftur-forced.vtt","label":"Türkçe (Forced)","kind":"captions","language":"tr","default":false},
                    {"file":"/api/hls?url=https%3A%2F%2Fsrv.example%2Ftur.vtt","label":"Türkçe","kind":"captions","language":"tr","default":true}
                ];
            })();
        </script>"#;
        let player_url = "https://www.hdfilmcenneti.org/api/player?skin=close&lang=dual&type=movie&slug=the-shawshank-redemption";
        let res = parse_player(html, player_url, "Dublaj + Altyazı").expect("stream parsed");
        assert!(res.is_hls);
        assert_eq!(
            res.stream_url,
            "https://www.hdfilmcenneti.org/api/hls?url=https%3A%2F%2Fwww.hdfilmizle.best%2Fajax%2Fmaster%2F%3Fid%3D1628%26lang%3Dtr%26e%3D.m3u8"
        );
        assert_eq!(res.referer, player_url);
        assert_eq!(res.sources.len(), 1);
        assert_eq!(res.subtitles.len(), 3);
        // Full Turkish subtitle should be promoted to default and sorted first.
        assert_eq!(res.subtitles[0].label, "Türkçe");
        assert_eq!(res.subtitles[0].language, "tr");
        assert!(res.subtitles[0].default);
        assert!(res.subtitles[0]
            .file
            .starts_with("https://www.hdfilmcenneti.org/api/hls?url="));
        assert!(parse_player("<html>no stream</html>", player_url, "Dual").is_none());
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_popular_search_details_and_stream() {
        let p = HdfilmcennetiProvider;

        let popular = p.get_popular().await;
        assert!(
            popular.len() >= 10,
            "expected at least 10 popular movies, got {}",
            popular.len()
        );
        println!(
            "popular count: {}, first: {}",
            popular.len(),
            popular[0].title
        );

        let search = p.search("batman").await;
        assert!(!search.is_empty(), "search for 'batman' returned empty");
        assert!(
            search
                .iter()
                .any(|m| m.title.to_ascii_lowercase().contains("batman")),
            "expected a Batman title in search results"
        );
        println!("search('batman') count: {}", search.len());

        let target = &popular[0];
        let details = p
            .get_details(&target.url)
            .await
            .expect("get_details returned None");
        assert!(!details.title.is_empty());
        assert!(!details.poster.is_empty());
        println!(
            "details: {} ({:?}) rating={:?}",
            details.title, details.year, details.rating
        );

        let stream = p
            .extract_stream(&target.url)
            .await
            .expect("extract_stream returned None");
        assert!(stream.is_hls, "expected HLS stream");
        assert!(
            stream.stream_url.starts_with("https://"),
            "unexpected stream url: {}",
            stream.stream_url
        );
        println!(
            "stream: {} (subtitles={})",
            stream.stream_url,
            stream.subtitles.len()
        );

        let resp = net::client()
            .get(&stream.stream_url)
            .header(reqwest::header::REFERER, &stream.referer)
            .send()
            .await
            .expect("failed to fetch HLS playlist");
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        let body = resp.text().await.expect("failed to read HLS body");
        assert!(
            body.trim_start().starts_with("#EXTM3U"),
            "playlist did not start with #EXTM3U: {}",
            &body[..body.len().min(200)]
        );
        println!("verified HTTP 200 #EXTM3U (len={})", body.len());
    }
}
