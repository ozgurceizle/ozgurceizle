//! Debug helper: seasons and episode counts of a series on every site.
//!
//!   cargo run --example seasoncheck -- "Lost"
use std::collections::BTreeMap;

use ozgurceizle_lib::aggregator::Aggregator;
use ozgurceizle_lib::models::{MediaItem, MediaType};

fn seasons(item: &MediaItem) -> String {
    let mut by: BTreeMap<u32, usize> = BTreeMap::new();
    for e in &item.episodes {
        *by.entry(e.season).or_default() += 1;
    }
    by.iter()
        .map(|(s, n)| format!("S{s}:{n}"))
        .collect::<Vec<_>>()
        .join(" ")
}

#[tokio::main]
async fn main() {
    let query = std::env::args().nth(1).unwrap_or_else(|| "Lost".into());
    let agg = Aggregator::new();
    let results = agg.search_all(&query).await;
    let Some(series) = results.iter().find(|r| r.media_type == MediaType::Series) else {
        println!("dizi bulunamadı");
        return;
    };
    println!(
        "{} ({}) +{} site {}",
        series.title,
        series.provider_name,
        series.alternate_matches.len(),
        series.url
    );
    match agg.details(series).await {
        Some(d) => println!("birleşik: {} bölüm | {}", d.episodes.len(), seasons(&d)),
        None => println!("ayrıntı yok"),
    }
    for alt in &series.alternate_matches {
        let one = MediaItem {
            url: alt.url.clone(),
            provider_id: alt.provider_id.clone(),
            provider_name: alt.provider_name.clone(),
            media_type: MediaType::Series,
            title: series.title.clone(),
            ..Default::default()
        };
        match agg.details(&one).await {
            Some(d) => println!(
                "  {}: {} bölüm | {}",
                alt.provider_name,
                d.episodes.len(),
                seasons(&d)
            ),
            None => println!("  {}: ayrıntı yok", alt.provider_name),
        }
    }
}
