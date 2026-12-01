//! Debug helper: does each site's page say the title is a local (Turkish) production?
//!
//!   cargo run --example localcheck -- "Kuruluş Osman"
use ozgurceizle_lib::aggregator::Aggregator;
use ozgurceizle_lib::meta::{fetch_many, MetaRequest};

#[tokio::main]
async fn main() {
    let q = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "Kuruluş Osman".into());
    let results = Aggregator::new().search_all(&q).await;
    for r in results.iter().take(3) {
        let urls: Vec<(String, String)> = std::iter::once((r.provider_name.clone(), r.url.clone()))
            .chain(
                r.alternate_matches
                    .iter()
                    .map(|a| (a.provider_name.clone(), a.url.clone())),
            )
            .collect();
        println!("{}", r.title);
        for (site, url) in urls {
            let m = fetch_many(vec![MetaRequest {
                key: url.clone(),
                urls: vec![url.clone()],
            }])
            .await;
            println!(
                "  {site:14} yerli={} {url}",
                m.get(&url).is_some_and(|m| m.local)
            );
        }
    }
}
