use super::{common::*, trait_def::MediaProvider};
use crate::{
    models::{MediaItem, MediaType, StreamResult},
    net,
};
use serde_json::Value;
use std::collections::HashSet;

pub struct FilmcixProvider;
const BASE: &str = "https://filmcix.com";
const NAME: &str = "Filmcix";

fn movie(slug: &str, title: &str) -> Option<MediaItem> {
    if slug.is_empty() || slug.contains(['/', '?', '#']) || title.trim().is_empty() {
        return None;
    }
    Some(MediaItem {
        title: title.trim().into(),
        url: format!("{BASE}/icerik/{slug}"),
        poster: format!("{BASE}/poster/{slug}"),
        media_type: MediaType::Movie,
        provider_name: NAME.into(),
        ..Default::default()
    })
}

fn cards(html: &str) -> Vec<MediaItem> {
    let mut seen = HashSet::new();
    doc(html)
        .select(&sel("li.kart a[href^='/icerik/'][aria-label]"))
        .filter_map(|a| {
            let label = attr(&a, "aria-label");
            let (title, info) = label.rsplit_once(", Film, ")?;
            let mut item = movie(attr(&a, "href").strip_prefix("/icerik/")?, title)?;
            item.year = info
                .split(',')
                .next()
                .filter(|s| s.len() == 4 && s.bytes().all(|b| b.is_ascii_digit()))
                .map(String::from);
            seen.insert(item.url.clone()).then_some(item)
        })
        .collect()
}

fn details(html: &str, slug: &str) -> Option<MediaItem> {
    let d = doc(html);
    let mut item = movie(slug, &text_of(&d.select(&sel("h1")).next()?))?;
    item.description = d
        .select(&sel("meta[property='og:description']"))
        .next()
        .map(|m| attr(&m, "content"));
    Some(item)
}

// Next also serializes recommendations. Only use the player object for this slug.
fn candidates(html: &str, slug: &str) -> Vec<(String, String)> {
    let mut payload = String::new();
    for script in doc(html).select(&sel("script")) {
        let body = script.inner_html();
        if let Some(raw) = body.trim().strip_prefix("self.__next_f.push([1,") {
            if let Some(Ok(chunk)) = serde_json::Deserializer::from_str(raw)
                .into_iter::<String>()
                .next()
            {
                payload.push_str(&chunk);
            }
        }
    }
    for (i, _) in payload.match_indices(r#"{"slug":"#) {
        let Some(Ok(obj)) = serde_json::Deserializer::from_str(&payload[i..])
            .into_iter::<Value>()
            .next()
        else {
            continue;
        };
        if obj["slug"] != slug || obj["geriHref"] != format!("/icerik/{slug}") {
            continue;
        }
        return obj["kaynaklar"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|s| {
                let mut url = url::Url::parse(s["url"].as_str()?).ok()?;
                if url.scheme() != "https"
                    || !matches!(
                        url.host_str()?,
                        "vidmoly.net" | "vidmoly.biz" | "ok.ru" | "rapidvid.org"
                    )
                {
                    return None;
                }
                if url.host_str() == Some("vidmoly.net") {
                    url.set_host(Some("vidmoly.biz")).ok()?;
                }
                url.set_query(None);
                Some((
                    url.to_string(),
                    format!(
                        "{} {}",
                        s["ad"].as_str().unwrap_or(""),
                        s["sunucu"].as_str().unwrap_or(NAME)
                    ),
                ))
            })
            .collect();
    }
    vec![]
}
#[async_trait::async_trait]
impl MediaProvider for FilmcixProvider {
    fn id(&self) -> &'static str {
        "filmcix"
    }
    fn name(&self) -> &'static str {
        NAME
    }
    fn priority(&self) -> u8 {
        9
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
        let slug = url.strip_prefix("https://filmcix.com/icerik/")?;
        details(&net::get_html(url, Some(BASE)).await?, slug)
    }
    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let slug = url.strip_prefix("https://filmcix.com/icerik/")?;
        let watch = format!("{BASE}/izle/{slug}");
        let h = net::get_html(&watch, Some(url)).await?;
        resolve_candidates(candidates(&h, slug), &watch, 5).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fixture() {
        let h = include_str!("filmcix_fixture.html");
        assert_eq!(cards(h)[0].title, "Batman");
        let sources = candidates(h, "batman");
        assert_eq!(sources.len(), 2);
        assert_eq!(sources[0].0, "https://vidmoly.biz/embed-v5lg0wd44qy2.html");
        assert!(candidates(h, "other").is_empty());
        assert!(candidates("", "batman").is_empty());
    }
    #[tokio::test]
    #[ignore]
    async fn live_search_and_play() {
        let p = FilmcixProvider;
        assert!(!p.get_popular().await.is_empty());
        assert!(p
            .search("matrix")
            .await
            .iter()
            .any(|i| i.title.contains("Matrix")));
        let film = p
            .search("batman")
            .await
            .into_iter()
            .find(|i| i.url.ends_with("/batman"))
            .unwrap();
        assert_eq!(p.get_details(&film.url).await.unwrap().title, "Batman");
        let stream = p.extract_stream(&film.url).await.unwrap();
        let body = net::get_html(&stream.stream_url, Some(&stream.referer))
            .await
            .unwrap();
        assert!(body.starts_with("#EXTM3U"));
    }
}
