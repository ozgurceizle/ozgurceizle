//! NOW TV — güncel diziler ve arşiv. AJAX isteklerinde CSRF anahtarı
//! yalnızca sayfayı açan oturumun çereziyle geçerlidir.
use super::{common::*, trait_def::MediaProvider};
use crate::{
    models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant},
    net,
};
use serde_json::Value;
use std::{collections::HashSet, time::Duration};

const BASE: &str = "https://www.nowtv.com.tr";
pub struct NowTv;

struct Session {
    client: reqwest::Client,
    token: String,
    page: String,
}

impl Session {
    async fn open(page: &str) -> Option<(Self, String)> {
        page.strip_prefix("https://www.nowtv.com.tr/")?;
        let client = reqwest::Client::builder()
            .user_agent(net::USER_AGENT)
            .cookie_store(true)
            .timeout(Duration::from_secs(10))
            .build()
            .ok()?;
        let html = client
            .get(page)
            .send()
            .await
            .ok()?
            .error_for_status()
            .ok()?
            .text()
            .await
            .ok()?;
        let token = attr(&doc_first(&doc(&html), "meta[name=csrf-token]")?, "content");
        Some((
            Self {
                client,
                token,
                page: page.into(),
            },
            html,
        ))
    }
    async fn post(&self, path: &str, form: &[(&str, &str)]) -> Option<Value> {
        let json: Value = self
            .client
            .post(format!("{BASE}/ajax/{path}"))
            .header("Referer", &self.page)
            .header("X-CSRF-TOKEN", &self.token)
            .header("X-Requested-With", "XMLHttpRequest")
            .form(form)
            .send()
            .await
            .ok()?
            .error_for_status()
            .ok()?
            .json()
            .await
            .ok()?;
        (json["code"] == 200).then_some(json)
    }
    async fn pages(&self, path: &str, params: &[(&str, &str)]) -> String {
        let mut output = String::new();
        for page in 0..20 {
            let index = page.to_string();
            let mut form = params.to_vec();
            form.extend([
                ("count", "30"),
                ("page", index.as_str()),
                ("orderBy", "id"),
                ("sorting", "DESC"),
            ]);
            let Some(json) = self.post(path, &form).await else {
                break;
            };
            let Some(html) = json["data"].as_str() else {
                break;
            };
            if !html.contains("list-item") {
                break;
            }
            output.push_str(html);
            if (page + 1) * 30 >= json["count"].as_u64().unwrap_or_default() {
                break;
            }
        }
        output
    }
}

fn series(title: String, url: String, poster: String) -> MediaItem {
    MediaItem {
        title,
        url,
        poster,
        media_type: MediaType::Series,
        provider_id: "nowtv".into(),
        provider_name: "NOW TV".into(),
        ..Default::default()
    }
}
fn cards(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut seen = HashSet::new();
    d.select(&sel(".poster-image a[href], .list-item"))
        .filter_map(|el| {
            let img = first(&el, "img")?;
            let link = first(&el, "a").unwrap_or(el);
            let href = attr(&link, "href");
            let base = href.strip_suffix("/izle")?;
            base.strip_prefix("https://www.nowtv.com.tr/")?;
            let title = first(&el, ".program-name")
                .map(|x| text_of(&x))
                .unwrap_or_else(|| attr(&img, "alt"));
            if title.is_empty() || !seen.insert(base.to_owned()) {
                return None;
            }
            Some(series(
                title,
                format!("{base}/bolumler"),
                image_of(Some(img), BASE),
            ))
        })
        .collect()
}

async fn catalog() -> Vec<MediaItem> {
    type Cache = Option<(std::time::Instant, Vec<MediaItem>)>;
    static CACHE: tokio::sync::Mutex<Cache> = tokio::sync::Mutex::const_new(None);
    let mut cache = CACHE.lock().await;
    if let Some((when, items)) = cache.as_ref() {
        if when.elapsed() < Duration::from_secs(3600) {
            return items.clone();
        }
    }
    let Some((session, html)) = Session::open(&format!("{BASE}/diziler")).await else {
        return vec![];
    };
    // Sonraki karusellerde spor ve gündüz programları da var.
    let mut items = doc_first(&doc(&html), ".posters")
        .map(|el| cards(&el.html()))
        .unwrap_or_default();
    let archive = session.pages("archive", &[("type", "series")]).await;
    let mut seen: HashSet<_> = items.iter().map(|i| i.url.clone()).collect();
    items.extend(
        cards(&archive)
            .into_iter()
            .filter(|i| seen.insert(i.url.clone())),
    );
    if !archive.is_empty() && !items.is_empty() {
        *cache = Some((std::time::Instant::now(), items.clone()));
    }
    items
}

fn metadata(html: &str, key: &str) -> Option<Value> {
    html.lines().find_map(|line| {
        serde_json::from_str(line.trim().strip_prefix(key)?.trim_end_matches(',')).ok()
    })
}

fn episodes(html: &str, base: &str, season: u32) -> Vec<EpisodeItem> {
    let prefix = format!("{base}/bolum/");
    doc(html)
        .select(&sel(".list-item-image a[href]"))
        .filter_map(|e| {
            let url = attr(&e, "href");
            let episode = url
                .strip_prefix(&prefix)?
                .trim_end_matches('/')
                .parse::<u32>()
                .ok()?;
            Some(EpisodeItem {
                title: format!("{episode}. Bölüm"),
                url,
                episode,
                season,
            })
        })
        .collect()
}

#[async_trait::async_trait]
impl MediaProvider for NowTv {
    fn id(&self) -> &'static str {
        "nowtv"
    }
    fn name(&self) -> &'static str {
        "NOW TV"
    }
    fn priority(&self) -> u8 {
        85
    }
    fn supports_series(&self) -> bool {
        true
    }
    async fn get_popular(&self) -> Vec<MediaItem> {
        catalog().await
    }
    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let query = net::normalize_title(query);
        if query.is_empty() {
            return vec![];
        }
        catalog()
            .await
            .into_iter()
            .filter(|i| net::normalize_title(&i.title).contains(&query))
            .collect()
    }
    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let base = url.strip_suffix("/bolumler")?;
        let (session, html) = Session::open(url).await?;
        let video = metadata(&html, "video:")?;
        let program = metadata(&html, "program:")?;
        let id = video["program_id"].as_u64()?.to_string();
        let seasons = u32::try_from(video["season"].as_u64()?).ok()?.clamp(1, 40);
        let mut item = series(
            program["name"].as_str()?.into(),
            url.into(),
            format!("{BASE}/i/thumbnail/{id}"),
        );
        for season in 1..=seasons {
            let data = session
                .pages(
                    "videos",
                    &[
                        ("filter", "season"),
                        ("program_id", &id),
                        ("type", "2"),
                        ("season", &season.to_string()),
                    ],
                )
                .await;
            item.episodes.extend(episodes(&data, base, season));
        }
        item.episodes.sort_by_key(|e| (e.season, e.episode));
        item.episodes.dedup_by(|a, b| a.url == b.url);
        (!item.episodes.is_empty()).then_some(item)
    }
    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let (session, html) = Session::open(url).await?;
        let id = metadata(&html, "video:")?["id"].as_u64()?.to_string();
        let json = session.post("stream", &[("video_id", &id)]).await?;
        let stream_url = json["video_url"].as_str()?;
        stream_url.strip_prefix("https://")?;
        build_result(vec![StreamVariant {
            label: self.name().into(),
            stream_url: stream_url.into(),
            referer: format!("{BASE}/"),
            is_hls: guess_is_hls(stream_url),
            ..Default::default()
        }])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn nowtv_parsing() {
        let html = include_str!("nowtv_fixture.html");
        let items = cards(html);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "Yeraltı");
        let eps = episodes(html, &format!("{BASE}/Yeralti"), 2);
        assert_eq!(eps[0].episode, 27);
        assert!(episodes("", BASE, 1).is_empty());
    }
    #[tokio::test]
    #[ignore]
    async fn live_nowtv_flow() {
        assert!(!NowTv.get_popular().await.is_empty());
        for title in ["Yeraltı", "Kıskanmak"] {
            let items = NowTv.search(title).await;
            let item = items.iter().find(|i| i.title == title).unwrap();
            let detail = NowTv.get_details(&item.url).await.unwrap();
            let ep = detail.episodes.last().unwrap();
            let stream = NowTv.extract_stream(&ep.url).await.unwrap();
            assert!(stream.is_hls);
            println!(
                "{title} {} episodes, {:?}",
                detail.episodes.len(),
                reqwest::Url::parse(&stream.stream_url).unwrap().host_str()
            );
        }
    }
}
