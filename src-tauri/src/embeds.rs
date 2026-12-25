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
//! - Tau Video: `/embed/<id>` → `/api/video/<id>` (providers/common.rs).
//! - Sibnet: `shell.php` sayfasındaki `player.src([{src: "/v/…mp4"}])`.
//!
//! Adresinden tanınan barındırıcılar (`resolve_known`): RapidVid, Vidmoly,
//! DoodStream ve aynaları (`pass_md5`), VK Video (`video.get`),
//! Google Drive, Mail.ru, VideoPark Apollo, TRPlayer, uns.bio yönlendiricisi,
//! ok.ru, Sibnet. Bunlar bulamazsa genel kalıplar denenmez: silinmiş video
//! çabuk "yok" döner ve ilgisiz bir adres akış sanılmaz.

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
    let kind = if is_hls { "HLS" } else { "MP4" };
    StreamVariant {
        label: label.to_string(),
        // Etiket çözünürlük taşıyorsa ("1080p") kalite odur.
        quality: crate::providers::common::quality_from_label(label).unwrap_or_else(|| kind.into()),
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

// ---------- Sibnet ----------

static SIBNET_SRC_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"player\.src\(\s*\[\s*\{\s*src\s*:\s*["']([^"']+)["']"#).unwrap());

/// `video.sibnet.ru/shell.php?videoid=…`: adres `player.src([{src: "/v/…mp4"}])`
/// içinde göreli durur; dosya yalnız oynatıcı sayfası `Referer` olunca verilir.
pub fn sibnet_parse(html: &str, embed_url: &str) -> Option<StreamResult> {
    if !Url::parse(embed_url).ok()?.host_str()?.contains("sibnet") {
        return None;
    }
    let url = absolute_url(&unescape(&SIBNET_SRC_RE.captures(html)?[1]), embed_url);
    if !is_http(&url) {
        return None;
    }
    result(vec![variant("Sibnet", url, embed_url, &[])], Vec::new())
}

// ---------- adresinden tanınan barındırıcılar ----------

/// Oynatıcı sayfası için en uzun bekleme: silinmiş video ya da kapalı sunucu
/// kaynak listesini bekletmesin.
const PAGE_LIMIT: std::time::Duration = std::time::Duration::from_secs(7);

fn host_of(url: &str) -> Option<String> {
    Some(
        Url::parse(url)
            .ok()?
            .host_str()?
            .trim_start_matches("www.")
            .to_ascii_lowercase(),
    )
}

/// `host` adın kendisi ya da onun alt alan adı mı (`a.vidmoly.biz` → `vidmoly.biz`).
fn host_is(host: &str, name: &str) -> bool {
    host == name || host.ends_with(&format!(".{name}"))
}

/// Alan adının ilk etiketi `name` mi: `vidmoly.biz`, `vidmoly.net`, `vidmoly.to`…
fn host_family(host: &str, name: &str) -> bool {
    host.split('.').rev().nth(1) == Some(name)
}

/// The caller's referer, or the embed's own origin when there is none.
fn referer_or_origin(referer: &str, embed_url: &str) -> String {
    if referer.trim().is_empty() {
        origin_of(embed_url).map_or_else(String::new, |o| format!("{o}/"))
    } else {
        referer.to_string()
    }
}

// ----- RapidVid -----

/// `rapidvid.<tld>/(vod|vx|embed)/<id>`: sayfa yalnız kendi alan adından gelen
/// isteğe açılır (site adresi `Referer` olunca 404). `rapidvid.net` bağlantıyı
/// kabul etmediği için `rapidvid.org` kullanılır.
pub fn rapidvid_page(embed_url: &str) -> Option<String> {
    let u = Url::parse(embed_url).ok()?;
    let host = host_of(embed_url)?;
    if !host_family(&host, "rapidvid") {
        return None;
    }
    let mut segs = u.path_segments()?;
    let kind = segs.next()?;
    let id = segs.next()?;
    (matches!(kind, "vod" | "vx" | "embed") && !id.is_empty())
        .then(|| format!("https://rapidvid.org/{kind}/{id}"))
}

const RAPIDVID_REFERER: &str = "https://rapidvid.org/";

async fn rapidvid(page: &str) -> Option<StreamResult> {
    // Cloudflare engeli çıkarsa net::get_html masaüstünde gizli pencereye geçer.
    let html = net::get_html(page, Some(RAPIDVID_REFERER)).await?;
    let mut res = net::extract_be_player_from_html(&html, page)?;
    if !is_http(&res.stream_url) {
        return None;
    }
    res.referer = RAPIDVID_REFERER.to_string();
    for v in &mut res.sources {
        v.referer = RAPIDVID_REFERER.to_string();
    }
    Some(res)
}

// ----- Vidmoly -----

static VIDMOLY_SOURCE_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"sources\s*:\s*\[\s*\{\s*["']?file["']?\s*:\s*["']([^"']+)["']"#).unwrap()
});
static VIDMOLY_LABEL_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"\blabel\s*:\s*["']([^"']+)["']"#).unwrap());
static JS_OBJECT_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\{[^{}]*\}").unwrap());
static JS_FILE_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"["']?file["']?\s*:\s*["']([^"']+)["']"#).unwrap());
static JS_KIND_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"["']?kind["']?\s*:\s*["'](captions|subtitles)["']"#).unwrap());

/// Vidmoly'nin video yerine gösterdiği sayfalar: gömme izni yok, video yok.
pub fn vidmoly_refused(html: &str) -> bool {
    let head: String = html.chars().take(4000).collect();
    head.contains("Access Blocked")
        || head.contains("Erisim Engeli")
        || html.contains("gommesine izin verilmiyor")
        || head.contains("Video not found")
        || head.contains("File Not Found")
        || head.contains("File was deleted")
        || html.contains("This video is no longer available")
        || html.contains("notice.php")
}

/// `{file: '…vtt', label: '…', kind: 'captions'}` nesneleri (JW Player kurulumu).
fn js_caption_tracks(html: &str, page: &str) -> Vec<SubtitleTrack> {
    let tracks = JS_OBJECT_RE
        .find_iter(html)
        .filter_map(|m| {
            let obj = m.as_str();
            JS_KIND_RE.captures(obj)?;
            let file = absolute_url(&unescape(&JS_FILE_RE.captures(obj)?[1]), page);
            let label = VIDMOLY_LABEL_RE
                .captures(obj)
                .map_or_else(|| "Altyazı".to_string(), |c| unescape(&c[1]));
            is_http(&file).then(|| SubtitleTrack {
                language: net::guess_language_code(&label),
                file,
                label,
                default: false,
            })
        })
        .collect();
    normalize_subtitles(tracks)
}

/// The stream in a Vidmoly embed page (`sources: [{file: '…master.m3u8'}]`),
/// with the page's quality label and caption tracks.
pub fn vidmoly_parse(html: &str, page: &str) -> Option<StreamResult> {
    if vidmoly_refused(html) {
        return None;
    }
    let url = absolute_url(&unescape(&VIDMOLY_SOURCE_RE.captures(html)?[1]), page);
    if !is_http(&url) {
        return None;
    }
    let subtitles = js_caption_tracks(html, page);
    let referer = format!("{}/", origin_of(page)?);
    let mut v = variant("Vidmoly", url, &referer, &subtitles);
    // `label: "720p HD"` kurulumda kaynağın yanında durur.
    if let Some(q) = VIDMOLY_LABEL_RE
        .captures_iter(html)
        .find_map(|c| crate::providers::common::quality_from_label(&c[1]))
    {
        v.quality = if v.is_hls { format!("{q} HLS") } else { q };
    }
    result(vec![v], subtitles)
}

async fn vidmoly(embed_url: &str, referer: &str) -> Option<StreamResult> {
    let referer = referer_or_origin(referer, embed_url);
    // Alan adı sık değişir (.net → .biz): yönlendirmenin vardığı adres esas alınır.
    let (page, html) = net::get_page(embed_url, Some(&referer), PAGE_LIMIT).await?;
    vidmoly_parse(&html, &page)
}

// ----- DoodStream -----

const DOOD_HOSTS: [&str; 14] = [
    "doodstream",
    "dood",
    "d000d",
    "d0000d",
    "d0o0d",
    "do0od",
    "dooood",
    "doods",
    "ds2play",
    "ds2video",
    "my3cloud",
    "vidply",
    "all3do",
    "do7go",
];

fn is_dood(embed_url: &str) -> bool {
    let Some(host) = host_of(embed_url) else {
        return false;
    };
    let path_ok = Url::parse(embed_url)
        .is_ok_and(|u| u.path().starts_with("/e/") || u.path().starts_with("/d/"));
    path_ok && DOOD_HOSTS.iter().any(|h| host_family(&host, h))
}

static DOOD_PASS_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"['"](/pass_md5/[A-Za-z0-9_\-]+/([A-Za-z0-9]+))['"]"#).unwrap());

/// `(pass_md5 yolu, token)`; video silinmişse `None`.
pub fn dood_pass(html: &str) -> Option<(String, String)> {
    let c = DOOD_PASS_RE.captures(html)?;
    Some((c[1].to_string(), c[2].to_string()))
}

/// `pass_md5` yanıtı dosya adresinin başıdır; sonuna on rastgele harf, token
/// ve bitiş zamanı eklenir (sayfadaki `makePlay()`).
pub fn dood_stream_url(base: &str, token: &str, random: &str, now_ms: u128) -> Option<String> {
    let base = base.trim();
    (is_http(base) && !base.contains(char::is_whitespace))
        .then(|| format!("{base}{random}?token={token}&expiry={now_ms}"))
}

fn random_alnum(n: usize) -> String {
    const CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let mut buf = vec![0u8; n];
    if getrandom::getrandom(&mut buf).is_err() {
        return "a".repeat(n);
    }
    buf.iter()
        .map(|b| CHARS[*b as usize % CHARS.len()] as char)
        .collect()
}

async fn dood(embed_url: &str) -> Option<StreamResult> {
    // /d/ indirme sayfasıdır; oynatıcı /e/ altında.
    let embed = embed_url.replacen("/d/", "/e/", 1);
    // Ayna alan adına yönlendirir; pass_md5 o alan adında sorulur.
    let (page, html) = net::get_page(&embed, None, PAGE_LIMIT).await?;
    let (path, token) = dood_pass(&html)?;
    let origin = origin_of(&page)?;
    let (_, base) = net::get_page(&format!("{origin}{path}"), Some(&page), PAGE_LIMIT).await?;
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_millis();
    let url = dood_stream_url(&base, &token, &random_alnum(10), now_ms)?;
    let referer = format!("{origin}/");
    let mut v = variant("DoodStream", url, &referer, &[]);
    // Adres uzantısızdır ama dosya MP4'tür.
    v.is_hls = false;
    v.quality = "MP4".into();
    result(vec![v], Vec::new())
}

// ----- VK Video -----

static VK_TOKEN_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#""access_token"\s*:\s*"(anonym\.[A-Za-z0-9._\-]+)""#).unwrap());
static VK_API_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#""apiDomain"\s*:\s*"([a-z0-9.\-]+)""#).unwrap());

/// `oid_id` of a `video_ext.php?oid=…&id=…` embed on vk.com / vk.ru / vkvideo.ru.
pub fn vk_video_id(embed_url: &str) -> Option<String> {
    let u = Url::parse(&embed_url.replace("&amp;", "&")).ok()?;
    let host = host_of(embed_url)?;
    if !(host_is(&host, "vk.com") || host_is(&host, "vk.ru") || host_is(&host, "vkvideo.ru")) {
        return None;
    }
    if !u.path().ends_with("video_ext.php") {
        return None;
    }
    let get = |k: &str| {
        u.query_pairs()
            .find(|(n, _)| n == k)
            .map(|(_, v)| v.into_owned())
    };
    let numeric = |s: &String| {
        let d = s.strip_prefix('-').unwrap_or(s);
        !d.is_empty() && d.chars().all(|c| c.is_ascii_digit())
    };
    let (oid, id) = (get("oid")?, get("id")?);
    (numeric(&oid) && numeric(&id)).then(|| format!("{oid}_{id}"))
}

/// The visitor token and API host the embed page hands every anonymous viewer.
pub fn vk_page_token(html: &str) -> Option<(String, String)> {
    let token = VK_TOKEN_RE.captures(html)?[1].to_string();
    let api = VK_API_RE
        .captures(html)
        .map_or_else(|| "api.vkvideo.ru".to_string(), |c| c[1].to_string());
    Some((token, api))
}

/// `video.get` yanıtı: uyarlanır HLS, ardından en yüksek üç MP4 kalitesi.
pub fn vk_parse(json: &str, referer: &str) -> Option<StreamResult> {
    let root: Value = serde_json::from_str(json).ok()?;
    let item = root["response"]["items"].as_array()?.first()?;
    let files = item["files"].as_object()?;
    let subtitles = normalize_subtitles(
        item["subtitles"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|t| {
                let file = t["url"].as_str()?.to_string();
                let label = t["title"].as_str().unwrap_or("Altyazı").to_string();
                is_http(&file).then(|| SubtitleTrack {
                    language: net::guess_language_code(t["lang"].as_str().unwrap_or(&label)),
                    file,
                    label,
                    default: false,
                })
            })
            .collect(),
    );
    let mut mp4: Vec<(u32, String)> = files
        .iter()
        .filter_map(|(k, v)| {
            let height = k.strip_prefix("mp4_")?.parse::<u32>().ok()?;
            let url = v.as_str()?;
            is_http(url).then(|| (height, url.to_string()))
        })
        .collect();
    mp4.sort_by_key(|m| std::cmp::Reverse(m.0));
    let best = mp4.first().map(|m| m.0);
    let mut sources = Vec::new();
    if let Some(hls) = ["hls", "hls_ondemand", "hls_fmp4"]
        .iter()
        .find_map(|k| files.get(*k)?.as_str())
        .filter(|u| is_http(u))
    {
        let mut v = variant("VK", hls.to_string(), referer, &subtitles);
        v.is_hls = true;
        v.quality = best.map_or_else(|| "HLS".to_string(), |h| format!("{h}p HLS"));
        sources.push(v);
    }
    for (height, url) in mp4.into_iter().take(3) {
        let mut v = variant(&format!("VK {height}p"), url, referer, &subtitles);
        v.is_hls = false;
        v.quality = format!("{height}p");
        sources.push(v);
    }
    result(sources, subtitles)
}

async fn vk(embed_url: &str, video: &str) -> Option<StreamResult> {
    let embed = embed_url.replace("&amp;", "&");
    let (page, html) = net::get_page(&embed, None, PAGE_LIMIT).await?;
    let (token, api) = vk_page_token(&html)?;
    let origin = origin_of(&page)?;
    let referer = format!("{origin}/");
    let json = net::post_form_with_headers(
        &format!("https://{api}/method/video.get?v=5.293"),
        &[("videos", video), ("access_token", &token)],
        &[],
        Some(&referer),
    )
    .await?;
    vk_parse(&json, &referer)
}

// ----- Dailymotion -----

/// The video id of a Dailymotion embed or watch address.
pub fn dailymotion_id(embed_url: &str) -> Option<String> {
    let u = Url::parse(embed_url).ok()?;
    let host = host_of(embed_url)?;
    let id = if host == "dai.ly" {
        u.path().trim_matches('/').to_string()
    } else if host_is(&host, "dailymotion.com") {
        match u.path().split("/video/").nth(1) {
            Some(rest) => rest.split(['/', '_']).next()?.to_string(),
            None => u
                .query_pairs()
                .find(|(k, _)| k == "video")
                .map(|(_, v)| v.into_owned())?,
        }
    } else {
        return None;
    };
    (!id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric())).then_some(id)
}

const DAILYMOTION_REFERER: &str = "https://www.dailymotion.com/";

/// `player/metadata/video/<id>` yanıtı: `qualities.auto` HLS listesi.
pub fn dailymotion_parse(json: &str) -> Option<StreamResult> {
    let root: Value = serde_json::from_str(json).ok()?;
    if root.get("error").is_some_and(|e| !e.is_null()) {
        return None;
    }
    let subtitles = normalize_subtitles(
        root["subtitles"]["data"]
            .as_object()
            .into_iter()
            .flatten()
            .filter_map(|(lang, t)| {
                let file = t["urls"].as_array()?.first()?.as_str()?.to_string();
                is_http(&file).then(|| SubtitleTrack {
                    language: net::guess_language_code(lang),
                    label: t["label"].as_str().unwrap_or(lang).to_string(),
                    file,
                    default: false,
                })
            })
            .collect(),
    );
    let qualities = root["qualities"].as_object()?;
    let mut sources = Vec::new();
    // "auto" uyarlanır listedir; sayısal anahtarlar (eski videolar) tek kalitedir.
    let mut keys: Vec<&String> = qualities.keys().collect();
    keys.sort_by_key(|k| std::cmp::Reverse(k.parse::<u32>().unwrap_or(u32::MAX)));
    for key in keys {
        for entry in qualities[key].as_array().into_iter().flatten() {
            let Some(url) = entry["url"].as_str().filter(|u| is_http(u)) else {
                continue;
            };
            let hls = entry["type"]
                .as_str()
                .is_some_and(|t| t.to_ascii_lowercase().contains("mpegurl"));
            let label = if key == "auto" {
                "Dailymotion".to_string()
            } else {
                format!("Dailymotion {key}p")
            };
            let mut v = variant(&label, url.to_string(), DAILYMOTION_REFERER, &subtitles);
            v.is_hls = hls;
            if !hls && v.quality == "HLS" {
                v.quality = "MP4".into();
            }
            sources.push(v);
        }
    }
    result(sources, subtitles)
}

// ----- Google Drive -----

/// The file id of `drive.google.com/file/d/<id>/…` or `…?id=<id>`.
pub fn gdrive_id(embed_url: &str) -> Option<String> {
    let u = Url::parse(embed_url).ok()?;
    let host = host_of(embed_url)?;
    if !matches!(
        host.as_str(),
        "drive.google.com" | "docs.google.com" | "drive.usercontent.google.com"
    ) {
        return None;
    }
    let id = match u.path().split("/file/d/").nth(1) {
        Some(rest) => rest.split('/').next()?.to_string(),
        None => u
            .query_pairs()
            .find(|(k, _)| k == "id")
            .map(|(_, v)| v.into_owned())?,
    };
    (id.len() >= 10
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))
    .then_some(id)
}

/// Herkese açık dosyanın doğrudan indirme adresi.
pub fn gdrive_download_url(id: &str) -> String {
    format!("https://drive.usercontent.google.com/download?id={id}&export=download&confirm=t")
}

async fn gdrive(id: &str) -> Option<StreamResult> {
    let url = gdrive_download_url(id);
    let referer = "https://drive.google.com/";
    // Kota dolmuş ya da paylaşım kapalıysa dosya yerine HTML sayfası gelir.
    if !net::probe_media(&url, referer, PAGE_LIMIT).await {
        return None;
    }
    let mut v = variant("Google Drive", url, referer, &[]);
    v.is_hls = false;
    v.quality = "MP4".into();
    result(vec![v], Vec::new())
}

// ----- VideoPark Apollo -----

/// `videopark.top/apollo/?id=<n>`: `(get_video.php adresi, id)`.
pub fn apollo_request(embed_url: &str) -> Option<(String, String)> {
    let u = Url::parse(embed_url).ok()?;
    if !host_is(&host_of(embed_url)?, "videopark.top")
        || u.path().trim_end_matches('/') != "/apollo"
    {
        return None;
    }
    let id = u
        .query_pairs()
        .find(|(k, _)| k == "id")
        .map(|(_, v)| v.into_owned())?;
    (!id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))
    .then(|| {
        (
            format!("{}/apollo/get_video.php", u.origin().ascii_serialization()),
            id,
        )
    })
}

/// `get_video.php` yanıtı (`{"success":true,"hlsUrl":"hls/…"}`, başında BOM olabilir).
pub fn apollo_parse(json: &str, embed_url: &str) -> Option<StreamResult> {
    let root: Value = serde_json::from_str(json.trim_start_matches('\u{feff}').trim()).ok()?;
    if root.get("error").is_some_and(|e| !e.is_null()) {
        return None;
    }
    let url = absolute_url(root["hlsUrl"].as_str()?.trim(), embed_url);
    if !is_http(&url) {
        return None;
    }
    let mut v = variant("VideoPark Apollo", url, embed_url, &[]);
    v.is_hls = true;
    v.quality = "HLS".into();
    result(vec![v], Vec::new())
}

async fn apollo(api: &str, id: &str, embed_url: &str) -> Option<StreamResult> {
    let json = net::post_form(api, &[("id", id)], Some(embed_url)).await?;
    apollo_parse(&json, embed_url)
}

// ----- TRPlayer -----

static TRPLAYER_VIDEO_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"var\s+video\s*=\s*(\{[^;]*\})\s*;").unwrap());

/// `watch.trplayer.com/watch?v=…`: sayfadaki `var video = {…}` nesnesinden
/// `/m3u8/<uid>/<md5>/master.txt` listesi.
pub fn trplayer_parse(html: &str, page: &str) -> Option<StreamResult> {
    let video: Value = serde_json::from_str(&TRPLAYER_VIDEO_RE.captures(html)?[1]).ok()?;
    let field = |k: &str| {
        let v = &video[k];
        v.as_str()
            .map(str::to_string)
            .or_else(|| v.as_u64().map(|n| n.to_string()))
            .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric()))
    };
    let (uid, md5, id) = (field("uid")?, field("md5")?, field("id")?);
    let status = field("status").unwrap_or_else(|| "1".into());
    let origin = origin_of(page)?;
    let url = format!("{origin}/m3u8/{uid}/{md5}/master.txt?s=1&id={id}&cache={status}");
    let mut v = variant("TRPlayer", url, page, &[]);
    v.is_hls = true;
    // "quality": "[\"1080p\",\"720p\",\"360p\"]"
    v.quality = video["quality"]
        .as_str()
        .and_then(crate::providers::common::quality_from_label)
        .map_or_else(|| "HLS".to_string(), |q| format!("{q} HLS"));
    result(vec![v], Vec::new())
}

async fn trplayer(embed_url: &str, referer: &str) -> Option<StreamResult> {
    let referer = referer_or_origin(referer, embed_url);
    let (page, html) = net::get_page(embed_url, Some(&referer), PAGE_LIMIT).await?;
    trplayer_parse(&html, &page)
}

// ----- Mail.ru -----

/// The numeric id of `my.mail.ru/video/embed/<id>`.
pub fn mailru_id(embed_url: &str) -> Option<String> {
    let u = Url::parse(embed_url).ok()?;
    if !host_is(&host_of(embed_url)?, "my.mail.ru") {
        return None;
    }
    let id = u.path().split("/video/embed/").nth(1)?.trim_matches('/');
    (!id.is_empty() && id.chars().all(|c| c.is_ascii_digit())).then(|| id.to_string())
}

const MAILRU_REFERER: &str = "https://my.mail.ru/";

/// `/+/video/meta/<id>` yanıtı: `videos: [{key: "1080p", url: "//cdn…mp4?…"}]`, iyi → kötü.
pub fn mailru_parse(json: &str) -> Option<StreamResult> {
    let root: Value = serde_json::from_str(json).ok()?;
    let mut videos: Vec<(u32, String, String)> = root["videos"]
        .as_array()?
        .iter()
        .filter_map(|v| {
            let url = absolute_url(v["url"].as_str()?, MAILRU_REFERER);
            let key = v["key"].as_str().unwrap_or("").to_string();
            let height = key.trim_end_matches('p').parse::<u32>().unwrap_or(0);
            is_http(&url).then_some((height, key, url))
        })
        .collect();
    videos.sort_by_key(|v| std::cmp::Reverse(v.0));
    let sources = videos
        .into_iter()
        .take(3)
        .map(|(height, key, url)| {
            let mut v = variant(&format!("Mail.ru {key}"), url, MAILRU_REFERER, &[]);
            v.is_hls = false;
            v.quality = if height > 0 {
                format!("{height}p")
            } else {
                "MP4".into()
            };
            v
        })
        .collect();
    result(sources, Vec::new())
}

async fn mailru(id: &str, embed_url: &str) -> Option<StreamResult> {
    let url = format!("https://my.mail.ru/+/video/meta/{id}");
    let (_, json) = net::get_page(&url, Some(embed_url), PAGE_LIMIT).await?;
    mailru_parse(&json)
}

// ----- uns.bio yönlendiricisi -----

/// `<site>.uns.bio/#<kod>`: sayfa `/api/public/resolve?file1=<kod>` yanıtındaki
/// `url` adresine yönlenir (asıl oynatıcı). `(api adresi, kod)`.
pub fn uns_resolve_api(embed_url: &str) -> Option<String> {
    let u = Url::parse(embed_url).ok()?;
    let host = u.host_str()?.to_ascii_lowercase();
    if !host_is(&host, "uns.bio") {
        return None;
    }
    let code = u.fragment()?.trim();
    (!code.is_empty()
        && code
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))
    .then(|| format!("https://{host}/api/public/resolve?file1={code}&host={host}"))
}

/// The player address in the resolve answer; `{"ok":false,"error":"not found"}` → `None`.
pub fn uns_target(json: &str) -> Option<String> {
    let root: Value = serde_json::from_str(json).ok()?;
    let url = root["url"].as_str()?.trim();
    (is_http(url) && !url.contains("uns.bio")).then(|| url.to_string())
}

async fn uns(api: &str, embed_url: &str) -> Option<StreamResult> {
    let (_, json) = net::get_page(api, Some(embed_url), PAGE_LIMIT).await?;
    let target = uns_target(&json)?;
    net::resolve_embed(&target, embed_url).await
}

// ----- ok.ru -----

async fn okru(embed_url: &str, referer: &str) -> Option<StreamResult> {
    let html = net::get_html(embed_url, Some(referer)).await?;
    // Silinmiş / engellenmiş videoda oynatıcı verisi yoktur: başka kalıp aranmaz.
    net::extract_okru(&html, embed_url)
}

// ----- Sibnet -----

async fn sibnet(embed_url: &str, referer: &str) -> Option<StreamResult> {
    let referer = referer_or_origin(referer, embed_url);
    let (page, html) = net::get_page(embed_url, Some(&referer), PAGE_LIMIT).await?;
    sibnet_parse(&html, &page)
}

// ---------- giriş ----------

/// Players that are recognised by their address alone (no page fetch first).
pub async fn resolve_by_url(embed_url: &str) -> Option<StreamResult> {
    if embed_url.contains("tau-video.") {
        let variants = crate::providers::common::resolve_tau_video(embed_url, "Tau Video").await;
        return crate::providers::common::build_result(variants);
    }
    videoseyred(embed_url).await
}

/// Hosts with a resolver of their own. `None`: the address is not one of
/// them. `Some(None)`: it is, and the video could not be opened (deleted,
/// embedding refused, host down); the caller should not try anything else.
pub async fn resolve_known(embed_url: &str, referer: &str) -> Option<Option<StreamResult>> {
    if let Some(page) = rapidvid_page(embed_url) {
        return Some(rapidvid(&page).await);
    }
    let host = host_of(embed_url)?;
    if host_family(&host, "vidmoly") {
        return Some(vidmoly(embed_url, referer).await);
    }
    if is_dood(embed_url) {
        return Some(dood(embed_url).await);
    }
    if let Some(video) = vk_video_id(embed_url) {
        return Some(vk(embed_url, &video).await);
    }
    // Dailymotion bilerek bağlı değil: liste adresi uygulamanın istemcisine 403
    // veriyor (dailymotion_parse hazır, akış doğrulanınca bağlanacak).
    if let Some(id) = gdrive_id(embed_url) {
        return Some(gdrive(&id).await);
    }
    if let Some((api, id)) = apollo_request(embed_url) {
        return Some(apollo(&api, &id, embed_url).await);
    }
    if host_is(&host, "trplayer.com") {
        return Some(trplayer(embed_url, referer).await);
    }
    if let Some(id) = mailru_id(embed_url) {
        return Some(mailru(&id, embed_url).await);
    }
    if host == "ok.ru" && embed_url.contains("/videoembed/") {
        return Some(okru(embed_url, referer).await);
    }
    if let Some(api) = uns_resolve_api(embed_url) {
        return Some(uns(&api, embed_url).await);
    }
    if host_is(&host, "sibnet.ru") {
        return Some(sibnet(embed_url, referer).await);
    }
    if embed_url.contains("tau-video.") || videoseyred_id(embed_url).is_some() {
        return Some(resolve_by_url(embed_url).await);
    }
    None
}

/// Players recognised from the embed page's HTML.
pub async fn resolve_from_html(embed_url: &str, referer: &str, html: &str) -> Option<StreamResult> {
    if let Some(res) = contentx(embed_url, referer, html).await {
        return Some(res);
    }
    if let Some(res) = sibnet_parse(html, embed_url) {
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
    fn sibnet_shell_page() {
        let html = r#"<script>var player = videojs('video_html5_wrapper');
            player.src([{src: "/v/3f1c9d0a7b/4801393.mp4", type: "video/mp4"},]);</script>"#;
        let page = "https://video.sibnet.ru/shell.php?videoid=4801393";
        let res = sibnet_parse(html, page).unwrap();
        assert_eq!(
            res.stream_url,
            "https://video.sibnet.ru/v/3f1c9d0a7b/4801393.mp4"
        );
        assert!(!res.is_hls);
        assert_eq!(res.referer, page);
        assert_eq!(res.sources[0].label, "Sibnet");
        assert!(sibnet_parse(html, "https://other.example/shell.php?videoid=1").is_none());
        assert!(sibnet_parse("<p>Видео недоступно</p>", page).is_none());
    }

    const PLAYER_PAGE: &str = "https://site.example/film/1";

    #[test]
    fn rapidvid_page_is_normalised() {
        assert_eq!(
            rapidvid_page("https://rapidvid.net/vod/v1x9a5faf50?x=1").as_deref(),
            Some("https://rapidvid.org/vod/v1x9a5faf50")
        );
        assert_eq!(
            rapidvid_page("https://www.rapidvid.org/vx/v1x80fc6ca4").as_deref(),
            Some("https://rapidvid.org/vx/v1x80fc6ca4")
        );
        assert!(rapidvid_page("https://rapidvid.org/").is_none());
        assert!(rapidvid_page("https://subs.rapidvid.org/a/1.vtt").is_none());
        assert!(rapidvid_page("https://notrapidvid.example/vod/x").is_none());
    }

    #[test]
    fn rapidvid_fixture_page() {
        let html = include_str!("../tests/fixtures/embeds/rapidvid_vod.html");
        let res =
            net::extract_be_player_from_html(html, "https://rapidvid.org/vod/v1x80fc6ca4").unwrap();
        assert!(res.stream_url.starts_with("https://"), "{}", res.stream_url);
        assert!(!res.stream_url.contains(char::is_whitespace));
        assert!(res.is_hls);
        // Türkçe, İngilizce (zorunlu "Forced" izi ayıklanabilir).
        assert!(res.subtitles.len() >= 2, "{:?}", res.subtitles);
        assert!(res
            .subtitles
            .iter()
            .all(|s| s.file.starts_with("https://subs.rapidvid.org/") && s.file.ends_with(".vtt")));
        assert!(res.subtitles.iter().any(|s| s.language == "tr"));
    }

    #[test]
    fn vidmoly_fixture_page() {
        let html = include_str!("../tests/fixtures/embeds/vidmoly_embed.html");
        let page = "https://vidmoly.biz/embed-0magbpqyt19s.html";
        let res = vidmoly_parse(html, page).unwrap();
        // Küçük resim izi (`/api/v1/slides`) değil, kaynak listesi.
        assert!(
            res.stream_url.contains("/master.m3u8?"),
            "{}",
            res.stream_url
        );
        assert!(res.is_hls);
        assert_eq!(res.quality, "720p HLS");
        assert_eq!(res.referer, "https://vidmoly.biz/");
        assert_eq!(res.sources.len(), 1);
        assert_eq!(res.sources[0].label, "Vidmoly");
        assert!(res.subtitles.is_empty());
    }

    #[test]
    fn vidmoly_captions_and_refusals() {
        let html = r#"<script>var baseTracks = [
            {file: '/api/v1/slides?url=x_p.jpg', kind: 'thumbnails'},
            {file: "https://s.example/sub/tr.vtt", label: "Turkish", kind: "captions", "default": true},
            {file: '/sub/en.srt', label: 'English', kind: 'captions'}];
          player.setup({sources: [{file:"https://c.example/hls/x.urlset/master.m3u8?t=1"}], label: "1080p", tracks: baseTracks});</script>"#;
        let res = vidmoly_parse(html, "https://vidmoly.me/embed-abc.html").unwrap();
        assert_eq!(res.quality, "1080p HLS");
        assert_eq!(res.subtitles.len(), 2, "{:?}", res.subtitles);
        assert!(res
            .subtitles
            .iter()
            .any(|s| s.file == "https://vidmoly.me/sub/en.srt"));
        assert_eq!(res.sources[0].subtitles.len(), 2);

        let blocked = include_str!("../tests/fixtures/embeds/vidmoly_blocked.html");
        assert!(vidmoly_refused(blocked));
        assert!(vidmoly_parse(blocked, "https://vidmoly.biz/embed-x.html").is_none());
        assert!(vidmoly_parse(
            "<title>Video not found</title>",
            "https://vidmoly.biz/embed-x.html"
        )
        .is_none());
        // Kaynak yoksa başka bir `file:` (küçük resim) akış sanılmaz.
        assert!(vidmoly_parse(
            "<script>var t=[{file: '/api/v1/slides?u=a.jpg', kind: 'thumbnails'}]</script>",
            "https://vidmoly.biz/embed-x.html"
        )
        .is_none());
    }

    #[test]
    fn dood_fixture_page() {
        let html = include_str!("../tests/fixtures/embeds/dood_embed.html");
        let (path, token) = dood_pass(html).unwrap();
        assert!(path.starts_with("/pass_md5/"), "{path}");
        assert!(path.ends_with(&token));
        assert_eq!(token, "c0hy0hjoprmvnrjs6tndfqtm");
        assert!(dood_pass(include_str!("../tests/fixtures/embeds/dood_not_found.html")).is_none());

        let url = dood_stream_url(
            "https://ty665er.cloudatacdn.com/u5kjvh/oq589qiq9p~\n",
            &token,
            "AbCdEfGhIj",
            1_798_239_791_000,
        )
        .unwrap();
        assert_eq!(
            url,
            "https://ty665er.cloudatacdn.com/u5kjvh/oq589qiq9p~AbCdEfGhIj?token=c0hy0hjoprmvnrjs6tndfqtm&expiry=1798239791000"
        );
        // Sunucu adres yerine "RELOAD" ya da hata sayfası dönerse akış uydurulmaz.
        assert!(dood_stream_url("RELOAD", &token, "x", 1).is_none());
        assert!(dood_stream_url("<html>Not Found</html>", &token, "x", 1).is_none());
        assert!(dood_stream_url("", &token, "x", 1).is_none());

        assert!(is_dood("https://doodstream.com/e/5lcg04fmcyea"));
        assert!(is_dood("https://my3cloud.com/e/5lcg04fmcyea"));
        assert!(is_dood("https://d000d.com/d/abc"));
        assert!(!is_dood("https://doodstream.com/"));
        assert!(!is_dood("https://example.com/e/abc"));
        let r = random_alnum(10);
        assert_eq!(r.len(), 10);
        assert!(r.chars().all(|c| c.is_ascii_alphanumeric()));
    }

    #[test]
    fn vk_fixture_page_and_answer() {
        assert_eq!(
            vk_video_id(
                "https://vkvideo.ru/video_ext.php?oid=-239043372&amp;id=456239079&amp;hd=1"
            )
            .as_deref(),
            Some("-239043372_456239079")
        );
        assert_eq!(
            vk_video_id("https://vk.com/video_ext.php?oid=12&id=34&hash=abc").as_deref(),
            Some("12_34")
        );
        assert!(vk_video_id("https://vk.com/video_ext.php?oid=x&id=34").is_none());
        assert!(vk_video_id("https://vk.com/video-1_2").is_none());
        assert!(vk_video_id("https://evil.example/video_ext.php?oid=1&id=2").is_none());

        let (token, api) =
            vk_page_token(include_str!("../tests/fixtures/embeds/vk_embed.html")).unwrap();
        assert!(token.starts_with("anonym."));
        assert_eq!(api, "api.vkvideo.ru");
        assert!(vk_page_token("<title>VK</title>").is_none());

        let res = vk_parse(
            include_str!("../tests/fixtures/embeds/vk_video_get.json"),
            "https://vkvideo.ru/",
        )
        .unwrap();
        assert!(res.is_hls);
        assert!(res.stream_url.contains("video.m3u8"), "{}", res.stream_url);
        assert_eq!(res.quality, "1080p HLS");
        assert_eq!(res.referer, "https://vkvideo.ru/");
        let labels: Vec<&str> = res.sources.iter().map(|s| s.label.as_str()).collect();
        assert_eq!(labels, ["VK", "VK 1080p", "VK 720p", "VK 480p"]);
        assert!(res.sources[1..].iter().all(|s| !s.is_hls));
        assert_eq!(res.sources[1].quality, "1080p");

        // Silinmiş / özel video: dosya yok.
        assert!(vk_parse(
            r#"{"response":{"count":0,"items":[]}}"#,
            "https://vkvideo.ru/"
        )
        .is_none());
        assert!(vk_parse(
            r#"{"response":{"items":[{"id":1,"content_restricted":1}]}}"#,
            "https://vkvideo.ru/"
        )
        .is_none());
        assert!(vk_parse(r#"{"error":{"error_code":5}}"#, "https://vkvideo.ru/").is_none());
    }

    #[test]
    fn dailymotion_fixture_answer() {
        for (url, id) in [
            (
                "https://www.dailymotion.com/embed/video/x3k7bbx?autoplay=1",
                "x3k7bbx",
            ),
            (
                "https://www.dailymotion.com/video/x3k7bbx_baslik",
                "x3k7bbx",
            ),
            (
                "https://geo.dailymotion.com/player.html?video=x3k7bbx",
                "x3k7bbx",
            ),
            ("https://dai.ly/x3k7bbx", "x3k7bbx"),
        ] {
            assert_eq!(dailymotion_id(url).as_deref(), Some(id), "{url}");
        }
        assert!(dailymotion_id("https://www.dailymotion.com/").is_none());
        assert!(dailymotion_id("https://example.com/embed/video/x1").is_none());

        let res = dailymotion_parse(include_str!(
            "../tests/fixtures/embeds/dailymotion_metadata.json"
        ))
        .unwrap();
        assert!(res.is_hls);
        assert!(res.stream_url.contains(".m3u8"), "{}", res.stream_url);
        assert_eq!(res.referer, "https://www.dailymotion.com/");
        assert_eq!(res.sources[0].label, "Dailymotion");

        let with_subs = r#"{"qualities":{"auto":[{"type":"application/x-mpegURL","url":"https://d.example/a.m3u8"}]},
            "subtitles":{"enable":true,"data":{"tr":{"label":"Türkçe","urls":["https://d.example/tr.srt"]}}}}"#;
        let res = dailymotion_parse(with_subs).unwrap();
        assert_eq!(res.subtitles.len(), 1);
        assert_eq!(res.subtitles[0].language, "tr");
        assert!(dailymotion_parse(
            r#"{"error":{"code":"DM007","title":"Video deleted"},"qualities":{}}"#
        )
        .is_none());
        assert!(dailymotion_parse(r#"{"qualities":{}}"#).is_none());
    }

    #[test]
    fn gdrive_addresses() {
        let id = "13RG7FMRrQP_Oo6uPd9WiCOqa7e9oT2mV";
        assert_eq!(
            gdrive_id(&format!("https://drive.google.com/file/d/{id}/preview")).as_deref(),
            Some(id)
        );
        assert_eq!(
            gdrive_id(&format!("https://drive.google.com/open?id={id}")).as_deref(),
            Some(id)
        );
        assert!(gdrive_id("https://drive.google.com/file/d//preview").is_none());
        assert!(gdrive_id("https://example.com/file/d/13RG7FMRrQP_Oo6uPd9Wi/preview").is_none());
        assert_eq!(
            gdrive_download_url(id),
            format!(
                "https://drive.usercontent.google.com/download?id={id}&export=download&confirm=t"
            )
        );
    }

    #[test]
    fn apollo_fixture_answer() {
        let page = "https://videopark.top/apollo/?id=39999";
        assert_eq!(
            apollo_request(page),
            Some((
                "https://videopark.top/apollo/get_video.php".to_string(),
                "39999".to_string()
            ))
        );
        assert!(apollo_request("https://videopark.top/vip/?id=39999").is_none());
        assert!(apollo_request("https://videopark.top/apollo/").is_none());
        assert!(apollo_request("https://other.example/apollo/?id=1").is_none());

        // Canlı yanıt BOM ile başlar.
        let json = include_str!("../tests/fixtures/embeds/videopark_apollo.json");
        let res = apollo_parse(json, page).unwrap();
        assert!(
            res.stream_url
                .starts_with("https://videopark.top/apollo/hls/"),
            "{}",
            res.stream_url
        );
        assert!(res.is_hls);
        assert_eq!(res.referer, page);
        assert!(apollo_parse("\u{feff} {\"error\":\"Video not found\"}", page).is_none());
        assert!(apollo_parse("{\"success\":true}", page).is_none());
        assert!(apollo_parse("<html>404</html>", page).is_none());
    }

    #[test]
    fn trplayer_fixture_page() {
        let html = include_str!("../tests/fixtures/embeds/trplayer_watch.html");
        let page = "https://watch.trplayer.com/watch?v=3IKUEQMX";
        let res = trplayer_parse(html, page).unwrap();
        assert_eq!(
            res.stream_url,
            "https://watch.trplayer.com/m3u8/5/a8621fdfb85b64f3214f86af1e1504a2/master.txt?s=1&id=10462&cache=1"
        );
        assert!(res.is_hls);
        assert_eq!(res.quality, "1080p HLS");
        assert_eq!(res.referer, page);
        assert!(trplayer_parse("<title>Warning</title>", page).is_none());
        assert!(trplayer_parse(
            r#"<script>var video = {"id":"1","uid":"../x","md5":"ab"};</script>"#,
            page
        )
        .is_none());
    }

    #[test]
    fn mailru_fixture_answer() {
        assert_eq!(
            mailru_id("https://my.mail.ru/video/embed/2812081686177647509").as_deref(),
            Some("2812081686177647509")
        );
        assert!(mailru_id("https://my.mail.ru/video/embed/abc").is_none());
        assert!(mailru_id("https://top-fwz1.mail.ru/counter?id=1").is_none());
        let res = mailru_parse(include_str!("../tests/fixtures/embeds/mailru_meta.json")).unwrap();
        assert!(
            res.stream_url.starts_with("https://cdn"),
            "{}",
            res.stream_url
        );
        assert!(res.stream_url.contains(".mp4?"));
        assert!(!res.is_hls);
        assert_eq!(res.quality, "1080p");
        let q: Vec<&str> = res.sources.iter().map(|s| s.quality.as_str()).collect();
        assert_eq!(q, ["1080p", "360p"]);
        assert_eq!(res.referer, "https://my.mail.ru/");
        assert!(mailru_parse(r#"{"videos":[]}"#).is_none());
        assert!(mailru_parse(r#"{"error":"video not found"}"#).is_none());
    }

    #[test]
    fn okru_blocked_video_has_no_stream() {
        // "Bu videonun yazarı bulunamadı ya da engellendi" sayfası.
        let html = include_str!("../tests/fixtures/embeds/okru_blocked.html");
        assert!(html.contains("vp_video_stub_txt"));
        assert!(net::extract_okru(html, "https://ok.ru/videoembed/263981435630").is_none());
    }

    #[test]
    fn uns_redirector() {
        assert_eq!(
            uns_resolve_api("https://diziasya.uns.bio/#bsmhr6").as_deref(),
            Some("https://diziasya.uns.bio/api/public/resolve?file1=bsmhr6&host=diziasya.uns.bio")
        );
        assert!(uns_resolve_api("https://diziasya.uns.bio/").is_none());
        assert!(uns_resolve_api("https://diziasya.uns.bio/#a&b=1").is_none());
        assert!(uns_resolve_api("https://other.example/#bsmhr6").is_none());
        // Canlı yanıt (video kaldırılmış): akış uydurulmaz.
        assert!(uns_target(r#"{"ok":false,"error":"not found"}"#).is_none());
        assert_eq!(
            uns_target(r#"{"ok":true,"url":"https://p.example/e/abc"}"#).as_deref(),
            Some("https://p.example/e/abc")
        );
        assert!(uns_target(r#"{"ok":true,"url":"https://x.uns.bio/#abc"}"#).is_none());
        assert!(uns_target(r#"{"ok":true,"url":"javascript:1"}"#).is_none());
    }

    #[test]
    fn host_matching() {
        assert!(host_family("vidmoly.biz", "vidmoly"));
        assert!(host_family("vidmoly.to", "vidmoly"));
        assert!(!host_family("vidmoly.evil.com", "vidmoly"));
        assert!(!host_family("notvidmoly.biz", "vidmoly"));
        assert!(host_is("video.sibnet.ru", "sibnet.ru"));
        assert!(!host_is("notsibnet.ru", "sibnet.ru"));
        assert_eq!(
            referer_or_origin("", "https://vidmoly.biz/embed-a.html"),
            "https://vidmoly.biz/"
        );
        assert_eq!(
            referer_or_origin(PLAYER_PAGE, "https://vidmoly.biz/embed-a.html"),
            PLAYER_PAGE
        );
    }

    #[test]
    fn variant_quality_from_label() {
        let v = variant(
            "720p",
            "https://x.example/a.m3u8".into(),
            "https://x.example/",
            &[],
        );
        assert_eq!(v.quality, "720p");
        assert!(v.is_hls);
        let v = variant(
            "ContentX",
            "https://x.example/a.mp4".into(),
            "https://x.example/",
            &[],
        );
        assert_eq!(v.quality, "MP4");
        assert!(!v.is_hls);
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
