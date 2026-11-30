//! Shared helpers for provider implementations.
//!
//! `scraper::Html` is not `Send`, so every provider parses HTML inside a plain
//! (non-async) function that returns owned data, and only then awaits network
//! calls. The helpers here keep that pattern short.

use std::collections::HashSet;

use futures::future::join_all;
use scraper::{ElementRef, Html, Selector};

use crate::models::{StreamResult, StreamVariant, SubtitleTrack};
use crate::net;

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
    let l = url.to_ascii_lowercase();
    l.contains(".m3u8") || !(l.contains(".mp4") || l.contains(".webm") || l.contains(".mkv"))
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

/// Resolves `(embed_url, label)` candidates in parallel with the universal
/// embed resolver and merges the successes.
pub async fn resolve_candidates(
    candidates: Vec<(String, String)>,
    referer: &str,
    max: usize,
) -> Option<StreamResult> {
    let tasks = candidates
        .into_iter()
        .take(max)
        .map(|(u, label)| async move {
            net::resolve_embed(&u, referer)
                .await
                .map(|r| variant_from(r, &label))
        });
    let variants: Vec<StreamVariant> = join_all(tasks).await.into_iter().flatten().collect();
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
