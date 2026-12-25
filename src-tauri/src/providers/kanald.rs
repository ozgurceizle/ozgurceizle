//! Kanal D: yasal, ücretsiz (reklamlı) yerli diziler.
//!
//! - Popüler / katalog: `/diziler` ve `/diziler/arsiv?page=1..2` (`a.poster-card`).
//! - Arama: `/arama?q=` (`section.listing-holder.type-default-design .item a.wide-card`).
//! - Dizi ayrıntısı ve bölümler: `/{slug}` (başlık, afiş, özet) +
//!   `/{slug}/bolumler` (sezon bağlantıları `activeSeasonNumber={S}&seasonCount={N}`,
//!   sayfalama `?page={P}`, bölüm kartları `a.story-card.video-card`).
//! - Oynatma: bölüm sayfasındaki JSON-LD `contentUrl` (tam `https://kanaldvod.duhnet.tv/...m3u8`
//!   veya arşiv dizilerindeki görece yol + `MediaCdnDomainUrl`), `Referer: https://www.kanald.com.tr/`.

use std::collections::{HashMap, HashSet};

use futures::stream::{self, StreamExt};
use once_cell::sync::Lazy;
use regex::Regex;
use url::Url;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;

const BASE: &str = "https://www.kanald.com.tr";
const VOD_CDN: &str = "https://kanaldvod.duhnet.tv";
const NAME: &str = "Kanal D";
const FETCH_CONCURRENCY: usize = 8;
const MAX_PAGES_PER_SEASON: u32 = 50;

const RESERVED_SLUGS: &[&str] = &[
    "arama",
    "arsiv",
    "belgesel",
    "canli-yayin",
    "cerez-politikasi",
    "cocuk",
    "d-shorts-diziler",
    "diziler",
    "etiketler",
    "fragmanlar",
    "galeri",
    "giris",
    "gizlilik-politikasi",
    "haberler",
    "hakkimizda",
    "iletisim",
    "kayit",
    "kunye",
    "oyuncular",
    "ozetler",
    "profil",
    "programlar",
    "sinemalar",
    "spor",
    "uyelik",
    "video",
    "yarisma",
    "yayin-akisi",
];

static RE_SEASON_NUM: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(?:^|[?&])activeSeasonNumber=(\d+)").unwrap());
static RE_PAGE_NUM: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)(?:^|[?&])page=(\d+)").unwrap());
static RE_EP_TITLE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(\d+)\s*\.?\s*b[oö]l[uü]m").unwrap());
static RE_EP_URL: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(?:^|[-/])(\d+)-bolum(?:[/?#]|$)").unwrap());
static RE_CONTENT_URL: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)"contentUrl"\s*:\s*"([^"]+)""#).unwrap());
static RE_MEDIA_CDN: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"MediaCdnDomainUrl\s*:\s*["']([^"']+)["']"#).unwrap());

pub struct KanaldProvider;

fn collapse_ws(s: &str) -> String {
    net::decode_entities(s)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn canonical_series_url(raw: &str) -> Option<String> {
    let abs = net::absolute_url(raw, BASE);
    let parsed = Url::parse(&abs).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    if host != "www.kanald.com.tr" && host != "kanald.com.tr" {
        return None;
    }
    let path = parsed.path().trim_matches('/');
    if path.is_empty() || path.contains('/') || path.contains('.') {
        return None;
    }
    let slug = path.to_ascii_lowercase();
    if RESERVED_SLUGS.contains(&slug.as_str()) {
        return None;
    }
    Some(format!("{BASE}/{path}"))
}

fn series_root_from_any_url(raw: &str) -> Option<String> {
    let abs = net::absolute_url(raw, BASE);
    let parsed = Url::parse(&abs).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    if host != "www.kanald.com.tr" && host != "kanald.com.tr" {
        return None;
    }
    let first = parsed.path().trim_matches('/').split('/').next()?;
    if first.is_empty() || RESERVED_SLUGS.contains(&first.to_ascii_lowercase().as_str()) {
        return None;
    }
    Some(format!("{BASE}/{first}"))
}

fn noscript_img_attr(el: &scraper::ElementRef<'_>) -> (String, String) {
    for ns in el.select(&sel("noscript")) {
        let inner = ns.text().collect::<String>();
        if inner.trim().is_empty() {
            continue;
        }
        let frag = scraper::Html::parse_fragment(&inner);
        for img in frag.select(&sel("img")) {
            let src = net::get_image_src(&img, BASE);
            let alt = collapse_ws(&attr(&img, "alt"));
            if !src.is_empty() || !alt.is_empty() {
                return (src, alt);
            }
        }
    }
    (String::new(), String::new())
}

fn card_poster(el: &scraper::ElementRef<'_>) -> String {
    for img in el.select(&sel("img")) {
        let src = net::get_image_src(&img, BASE);
        if !src.is_empty() {
            return src;
        }
    }
    noscript_img_attr(el).0
}

fn card_title(el: &scraper::ElementRef<'_>) -> String {
    for img in el.select(&sel("img")) {
        let alt = collapse_ws(&attr(&img, "alt"));
        if !alt.is_empty() {
            return alt;
        }
    }
    let a_title = collapse_ws(&attr(el, "title"));
    if !a_title.is_empty() {
        return a_title;
    }
    if let Some(title) = first(el, "h3, .title, .caption")
        .map(|n| collapse_ws(&text_of(&n)))
        .filter(|s| !s.is_empty())
    {
        return title;
    }
    noscript_img_attr(el).1
}

fn extract_cards(html: &str, selector_css: &str, seen: &mut HashSet<String>) -> Vec<MediaItem> {
    let d = doc(html);
    let mut out = Vec::new();
    for a in d.select(&sel(selector_css)) {
        let Some(url) = canonical_series_url(&attr(&a, "href")) else {
            continue;
        };
        let title = card_title(&a);
        if title.is_empty() || !seen.insert(url.to_ascii_lowercase()) {
            continue;
        }
        out.push(MediaItem {
            url,
            title,
            poster: card_poster(&a),
            media_type: MediaType::Series,
            provider_name: NAME.into(),
            ..Default::default()
        });
    }
    out
}

fn parse_popular_pages(pages: &[&str]) -> Vec<MediaItem> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for html in pages {
        out.extend(extract_cards(html, "a.poster-card", &mut seen));
    }
    out
}

fn parse_search(html: &str) -> Vec<MediaItem> {
    let mut seen = HashSet::new();
    let primary = extract_cards(
        html,
        "section.listing-holder.type-default-design .item a.wide-card",
        &mut seen,
    );
    if !primary.is_empty() {
        return primary;
    }
    extract_cards(html, "a.wide-card", &mut seen)
}

fn parse_series_meta(html: &str, url: &str) -> Option<MediaItem> {
    let d = doc(html);
    let title = doc_first(&d, "h1.program-title")
        .or_else(|| doc_first(&d, "h1"))
        .map(|n| collapse_ws(&text_of(&n)))
        .filter(|s| !s.is_empty())
        .or_else(|| {
            doc_first(&d, "meta[property='og:title']")
                .map(|m| collapse_ws(&attr(&m, "content")))
                .filter(|s| !s.is_empty())
        })?;
    let poster = doc_first(&d, "meta[property='og:image']")
        .map(|m| net::absolute_url(&attr(&m, "content"), BASE))
        .unwrap_or_default();
    let description = doc_first(&d, "meta[name='description']")
        .or_else(|| doc_first(&d, "meta[property='og:description']"))
        .map(|m| collapse_ws(&attr(&m, "content")))
        .filter(|s| !s.is_empty());

    Some(MediaItem {
        url: url.to_string(),
        title,
        poster,
        description,
        media_type: MediaType::Series,
        provider_name: NAME.into(),
        ..Default::default()
    })
}

fn parse_season_links(html: &str, base_url: &str) -> Vec<(u32, String)> {
    let d = doc(html);
    let mut by_season: HashMap<u32, String> = HashMap::new();
    for a in d.select(&sel("a[href*='activeSeasonNumber=']")) {
        let abs = net::absolute_url(&attr(&a, "href"), base_url);
        if abs.is_empty() {
            continue;
        }
        if let Some(cap) = RE_SEASON_NUM.captures(&abs) {
            if let Ok(season) = cap[1].parse::<u32>() {
                if season >= 1 {
                    by_season.entry(season).or_insert(abs);
                }
            }
        }
    }
    let mut seasons: Vec<(u32, String)> = by_season.into_iter().collect();
    seasons.sort_by_key(|(s, _)| *s);
    seasons
}

fn parse_max_page(html: &str) -> u32 {
    let d = doc(html);
    let mut max_page = 1u32;
    for a in d.select(&sel("a[href*='page=']")) {
        let href = net::decode_entities(&attr(&a, "href"));
        if let Some(cap) = RE_PAGE_NUM.captures(&href) {
            if let Ok(p) = cap[1].parse::<u32>() {
                if p > max_page {
                    max_page = p.min(MAX_PAGES_PER_SEASON);
                }
            }
        }
    }
    max_page
}

fn with_page_param(base_url: &str, page: u32) -> String {
    if let Ok(mut parsed) = Url::parse(base_url) {
        let pairs: Vec<(String, String)> = parsed
            .query_pairs()
            .filter(|(k, _)| !k.eq_ignore_ascii_case("page"))
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
        parsed.query_pairs_mut().clear();
        for (k, v) in pairs {
            parsed.query_pairs_mut().append_pair(&k, &v);
        }
        parsed
            .query_pairs_mut()
            .append_pair("page", &page.to_string());
        return parsed.into();
    }
    if base_url.contains('?') {
        format!("{base_url}&page={page}")
    } else {
        format!("{base_url}?page={page}")
    }
}

fn parse_episode_cards(html: &str) -> Vec<(String, String)> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut cards: Vec<_> = d
        .select(&sel("section.listing-holder .item a.story-card.video-card"))
        .collect();
    if cards.is_empty() {
        cards = d.select(&sel("a.story-card.video-card")).collect();
    }
    for a in cards {
        let href = net::absolute_url(&attr(&a, "href"), BASE);
        if href.is_empty() || !href.contains("/bolumler/") {
            continue;
        }
        let title = first(&a, "h3.title, .caption .title")
            .map(|n| collapse_ws(&text_of(&n)))
            .filter(|s| !s.is_empty())
            .or_else(|| {
                first(&a, "img")
                    .map(|img| collapse_ws(&attr(&img, "alt")))
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or_else(|| collapse_ws(&text_of(&a)));
        if title.is_empty() {
            continue;
        }
        out.push((href, title));
    }
    out
}

fn extract_episode_number(title: &str, url: &str) -> Option<u32> {
    if let Some(cap) = RE_EP_TITLE.captures(title) {
        if let Ok(n) = cap[1].parse::<u32>() {
            if n >= 1 {
                return Some(n);
            }
        }
    }
    let lower = title.to_lowercase();
    if lower.contains("ilk bölüm") || lower.contains("ilk bolum") || lower.contains("i̇lk bölüm")
    {
        return Some(1);
    }
    if let Some(cap) = RE_EP_URL.captures(url) {
        if let Ok(n) = cap[1].parse::<u32>() {
            if n >= 1 {
                return Some(n);
            }
        }
    }
    None
}

fn build_season_episodes(season: u32, pages: Vec<Vec<(String, String)>>) -> Vec<EpisodeItem> {
    // Kanal D lists episodes newest-first (`StartDate desc,EpisodeNumber desc`).
    // Flatten pages 1..=max_page in order, then reverse so episodes run oldest-first.
    let mut ordered: Vec<(String, String)> = pages.into_iter().flatten().collect();
    ordered.reverse();

    let mut seen_urls = HashSet::new();
    let mut used_nums = HashSet::new();
    let mut next_fallback = 1u32;
    let mut episodes = Vec::new();

    for (url, title) in ordered {
        if !seen_urls.insert(url.to_ascii_lowercase()) {
            continue;
        }
        let parsed = extract_episode_number(&title, &url);
        let ep_num = match parsed {
            Some(n) if n >= 1 && used_nums.insert(n) => {
                next_fallback = next_fallback.max(n + 1);
                n
            }
            _ => {
                while !used_nums.insert(next_fallback) {
                    next_fallback += 1;
                }
                let n = next_fallback;
                next_fallback += 1;
                n
            }
        };
        episodes.push(EpisodeItem {
            title,
            url,
            season,
            episode: ep_num,
        });
    }
    episodes
}

fn parse_stream_url(html: &str) -> Option<String> {
    let raw = RE_CONTENT_URL
        .captures(html)
        .map(|c| c[1].replace("\\/", "/"))?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let cdn_base = RE_MEDIA_CDN
        .captures(html)
        .map(|c| c[1].replace("\\/", "/"))
        .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
        .unwrap_or_else(|| VOD_CDN.to_string());
    let resolved = net::absolute_url(trimmed, &cdn_base);
    if resolved.starts_with("http://") || resolved.starts_with("https://") {
        Some(resolved)
    } else {
        None
    }
}

async fn fetch_season_all_pages(season: u32, first_url: String) -> Vec<EpisodeItem> {
    let Some(first_html) = net::get_html(&first_url, Some(BASE)).await else {
        return Vec::new();
    };
    fetch_remaining_season_pages(season, &first_url, &first_html).await
}

async fn fetch_remaining_season_pages(
    season: u32,
    base_season_url: &str,
    first_html: &str,
) -> Vec<EpisodeItem> {
    let page1 = parse_episode_cards(first_html);
    let max_page = parse_max_page(first_html);
    let mut pages = vec![page1];

    if max_page > 1 {
        let extra_urls: Vec<(u32, String)> = (2..=max_page)
            .map(|p| (p, with_page_param(base_season_url, p)))
            .collect();
        let mut fetched: Vec<(u32, Vec<(String, String)>)> = stream::iter(extra_urls)
            .map(|(p, url)| async move {
                let cards = net::get_html(&url, Some(BASE))
                    .await
                    .map(|h| parse_episode_cards(&h))
                    .unwrap_or_default();
                (p, cards)
            })
            .buffer_unordered(FETCH_CONCURRENCY)
            .collect()
            .await;
        fetched.sort_by_key(|(p, _)| *p);
        pages.extend(fetched.into_iter().map(|(_, cards)| cards));
    }

    build_season_episodes(season, pages)
}

#[async_trait::async_trait]
impl MediaProvider for KanaldProvider {
    fn id(&self) -> &'static str {
        "kanald"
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
        let url = format!("{BASE}/arama?q={}", enc(query.trim()));
        match net::get_html(&url, Some(BASE)).await {
            Some(html) => parse_search(&html),
            None => Vec::new(),
        }
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let u_main = format!("{BASE}/diziler");
        let u_arch1 = format!("{BASE}/diziler/arsiv?page=1");
        let u_arch2 = format!("{BASE}/diziler/arsiv?page=2");
        let (main, archive1, archive2) = tokio::join!(
            net::get_html(&u_main, Some(BASE)),
            net::get_html(&u_arch1, Some(BASE)),
            net::get_html(&u_arch2, Some(BASE)),
        );
        let pages: Vec<&str> = [main.as_deref(), archive1.as_deref(), archive2.as_deref()]
            .into_iter()
            .flatten()
            .collect();
        parse_popular_pages(&pages)
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let series_url = series_root_from_any_url(url)?;
        let episodes_url = format!("{series_url}/bolumler");
        let (detail_html, bolumler_html) = tokio::join!(
            net::get_html(&series_url, Some(BASE)),
            net::get_html(&episodes_url, Some(BASE)),
        );

        let mut item = parse_series_meta(&detail_html?, &series_url)?;
        if let Some(b_html) = bolumler_html {
            let seasons = parse_season_links(&b_html, &episodes_url);
            let mut episodes = if seasons.is_empty() {
                fetch_remaining_season_pages(1, &episodes_url, &b_html).await
            } else {
                stream::iter(seasons)
                    .map(|(s, s_url)| fetch_season_all_pages(s, s_url))
                    .buffer_unordered(FETCH_CONCURRENCY)
                    .collect::<Vec<_>>()
                    .await
                    .into_iter()
                    .flatten()
                    .collect()
            };
            episodes.sort_by_key(|e| (e.season, e.episode));
            item.episodes = episodes;
        }
        Some(item)
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut html = net::get_html(url, Some(BASE)).await?;
        if parse_stream_url(&html).is_none() && !url.contains("/bolumler/") {
            let series_url = series_root_from_any_url(url)?;
            let bolumler_url = format!("{series_url}/bolumler");
            let b_html = net::get_html(&bolumler_url, Some(BASE)).await?;
            let (first_ep, _) = parse_episode_cards(&b_html).into_iter().next()?;
            html = net::get_html(&first_ep, Some(&bolumler_url)).await?;
        }
        let stream_url = parse_stream_url(&html)?;
        build_result(vec![StreamVariant {
            label: NAME.into(),
            stream_url: stream_url.clone(),
            referer: format!("{BASE}/"),
            quality: "HLS".into(),
            is_hls: guess_is_hls(&stream_url),
            subtitles: Vec::new(),
        }])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn popular_parses_and_dedupes_poster_cards() {
        let diziler = r#"
        <html><body>
            <a href="/uzak-sehir" class="poster-card">
                <figure><div class="img-wrap">
                    <noscript><img src="https://image.kanald.com.tr/i/kanald/100/264x365/uzak.jpg" alt="Uzak &#x15E;ehir" /></noscript>
                    <img class="lazy-common" data-lowsrc="https://image.kanald.com.tr/low.jpg" data-src="https://image.kanald.com.tr/i/kanald/100/264x365/uzak.jpg" alt="Uzak &#x15E;ehir">
                </div></figure>
            </a>
            <a href="/diziler/arsiv" class="poster-card">
                <img src="https://image.kanald.com.tr/ignore.jpg" alt="Arşiv">
            </a>
        </body></html>
        "#;
        let arsiv = r#"
        <html><body>
            <a href="/uzak-sehir/" class="poster-card">
                <img data-src="https://image.kanald.com.tr/uzak-dup.jpg" alt="Uzak Şehir">
            </a>
            <a href="/askimemnu" class="poster-card">
                <noscript><img src="https://image.kanald.com.tr/askimemnu.jpg" alt="A&#x15F;k-&#x131; Memnu" /></noscript>
            </a>
        </body></html>
        "#;

        let items = parse_popular_pages(&[diziler, arsiv]);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].title, "Uzak Şehir");
        assert_eq!(items[0].url, "https://www.kanald.com.tr/uzak-sehir");
        assert_eq!(
            items[0].poster,
            "https://image.kanald.com.tr/i/kanald/100/264x365/uzak.jpg"
        );
        assert_eq!(items[0].media_type, MediaType::Series);
        assert_eq!(items[1].title, "Aşk-ı Memnu");
        assert_eq!(items[1].url, "https://www.kanald.com.tr/askimemnu");
    }

    #[test]
    fn search_filters_non_series_paths() {
        let html = r#"
        <html><body>
            <section class="listing-holder type-default-design">
                <div class="item">
                    <a href="/sinemalar/cok-uzak-fazla-yakin" class="wide-card">
                        <img data-src="https://image.kanald.com.tr/movie.jpg" alt="Çok Uzak Fazla Yakın">
                    </a>
                </div>
                <div class="item">
                    <a href="/d-shorts-diziler/ask-i-memnu" class="wide-card">
                        <img data-src="https://image.kanald.com.tr/short.jpg" alt="Aşk-ı Memnu Shorts">
                    </a>
                </div>
                <div class="item">
                    <a href="/uzak-sehir" class="wide-card">
                        <img data-src="https://image.kanald.com.tr/uzak-wide.jpg" alt="Uzak &#x15E;ehir">
                    </a>
                </div>
                <div class="item">
                    <a href="/arka-sokaklar" class="wide-card">
                        <noscript><img src="https://image.kanald.com.tr/as-wide.jpg" alt="Arka Sokaklar" /></noscript>
                    </a>
                </div>
            </section>
        </body></html>
        "#;

        let items = parse_search(html);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].title, "Uzak Şehir");
        assert_eq!(items[0].url, "https://www.kanald.com.tr/uzak-sehir");
        assert_eq!(items[1].title, "Arka Sokaklar");
        assert_eq!(items[1].url, "https://www.kanald.com.tr/arka-sokaklar");
    }

    #[test]
    fn details_seasons_pagination_and_episode_numbers() {
        let detail_html = r#"
        <html>
        <head>
            <meta name="description" content="Alya Albora&#x2019;n&#x131;n hikayesi." />
            <meta property="og:image" content="https://image.kanald.com.tr/i/kanald/100/1200x630/uzak.jpg" />
        </head>
        <body>
            <h1 class="program-title">Uzak &#x15E;ehir</h1>
        </body>
        </html>
        "#;
        let meta = parse_series_meta(detail_html, "https://www.kanald.com.tr/uzak-sehir").unwrap();
        assert_eq!(meta.title, "Uzak Şehir");
        assert_eq!(
            meta.poster,
            "https://image.kanald.com.tr/i/kanald/100/1200x630/uzak.jpg"
        );
        assert_eq!(
            meta.description.as_deref(),
            Some("Alya Albora’nın hikayesi.")
        );

        let bolumler_html = r#"
        <html><body>
            <a href="/uzak-sehir/bolumler?activeSeasonNumber=2&amp;seasonCount=2">2. Sezon</a>
            <a href="/uzak-sehir/bolumler?activeSeasonNumber=1&amp;seasonCount=2">1. Sezon</a>
        </body></html>
        "#;
        let seasons = parse_season_links(
            bolumler_html,
            "https://www.kanald.com.tr/uzak-sehir/bolumler",
        );
        assert_eq!(
            seasons,
            vec![
                (
                    1,
                    "https://www.kanald.com.tr/uzak-sehir/bolumler?activeSeasonNumber=1&seasonCount=2"
                        .to_string()
                ),
                (
                    2,
                    "https://www.kanald.com.tr/uzak-sehir/bolumler?activeSeasonNumber=2&seasonCount=2"
                        .to_string()
                ),
            ]
        );

        let s1_page1 = r#"
        <html><body>
            <a href="?page=1&amp;orderby=StartDate desc&amp;activeSeasonNumber=1">1</a>
            <a href="?page=2&amp;orderby=StartDate desc&amp;activeSeasonNumber=1">2</a>
            <section class="listing-holder">
                <div class="item">
                    <a href="/uzak-sehir/bolumler/uzak-sehir-28-bolum-sezon-finali" class="story-card video-card mobile-horizontal">
                        <figcaption class="subcard"><div class="caption"><h3 class="title">Uzak &#x15E;ehir 28. B&#xF6;l&#xFC;m - Sezon Finali</h3></div></figcaption>
                    </a>
                </div>
                <div class="item">
                    <a href="/uzak-sehir/bolumler/uzak-sehir-27-bolum" class="story-card video-card">
                        <figcaption class="subcard"><div class="caption"><h3 class="title">Uzak &#x15E;ehir 27. B&#xF6;l&#xFC;m</h3></div></figcaption>
                    </a>
                </div>
            </section>
        </body></html>
        "#;
        let s1_page2 = r#"
        <html><body>
            <section class="listing-holder">
                <div class="item">
                    <a href="/uzak-sehir/bolumler/uzak-sehir-2-bolum" class="story-card video-card">
                        <figcaption class="subcard"><div class="caption"><h3 class="title">Uzak &#x15E;ehir 2. B&#xF6;l&#xFC;m</h3></div></figcaption>
                    </a>
                </div>
                <div class="item">
                    <a href="/uzak-sehir/bolumler/uzak-sehir-ilk-bolum" class="story-card video-card">
                        <figcaption class="subcard"><div class="caption"><h3 class="title">Uzak &#x15E;ehir &#x130;lk B&#xF6;l&#xFC;m</h3></div></figcaption>
                    </a>
                </div>
            </section>
        </body></html>
        "#;

        assert_eq!(parse_max_page(s1_page1), 2);
        assert_eq!(
            with_page_param(
                "https://www.kanald.com.tr/uzak-sehir/bolumler?activeSeasonNumber=1&seasonCount=2",
                2
            ),
            "https://www.kanald.com.tr/uzak-sehir/bolumler?activeSeasonNumber=1&seasonCount=2&page=2"
        );

        let eps = build_season_episodes(
            1,
            vec![parse_episode_cards(s1_page1), parse_episode_cards(s1_page2)],
        );
        assert_eq!(eps.len(), 4);
        assert_eq!((eps[0].season, eps[0].episode), (1, 1));
        assert_eq!(eps[0].title, "Uzak Şehir İlk Bölüm");
        assert_eq!((eps[1].season, eps[1].episode), (1, 2));
        assert_eq!((eps[2].season, eps[2].episode), (1, 27));
        assert_eq!((eps[3].season, eps[3].episode), (1, 28));
    }

    #[test]
    fn stream_extraction_handles_absolute_and_archive_relative_urls() {
        let modern_ep = r#"
        <script type="application/ld+json">
        {
            "@type": "VideoObject",
            "contentUrl": "https://kanaldvod.duhnet.tv/hls/m/Aa/uzaksehir_bolum_75/uzaksehir_bolum_75.smil/playlist.m3u8"
        }
        </script>
        "#;
        assert_eq!(
            parse_stream_url(modern_ep).as_deref(),
            Some("https://kanaldvod.duhnet.tv/hls/m/Aa/uzaksehir_bolum_75/uzaksehir_bolum_75.smil/playlist.m3u8")
        );

        let archive_ep = r#"
        <script>
        globals.Configuration = {
            MediaCdnDomainUrl: "https://kanaldvod.duhnet.tv",
            BaseUrl: "https://image.kanald.com.tr/i/kanald"
        };
        </script>
        <script type="application/ld+json">
        {
            "@type": "VideoObject",
            "contentUrl": "S1/HLS_VOD/9316_822/index.m3u8"
        }
        </script>
        "#;
        assert_eq!(
            parse_stream_url(archive_ep).as_deref(),
            Some("https://kanaldvod.duhnet.tv/S1/HLS_VOD/9316_822/index.m3u8")
        );

        assert!(parse_stream_url("<html><body>no video</body></html>").is_none());
    }

    #[tokio::test]
    #[ignore = "canlı Kanal D sitesi üzerinden doğrulama"]
    async fn live_kanald_search_details_and_stream() {
        let popular = KanaldProvider.get_popular().await;
        assert!(!popular.is_empty(), "popüler dizi listesi boş");

        let found = KanaldProvider.search("uzak şehir").await;
        let first = found
            .iter()
            .find(|i| i.url.ends_with("/uzak-sehir"))
            .or_else(|| found.first())
            .expect("arama sonucu boş")
            .clone();

        let details = KanaldProvider
            .get_details(&first.url)
            .await
            .expect("dizi ayrıntısı yok");
        assert!(!details.episodes.is_empty(), "bölüm listesi boş");

        let ep = details.episodes.last().expect("son bölüm yok");
        let stream = KanaldProvider
            .extract_stream(&ep.url)
            .await
            .expect("akış çıkarılamadı");
        assert!(stream.is_hls);
        assert!(stream.stream_url.contains(".m3u8"));
        assert_eq!(stream.referer, "https://www.kanald.com.tr/");

        // kanaldvod.duhnet.tv bağlantısı ara sıra zaman aşımına uğruyor; üç kez denenir.
        let mut resp = None;
        for _ in 0..3 {
            let req = net::client()
                .get(&stream.stream_url)
                .header(reqwest::header::REFERER, &stream.referer);
            if let Ok(r) = req.send().await {
                resp = Some(r);
                break;
            }
        }
        let resp = resp.expect("HLS isteği başarısız");
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        let playlist = resp.text().await.expect("HLS gövdesi okunamadı");
        assert!(playlist.trim_start().starts_with("#EXTM3U"));
        println!(
            "popüler: {}, bulunan: {} ({} bölüm) -> {}",
            popular.len(),
            details.title,
            details.episodes.len(),
            stream.stream_url
        );
    }
}
