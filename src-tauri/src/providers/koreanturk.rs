use std::collections::HashSet;
use std::time::Duration;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use serde::Deserialize;
use url::Url;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;

const BASE_URL: &str = "https://koreanturk.tv";
const NAME: &str = "KoreanTurk";
/// Arama sayfası tek seferde 40 kadar kart verir.
const SEARCH_LIMIT: usize = 48;

static SITE_SUFFIX: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)\s*[-|–—]\s*KoreanT[uü]rk.*$").unwrap());
static TRAILING_YEAR_IZLE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)\s*\((?:19|20)\d{2}\)\s*(?:[İIıi]zle)?\s*$").unwrap());
static TRAILING_IZLE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\s+[İIıi]zle.*$").unwrap());
static RATING_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b(\d{1,2}[.,]\d)\b").unwrap());
static PANE_SEASON_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)^s(\d+)$").unwrap());
static SEASON_TEXT_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(\d+)\s*\.?\s*(?:sezon|season)").unwrap());
static URL_SEASON_EP_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)-(\d+)-sezon-(\d+)-bolum/?(?:#.*)?$").unwrap());
static URL_EP_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)-(\d+)-bolum/?(?:#.*)?$").unwrap());
static TEXT_EP_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(\d+)\s*\.?\s*(?:bölüm|bolum|episode)").unwrap());
static STYLE_BG_URL_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"url\(\s*['"]?([^'")\s]+)['"]?\s*\)"#).unwrap());

pub struct KoreanturkProvider;

#[derive(Debug, Deserialize)]
struct PlayerSource {
    #[serde(default)]
    u: String,
    #[serde(default)]
    t: String,
}

fn is_koreanturk_host(url: &str) -> bool {
    Url::parse(url)
        .ok()
        .and_then(|u| {
            u.host_str().map(|h| {
                let h = h.to_ascii_lowercase();
                h == "koreanturk.tv" || h.ends_with(".koreanturk.tv")
            })
        })
        .unwrap_or(false)
}

fn clean(raw: &str) -> String {
    let s = net::decode_entities(raw);
    let s = SITE_SUFFIX.replace(&s, "");
    let s = TRAILING_YEAR_IZLE.replace(&s, "");
    let s = TRAILING_IZLE.replace(&s, "");
    net::clean_title(s.trim())
}

fn parse_rating(raw: &str) -> Option<String> {
    RATING_RE
        .captures(raw)
        .map(|c| c[1].replace(',', "."))
        .filter(|v| v != "0.0")
}

fn source_label(url: &str, idx: usize) -> String {
    let lower = url.to_ascii_lowercase();
    if lower.contains("hintdizi") {
        "HintDizi".into()
    } else if lower.contains("vidmoly") {
        "VidMoly".into()
    } else if lower.contains("ok.ru") || lower.contains("odnoklassniki") {
        "OkRu".into()
    } else if lower.contains("sibnet") {
        "Sibnet".into()
    } else {
        format!("Kaynak {}", idx + 1)
    }
}

fn parse_cards(html: &str, base: &str, default_type: MediaType, limit: usize) -> Vec<MediaItem> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for a in d.select(&sel("a.card[href]")) {
        let href = net::absolute_url(&attr(&a, "href"), base);
        let lower = href.to_ascii_lowercase();
        if href.is_empty()
            || !is_koreanturk_host(&href)
            || lower.contains("/bolum/")
            || !seen.insert(lower.clone())
        {
            continue;
        }

        let img = first(&a, "img");
        let mut raw_title = first(&a, "h3").map(|h| text_of(&h)).unwrap_or_default();
        if raw_title.is_empty() {
            raw_title = attr(&a, "title");
        }
        if raw_title.is_empty() {
            raw_title = img.map(|i| attr(&i, "alt")).unwrap_or_default();
        }
        let title = clean(&raw_title);
        let poster = image_of(img, base);
        if title.is_empty() || poster.is_empty() {
            continue;
        }

        let tag_text = first(&a, ".tg")
            .map(|n| text_of(&n).to_ascii_lowercase())
            .unwrap_or_default();
        let media_type = if lower.contains("/dizi/") {
            MediaType::Series
        } else if tag_text == "film" {
            MediaType::Movie
        } else {
            default_type
        };

        let small_text = first(&a, "small").map(|n| text_of(&n)).unwrap_or_default();
        let year = net::extract_year(&small_text)
            .or_else(|| net::extract_year(&raw_title))
            .or_else(|| net::extract_year(&href));
        let rating = first(&a, ".sc").and_then(|n| parse_rating(&text_of(&n)));

        out.push(MediaItem {
            url: href,
            title,
            poster,
            year,
            rating,
            provider_name: NAME.into(),
            media_type,
            ..Default::default()
        });

        if out.len() >= limit {
            break;
        }
    }

    out
}

fn parse_season_episode(pane_season: Option<u32>, text: &str, url: &str) -> (u32, u32) {
    if let Some(c) = URL_SEASON_EP_RE.captures(url) {
        let s = c[1].parse::<u32>().unwrap_or(1).max(1);
        let e = c[2].parse::<u32>().unwrap_or(1).max(1);
        return (pane_season.unwrap_or(s), e);
    }

    let season = pane_season
        .or_else(|| {
            SEASON_TEXT_RE
                .captures(text)
                .and_then(|c| c[1].parse::<u32>().ok())
                .filter(|v| *v > 0)
        })
        .unwrap_or(1);

    let ep = URL_EP_RE
        .captures(url)
        .and_then(|c| c[1].parse::<u32>().ok())
        .filter(|v| *v > 0)
        .or_else(|| {
            TEXT_EP_RE
                .captures(text)
                .and_then(|c| c[1].parse::<u32>().ok())
                .filter(|v| *v > 0)
        })
        .unwrap_or_else(|| {
            let (_, e) = net::parse_episode_numbers(text, url);
            e.max(1)
        });

    (season, ep)
}

fn parse_details(html: &str, url: &str) -> MediaItem {
    let d = doc(html);

    let mut raw_title = doc_first(&d, "h1").map(|h| text_of(&h)).unwrap_or_default();
    if raw_title.trim().is_empty() {
        raw_title = doc_first(&d, "meta[property='og:title']")
            .map(|m| attr(&m, "content"))
            .unwrap_or_default();
    }
    let title = clean(if raw_title.trim().is_empty() {
        "KoreanTurk"
    } else {
        &raw_title
    });

    let mut poster = net::absolute_url(
        &doc_first(&d, "meta[property='og:image']")
            .map(|m| attr(&m, "content"))
            .unwrap_or_default(),
        url,
    );
    if poster.is_empty() {
        poster = image_of(doc_first(&d, ".sp-poster img"), url);
    }
    if poster.is_empty() {
        if let Some(pf) = doc_first(&d, "#pframe") {
            let style = attr(&pf, "style");
            if let Some(c) = STYLE_BG_URL_RE.captures(&style) {
                poster = net::absolute_url(&c[1], url);
            }
        }
    }

    let desc = doc_first(&d, ".sp-desc .sp-d, #sp-d")
        .map(|n| text_of(&n))
        .filter(|s| !s.is_empty())
        .or_else(|| {
            doc_first(&d, "meta[name='description']")
                .map(|m| attr(&m, "content"))
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_default();
    let desc = net::decode_entities(&desc).trim().to_string();

    let year = doc_first(
        &d,
        ".sp-line a[href*='/yapim/'], .sp-info a[href*='/yapim/']",
    )
    .and_then(|n| net::extract_year(&text_of(&n)))
    .or_else(|| doc_first(&d, ".emeta").and_then(|n| net::extract_year(&text_of(&n))))
    .or_else(|| net::extract_year(&raw_title))
    .or_else(|| net::extract_year(url));

    let mut rating = doc_first(&d, ".sp-badges .sp-b").and_then(|n| parse_rating(&text_of(&n)));
    if rating.is_none() {
        for row in d.select(&sel(".sp-info .sp-row")) {
            let dt = first(&row, "dt")
                .map(|n| text_of(&n).to_ascii_lowercase())
                .unwrap_or_default();
            if dt.contains("imdb") || dt.contains("puan") {
                if let Some(dd) = first(&row, "dd") {
                    rating = parse_rating(&text_of(&dd));
                    if rating.is_some() {
                        break;
                    }
                }
            }
        }
    }

    let mut episodes = Vec::new();
    let mut seen = HashSet::new();

    for pane in d.select(&sel("[data-pane][data-group='se']")) {
        let pane_id = attr(&pane, "data-pane");
        let pane_season = PANE_SEASON_RE
            .captures(&pane_id)
            .and_then(|c| c[1].parse::<u32>().ok())
            .filter(|v| *v > 0)
            .or_else(|| {
                first(&pane, ".sp-eh")
                    .and_then(|eh| {
                        SEASON_TEXT_RE
                            .captures(&text_of(&eh))
                            .and_then(|c| c[1].parse::<u32>().ok())
                    })
                    .filter(|v| *v > 0)
            });

        for a in pane.select(&sel("a.sp-epa[href], a[href*='/bolum/']")) {
            let href = net::absolute_url(&attr(&a, "href"), url);
            if href.is_empty()
                || !is_koreanturk_host(&href)
                || !seen.insert(href.to_ascii_lowercase())
            {
                continue;
            }
            let ep_num_hint = first(&a, ".no")
                .and_then(|n| text_of(&n).parse::<u32>().ok())
                .filter(|v| *v > 0);
            let link_text = net::decode_entities(&text_of(&a));
            let (season, parsed_ep) = parse_season_episode(pane_season, &link_text, &href);
            let episode = ep_num_hint.unwrap_or(parsed_ep);
            episodes.push(EpisodeItem {
                title: format!("{season}. Sezon {episode}. Bölüm"),
                url: href,
                season,
                episode,
            });
        }
    }

    if episodes.is_empty() {
        for a in d.select(&sel("a.sp-epa[href*='/bolum/'], a[href*='/bolum/']")) {
            let href = net::absolute_url(&attr(&a, "href"), url);
            if href.is_empty()
                || !is_koreanturk_host(&href)
                || !seen.insert(href.to_ascii_lowercase())
            {
                continue;
            }
            let ep_num_hint = first(&a, ".no")
                .and_then(|n| text_of(&n).parse::<u32>().ok())
                .filter(|v| *v > 0);
            let link_text = net::decode_entities(&text_of(&a));
            let (season, parsed_ep) = parse_season_episode(None, &link_text, &href);
            let episode = ep_num_hint.unwrap_or(parsed_ep);
            episodes.push(EpisodeItem {
                title: format!("{season}. Sezon {episode}. Bölüm"),
                url: href,
                season,
                episode,
            });
        }
    }

    episodes.sort_by_key(|e| (e.season, e.episode));

    let url_lower = url.to_ascii_lowercase();
    let media_type =
        if !episodes.is_empty() || url_lower.contains("/dizi/") || url_lower.contains("/bolum/") {
            MediaType::Series
        } else {
            MediaType::Movie
        };

    MediaItem {
        url: url.into(),
        title,
        poster,
        description: (!desc.is_empty()).then_some(desc),
        year,
        rating,
        provider_name: NAME.into(),
        media_type,
        episodes,
        ..Default::default()
    }
}

fn first_episode_link(html: &str, page_url: &str) -> Option<String> {
    let d = doc(html);
    for css in [
        "a.sp-epa[href*='/bolum/']",
        "a.sp-play[href*='/bolum/']",
        "a[href*='/bolum/']",
    ] {
        if let Some(found) = d
            .select(&sel(css))
            .map(|a| net::absolute_url(&attr(&a, "href"), page_url))
            .find(|u| !u.is_empty() && is_koreanturk_host(u))
        {
            return Some(found);
        }
    }
    None
}

fn extract_player_sources(html: &str, page_url: &str) -> Vec<(String, String, String)> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    if let Some(pf) = doc_first(&d, "#pframe[data-src], .pframe[data-src]") {
        let raw_json = attr(&pf, "data-src");
        if let Ok(list) = serde_json::from_str::<Vec<PlayerSource>>(&raw_json) {
            for (idx, item) in list.into_iter().enumerate() {
                let abs = net::absolute_url(item.u.trim(), page_url);
                if abs.is_empty()
                    || net::is_youtube_url(&abs)
                    || !seen.insert(abs.to_ascii_lowercase())
                {
                    continue;
                }
                let src_type = item.t.trim().to_ascii_lowercase();
                let label = source_label(&abs, idx);
                out.push((abs, src_type, label));
            }
        }
    }

    for ifr in d.select(&sel("iframe")) {
        let raw = iframe_src(&ifr);
        let abs = net::absolute_url(&raw, page_url);
        if abs.is_empty() || net::is_youtube_url(&abs) || !seen.insert(abs.to_ascii_lowercase()) {
            continue;
        }
        let label = source_label(&abs, out.len());
        out.push((abs, "embed".into(), label));
    }

    out
}

/// Decodes `player.hintdizi.com/player/player.html?video=<encoded_path>` into
/// the direct stream URL + required `https://player.hintdizi.com/` Referer.
fn resolve_hintdizi_player(embed_url: &str, label: &str) -> Option<StreamVariant> {
    let parsed = Url::parse(embed_url).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    let path_lower = parsed.path().to_ascii_lowercase();
    if !host.contains("hintdizi") && !path_lower.ends_with("/player.html") {
        return None;
    }

    let video_param = parsed
        .query_pairs()
        .find(|(k, _)| k.eq_ignore_ascii_case("video"))
        .map(|(_, v)| v.trim().to_string())
        .filter(|v| !v.is_empty())?;

    let stream_url = parsed.join(&video_param).ok()?.to_string();
    let stream_lower = stream_url.to_ascii_lowercase();
    if !(stream_lower.starts_with("http://") || stream_lower.starts_with("https://")) {
        return None;
    }
    if !(stream_lower.contains(".m3u8")
        || stream_lower.contains(".mp4")
        || stream_lower.contains(".webm")
        || stream_lower.contains("/storage/media/"))
    {
        return None;
    }

    let referer = format!("{}://{}/", parsed.scheme(), parsed.host_str()?);
    Some(StreamVariant {
        label: label.to_string(),
        is_hls: guess_is_hls(&stream_url),
        stream_url,
        referer,
        quality: "HD".into(),
        subtitles: Vec::new(),
    })
}

fn is_direct_media_url(url: &str, src_type: &str) -> bool {
    if matches!(src_type, "hls" | "mp4" | "video") {
        return true;
    }
    let lower = url.to_ascii_lowercase();
    if lower.contains("player.html") || lower.contains("embed") {
        return false;
    }
    lower.contains(".m3u8") || lower.contains(".mp4") || lower.contains(".webm")
}

#[async_trait::async_trait]
impl MediaProvider for KoreanturkProvider {
    fn id(&self) -> &'static str {
        "koreanturk"
    }

    fn name(&self) -> &'static str {
        NAME
    }

    fn priority(&self) -> u8 {
        4
    }

    fn supports_series(&self) -> bool {
        true
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let q = query.trim();
        if q.is_empty() {
            return Vec::new();
        }
        let url = format!("{BASE_URL}/?s={}", enc(q));
        match net::get_html(&url, Some(&format!("{BASE_URL}/"))).await {
            Some(html) => parse_cards(&html, BASE_URL, MediaType::Movie, SEARCH_LIMIT),
            None => Vec::new(),
        }
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let referer = format!("{BASE_URL}/");
        let series_url = format!("{BASE_URL}/dizi-arsivi/");
        let films_url = format!("{BASE_URL}/film-arsivi/");
        let (series_html, films_html) = tokio::join!(
            net::get_html(&series_url, Some(&referer)),
            net::get_html(&films_url, Some(&referer)),
        );

        let series = series_html
            .map(|h| parse_cards(&h, BASE_URL, MediaType::Series, 24))
            .unwrap_or_default();
        let films = films_html
            .map(|h| parse_cards(&h, BASE_URL, MediaType::Movie, 12))
            .unwrap_or_default();

        let mut merged = Vec::with_capacity(series.len() + films.len());
        let mut seen = HashSet::new();
        for item in series.into_iter().chain(films) {
            if seen.insert(item.url.to_ascii_lowercase()) {
                merged.push(item);
            }
        }
        merged
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(&format!("{BASE_URL}/"))).await?;
        Some(parse_details(&html, url))
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut target_url = url.to_string();
        let mut html = net::get_html(&target_url, Some(&format!("{BASE_URL}/"))).await?;
        let mut sources = extract_player_sources(&html, &target_url);

        if sources.is_empty() && !crate::matching::is_episode_url(url) {
            if let Some(ep_url) = first_episode_link(&html, &target_url) {
                if let Some(ep_html) = net::get_html(&ep_url, Some(&target_url)).await {
                    if !ep_html.is_empty() {
                        target_url = ep_url;
                        html = ep_html;
                        sources = extract_player_sources(&html, &target_url);
                    }
                }
            }
        }

        if sources.is_empty() {
            return None;
        }

        let mut ordered: Vec<(usize, StreamVariant)> = Vec::new();
        let mut embeds_to_resolve: Vec<(usize, String, String)> = Vec::new();

        for (idx, (src_url, src_type, label)) in sources.into_iter().take(6).enumerate() {
            if let Some(variant) = resolve_hintdizi_player(&src_url, &label) {
                ordered.push((idx, variant));
            } else if is_direct_media_url(&src_url, &src_type) {
                ordered.push((
                    idx,
                    StreamVariant {
                        label,
                        is_hls: src_type == "hls" || guess_is_hls(&src_url),
                        stream_url: src_url,
                        referer: target_url.clone(),
                        quality: "HD".into(),
                        subtitles: Vec::new(),
                    },
                ));
            } else if embeds_to_resolve.len() < 4 {
                embeds_to_resolve.push((idx, src_url, label));
            }
        }

        if !embeds_to_resolve.is_empty() {
            let target_ref = target_url.as_str();
            let tasks = embeds_to_resolve
                .into_iter()
                .map(|(idx, embed, label)| async move {
                    let resolved = tokio::time::timeout(
                        Duration::from_secs(8),
                        net::resolve_embed(&embed, target_ref),
                    )
                    .await
                    .ok()
                    .flatten()
                    .filter(|r| !r.stream_url.is_empty())?;
                    let mut v = variant_from(resolved, &label);
                    if v.referer.is_empty() {
                        v.referer = embed;
                    }
                    Some((idx, v))
                });
            ordered.extend(join_all(tasks).await.into_iter().flatten());
        }

        ordered.sort_by_key(|(idx, _)| *idx);
        let variants: Vec<StreamVariant> = ordered.into_iter().map(|(_, v)| v).collect();
        build_result(variants)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::common::fixture_support::*;

    const SAMPLE_ARCHIVE_HTML: &str = r#"
    <div class="grid pgrid">
      <a class="card" href="https://koreanturk.tv/dizi/dream-to-you/" data-id="429" data-c="kore">
        <div class="poster">
          <img src="https://koreanturk.tv/wp-content/uploads/2026/10/Dream-to-You-izle.webp" alt="Dream to You izle - KoreanTürk" />
          <span class="tg">Tamamlandı</span>
          <span class="sc">9,4</span>
        </div>
        <h3>Dream to You</h3>
        <small>Dram · Kore · 2026</small>
      </a>
      <a class="card" href="https://koreanturk.tv/possible-love/" data-id="5956" data-c="kore">
        <div class="poster">
          <img src="https://koreanturk.tv/wp-content/uploads/2026/11/possible-love-5956.webp" alt="Possible Love izle - KoreanTürk" />
          <span class="tg">Film</span>
          <span class="sc">8,1</span>
        </div>
        <h3>Possible Love</h3>
        <small>Kore · 2026</small>
      </a>
      <a class="card" href="https://example.com/dizi/external/" data-id="999">
        <div class="poster"><img src="https://example.com/p.jpg" /></div>
        <h3>External Show</h3>
      </a>
    </div>
    "#;

    const SAMPLE_SERIES_HTML: &str = r#"
    <!doctype html>
    <html>
      <head>
        <meta property="og:image" content="https://koreanturk.tv/wp-content/uploads/2026/10/Dream-to-You-izle.webp" />
        <meta name="description" content="Fallback desc" />
      </head>
      <body>
        <article class="spage">
          <div class="sp-head">
            <h1>Dream to You</h1>
            <div class="sp-line">
              <b><a href="https://koreanturk.tv/yapim/2026/">2026</a></b>
            </div>
            <div class="sp-badges">
              <span class="sp-b"><i>PUAN</i>9,4 <small>/10</small></span>
            </div>
            <a class="sp-play" href="https://koreanturk.tv/bolum/dream-to-you-1-bolum/">1. Bölümü izle</a>
          </div>
          <div class="sp-desc">
            <div class="sp-d cl" id="sp-d"><p>Lise yıllarında film çekme hayaliyle kenetlenen iki gencin hikayesi.</p></div>
          </div>
          <div class="mpane" data-mp="eps" id="bolumler">
            <div data-pane="s1" data-group="se">
              <div class="sp-eh"><span>1. sezon · 2 bölüm</span></div>
              <div class="sp-ep"><a class="sp-epa" href="https://koreanturk.tv/bolum/dream-to-you-2-bolum/"><span class="no">2</span><strong>2. Bölüm</strong></a></div>
              <div class="sp-ep"><a class="sp-epa" href="https://koreanturk.tv/bolum/dream-to-you-1-bolum/"><span class="no">1</span><strong>1. Bölüm</strong></a></div>
            </div>
            <div data-pane="s2" data-group="se">
              <div class="sp-eh"><span>2. sezon · 1 bölüm</span></div>
              <div class="sp-ep"><a class="sp-epa" href="https://koreanturk.tv/bolum/dream-to-you-2-sezon-1-bolum/"><span class="no">1</span><strong>1. Bölüm</strong></a></div>
            </div>
          </div>
        </article>
      </body>
    </html>
    "#;

    const SAMPLE_MOVIE_HTML: &str = r#"
    <!doctype html>
    <html>
      <head>
        <meta property="og:image" content="https://koreanturk.tv/wp-content/uploads/2026/11/possible-love-5956.webp" />
        <meta name="description" content="Possible Love (2026) iki farklı çiftin kesişen hayatı." />
      </head>
      <body>
        <article class="epage">
          <header class="eptitle">
            <h1>Possible Love (2026) İzle</h1>
            <p class="emeta">2026 · 164 dk · İzle · 1080p</p>
          </header>
          <section class="player" id="player">
            <div class="pframe" id="pframe" data-src="[{&quot;u&quot;:&quot;https:\/\/player.hintdizi.com\/player\/player.html?video=%2Fstorage%2Fmedia%2FPossible-Love-Izle%2FPossible-Love-Izle.m3u8&quot;,&quot;t&quot;:&quot;embed&quot;},{&quot;u&quot;:&quot;https:\/\/vidmoly.org\/embed-zvqggrnpm7zf.html&quot;,&quot;t&quot;:&quot;embed&quot;}]"></div>
          </section>
          <dl class="sp-info">
            <div class="sp-row"><dt>Yapım Yılı</dt><dd><a href="https://koreanturk.tv/yapim/2026/">2026</a></dd></div>
            <div class="sp-row"><dt>IMDb</dt><dd>8,1 <small>/10</small></dd></div>
          </dl>
        </article>
      </body>
    </html>
    "#;

    #[test]
    fn provider_metadata() {
        let p = KoreanturkProvider;
        assert_eq!(p.id(), "koreanturk");
        assert_eq!(p.name(), "KoreanTurk");
        assert_eq!(p.priority(), 4);
        assert!(p.supports_series());
    }

    #[test]
    fn parse_mixed_cards() {
        let cards = parse_cards(SAMPLE_ARCHIVE_HTML, BASE_URL, MediaType::Movie, 20);
        assert_eq!(cards.len(), 2);
        assert_cards(&cards, 2);

        let series = &cards[0];
        assert_eq!(series.title, "Dream to You");
        assert_eq!(series.media_type, MediaType::Series);
        assert_eq!(series.year.as_deref(), Some("2026"));
        assert_eq!(series.rating.as_deref(), Some("9.4"));
        assert_eq!(series.provider_name, "KoreanTurk");

        let movie = &cards[1];
        assert_eq!(movie.title, "Possible Love");
        assert_eq!(movie.media_type, MediaType::Movie);
        assert_eq!(movie.year.as_deref(), Some("2026"));
        assert_eq!(movie.rating.as_deref(), Some("8.1"));
    }

    #[test]
    fn parse_series_details_and_sorted_episodes() {
        let item = parse_details(
            SAMPLE_SERIES_HTML,
            "https://koreanturk.tv/dizi/dream-to-you/",
        );
        assert_eq!(item.title, "Dream to You");
        assert_eq!(item.media_type, MediaType::Series);
        assert_eq!(item.year.as_deref(), Some("2026"));
        assert_eq!(item.rating.as_deref(), Some("9.4"));
        assert!(item
            .description
            .as_deref()
            .unwrap_or("")
            .contains("film çekme hayali"));
        assert_episodes(&item.episodes);
        assert_eq!(item.episodes.len(), 3);
        assert_eq!((item.episodes[0].season, item.episodes[0].episode), (1, 1));
        assert_eq!((item.episodes[1].season, item.episodes[1].episode), (1, 2));
        assert_eq!((item.episodes[2].season, item.episodes[2].episode), (2, 1));
    }

    #[test]
    fn parse_movie_details_page() {
        let item = parse_details(SAMPLE_MOVIE_HTML, "https://koreanturk.tv/possible-love/");
        assert_eq!(item.title, "Possible Love");
        assert_eq!(item.media_type, MediaType::Movie);
        assert_eq!(item.year.as_deref(), Some("2026"));
        assert_eq!(item.rating.as_deref(), Some("8.1"));
        assert!(item.episodes.is_empty());
        assert!(is_abs_url(&item.poster));
    }

    #[test]
    fn extract_sources_and_decode_hintdizi_player() {
        let sources =
            extract_player_sources(SAMPLE_MOVIE_HTML, "https://koreanturk.tv/possible-love/");
        assert_eq!(sources.len(), 2);
        assert_eq!(sources[0].2, "HintDizi");
        assert_eq!(sources[1].2, "VidMoly");

        let variant = resolve_hintdizi_player(&sources[0].0, &sources[0].2)
            .expect("should decode hintdizi player URL");
        assert_eq!(
            variant.stream_url,
            "https://player.hintdizi.com/storage/media/Possible-Love-Izle/Possible-Love-Izle.m3u8"
        );
        assert_eq!(variant.referer, "https://player.hintdizi.com/");
        assert!(variant.is_hls);
        assert_eq!(variant.label, "HintDizi");

        assert!(resolve_hintdizi_player(&sources[1].0, &sources[1].2).is_none());
    }

    #[test]
    fn first_episode_link_prefers_episode_list() {
        let ep = first_episode_link(
            SAMPLE_SERIES_HTML,
            "https://koreanturk.tv/dizi/dream-to-you/",
        )
        .expect("should find episode link");
        assert!(ep.starts_with("https://koreanturk.tv/bolum/"));
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_koreanturk_end_to_end() {
        let provider = KoreanturkProvider;

        // 1. Popular (series + films)
        let popular = provider.get_popular().await;
        println!("popular count: {}", popular.len());
        assert_cards(&popular, 10);
        let series_count = count_of(&popular, MediaType::Series);
        let movie_count = count_of(&popular, MediaType::Movie);
        println!("popular breakdown: {series_count} series, {movie_count} movies");
        assert!(series_count >= 5, "expected series in popular");
        assert!(movie_count >= 1, "expected movies in popular");

        // 2. Search
        let search = provider.search("love").await;
        println!("search('love') count: {}", search.len());
        assert_cards(&search, 3);

        // 3. Series details
        let sample_series = popular
            .iter()
            .find(|i| i.media_type == MediaType::Series)
            .expect("missing series in popular");
        let details = provider
            .get_details(&sample_series.url)
            .await
            .expect("get_details returned None");
        println!(
            "series details: {} ({} episodes)",
            details.title,
            details.episodes.len()
        );
        assert!(!details.title.is_empty());
        assert!(is_abs_url(&details.poster));
        assert_episodes(&details.episodes);

        // 4. Stream extraction + live HLS HTTP 200 #EXTM3U probe
        let first_ep = &details.episodes[0];
        let stream = provider
            .extract_stream(&first_ep.url)
            .await
            .expect("extract_stream returned None for episode");
        println!(
            "extracted stream: url={} referer={} is_hls={} sources={}",
            stream.stream_url,
            stream.referer,
            stream.is_hls,
            stream.sources.len()
        );
        assert!(is_abs_url(&stream.stream_url));
        assert!(stream.is_hls, "expected HLS stream");

        let mut req = net::client().get(&stream.stream_url);
        if !stream.referer.is_empty() {
            req = req.header(reqwest::header::REFERER, &stream.referer);
        }
        let resp = req.send().await.expect("HLS request failed");
        assert_eq!(
            resp.status(),
            reqwest::StatusCode::OK,
            "expected HTTP 200 for HLS playlist"
        );
        let body = resp.text().await.expect("failed to read HLS body");
        assert!(
            body.trim_start().starts_with("#EXTM3U"),
            "HLS response does not start with #EXTM3U: {:?}",
            &body[..body.len().min(200)]
        );
        println!(
            "HLS probe OK: HTTP 200, {} bytes, starts with #EXTM3U",
            body.len()
        );

        // 5. Movie details + stream extraction
        let sample_movie = popular
            .iter()
            .find(|i| i.media_type == MediaType::Movie)
            .expect("missing movie in popular");
        let movie_details = provider
            .get_details(&sample_movie.url)
            .await
            .expect("movie get_details returned None");
        assert_eq!(movie_details.media_type, MediaType::Movie);
        let movie_stream = provider
            .extract_stream(&sample_movie.url)
            .await
            .expect("extract_stream returned None for movie");
        println!(
            "movie stream ({}): url={} is_hls={} sources={}",
            movie_details.title,
            movie_stream.stream_url,
            movie_stream.is_hls,
            movie_stream.sources.len()
        );
        assert!(is_abs_url(&movie_stream.stream_url));
    }
}
