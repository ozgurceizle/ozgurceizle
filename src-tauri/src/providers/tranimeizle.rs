//! TRAnimeİzle (tranimeizle.live): Turkish-subtitled anime. The site is a
//! Nuxt app over a public JSON API:
//!
//! - `/api/search/anime?q=…`, `/api/anime/popular|trending|recent`: lists.
//! - `/api/anime/{slug}`, `/api/anime/{slug}/episodes?offset=&limit=`: one
//!   entry per season ("Black Clover 2. Sezon" is its own anime).
//! - `/api/episode/{slug}`: the episode with its `videos` (fansub × host).
//! - `/api/watch/{videoId}`: plain text. For the site's own host (`AitrVip`,
//!   `hls: true`) a `/w/…` stream handle, valid for an hour and tied to the
//!   `wid` cookie the same response sets (the shared client keeps it, see
//!   `net::COOKIE_SITES`); its master playlist lists 1080p/720p/480p with
//!   public TS segments. Other hosts come back as
//!   `https://…/embed2/?id=<real embed>` and go through the embed resolver.
//!
//! Seasons are merged into one series: the card stands for the first season,
//! and the details collect "N. Sezon" entries as season N.

use std::collections::HashSet;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;
use url::Url;

use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;
use crate::net::ProviderRequest;
use crate::providers::common::{build_result, enc, variant_from};
use crate::providers::trait_def::MediaProvider;

pub struct TranimeizleProvider;

const BASE: &str = "https://www.tranimeizle.live";
const NAME: &str = "TRAnimeİzle";
/// The site's own HLS host.
const OWN_HOST: &str = "AitrVip";
/// Other hosts tried when the own host is missing, in order.
const EMBED_HOSTS: &[&str] = &["Ok.RU", "Sibnet", "MailRU"];
const MAX_OWN: usize = 3;
const MAX_EMBEDS: usize = 3;

static SEASON_TR_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)\s*[:\-–]?\s*(\d{1,2})\.\s*sezon\b.*$").unwrap());
static SEASON_EN_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)\s*[:\-–]?\s*(?:season\s+(\d{1,2})|(\d{1,2})(?:st|nd|rd|th)\s+season)\b.*$")
        .unwrap()
});

/// "Black Clover 2. Sezon" → ("Black Clover", 2); no marker → season 1.
fn split_season(title: &str) -> (String, u32) {
    let title = title.trim();
    if let Some(c) = SEASON_TR_RE.captures(title) {
        let n = c[1].parse().unwrap_or(1);
        return (title[..c.get(0).unwrap().start()].trim().to_string(), n);
    }
    if let Some(c) = SEASON_EN_RE.captures(title) {
        let n = c
            .get(1)
            .or_else(|| c.get(2))
            .and_then(|m| m.as_str().parse().ok())
            .unwrap_or(1);
        return (title[..c.get(0).unwrap().start()].trim().to_string(), n);
    }
    (title.to_string(), 1)
}

fn str_of(v: &Value) -> Option<String> {
    v.as_str()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn primary_title(anime: &Value) -> String {
    str_of(&anime["title"]["primary"])
        .or_else(|| str_of(&anime["title"]["romaji"]))
        .or_else(|| str_of(&anime["title"]["english"]))
        .unwrap_or_default()
}

fn strip_html(raw: &str) -> String {
    static TAG: Lazy<Regex> = Lazy::new(|| Regex::new(r"<[^>]+>").unwrap());
    static SPACE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());
    let text = TAG.replace_all(raw, " ");
    SPACE
        .replace_all(&net::decode_entities(&text), " ")
        .trim()
        .to_string()
}

fn anime_url(slug: &str) -> String {
    format!("{BASE}/anime/{slug}")
}

fn slug_of(url: &str) -> Option<String> {
    let parsed = Url::parse(url).ok()?;
    let slug = parsed.path_segments()?.rfind(|s| !s.is_empty())?;
    Some(slug.to_string())
}

/// A card for one season entry; the season marker is dropped from the titles.
fn card(anime: &Value) -> Option<(MediaItem, u32)> {
    let slug = str_of(&anime["slug"])?;
    let primary = primary_title(anime);
    if primary.is_empty() {
        return None;
    }
    let (base, season) = split_season(&primary);
    let english = str_of(&anime["title"]["english"]).map(|e| split_season(&e).0);
    let is_movie = anime["type"]
        .as_str()
        .is_some_and(|t| t.eq_ignore_ascii_case("movie"));
    // English titles match TMDB and the other sites better; the romaji stays
    // as the original title.
    let (title, original) = match english {
        Some(en) if !en.eq_ignore_ascii_case(&base) => (en, Some(base)),
        _ => (base, None),
    };
    let item = MediaItem {
        title,
        original_title: original,
        url: anime_url(&slug),
        poster: str_of(&anime["posterUrl"])
            .map(|p| net::absolute_url(&p, BASE))
            .unwrap_or_default(),
        year: anime["year"].as_u64().map(|y| y.to_string()),
        rating: anime["averageScore"]
            .as_f64()
            .filter(|s| *s > 0.0)
            .map(|s| format!("{:.1}", if s > 10.0 { s / 10.0 } else { s })),
        description: str_of(&anime["synopsis"]).map(|s| strip_html(&s)),
        media_type: if is_movie {
            MediaType::Movie
        } else {
            MediaType::Series
        },
        provider_name: NAME.into(),
        ..Default::default()
    };
    Some((item, season))
}

/// One card per series: later seasons fold into the first one found.
fn cards(list: &[Value]) -> Vec<MediaItem> {
    let mut out: Vec<(MediaItem, u32)> = Vec::new();
    for anime in list {
        let Some((item, season)) = card(anime) else {
            continue;
        };
        let key = (net::normalize_title(&item.title), item.media_type);
        match out
            .iter_mut()
            .find(|(c, _)| (net::normalize_title(&c.title), c.media_type) == key)
        {
            // Keep the earliest season's entry as the card.
            Some(existing) if season < existing.1 => *existing = (item, season),
            Some(_) => {}
            None => out.push((item, season)),
        }
    }
    out.into_iter().map(|(item, _)| item).collect()
}

async fn get_json(url: &str) -> Option<Value> {
    let resp = net::client()
        .get(url)
        .header("Referer", BASE)
        .header("Accept", "application/json")
        .send_site()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    resp.json().await.ok()
}

fn items(v: &Option<Value>) -> Vec<Value> {
    v.as_ref()
        .and_then(|j| j["items"].as_array().cloned())
        .unwrap_or_default()
}

async fn search_raw(query: &str) -> Vec<Value> {
    items(&get_json(&format!("{BASE}/api/search/anime?q={}", enc(query))).await)
}

/// Every episode of one season entry (the API pages by 100).
async fn season_episodes(slug: &str, season: u32) -> Vec<EpisodeItem> {
    let mut out = Vec::new();
    let mut offset = 0;
    loop {
        let page = get_json(&format!(
            "{BASE}/api/anime/{slug}/episodes?offset={offset}&limit=100"
        ))
        .await;
        let list = items(&page);
        for ep in &list {
            let (Some(ep_slug), Some(number)) = (str_of(&ep["slug"]), ep["number"].as_f64()) else {
                continue;
            };
            // Half episodes (12.5 recaps) have no place in season/episode numbering.
            if number.fract() != 0.0 || number < 0.0 {
                continue;
            }
            let number = number as u32;
            let name = str_of(&ep["naming"]["titleTr"])
                .or_else(|| str_of(&ep["naming"]["titleEn"]))
                .map(|n| format!("{number}. Bölüm · {n}"))
                .unwrap_or_else(|| format!("{number}. Bölüm"));
            out.push(EpisodeItem {
                title: name,
                url: format!("{BASE}/{ep_slug}"),
                season,
                episode: number,
            });
        }
        let more = page
            .as_ref()
            .and_then(|p| p["pagination"]["hasMore"].as_bool())
            .unwrap_or(false);
        if !more || list.is_empty() || offset >= 2000 {
            break;
        }
        offset += 100;
    }
    out
}

/// The text `/api/watch/{id}` answers: a stream handle path or an embed URL.
async fn watch_target(video_id: &str, page: &str) -> Option<String> {
    let resp = net::client()
        .get(format!("{BASE}/api/watch/{video_id}"))
        .header("Referer", page)
        .send_site()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body = resp.text().await.ok()?;
    let target = body.trim();
    if target.is_empty() || target.starts_with('<') || target.starts_with('{') {
        return None;
    }
    Some(net::absolute_url(target, BASE))
}

async fn own_variant(id: &str, fansub: &str, page: &str) -> Option<StreamVariant> {
    let target = watch_target(id, page).await?;
    Some(StreamVariant {
        label: format!("{NAME} · {fansub}"),
        stream_url: target,
        referer: page.to_string(),
        quality: "1080p HLS".into(),
        is_hls: true,
        subtitles: Vec::new(),
    })
}

/// `https://…/embed2/?id=https://ok.ru/videoembed/…` → the inner embed.
fn inner_embed(url: &str) -> String {
    Url::parse(url)
        .ok()
        .and_then(|u| {
            u.query_pairs()
                .find(|(k, _)| k == "id")
                .map(|(_, v)| v.into_owned())
        })
        .filter(|v| v.starts_with("http"))
        .unwrap_or_else(|| url.to_string())
}

#[async_trait::async_trait]
impl MediaProvider for TranimeizleProvider {
    fn id(&self) -> &'static str {
        "tranimeizle"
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
        cards(&search_raw(query).await)
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let (popular_url, trending_url, recent_url) = (
            format!("{BASE}/api/anime/popular?limit=60"),
            format!("{BASE}/api/anime/trending?limit=20"),
            format!("{BASE}/api/anime/recent?limit=24"),
        );
        let (popular, trending, recent) = tokio::join!(
            get_json(&popular_url),
            get_json(&trending_url),
            get_json(&recent_url),
        );
        let mut list: Vec<Value> = items(&trending)
            .into_iter()
            .map(|t| t["anime"].clone())
            .collect();
        list.extend(items(&popular));
        list.extend(items(&recent).into_iter().map(|r| r["anime"].clone()));
        cards(&list)
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let slug = slug_of(url)?;
        let anime = get_json(&format!("{BASE}/api/anime/{}", enc(&slug))).await?;
        let (mut item, season) = card(&anime)?;
        item.url = url.to_string();
        let (base, _) = split_season(&primary_title(&anime));

        // The other seasons are separate entries named "<base> N. Sezon".
        let mut seasons: Vec<(String, u32)> = vec![(slug.clone(), season)];
        if item.media_type == MediaType::Series {
            let base_norm = net::normalize_title(&base);
            for other in search_raw(&base).await {
                let Some(other_slug) = str_of(&other["slug"]) else {
                    continue;
                };
                if other["type"]
                    .as_str()
                    .is_some_and(|t| t.eq_ignore_ascii_case("movie"))
                {
                    continue;
                }
                let (other_base, n) = split_season(&primary_title(&other));
                if net::normalize_title(&other_base) == base_norm
                    && !seasons.iter().any(|(s, m)| *s == other_slug || *m == n)
                {
                    seasons.push((other_slug, n));
                }
            }
        }
        seasons.sort_by_key(|(_, n)| *n);
        let lists = join_all(seasons.iter().map(|(s, n)| {
            season_episodes(
                s,
                if item.media_type == MediaType::Movie {
                    1
                } else {
                    *n
                },
            )
        }))
        .await;
        let mut seen = HashSet::new();
        item.episodes = lists
            .into_iter()
            .flatten()
            .filter(|e| seen.insert((e.season, e.episode)))
            .collect();
        item.episodes.sort_by_key(|e| (e.season, e.episode));
        Some(item)
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut page = url.to_string();
        if page.contains("/anime/") {
            // A film (or a series card): its first episode.
            page = self
                .get_details(url)
                .await?
                .episodes
                .into_iter()
                .next()?
                .url;
        }
        let slug = slug_of(&page)?;
        let episode = get_json(&format!("{BASE}/api/episode/{}", enc(&slug))).await?;
        let videos = episode["videos"].as_array().cloned().unwrap_or_default();
        let page_ref = page.as_str();

        let mut seen_fansubs = HashSet::new();
        let own: Vec<(String, String)> = videos
            .iter()
            .filter(|v| v["providerName"].as_str() == Some(OWN_HOST))
            .filter_map(|v| {
                let id = str_of(&v["id"])?;
                let fansub = str_of(&v["fansubName"]).unwrap_or_else(|| NAME.into());
                seen_fansubs.insert(fansub.clone()).then_some((id, fansub))
            })
            .take(MAX_OWN)
            .collect();
        let embeds: Vec<(String, String)> = EMBED_HOSTS
            .iter()
            .flat_map(|host| {
                videos
                    .iter()
                    .filter(move |v| v["providerName"].as_str() == Some(host))
            })
            .filter_map(|v| {
                let id = str_of(&v["id"])?;
                let host = str_of(&v["providerName"]).unwrap_or_default();
                let fansub = str_of(&v["fansubName"]).unwrap_or_default();
                Some((id, format!("{host} · {fansub}")))
            })
            .take(MAX_EMBEDS)
            .collect();

        // The first `/api/watch` sets the `wid` cookie its handle is tied to.
        // Asked in parallel without one, every answer would set a different
        // cookie and only the last handle would open, so one goes first.
        let warmed = match own.first() {
            Some((id, fansub)) => own_variant(id, fansub, page_ref).await,
            None => None,
        };
        let own_tasks = own
            .iter()
            .skip(1)
            .map(|(id, fansub)| own_variant(id, fansub, page_ref));
        let embed_tasks = embeds.into_iter().map(|(id, label)| async move {
            let target = watch_target(&id, page_ref).await?;
            let res = net::resolve_embed(&inner_embed(&target), page_ref).await?;
            Some(variant_from(res, &label))
        });
        let (own, embedded) = tokio::join!(join_all(own_tasks), join_all(embed_tasks));
        build_result(
            std::iter::once(warmed)
                .chain(own)
                .chain(embedded)
                .flatten()
                .collect(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seasons_split_off() {
        assert_eq!(
            split_season("Black Clover 2. Sezon"),
            ("Black Clover".into(), 2)
        );
        assert_eq!(
            split_season("Sousou no Frieren 2nd Season"),
            ("Sousou no Frieren".into(), 2)
        );
        assert_eq!(
            split_season("Frieren: Beyond Journey's End Season 2"),
            ("Frieren: Beyond Journey's End".into(), 2)
        );
        assert_eq!(split_season("One Piece"), ("One Piece".into(), 1));
    }

    #[test]
    fn embed_wrapper_unwraps() {
        assert_eq!(
            inner_embed("https://luffytra2.top/embed2/?id=https://ok.ru/videoembed/18896781249053"),
            "https://ok.ru/videoembed/18896781249053"
        );
        assert_eq!(
            inner_embed("https://ok.ru/videoembed/1"),
            "https://ok.ru/videoembed/1"
        );
    }

    #[test]
    fn seasons_fold_into_one_card() {
        let list: Vec<Value> = serde_json::from_str(
            r#"[
              {"slug":"bc-2","title":{"primary":"Black Clover 2. Sezon","english":"Black Clover Season 2"},"type":"TV"},
              {"slug":"bc","title":{"primary":"Black Clover","english":"Black Clover"},"type":"TV"}
            ]"#,
        )
        .unwrap();
        let out = cards(&list);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].title, "Black Clover");
        assert!(out[0].url.ends_with("/anime/bc"));
    }

    #[tokio::test]
    #[ignore = "network"]
    async fn live_episode_has_streams() {
        let p = TranimeizleProvider;
        let found = p.search("black clover").await;
        assert!(!found.is_empty());
        let details = p.get_details(&found[0].url).await.unwrap();
        assert!(details.episodes.len() > 100, "{}", details.episodes.len());
        let res = p.extract_stream(&details.episodes[0].url).await.unwrap();
        assert!(!res.sources.is_empty());
        // The handle only opens with the `wid` cookie the shared client kept.
        let master = net::client()
            .get(&res.stream_url)
            .send_site()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(master.starts_with("#EXTM3U"), "{master}");
        let variant = master.lines().find(|l| l.starts_with("/w/")).unwrap();
        let media = net::client()
            .get(net::absolute_url(variant, BASE))
            .send_site()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(media.contains("#EXTINF"), "{media}");
    }
}

#[cfg(test)]
mod live_seasons {
    use super::*;

    #[tokio::test]
    #[ignore = "network"]
    async fn frieren_seasons_merge() {
        let p = TranimeizleProvider;
        let found = p.search("frieren").await;
        let main = found
            .iter()
            .find(|i| i.title.starts_with("Frieren") && !i.title.contains("Mini"))
            .unwrap();
        let d = p.get_details(&main.url).await.unwrap();
        let seasons: HashSet<u32> = d.episodes.iter().map(|e| e.season).collect();
        println!("{} {:?} {}", d.title, seasons, d.episodes.len());
        assert!(seasons.contains(&1) && seasons.contains(&2));
    }
}
