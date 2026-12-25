use super::{common::*, trait_def::MediaProvider};
use crate::{
    models::{MediaItem, MediaType, StreamResult, StreamVariant},
    net,
};
use futures::future::join_all;
use scraper::Html;
use serde_json::Value;
use std::collections::HashSet;
const BASE: &str = "https://filmizleyin.net";
const NAME: &str = "Film İzleyin";
pub struct FilmizleyinProvider;

fn movie(url: String, title: String, poster: String) -> MediaItem {
    MediaItem {
        url,
        title,
        poster,
        media_type: MediaType::Movie,
        provider_name: NAME.into(),
        ..Default::default()
    }
}
fn cards(html: &str) -> Vec<MediaItem> {
    let mut seen = HashSet::new();
    doc(html)
        .select(&sel("a.card[href]"))
        .filter_map(|a| {
            let url = net::absolute_url(&attr(&a, "href"), BASE);
            let title = text_of(&first(&a, ".card-title")?);
            if title.is_empty()
                || !url.starts_with("https://filmizleyin.net/film/")
                || !seen.insert(url.clone())
            {
                return None;
            }
            let mut item = movie(url, title, image_of(first(&a, "img"), BASE));
            item.year = first(&a, ".card-meta").and_then(|e| net::extract_year(&text_of(&e)));
            item.rating = first(&a, ".card-score").and_then(|e| score(&text_of(&e)));
            Some(item)
        })
        .collect()
}
/// "8.4" gibi bir puan; "—" ya da boş ise yok.
fn score(raw: &str) -> Option<String> {
    let v: f32 = raw.trim().replace(',', ".").parse().ok()?;
    (v > 0.0 && v <= 10.0).then(|| format!("{v:.1}"))
}
/// JSON-LD içindeki `Movie` nesnesi.
fn ld_movie(d: &Html) -> Option<Value> {
    d.select(&sel("script[type='application/ld+json']"))
        .filter_map(|s| serde_json::from_str::<Value>(&s.inner_html()).ok())
        .flat_map(|v| v["@graph"].as_array().cloned().unwrap_or_else(|| vec![v]))
        .find(|e| e["@type"] == "Movie")
}
fn details(html: &str, url: &str) -> Option<MediaItem> {
    let d = doc(html);
    let h = doc_first(&d, "h1")?;
    let title = h.text().map(str::trim).find(|s| !s.is_empty())?;
    let meta = |css: &str| {
        doc_first(&d, css)
            .map(|e| attr(&e, "content"))
            .filter(|v| !v.is_empty())
    };
    let ld = ld_movie(&d).unwrap_or(Value::Null);
    let ld_text = |key: &str| {
        ld[key]
            .as_str()
            .map(|s| net::decode_entities(s.trim()))
            .filter(|s| !s.is_empty())
    };
    // og:image yatay arka plan görselidir; afiş JSON-LD'de.
    let poster = ld_text("image")
        .map(|p| net::absolute_url(&p, BASE))
        .filter(|p| !p.is_empty())
        .or_else(|| meta("meta[property='og:image']"))
        .unwrap_or_default();
    let mut item = movie(url.into(), title.into(), poster);
    item.description = doc_first(&d, "p.overview")
        .map(|p| text_of(&p))
        .filter(|t| !t.is_empty())
        .or_else(|| ld_text("description"))
        .or_else(|| meta("meta[property='og:description']"));
    item.year = first(&h, "span")
        .and_then(|e| net::extract_year(&text_of(&e)))
        .or_else(|| ld_text("datePublished").and_then(|s| net::extract_year(&s)));
    item.original_title = ld_text("alternateName").filter(|a| !a.eq_ignore_ascii_case(title));
    item.rating = d
        .select(&sel(".score"))
        .filter(|s| text_of(s).contains("IMDb"))
        .find_map(|s| first(&s, "b").and_then(|b| score(&text_of(&b))));
    Some(item)
}
/// `(oynatıcı adresi, etiket)`: kaynak sekmeleri, yoksa sayfadaki oynatıcı. Fragman atlanır.
fn sources(html: &str) -> Vec<(String, String)> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for tab in d.select(&sel(".source-tab[data-src]")) {
        let label = text_of(&tab);
        if label.to_lowercase().contains("fragman") {
            continue;
        }
        let label = if label.is_empty() { NAME.into() } else { label };
        push_embed(&mut out, &mut seen, &attr(&tab, "data-src"), BASE, label);
    }
    if out.is_empty() {
        if let Some(frame) = doc_first(&d, "iframe#player") {
            push_embed(&mut out, &mut seen, &iframe_src(&frame), BASE, NAME);
        }
    }
    // Dublaj önce gelir.
    out.sort_by_key(|(_, label)| !label.to_lowercase().contains("dublaj"));
    out
}
/// Çözülen kaynağın kalite seçeneklerini (ok.ru 1080p/720p…) dil etiketiyle korur.
fn labelled(res: StreamResult, label: &str) -> Vec<StreamVariant> {
    if res.sources.len() < 2 {
        return vec![variant_from(res, label)];
    }
    let subs = res.subtitles;
    res.sources
        .into_iter()
        .map(|mut v| {
            v.label = format!("{label} · {}", v.label);
            if v.subtitles.is_empty() {
                v.subtitles = subs.clone();
            }
            v
        })
        .collect()
}
#[async_trait::async_trait]
impl MediaProvider for FilmizleyinProvider {
    fn id(&self) -> &'static str {
        "filmizleyin"
    }
    fn name(&self) -> &'static str {
        NAME
    }
    fn priority(&self) -> u8 {
        8
    }
    fn supports_series(&self) -> bool {
        false
    }
    async fn search(&self, q: &str) -> Vec<MediaItem> {
        if q.trim().is_empty() {
            return vec![];
        }
        net::get_html(&format!("{BASE}/arama?q={}", enc(q.trim())), Some(BASE))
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
        let found = sources(&net::get_html(url, Some(BASE)).await?);
        let tasks = found.into_iter().take(4).map(|(src, label)| async move {
            let res = net::resolve_embed(&src, url).await?;
            Some(labelled(res, &label))
        });
        build_result(
            join_all(tasks)
                .await
                .into_iter()
                .flatten()
                .flatten()
                .collect(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bone_lake() {
        let h = include_str!("filmizleyin_fixture.html");
        let items = cards(h);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "Bone Lake");
        assert_eq!(items[0].year.as_deref(), Some("2025"));
        assert_eq!(items[0].rating.as_deref(), Some("5.6"));
        let item = details(h, &items[0].url).unwrap();
        assert_eq!(item.title, items[0].title);
        assert_eq!(item.year.as_deref(), Some("2025"));
        assert_eq!(item.rating.as_deref(), Some("5.6"));
        assert_eq!(item.original_title, None);
        assert!(item.poster.contains("/afis/"), "poster: {}", item.poster);
        assert!(item.description.unwrap().contains("Tatil için gelen"));
        assert_eq!(
            sources(h),
            vec![
                (
                    "https://vkvideo.ru/video_ext.php?oid=-1&id=2&hd=1".to_string(),
                    "Türkçe Dublaj".to_string()
                ),
                (
                    "https://ok.ru/videoembed/9865286781545?nochat=1".to_string(),
                    "Türkçe Altyazılı".to_string()
                ),
            ]
        );
        assert!(sources("").is_empty());
        assert_eq!(score("—"), None);
    }
    #[test]
    fn player_without_tabs() {
        let h = r#"<iframe id="player" src="https://ok.ru/videoembed/1?nochat=1"></iframe>"#;
        assert_eq!(
            sources(h),
            vec![("https://ok.ru/videoembed/1?nochat=1".into(), NAME.into())]
        );
        let trailer = r#"<iframe id="player" src="https://www.youtube.com/embed/x"></iframe>"#;
        assert!(sources(trailer).is_empty());
    }
    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_search_and_play() {
        let p = FilmizleyinProvider;
        let popular = p.get_popular().await;
        assert!(popular.len() >= 10, "popüler: {}", popular.len());
        assert!(popular.iter().all(|i| i.year.is_some()));
        for title in ["Odyssey", "Bone Lake"] {
            let item = p
                .search(title)
                .await
                .into_iter()
                .find(|i| i.title == title)
                .unwrap();
            let d = p.get_details(&item.url).await.unwrap();
            assert_eq!(d.title, title);
            assert!(d.poster.contains("/afis/") && d.description.is_some());
            if title == "Bone Lake" {
                let s = p.extract_stream(&item.url).await.unwrap();
                println!("{:#?}", s.sources);
                assert!(s.sources[0].label.contains("Altyazılı"));
                let body = net::get_html(&s.stream_url, Some(&s.referer)).await;
                assert!(s.is_hls == body.is_some_and(|b| b.starts_with("#EXTM3U")));
            }
        }
    }
}
