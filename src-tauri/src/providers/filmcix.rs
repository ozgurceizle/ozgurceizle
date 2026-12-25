use super::{common::*, trait_def::MediaProvider};
use crate::{
    models::{MediaItem, MediaType, StreamResult, StreamVariant, SubtitleTrack},
    net,
};
use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;
use std::collections::HashSet;

pub struct FilmcixProvider;
const BASE: &str = "https://filmcix.com";
const NAME: &str = "Filmcix";

fn movie(slug: &str, title: &str) -> Option<MediaItem> {
    if slug.is_empty() || slug.contains(['/', '?', '#']) || title.trim().is_empty() {
        return None;
    }
    Some(MediaItem {
        title: title.trim().into(),
        url: format!("{BASE}/icerik/{slug}"),
        poster: format!("{BASE}/poster/{slug}"),
        media_type: MediaType::Movie,
        provider_name: NAME.into(),
        ..Default::default()
    })
}

/// "7.5" gibi bir puan; 0 ya da sayı değilse yok.
fn score(raw: &str) -> Option<String> {
    let v: f32 = raw.trim().parse().ok()?;
    (v > 0.0 && v <= 10.0).then(|| format!("{v:.1}"))
}

fn cards(html: &str) -> Vec<MediaItem> {
    let mut seen = HashSet::new();
    doc(html)
        .select(&sel("li.kart a[href^='/icerik/'][aria-label]"))
        .filter_map(|a| {
            // "Batman, Film, 1989, puan 7.5"
            let label = attr(&a, "aria-label");
            let (title, info) = label.rsplit_once(", Film, ")?;
            let mut item = movie(attr(&a, "href").strip_prefix("/icerik/")?, title)?;
            item.year = info
                .split(',')
                .next()
                .filter(|s| s.len() == 4 && s.bytes().all(|b| b.is_ascii_digit()))
                .map(String::from);
            item.rating = info.split("puan ").nth(1).and_then(score);
            seen.insert(item.url.clone()).then_some(item)
        })
        .collect()
}

fn details(html: &str, slug: &str) -> Option<MediaItem> {
    let d = doc(html);
    let mut item = movie(slug, &text_of(&d.select(&sel("h1")).next()?))?;
    // JSON-LD `Movie`: yıl, puan ve özetin tamamı.
    let ld = d
        .select(&sel("script[type='application/ld+json']"))
        .filter_map(|s| serde_json::from_str::<Value>(&s.inner_html()).ok())
        .flat_map(|v| match v {
            Value::Array(list) => list,
            other => vec![other],
        })
        .find(|e| e["@type"] == "Movie")
        .unwrap_or(Value::Null);
    let text = |key: &str| {
        ld[key]
            .as_str()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    item.description = text("description").or_else(|| {
        d.select(&sel("meta[property='og:description']"))
            .next()
            .map(|m| attr(&m, "content"))
            .filter(|s| !s.is_empty())
    });
    item.year = text("datePublished").and_then(|s| net::extract_year(&s));
    item.original_title = text("alternateName").filter(|a| !a.eq_ignore_ascii_case(&item.title));
    let rating = &ld["aggregateRating"]["ratingValue"];
    item.rating = match rating {
        Value::String(s) => score(s),
        Value::Number(n) => score(&n.to_string()),
        _ => None,
    };
    Some(item)
}

// Next also serializes recommendations. Only use the player object for this slug.
fn candidates(html: &str, slug: &str) -> Vec<(String, String)> {
    let mut payload = String::new();
    for script in doc(html).select(&sel("script")) {
        let body = script.inner_html();
        if let Some(raw) = body.trim().strip_prefix("self.__next_f.push([1,") {
            if let Some(Ok(chunk)) = serde_json::Deserializer::from_str(raw)
                .into_iter::<String>()
                .next()
            {
                payload.push_str(&chunk);
            }
        }
    }
    for (i, _) in payload.match_indices(r#"{"slug":"#) {
        let Some(Ok(obj)) = serde_json::Deserializer::from_str(&payload[i..])
            .into_iter::<Value>()
            .next()
        else {
            continue;
        };
        if obj["slug"] != slug || obj["geriHref"] != format!("/icerik/{slug}") {
            continue;
        }
        let mut seen = HashSet::new();
        return obj["kaynaklar"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|s| {
                let mut url = url::Url::parse(s["url"].as_str()?).ok()?;
                if url.scheme() != "https"
                    || !matches!(
                        url.host_str()?,
                        "vidmoly.net"
                            | "vidmoly.biz"
                            | "ok.ru"
                            | "rapidvid.org"
                            | "rapidvid.net"
                            | "hotstream.club"
                    )
                {
                    return None;
                }
                if url.host_str() == Some("vidmoly.net") {
                    url.set_host(Some("vidmoly.biz")).ok()?;
                }
                url.set_query(None);
                let label = format!(
                    "{} {}",
                    s["ad"].as_str().unwrap_or("").trim(),
                    s["sunucu"].as_str().unwrap_or(NAME).trim()
                );
                seen.insert(url.to_string())
                    .then(|| (url.to_string(), label.trim().to_string()))
            })
            .collect();
    }
    vec![]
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

/// Türkçe sesin yanında başka dilde ses de varsa tek akış hem dublaj hem altyazılıdır.
fn has_dual_audio(master: &str) -> bool {
    static LANG: Lazy<Regex> = Lazy::new(|| Regex::new(r#"LANGUAGE="([^"]+)""#).unwrap());
    let langs: Vec<String> = master
        .lines()
        .filter(|l| l.starts_with("#EXT-X-MEDIA:") && l.contains("TYPE=AUDIO"))
        .filter_map(|l| LANG.captures(l).map(|c| c[1].to_ascii_lowercase()))
        .collect();
    langs.iter().any(|l| l.starts_with("tr")) && langs.iter().any(|l| !l.starts_with("tr"))
}

/// `/api/akis?coz=1` yanıtı: sitenin kendi çözücüsünden HLS adresi, referer ve altyazılar.
fn parse_akis(json: &str, embed: &str) -> Option<StreamResult> {
    let v = net::parse_json(json).ok()?;
    if v["ok"] != true || v["tip"] != "hls" {
        return None;
    }
    let stream_url = v["m3u8Url"]
        .as_str()
        .filter(|u| u.starts_with("https://") || u.starts_with("http://"))?
        .to_string();
    let referer = v["ref"]
        .as_str()
        .filter(|r| !r.trim().is_empty())
        .unwrap_or(embed)
        .to_string();
    let subtitles = v["altyazilar"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| {
            let file = net::absolute_url(s["url"].as_str()?, BASE);
            let language = s["dil"].as_str().unwrap_or("").to_string();
            (!file.is_empty()).then(|| SubtitleTrack {
                file,
                label: s["etiket"].as_str().unwrap_or(&language).to_string(),
                language,
                default: s["varsayilan"] == true,
            })
        })
        .collect();
    Some(StreamResult {
        stream_url,
        referer,
        quality: "HLS".into(),
        is_hls: true,
        subtitles: net::normalize_subtitles(subtitles),
        sources: Vec::new(),
    })
}

/// Oynatıcıyı sitenin çözücüsüyle açar ve çalma listesini doğrular.
/// İkinci değer: akışta Türkçe ve orijinal ses birlikte mi.
async fn site_resolve(embed: &str, watch: &str) -> Option<(StreamResult, bool)> {
    let api = format!("{BASE}/api/akis?coz=1&url={}", enc(embed));
    let mut res = parse_akis(&net::get_html(&api, Some(watch)).await?, embed)?;
    let master = net::get_html(&res.stream_url, Some(&res.referer)).await?;
    if !master.trim_start().starts_with("#EXTM3U") {
        return None;
    }
    res.quality = hls_quality(&master);
    Some((res, has_dual_audio(&master)))
}

/// Çözülen kaynağın kalite seçeneklerini (ok.ru 1080p/720p…) dil etiketiyle korur.
fn labelled(res: StreamResult, label: &str) -> Vec<StreamVariant> {
    if res.sources.len() < 2 {
        return vec![variant_from(res, label)];
    }
    let subs = res.subtitles;
    res.sources
        .into_iter()
        .map(|mut v| {
            v.label = format!("{label} · {}", v.label);
            if v.subtitles.is_empty() {
                v.subtitles = subs.clone();
            }
            v
        })
        .collect()
}

fn dual_label(label: &str) -> String {
    label
        .replace("Türkçe Altyazılı", "Dublaj + Altyazı")
        .replace("Türkçe Dublaj", "Dublaj + Altyazı")
}

async fn resolve_source(src: String, label: String, watch: &str) -> Option<Vec<StreamVariant>> {
    // rapidvid sayfası yalnızca kendi sitelerinden gelen isteği açıyor; onu site çözücüsü açar.
    if !src.contains("://rapidvid.") {
        if let Some(res) = net::resolve_embed(&src, watch).await {
            return Some(labelled(res, &label));
        }
    }
    let (res, dual) = site_resolve(&src, watch).await?;
    let label = if dual { dual_label(&label) } else { label };
    let label = format!("{label} · {}", res.quality);
    Some(vec![variant_from(res, &label)])
}

#[async_trait::async_trait]
impl MediaProvider for FilmcixProvider {
    fn id(&self) -> &'static str {
        "filmcix"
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
        net::get_html(BASE, None)
            .await
            .as_deref()
            .map(cards)
            .unwrap_or_default()
    }
    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let slug = url.strip_prefix("https://filmcix.com/icerik/")?;
        details(&net::get_html(url, Some(BASE)).await?, slug)
    }
    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let slug = url.strip_prefix("https://filmcix.com/icerik/")?;
        let watch = format!("{BASE}/izle/{slug}");
        let h = net::get_html(&watch, Some(url)).await?;
        let tasks = candidates(&h, slug)
            .into_iter()
            .take(6)
            .map(|(src, label)| resolve_source(src, label, &watch));
        let mut variants: Vec<StreamVariant> = join_all(tasks)
            .await
            .into_iter()
            .flatten()
            .flatten()
            .collect();
        // Dublaj önce gelir.
        variants.sort_by_key(|v| !v.label.contains("Dublaj"));
        build_result(variants)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const FIXTURE: &str = include_str!("filmcix_fixture.html");

    #[test]
    fn fixture() {
        let h = FIXTURE;
        let card = &cards(h)[0];
        assert_eq!(card.title, "Batman");
        assert_eq!(card.year.as_deref(), Some("1989"));
        assert_eq!(card.rating.as_deref(), Some("7.5"));
        let sources = candidates(h, "batman");
        assert_eq!(sources.len(), 2);
        assert_eq!(sources[0].0, "https://vidmoly.biz/embed-v5lg0wd44qy2.html");
        assert_eq!(sources[0].1, "Türkçe Dublaj Vidmoly");
        assert!(candidates(h, "other").is_empty());
        assert!(candidates("", "batman").is_empty());
    }

    #[test]
    fn details_from_json_ld() {
        let d = details(FIXTURE, "batman").unwrap();
        assert_eq!(d.title, "Batman");
        assert_eq!(d.year.as_deref(), Some("1989"));
        assert_eq!(d.rating.as_deref(), Some("7.5"));
        assert_eq!(d.original_title, None);
        assert!(d.description.unwrap().starts_with("Gotham'ın"));
        assert_eq!(d.poster, "https://filmcix.com/poster/batman");
    }

    #[test]
    fn rapidvid_and_unknown_hosts() {
        // rapidvid alınır, etiket kırpılır, tanınmayan sunucu atlanır.
        assert_eq!(
            candidates(FIXTURE, "ustoppelig"),
            vec![
                (
                    "https://rapidvid.org/vod/v1x80fc6ca4".to_string(),
                    "Türkçe Altyazılı FullHDFilm".to_string()
                ),
                (
                    "https://vidmoly.biz/embed-p211fcknqi9i.html".to_string(),
                    "Türkçe Dublaj Vidmoly".to_string()
                ),
            ]
        );
    }

    #[test]
    fn site_resolver_answer() {
        let json = r#"{"ok":true,"tip":"hls","m3u8Url":"https://s25.cdn.example/m3/abc","ref":"https://rapidvid.net/","altyazilar":[{"url":"https://subs.rapidvid.org/a/1.vtt","dil":"tr","etiket":"Türkçe Altyazı","varsayilan":true}],"akisUrl":"/api/akis?m3u8=x"}"#;
        let r = parse_akis(json, "https://rapidvid.org/vod/v1").unwrap();
        assert_eq!(r.stream_url, "https://s25.cdn.example/m3/abc");
        assert_eq!(r.referer, "https://rapidvid.net/");
        assert!(r.is_hls);
        assert_eq!(r.subtitles.len(), 1);
        assert_eq!(r.subtitles[0].file, "https://subs.rapidvid.org/a/1.vtt");
        assert!(parse_akis(
            r#"{"ok":true,"tip":"embed","embedUrl":"https://x.example/e"}"#,
            "e"
        )
        .is_none());
        assert!(parse_akis(r#"{"ok":false}"#, "e").is_none());
        assert!(parse_akis("<html>", "e").is_none());
    }

    #[test]
    fn master_playlist_labels() {
        let master = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"audio0\",NAME=\"Türkçe\",LANGUAGE=\"tr\",URI=\"/a\"\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"audio0\",NAME=\"English\",LANGUAGE=\"en\",URI=\"/b\"\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=3840x1600\n/x\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x800\n/y\n";
        assert_eq!(hls_quality(master), "4K");
        assert!(has_dual_audio(master));
        let single = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x532\n/y\n";
        assert_eq!(hls_quality(single), "720p");
        assert!(!has_dual_audio(single));
        assert_eq!(hls_quality("#EXTM3U"), "HLS");
        assert_eq!(
            dual_label("Türkçe Altyazılı FullHDFilm"),
            "Dublaj + Altyazı FullHDFilm"
        );
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_search_and_play() {
        let p = FilmcixProvider;
        let popular = p.get_popular().await;
        assert!(popular.len() >= 10, "popüler: {}", popular.len());
        assert!(popular.iter().all(|i| i.rating.is_some()));
        assert!(p
            .search("matrix")
            .await
            .iter()
            .any(|i| i.title.contains("Matrix")));
        let film = p
            .search("batman")
            .await
            .into_iter()
            .find(|i| i.url.ends_with("/batman"))
            .unwrap();
        let d = p.get_details(&film.url).await.unwrap();
        assert_eq!(d.title, "Batman");
        assert_eq!(d.year.as_deref(), Some("1989"));
        let stream = p.extract_stream(&film.url).await.unwrap();
        assert!(stream.sources[0].label.contains("Dublaj"));
        let body = net::get_html(&stream.stream_url, Some(&stream.referer))
            .await
            .unwrap();
        assert!(body.starts_with("#EXTM3U"));
    }

    // Yalnızca rapidvid kaynağı olan film: site çözücüsü üzerinden açılır.
    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_rapidvid_source() {
        let stream = FilmcixProvider
            .extract_stream("https://filmcix.com/icerik/the-matrix-1")
            .await
            .expect("akış yok");
        println!("{:#?}", stream.sources);
        assert!(stream.is_hls);
        let body = net::get_html(&stream.stream_url, Some(&stream.referer))
            .await
            .unwrap();
        assert!(body.starts_with("#EXTM3U"));
    }
}
