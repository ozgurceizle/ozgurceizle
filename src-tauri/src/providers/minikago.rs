//! Minika GO WebTV. Only numbered episodes, excluding channel promos.
//! - `/webtv` son videolar, `/programlar` bütün programlar (ad + görsel).
//! - `/webtv/<ad>` ilk sayfa (HTML); devamı `/webtv/<ad>/<n>` (n ≥ 2) JSON:
//!   `List[].Url / Title / VideoUrl / VideoDuration` (saniye).
//! - Bazı bölümlerin MP4'ü 20–30 saniyelik tanıtımdır (asıl bölüm YouTube
//!   gömmesi), bazılarının MP4'ü hiç yoktur: bunlar bölüm sayılmaz.
//! - Site art arda çok istekte 429 verir: program dizini bellekte tutulur,
//!   aramada en çok iki programın bölümü yoklanır.
use super::{common::*, trait_def::MediaProvider};
use crate::{
    models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant},
    net,
};
use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub struct MinikaGo;
const BASE: &str = "https://www.minikago.com.tr/";
/// JSON sayfası dolu olduğunda taşıdığı video sayısı.
const PAGE_SIZE: usize = 12;
const MAX_PAGES: usize = 8;
/// Bundan kısa videolar tanıtımdır.
const MIN_SECS: u64 = 120;
const INDEX_TTL: Duration = Duration::from_secs(15 * 60);
/// Aramada `/programlar` eşleşmelerinden bölümü yoklanacak program sayısı.
const SEARCH_PROBES: usize = 2;

static EP: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"^/webtv/([a-z0-9-]+)/bolum/[a-z0-9-]*?-(?:(\d+)-?sezon-)?(\d+)-?bolum(?:-[a-z0-9-]+)?$",
    )
    .unwrap()
});
static SHOW_OF: Lazy<Regex> = Lazy::new(|| Regex::new(r"^/webtv/([a-z0-9-]+)/bolum/").unwrap());
static VIDEO: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r#""contentUrl"\s*:\s*"(https://minikago-vod\.ercdn\.net/video/[a-zA-Z0-9_./-]+\.mp4)""#,
    )
    .unwrap()
});
static DURATION: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#""duration"\s*:\s*"PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?""#).unwrap());

/// `/webtv` kartları ve `/programlar` adları, okunduğu anla.
type Index = Option<(Instant, Vec<MediaItem>, Vec<MediaItem>)>;
static INDEX: Lazy<Mutex<Index>> = Lazy::new(|| Mutex::new(None));

fn show_item(slug: &str, title: String, poster: String) -> MediaItem {
    MediaItem {
        title,
        url: format!("{BASE}webtv/{slug}"),
        poster,
        provider_id: MinikaGo.id().into(),
        provider_name: MinikaGo.name().into(),
        media_type: MediaType::Series,
        ..Default::default()
    }
}

/// `(sezon, bölüm)`; numarasız videolar (tanıtım, özel bölüm) `None`.
fn numbers(path: &str) -> Option<(u32, u32)> {
    let c = EP.captures(path)?;
    let season = match c.get(2) {
        Some(n) => n.as_str().parse().ok()?,
        None => 1,
    };
    let episode: u32 = c[3].parse().ok()?;
    (season > 0 && episode > 0).then_some((season, episode))
}

/// Sayfadaki programlar; numaralı bölümleri `episodes` içinde (boş olabilir).
fn parse_shows(html: &str) -> Vec<MediaItem> {
    let mut items: Vec<MediaItem> = Vec::new();
    for link in doc(html).select(&sel("a[href*='/bolum/']")) {
        let href = attr(&link, "href");
        let Some(slug) = SHOW_OF.captures(&href).map(|c| c[1].to_string()) else {
            continue;
        };
        let Some(card) = link
            .parent()
            .and_then(|p| p.parent())
            .and_then(scraper::ElementRef::wrap)
        else {
            continue;
        };
        let Some(title) = first(&card, "h4")
            .map(|h| text_of(&h))
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let url = format!("{BASE}webtv/{slug}");
        let index = items
            .iter()
            .position(|item| item.url == url)
            .unwrap_or_else(|| {
                items.push(show_item(&slug, title, image_of(first(&link, "img"), BASE)));
                items.len() - 1
            });
        if let Some((season, episode)) = numbers(&href) {
            items[index].episodes.push(EpisodeItem {
                season,
                episode,
                url: net::absolute_url(&href, BASE),
                title: first(&card, ".showcase-text span")
                    .map(|s| text_of(&s))
                    .unwrap_or_else(|| format!("{episode}. Bölüm")),
            });
        }
    }
    for item in &mut items {
        sort_episodes(&mut item.episodes);
    }
    items
}

fn sort_episodes(episodes: &mut Vec<EpisodeItem>) {
    episodes.sort_by_key(|e| (e.season, e.episode));
    episodes.dedup_by_key(|e| (e.season, e.episode));
}

/// Programlar, yalnız numaralı bölümü olanlar.
fn parse(html: &str) -> Vec<MediaItem> {
    let mut items = parse_shows(html);
    items.retain(|i| !i.episodes.is_empty());
    items
}

/// `/programlar` sayfasındaki bütün programlar (bölümsüz).
fn parse_programs(html: &str) -> Vec<MediaItem> {
    let mut out: Vec<MediaItem> = Vec::new();
    for link in doc(html).select(&sel("a[href^='/programlar/']")) {
        let href = attr(&link, "href");
        let slug = href.trim_start_matches("/programlar/");
        let title = first(&link, "span")
            .map(|s| text_of(&s))
            .unwrap_or_default();
        if title.is_empty()
            || slug.is_empty()
            || !slug.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            continue;
        }
        let item = show_item(slug, title, image_of(first(&link, "img"), BASE));
        if !out.iter().any(|i| i.url == item.url) {
            out.push(item);
        }
    }
    out
}

fn seconds(v: &Value) -> Option<u64> {
    v.as_u64().or_else(|| v.as_str()?.trim().parse().ok())
}

/// `/webtv/<ad>/<n>` yanıtı: `(video sayısı, oynatılabilir numaralı bölümler)`.
fn parse_page(raw: &str, slug: &str) -> (usize, Vec<EpisodeItem>) {
    let Ok(json) = net::parse_json(raw.trim_start_matches('\u{feff}')) else {
        return (0, Vec::new());
    };
    let rows = json["List"].as_array().cloned().unwrap_or_default();
    let episodes = rows
        .iter()
        .filter_map(|v| {
            let path = v["Url"].as_str()?;
            if SHOW_OF.captures(path)?.get(1)?.as_str() != slug {
                return None;
            }
            let (season, episode) = numbers(path)?;
            // MP4'ü olmayan ya da MP4'ü tanıtım olan bölüm oynatılamaz.
            v["VideoUrl"].as_str().filter(|u| u.contains(".mp4"))?;
            if seconds(&v["VideoDuration"]).is_some_and(|s| s < MIN_SECS) {
                return None;
            }
            Some(EpisodeItem {
                season,
                episode,
                url: net::absolute_url(path, BASE),
                title: v["Title"]
                    .as_str()
                    .map(|t| net::decode_entities(t).trim().to_string())
                    .filter(|t| !t.is_empty())
                    .unwrap_or_else(|| format!("{episode}. Bölüm")),
            })
        })
        .collect();
    (rows.len(), episodes)
}

/// Bölüm sayfasındaki `VideoObject` süresi (saniye).
fn page_seconds(html: &str) -> Option<u64> {
    let c = DURATION.captures(html)?;
    let part = |i: usize| c.get(i).and_then(|m| m.as_str().parse::<u64>().ok());
    if part(1).is_none() && part(2).is_none() && part(3).is_none() {
        return None;
    }
    Some(part(1).unwrap_or(0) * 3600 + part(2).unwrap_or(0) * 60 + part(3).unwrap_or(0))
}

/// Bölüm sayfasından akış; MP4 tanıtım uzunluğundaysa yok sayılır.
fn parse_stream(html: &str) -> Option<String> {
    let url = VIDEO.captures(html)?[1].to_string();
    if page_seconds(html).is_some_and(|s| s < MIN_SECS) {
        return None;
    }
    Some(url)
}

fn slug_of(url: &str) -> Option<&str> {
    let slug = url.strip_prefix(BASE)?.strip_prefix("webtv/")?;
    (!slug.is_empty() && slug.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
        .then_some(slug)
}

async fn page(slug: &str, n: usize) -> (usize, Vec<EpisodeItem>) {
    let url = format!("{BASE}webtv/{slug}/{n}");
    let referer = format!("{BASE}webtv/{slug}");
    let headers = [("X-Requested-With", "XMLHttpRequest")];
    match net::get_with_headers(&url, &headers, Some(&referer)).await {
        Some(raw) => parse_page(&raw, slug),
        None => (0, Vec::new()),
    }
}

/// `(webtv kartları, bütün programlar)`; bellekte `INDEX_TTL` kadar tutulur.
async fn index() -> (Vec<MediaItem>, Vec<MediaItem>) {
    if let Ok(g) = INDEX.lock() {
        if let Some((at, cards, programs)) = g.as_ref() {
            if at.elapsed() < INDEX_TTL {
                return (cards.clone(), programs.clone());
            }
        }
    }
    let webtv = format!("{BASE}webtv");
    let all = format!("{BASE}programlar");
    let (webtv, all) = tokio::join!(
        net::get_html(&webtv, Some(BASE)),
        net::get_html(&all, Some(BASE))
    );
    let mut cards = webtv.as_deref().map(parse).unwrap_or_default();
    for item in &mut cards {
        item.episodes.clear();
    }
    let programs = all.as_deref().map(parse_programs).unwrap_or_default();
    // Yarım dizin saklanmaz: bir sonraki çağrı yeniden dener.
    if webtv.is_some() && all.is_some() {
        if let Ok(mut g) = INDEX.lock() {
            *g = Some((Instant::now(), cards.clone(), programs.clone()));
        }
    }
    (cards, programs)
}

#[async_trait::async_trait]
impl MediaProvider for MinikaGo {
    fn id(&self) -> &'static str {
        "minikago"
    }
    fn name(&self) -> &'static str {
        "Minika GO"
    }
    fn priority(&self) -> u8 {
        92
    }
    fn supports_series(&self) -> bool {
        true
    }
    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let q = net::normalize_title(query);
        if q.is_empty() {
            return vec![];
        }
        let is_hit = |i: &MediaItem| net::normalize_title(&i.title).contains(&q);
        let (cards, programs) = index().await;
        let mut hits: Vec<MediaItem> = cards.into_iter().filter(|i| is_hit(i)).collect();
        // Ana sayfada bölümü görünmeyen programlar: bölümü varsa eklenir.
        let extra: Vec<MediaItem> = programs
            .into_iter()
            .filter(|p| is_hit(p) && !hits.iter().any(|h| h.url == p.url))
            .take(SEARCH_PROBES)
            .collect();
        let probes = extra.into_iter().map(|program| async move {
            let mut found = self.get_details(&program.url).await?;
            found.episodes.clear();
            if found.poster.is_empty() {
                found.poster = program.poster;
            }
            Some(found)
        });
        hits.extend(join_all(probes).await.into_iter().flatten());
        hits
    }
    async fn get_popular(&self) -> Vec<MediaItem> {
        index().await.0
    }
    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let slug = slug_of(url)?;
        // İlk sayfa az video taşısa da devamı olabilir: 2. ve 3. sayfa hep sorulur.
        let (html, second, third) =
            tokio::join!(net::get_html(url, Some(BASE)), page(slug, 2), page(slug, 3));
        let mut item = parse_shows(&html?)
            .into_iter()
            .find(|item| item.url == url)?;
        item.episodes.extend(second.1);
        let mut last = third;
        let mut n = 3;
        loop {
            let rows = last.0;
            item.episodes.extend(last.1);
            if rows < PAGE_SIZE || n >= MAX_PAGES {
                break;
            }
            n += 1;
            last = page(slug, n).await;
        }
        sort_episodes(&mut item.episodes);
        (!item.episodes.is_empty()).then_some(item)
    }
    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        numbers(&format!("/{}", url.strip_prefix(BASE)?))?;
        let html = net::get_html(url, Some(BASE)).await?;
        build_result(vec![StreamVariant {
            label: self.name().into(),
            stream_url: parse_stream(&html)?,
            referer: BASE.into(),
            quality: "MP4".into(),
            is_hls: false,
            subtitles: vec![],
        }])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cards() {
        let items = parse(include_str!("minikago.html"));
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].episodes.len(), 1);
        assert_eq!(items[0].episodes[0].episode, 11);
        assert!(parse("").is_empty());
    }
    /// Canlı adreslerden: "3sezon-6bolum" bitişik yazımı ve numarasız videolar.
    #[test]
    fn episode_numbers() {
        let n = |slug: &str| numbers(&format!("/webtv/x/bolum/{slug}"));
        assert_eq!(n("alpman-3-sezon-6-bolum-usturlab"), Some((3, 6)));
        assert_eq!(n("kratt-kardesler-3sezon-6bolum"), Some((3, 6)));
        assert_eq!(n("istanbul-muhafizlari-2sezon-5bolum"), Some((2, 5)));
        assert_eq!(n("alpman-6bolum-kopru"), Some((1, 6)));
        assert_eq!(n("altin-ogutler-1bolum-1583762713"), Some((1, 1)));
        assert_eq!(n("peter-panin-yeni-maceralari-26-bolum"), Some((1, 26)));
        assert_eq!(n("alpman-3-sezon-yarim-saat-ozel-bolum-2"), None);
        assert_eq!(n("kratt-kardesler-1-saat-ozel-bolum-3"), None);
        assert_eq!(n("alpman-agustos-tanitim"), None);
        assert_eq!(n("alpman-0-bolum"), None);
    }
    /// `/webtv/<ad>/<n>` yanıtının biçimi (canlı kayıtlardan kısaltıldı).
    #[test]
    fn json_page() {
        let raw = "\u{feff}".to_string()
            + r#"{"Success":5,"lastindex":2,"category":"alpman","List":[
            {"Url":"/webtv/alpman/bolum/alpman-3-sezon-6-bolum-usturlab","Title":"ALPMAN | 3. Sezon - 6. Bölüm - Usturlab",
             "VideoUrl":"https://minikago-vod.ercdn.net/video/2020/10/a9131f0b_1400.mp4","VideoDuration":"26","IsEmbed":true},
            {"Url":"/webtv/alpman/bolum/alpman-3-sezon-5-bolum-ganimet","Title":"ALPMAN | 3. Sezon - 5. B&#246;l&#252;m - Ganimet",
             "VideoUrl":"https://minikago-vod.ercdn.net/video/2020/10/b_1400.mp4","VideoDuration":"767","IsEmbed":true},
            {"Url":"/webtv/alpman/bolum/alpman-6bolum-kopru","Title":"Alpman | 6.Bölüm | Köprü",
             "VideoUrl":"https://minikago-vod.ercdn.net/video/2019/05/c_0600.mp4","VideoDuration":801},
            {"Url":"/webtv/alpman/bolum/alpman-9-bolum","Title":"Alpman 9. Bölüm","VideoUrl":null,"VideoDuration":null},
            {"Url":"/webtv/alpman/bolum/alpman-agustos-tanitim","Title":"Alpman | Ağustos Tanıtım",
             "VideoUrl":"https://minikago-vod.ercdn.net/video/2019/05/d_0600.mp4","VideoDuration":"300"}
        ]}"#;
        let (rows, eps) = parse_page(&raw, "alpman");
        assert_eq!(rows, 5);
        let got: Vec<(u32, u32, &str)> = eps
            .iter()
            .map(|e| (e.season, e.episode, e.title.as_str()))
            .collect();
        assert_eq!(
            got,
            [
                (3, 5, "ALPMAN | 3. Sezon - 5. Bölüm - Ganimet"),
                (1, 6, "Alpman | 6.Bölüm | Köprü"),
            ]
        );
        assert_eq!(
            eps[1].url,
            "https://www.minikago.com.tr/webtv/alpman/bolum/alpman-6bolum-kopru"
        );
        assert_eq!(parse_page(&raw, "baska").1.len(), 0);
        assert_eq!(
            parse_page(
                r#"{"Success":0,"List":[],"lastindex":5,"category":"alpman"}"#,
                "alpman"
            )
            .0,
            0
        );
        assert_eq!(parse_page("<!DOCTYPE html>", "alpman").0, 0);
    }
    #[test]
    fn programs_and_shows_without_numbered_episodes() {
        let html = r#"<div class="list">
            <a href="/programlar/kratt-kardesler"> <img src="https://i.tmgrup.com.tr/mnka/go/2020/10/15/160x150/1.jpg"> <span>Kratt Kardeşler</span> </a>
            <a href="/programlar/super-dino"> <img src="https://i.tmgrup.com.tr/mnka/go/2022/12/15/160x150/2.png"> <span>S&#252;per Dino</span> </a>
            <a href="/programlar/kratt-kardesler"> <span>Kratt Kardeşler</span> </a>
            <a href="/programlar"> <span>Programlar</span> </a></div>
            <div class="showcase-item"><div class="showcase-image">
              <a href="/webtv/kratt-kardesler/bolum/kratt-kardesler-1-saat-ozel-bolum-3"><img src="https://i.tmgrup.com.tr/k.jpg" alt=""></a></div>
              <a class="showcase-text" href="javascript:;"><span>Kratt Kardeşler | Özel Bölüm</span><h4>Kratt Kardeşler</h4></a></div>"#;
        let programs = parse_programs(html);
        let got: Vec<(&str, &str)> = programs
            .iter()
            .map(|p| (p.title.as_str(), p.url.as_str()))
            .collect();
        assert_eq!(
            got,
            [
                (
                    "Kratt Kardeşler",
                    "https://www.minikago.com.tr/webtv/kratt-kardesler"
                ),
                ("Süper Dino", "https://www.minikago.com.tr/webtv/super-dino"),
            ]
        );
        assert!(programs[0].poster.ends_with("/160x150/1.jpg"));
        // Numarasız videosu olan program detayda adıyla bulunur, popülerde çıkmaz.
        let shows = parse_shows(html);
        assert_eq!(shows.len(), 1);
        assert_eq!(shows[0].title, "Kratt Kardeşler");
        assert!(shows[0].episodes.is_empty());
        assert!(parse(html).is_empty());
    }
    #[test]
    fn teaser_is_not_a_stream() {
        let page = |duration: &str| {
            format!(
                r#"<script type="application/ld+json">{{"@type":"NewsArticle","image":[{{"contentUrl":"https://ia.tmgrup.com.tr/a.jpg"}}]}}</script>
                <script type="application/ld+json">{{"@type":"VideoObject","uploadDate":"2021-07-01T14:29:23+03:00",
                "duration":"{duration}",
                    "contentUrl":"https://minikago-vod.ercdn.net/video/2021/07/7b880734-0316-400c-b4d9-9ede7962c839_1400.mp4"}}</script>"#
            )
        };
        assert_eq!(parse_stream(&page("PT26S")), None);
        assert_eq!(page_seconds(&page("PT21M21S")), Some(1281));
        assert_eq!(page_seconds(&page("PT1H2M")), Some(3720));
        let full = parse_stream(&page("PT1281S")).unwrap();
        assert!(full.ends_with("_1400.mp4"));
        // Süre okunamıyorsa akış yine verilir.
        assert!(parse_stream(&page("")).is_some());
        assert!(parse_stream("<html></html>").is_none());
    }
    #[tokio::test]
    #[ignore]
    async fn live_minika() {
        let popular = MinikaGo.get_popular().await;
        eprintln!("popüler: {}", popular.len());
        assert!(!popular.is_empty());
        // 26 saniyelik tanıtım MP4'ü olan bölüm (asıl bölüm YouTube gömmesi).
        let teaser = MinikaGo
            .extract_stream(&format!(
                "{BASE}webtv/alpman/bolum/alpman-11-bolum-yavru-vasak"
            ))
            .await;
        eprintln!("tanıtım bölümü akışı: {:?}", teaser.map(|s| s.stream_url));
        // Ana sayfada numaralı bölümü görünmeyen program da aranabilir.
        for q in ["Alpman", "Kratt Kardeşler"] {
            let hits = MinikaGo.search(q).await;
            assert!(!hits.is_empty(), "{q} bulunamadı");
            let started = std::time::Instant::now();
            let item = MinikaGo.get_details(&hits[0].url).await.unwrap();
            eprintln!(
                "{} {} bölüm ({:?})",
                item.title,
                item.episodes.len(),
                started.elapsed()
            );
            // İlk sayfadaki bölümler tanıtım olabilir: oynatılabilir ilk bölüm aranır.
            let mut stream = None;
            for episode in item.episodes.iter().take(4) {
                stream = MinikaGo.extract_stream(&episode.url).await;
                if stream.is_some() {
                    break;
                }
            }
            let stream = stream.expect("akış yok");
            let bytes = net::stream_client()
                .get(stream.stream_url)
                .header("Referer", stream.referer)
                .header("Range", "bytes=0-63")
                .send()
                .await
                .unwrap()
                .error_for_status()
                .unwrap()
                .chunk()
                .await
                .unwrap()
                .unwrap();
            assert_eq!(bytes.get(4..8), Some(b"ftyp".as_slice()));
        }
    }
}
