use std::collections::HashSet;
use std::time::Duration;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;

const BASE_URL: &str = "https://www.hdfilmizle.live";
const NAME: &str = "HDFilmizle";

static SKIP_POPULAR: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)/(sezon-\d+|page|tur|kategori)/").unwrap());
static EP_PATH: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)/sezon-(\d+)/bolum-(\d+)").unwrap());
static EP_ABS: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"https?://[^\s"'<>]+/sezon-\d+/bolum-\d+/?"#).unwrap());
static EP_HREF: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)href=["']([^"']*/sezon-\d+/bolum-\d+/?)["']"#).unwrap());
static PARTS: Lazy<Regex> = Lazy::new(|| Regex::new(r"let\s+parts\s*=\s*(\[[\s\S]*?\]);").unwrap());
static SRC_ATTR: Lazy<Regex> = Lazy::new(|| Regex::new(r#"(?i)src=["']([^"']+)["']"#).unwrap());
static AP_PARAM: Lazy<Regex> = Lazy::new(|| Regex::new(r"[?&]ap=1\b").unwrap());
static TITLE_YEAR: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"\s*\(((?:19|20)\d{2})\)\s*(.*)$").unwrap());
/// Ana sayfada yalnızca filmler var; diziler bu listeden gelir.
const SERIES_LIST: &str = "/yabanci-dizi-izle-3/";
const POPULAR_SERIES: usize = 12;

/// "7.8", 7.8 → "7.8"; boş ya da 0 puan sayılmaz.
fn parse_rating(v: &Value) -> Option<String> {
    let value = match v {
        Value::Number(n) => n.as_f64()?,
        Value::String(s) => s.trim().replace(',', ".").parse::<f64>().ok()?,
        _ => return None,
    };
    (value > 0.0 && value <= 10.0).then(|| format!("{value:.1}"))
}

pub struct HdfilmizleProvider;

fn parse_search_json(json: &str) -> Vec<MediaItem> {
    let Ok(root) = crate::net::parse_json(json) else {
        return Vec::new();
    };
    let rows: Vec<&Value> = match &root {
        Value::Array(a) => a.iter().collect(),
        Value::Object(o) => o.values().collect(),
        _ => Vec::new(),
    };
    let get = |row: &Value, k: &str| {
        row.get(k)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string()
    };
    let mut out = Vec::new();
    for row in rows {
        let slug = get(row, "slug").trim_matches('/').to_string();
        let name = net::clean_title(&get(row, "name"));
        if slug.is_empty() || name.is_empty() {
            continue;
        }
        let typ = get(row, "type").to_lowercase();
        let is_series = typ.contains("dizi") || typ.contains("series");
        let year = match row.get("year") {
            Some(Value::Number(n)) => net::extract_year(&n.to_string()),
            Some(Value::String(y)) => net::extract_year(y),
            _ => None,
        };
        out.push(MediaItem {
            year,
            rating: row.get("imdb_rating").and_then(parse_rating),
            url: if is_series {
                format!("{BASE_URL}/dizi/{slug}/")
            } else {
                format!("{BASE_URL}/{slug}/")
            },
            title: name,
            poster: net::absolute_url(&get(row, "thumb_url"), &format!("{BASE_URL}/")),
            provider_name: NAME.into(),
            media_type: if is_series {
                MediaType::Series
            } else {
                MediaType::Movie
            },
            ..Default::default()
        });
    }
    out
}

fn parse_popular(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for a in d.select(&sel("a[href]")) {
        let Some(img) = first(&a, "img[data-src*='/poster/'], img[src*='/poster/']") else {
            continue;
        };
        let href = net::absolute_url(&attr(&a, "href"), BASE_URL);
        if href.is_empty() || seen.contains(&href) || SKIP_POPULAR.is_match(&href) {
            continue;
        }
        let mut raw = attr(&img, "alt");
        if raw.is_empty() {
            raw = attr(&a, "title");
        }
        if raw.is_empty() {
            raw = text_of(&a);
        }
        let title = net::clean_title(&raw);
        let poster = net::get_image_src(&img, BASE_URL);
        if title.is_empty() || poster.is_empty() {
            continue;
        }
        seen.insert(href.clone());
        out.push(MediaItem {
            year: first(&a, ".poster-year").and_then(|y| net::extract_year(&text_of(&y))),
            rating: first(&a, ".poster-imdb")
                .and_then(|r| parse_rating(&Value::String(text_of(&r)))),
            media_type: if href.contains("/dizi/") {
                MediaType::Series
            } else {
                MediaType::Movie
            },
            url: href,
            title,
            poster,
            provider_name: NAME.into(),
            ..Default::default()
        });
    }
    out
}

/// JSON-LD `Movie` / `TVSeries` düğümündeki özet.
fn ld_description(d: &scraper::Html) -> Option<String> {
    d.select(&sel("script[type='application/ld+json']"))
        .filter_map(|s| serde_json::from_str::<Value>(s.text().collect::<String>().trim()).ok())
        .find(|v| matches!(v["@type"].as_str(), Some("Movie" | "TVSeries")))
        .and_then(|v| {
            v["description"]
                .as_str()
                .map(|t| net::decode_entities(t.trim()))
        })
        .filter(|t| !t.is_empty())
}

fn parse_details(html: &str, url: &str) -> MediaItem {
    let d = doc(html);
    // <h1>Aile Planı <small>(2023) The Family Plan</small></h1>
    let h1 = doc_first(&d, "h1").map(|h| text_of(&h)).unwrap_or_default();
    let tail = TITLE_YEAR.captures(&h1);
    let year = tail.as_ref().map(|c| c[1].to_string());
    let original_title = tail
        .as_ref()
        .map(|c| net::clean_title(&c[2]))
        .filter(|t| !t.is_empty());
    let mut title = net::clean_title(&TITLE_YEAR.replace(&h1, ""));
    if title.is_empty() {
        title = "İçerik".into();
    }
    let is_series = url.contains("/dizi/");
    let mut item = MediaItem {
        url: url.into(),
        title,
        original_title,
        year,
        description: ld_description(&d),
        provider_name: NAME.into(),
        media_type: if is_series {
            MediaType::Series
        } else {
            MediaType::Movie
        },
        ..Default::default()
    };
    if let Some(og) = doc_first(&d, "meta[property='og:image']") {
        item.poster = net::absolute_url(&attr(&og, "content"), url);
    }
    if !is_series {
        return item;
    }

    let mut seen = HashSet::new();
    let mut add = |raw: &str, eps: &mut Vec<EpisodeItem>| {
        let abs = net::absolute_url(raw, url);
        let Some(m) = EP_PATH.captures(&abs) else {
            return;
        };
        if !seen.insert(abs.clone()) {
            return;
        }
        let s: u32 = m[1].parse().unwrap_or(1);
        let e: u32 = m[2].parse().unwrap_or(1);
        eps.push(EpisodeItem {
            title: format!("{s}. Sezon {e}. Bölüm"),
            url: abs,
            season: s,
            episode: e,
        });
    };
    let mut eps = Vec::new();
    for a in d.select(&sel("a[href*='/sezon-'][href*='/bolum-']")) {
        add(&attr(&a, "href"), &mut eps);
    }
    for m in EP_ABS.find_iter(html) {
        add(&m.as_str().replace("\\/", "/"), &mut eps);
    }
    eps.sort_by_key(|e| (e.season, e.episode));
    item.episodes = eps;
    item
}

fn extract_embeds(html: &str, page_url: &str) -> Vec<(String, String)> {
    let mut items: Vec<(String, String, u8)> = Vec::new();
    let mut seen = HashSet::new();

    if let Some(pm) = PARTS.captures(html) {
        if let Ok(Value::Array(parts)) = serde_json::from_str::<Value>(&pm[1]) {
            let mut idx = 0;
            for part in parts {
                let g = |k: &str| {
                    part.get(k)
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim()
                        .to_string()
                };
                let data = g("data");
                let name = g("name");
                let lang = g("lang").to_lowercase();
                let Some(sm) = SRC_ATTR.captures(&data) else {
                    continue;
                };
                let abs = AP_PARAM
                    .replace_all(&net::absolute_url(&sm[1], page_url), "")
                    .into_owned();
                if abs.is_empty()
                    || abs.to_lowercase().contains("youtube")
                    || !seen.insert(abs.to_lowercase())
                {
                    continue;
                }
                idx += 1;
                let nl = name.to_lowercase();
                let (label, rank) = if lang == "dual" || nl.contains("dual") {
                    (
                        if name.is_empty() {
                            "Dual (TR+EN)".into()
                        } else {
                            format!("Dual (TR+EN) - {name}")
                        },
                        0,
                    )
                } else if lang == "tr" || lang == "dublaj" || nl.contains("dublaj") {
                    (
                        if name.is_empty() {
                            "Türkçe Dublaj".into()
                        } else {
                            format!("Türkçe Dublaj ({name})")
                        },
                        1,
                    )
                } else if matches!(lang.as_str(), "en" | "sub" | "altyazi" | "altyazili")
                    || nl.contains("altyaz")
                {
                    (
                        if name.is_empty() {
                            "Türkçe Altyazılı".into()
                        } else {
                            format!("Türkçe Altyazılı ({name})")
                        },
                        1,
                    )
                } else if !name.is_empty() {
                    (name.clone(), 2)
                } else if abs.to_lowercase().contains("vidrame") {
                    (format!("Vidrame {idx}"), 2)
                } else {
                    (format!("Kaynak {idx}"), 2)
                };
                items.push((abs, label, rank));
            }
        }
    }

    let d = doc(html);
    let mut f_idx = 0;
    for ifr in d.select(&sel("iframe[data-src], iframe[src]")) {
        let abs = AP_PARAM
            .replace_all(&net::absolute_url(&iframe_src(&ifr), page_url), "")
            .into_owned();
        if abs.is_empty()
            || abs.to_lowercase().contains("youtube")
            || abs.contains("${")
            || !seen.insert(abs.to_lowercase())
        {
            continue;
        }
        f_idx += 1;
        let label = if abs.to_lowercase().contains("vidrame") {
            "Vidrame".to_string()
        } else {
            format!("Alternatif {f_idx}")
        };
        items.push((abs, label, 3));
    }

    items.sort_by_key(|x| x.2);
    items.into_iter().map(|(u, l, _)| (u, l)).collect()
}

#[async_trait::async_trait]
impl MediaProvider for HdfilmizleProvider {
    fn id(&self) -> &'static str {
        "hdfilmizle"
    }
    fn name(&self) -> &'static str {
        NAME
    }
    fn priority(&self) -> u8 {
        2
    }
    fn supports_series(&self) -> bool {
        true
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let form = [("query", query)];
        match net::post_form(
            &format!("{BASE_URL}/search/"),
            &form,
            Some(&format!("{BASE_URL}/")),
        )
        .await
        {
            Some(j) if !j.trim_start().starts_with('<') => parse_search_json(&j),
            _ => Vec::new(),
        }
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let home = format!("{BASE_URL}/");
        let series_url = format!("{BASE_URL}{SERIES_LIST}");
        let (films, series) = tokio::join!(
            net::get_html(&home, None),
            net::get_html(&series_url, Some(&home))
        );
        let mut out = films.map(|h| parse_popular(&h)).unwrap_or_default();
        let mut seen: HashSet<String> = out.iter().map(|i| i.url.clone()).collect();
        let series = series.map(|h| parse_popular(&h)).unwrap_or_default();
        out.extend(
            series
                .into_iter()
                .filter(|i| i.media_type == MediaType::Series && seen.insert(i.url.clone()))
                .take(POPULAR_SERIES),
        );
        out
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(BASE_URL)).await?;
        Some(parse_details(&html, url))
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut html = net::get_html(url, Some(BASE_URL)).await?;
        let mut page_url = url.to_string();
        let mut embeds = extract_embeds(&html, &page_url);

        if embeds.is_empty() && url.contains("/dizi/") {
            if let Some(m) = EP_HREF.captures(&html) {
                page_url = net::absolute_url(&m[1], url);
                html = net::get_html(&page_url, Some(url)).await?;
                embeds = extract_embeds(&html, &page_url);
            }
        }
        if embeds.is_empty() {
            return None;
        }

        let page_ref = page_url.as_str();
        let tasks = embeds.into_iter().take(4).map(|(embed, label)| async move {
            let fut = async {
                let embed_html = net::get_html(&embed, Some(page_ref)).await?;
                net::extract_be_player_from_html(&embed_html, &embed)
            };
            let res = tokio::time::timeout(Duration::from_secs(8), fut)
                .await
                .ok()??;
            Some(variant_from(res, &label))
        });
        let variants: Vec<StreamVariant> = join_all(tasks).await.into_iter().flatten().collect();
        build_result(variants)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_json_has_year_rating_and_type() {
        let json = r#"[{"id":504205,"name":"Pennyworth","imdb_rating":"7.8","year":2019,
            "slug":"pennyworth","lang":"dual","type":"dizi","thumb_url":"\/v\/504205\/poster\/thumb\/p.jpg"},
            {"id":1,"name":"Batman","imdb_rating":"","year":"1989","slug":"batman","type":"film","thumb_url":"/v/1/poster/thumb/b.jpg"},
            {"id":2,"name":"","slug":"x"}]"#;
        let items = parse_search_json(json);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].url, "https://www.hdfilmizle.live/dizi/pennyworth/");
        assert_eq!(items[0].media_type, MediaType::Series);
        assert_eq!(items[0].year.as_deref(), Some("2019"));
        assert_eq!(items[0].rating.as_deref(), Some("7.8"));
        assert_eq!(
            items[0].poster,
            "https://www.hdfilmizle.live/v/504205/poster/thumb/p.jpg"
        );
        assert_eq!(items[1].url, "https://www.hdfilmizle.live/batman/");
        assert_eq!(items[1].year.as_deref(), Some("1989"));
        assert_eq!(items[1].rating, None);
        assert!(parse_search_json("<html>").is_empty());
    }

    #[test]
    fn popular_card_and_details() {
        let card = r#"<a href="/dizi/avatar-2024/" title="Avatar" class="poster">
            <picture><img class="lazyload" alt="Avatar" data-src="/v/5/poster/thumb/avatar.jpg" src="data:image/svg+xml,x"></picture>
            <span class="poster-imdb"> <i class="imdb-star"></i> 7.2 </span>
            <div class="poster-year">2024</div><h2 class="title">Avatar</h2></a>
            <a href="/supergirl/" class="poster"><img alt="Supergirl" data-src="/v/6/poster/thumb/s.jpg">
            <span class="poster-imdb"> </span><div class="poster-year">2026</div></a>"#;
        let items = parse_popular(card);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].media_type, MediaType::Series);
        assert_eq!(items[0].year.as_deref(), Some("2024"));
        assert_eq!(items[0].rating.as_deref(), Some("7.2"));
        assert_eq!(
            items[0].poster,
            "https://www.hdfilmizle.live/v/5/poster/thumb/avatar.jpg"
        );
        assert_eq!(items[1].rating, None);

        let page = r#"<html><head>
            <script type="application/ld+json">{"@type":"Movie","name":"Aile Planı","description":"Dan &amp; ailesi."}</script>
            <meta property="og:image" content="/v/52700/poster/watch/p.jpg"></head>
            <body><h1 class="fs-3">Aile Planı <small class="text-muted">(2023) The Family Plan</small></h1></body></html>"#;
        let it = parse_details(page, "https://www.hdfilmizle.live/the-family-plan/");
        assert_eq!(it.title, "Aile Planı");
        assert_eq!(it.original_title.as_deref(), Some("The Family Plan"));
        assert_eq!(it.year.as_deref(), Some("2023"));
        assert_eq!(it.description.as_deref(), Some("Dan & ailesi."));
        assert_eq!(
            it.poster,
            "https://www.hdfilmizle.live/v/52700/poster/watch/p.jpg"
        );
        assert!(it.episodes.is_empty());
    }

    #[test]
    fn embeds_from_parts_keep_language() {
        let page = r#"<script>let parts = [{"id":1,"name":"Vidrame","lang":"dual","data":"<iframe src=\"https:\/\/vidrame.live\/vr\/a837d144\"><\/iframe>"}];</script>
            <iframe class="vpx" data-src="https://vidrame.live/vr/a837d144?ap=1"></iframe>"#;
        let embeds = extract_embeds(page, "https://www.hdfilmizle.live/supergirl/");
        assert_eq!(
            embeds,
            vec![(
                "https://vidrame.live/vr/a837d144".to_string(),
                "Dual (TR+EN) - Vidrame".to_string()
            )]
        );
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
        let p = HdfilmizleProvider;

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

        for q in ["batman"] {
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
