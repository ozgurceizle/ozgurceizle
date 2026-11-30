//! Dev helper: produces real backend responses (proxied, like the Tauri
//! commands return them) for driving the web UI in a plain browser.
use ozgurceizle_lib::aggregator::Aggregator;
use ozgurceizle_lib::models::{MediaItem, MediaType, StreamResult};
use ozgurceizle_lib::proxy::StreamProxy;
use serde_json::json;

fn proxify_items(p: &StreamProxy, items: Vec<MediaItem>) -> Vec<MediaItem> {
    items
        .into_iter()
        .map(|mut i| {
            if !i.poster.is_empty() {
                i.poster = p.proxy_image_url(&i.poster, Some(&i.url));
            }
            i
        })
        .collect()
}
fn proxify_stream(p: &StreamProxy, mut r: StreamResult) -> StreamResult {
    let top = r.referer.clone();
    for v in &mut r.sources {
        let rf = if v.referer.is_empty() {
            top.clone()
        } else {
            v.referer.clone()
        };
        v.stream_url = p.proxy_stream_url(&v.stream_url, Some(&rf));
        for s in &mut v.subtitles {
            s.file = p.proxy_subtitle_url(&s.file, Some(&rf));
        }
    }
    r.stream_url = p.proxy_stream_url(&r.stream_url, Some(&top));
    for s in &mut r.subtitles {
        s.file = p.proxy_subtitle_url(&s.file, Some(&top));
    }
    r
}

#[tokio::main]
async fn main() {
    let out = std::env::args().nth(1).expect("out path");
    let proxy = StreamProxy::start().await.unwrap();
    let agg = Aggregator::new();
    let popular = agg.popular_all(false).await;
    let movie = popular
        .iter()
        .find(|i| i.media_type == MediaType::Movie && !i.alternate_matches.is_empty())
        .cloned()
        .or_else(|| {
            popular
                .iter()
                .find(|i| i.media_type == MediaType::Movie)
                .cloned()
        })
        .unwrap();
    let movie_stream = agg
        .movie_stream(&movie, false)
        .await
        .map(|s| proxify_stream(&proxy, s));
    let series = popular
        .iter()
        .find(|i| i.media_type == MediaType::Series)
        .cloned()
        .unwrap();
    let details = agg.details(&series).await;
    let ep_stream = match details
        .as_ref()
        .and_then(|d| d.episodes.first().map(|e| (d.clone(), e.clone())))
    {
        Some((d, e)) => agg
            .episode_stream(&d, &e, false)
            .await
            .map(|s| proxify_stream(&proxy, s)),
        None => None,
    };
    let search = agg.search_all("inception").await;
    let fixture = json!({
        "providers": agg.provider_infos(),
        "popular": proxify_items(&proxy, popular),
        "search": proxify_items(&proxy, search),
        "movieUrl": movie.url, "movieStream": movie_stream,
        "seriesUrl": series.url, "details": details.map(|d| proxify_items(&proxy, vec![d]).remove(0)),
        "episodeStream": ep_stream,
    });
    std::fs::write(&out, serde_json::to_string(&fixture).unwrap()).unwrap();
    println!(
        "READY port={} movie={} series={}",
        proxy.port(),
        movie.title,
        series.title
    );
    tokio::signal::ctrl_c().await.ok();
}
