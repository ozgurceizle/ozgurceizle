use super::{common::*, trait_def::MediaProvider};
use crate::{
    models::{MediaItem, MediaType, StreamResult, SubtitleTrack},
    net,
};
use once_cell::sync::Lazy;
use regex::Regex;
use scraper::Html;
use serde_json::Value;
use std::collections::HashSet;

const BASE: &str = "https://filmanya.com";
const NAME: &str = "Filmanya";
pub struct FilmanyaProvider;

static TITLE_YEAR: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"^(.*?)\s*\(((?:19|20)\d{2})\)\s*$").unwrap());
static RAPIDVID_ID: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)rapidvid\.[a-z]+/(?:vx|vod|embed)/([A-Za-z0-9_-]+)").unwrap());

/// "Bir Uzay Seruveni (2014) İzle" → başlık ve yıl.
fn split_title(raw: &str) -> (String, Option<String>) {
    let title = raw.split(" İzle").next().unwrap_or("").trim();
    match TITLE_YEAR.captures(title) {
        Some(c) if !c[1].is_empty() => (c[1].to_string(), Some(c[2].to_string())),
        _ => (title.to_string(), None),
    }
}
fn item(url: String, title: &str, poster: String) -> Option<MediaItem> {
    let (title, year) = split_title(title);
    if title.is_empty() {
        return None;
    }
    Some(MediaItem {
        url,
        title,
        year,
        poster,
        provider_name: NAME.into(),
        media_type: MediaType::Movie,
        ..Default::default()
    })
}
/// "8.7" gibi bir puan; 0 ya da sayı değilse yok.
fn score(raw: &str) -> Option<String> {
    let v: f32 = raw.trim().parse().ok()?;
    (v > 0.0 && v <= 10.0).then(|| format!("{v:.1}"))
}
fn cards(h: &str) -> Vec<MediaItem> {
    let mut seen = HashSet::new();
    doc(h)
        .select(&sel("a.cinema-card-link[href^='/filmler/']"))
        .filter_map(|a| {
            let url = net::absolute_url(&attr(&a, "href"), BASE);
            if !seen.insert(url.clone()) {
                return None;
            }
            let mut it = item(url, &attr(&a, "title"), image_of(first(&a, "img"), BASE))?;
            it.rating = first(&a, ".cinema-badge--rating").and_then(|e| score(&text_of(&e)));
            Some(it)
        })
        .collect()
}
/// Sayfanın JSON-LD `@graph` listesinden `@type` değeri `kind` olan nesne.
/// Önerilen filmler de embedCode taşıdığı için yalnızca buradaki kayıt kullanılır.
fn ld_entity(d: &Html, kind: &str) -> Option<Value> {
    d.select(&sel("script[type='application/ld+json']"))
        .filter_map(|s| serde_json::from_str::<Value>(&s.inner_html()).ok())
        .flat_map(|v| v["@graph"].as_array().cloned().unwrap_or_default())
        .find(|e| e["@type"] == kind)
}
fn details(h: &str, url: &str) -> Option<MediaItem> {
    let d = doc(h);
    let title = text_of(&doc_first(&d, "h1.cw-watch-head__title")?);
    let movie = ld_entity(&d, "Movie").unwrap_or(Value::Null);
    let text = |key: &str| {
        movie[key]
            .as_str()
            .map(|s| net::decode_entities(s.trim()))
            .filter(|s| !s.is_empty())
    };
    // og:image 1200x630 paylaşım görseli; afiş JSON-LD'de.
    let poster = text("image")
        .map(|p| net::absolute_url(&p, BASE))
        .filter(|p| !p.is_empty())
        .or_else(|| doc_first(&d, "meta[property='og:image']").map(|m| attr(&m, "content")))
        .unwrap_or_default();
    let mut it = item(url.into(), &title, poster)?;
    it.year = it
        .year
        .or_else(|| text("datePublished").and_then(|s| net::extract_year(&s)));
    it.description = text("description");
    it.rating = match &movie["aggregateRating"]["ratingValue"] {
        Value::Number(n) => score(&n.to_string()),
        Value::String(s) => score(s),
        _ => None,
    };
    Some(it)
}
fn embed(h: &str) -> Option<String> {
    ld_entity(&doc(h), "VideoObject")?["embedUrl"]
        .as_str()
        .filter(|u| u.starts_with("https://"))
        .map(String::from)
}
/// Ana çalma listesindeki en yüksek çözünürlükten kalite etiketi.
fn hls_quality(master: &str) -> String {
    static RES: Lazy<Regex> = Lazy::new(|| Regex::new(r"RESOLUTION=(\d+)x(\d+)").unwrap());
    let best = RES
        .captures_iter(master)
        .filter_map(|c| Some((c[1].parse::<u32>().ok()?, c[2].parse::<u32>().ok()?)))
        .max();
    match best {
        Some((w, _)) if w >= 3800 => "4K".into(),
        Some((w, _)) if w >= 1900 => "1080p".into(),
        Some((w, _)) if w >= 1200 => "720p".into(),
        Some((_, h)) => format!("{h}p"),
        None => "HLS".into(),
    }
}
/// Akıştaki ses dillerinden etiket: Türkçe ve orijinal ses aynı çalma listesindedir.
fn audio_label(master: &str) -> &'static str {
    static LANG: Lazy<Regex> = Lazy::new(|| Regex::new(r#"LANGUAGE="([^"]+)""#).unwrap());
    let langs: Vec<String> = master
        .lines()
        .filter(|l| l.starts_with("#EXT-X-MEDIA:") && l.contains("TYPE=AUDIO"))
        .filter_map(|l| LANG.captures(l).map(|c| c[1].to_ascii_lowercase()))
        .collect();
    let tr = langs.iter().any(|l| l.starts_with("tr"));
    let other = langs.iter().any(|l| !l.starts_with("tr"));
    match (tr, other) {
        (true, true) => "Dublaj + Altyazı",
        (true, false) => "Türkçe Dublaj",
        (false, true) => "Altyazılı",
        (false, false) => NAME,
    }
}
/// `/api/hls-proxy?rapidvid_subs=` yanıtı.
fn parse_subs(json: &str) -> Vec<SubtitleTrack> {
    let Ok(Value::Array(list)) = serde_json::from_str::<Value>(json) else {
        return Vec::new();
    };
    let tracks = list
        .iter()
        .filter_map(|s| {
            let file = net::absolute_url(s["file"].as_str()?, BASE);
            let label = s["label"].as_str().unwrap_or("").to_string();
            let language = net::guess_language_code(s["language"].as_str().unwrap_or(&label));
            (!file.is_empty()).then_some(SubtitleTrack {
                language,
                label,
                file,
                default: false,
            })
        })
        .collect();
    net::normalize_subtitles(tracks)
}
/// rapidvid sayfası yalnızca kendi sitelerinden gelen isteği açıyor; sitenin
/// oynatıcısı gibi aynı videoyu `/api/hls-proxy` üzerinden alırız.
async fn site_stream(id: &str, page: &str) -> Option<StreamResult> {
    let stream_url = format!("{BASE}/api/hls-proxy?rapidvid={id}");
    let subs_url = format!("{BASE}/api/hls-proxy?rapidvid_subs={id}");
    let (master, subs) = tokio::join!(
        net::get_html(&stream_url, Some(page)),
        net::get_html(&subs_url, Some(page))
    );
    let master = master.filter(|m| m.trim_start().starts_with("#EXTM3U"))?;
    let quality = hls_quality(&master);
    let mut res = StreamResult {
        stream_url,
        referer: page.to_string(),
        quality: quality.clone(),
        is_hls: true,
        subtitles: subs.as_deref().map(parse_subs).unwrap_or_default(),
        sources: Vec::new(),
    };
    res.ensure_primary_source(NAME);
    if let Some(first) = res.sources.first_mut() {
        first.label = format!("{} · {quality}", audio_label(&master));
    }
    Some(res)
}
#[async_trait::async_trait]
impl MediaProvider for FilmanyaProvider {
    fn id(&self) -> &'static str {
        "filmanya"
    }
    fn name(&self) -> &'static str {
        NAME
    }
    fn priority(&self) -> u8 {
        9
    }
    fn supports_series(&self) -> bool {
        false
    }
    async fn search(&self, q: &str) -> Vec<MediaItem> {
        if q.trim().is_empty() {
            return vec![];
        }
        net::get_html(&format!("{BASE}/arama?q={}", enc(q.trim())), Some(BASE))
            .await
            .as_deref()
            .map(cards)
            .unwrap_or_default()
    }
    async fn get_popular(&self) -> Vec<MediaItem> {
        // `/filmler` sık sık zaman aşımına uğruyor; ana sayfa aynı anda istenir ve
        // liste gelmezse kartlar oradan çıkar.
        let list_url = format!("{BASE}/filmler");
        let home_url = format!("{BASE}/");
        let (list, home) = tokio::join!(
            net::get_html(&list_url, Some(BASE)),
            net::get_html(&home_url, Some(BASE))
        );
        let mut seen = HashSet::new();
        list.as_deref()
            .map(cards)
            .unwrap_or_default()
            .into_iter()
            .chain(home.as_deref().map(cards).unwrap_or_default())
            .filter(|i| seen.insert(i.url.clone()))
            .collect()
    }
    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        details(&net::get_html(url, Some(BASE)).await?, url)
    }
    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let src = embed(&net::get_html(url, Some(BASE)).await?)?;
        if let Some(id) = RAPIDVID_ID.captures(&src).map(|c| c[1].to_string()) {
            if let Some(res) = site_stream(&id, url).await {
                return Some(res);
            }
        }
        net::resolve_embed(&src, url).await
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fixture() {
        let h = include_str!("filmanya_fixture.html");
        let list = cards(h);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].title, "Bir Uzay Seruveni");
        assert_eq!(list[0].year.as_deref(), Some("2014"));
        assert_eq!(list[0].rating.as_deref(), Some("9.2"));
        let d = details(h, &list[0].url).unwrap();
        assert_eq!(d.title, "Bir Uzay Seruveni");
        assert_eq!(d.year.as_deref(), Some("2014"));
        assert_eq!(d.rating.as_deref(), Some("9.2"));
        assert!(d
            .poster
            .starts_with("https://filmanya.com/api/image-proxy?url="));
        assert!(d.description.unwrap().starts_with("Doğa kanunlarının"));
        assert_eq!(
            embed(h).as_deref(),
            Some("https://vidmoxy.net/fl/v1xdb89b33e")
        );
        assert!(embed("").is_none());
    }
    #[test]
    fn titles() {
        let split = |s| split_title(s);
        assert_eq!(
            split("The Matrix 1 (1999) İzle"),
            ("The Matrix 1".into(), Some("1999".into()))
        );
        assert_eq!(
            split("Blade Runner 2049 İzle"),
            ("Blade Runner 2049".into(), None)
        );
        assert_eq!(split("(2012) İzle"), ("(2012)".into(), None));
    }
    #[test]
    fn site_player_stream() {
        let id = |u| RAPIDVID_ID.captures(u).map(|c| c[1].to_string());
        assert_eq!(
            id("https://rapidvid.org/vod/v1xec243c91").as_deref(),
            Some("v1xec243c91")
        );
        assert_eq!(
            id("https://rapidvid.net/vx/v1x9a5faf50").as_deref(),
            Some("v1x9a5faf50")
        );
        assert_eq!(id("https://vidmoxy.net/ov/218931923626"), None);

        let master = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"audio0\",NAME=\"Türkçe\",LANGUAGE=\"tr\",URI=\"/a\"\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"audio0\",NAME=\"English\",LANGUAGE=\"en\",URI=\"/b\"\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x800\n/y\n";
        assert_eq!(hls_quality(master), "1080p");
        assert_eq!(audio_label(master), "Dublaj + Altyazı");
        assert_eq!(audio_label("#EXTM3U"), NAME);

        let subs = parse_subs(
            r#"[{"file":"/api/hls-proxy?url=abc&ref=https://rapidvid.org/","label":"Türkçe Altyazı","language":"tur"}]"#,
        );
        assert_eq!(subs.len(), 1);
        assert_eq!(
            subs[0].file,
            "https://filmanya.com/api/hls-proxy?url=abc&ref=https://rapidvid.org/"
        );
        assert_eq!(subs[0].language, "tr");
        assert!(parse_subs("<html>").is_empty());
    }
    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live() {
        let p = FilmanyaProvider;
        let popular = p.get_popular().await;
        assert!(popular.len() >= 10, "popüler: {}", popular.len());
        assert!(popular.iter().all(|i| i.year.is_some()));
        // Arama bazı sorgularda 15 saniyeyi aşıyor; "Matrix" hızlı dönüyor.
        let m = p
            .search("Matrix")
            .await
            .into_iter()
            .find(|i| i.url.ends_with("/the-matrix-1"))
            .expect("search");
        assert_eq!(m.title, "The Matrix 1");
        let d = p.get_details(&m.url).await.expect("details");
        assert_eq!(d.year.as_deref(), Some("1999"));
        assert!(d.poster.contains("/api/image-proxy"));
        let s = p.extract_stream(&m.url).await.expect("stream");
        println!("{:#?}", s.sources);
        use crate::net::ProviderRequest;
        let mut url = s.stream_url;
        for _ in 0..2 {
            let playlist = net::get_html(&url, Some(&s.referer)).await.unwrap();
            assert!(playlist.starts_with("#EXTM3U"));
            let first = playlist
                .lines()
                .map(str::trim)
                .find(|l| !l.is_empty() && !l.starts_with('#'))
                .unwrap();
            url = net::absolute_url(first, &url);
            if playlist.contains("#EXTINF:") {
                break;
            }
        }
        let mut response = net::client()
            .get(&url)
            .header("Referer", s.referer)
            .timeout(std::time::Duration::from_secs(15))
            .send_site()
            .await
            .unwrap()
            .error_for_status()
            .unwrap();
        assert_eq!(
            response.chunk().await.unwrap().unwrap().first(),
            Some(&0x47)
        );
    }
}
