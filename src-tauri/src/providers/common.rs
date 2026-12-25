//! Shared helpers for provider implementations.
//!
//! `scraper::Html` is not `Send`, so every provider parses HTML inside a plain
//! (non-async) function that returns owned data, and only then awaits network
//! calls. The helpers here keep that pattern short.

use std::collections::HashSet;
use std::future::Future;
use std::time::Duration;

use futures::stream::{FuturesUnordered, StreamExt};
use once_cell::sync::Lazy;
use regex::Regex;
use scraper::{ElementRef, Html, Selector};

use crate::models::{StreamResult, StreamVariant, SubtitleTrack};
use crate::net;

const TAU_BASE: &str = "https://tau-video.xyz";
static TAU_EMBED_ID: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)tau-video\.[a-z]+/embed/([A-Za-z0-9]+)").unwrap());

/// Parses a CSS selector, panicking on programmer error (selectors are static).
pub fn sel(css: &str) -> Selector {
    Selector::parse(css).unwrap_or_else(|e| panic!("invalid selector `{css}`: {e:?}"))
}

pub fn doc(html: &str) -> Html {
    Html::parse_document(html)
}

/// Inner text with whitespace collapsed.
pub fn text_of(el: &ElementRef<'_>) -> String {
    el.text()
        .collect::<Vec<_>>()
        .join(" ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn attr(el: &ElementRef<'_>, name: &str) -> String {
    el.value().attr(name).unwrap_or("").trim().to_string()
}

pub fn first<'a>(root: &ElementRef<'a>, css: &str) -> Option<ElementRef<'a>> {
    root.select(&sel(css)).next()
}

pub fn doc_first<'a>(d: &'a Html, css: &str) -> Option<ElementRef<'a>> {
    d.select(&sel(css)).next()
}

/// Returns `data-src` / `src` (in that order) of an iframe-like element.
pub fn iframe_src(el: &ElementRef<'_>) -> String {
    for a in ["data-src", "data-lazy-src", "src"] {
        let v = attr(el, a);
        if !v.is_empty() && !v.eq_ignore_ascii_case("about:blank") {
            return v;
        }
    }
    String::new()
}

pub fn image_of(el: Option<ElementRef<'_>>, base: &str) -> String {
    el.map(|e| net::get_image_src(&e, base)).unwrap_or_default()
}

pub fn enc(q: &str) -> String {
    urlencoding::encode(q).into_owned()
}

pub fn variant_from(res: StreamResult, label: &str) -> StreamVariant {
    StreamVariant {
        label: label.to_string(),
        stream_url: res.stream_url,
        referer: res.referer,
        quality: res.quality,
        is_hls: res.is_hls,
        subtitles: res.subtitles,
    }
}

pub fn guess_is_hls(url: &str) -> bool {
    net::guess_is_hls(url)
}

/// Dedupes variants by stream URL and builds a `StreamResult` from the first one.
pub fn build_result(variants: Vec<StreamVariant>) -> Option<StreamResult> {
    let mut seen = HashSet::new();
    let variants: Vec<StreamVariant> = variants
        .into_iter()
        .filter(|v| !v.stream_url.is_empty() && seen.insert(v.stream_url.to_ascii_lowercase()))
        .collect();
    let primary = variants.first()?.clone();
    let all_subs: Vec<SubtitleTrack> =
        net::normalize_subtitles(variants.iter().flat_map(|v| v.subtitles.clone()).collect());
    Some(StreamResult {
        stream_url: primary.stream_url,
        referer: primary.referer,
        quality: primary.quality,
        is_hls: primary.is_hls,
        subtitles: if primary.subtitles.is_empty() {
            all_subs
        } else {
            primary.subtitles
        },
        sources: variants,
    })
}

/// Bir oynatıcı adresinin çözülmesi için en uzun bekleme.
pub const EMBED_LIMIT: Duration = Duration::from_secs(12);
/// İlk kaynak bulununca ötekilere tanınan ek süre.
pub const EMBED_GRACE: Duration = Duration::from_secs(5);

/// Görevleri birlikte çalıştırır, sonuçları giriş sırasıyla döndürür.
/// `limit` içinde bitmeyen ya da ilk başarılı sonuçtan `grace` sonra hâlâ
/// süren görev bırakılır (`None`): yavaş bir sunucu hazır kaynağı bekletmez.
pub async fn join_some_within<T, F>(
    tasks: Vec<F>,
    limit: Duration,
    grace: Duration,
) -> Vec<Option<T>>
where
    F: Future<Output = Option<T>>,
{
    let mut out: Vec<Option<T>> = tasks.iter().map(|_| None).collect();
    let mut pending: FuturesUnordered<_> = tasks
        .into_iter()
        .enumerate()
        .map(|(i, f)| async move { (i, f.await) })
        .collect();
    let mut deadline = tokio::time::Instant::now() + limit;
    while let Ok(Some((i, res))) = tokio::time::timeout_at(deadline, pending.next()).await {
        if res.is_some() {
            deadline = deadline.min(tokio::time::Instant::now() + grace);
        }
        out[i] = res;
    }
    out
}

/// A height in a label or file name ("1080p", "Full HD 720", "4K") as "1080p".
pub fn quality_from_label(text: &str) -> Option<String> {
    static HEIGHT: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"(?i)(?:^|[^0-9])(2160|1440|1080|720|576|480|360|240|144)p?(?:[^0-9]|$)")
            .unwrap()
    });
    if let Some(c) = HEIGHT.captures(text) {
        return Some(format!("{}p", &c[1]));
    }
    let l = text.to_ascii_lowercase();
    (l.contains("4k") || l.contains("uhd")).then(|| "2160p".to_string())
}

/// Resolves `(embed_url, label)` candidates in parallel with the universal
/// embed resolver and merges the successes. A host that does not answer
/// within [`EMBED_LIMIT`] is left out.
pub async fn resolve_candidates(
    candidates: Vec<(String, String)>,
    referer: &str,
    max: usize,
) -> Option<StreamResult> {
    let tasks: Vec<_> = candidates
        .into_iter()
        .take(max)
        .map(|(u, label)| async move {
            net::resolve_embed(&u, referer)
                .await
                .map(|r| variant_from(r, &label))
        })
        .collect();
    let variants: Vec<StreamVariant> = join_some_within(tasks, EMBED_LIMIT, EMBED_GRACE)
        .await
        .into_iter()
        .flatten()
        .collect();
    build_result(variants)
}

/// Adds an absolute URL to `out` if it is new, non-empty and not YouTube.
pub fn push_embed(
    out: &mut Vec<(String, String)>,
    seen: &mut HashSet<String>,
    raw: &str,
    base: &str,
    label: impl Into<String>,
) -> bool {
    let abs = net::absolute_url(raw, base);
    if abs.is_empty() || net::is_youtube_url(&abs) || !seen.insert(abs.to_ascii_lowercase()) {
        return false;
    }
    out.push((abs, label.into()));
    true
}

/// Tau Video `/api/video/<id>` yanıtını en yüksek iki MP4 kalitesine çevirir.
pub fn parse_tau_video(json: &str, label: &str) -> Vec<StreamVariant> {
    let Ok(v) = net::parse_json(json) else {
        return Vec::new();
    };
    let mut urls: Vec<(u32, String, String)> = v["urls"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|u| {
            let url = u["url"].as_str()?.trim().to_string();
            if !(url.starts_with("http://") || url.starts_with("https://")) {
                return None;
            }
            let quality = u["label"].as_str().unwrap_or("").trim().to_string();
            let height = quality
                .trim_end_matches(['p', 'P'])
                .parse::<u32>()
                .unwrap_or(0);
            Some((height, quality, url))
        })
        .collect();
    urls.sort_by_key(|a| std::cmp::Reverse(a.0));
    urls.truncate(2);
    urls.into_iter()
        .map(|(_, q, stream_url)| StreamVariant {
            label: if q.is_empty() {
                label.to_string()
            } else {
                format!("{label} · {q}")
            },
            quality: if q.is_empty() { "MP4".into() } else { q },
            is_hls: false,
            referer: format!("{TAU_BASE}/"),
            subtitles: Vec::new(),
            stream_url,
        })
        .collect()
}

/// `tau-video.<tld>/embed/<id>` gömmesini `/api/video/<id>` üzerinden MP4'e çözer.
pub async fn resolve_tau_video(embed_url: &str, label: &str) -> Vec<StreamVariant> {
    let Some(id) = TAU_EMBED_ID.captures(embed_url).map(|c| c[1].to_string()) else {
        return Vec::new();
    };
    let api_url = format!("{TAU_BASE}/api/video/{id}");
    // Aynı anda gelen altı-sekiz istekten biri 429 alıyor (bir bölümün bütün
    // çevirmen grupları birlikte sorulur): en çok iki istek, 429/boş yanıtta
    // kısa aradan sonra bir deneme daha.
    static GATE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let _slot = GATE.acquire().await.ok();
    for attempt in 0..2 {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(700)).await;
        }
        if let Some(json) = net::get_html(&api_url, Some(embed_url)).await {
            let variants = parse_tau_video(&json, label);
            if !variants.is_empty() {
                return variants;
            }
        }
    }
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tau_video_variants() {
        let json = r#"{"urls":[
            {"label":"480p","url":"https://a.example/480.mp4"},
            {"label":"1080p","url":"https://b.example/1080.mp4"},
            {"label":"720p","url":"https://c.example/720.mp4"},
            {"label":"bad","url":"ftp://no.example/v.mp4"}
        ]}"#;
        let variants = parse_tau_video(json, "Tau Video");
        assert_eq!(variants.len(), 2);
        assert_eq!(variants[0].stream_url, "https://b.example/1080.mp4");
        assert_eq!(variants[0].label, "Tau Video · 1080p");
        assert_eq!(variants[0].quality, "1080p");
        assert!(!variants[0].is_hls);
        assert_eq!(variants[0].referer, "https://tau-video.xyz/");
        assert_eq!(variants[1].stream_url, "https://c.example/720.mp4");

        assert!(parse_tau_video("not json", "Tau").is_empty());
        assert!(parse_tau_video(r#"{"urls":[]}"#, "Tau").is_empty());
    }

    #[test]
    fn reads_quality_from_labels() {
        assert_eq!(quality_from_label("1080p").as_deref(), Some("1080p"));
        assert_eq!(quality_from_label("Full HD 720").as_deref(), Some("720p"));
        assert_eq!(quality_from_label("film_480p.mp4").as_deref(), Some("480p"));
        assert_eq!(quality_from_label("4K Dublaj").as_deref(), Some("2160p"));
        assert_eq!(quality_from_label("Türkçe Dublaj"), None);
        // Bir kimliğin içindeki rakamlar kalite değildir.
        assert_eq!(quality_from_label("id=17206774467238"), None);
    }

    #[tokio::test]
    async fn slow_task_does_not_hold_a_ready_one() {
        let task = |ms: u64, value: Option<u32>| async move {
            tokio::time::sleep(Duration::from_millis(ms)).await;
            value
        };
        let started = std::time::Instant::now();
        let out = join_some_within(
            vec![
                task(5_000, Some(1)),
                task(10, Some(2)),
                task(20, None),
                task(60, Some(4)),
            ],
            Duration::from_secs(3),
            Duration::from_millis(300),
        )
        .await;
        // Sıra korunur; yavaş görev düşer, ek süre içinde biten kalır.
        assert_eq!(out, vec![None, Some(2), None, Some(4)]);
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[tokio::test]
    async fn limit_applies_when_nothing_succeeds() {
        let task = |ms: u64| async move {
            tokio::time::sleep(Duration::from_millis(ms)).await;
            None::<u32>
        };
        let started = std::time::Instant::now();
        let out = join_some_within(
            vec![task(5_000), task(10)],
            Duration::from_millis(200),
            Duration::from_millis(50),
        )
        .await;
        assert_eq!(out, vec![None, None]);
        assert!(started.elapsed() < Duration::from_secs(2));
    }
}

/// Shared checks for the parser tests that run on saved pages
/// (`tests/fixtures/<provider>/`, written by `cargo run --example fixturegrab`).
#[cfg(test)]
pub mod fixture_support {
    use crate::models::{EpisodeItem, MediaItem, MediaType};

    pub fn is_abs_url(u: &str) -> bool {
        u.starts_with("http://") || u.starts_with("https://")
    }

    /// At least `min` cards, each with a title and an absolute URL, and most
    /// with a poster.
    pub fn assert_cards(items: &[MediaItem], min: usize) {
        assert!(
            items.len() >= min,
            "expected at least {min} cards, got {}",
            items.len()
        );
        for i in items {
            assert!(!i.title.trim().is_empty(), "card without a title: {i:?}");
            assert!(is_abs_url(&i.url), "card URL is not absolute: {:?}", i.url);
        }
        let with_poster = items.iter().filter(|i| is_abs_url(&i.poster)).count();
        assert!(
            with_poster * 4 >= items.len() * 3,
            "only {with_poster} of {} cards have a poster",
            items.len()
        );
    }

    /// Fails unless some card's title contains `needle` (case-insensitive).
    pub fn assert_has_title(items: &[MediaItem], needle: &str) {
        let n = needle.to_lowercase();
        assert!(
            items.iter().any(|i| i.title.to_lowercase().contains(&n)),
            "no card titled like {needle:?} in {:?}",
            items.iter().map(|i| i.title.as_str()).collect::<Vec<_>>()
        );
    }

    pub fn count_of(items: &[MediaItem], kind: MediaType) -> usize {
        items.iter().filter(|i| i.media_type == kind).count()
    }

    /// A non-empty episode list with real season and episode numbers.
    pub fn assert_episodes(eps: &[EpisodeItem]) {
        assert!(!eps.is_empty(), "no episodes");
        for e in eps {
            assert!(e.season >= 1 && e.episode >= 1, "bad numbers: {e:?}");
            assert!(
                is_abs_url(&e.url),
                "episode URL is not absolute: {:?}",
                e.url
            );
        }
    }
}
