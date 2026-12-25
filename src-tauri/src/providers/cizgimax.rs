//! Çizgimax (cizgimax.online) — cartoons and anime, as series. Episode pages
//! hide their servers in `JSON.parse(atob("…"))`.
//!
//! - Older episodes: player entries with a `src`; VidMoly ones (`/oynat/?t=…`
//!   redirecting to vidmoly) play, Google Drive does not.
//! - Newer episodes (2026): entries with a `resolveUrl` (`/api/np-resolve/?t=…`,
//!   a short-lived token) that answers `{"id": …}`; that id is a Tau video
//!   (`tau-video.xyz/api/video/{id}`) with plain MP4 files in 480p/720p/1080p.
//!   The Turkish subtitles (.ass) come from AnimeciX's episode list, matched by
//!   the embed id; the proxy turns them into WebVTT.

use std::collections::HashSet;
use std::time::Duration;

use base64::Engine;
use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;

use crate::models::{
    EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant, SubtitleTrack,
};
use crate::net;
use crate::net::ProviderRequest;
use crate::providers::common::{
    attr, build_result, doc, doc_first, enc, first, sel, text_of, variant_from,
};
use crate::providers::trait_def::MediaProvider;
use scraper::ElementRef;

pub struct CizgimaxProvider;

const BASE: &str = "https://cizgimax.online";
const NAME: &str = "Çizgimax";
const TAU: &str = "https://tau-video.xyz";
const CAPTIONS: &str = "https://animecix.tv/secure/episode-videos";

static EP_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"/([a-z0-9-]+?)-(\d+)-sezon-(\d+)-bolum-izle/?$").unwrap());
static SERVERS_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"var\s+servers\s*=\s*JSON\.parse\(atob\("([^"]+)"\)\)"#).unwrap());

/// Series URL for a card that may link to a single episode.
fn series_url(href: &str) -> Option<String> {
    if href.contains("/diziler/") {
        return Some(href.to_string());
    }
    let caps = EP_RE.captures(href)?;
    Some(format!("{BASE}/diziler/{}-izle/", &caps[1]))
}

/// `Etiket: değer` satırlarından (`li`) istenen etiketin değeri.
fn meta_value<'a>(rows: impl Iterator<Item = ElementRef<'a>>, key: &str) -> Option<String> {
    rows.filter_map(|li| {
        let text = text_of(&li);
        let (label, value) = text.split_once(':')?;
        (label.contains(key) && !value.trim().is_empty()).then(|| value.trim().to_string())
    })
    .next()
}

/// "8,3" / "8.10" → "8.3" / "8.1".
fn score(raw: &str) -> Option<String> {
    let n: f64 = raw.trim().replace(',', ".").parse().ok()?;
    (n > 0.0 && n <= 10.0).then(|| format!("{n:.1}"))
}

fn parse_cards(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut seen = HashSet::new();
    d.select(&sel(".film-item[data-anime-name]"))
        .filter_map(|card| {
            let a = first(&card, "a[href]")?;
            let url = series_url(&net::absolute_url(&attr(&a, "href"), BASE))?;
            if !seen.insert(url.clone()) {
                return None;
            }
            let title = net::clean_title(&attr(&card, "data-anime-name"));
            let original = first(&card, "a.film-name")
                .map(|n| attr(&n, "data-alt-title"))
                .filter(|t| !t.is_empty());
            let poster = first(&card, "img")
                .map(|i| net::get_image_src(&i, BASE))
                .unwrap_or_default();
            let rows = sel(".phc-meta li");
            (!title.is_empty()).then(|| MediaItem {
                title,
                original_title: original,
                url,
                poster,
                year: meta_value(card.select(&rows), "Yılı").and_then(|y| net::extract_year(&y)),
                rating: meta_value(card.select(&rows), "Puan").and_then(|r| score(&r)),
                description: first(&card, ".phc-desc")
                    .map(|p| text_of(&p))
                    .filter(|t| !t.is_empty()),
                media_type: MediaType::Series,
                provider_name: NAME.into(),
                ..Default::default()
            })
        })
        .collect()
}

fn parse_details(html: &str, url: &str) -> MediaItem {
    let d = doc(html);
    let title = doc_first(&d, "h1")
        .map(|h| net::clean_title(&text_of(&h)))
        .unwrap_or_default();
    let meta = |css: &str| {
        doc_first(&d, css)
            .map(|m| attr(&m, "content"))
            .filter(|s| !s.is_empty())
    };
    // Aynı bölüme iki bağlantı olabilir ("İzlemeye Başla" düğmesi); adı olan kazanır.
    let mut episodes: Vec<EpisodeItem> = Vec::new();
    for a in d.select(&sel("a[href*='-sezon-'][href*='-bolum-izle']")) {
        let href = net::absolute_url(&attr(&a, "href"), BASE);
        let Some(caps) = EP_RE.captures(&href) else {
            continue;
        };
        let (Ok(season), Ok(episode)) = (caps[2].parse::<u32>(), caps[3].parse::<u32>()) else {
            continue;
        };
        let name = attr(&a, "title");
        let title = if name.is_empty() {
            format!("{season}. Sezon {episode}. Bölüm")
        } else {
            format!("{season}. Sezon {episode}. Bölüm · {name}")
        };
        match episodes.iter_mut().find(|e| e.url == href) {
            Some(old) if !name.is_empty() => old.title = title,
            Some(_) => {}
            None => episodes.push(EpisodeItem {
                title,
                url: href,
                season,
                episode,
            }),
        }
    }
    episodes.sort_by_key(|e| (e.season, e.episode));
    let text = |css: &str| {
        doc_first(&d, css)
            .map(|e| text_of(&e))
            .filter(|t| !t.is_empty())
    };
    let original = text(".alt-title").filter(|t| !t.eq_ignore_ascii_case(&title));
    MediaItem {
        title: if title.is_empty() {
            "Çizgi film".into()
        } else {
            title
        },
        original_title: original,
        url: url.to_string(),
        // `og:image` site köküne göreli gelir.
        poster: meta("meta[property='og:image']")
            .map(|p| net::absolute_url(&p, BASE))
            .unwrap_or_default(),
        year: meta_value(d.select(&sel(".anime-meta-col li")), "Yılı")
            .and_then(|y| net::extract_year(&y)),
        rating: text(".anime-score-badge .ep-score-value").and_then(|r| score(&r)),
        // Meta açıklaması "..." ile kesik; sayfadaki tam metin önce.
        description: text("p.anime-desc")
            .or_else(|| meta("meta[name=description]").map(|s| net::decode_entities(&s))),
        media_type: MediaType::Series,
        provider_name: NAME.into(),
        episodes,
        ..Default::default()
    }
}

#[derive(Debug, PartialEq)]
enum Server {
    /// Older episodes: a player page (VidMoly behind `/oynat/`).
    Iframe { src: String, label: String },
    /// Newer episodes: the site's resolver, which names a Tau video.
    Resolve { url: String, label: String },
    /// Late 2026: the site's own stream proxy (`/api/stream/media|mrc/?t=…`),
    /// HLS unless the URL says `mp4=1`.
    Stream { url: String, label: String },
}

/// Playable servers of an episode page.
fn servers(html: &str) -> Vec<Server> {
    let Some(raw) = SERVERS_RE.captures(html).map(|c| c[1].replace("\\/", "/")) else {
        return Vec::new();
    };
    let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(raw.as_bytes()) else {
        return Vec::new();
    };
    let Ok(Value::Array(list)) = serde_json::from_slice::<Value>(&bytes) else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    list.iter()
        .filter_map(|s| {
            let label = s["label"].as_str().unwrap_or("Kaynak").to_string();
            if let Some(resolve) = s["resolveUrl"].as_str() {
                let url = net::absolute_url(resolve, BASE);
                return seen
                    .insert(url.clone())
                    .then_some(vec![Server::Resolve { url, label }]);
            }
            if let Some(stream) = s["streamUrl"].as_str() {
                let url = net::absolute_url(stream, BASE);
                let mut out = Vec::new();
                if seen.insert(url.clone()) {
                    out.push(Server::Stream {
                        url,
                        label: label.clone(),
                    });
                }
                // Its `/oynat/` fallback is a player page, tried like the old iframes.
                if let Some(fb) = s["fallbackSrc"].as_str() {
                    let src = net::absolute_url(fb, BASE);
                    if seen.insert(src.clone()) {
                        out.push(Server::Iframe { src, label });
                    }
                }
                return Some(out);
            }
            let raw_src = s["src"].as_str()?;
            if raw_src.is_empty() {
                return None;
            }
            let src = net::absolute_url(raw_src, BASE);
            if src.is_empty()
                || src.to_lowercase().contains("drive.google")
                || !seen.insert(src.clone())
            {
                return None;
            }
            Some(vec![Server::Iframe { src, label }])
        })
        .flatten()
        .collect()
}

/// Turkish (and other) subtitles of a Tau video, from AnimeciX's episode list.
async fn tau_captions(video: &Value, id: &str) -> Vec<SubtitleTrack> {
    let (Some(title), Some(season), Some(episode)) = (
        video["title_id"].as_i64(),
        video["season_number"].as_i64(),
        video["episode_number"].as_i64(),
    ) else {
        return Vec::new();
    };
    let url = format!("{CAPTIONS}?titleId={title}&season={season}&episode={episode}");
    let Ok(Ok(resp)) =
        tokio::time::timeout(Duration::from_secs(8), net::client().get(&url).send_site()).await
    else {
        return Vec::new();
    };
    let Ok(Value::Array(entries)) = resp
        .json::<Value>()
        .await
        .inspect_err(crate::net::record_error)
    else {
        return Vec::new();
    };
    let needle = format!("/embed/{id}");
    entries
        .iter()
        .find(|e| e["url"].as_str().is_some_and(|u| u.contains(&needle)))
        .and_then(|e| e["captions"].as_array())
        .map(|caps| {
            caps.iter()
                .filter_map(|c| {
                    let file = c["url"].as_str()?.to_string();
                    let language = c["language"].as_str().unwrap_or("").to_ascii_lowercase();
                    let label = c["name"]
                        .as_str()
                        .filter(|n| !n.is_empty())
                        .unwrap_or("Altyazı")
                        .to_string();
                    Some(SubtitleTrack {
                        default: language == "tr",
                        file,
                        label,
                        language,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// `/api/np-resolve/?t=…` → Tau video id → its MP4 files, best quality first.
async fn resolve_tau(resolve_url: &str, page: &str, label: &str) -> Vec<StreamVariant> {
    let get_json = |url: String, referer: Option<String>| async move {
        let mut req = net::client().get(&url).header("Accept", "application/json");
        if let Some(r) = referer {
            req = req.header("Referer", r);
        }
        let resp = tokio::time::timeout(Duration::from_secs(8), req.send_site())
            .await
            .ok()?
            .ok()?;
        resp.json::<Value>()
            .await
            .inspect_err(crate::net::record_error)
            .ok()
    };
    let Some(id) = get_json(resolve_url.to_string(), Some(page.to_string()))
        .await
        .and_then(|v| v["id"].as_str().map(str::to_string))
    else {
        return Vec::new();
    };
    let Some(video) = get_json(format!("{TAU}/api/video/{id}"), None).await else {
        return Vec::new();
    };
    let subtitles = tau_captions(&video, &id).await;
    let mut files: Vec<(u32, String, String)> = video["urls"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(|u| {
                    let q = u["label"].as_str().unwrap_or("").to_string();
                    let height: u32 = q.trim_end_matches('p').parse().unwrap_or(0);
                    Some((height, q, u["url"].as_str()?.to_string()))
                })
                .collect()
        })
        .unwrap_or_default();
    files.sort_by_key(|f| std::cmp::Reverse(f.0));
    files
        .into_iter()
        .map(|(_, quality, url)| StreamVariant {
            label: format!("{label} {quality}").trim().to_string(),
            stream_url: url,
            referer: String::new(),
            quality: if quality.is_empty() {
                "MP4".into()
            } else {
                format!("{quality} MP4")
            },
            is_hls: false,
            subtitles: subtitles.clone(),
        })
        .collect()
}

#[async_trait::async_trait]
impl MediaProvider for CizgimaxProvider {
    fn id(&self) -> &'static str {
        "cizgimax"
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
        net::get_html(&format!("{BASE}/ara/?q={}", enc(q)), Some(BASE))
            .await
            .map(|h| parse_cards(&h))
            .unwrap_or_default()
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        net::get_html(&format!("{BASE}/"), None)
            .await
            .map(|h| parse_cards(&h).into_iter().take(60).collect())
            .unwrap_or_default()
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(BASE)).await?;
        Some(parse_details(&html, url))
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut page = url.to_string();
        let mut html = net::get_html(&page, Some(BASE)).await?;
        if page.contains("/diziler/") {
            page = parse_details(&html, &page).episodes.into_iter().next()?.url;
            html = net::get_html(&page, Some(url)).await?;
        }
        let page_ref = page.as_str();
        let tasks = servers(&html).into_iter().take(4).map(|server| async move {
            match server {
                Server::Resolve { url, label } => resolve_tau(&url, page_ref, &label).await,
                Server::Stream { url, label } => {
                    // Only offered when the site's proxy answers; it is often down (502).
                    let ok = tokio::time::timeout(
                        Duration::from_secs(10),
                        net::client()
                            .get(&url)
                            .header("Referer", page_ref)
                            .header("Range", "bytes=0-0")
                            .send_site(),
                    )
                    .await
                    .ok()
                    .and_then(|r| r.ok())
                    .is_some_and(|r| r.status().is_success());
                    if !ok {
                        return Vec::new();
                    }
                    let is_hls = !url.contains("mp4=1");
                    vec![StreamVariant {
                        label,
                        stream_url: url,
                        referer: page_ref.to_string(),
                        quality: if is_hls { "HLS".into() } else { "MP4".into() },
                        is_hls,
                        subtitles: Vec::new(),
                    }]
                }
                Server::Iframe { src, label } => {
                    // `/oynat/?t=…` redirects to the real player; resolve from its final URL.
                    let Some(resp) = net::client()
                        .get(&src)
                        .header("Referer", page_ref)
                        .send_site()
                        .await
                        .ok()
                    else {
                        return Vec::new();
                    };
                    let embed = resp.url().to_string();
                    if embed.contains("drive.google") || crate::sites::same_site(&embed, BASE) {
                        return Vec::new();
                    }
                    tokio::time::timeout(
                        Duration::from_secs(8),
                        net::resolve_embed(&embed, page_ref),
                    )
                    .await
                    .ok()
                    .flatten()
                    .map(|res| vec![variant_from(res, &label)])
                    .unwrap_or_default()
                }
            }
        });
        let variants: Vec<StreamVariant> = join_all(tasks).await.into_iter().flatten().collect();
        build_result(variants)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_both_server_kinds() {
        let list = r#"[{"type":"dzen","resolveUrl":"/api/np-resolve/?t=abc","label":"Dzen","lang":null},
                       {"type":"dzen","src":"/oynat/?t=old","label":"Dzen eski"},
                       {"type":"iframe","src":"/oynat/?t=xyz","label":"VidMoly"},
                       {"type":"iframe","src":"https://drive.google.com/file/1","label":"Drive"}]"#;
        let b64 = base64::engine::general_purpose::STANDARD.encode(list);
        let html = format!("<script>var servers = JSON.parse(atob(\"{b64}\"));</script>");
        assert_eq!(
            servers(&html),
            vec![
                Server::Resolve {
                    url: format!("{BASE}/api/np-resolve/?t=abc"),
                    label: "Dzen".into()
                },
                Server::Iframe {
                    src: format!("{BASE}/oynat/?t=old"),
                    label: "Dzen eski".into()
                },
                Server::Iframe {
                    src: format!("{BASE}/oynat/?t=xyz"),
                    label: "VidMoly".into()
                },
            ]
        );
    }
}

/// Parsers run on saved pages (`cargo run --example fixturegrab` refreshes them).
#[cfg(test)]
mod fixture_tests {
    use super::*;
    use crate::providers::common::fixture_support::*;

    const HOME: &str = include_str!("../../tests/fixtures/cizgimax/home.html");
    const SERIES: &str = include_str!("../../tests/fixtures/cizgimax/series.html");
    const EPISODE: &str = include_str!("../../tests/fixtures/cizgimax/episode.html");
    const SERIES_URL: &str =
        "https://cizgimax.online/diziler/miraculous-tales-of-ladybug-cat-noir-izle/";

    #[test]
    fn home_cards() {
        let cards = parse_cards(HOME);
        assert_cards(&cards, 5);
        assert!(
            cards.iter().any(|c| c.url == SERIES_URL),
            "the saved series is not on the home page"
        );
    }

    #[test]
    fn series_page() {
        let item = parse_details(SERIES, SERIES_URL);
        assert_eq!(item.title, "Mucize Uğur Böceği ile Kara Kedi");
        assert_episodes(&item.episodes);
        assert!(is_abs_url(&item.poster), "{}", item.poster);
        assert_eq!(item.year.as_deref(), Some("2015"));
        assert!(item.rating.is_some());
        assert_eq!(
            item.original_title.as_deref(),
            Some("Miraculous Tales Of Ladybug Cat Noir")
        );
        let desc = item.description.unwrap_or_default();
        assert!(desc.ends_with("habersizdir."), "{desc}");
        assert_eq!(item.episodes[0].title, "1. Sezon 1. Bölüm · Stormy Weather");
    }

    #[test]
    fn card_meta() {
        let cards = parse_cards(HOME);
        let card = cards.iter().find(|c| c.url == SERIES_URL).unwrap();
        assert_eq!(card.year.as_deref(), Some("2015"));
        assert!(card.rating.is_some());
        assert!(card.description.is_some());
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_cizgimax() {
        let p = CizgimaxProvider;
        let popular = p.get_popular().await;
        assert_cards(&popular, 20);
        let found = p.search("ladybug").await;
        assert_has_title(&found, "Uğur Böceği");
        let item = p.get_details(&found[0].url).await.expect("ayrıntı yok");
        assert_episodes(&item.episodes);
        println!(
            "{} ({:?}, {:?}) {} bölüm",
            item.title,
            item.year,
            item.rating,
            item.episodes.len()
        );
        // Eski bölümler sitenin akış vekiline (sık sık 502) ya da Byse'ye bağlı.
        let res = p.extract_stream(&item.episodes[0].url).await;
        println!("{:#?}", res.map(|r| r.sources));

        // Yeni anime bölümleri: Tau Video MP4.
        let recent = popular
            .iter()
            .find(|c| c.url.contains("firefly-wedding"))
            .unwrap_or(&popular[0]);
        let anime = p.get_details(&recent.url).await.expect("ayrıntı yok");
        let res = p.extract_stream(&anime.episodes[0].url).await;
        for s in res.iter().flat_map(|r| &r.sources) {
            println!(
                "{} | {} | altyazı {}",
                s.label,
                s.quality,
                s.subtitles.len()
            );
        }
    }

    #[test]
    fn episode_servers() {
        let parsed = servers(EPISODE);
        assert!(matches!(parsed.first(), Some(Server::Stream { .. })));
        assert!(parsed.iter().any(|s| matches!(s, Server::Iframe { .. })));
    }
}
