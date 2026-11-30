//! Dev helper: starts the stream proxy, resolves a few titles and writes the
//! proxied sources to a JSON file, then keeps serving.
use ozgurceizle_lib::aggregator::Aggregator;
use ozgurceizle_lib::proxy::StreamProxy;

#[tokio::main]
async fn main() {
    let out_path = std::env::args().nth(1).expect("output json path");
    let queries: Vec<String> = std::env::args().skip(2).collect();
    let proxy = StreamProxy::start().await.unwrap();
    let agg = Aggregator::new();
    let mut all = Vec::new();
    for q in &queries {
        let items = agg.search_all(q).await;
        let Some(item) = items.first() else { continue };
        let res = if item.media_type == ozgurceizle_lib::models::MediaType::Series {
            let d = agg.details(item).await;
            match d
                .as_ref()
                .and_then(|d| d.episodes.first().map(|e| (d.clone(), e.clone())))
            {
                Some((d, e)) => agg.episode_stream(&d, &e, false).await,
                None => None,
            }
        } else {
            agg.movie_stream(item, false).await
        };
        if let Some(r) = res {
            for v in r.sources {
                let referer = if v.referer.is_empty() {
                    r.referer.clone()
                } else {
                    v.referer.clone()
                };
                all.push(serde_json::json!({
                    "title": item.title, "label": v.label, "isHls": v.is_hls, "raw": v.stream_url,
                    "url": proxy.proxy_stream_url(&v.stream_url, Some(&referer)),
                }));
            }
        }
    }
    std::fs::write(&out_path, serde_json::to_string_pretty(&all).unwrap()).unwrap();
    println!("READY port={} sources={}", proxy.port(), all.len());
    tokio::signal::ctrl_c().await.ok();
}
