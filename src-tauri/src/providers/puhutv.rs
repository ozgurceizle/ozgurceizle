//! puhutv: yasal, ücretsiz (reklamlı) yerli diziler. Akışlar yalnız
//! Türkiye ve KKTC'den açılır (sitenin kendi coğrafi sınırı).
//!
//! - Arama: `appservice.puhutv.com/search/search?query=` JSON.
//! - Sayfalar Next.js; veriler `__NEXT_DATA__` içinde. Dizi sayfası sezon
//!   adlarını (`meta.seasons`), her sezon sayfası (`<dizi>-N-sezon-bolumleri`)
//!   bölümlerini ve `video_id`'lerini verir.
//! - Oynatma: sitenin oynatıcısının yaptığı gibi `video_info` isteği
//!   (`dyg-player-base.js` içindeki sabit yayıncı değerleriyle) → HLS.
//!
//! Bölüm numaraları sezon içinde sıra numarasıdır (sitede bölümler dizi
//! boyunca sayılır: 2. sezonun ilk bölümü "11. Bölüm" olabilir).

use std::collections::HashSet;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;

const BASE: &str = "https://puhutv.com";
const APP: &str = "https://appservice.puhutv.com";
const NAME: &str = "puhutv";
/// Sitenin oynatıcısının (`player-base.dygdigital.com/dyg-player-base.js`)
/// her izlemede gönderdiği sabit değerler.
const VIDEO_INFO: &str = "https://dygvideo.dygdigital.com/api/video_info?akamai=true&PublisherId=29&SecretKey=NtvApiSecret2014*&ReferenceId=";

static NEXT_DATA: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?s)<script id="__NEXT_DATA__"[^>]*>(.*?)</script>"#).unwrap());

pub struct PuhutvProvider;

fn next_data(html: &str) -> Option<Value> {
    serde_json::from_str(&NEXT_DATA.captures(html)?[1]).ok()
}

fn page_props(html: &str) -> Value {
    next_data(html)
        .map(|v| v["props"]["pageProps"].clone())
        .unwrap_or(Value::Null)
}

fn slug_of(url: &str) -> &str {
    url.trim_end_matches('/').rsplit('/').next().unwrap_or("")
}

fn kind_of(t: &str) -> Option<MediaType> {
    match t {
        "title_serie" => Some(MediaType::Series),
        "title_movie" | "title_film" => Some(MediaType::Movie),
        _ => None,
    }
}

fn search_items(json: &str) -> Vec<MediaItem> {
    let Ok(v) = crate::net::parse_json(json) else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    v["data"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|c| c["data"].as_array().cloned().unwrap_or_default())
        .filter_map(|x| {
            let kind = kind_of(x["type"].as_str()?)?;
            let url = x["web_url"].as_str()?.to_string();
            let title = x["name"].as_str()?.trim().to_string();
            (!title.is_empty() && seen.insert(url.clone())).then(|| MediaItem {
                url,
                title,
                poster: x["image"].as_str().unwrap_or("").to_string(),
                media_type: kind,
                provider_name: NAME.into(),
                ..Default::default()
            })
        })
        .collect()
}

/// Sayfa verisindeki bütün dizi/film kartları (ana sayfa, /dizi).
fn page_cards(html: &str) -> Vec<MediaItem> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    fn walk(v: &Value, out: &mut Vec<MediaItem>, seen: &mut HashSet<String>) {
        match v {
            Value::Object(o) => {
                let kind = o.get("type").and_then(Value::as_str).and_then(kind_of);
                let slug = o
                    .get("slug")
                    .and_then(Value::as_str)
                    .or_else(|| v["meta"]["slug"].as_str());
                let name = o.get("name").and_then(Value::as_str);
                if let (Some(kind), Some(slug), Some(name)) = (kind, slug, name) {
                    if slug.ends_with("-detay") && seen.insert(slug.to_string()) {
                        let poster = ["image_vertical_mobile", "image_vertical", "image"]
                            .iter()
                            .find_map(|k| o.get(*k).and_then(Value::as_str))
                            .unwrap_or("");
                        out.push(MediaItem {
                            url: format!("{BASE}/{slug}"),
                            title: name.trim().to_string(),
                            poster: poster.to_string(),
                            media_type: kind,
                            provider_name: NAME.into(),
                            ..Default::default()
                        });
                    }
                }
                for x in o.values() {
                    walk(x, out, seen);
                }
            }
            Value::Array(a) => a.iter().for_each(|x| walk(x, out, seen)),
            _ => {}
        }
    }
    if let Some(v) = next_data(html) {
        walk(&v, &mut out, &mut seen);
    }
    out
}

/// Dizi sayfası: ad, afiş, açıklama ve `(sezon no, sezon sayfası)` listesi.
/// Başlık, `(sezon no, sezon sayfası)` listesi ve önerilen ilk izleme sayfası.
type TitlePage = (MediaItem, Vec<(u32, String)>, Option<String>);

fn parse_title(html: &str, url: &str) -> Option<TitlePage> {
    let props = page_props(html);
    let d = &props["details"]["data"];
    let name = d["name"].as_str()?.trim().to_string();
    let kind = d["type"]
        .as_str()
        .and_then(kind_of)
        .unwrap_or(MediaType::Series);
    let item = MediaItem {
        url: url.to_string(),
        title: name,
        poster: d["image"].as_str().unwrap_or("").to_string(),
        description: d["meta"]["description"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        year: d["meta"]["year"]
            .as_str()
            .map(str::to_string)
            .or_else(|| d["meta"]["year"].as_u64().map(|y| y.to_string())),
        media_type: kind,
        provider_name: NAME.into(),
        ..Default::default()
    };
    let mut seasons: Vec<(u32, String)> = d["meta"]["seasons"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| {
            let n = s["position"].as_u64()? as u32;
            Some((n, format!("{BASE}/{}", s["slug"].as_str()?)))
        })
        .collect();
    seasons.sort();
    let first_asset = d["to_watch_asset_slug"]
        .as_str()
        .map(|s| format!("{BASE}/{s}"));
    Some((item, seasons, first_asset))
}

/// Sezon sayfasındaki bölümler: sıralanır, sezon içi sıra numarası verilir.
fn parse_season(html: &str, season: u32) -> Vec<EpisodeItem> {
    let props = page_props(html);
    let mut eps: Vec<(u64, String, String)> = props["episodes"]["data"]["episodes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|e| {
            let pos = e["meta"]["position"].as_u64().unwrap_or(0);
            Some((
                pos,
                e["slug"].as_str()?.to_string(),
                e["name"].as_str().unwrap_or("").to_string(),
            ))
        })
        .collect();
    eps.sort_by_key(|e| e.0);
    eps.into_iter()
        .enumerate()
        .map(|(i, (_, slug, name))| EpisodeItem {
            title: if name.is_empty() {
                format!("{season}. Sezon {}. Bölüm", i + 1)
            } else {
                name
            },
            url: format!("{BASE}/{slug}"),
            season,
            episode: i as u32 + 1,
        })
        .collect()
}

/// İzleme sayfası verisinde bu sayfanın `video_id`'si.
fn video_id_for(html: &str, slug: &str) -> Option<String> {
    fn walk(v: &Value, slug: &str) -> Option<String> {
        match v {
            Value::Object(o) => {
                if o.get("slug").and_then(Value::as_str) == Some(slug) {
                    if let Some(id) = o.get("video_id").and_then(Value::as_str) {
                        return Some(id.to_string());
                    }
                }
                o.values().find_map(|x| walk(x, slug))
            }
            Value::Array(a) => a.iter().find_map(|x| walk(x, slug)),
            _ => None,
        }
    }
    walk(&next_data(html)?, slug)
}

/// `video_info` cevabındaki HLS adresi.
fn hls_from_info(json: &str) -> Option<String> {
    let v: Value = crate::net::parse_json(json).ok()?;
    let f = &v["data"]["flavors"];
    let found = [f["hls"].as_str(), v["data"]["hls_link"].as_str()]
        .into_iter()
        .flatten()
        .find(|u| u.starts_with("http"))
        .map(str::to_string);
    found
}

#[async_trait::async_trait]
impl MediaProvider for PuhutvProvider {
    fn id(&self) -> &'static str {
        "puhutv"
    }
    fn name(&self) -> &'static str {
        NAME
    }
    fn priority(&self) -> u8 {
        1
    }
    fn supports_series(&self) -> bool {
        true
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let url = format!(
            "{APP}/search/search?query={}&v=2&source=web",
            enc(&query.to_lowercase())
        );
        match net::get_html(&url, Some(BASE)).await {
            Some(j) => search_items(&j),
            None => Vec::new(),
        }
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        match net::get_html(&format!("{BASE}/dizi"), None).await {
            Some(h) => page_cards(&h),
            None => Vec::new(),
        }
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(BASE)).await?;
        let (mut item, seasons, _) = parse_title(&html, url)?;
        let tasks = seasons.into_iter().map(|(n, su)| async move {
            net::get_html(&su, Some(BASE))
                .await
                .map(|h| parse_season(&h, n))
                .unwrap_or_default()
        });
        item.episodes = join_all(tasks).await.into_iter().flatten().collect();
        item.episodes.sort_by_key(|e| (e.season, e.episode));
        Some(item)
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut page = url.to_string();
        let mut html = net::get_html(&page, Some(BASE)).await?;
        if page.ends_with("-detay") {
            // Dizi/film sayfası: sitenin önerdiği izlenecek bölüme geç.
            let (_, _, asset) = parse_title(&html, url)?;
            page = asset?;
            html = net::get_html(&page, Some(url)).await?;
        }
        let id = video_id_for(&html, slug_of(&page))?;
        let info = net::get_html(&format!("{VIDEO_INFO}{id}"), Some(BASE)).await?;
        let hls = hls_from_info(&info)?;
        build_result(vec![StreamVariant {
            label: NAME.into(),
            stream_url: hls,
            referer: format!("{BASE}/"),
            quality: "HLS".into(),
            is_hls: true,
            subtitles: Vec::new(),
        }])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(props: &str) -> String {
        format!(
            r#"<html><script id="__NEXT_DATA__" type="application/json">{{"props":{{"pageProps":{props}}}}}</script></html>"#
        )
    }

    #[test]
    fn search_json() {
        let json = r#"{"total_count":2,"data":[{"title_category":"Diziler","data":[
            {"id":1558,"name":"Çirkin","web_url":"https:\/\/puhutv.com\/cirkin-detay","image":"https:\/\/img\/c.jpg","type":"title_serie"},
            {"id":9,"name":"Canlı","web_url":"https:\/\/puhutv.com\/x","type":"live_channel"}]}]}"#;
        let items = search_items(json);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].url, "https://puhutv.com/cirkin-detay");
        assert_eq!(items[0].media_type, MediaType::Series);
    }

    #[test]
    fn title_seasons_and_episodes() {
        let html = page(
            r#"{"details":{"data":{"name":"Çirkin","image":"https://img/c.jpg","type":"title_serie","to_watch_asset_slug":"cirkin-11-bolum-izle",
                "meta":{"description":"Aşk","seasons":[{"slug":"cirkin-2-sezon-bolumleri","position":2},{"slug":"cirkin-1-sezon-bolumleri","position":1}]}}}}"#,
        );
        let (item, seasons, asset) = parse_title(&html, "https://puhutv.com/cirkin-detay").unwrap();
        assert_eq!(item.title, "Çirkin");
        assert_eq!(item.description.as_deref(), Some("Aşk"));
        assert_eq!(
            seasons[0],
            (1, "https://puhutv.com/cirkin-1-sezon-bolumleri".to_string())
        );
        assert_eq!(
            asset.as_deref(),
            Some("https://puhutv.com/cirkin-11-bolum-izle")
        );

        let season = page(
            r#"{"episodes":{"data":{"episodes":[
                {"name":"10. Bölüm","slug":"cirkin-10-bolum-izle","video_id":"PUHU_2","meta":{"position":10}},
                {"name":"9. Bölüm","slug":"cirkin-9-bolum-izle","video_id":"PUHU_1","meta":{"position":9}}]}}}"#,
        );
        let eps = parse_season(&season, 2);
        assert_eq!(eps.len(), 2);
        assert_eq!((eps[0].season, eps[0].episode), (2, 1));
        assert_eq!(eps[0].url, "https://puhutv.com/cirkin-9-bolum-izle");
        assert_eq!(
            video_id_for(&season, "cirkin-10-bolum-izle").as_deref(),
            Some("PUHU_2")
        );
        assert!(video_id_for(&season, "yok").is_none());
    }

    #[test]
    fn cards_and_info() {
        let html = page(
            r#"{"rows":[{"items":[{"name":"Çirkin","type":"title_serie","image_vertical_mobile":"https://img/v.jpg","meta":{"slug":"cirkin-detay"}},
                {"name":"Çirkin","type":"title_serie","meta":{"slug":"cirkin-detay"}},{"name":"Kanal","type":"live_channel","slug":"x"}]}]}"#,
        );
        let cards = page_cards(&html);
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].poster, "https://img/v.jpg");
        let info = r#"{"data":{"hls_link":null,"flavors":{"0":{"file_url_1":"https://a/p.m3u8"},"hls":"https://a/p.m3u8?st=1"}}}"#;
        assert_eq!(
            hls_from_info(info).as_deref(),
            Some("https://a/p.m3u8?st=1")
        );
        assert!(hls_from_info(r#"{"data":{"flavors":{}}}"#).is_none());
    }

    #[tokio::test]
    #[ignore = "canlı site, yalnız Türkiye'den"]
    async fn live_cirkin() {
        let found = PuhutvProvider.search("çirkin").await;
        let first = found.first().expect("arama boş").clone();
        let item = PuhutvProvider
            .get_details(&first.url)
            .await
            .expect("ayrıntı yok");
        assert!(!item.episodes.is_empty());
        let res = PuhutvProvider
            .extract_stream(&item.episodes[0].url)
            .await
            .expect("akış yok");
        println!("{} bölüm; {:#?}", item.episodes.len(), res.sources);
        let body = net::get_html(&res.stream_url, Some(&res.referer))
            .await
            .expect("HLS listesi açılmadı");
        assert!(body.trim_start().starts_with("#EXTM3U"), "{body:.200}");
    }
}
