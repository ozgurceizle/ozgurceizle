//! AnimeciX: Türkçe altyazılı anime. Sitenin kendi açık JSON uçları kullanılır.
//!
//! - Arama: `/secure/search/<q>?limit=`.
//! - Bölümler: `/secure/related-videos?titleId&season&episode=1&videoId=0` bir
//!   sezonun bölümlerini (ve komşu sezonların birer bölümünü) verir; sonraki
//!   sezon göründükçe sıradaki sezonlar da istenir.
//! - Oynatma: bölümün videoları (`/secure/episode-videos`); filmlerde
//!   `/secure/videos?titleId` listesindeki `full` videolar. Tau Video gömmeleri
//!   `/api/video/<id>` ile doğrudan MP4'e çözülür, ötekiler (Sibnet, Uqload…)
//!   genel çözücüye gider.
//!
//! Adresler sitenin kendi sayfa adresleridir:
//! `https://animecix.tv/titles/<id>/<ad>/season/<s>/episode/<e>`.

use std::collections::{BTreeMap, HashSet};

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;

const BASE: &str = "https://animecix.tv";
const NAME: &str = "AnimeciX";
const TAU: &str = "https://tau-video.xyz";
/// Sezonlar bu kadarlık gruplar halinde, eşzamanlı istenir.
const SEASON_BATCH: u32 = 4;
const MAX_SEASONS: u32 = 40;

static TITLE_URL: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"/titles/(\d+)(?:/[^/?#]*)?(?:/season/(\d+)/episode/(\d+))?").unwrap()
});
static TAU_ID: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)tau-video\.[a-z]+/embed/([A-Za-z0-9]+)").unwrap());

pub struct AnimecixProvider;

fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.to_lowercase().chars() {
        let c = match c {
            'ç' => 'c',
            'ğ' => 'g',
            'ı' => 'i',
            'ö' => 'o',
            'ş' => 's',
            'ü' => 'u',
            c => c,
        };
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_matches('-').to_string()
}

fn title_url(id: u64, name: &str) -> String {
    format!("{BASE}/titles/{id}/{}", slug(name))
}

/// `(title id, season, episode)`; season/episode absent for the title page.
fn parse_url(url: &str) -> Option<(u64, Option<(u32, u32)>)> {
    let c = TITLE_URL.captures(url)?;
    let id = c[1].parse().ok()?;
    let ep = match (c.get(2), c.get(3)) {
        (Some(s), Some(e)) => Some((s.as_str().parse().ok()?, e.as_str().parse().ok()?)),
        _ => None,
    };
    Some((id, ep))
}

fn title_item(r: &Value) -> Option<MediaItem> {
    let id = r["id"].as_u64()?;
    let name = r["name"].as_str()?.trim();
    if name.is_empty() {
        return None;
    }
    let series = r["is_series"].as_bool().unwrap_or(true);
    let english = r["name_english"].as_str().unwrap_or("").trim();
    Some(MediaItem {
        url: title_url(id, name),
        title: name.to_string(),
        original_title: (!english.is_empty() && english != name).then(|| english.to_string()),
        poster: r["poster"].as_str().unwrap_or("").to_string(),
        year: r["year"].as_u64().map(|y| y.to_string()),
        description: r["description"]
            .as_str()
            .filter(|d| !d.is_empty())
            .map(str::to_string),
        media_type: if series {
            MediaType::Series
        } else {
            MediaType::Movie
        },
        provider_name: NAME.into(),
        ..Default::default()
    })
}

fn parse_search(json: &str) -> Vec<MediaItem> {
    let Ok(v) = crate::net::parse_json(json) else {
        return Vec::new();
    };
    v["results"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(title_item)
        .collect()
}

/// Son eklenen bölümlerin dizileri (bir dizi bir kez).
fn parse_latest(json: &str) -> Vec<MediaItem> {
    let Ok(v) = crate::net::parse_json(json) else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    v["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|e| {
            let id = e["title_id"].as_u64()?;
            let name = e["title_name"].as_str()?.trim();
            if name.is_empty() || !seen.insert(id) {
                return None;
            }
            Some(MediaItem {
                url: title_url(id, name),
                title: name.to_string(),
                poster: e["title_poster"].as_str().unwrap_or("").to_string(),
                media_type: MediaType::Series,
                provider_name: NAME.into(),
                ..Default::default()
            })
        })
        .collect()
}

/// `related-videos` listesinden sıralı, tekil bölümler. Bölüm adı
/// (`description`) varsa başlığa eklenir.
fn parse_episodes(json: &str, base_url: &str) -> Vec<EpisodeItem> {
    let Ok(v) = crate::net::parse_json(json) else {
        return Vec::new();
    };
    let eps = v["videos"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|x| {
            let s = x["season_num"].as_u64()? as u32;
            let e = x["episode_num"].as_u64()? as u32;
            let name = x["description"].as_str().unwrap_or("").trim();
            (s >= 1 && e >= 1).then(|| EpisodeItem {
                title: if name.is_empty() {
                    format!("{s}. Sezon {e}. Bölüm")
                } else {
                    format!("{s}. Sezon {e}. Bölüm · {name}")
                },
                url: format!("{base_url}/season/{s}/episode/{e}"),
                season: s,
                episode: e,
            })
        });
    merge_episodes(eps)
}

/// `(sezon, bölüm)` başına tek kayıt, sıralı.
fn merge_episodes(eps: impl IntoIterator<Item = EpisodeItem>) -> Vec<EpisodeItem> {
    let mut map: BTreeMap<(u32, u32), EpisodeItem> = BTreeMap::new();
    for ep in eps {
        map.entry((ep.season, ep.episode)).or_insert(ep);
    }
    map.into_values().collect()
}

/// Video kayıtları → `(gömme adresi, etiket, video kimliği)`; Tau önce.
fn videos_from<'a>(list: impl IntoIterator<Item = &'a Value>) -> Vec<(String, String, u64)> {
    let mut out: Vec<(String, String, u64)> = list
        .into_iter()
        .filter_map(|v| {
            let url = v["url"].as_str()?.trim();
            if url.is_empty() || net::is_youtube_url(url) {
                return None;
            }
            let host = v["name"].as_str().unwrap_or("Kaynak").trim();
            let team = v["extra"].as_str().unwrap_or("").trim();
            let label = if team.is_empty() {
                host.to_string()
            } else {
                let short: String = team.chars().take(40).collect();
                format!("{host} · {short}")
            };
            Some((url.to_string(), label, v["id"].as_u64().unwrap_or(0)))
        })
        .collect();
    out.sort_by_key(|(u, _, _)| !TAU_ID.is_match(u));
    out
}

/// Bölümün videoları: `(gömme adresi, etiket, video kimliği)`; Tau önce.
fn parse_videos(json: &str) -> Vec<(String, String, u64)> {
    let Ok(Value::Array(list)) = crate::net::parse_json(json) else {
        return Vec::new();
    };
    videos_from(&list)
}

/// Filmin videoları: `/secure/videos` listesindeki `full` kayıtlar (fragmanlar hariç).
fn parse_movie_videos(json: &str) -> Vec<(String, String, u64)> {
    let Ok(v) = crate::net::parse_json(json) else {
        return Vec::new();
    };
    videos_from(
        v["pagination"]["data"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|x| x["category"].as_str() == Some("full") && x["season_num"].is_null()),
    )
}

/// Tau Video `api/video` cevabı → en yüksek iki kalite (MP4).
fn parse_tau(json: &str, label: &str) -> Vec<StreamVariant> {
    let Ok(v) = crate::net::parse_json(json) else {
        return Vec::new();
    };
    let mut urls: Vec<(u32, String, String)> = v["urls"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|u| {
            let url = u["url"].as_str()?.to_string();
            if !url.starts_with("http") {
                return None;
            }
            let q = u["label"].as_str().unwrap_or("").to_string();
            let n = q.trim_end_matches(['p', 'P']).parse().unwrap_or(0);
            Some((n, q, url))
        })
        .collect();
    urls.sort_by_key(|a| std::cmp::Reverse(a.0));
    urls.truncate(2);
    urls.into_iter()
        .map(|(_, q, url)| StreamVariant {
            label: if q.is_empty() {
                label.to_string()
            } else {
                format!("{label} · {q}")
            },
            quality: if q.is_empty() { "MP4".into() } else { q },
            is_hls: false,
            referer: format!("{TAU}/"),
            subtitles: Vec::new(),
            stream_url: url,
        })
        .collect()
}

async fn api(path: &str) -> Option<String> {
    net::get_html(&format!("{BASE}/{path}"), Some(BASE)).await
}

async fn episode_videos(id: u64, season: u32, episode: u32) -> Vec<(String, String, u64)> {
    let path = format!("secure/episode-videos?titleId={id}&season={season}&episode={episode}");
    api(&path)
        .await
        .map(|j| parse_videos(&j))
        .unwrap_or_default()
}

async fn movie_videos(id: u64) -> Vec<(String, String, u64)> {
    api(&format!("secure/videos?titleId={id}"))
        .await
        .map(|j| parse_movie_videos(&j))
        .unwrap_or_default()
}

async fn season_episodes(id: u64, season: u32, base_url: &str) -> Vec<EpisodeItem> {
    let path = format!("secure/related-videos?episode=1&season={season}&titleId={id}&videoId=0");
    api(&path)
        .await
        .map(|j| parse_episodes(&j, base_url))
        .unwrap_or_default()
}

/// Bütün sezonlar. Bir sezonun cevabı sonraki sezonun ilk bölümünü de
/// taşır; o göründükçe sıradaki grup istenir.
async fn all_episodes(id: u64, base_url: &str, first: Vec<EpisodeItem>) -> Vec<EpisodeItem> {
    let mut eps = first;
    let mut next = 2;
    while next <= MAX_SEASONS && eps.iter().any(|e| e.season >= next) {
        let batch = (next..next + SEASON_BATCH).map(|s| season_episodes(id, s, base_url));
        eps.extend(join_all(batch).await.into_iter().flatten());
        next += SEASON_BATCH;
    }
    merge_episodes(eps)
}

async fn resolve_video(embed: String, label: String) -> Vec<StreamVariant> {
    if let Some(id) = TAU_ID.captures(&embed).map(|c| c[1].to_string()) {
        let url = format!("{TAU}/api/video/{id}");
        return match net::get_html(&url, Some(&embed)).await {
            Some(j) => parse_tau(&j, &label),
            None => Vec::new(),
        };
    }
    net::resolve_embed(&embed, &format!("{BASE}/"))
        .await
        .map(|r| vec![variant_from(r, &label)])
        .unwrap_or_default()
}

#[async_trait::async_trait]
impl MediaProvider for AnimecixProvider {
    fn id(&self) -> &'static str {
        "animecix"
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
        match api(&format!("secure/search/{}?limit=20", enc(query))).await {
            Some(j) => parse_search(&j),
            None => Vec::new(),
        }
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        match api("secure/web/last-episodes?page=1").await {
            Some(j) => parse_latest(&j),
            None => Vec::new(),
        }
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let (id, _) = parse_url(url)?;
        let base_url = url.split("/season/").next().unwrap_or(url).to_string();
        let name = base_url.rsplit('/').next().unwrap_or("").replace('-', " ");
        let mut item = MediaItem {
            url: base_url.clone(),
            title: name,
            media_type: MediaType::Series,
            provider_name: NAME.into(),
            ..Default::default()
        };
        // Ad, afiş ve açıklama: adresteki adla arayıp aynı kimliği seç.
        // İlk sezonun bölümleri aynı anda istenir.
        let search_path = format!("secure/search/{}?limit=20", enc(&item.title));
        let (found, first) = tokio::join!(api(&search_path), season_episodes(id, 1, &base_url));
        if let Some(found) = found
            .map(|j| parse_search(&j))
            .and_then(|list| list.into_iter().find(|i| i.url == base_url))
        {
            item = MediaItem {
                episodes: Vec::new(),
                ..found
            };
        }
        if first.is_empty() {
            // Bölümü olmayan başlık: film mi?
            if movie_videos(id).await.is_empty() {
                return None;
            }
            item.media_type = MediaType::Movie;
            return Some(item);
        }
        item.media_type = MediaType::Series;
        item.episodes = all_episodes(id, &base_url, first).await;
        Some(item)
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let (id, ep) = parse_url(url)?;
        let videos = match ep {
            Some((s, e)) => episode_videos(id, s, e).await,
            None => {
                let movie = movie_videos(id).await;
                if movie.is_empty() {
                    episode_videos(id, 1, 1).await
                } else {
                    movie
                }
            }
        };
        let tasks = videos
            .into_iter()
            .take(5)
            .map(|(u, label, _)| resolve_video(u, label));
        let variants: Vec<StreamVariant> = join_all(tasks).await.into_iter().flatten().collect();
        build_result(variants)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_round_trip() {
        assert_eq!(
            title_url(11130, "Sousou no Frieren: ●● no Mahou"),
            "https://animecix.tv/titles/11130/sousou-no-frieren-no-mahou"
        );
        assert_eq!(
            parse_url("https://animecix.tv/titles/11130/sousou-no-frieren"),
            Some((11130, None))
        );
        assert_eq!(
            parse_url("https://animecix.tv/titles/11130/x/season/2/episode/7"),
            Some((11130, Some((2, 7))))
        );
        assert!(parse_url("https://animecix.tv/").is_none());
    }

    #[test]
    fn search_results() {
        let json = r#"{"results":[
            {"id":11130,"name":"Sousou no Frieren","name_english":"Frieren: Beyond Journey's End","year":2023,"is_series":true,"poster":"https://image.tmdb.org/p.jpg","description":"On yıl"},
            {"id":5,"name":"Kimi no Na wa.","name_english":"Kimi no Na wa.","year":2016,"is_series":false,"poster":""},
            {"id":6,"name":"  "}]}"#;
        let items = parse_search(json);
        assert_eq!(items.len(), 2);
        assert_eq!(
            items[0].url,
            "https://animecix.tv/titles/11130/sousou-no-frieren"
        );
        assert_eq!(items[0].media_type, MediaType::Series);
        assert_eq!(
            items[0].original_title.as_deref(),
            Some("Frieren: Beyond Journey's End")
        );
        assert_eq!(items[0].year.as_deref(), Some("2023"));
        assert_eq!(items[1].media_type, MediaType::Movie);
        assert!(items[1].original_title.is_none());
    }

    #[test]
    fn latest_and_episodes() {
        let latest = r#"{"data":[{"title_id":1,"title_name":"A","title_poster":"p"},{"title_id":1,"title_name":"A"},{"title_id":2,"title_name":"B"}]}"#;
        assert_eq!(parse_latest(latest).len(), 2);
        let rel = r#"{"videos":[{"season_num":1,"episode_num":2},{"season_num":1,"episode_num":1},{"season_num":1,"episode_num":1},{"season_num":2,"episode_num":1},{"season_num":0,"episode_num":0}]}"#;
        let eps = parse_episodes(rel, "https://animecix.tv/titles/1/a");
        assert_eq!(eps.len(), 3);
        assert_eq!(
            eps[0].url,
            "https://animecix.tv/titles/1/a/season/1/episode/1"
        );
        assert_eq!((eps[2].season, eps[2].episode), (2, 1));
        // Bölüm adı ve numarasız (özel) kayıt.
        let named = r#"{"videos":[{"season_num":4,"episode_num":null},{"season_num":1,"episode_num":1,"description":" Yeniden doğmuş "}]}"#;
        let eps = parse_episodes(named, "https://animecix.tv/titles/1/a");
        assert_eq!(eps.len(), 1);
        assert_eq!(eps[0].title, "1. Sezon 1. Bölüm · Yeniden doğmuş");
    }

    #[test]
    fn movie_videos_skip_trailers() {
        let json = r#"{"pagination":{"data":[
            {"id":1,"name":"X - trailer","url":"https://youtube.com/embed/a","category":"trailer","season_num":null},
            {"id":2,"name":"Sibnet","extra":"Ekip","url":"https://video.sibnet.ru/shell.php?videoid=1","category":"full","season_num":null},
            {"id":3,"name":"Tau Video","extra":"","url":"https://tau-video.xyz/embed/abc","category":"full","season_num":null},
            {"id":4,"name":"Tau Video","url":"https://tau-video.xyz/embed/ep","category":"full","season_num":1}]}}"#;
        let v = parse_movie_videos(json);
        assert_eq!(v.len(), 2);
        assert_eq!((v[0].1.as_str(), v[0].2), ("Tau Video", 3));
        assert_eq!(v[1].1, "Sibnet · Ekip");
        assert!(parse_movie_videos("{}").is_empty());
    }

    #[test]
    fn videos_and_tau() {
        let json = r#"[
            {"id":2,"name":"Sibnet","extra":"Ekip","url":"https://video.sibnet.ru/shell.php?videoid=1"},
            {"id":1,"name":"Tau Video","extra":"","url":"https://tau-video.xyz/embed/abc123"},
            {"id":3,"name":"Bos","url":""}]"#;
        let v = parse_videos(json);
        assert_eq!(v.len(), 2);
        assert_eq!(v[0].1, "Tau Video");
        assert_eq!(v[1].1, "Sibnet · Ekip");
        let tau = r#"{"urls":[{"label":"480p","url":"https://a.example/480.mp4"},{"label":"1080p","url":"https://b.example/1080.mp4"},{"label":"x","url":"ftp://no"}]}"#;
        let s = parse_tau(tau, "Tau Video");
        assert_eq!(s.len(), 2);
        assert_eq!(s[0].stream_url, "https://b.example/1080.mp4");
        assert_eq!(s[0].label, "Tau Video · 1080p");
        assert!(!s[0].is_hls);
        assert_eq!(s[0].referer, "https://tau-video.xyz/");
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_frieren() {
        let found = AnimecixProvider.search("frieren").await;
        let first = found.first().expect("arama boş").clone();
        let item = AnimecixProvider
            .get_details(&first.url)
            .await
            .expect("ayrıntı yok");
        assert!(item.episodes.len() >= 10, "{}", item.episodes.len());
        let res = AnimecixProvider
            .extract_stream(&item.episodes[0].url)
            .await
            .expect("akış yok");
        println!("{:#?}", res.sources);
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_seasons_and_movie() {
        // Çok sezonlu dizi: her sezon ayrı istenir.
        let started = std::time::Instant::now();
        let item = AnimecixProvider
            .get_details("https://animecix.tv/titles/8613/tokyo-revengers")
            .await
            .expect("ayrıntı yok");
        let seasons: HashSet<u32> = item.episodes.iter().map(|e| e.season).collect();
        println!(
            "{}: {} bölüm, sezonlar {seasons:?}, {:?}",
            item.title,
            item.episodes.len(),
            started.elapsed()
        );
        assert!(seasons.len() >= 4, "{seasons:?}");
        assert!(item.episodes.len() >= 60, "{}", item.episodes.len());

        let url = "https://animecix.tv/titles/10338/tokyo-godfathers";
        let film = AnimecixProvider.get_details(url).await.expect("film yok");
        assert_eq!(film.media_type, MediaType::Movie);
        let res = AnimecixProvider
            .extract_stream(url)
            .await
            .expect("film akışı yok");
        println!(
            "film: {:?}",
            res.sources.iter().map(|s| &s.label).collect::<Vec<_>>()
        );
    }
}
