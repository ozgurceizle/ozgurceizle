//! Reads genres / cast / runtime for the first N catalog titles, the way the
//! app's background crawler does, and prints coverage.
//!
//!   cargo run --example metacheck -- [N]
use std::time::Instant;

use ozgurceizle_lib::aggregator::Aggregator;
use ozgurceizle_lib::meta::{fetch_many, MetaRequest};

#[tokio::main]
async fn main() {
    let n: usize = std::env::args()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(30);
    let catalog = Aggregator::new().popular_all(false).await;
    let items: Vec<_> = catalog.iter().take(n).collect();
    let requests = items
        .iter()
        .map(|i| MetaRequest {
            key: i.url.clone(),
            urls: std::iter::once(i.url.clone())
                .chain(i.alternate_matches.iter().map(|a| a.url.clone()))
                .collect(),
        })
        .collect();
    let started = Instant::now();
    let found = fetch_many(requests).await;
    let mut with_genre = 0;
    for i in &items {
        let m = found.get(&i.url);
        if m.is_some_and(|m| !m.genres.is_empty()) {
            with_genre += 1;
        }
        println!(
            "{:13} {:35.35} | {:35.35} | {}",
            i.provider_id,
            i.title,
            m.map(|m| m.genres.join(", ")).unwrap_or_default(),
            m.map(|m| format!("{} oyuncu, {:?} dk", m.cast.len(), m.duration_min))
                .unwrap_or_else(|| "—".into())
        );
    }
    for i in &items {
        if found.get(&i.url).is_none_or(|m| m.genres.is_empty()) {
            println!("türsüz: {} {}", i.provider_id, i.url);
        }
    }
    let local: Vec<&str> = items
        .iter()
        .filter(|i| found.get(&i.url).is_some_and(|m| m.local))
        .map(|i| i.title.as_str())
        .collect();
    println!("yerli ({}): {}", local.len(), local.join(", "));
    println!(
        "\ntür bulunan: {with_genre}/{} ({:.1} sn)",
        items.len(),
        started.elapsed().as_secs_f32()
    );
}
