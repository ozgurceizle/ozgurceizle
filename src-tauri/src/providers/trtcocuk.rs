//! TRT Çocuk: sitenin kendi JSON uçları.
//! - `api/list?type=show` bütün programlar ("Bütün Programlar" sayfasının kaynağı),
//! - `api/homepage` en çok izlenenler ve karakterlerin programları,
//! - `api/detail?path=` program (bölümler 200'lük sayfalar, yeniden eskiye) ve bölüm.
use super::{common::build_result, trait_def::MediaProvider};
use crate::{
    models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant},
    net,
};
use futures::StreamExt;
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;
use std::collections::HashSet;

pub struct TrtCocuk;
const BASE: &str = "https://www.trtcocuk.net.tr";
const PAGE: usize = 200;
/// İlk sayfayla birlikte en çok 11 sayfa (2200 bölüm).
const MAX_PAGES: usize = 11;
/// Aynı anda istenen bölüm sayfası.
const PAGE_PARALLEL: usize = 4;

/// Numarası boş gelen bölümler: "Z Takımı 24. Bölüm - …", "…-22-bolum-…", "Mavi Dünya 17".
static EP_NO: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(\d+)\s*[.-]?\s*b[oö]l[uü]m|(\d+)\s*$").unwrap());

async fn api(endpoint: &str) -> Option<Value> {
    let raw = net::get_html(&format!("{BASE}/api/{endpoint}"), Some(BASE)).await?;
    net::parse_json(&raw).ok()
}
fn show(v: &Value) -> Option<MediaItem> {
    let title = v["title"].as_str()?.trim();
    let path = v["path"].as_str()?;
    if title.is_empty() || !path.starts_with('/') || path.contains(['?', '#', '&']) {
        return None;
    }
    Some(MediaItem {
        title: title.into(),
        url: format!("{BASE}{path}"),
        poster: v["artWork"].as_str().unwrap_or_default().into(),
        description: v["description"]
            .as_str()
            .map(str::trim)
            .filter(|d| !d.is_empty())
            .map(str::to_owned),
        media_type: MediaType::Series,
        provider_id: TrtCocuk.id().into(),
        provider_name: TrtCocuk.name().into(),
        ..Default::default()
    })
}
fn number_in(text: &str) -> Option<u32> {
    let c = EP_NO.captures(text)?;
    c.get(1).or_else(|| c.get(2))?.as_str().parse().ok()
}
fn episode_no(v: &Value, path: &str) -> Option<u32> {
    let no = &v["episodeNo"];
    no.as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .or_else(|| no.as_str()?.trim().parse().ok())
        .filter(|n| *n > 0)
        .or_else(|| number_in(v["title"].as_str().unwrap_or_default()))
        .or_else(|| number_in(path))
        .filter(|n| *n > 0)
}
fn episode(v: &Value) -> Option<EpisodeItem> {
    let path = v["path"].as_str()?.strip_prefix("/video/")?;
    if path.is_empty() {
        return None;
    }
    let number = episode_no(v, path)?;
    Some(EpisodeItem {
        title: v["title"].as_str()?.into(),
        url: format!("{BASE}/video/{path}"),
        episode: number,
        season: v["season"]
            .as_u64()
            .and_then(|n| n.try_into().ok())
            .unwrap_or(1),
    })
}
/// En çok izlenenler, ardından bütün programlar, sonra karakterlerin programları.
fn shows_of(home: &Value, list: &Value) -> Vec<MediaItem> {
    fn rows(v: &Value) -> impl Iterator<Item = &Value> {
        v.as_array().into_iter().flatten()
    }
    let mut seen = HashSet::new();
    let shows: Vec<MediaItem> = rows(&home["most_watched_shows"])
        .chain(rows(&list["list"]))
        .chain(rows(&home["characters"]).flat_map(|v| rows(&v["show"])))
        .filter_map(show)
        .filter(|s| seen.insert(s.url.clone()))
        .collect();
    shows
}
/// Eşleşme sırası: tam ad, adın başı, kelime başı, ad içinde.
fn match_rank(title: &str, q: &str) -> Option<u8> {
    let t = net::normalize_title(title);
    if t == q {
        Some(0)
    } else if t.starts_with(q) {
        Some(1)
    } else if t.contains(&format!(" {q}")) {
        Some(2)
    } else if t.contains(q) {
        Some(3)
    } else {
        None
    }
}
fn rows_in(page: &Value) -> usize {
    page["videos"].as_array().map_or(0, Vec::len)
}
/// Bölümler yeniden eskiye gelir: ilk sayfadaki en küçük numara, geride kaç
/// sayfa kaldığını verir.
fn pages_after(first: &Value) -> usize {
    if rows_in(first) < PAGE {
        return 0;
    }
    let lowest = first["videos"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v["episodeNo"].as_u64())
        .filter(|n| *n > 0)
        .min()
        .unwrap_or(1) as usize;
    lowest
        .saturating_sub(1)
        .div_ceil(PAGE)
        .clamp(1, MAX_PAGES - 1)
}
fn collect_episodes(pages: &[Value]) -> Vec<EpisodeItem> {
    let mut seen = HashSet::new();
    let mut out: Vec<EpisodeItem> = pages
        .iter()
        .flat_map(|p| p["videos"].as_array().into_iter().flatten())
        .filter_map(episode)
        .filter(|e| seen.insert(e.url.clone()))
        .collect();
    out.sort_by_key(|e| (e.season, e.episode));
    out
}
#[async_trait::async_trait]
impl MediaProvider for TrtCocuk {
    fn id(&self) -> &'static str {
        "trtcocuk"
    }
    fn name(&self) -> &'static str {
        "TRT Çocuk"
    }
    fn priority(&self) -> u8 {
        93
    }
    fn supports_series(&self) -> bool {
        true
    }
    async fn search(&self, q: &str) -> Vec<MediaItem> {
        let q = net::normalize_title(q);
        if q.is_empty() {
            return vec![];
        }
        let mut hits: Vec<(u8, MediaItem)> = self
            .get_popular()
            .await
            .into_iter()
            .filter_map(|s| Some((match_rank(&s.title, &q)?, s)))
            .collect();
        hits.sort_by_key(|(rank, _)| *rank);
        hits.into_iter().map(|(_, s)| s).collect()
    }
    async fn get_popular(&self) -> Vec<MediaItem> {
        let (home, list) = tokio::join!(api("homepage"), api("list?type=show&limit=100&offset=0"));
        shows_of(&home.unwrap_or(Value::Null), &list.unwrap_or(Value::Null))
    }
    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let path = url.strip_prefix(BASE)?;
        if !path.starts_with('/') || path.contains(['?', '#', '&']) {
            return None;
        }
        let endpoint = format!("detail?path={path}&limit={PAGE}");
        let first = api(&format!("{endpoint}&offset=0")).await?;
        let mut item = show(&first)?;
        let guess = pages_after(&first);
        let mut pages = vec![first];
        if guess > 0 {
            let rest: Vec<Option<Value>> = futures::stream::iter(1..=guess)
                .map(|i| {
                    let endpoint = format!("{endpoint}&offset={}", i * PAGE);
                    async move { api(&endpoint).await }
                })
                .buffered(PAGE_PARALLEL)
                .collect()
                .await;
            pages.extend(rest.into_iter().map_while(|p| p));
            // Tahmin kısa kaldıysa sırayla sürdür.
            while pages.len() < MAX_PAGES && pages.last().is_some_and(|p| rows_in(p) >= PAGE) {
                let offset = pages.len() * PAGE;
                match api(&format!("{endpoint}&offset={offset}")).await {
                    Some(next) => pages.push(next),
                    None => break,
                }
            }
        }
        item.episodes = collect_episodes(&pages);
        (!item.episodes.is_empty()).then_some(item)
    }
    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let path = url.strip_prefix(BASE)?;
        if !path.starts_with("/video/") || path.contains(['?', '#', '&']) {
            return None;
        }
        let data = api(&format!("detail?path={path}")).await?;
        let src = data["video"].as_str()?;
        if !src.starts_with("https://") || !src.contains(".m3u8") {
            return None;
        }
        build_result(vec![StreamVariant {
            stream_url: src.into(),
            referer: format!("{BASE}/"),
            label: self.name().into(),
            is_hls: true,
            ..Default::default()
        }])
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn parse_show() {
        let v: Value = serde_json::from_str(include_str!("trtcocuk.json")).unwrap();
        assert_eq!(show(&v).unwrap().title, "Rafadan Tayfa");
        assert_eq!(episode(&v["videos"][0]).unwrap().episode, 112);
        assert!(episode(&v).is_none());
    }
    /// `api/list?type=show` ile `api/homepage` birleşimi (canlı yanıtların biçimi).
    #[test]
    fn merges_show_sources() {
        let s = |title: &str, path: &str| {
            json!({"type": "show", "title": title, "path": path,
            "artWork": format!("https://cdn-i.pr.trt.com.tr/trtcocuk{path}.jpeg")})
        };
        let home = json!({
            "most_watched_shows": [s("Rafadan Tayfa", "/rafadan-tayfa")],
            "characters": [{"title": "Kertenkele", "show": [s("Kertenkele", "/kertenkele")]},
                           {"title": "İbi", "show": [s("İbi", "/ibi")]}]
        });
        let list = json!({"list": [s("Tuhafiye", "/tuhafiye"), s("İbi", "/ibi"),
            s("Rafadan Tayfa", "/rafadan-tayfa"), s("İbi Galaktik Serüven", "/ibi-galaktik-seruven"),
            s("Kehribar ile Boncuk", "/kehribar-ile-boncuk"), s("Bozuk", "bozuk?x=1")]});
        let shows = shows_of(&home, &list);
        let titles: Vec<&str> = shows.iter().map(|i| i.title.as_str()).collect();
        assert_eq!(
            titles,
            [
                "Rafadan Tayfa",
                "Tuhafiye",
                "İbi",
                "İbi Galaktik Serüven",
                "Kehribar ile Boncuk",
                "Kertenkele"
            ]
        );
        assert!(shows.iter().all(|i| i.poster.starts_with("https://")));
        // Biri gelmese de öteki yeter.
        assert_eq!(shows_of(&Value::Null, &list).len(), 5);
        assert_eq!(shows_of(&home, &Value::Null).len(), 3);

        let q = net::normalize_title("ibi");
        let mut ranked: Vec<(u8, &str)> = titles
            .iter()
            .filter_map(|t| Some((match_rank(t, &q)?, *t)))
            .collect();
        ranked.sort_by_key(|(r, _)| *r);
        assert_eq!(ranked, [(0, "İbi"), (1, "İbi Galaktik Serüven")]);
        assert_eq!(
            match_rank("Rafadan Tayfa", &net::normalize_title("tayfa")),
            Some(2)
        );
    }
    #[test]
    fn episode_number_fallbacks() {
        let ep = |no: Value, title: &str, path: &str| {
            episode(&json!({"episodeNo": no, "title": title, "path": path})).map(|e| e.episode)
        };
        assert_eq!(ep(json!(7), "Yedi", "/video/yedi"), Some(7));
        assert_eq!(ep(json!("12"), "On iki", "/video/on-iki"), Some(12));
        assert_eq!(
            ep(
                json!(""),
                "Z Takımı 24. Bölüm - Kardan Adam İstilası",
                "/video/z-takimi-24-bolum-kardan-adam-istilasi"
            ),
            Some(24)
        );
        assert_eq!(
            ep(
                json!(""),
                "Köstebek Yuvası",
                "/video/babamin-golgesi-22-bolum-kostebek-yuvasi"
            ),
            Some(22)
        );
        assert_eq!(
            ep(json!(""), "Mavi Dünya 17", "/video/mavi-dunya-17"),
            Some(17)
        );
        assert_eq!(
            ep(
                json!(""),
                "Bataklıktaki Kutu - Yusufname",
                "/video/batakliktaki-kutu-yusufname"
            ),
            None
        );
        assert_eq!(ep(json!(0), "Sıfır", "/video/sifir"), None);
        assert_eq!(ep(json!(3), "Yanlış yol", "/oyun/x"), None);
    }
    #[test]
    fn paging_plan_and_dedup() {
        let page = |from: u64, count: u64| {
            let videos: Vec<Value> = (0..count)
                .map(|i| {
                    json!({"episodeNo": from - i, "title": format!("B{}", from - i),
                                "path": format!("/video/b-{}", from - i)})
                })
                .collect();
            json!({"videos": videos})
        };
        // Rüzgar Gülü: 1109'dan 910'a 200 bölüm, geride 909 bölüm = 5 sayfa.
        assert_eq!(pages_after(&page(1109, 200)), 5);
        assert_eq!(pages_after(&page(112, 107)), 0);
        assert_eq!(pages_after(&page(200, 200)), 1);
        assert_eq!(pages_after(&page(5000, 200)), MAX_PAGES - 1);
        let eps = collect_episodes(&[page(6, 3), page(4, 4)]);
        let numbers: Vec<u32> = eps.iter().map(|e| e.episode).collect();
        assert_eq!(numbers, [1, 2, 3, 4, 5, 6]);
    }
    #[tokio::test]
    #[ignore = "live"]
    async fn live_trtcocuk() {
        let started = std::time::Instant::now();
        let all = TrtCocuk.get_popular().await;
        println!("programlar: {} ({:?})", all.len(), started.elapsed());
        assert!(all.len() >= 80, "program az: {}", all.len());
        assert!(TrtCocuk.search("  ").await.is_empty());
        // Yalnız "Bütün Programlar" listesinde olan bir program.
        assert!(TrtCocuk
            .search("kardeşim ozi")
            .await
            .iter()
            .any(|s| s.title == "Kardeşim Ozi"));
        let started = std::time::Instant::now();
        let long = TrtCocuk
            .get_details(&format!("{BASE}/ruzgar-gulu"))
            .await
            .unwrap();
        println!(
            "Rüzgar Gülü {} bölüm ({:?})",
            long.episodes.len(),
            started.elapsed()
        );
        assert!(long.episodes.len() > 900);
        for title in ["Rafadan Tayfa", "İbi"] {
            let hit = TrtCocuk.search(title).await.into_iter().next().unwrap();
            assert_eq!(hit.title, title);
            let item = TrtCocuk.get_details(&hit.url).await.unwrap();
            println!("{title} {}", item.episodes.len());
            assert!(item.episodes.len() > 20);
            let src = TrtCocuk
                .extract_stream(&item.episodes.last().unwrap().url)
                .await
                .unwrap();
            let mut url = url::Url::parse(&src.stream_url).unwrap();
            for _ in 0..2 {
                let raw = net::get_html(url.as_str(), Some(&src.referer))
                    .await
                    .unwrap();
                assert!(raw.starts_with("#EXTM3U"));
                url = url
                    .join(
                        raw.lines()
                            .find(|l| !l.is_empty() && !l.starts_with('#'))
                            .unwrap(),
                    )
                    .unwrap();
            }
            let bytes = net::client()
                .get(url)
                .header("Referer", src.referer)
                .send()
                .await
                .unwrap()
                .bytes()
                .await
                .unwrap();
            assert_eq!(bytes.first(), Some(&0x47));
        }
    }
}
