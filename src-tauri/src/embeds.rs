//! Türk sitelerinin sık kullandığı oynatıcılar için ayrı çözücüler.
//!
//! `net::resolve_embed` önce bunlara bakar, tanımadığı sayfada genel kalıplara
//! geçer. Çözücüler barındırıcının adına değil, sayfanın davranışına bakar:
//! aynı oynatıcı farklı alan adlarında (klonlarda) da çözülür.
//!
//! - ContentX ailesi (contentx, playru, dplayer82, hotlinger…): sayfa
//!   `window.openPlayer('<id>')` çağırır, akış `/source2.php?v=<id>` yanıtında.
//!   Türkçe dublaj ayrı bir kimlikle gelir.
//! - VideoSeyred: `/embed/<id>` → `/playlist/<id>.json` (kaynaklar ve altyazılar).
//! - TRsTX: sayfadaki `file` bir liste adresidir; her öğe `/playlist/<file>.txt`
//!   ile akış adresine çözülür.
//! - JW Player öğesi (PlayerX ve benzerleri): sayfaya gömülü
//!   `"item":{"sources":[...],"tracks":[...]}` yapılandırması; adresler göreli olabilir.

use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;
use url::Url;

use crate::models::{StreamResult, StreamVariant, SubtitleTrack};
use crate::net::{self, absolute_url, normalize_subtitles};

static OPEN_PLAYER_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"window\.openPlayer\(\s*['"]([A-Za-z0-9_-]+)['"]"#).unwrap());
static DUBLAJ_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#""([A-Za-z0-9_-]{4,})"\s*,\s*"T(?:ü|\\u00fc)rk(?:ç|\\u00e7)e"#).unwrap()
});
static FILE_LABEL_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#""file"\s*:\s*"([^"]+)"\s*,\s*"label"\s*:\s*"([^"]+)""#).unwrap());
static FILE_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r#""?file"?\s*:\s*"([^"]+)""#).unwrap());

fn origin_of(url: &str) -> Option<String> {
    let o = Url::parse(url).ok()?.origin().ascii_serialization();
    (o != "null").then_some(o)
}

fn unescape(raw: &str) -> String {
    net::decode_js_escapes(raw).replace('\\', "")
}

fn is_http(url: &str) -> bool {
    let l = url.to_ascii_lowercase();
    l.starts_with("http://") || l.starts_with("https://")
}

fn variant(label: &str, url: String, referer: &str, subtitles: &[SubtitleTrack]) -> StreamVariant {
    let lower = url.to_ascii_lowercase();
    let is_hls = !(lower.contains(".mp4") || lower.contains(".webm"));
    StreamVariant {
        label: label.to_string(),
        quality: if is_hls { "HLS".into() } else { "MP4".into() },
        is_hls,
        referer: referer.to_string(),
        subtitles: subtitles.to_vec(),
        stream_url: url,
    }
}

fn result(sources: Vec<StreamVariant>, subtitles: Vec<SubtitleTrack>) -> Option<StreamResult> {
    let first = sources.first()?.clone();
    Some(StreamResult {
        stream_url: first.stream_url,
        referer: first.referer,
        quality: first.quality,
        is_hls: first.is_hls,
        subtitles,
        sources,
    })
}

// ---------- ContentX ailesi ----------

/// The player id and, when the page offers one, the Turkish dub's id.
pub fn contentx_ids(html: &str) -> Option<(String, Option<String>)> {
    let main = OPEN_PLAYER_RE.captures(html)?[1].to_string();
    let dub = DUBLAJ_RE
        .captures(html)
        .map(|c| c[1].to_string())
        .filter(|d| *d != main);
    Some((main, dub))
}

pub fn contentx_subtitles(html: &str, page: &str) -> Vec<SubtitleTrack> {
    let mut seen = std::collections::HashSet::new();
    let tracks = FILE_LABEL_RE
        .captures_iter(html)
        .filter_map(|c| {
            let file = absolute_url(&unescape(&c[1]), page);
            let label = unescape(&c[2]);
            let lower = file.to_ascii_lowercase();
            let is_sub = lower.contains(".vtt") || lower.contains(".srt");
            (is_sub && seen.insert(file.clone())).then(|| SubtitleTrack {
                language: net::guess_language_code(&label),
                file,
                label,
                default: false,
            })
        })
        .collect();
    normalize_subtitles(tracks)
}

/// The stream address in a `source2.php` answer.
pub fn first_file(text: &str) -> Option<String> {
    let raw = unescape(&FILE_RE.captures(text)?[1]);
    is_http(&raw).then_some(raw)
}

async fn contentx(embed_url: &str, referer: &str, html: &str) -> Option<StreamResult> {
    let (main, dub) = contentx_ids(html)?;
    let origin = origin_of(embed_url)?;
    let subtitles = contentx_subtitles(html, embed_url);
    let fetch = |id: String| {
        let url = format!("{origin}/source2.php?v={id}");
        async move { first_file(&net::get_html(&url, Some(referer)).await?) }
    };
    let (orig, dubbed) = tokio::join!(fetch(main), async {
        match dub {
            Some(id) => fetch(id).await,
            None => None,
        }
    });
    let mut sources = Vec::new();
    if let Some(u) = orig {
        sources.push(variant("ContentX", u, embed_url, &subtitles));
    }
    if let Some(u) = dubbed {
        sources.push(variant("ContentX Türkçe Dublaj", u, embed_url, &[]));
    }
    result(sources, subtitles)
}

// ---------- VideoSeyred ----------

pub fn videoseyred_id(embed_url: &str) -> Option<String> {
    let u = Url::parse(embed_url).ok()?;
    if !u.host_str()?.contains("videoseyred") {
        return None;
    }
    let id = u.path().split("/embed/").nth(1)?.trim_matches('/');
    (!id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))
    .then(|| id.to_string())
}

pub fn videoseyred_parse(json: &str, origin: &str) -> Option<StreamResult> {
    let root: Value = serde_json::from_str(json).ok()?;
    let entry = root.as_array()?.first()?;
    let referer = format!("{origin}/");
    let subtitles = normalize_subtitles(
        entry["tracks"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|t| t["kind"].as_str() == Some("captions"))
            .filter_map(|t| {
                let label = t["label"].as_str()?.to_string();
                Some(SubtitleTrack {
                    file: absolute_url(t["file"].as_str()?, &referer),
                    language: net::guess_language_code(t["language"].as_str().unwrap_or(&label)),
                    label,
                    default: false,
                })
            })
            .collect(),
    );
    let sources = entry["sources"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| s["file"].as_str())
        .map(|f| absolute_url(f, &referer))
        .filter(|f| is_http(f))
        .map(|f| variant("VideoSeyred", f, &referer, &subtitles))
        .collect();
    result(sources, subtitles)
}

async fn videoseyred(embed_url: &str) -> Option<StreamResult> {
    let id = videoseyred_id(embed_url)?;
    let origin = origin_of(embed_url)?;
    let json = net::get_html(&format!("{origin}/playlist/{id}.json"), Some(embed_url)).await?;
    videoseyred_parse(&json, &origin)
}

// ---------- TRsTX ----------

/// `(title, file)` pairs of a TRsTX list; the first element is metadata.
pub fn trstx_items(json: &str) -> Vec<(String, String)> {
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(json) else {
        return Vec::new();
    };
    items
        .iter()
        .skip(1)
        .filter_map(|i| {
            let title = i["title"].as_str()?.trim().to_string();
            // The list prefixes each file with a marker character.
            let raw = i["file"].as_str()?;
            let file = raw
                .strip_prefix(|c: char| !c.is_ascii_alphanumeric())
                .unwrap_or(raw)
                .to_string();
            (!title.is_empty() && !file.is_empty()).then_some((title, file))
        })
        .collect()
}

async fn trstx(embed_url: &str, referer: &str, html: &str) -> Option<StreamResult> {
    if !Url::parse(embed_url).ok()?.host_str()?.contains("trstx") {
        return None;
    }
    let origin = origin_of(embed_url)?;
    let list_path = unescape(&FILE_RE.captures(html)?[1]);
    let list_url = absolute_url(&list_path, &format!("{origin}/"));
    let list = net::post_form(&list_url, &[], Some(referer)).await?;
    let lookups = trstx_items(&list).into_iter().take(6).map(|(title, file)| {
        let url = format!("{origin}/playlist/{file}.txt");
        async move {
            let link = net::post_form(&url, &[], Some(referer)).await?;
            let link = link.trim().to_string();
            is_http(&link).then_some((title, link))
        }
    });
    let mut seen = std::collections::HashSet::new();
    let sources = futures::future::join_all(lookups)
        .await
        .into_iter()
        .flatten()
        .filter(|(_, link)| seen.insert(link.clone()))
        .map(|(title, link)| variant(&format!("TRsTX {title}"), link, referer, &[]))
        .collect();
    result(sources, Vec::new())
}

// ---------- JW Player öğesi (PlayerX…) ----------

/// The `"item": {...}` object embedded in the page, parsed as JSON.
fn jw_item(html: &str) -> Option<Value> {
    let start = html.find("\"item\":")? + "\"item\":".len();
    let rest = html[start..].trim_start();
    serde_json::Deserializer::from_str(rest)
        .into_iter::<Value>()
        .next()?
        .ok()
}

pub fn jw_item_result(html: &str, embed_url: &str) -> Option<StreamResult> {
    let item = jw_item(html)?;
    let subtitles = normalize_subtitles(
        item["tracks"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|t| matches!(t["kind"].as_str(), Some("captions") | Some("subtitles")))
            .filter_map(|t| {
                let label = t["label"].as_str().unwrap_or("").to_string();
                Some(SubtitleTrack {
                    file: absolute_url(t["file"].as_str()?, embed_url),
                    language: net::guess_language_code(&label),
                    default: t["default"].as_bool().unwrap_or(false),
                    label,
                })
            })
            .collect(),
    );
    let sources = item["sources"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| {
            let url = absolute_url(s["file"].as_str()?, embed_url);
            if !is_http(&url) {
                return None;
            }
            let mut v = variant(
                s["label"].as_str().unwrap_or("JW Player"),
                url,
                embed_url,
                &subtitles,
            );
            if s["type"]
                .as_str()
                .is_some_and(|t| t.eq_ignore_ascii_case("hls"))
            {
                v.is_hls = true;
                v.quality = "HLS".into();
            }
            Some(v)
        })
        .collect();
    result(sources, subtitles)
}

// ---------- giriş ----------

/// Players that are recognised by their address alone (no page fetch first).
pub async fn resolve_by_url(embed_url: &str) -> Option<StreamResult> {
    videoseyred(embed_url).await
}

/// Players recognised from the embed page's HTML.
pub async fn resolve_from_html(embed_url: &str, referer: &str, html: &str) -> Option<StreamResult> {
    if let Some(res) = contentx(embed_url, referer, html).await {
        return Some(res);
    }
    if let Some(res) = jw_item_result(html, embed_url) {
        return Some(res);
    }
    trstx(embed_url, referer, html).await
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONTENTX_PAGE: &str = r#"<script>
        var tracks = [{"file":"https:\/\/cx.example\/sub\/tr.vtt","label":"Türkçe"},
                      {"file":"https:\/\/cx.example\/sub\/en.vtt","label":"English"},
                      {"file":"https:\/\/cx.example\/sub\/tr.vtt","label":"Türkçe"}];
        $(function(){ window.openPlayer('AbC123xyz', true); });
        var langs = [["AbC123xyz","Orijinal"],["DuB987qwe","Türkçe"]];
    </script>"#;

    #[test]
    fn contentx_page() {
        let (main, dub) = contentx_ids(CONTENTX_PAGE).unwrap();
        assert_eq!(main, "AbC123xyz");
        assert_eq!(dub.as_deref(), Some("DuB987qwe"));
        let subs = contentx_subtitles(CONTENTX_PAGE, "https://cx.example/embed/1");
        assert_eq!(subs.len(), 2, "{subs:?}");
        assert!(subs
            .iter()
            .any(|s| s.file == "https://cx.example/sub/tr.vtt"));
        assert!(contentx_ids("<p>başka oynatıcı</p>").is_none());
    }

    #[test]
    fn contentx_source_answer() {
        let answer = r#"{"playlist":[{"sources":[{"file":"https:\/\/cdn.example\/m\/master.m3u8","type":"hls"}]}]}"#;
        assert_eq!(
            first_file(answer).as_deref(),
            Some("https://cdn.example/m/master.m3u8")
        );
        assert!(first_file(r#"{"file":"javascript:alert(1)"}"#).is_none());
    }

    #[test]
    fn videoseyred_playlist() {
        assert_eq!(
            videoseyred_id("https://videoseyred.in/embed/a1B2c3?x=1").as_deref(),
            Some("a1B2c3")
        );
        assert!(videoseyred_id("https://other.example/embed/a1B2c3").is_none());
        let json = r#"[{"image":"i.jpg","title":"t",
            "sources":[{"file":"https://vs.example/v/index.m3u8","type":"hls","default":"true"}],
            "tracks":[{"file":"/sub/tr.vtt","kind":"captions","label":"Türkçe","language":"tr"},
                      {"file":"/thumbs.vtt","kind":"thumbnails"}]}]"#;
        let res = videoseyred_parse(json, "https://videoseyred.in").unwrap();
        assert_eq!(res.stream_url, "https://vs.example/v/index.m3u8");
        assert!(res.is_hls);
        assert_eq!(res.referer, "https://videoseyred.in/");
        assert_eq!(res.subtitles.len(), 1);
        assert_eq!(res.subtitles[0].file, "https://videoseyred.in/sub/tr.vtt");
    }

    #[test]
    fn jw_item_page() {
        let html = r#"<script>var cfg = {"id":"x","attempted_ids":[],"item":{"sources":[{"file":"watch\/23053\/Hq95","type":"hls"}],
            "tracks":[{"file":"https:\/\/hls.px.example\/s\/tr","label":"Türkçe Altyazı","kind":"captions","default":true},
                      {"file":"\/thumbs.vtt","kind":"thumbnails"}]},"next":1};</script>"#;
        let res = jw_item_result(html, "https://px.example/?id=23053").unwrap();
        assert_eq!(res.stream_url, "https://px.example/watch/23053/Hq95");
        assert!(res.is_hls);
        assert_eq!(res.referer, "https://px.example/?id=23053");
        assert_eq!(res.subtitles.len(), 1);
        assert!(jw_item_result("<p>yok</p>", "https://px.example/").is_none());
    }

    #[test]
    fn trstx_list() {
        let json = r#"[{"meta":1},{"title":"Türkçe Dublaj","file":"~abc"},{"title":"Altyazılı","file":"def"},{"title":"","file":"x"}]"#;
        assert_eq!(
            trstx_items(json),
            vec![
                ("Türkçe Dublaj".to_string(), "abc".to_string()),
                ("Altyazılı".to_string(), "def".to_string())
            ]
        );
        assert!(trstx_items("{}").is_empty());
    }
}
