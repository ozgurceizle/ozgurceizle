//! Anizm (anizm.com.tr): Türkçe altyazılı anime.
//!
//! - Popüler: ana sayfa `#v3-popular-rail` / `#v3-added-rail` ve `/arama?sirala=rating_desc`.
//! - Arama: `/arama?q=<sorgu>` (`article.v3-catalog-card`).
//! - Ayrıntı ve bölümler: `/<slug>` (`.v3-anime-episode-grid a`).
//! - Oynatma: bölüm sayfasındaki `[data-v3-translator]` düğmeleri
//!   `/bolum/<id>/cevirmen/<çevirmen>` JSON uçlarını verir; dönen her video kimliği
//!   `/player/<vid>` üzerinden hedef oynatıcıya 302 yönlendirir:
//!   - `pl.puffytr.tr` (Beta Player): sayfadaki `masterUrl` (`master.txt`, HLS; parçalar
//!     `.xml`/`.json` uzantılı MPEG-TS). `nativeMasterUrl` alt listeleri 403 döner.
//!   - `anizmplayer.com` (Aincrad): FirePlayer `getVideo` yanıtındaki `videoSource` HLS.
//!   - Diğer sunucular (Sibnet, Vidmoly, Ok.ru, Voe, UQload…): `net::resolve_embed`.

use std::collections::{HashMap, HashSet};

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use reqwest::header::{LOCATION, REFERER};
use scraper::ElementRef;
use serde_json::Value;
use url::Url;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;
use crate::net::ProviderRequest;

const BASE: &str = "https://anizm.com.tr";
const NAME: &str = "Anizm";
const MAX_TRANSLATORS: usize = 6;
const MAX_CANDIDATES: usize = 6;
const MAX_PER_HOST: usize = 3;

static YEAR_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b((?:19|20)\d{2})\b").unwrap());
static RATING_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(\d+(?:\.\d+)?)").unwrap());
static ANIZMPLAYER_HASH_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(?:/video/|[?&]data=)([a-f0-9]{24,40})").unwrap());
static PUFFY_NATIVE_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"nativeMasterUrl\s*=\s*["']([^"']+)["']"#).unwrap());
static PUFFY_MASTER_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"masterUrl\s*=\s*["']([^"']+)["']"#).unwrap());
static EP_TITLE_NUM_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(\d+)\s*\.\s*B").unwrap());
static META_REFRESH_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?i)http-equiv\s*=\s*["']?refresh["']?[^>]*url\s*=\s*['"]?([^'"\s>]+)"#).unwrap()
});

pub struct AnizmProvider;

fn poster_of(img: Option<ElementRef<'_>>, base: &str) -> String {
    let Some(el) = img else {
        return String::new();
    };
    let deferred = attr(&el, "data-v3-deferred-src");
    if !deferred.is_empty() && !deferred.to_ascii_lowercase().starts_with("data:") {
        let abs = net::absolute_url(&deferred, base);
        if !abs.is_empty() {
            return abs;
        }
    }
    net::get_image_src(&el, base)
}

fn parse_rating(raw: &str) -> Option<String> {
    let m = RATING_RE.captures(raw)?;
    let score: f64 = m[1].parse().ok()?;
    if score > 0.0 && score <= 10.0 {
        Some(format!("{score:.1}"))
    } else {
        None
    }
}

fn parse_year(raw: &str) -> Option<String> {
    YEAR_RE.captures(raw).map(|c| c[1].to_string())
}

fn strip_izle(raw: &str) -> String {
    let trimmed = raw.trim();
    for suffix in [" izle", " İzle", " IZLE", " İZLE"] {
        if let Some(stripped) = trimmed.strip_suffix(suffix) {
            return stripped.trim().to_string();
        }
    }
    trimmed.to_string()
}

fn parse_copy_meta(raw: &str, title: &str) -> (Option<String>, Option<String>) {
    let mut original = None;
    let mut year = None;
    for part in raw.split('·').map(str::trim).filter(|s| !s.is_empty()) {
        if year.is_none() && part.len() == 4 && part.chars().all(|c| c.is_ascii_digit()) {
            year = Some(part.to_string());
        } else if original.is_none() && !part.eq_ignore_ascii_case(title) {
            original = Some(part.to_string());
        }
    }
    (original, year)
}

/// `/arama` katalog ve arama sonuç kartları (`article.v3-catalog-card`).
fn parse_catalog(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for card in d.select(&sel("article.v3-catalog-card")) {
        let link = first(&card, "a.v3-catalog-poster[href]")
            .or_else(|| first(&card, ".v3-catalog-card-copy h2 a[href]"));
        let Some(link) = link else { continue };
        let url = net::absolute_url(&attr(&link, "href"), BASE);
        if url.is_empty() || !seen.insert(url.to_ascii_lowercase()) {
            continue;
        }

        let title = first(&card, ".v3-catalog-card-copy h2 a")
            .or_else(|| first(&card, ".v3-catalog-preview h3"))
            .map(|e| text_of(&e))
            .unwrap_or_default();
        if title.is_empty() {
            continue;
        }

        let poster = poster_of(first(&card, "a.v3-catalog-poster img"), BASE);
        let rating = first(&card, ".v3-catalog-score").and_then(|e| parse_rating(&text_of(&e)));
        let description = first(&card, ".v3-catalog-preview p")
            .map(|e| text_of(&e))
            .filter(|s| !s.is_empty());

        let (original_title, mut year) = first(&card, ".v3-catalog-card-copy p")
            .map(|e| parse_copy_meta(&text_of(&e), &title))
            .unwrap_or((None, None));
        if year.is_none() {
            year = card
                .select(&sel(".v3-catalog-preview-meta span"))
                .find_map(|s| parse_year(&text_of(&s)));
        }

        out.push(MediaItem {
            title,
            original_title,
            url,
            poster,
            year,
            rating,
            description,
            media_type: MediaType::Series,
            provider_name: NAME.into(),
            ..Default::default()
        });
    }
    out
}

/// Ana sayfadaki `#v3-popular-rail` ve `#v3-added-rail` afiş kartları.
fn parse_home(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    let selectors = [
        "#v3-popular-rail article.v3-series-card",
        "#v3-added-rail article.v3-series-card",
    ];
    let mut matched_rail = false;
    for css in selectors {
        for card in d.select(&sel(css)) {
            matched_rail = true;
            push_series_card(&card, &mut out, &mut seen);
        }
    }
    if !matched_rail {
        for card in d.select(&sel("article.v3-series-card")) {
            push_series_card(&card, &mut out, &mut seen);
        }
    }
    out
}

fn push_series_card(card: &ElementRef<'_>, out: &mut Vec<MediaItem>, seen: &mut HashSet<String>) {
    let Some(link) = first(card, "a[href]") else {
        return;
    };
    let url = net::absolute_url(&attr(&link, "href"), BASE);
    if url.is_empty() || !seen.insert(url.to_ascii_lowercase()) {
        return;
    }

    let img = first(card, ".v3-poster-frame img").or_else(|| first(card, "img"));
    let title = first(card, ".v3-card-copy h3")
        .map(|e| text_of(&e))
        .filter(|s| !s.is_empty())
        .or_else(|| {
            img.map(|i| {
                let alt = attr(&i, "alt");
                alt.strip_suffix(" posteri")
                    .unwrap_or(&alt)
                    .trim()
                    .to_string()
            })
        })
        .unwrap_or_default();
    if title.is_empty() {
        return;
    }

    let poster = poster_of(img, BASE);
    let rating = first(card, ".v3-card-rating").and_then(|e| parse_rating(&text_of(&e)));

    out.push(MediaItem {
        title,
        url,
        poster,
        rating,
        media_type: MediaType::Series,
        provider_name: NAME.into(),
        ..Default::default()
    });
}

fn parse_details(html: &str, url: &str) -> Option<MediaItem> {
    let d = doc(html);
    let romaji = doc_first(&d, ".v3-anime-detail-copy h1")
        .or_else(|| doc_first(&d, "h1"))
        .map(|h| strip_izle(&text_of(&h)))
        .filter(|s| !s.is_empty())?;

    let mut english: Option<String> = None;
    for row in d.select(&sel(".v3-anime-facts > div")) {
        let label = first(&row, "span").map(|e| text_of(&e)).unwrap_or_default();
        if label.to_lowercase().contains("ngilizce") {
            let val = first(&row, "strong")
                .map(|e| text_of(&e))
                .unwrap_or_default();
            if !val.is_empty() {
                english = Some(val);
                break;
            }
        }
    }

    let (title, original_title) = match english {
        Some(en) if !en.eq_ignore_ascii_case(&romaji) => (en, Some(romaji)),
        _ => (romaji, None),
    };

    let mut poster = poster_of(doc_first(&d, ".v3-anime-detail-cover img"), BASE);
    if poster.is_empty() {
        if let Some(og) = doc_first(&d, "meta[property='og:image']") {
            poster = net::absolute_url(&attr(&og, "content"), BASE);
        }
    }

    let year = d
        .select(&sel(".v3-anime-detail-meta span"))
        .find_map(|s| parse_year(&text_of(&s)));

    let rating =
        doc_first(&d, ".v3-anime-rating-card strong").and_then(|e| parse_rating(&text_of(&e)));

    let description = doc_first(&d, "#v3-anime-summary-content")
        .map(|e| text_of(&e))
        .filter(|s| !s.is_empty())
        .or_else(|| {
            doc_first(&d, "meta[name='description']")
                .map(|m| attr(&m, "content"))
                .filter(|s| !s.is_empty())
        });

    let mut episodes = Vec::new();
    let mut seen_urls = HashSet::new();
    let mut next_fallback = 1u32;

    for a in d.select(&sel(".v3-anime-episode-grid a[href]")) {
        let ep_url = net::absolute_url(&attr(&a, "href"), BASE);
        if ep_url.is_empty() || !seen_urls.insert(ep_url.to_ascii_lowercase()) {
            continue;
        }

        let raw_num = attr(&a, "data-episode-number");
        let parsed_num = if !raw_num.is_empty() {
            raw_num.parse::<u32>().ok()
        } else {
            first(&a, ".v3-anime-episode-number").and_then(|e| text_of(&e).parse::<u32>().ok())
        };

        // `data-episode-number` bazı dizilerde kayar (One Piece: 957 ↔ "956. Bölüm");
        // başlıktaki numara adresle de uyuşuyorsa o geçerlidir.
        let title_num = EP_TITLE_NUM_RE
            .captures(&attr(&a, "data-episode-title"))
            .and_then(|c| c[1].parse::<u32>().ok())
            .filter(|n| *n >= 1 && ep_url.contains(&format!("-{n}-bolum")));
        let parsed_num = title_num.or(parsed_num);

        let episode = match parsed_num {
            Some(n) if n >= 1 => {
                next_fallback = next_fallback.max(n + 1);
                n
            }
            _ => {
                let n = next_fallback;
                next_fallback += 1;
                n
            }
        };

        let ep_title = {
            let t = attr(&a, "data-episode-title");
            if !t.is_empty() {
                t
            } else {
                first(&a, "strong")
                    .map(|e| text_of(&e))
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| format!("{episode}. Bölüm"))
            }
        };

        episodes.push(EpisodeItem {
            title: ep_title,
            url: ep_url,
            season: 1,
            episode,
        });
    }
    episodes.sort_by_key(|e| (e.season, e.episode));

    Some(MediaItem {
        title,
        original_title,
        url: url.to_string(),
        poster,
        year,
        rating,
        description,
        media_type: MediaType::Series,
        provider_name: NAME.into(),
        episodes,
        ..Default::default()
    })
}

/// Bölüm sayfasındaki çevirmen kaynak uçları: `(data-sources URL, çevirmen adı)`.
fn parse_translators(html: &str) -> Vec<(String, String)> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for btn in d.select(&sel("[data-v3-translator][data-sources]")) {
        let src = net::absolute_url(&attr(&btn, "data-sources"), BASE);
        if src.is_empty() || !seen.insert(src.to_ascii_lowercase()) {
            continue;
        }
        let mut label = attr(&btn, "title");
        if label.is_empty() {
            let raw = text_of(&btn);
            label = raw
                .strip_prefix("TR ")
                .or_else(|| raw.strip_prefix("TR"))
                .unwrap_or(&raw)
                .trim()
                .to_string();
        }
        out.push((src, label));
    }
    out
}

/// `/bolum/<id>/cevirmen/<çevirmen>` JSON cevabı → `(video_id, host_name)`.
fn parse_translator_videos(json: &str) -> Vec<(u64, String)> {
    let Ok(v) = crate::net::parse_json(json) else {
        return Vec::new();
    };
    v["videos"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let id = item["id"].as_u64()?;
            let name = item["name"].as_str().unwrap_or("Kaynak").trim().to_string();
            Some((id, name))
        })
        .collect()
}

fn host_priority(name: &str) -> u8 {
    let l = name.to_ascii_lowercase();
    if l.contains("beta player") || l.contains("betaplayer") {
        0
    } else if l.contains("aincrad") {
        1
    } else if l.contains("sibnet")
        || l.contains("vidmoly")
        || l.contains("odnoklassniki")
        || l.contains("ok.ru")
        || l.contains("mailru")
        || l.contains("mail.ru")
    {
        2
    } else if l.contains("voe")
        || l.contains("uqload")
        || l.contains("lulustream")
        || l.contains("dood")
        || l.contains("hdvid")
        || l.contains("supervideo")
        || l.contains("byse")
        || l.contains("firestream")
        || l.contains("flyf")
        || l.contains("abyss")
        || l.contains("upbolt")
    {
        3
    } else if l.contains("gdrive") || l.contains("google") {
        9
    } else {
        5
    }
}

fn parse_puffy_master(html: &str, base_url: &str) -> Option<String> {
    let raw = PUFFY_MASTER_RE
        .captures(html)
        .or_else(|| PUFFY_NATIVE_RE.captures(html))
        .map(|c| c[1].to_string())?;
    let abs = net::absolute_url(&raw, base_url);
    (!abs.is_empty()).then_some(abs)
}

/// `anizmplayer.com` FirePlayer yanıtında `securedLink` 403 döner, `videoSource` (`master.txt`) 200 `#EXTM3U` döner.
fn parse_anizmplayer_response(json: &str, base_url: &str) -> Option<String> {
    let v: Value = crate::net::parse_json(json).ok()?;
    let raw = ["videoSource", "securedLink"]
        .into_iter()
        .find_map(|k| v[k].as_str().map(str::trim).filter(|s| !s.is_empty()))?;
    let abs = net::absolute_url(raw, base_url);
    (!abs.is_empty()).then_some(abs)
}

fn parse_meta_refresh(html: &str, base_url: &str) -> Option<String> {
    let raw = META_REFRESH_RE.captures(html)?.get(1)?.as_str().trim();
    let abs = net::absolute_url(raw, base_url);
    (!abs.is_empty()).then_some(abs)
}

fn format_source_label(host: &str, translator: &str) -> String {
    let host = host.trim();
    let translator = translator.trim();
    if translator.is_empty() {
        host.to_string()
    } else {
        let short: String = translator.chars().take(36).collect();
        format!("{host} · {short}")
    }
}

/// Sunucu önceliğine göre aday seçer; aynı sunucuda önce her çevirmenin ilk
/// videosu gelir ki tek çevirmenin kopyaları öteki fansubların yerini almasın.
fn pick_candidates(videos: Vec<(u64, String, String)>) -> Vec<(u64, String, String)> {
    let mut seen_ids = HashSet::new();
    let mut nth: HashMap<(String, String), usize> = HashMap::new();
    let mut indexed: Vec<(usize, usize, u64, String, String)> = videos
        .into_iter()
        .filter(|(id, _, _)| seen_ids.insert(*id))
        .enumerate()
        .map(|(i, (id, host, tr))| {
            let n = nth
                .entry((host.to_ascii_lowercase(), tr.clone()))
                .or_insert(0);
            *n += 1;
            (*n, i, id, host, tr)
        })
        .collect();
    indexed.sort_by_key(|(n, i, _, host, _)| (host_priority(host), *n, *i));

    let mut per_host: HashMap<String, usize> = HashMap::new();
    let mut chosen = Vec::new();
    for (_, _, id, host, tr) in indexed {
        let key = host.to_ascii_lowercase();
        let count = per_host.entry(key).or_insert(0);
        if *count >= MAX_PER_HOST {
            continue;
        }
        *count += 1;
        chosen.push((id, host, tr));
        if chosen.len() >= MAX_CANDIDATES {
            break;
        }
    }
    chosen
}

async fn resolve_player_redirect(video_id: u64, page_url: &str) -> Option<String> {
    let player_url = format!("{BASE}/player/{video_id}");
    let resp = net::NO_REDIRECT_CLIENT
        .get(&player_url)
        .header(REFERER, page_url)
        .send_site()
        .await
        .ok()?;
    if let Some(loc) = resp.headers().get(LOCATION).and_then(|v| v.to_str().ok()) {
        let abs = net::absolute_url(loc, &player_url);
        if !abs.is_empty() {
            return Some(abs);
        }
    }
    let body = resp.text().await.ok()?;
    parse_meta_refresh(&body, &player_url)
}

async fn resolve_puffy(embed_url: &str, label: &str) -> Option<StreamVariant> {
    let html = net::get_html(embed_url, Some(&format!("{BASE}/"))).await?;
    let stream_url = parse_puffy_master(&html, embed_url)?;
    Some(StreamVariant {
        label: label.to_string(),
        stream_url,
        referer: embed_url.to_string(),
        quality: "1080p HLS".into(),
        is_hls: true,
        subtitles: Vec::new(),
    })
}

async fn resolve_anizmplayer(embed_url: &str, label: &str) -> Option<StreamVariant> {
    let hash = ANIZMPLAYER_HASH_RE.captures(embed_url)?[1].to_string();
    let origin = Url::parse(embed_url).ok()?.origin().ascii_serialization();
    if origin == "null" {
        return None;
    }
    let api_url = format!("{origin}/player/index.php?data={hash}&do=getVideo");
    let referer_param = format!("{BASE}/");
    let form = [("hash", hash.as_str()), ("r", referer_param.as_str())];
    let json = net::post_form(&api_url, &form, Some(embed_url)).await?;
    let stream_url = parse_anizmplayer_response(&json, embed_url)?;
    let is_hls = guess_is_hls(&stream_url);
    Some(StreamVariant {
        label: label.to_string(),
        stream_url,
        referer: embed_url.to_string(),
        quality: "1080p HLS".into(),
        is_hls,
        subtitles: Vec::new(),
    })
}

async fn resolve_video_candidate(
    video_id: u64,
    host: String,
    translator: String,
    page_url: &str,
) -> Option<StreamVariant> {
    let embed_url = resolve_player_redirect(video_id, page_url).await?;
    if net::is_youtube_url(&embed_url) {
        return None;
    }
    let label = format_source_label(&host, &translator);
    let embed_host = Url::parse(&embed_url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_ascii_lowercase))
        .unwrap_or_default();

    if embed_host.ends_with("puffytr.tr") || embed_host.ends_with("puffytr.com") {
        return resolve_puffy(&embed_url, &label).await;
    }
    if embed_host.ends_with("anizmplayer.com") && ANIZMPLAYER_HASH_RE.is_match(&embed_url) {
        return resolve_anizmplayer(&embed_url, &label).await;
    }
    net::resolve_embed(&embed_url, &format!("{BASE}/"))
        .await
        .map(|r| variant_from(r, &label))
}

#[async_trait::async_trait]
impl MediaProvider for AnizmProvider {
    fn id(&self) -> &'static str {
        "anizm"
    }
    fn name(&self) -> &'static str {
        NAME
    }
    fn priority(&self) -> u8 {
        3
    }
    fn supports_series(&self) -> bool {
        true
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let q = query.trim();
        if q.is_empty() {
            return Vec::new();
        }
        let url = format!("{BASE}/arama?q={}", enc(q));
        match net::get_html(&url, Some(BASE)).await {
            Some(html) => parse_catalog(&html),
            None => Vec::new(),
        }
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let top_url = format!("{BASE}/arama?sirala=rating_desc");
        let (home_html, top_html) = tokio::join!(
            net::get_html(BASE, Some(BASE)),
            net::get_html(&top_url, Some(BASE)),
        );
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        if let Some(html) = home_html {
            for item in parse_home(&html) {
                if seen.insert(item.url.to_ascii_lowercase()) {
                    out.push(item);
                }
            }
        }
        if let Some(html) = top_html {
            for item in parse_catalog(&html) {
                if seen.insert(item.url.to_ascii_lowercase()) {
                    out.push(item);
                }
            }
        }
        out
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(BASE)).await?;
        parse_details(&html, url)
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut page_url = url.to_string();
        let mut html = net::get_html(&page_url, Some(BASE)).await?;
        let mut translators = parse_translators(&html);

        // Anime detay sayfası verildiyse ilk fragman-olmayan bölüme geç.
        if translators.is_empty() && !crate::matching::is_episode_url(url) {
            if let Some(details) = parse_details(&html, &page_url) {
                let target = details
                    .episodes
                    .iter()
                    .find(|e| {
                        !e.title.to_lowercase().contains("fragman")
                            && !e.url.to_lowercase().contains("fragman")
                    })
                    .or_else(|| details.episodes.first())
                    .map(|e| e.url.clone());
                if let Some(ep_url) = target {
                    page_url = ep_url;
                    html = net::get_html(&page_url, Some(BASE)).await?;
                    translators = parse_translators(&html);
                }
            }
        }
        if translators.is_empty() {
            return None;
        }

        let headers = [
            ("Accept", "application/json"),
            ("X-Requested-With", "XMLHttpRequest"),
        ];
        let page_ref = page_url.as_str();
        let tr_tasks =
            translators
                .into_iter()
                .take(MAX_TRANSLATORS)
                .map(|(src_url, tr_name)| async move {
                    let json = net::get_with_headers(&src_url, &headers, Some(page_ref)).await?;
                    Some(
                        parse_translator_videos(&json)
                            .into_iter()
                            .map(move |(id, host)| (id, host, tr_name.clone()))
                            .collect::<Vec<_>>(),
                    )
                });

        let all_videos: Vec<(u64, String, String)> = join_all(tr_tasks)
            .await
            .into_iter()
            .flatten()
            .flatten()
            .collect();
        let chosen = pick_candidates(all_videos);
        if chosen.is_empty() {
            return None;
        }

        let resolve_tasks = chosen
            .into_iter()
            .map(|(id, host, tr)| resolve_video_candidate(id, host, tr, page_ref));
        let variants: Vec<StreamVariant> = join_all(resolve_tasks)
            .await
            .into_iter()
            .flatten()
            .collect();
        build_result(variants)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::common::fixture_support::{assert_cards, assert_episodes};

    #[test]
    fn parses_catalog_cards() {
        let html = r#"
        <article class="v3-catalog-card">
            <a class="v3-catalog-poster" href="https://anizm.com.tr/sousou-no-frieren">
                <img src="https://cdn.anizm.net/storage/pcovers/18041.webp" alt="Frieren posteri">
                <span class="v3-catalog-score"><i></i>9.0</span>
            </a>
            <div class="v3-catalog-preview">
                <h3>Frieren: Beyond Journey’s End</h3>
                <div class="v3-catalog-preview-meta">
                    <span>Sousou no Frieren</span><span>2023</span><span>28 bölüm</span>
                </div>
                <p>Büyücü Frieren yolculuğa çıkar.</p>
            </div>
            <div class="v3-catalog-card-copy">
                <h2><a href="https://anizm.com.tr/sousou-no-frieren">Frieren: Beyond Journey’s End</a></h2>
                <p>Sousou no Frieren · 2023</p>
            </div>
        </article>
        <article class="v3-catalog-card">
            <a class="v3-catalog-poster" href="/gintama-the-final">
                <img src="https://cdn.anizm.net/storage/pcovers/17316.webp" alt="Gintama posteri">
                <span class="v3-catalog-score">9.0</span>
            </a>
            <div class="v3-catalog-preview">
                <h3>Gintama: THE FINAL</h3>
                <p>Final filmi.</p>
            </div>
            <div class="v3-catalog-card-copy">
                <h2><a href="/gintama-the-final">Gintama: THE FINAL</a></h2>
                <p>2021</p>
            </div>
        </article>
        <article class="v3-catalog-card">
            <a class="v3-catalog-poster" href="https://anizm.com.tr/sousou-no-frieren">
                <img src="https://cdn.anizm.net/storage/pcovers/18041.webp">
            </a>
            <div class="v3-catalog-card-copy">
                <h2><a href="https://anizm.com.tr/sousou-no-frieren">Duplicate</a></h2>
            </div>
        </article>
        "#;

        let items = parse_catalog(html);
        assert_cards(&items, 2);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].title, "Frieren: Beyond Journey’s End");
        assert_eq!(
            items[0].original_title.as_deref(),
            Some("Sousou no Frieren")
        );
        assert_eq!(items[0].year.as_deref(), Some("2023"));
        assert_eq!(items[0].rating.as_deref(), Some("9.0"));
        assert_eq!(
            items[0].description.as_deref(),
            Some("Büyücü Frieren yolculuğa çıkar.")
        );
        assert_eq!(items[1].url, "https://anizm.com.tr/gintama-the-final");
        assert_eq!(items[1].original_title, None);
        assert_eq!(items[1].year.as_deref(), Some("2021"));
    }

    #[test]
    fn parses_home_rails_and_deferred_posters() {
        let html = r#"
        <div id="v3-popular-rail">
            <article class="v3-series-card"><a href="https://anizm.com.tr/fool-night">
                <div class="v3-poster-frame">
                    <img data-v3-deferred-src="https://cdn.anizm.net/storage/pcovers/1.webp" alt="Fool Night posteri">
                    <span class="v3-card-rating"><i></i> 8.2</span>
                </div>
                <div class="v3-card-copy"><h3>Fool Night</h3></div>
            </a></article>
        </div>
        <div id="v3-added-rail">
            <article class="v3-series-card"><a href="https://anizm.com.tr/fool-night">
                <div class="v3-poster-frame"><img data-v3-deferred-src="https://cdn.anizm.net/storage/pcovers/1.webp"></div>
                <div class="v3-card-copy"><h3>Fool Night</h3></div>
            </a></article>
            <article class="v3-series-card"><a href="/huo-wang">
                <div class="v3-poster-frame">
                    <img data-v3-deferred-src="https://cdn.anizm.net/storage/pcovers/2.webp" alt="Huo Wang posteri">
                    <span class="v3-card-rating">7.5</span>
                </div>
                <div class="v3-card-copy"><h3>Huo Wang</h3></div>
            </a></article>
        </div>
        "#;

        let items = parse_home(html);
        assert_cards(&items, 2);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].title, "Fool Night");
        assert_eq!(
            items[0].poster,
            "https://cdn.anizm.net/storage/pcovers/1.webp"
        );
        assert_eq!(items[0].rating.as_deref(), Some("8.2"));
        assert_eq!(items[1].url, "https://anizm.com.tr/huo-wang");
    }

    #[test]
    fn parses_details_with_and_without_data_episode_number() {
        let series_html = r#"
        <div class="v3-anime-detail-cover">
            <img src="https://cdn.anizm.net/storage/pcovers/18041l.webp">
        </div>
        <div class="v3-anime-detail-copy">
            <h1>Sousou no Frieren izle</h1>
            <div class="v3-anime-detail-meta"><span>2023</span><span>28 yayınlanmış bölüm</span></div>
            <p id="v3-anime-summary-content">Elf büyücü Frieren.</p>
        </div>
        <article class="v3-anime-rating-card"><strong>9.0<small>/10</small></strong></article>
        <div class="v3-anime-facts">
            <div><span>İngilizce adı</span><strong>Frieren: Beyond Journey’s End</strong></div>
        </div>
        <div class="v3-anime-episode-grid">
            <a href="https://anizm.com.tr/sousou-no-frieren-2-bolum-izle" data-episode-number="2" data-episode-title="2. Bölüm">
                <span class="v3-anime-episode-number">2</span><span><strong>2. Bölüm</strong></span>
            </a>
            <a href="https://anizm.com.tr/sousou-no-frieren-1-bolum-izle" data-episode-number="1" data-episode-title="1. Bölüm">
                <span class="v3-anime-episode-number">1</span><span><strong>1. Bölüm</strong></span>
            </a>
        </div>
        "#;

        let d = parse_details(series_html, "https://anizm.com.tr/sousou-no-frieren").unwrap();
        assert_eq!(d.title, "Frieren: Beyond Journey’s End");
        assert_eq!(d.original_title.as_deref(), Some("Sousou no Frieren"));
        assert_eq!(d.year.as_deref(), Some("2023"));
        assert_eq!(d.rating.as_deref(), Some("9.0"));
        assert_eq!(d.description.as_deref(), Some("Elf büyücü Frieren."));
        assert_episodes(&d.episodes);
        assert_eq!(d.episodes.len(), 2);
        assert_eq!(d.episodes[0].episode, 1);
        assert_eq!(d.episodes[1].episode, 2);

        let short_html = r#"
        <div class="v3-anime-detail-copy"><h1>Kimi no Na wa. izle</h1></div>
        <div class="v3-anime-episode-grid">
            <a href="https://anizm.com.tr/kimi-no-na-wa-movie-izle">
                <span class="v3-anime-episode-number">1</span>
                <span><strong>Kimi no Na wa Movie</strong></span>
            </a>
        </div>
        "#;
        let m = parse_details(short_html, "https://anizm.com.tr/kimi-no-na-wa").unwrap();
        assert_eq!(m.title, "Kimi no Na wa.");
        assert_episodes(&m.episodes);
        assert_eq!(m.episodes[0].title, "Kimi no Na wa Movie");
        assert_eq!(m.episodes[0].episode, 1);
    }

    #[test]
    fn parses_translators_videos_and_priorities() {
        let ep_html = r#"
        <button class="v3-translator-button" data-v3-translator
            data-sources="https://anizm.com.tr/bolum/73483/cevirmen/92417"
            title="Hoşumuza Giden Şeyler"><span>TR</span> Hoşumuza Giden Şeyler</button>
        <button class="v3-translator-button" data-v3-translator
            data-sources="/bolum/73483/cevirmen/113490"><span>TR</span> Hümat</button>
        "#;
        let trs = parse_translators(ep_html);
        assert_eq!(trs.len(), 2);
        assert_eq!(
            trs[0],
            (
                "https://anizm.com.tr/bolum/73483/cevirmen/92417".into(),
                "Hoşumuza Giden Şeyler".into()
            )
        );
        assert_eq!(
            trs[1],
            (
                "https://anizm.com.tr/bolum/73483/cevirmen/113490".into(),
                "Hümat".into()
            )
        );

        let json = r#"{"success":true,"videos":[
            {"id":1,"name":"GDrive"},
            {"id":2,"name":"Voe"},
            {"id":3,"name":"Aincrad (Reklamsız)"},
            {"id":4,"name":"Beta Player"},
            {"id":5,"name":"Sibnet"}
        ]}"#;
        let vids: Vec<(u64, String, String)> = parse_translator_videos(json)
            .into_iter()
            .map(|(id, host)| (id, host, "Hümat".into()))
            .collect();
        let chosen = pick_candidates(vids);
        assert_eq!(chosen[0].0, 4); // Beta Player
        assert_eq!(chosen[1].0, 3); // Aincrad
        assert_eq!(chosen[2].0, 5); // Sibnet
        assert_eq!(chosen[3].0, 2); // Voe
        assert_eq!(chosen[4].0, 1); // GDrive last

        // Aynı sunucuda çevirmenler sırayla; sunucu başına en çok üç aday.
        let multi: Vec<(u64, String, String)> = [
            (1, "Aincrad", "Holy"),
            (2, "Aincrad", "Holy"),
            (3, "Sibnet", "Holy"),
            (4, "Aincrad", "Neko"),
            (5, "Beta Player", "Hümat"),
            (6, "Aincrad", "Hümat"),
        ]
        .into_iter()
        .map(|(id, h, t)| (id, h.to_string(), t.to_string()))
        .collect();
        let ids: Vec<u64> = pick_candidates(multi).into_iter().map(|c| c.0).collect();
        assert_eq!(ids, [5, 1, 4, 6, 3]);
    }

    #[test]
    fn episode_number_follows_title_when_attribute_drifts() {
        let html = r#"<h1>One Piece</h1><div class="v3-anime-episode-grid">
            <a href="https://anizm.com.tr/one-piece-955-bolum-izle" data-episode-number="955" data-episode-title="955. Bölüm"></a>
            <a href="https://anizm.com.tr/one-piece-956-bolum-izle" data-episode-number="957" data-episode-title="956. Bölüm"></a>
            <a href="https://anizm.com.tr/one-piece-215-216-bolum-izle" data-episode-number="215" data-episode-title="215-216. Bölüm"></a>
            <a href="https://anizm.com.tr/one-piece-ozel-izle" data-episode-number="3" data-episode-title="Özel"></a>
        </div>"#;
        let d = parse_details(html, "https://anizm.com.tr/one-piece").unwrap();
        let nums: Vec<u32> = d.episodes.iter().map(|e| e.episode).collect();
        assert_eq!(nums, [3, 215, 955, 956]);
    }

    #[test]
    fn parses_puffy_anizmplayer_and_meta_refresh() {
        let puffy_html = r#"
            const masterUrl = "/stream/abc123/master.txt";
            const nativeMasterUrl = "/stream/abc123/native.m3u8";
        "#;
        assert_eq!(
            parse_puffy_master(puffy_html, "https://pl.puffytr.tr/watch/abc123").as_deref(),
            Some("https://pl.puffytr.tr/stream/abc123/master.txt")
        );

        let puffy_fallback = r#"const nativeMasterUrl = "/stream/abc123/native.m3u8";"#;
        assert_eq!(
            parse_puffy_master(puffy_fallback, "https://pl.puffytr.tr/watch/abc123").as_deref(),
            Some("https://pl.puffytr.tr/stream/abc123/native.m3u8")
        );

        let fp_json = r#"{
            "hls": true,
            "videoSource": "https://anizmplayer.com/cdn/hls/xyz/master.txt",
            "securedLink": "https://anizmplayer.com/cdn/hls/xyz/master.m3u8?md5=abc"
        }"#;
        assert_eq!(
            parse_anizmplayer_response(fp_json, "https://anizmplayer.com/video/123").as_deref(),
            Some("https://anizmplayer.com/cdn/hls/xyz/master.txt")
        );

        let refresh_html =
            r#"<meta http-equiv="refresh" content="0;url='https://pl.puffytr.tr/watch/ca7a'" />"#;
        assert_eq!(
            parse_meta_refresh(refresh_html, "https://anizm.com.tr/player/1").as_deref(),
            Some("https://pl.puffytr.tr/watch/ca7a")
        );
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_frieren_stream_is_playable() {
        let p = AnizmProvider;

        let popular = p.get_popular().await;
        assert_cards(&popular, 10);

        let found = p.search("frieren").await;
        assert_cards(&found, 1);
        let main = found
            .iter()
            .find(|i| i.url.ends_with("/sousou-no-frieren"))
            .unwrap_or(&found[0]);

        let details = p.get_details(&main.url).await.expect("ayrıntı yok");
        assert_episodes(&details.episodes);
        assert!(details.episodes.len() >= 20, "{}", details.episodes.len());

        let res = p
            .extract_stream(&details.episodes[0].url)
            .await
            .expect("akış yok");
        assert!(!res.sources.is_empty());
        println!("sources: {:#?}", res.sources);

        let resp = net::client()
            .get(&res.stream_url)
            .header(REFERER, &res.referer)
            .send_site()
            .await
            .expect("stream isteği başarısız");
        assert!(
            resp.status().is_success(),
            "stream HTTP {}: {}",
            resp.status(),
            res.stream_url
        );

        if res.is_hls {
            let master = resp.text().await.expect("playlist okunamadı");
            assert!(
                master.trim_start().starts_with("#EXTM3U"),
                "HLS değil: {}",
                &master[..master.len().min(200)]
            );
            if let Some(sub_line) = master
                .lines()
                .map(str::trim)
                .find(|l| !l.is_empty() && !l.starts_with('#'))
            {
                let sub_url = net::absolute_url(sub_line, &res.stream_url);
                let sub_resp = net::client()
                    .get(&sub_url)
                    .header(REFERER, &res.referer)
                    .send_site()
                    .await
                    .expect("alt playlist isteği başarısız");
                assert!(
                    sub_resp.status().is_success(),
                    "alt playlist HTTP {}",
                    sub_resp.status()
                );
                let sub_body = sub_resp.text().await.expect("alt playlist okunamadı");
                assert!(sub_body.contains("#EXTINF"), "segment listesi yok");
            }
        }
    }
}
