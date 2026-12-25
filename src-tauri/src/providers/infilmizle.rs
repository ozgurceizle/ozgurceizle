//! Filmci Abi (infilmizle.com): film ve dizi, WordPress "filmplus" teması.
//!
//! - İçerik `/filmizle/<ad>/` altında (eski `/filmlerss/` adresleri buraya yönlenir).
//! - Oynatıcının üstündeki sayfa listesi (`/2/`, `/3/` …) dizilerde bölümleri ve
//!   dillerini ("3.BÖLÜM TÜRKÇE DUBLAJ", "3.Bölüm TÜRKÇE ALTYAZILI"), filmlerde
//!   dil/kaynak seçeneklerini ("TR", "Alt", "Kaynak 1") verir. Her sayfada tek gömme var.

use super::{common::*, trait_def::MediaProvider};
use crate::{
    models::{EpisodeItem, MediaItem, MediaType, StreamResult},
    net,
};
use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use scraper::{ElementRef, Html};
use std::collections::HashSet;

const BASE: &str = "https://infilmizle.com";
const NAME: &str = "Filmci Abi";
/// Açık sayfanın yanında en fazla bu kadar dil/kaynak sayfası daha açılır.
const MAX_EXTRA_PAGES: usize = 4;

static EPISODE_LABEL: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)^\s*(\d+)\s*\.\s*b[öo]l[üu]m").unwrap());

pub struct InfilmizleProvider;

/// Oynatıcı üstündeki listeden bir sayfa.
struct Page {
    label: String,
    url: String,
    current: bool,
}

fn item(url: String, title: String, poster: String) -> MediaItem {
    let lower = title.to_lowercase();
    let media_type = if url.contains("-sezon")
        || url.contains("-dizi")
        || lower.contains("sezon")
        || lower.contains(" dizi")
    {
        MediaType::Series
    } else {
        MediaType::Movie
    };
    MediaItem {
        url,
        title,
        poster,
        media_type,
        provider_name: NAME.into(),
        ..Default::default()
    }
}

/// "The Batman 2022" ve "… (2026)" sonundaki yapım yılını atar; yıl başlığın
/// kendisine aitse ("Blade Runner 2049") dokunmaz.
fn strip_year(title: &str, year: Option<&str>) -> String {
    let title = title.trim();
    let Some(year) = year else {
        return title.into();
    };
    let rest = title
        .strip_suffix(&format!("({year})"))
        .or_else(|| {
            title
                .strip_suffix(year)
                .filter(|r| r.ends_with(char::is_whitespace))
        })
        .map(str::trim_end)
        .filter(|r| !r.is_empty());
    rest.unwrap_or(title).into()
}

fn cards(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut seen = HashSet::new();
    d.select(&sel("a[href*='/filmizle/'], a[href*='/filmlerss/']"))
        .filter_map(|a| {
            let img = first(&a, "img[alt]")?;
            let raw = attr(&img, "alt");
            let url = net::absolute_url(&attr(&a, "href"), BASE);
            if raw.is_empty() || !url.starts_with(BASE) || !seen.insert(url.clone()) {
                return None;
            }
            let card = a
                .ancestors()
                .filter_map(ElementRef::wrap)
                .find(|e| e.value().classes().any(|c| c == "movie-box"));
            let year = card
                .and_then(|c| first(&c, ".film-yil"))
                .and_then(|e| net::extract_year(&text_of(&e)));
            let rating = card
                .and_then(|c| first(&c, ".bolum-ust"))
                .map(|e| text_of(&e))
                .filter(|r| r.parse::<f32>().is_ok());
            let mut it = item(
                url,
                strip_year(&raw, year.as_deref()),
                image_of(Some(img), BASE),
            );
            it.year = year;
            it.rating = rating;
            Some(it)
        })
        .collect()
}

fn pages(d: &Html, url: &str) -> Vec<Page> {
    d.select(&sel(".current_dil, a.post-page-numbers"))
        .filter_map(|el| {
            let label = text_of(&el);
            let current = el.value().name() != "a";
            let href = if current {
                url.to_string()
            } else {
                net::absolute_url(&attr(&el, "href"), BASE)
            };
            (!label.is_empty() && !href.is_empty()).then_some(Page {
                label,
                url: href,
                current,
            })
        })
        .collect()
}

fn episode_no(label: &str) -> Option<u32> {
    EPISODE_LABEL.captures(label)?[1].parse().ok()
}

/// Sayfa etiketinden kaynak adı: dil yazıyorsa dil, yoksa sitenin verdiği ad.
fn lang_label(label: &str) -> String {
    let lower = label.trim().to_lowercase();
    if lower.contains("dublaj") || lower == "tr" {
        "Türkçe Dublaj".into()
    } else if lower.contains("altyaz") || lower == "alt" {
        "Türkçe Altyazılı".into()
    } else if lower.is_empty() || episode_no(label).is_some() {
        NAME.into()
    } else {
        label.trim().into()
    }
}

fn details(html: &str, url: &str) -> Option<MediaItem> {
    let d = doc(html);
    let meta = |key: &str| {
        doc_first(&d, key)
            .map(|e| attr(&e, "content"))
            .unwrap_or_default()
    };
    // og:title sayfada iki kez ve bozuk sonekle ("… - Filmci AbiFilmci Abi") geliyor.
    let raw = doc_first(&d, ".title h1")
        .map(|e| text_of(&e))
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| {
            meta("meta[property='og:title']")
                .split(" - Filmci Abi")
                .next()
                .unwrap_or("")
                .trim()
                .to_string()
        });
    if raw.is_empty() {
        return None;
    }
    let year = doc_first(&d, "#filmbilgileri a[href*='/yil/']")
        .and_then(|e| net::extract_year(&text_of(&e)))
        .or_else(|| net::extract_year(&raw));
    let mut it = item(
        url.into(),
        strip_year(&raw, year.as_deref()),
        meta("meta[property='og:image']"),
    );
    it.year = year;
    it.description = doc_first(&d, "#film-aciklama")
        .map(|e| text_of(&e))
        .filter(|t| !t.is_empty());
    it.original_title = doc_first(&d, ".bolum-ismi")
        .map(|e| text_of(&e))
        .filter(|t| !t.is_empty() && *t != it.title);
    let season = url
        .split_once("-sezon")
        .and_then(|(prefix, _)| prefix.rsplit('-').next()?.parse().ok())
        .unwrap_or(1);
    let mut seen = HashSet::new();
    // Bir bölümün dil sayfaları tek bölüm sayılır; ilk sayfa (dublaj) bölümün adresi olur.
    for p in pages(&d, url) {
        let Some(episode) = episode_no(&p.label) else {
            continue;
        };
        if seen.insert(episode) {
            it.episodes.push(EpisodeItem {
                title: format!("{episode}. Bölüm"),
                url: p.url,
                season,
                episode,
            });
            it.media_type = MediaType::Series;
        }
    }
    it.episodes.sort_by_key(|e| e.episode);
    Some(it)
}

fn embed_in(d: &Html) -> Option<String> {
    let src = iframe_src(&doc_first(d, ".video-container iframe")?);
    src.starts_with("https://").then_some(src)
}

fn embed(html: &str) -> Option<String> {
    embed_in(&doc(html))
}

/// Açık sayfanın `(etiket, gömme)` çifti ve aynı bölümün (filmde: aynı filmin)
/// öteki dil/kaynak sayfaları `(etiket, sayfa adresi)`.
#[allow(clippy::type_complexity)]
fn variants(html: &str, url: &str) -> (Option<(String, String)>, Vec<(String, String)>) {
    let d = doc(html);
    let pages = pages(&d, url);
    let current = pages.iter().find(|p| p.current);
    let own_episode = current.and_then(|p| episode_no(&p.label));
    let is_show = pages.iter().any(|p| episode_no(&p.label).is_some());
    let own = embed_in(&d).map(|src| {
        let label = current.map_or_else(|| NAME.into(), |p| lang_label(&p.label));
        (label, src)
    });
    let others = pages
        .iter()
        .filter(|p| !p.current)
        .filter(|p| match own_episode {
            Some(n) => episode_no(&p.label) == Some(n),
            None => !is_show,
        })
        .take(MAX_EXTRA_PAGES)
        .map(|p| (lang_label(&p.label), p.url.clone()))
        .collect();
    (own, others)
}

#[async_trait::async_trait]
impl MediaProvider for InfilmizleProvider {
    fn id(&self) -> &'static str {
        "infilmizle"
    }
    fn name(&self) -> &'static str {
        NAME
    }
    fn priority(&self) -> u8 {
        8
    }
    fn supports_series(&self) -> bool {
        true
    }
    async fn search(&self, q: &str) -> Vec<MediaItem> {
        if q.trim().is_empty() {
            return vec![];
        }
        net::get_html(&format!("{BASE}/?s={}", enc(q.trim())), Some(BASE))
            .await
            .as_deref()
            .map(cards)
            .unwrap_or_default()
    }
    async fn get_popular(&self) -> Vec<MediaItem> {
        net::get_html(BASE, None)
            .await
            .as_deref()
            .map(cards)
            .unwrap_or_default()
    }
    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        details(&net::get_html(url, Some(BASE)).await?, url)
    }
    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let html = net::get_html(url, Some(BASE)).await?;
        let (own, others) = variants(&html, url);
        let fetched = join_all(
            others
                .iter()
                .map(|(_, page)| net::get_html(page, Some(url))),
        )
        .await;
        let mut candidates = Vec::new();
        let mut seen = HashSet::new();
        if let Some((label, src)) = own {
            push_embed(&mut candidates, &mut seen, &src, url, label);
        }
        for ((label, page), html) in others.iter().zip(fetched) {
            if let Some(src) = html.as_deref().and_then(embed) {
                push_embed(&mut candidates, &mut seen, &src, page, label.clone());
            }
        }
        resolve_candidates(candidates, url, MAX_EXTRA_PAGES + 1).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const HOUSE: &str = "https://infilmizle.com/filmizle/house-of-the-dragon-3-sezon-2026-s/";

    #[test]
    fn parse_fixture() {
        let h = include_str!("infilmizle_fixture.html");
        let c = cards(h);
        assert_eq!(c.len(), 2);
        assert_eq!(c[0].title, "The Batman");
        assert_eq!(c[0].year.as_deref(), Some("2022"));
        assert_eq!(c[0].media_type, MediaType::Movie);
        assert_eq!(c[0].url, "https://infilmizle.com/filmizle/the-batman-izle/");
        assert!(c[0].poster.ends_with("/the-batman.jpg"));
        assert_eq!(c[1].rating.as_deref(), Some("9.5"));
        assert_eq!(c[1].media_type, MediaType::Series);

        let it = details(h, HOUSE).unwrap();
        assert_eq!(it.title, "House of the Dragon 3. sezon");
        assert_eq!(it.year.as_deref(), Some("2026"));
        assert!(it.description.unwrap().starts_with("Viserys"));
        assert_eq!(it.media_type, MediaType::Series);
        // 14 sayfa, 8 bölüm: dil sayfaları bölümü çoğaltmaz.
        assert_eq!(it.episodes.len(), 8);
        assert_eq!(it.episodes[0].url, HOUSE);
        assert_eq!((it.episodes[2].season, it.episodes[2].episode), (3, 3));
        assert_eq!(it.episodes[2].url, format!("{HOUSE}3/"));
        assert_eq!(it.episodes[2].title, "3. Bölüm");

        let (own, others) = variants(h, HOUSE);
        let (label, src) = own.unwrap();
        assert_eq!(label, "Türkçe Dublaj");
        assert!(src.contains("hotstream.club"));
        assert!(others.is_empty(), "1. bölümün tek dili var: {others:?}");

        assert!(details("", HOUSE).is_none());
        assert!(embed("").is_none());
    }

    #[test]
    fn language_pages() {
        // Dizi: yalnız aynı bölümün öteki dili.
        let show = r#"<div class="sources">
            <a href="https://infilmizle.com/filmizle/x-1-sezon/" class="post-page-numbers"><span class="dil">1.BÖLÜM TÜRKÇE DUBLAJ</span></a>
            <span class="dil current_dil">3.BÖLÜM TÜRKÇE DUBLAJ</span>
            <a href="https://infilmizle.com/filmizle/x-1-sezon/4/" class="post-page-numbers"><span class="dil">3.Bölüm TÜRKÇE ALTYAZILI</span></a>
            <a href="https://infilmizle.com/filmizle/x-1-sezon/5/" class="post-page-numbers"><span class="dil">4.BÖLÜM</span></a></div>
            <div class="video-container"><iframe src="https://hotstream.club/embed/a"></iframe></div>"#;
        let (own, others) = variants(show, "https://infilmizle.com/filmizle/x-1-sezon/3/");
        assert_eq!(own.unwrap().0, "Türkçe Dublaj");
        assert_eq!(
            others,
            vec![(
                "Türkçe Altyazılı".to_string(),
                "https://infilmizle.com/filmizle/x-1-sezon/4/".to_string()
            )]
        );

        // Film: bütün sayfalar aynı filmin seçenekleri.
        let movie = r#"<div class="sources"><span class="dil current_dil">TR</span>
            <a href="https://infilmizle.com/filmizle/y-izle/2/" class="post-page-numbers"><span class="dil">Alt</span></a></div>"#;
        let (own, others) = variants(movie, "https://infilmizle.com/filmizle/y-izle/");
        assert!(own.is_none());
        assert_eq!(others[0].0, "Türkçe Altyazılı");
        assert_eq!(lang_label("Kaynak 1"), "Kaynak 1");
        assert_eq!(lang_label("2.BÖLÜM"), NAME);

        assert_eq!(
            strip_year("Blade Runner 2049", Some("2017")),
            "Blade Runner 2049"
        );
        assert_eq!(strip_year("2012", Some("2012")), "2012");
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_search_and_play() {
        let p = InfilmizleProvider;
        let popular = p.get_popular().await;
        assert!(popular.len() >= 20, "popüler: {}", popular.len());
        assert!(popular.iter().all(|i| !i.poster.is_empty()));
        assert!(p
            .search("batman")
            .await
            .iter()
            .any(|i| i.title.contains("Batman")));
        let movie = p
            .search("drive")
            .await
            .into_iter()
            .find(|i| i.url.contains("drive-the-pretenders"))
            .unwrap();
        let info = p.get_details(&movie.url).await.unwrap();
        assert!(info.year.is_some() && info.description.is_some());
        let series = p.get_details(HOUSE).await.unwrap();
        assert!(series.episodes.len() >= 3);
        // 3. bölümün dublaj ve altyazılı sayfaları ayrı kaynak olarak gelir.
        let third = p.extract_stream(&series.episodes[2].url).await.unwrap();
        let labels: Vec<_> = third.sources.iter().map(|s| s.label.as_str()).collect();
        println!("3. bölüm kaynakları: {labels:?}");
        assert!(labels.contains(&"Türkçe Dublaj") && labels.contains(&"Türkçe Altyazılı"));
        for page in [&movie.url, &series.episodes[0].url] {
            let s = p.extract_stream(page).await.unwrap();
            println!("{page}: {} ({})", s.stream_url, s.quality);
            assert!(net::get_html(&s.stream_url, Some(&s.referer))
                .await
                .unwrap()
                .starts_with("#EXTM3U"));
        }
    }
}
