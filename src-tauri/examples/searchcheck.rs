//! Prints what a search returns (after merging and filtering), and HDFilm VIP's
//! popular list, to check filler and "coming soon" handling by eye.
//!
//!   cargo run --example searchcheck -- "Kuruluş Osman"
use ozgurceizle_lib::aggregator::Aggregator;
use ozgurceizle_lib::providers::hdfilmvip::HdfilmVipProvider;
use ozgurceizle_lib::providers::trait_def::MediaProvider;

#[tokio::main]
async fn main() {
    let query = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "Kuruluş Osman".into());
    let agg = Aggregator::new();
    // The app loads the front pages first; the filler check uses them.
    let front = agg.popular_all(false).await;
    println!("ana sayfalardan {} içerik", front.len());
    let results = agg.search_all(&query).await;
    println!("'{query}' için {} sonuç:", results.len());
    for r in results.iter().take(15) {
        println!(
            "  {} [{}{}]",
            r.title,
            r.provider_id,
            if r.alternate_matches.is_empty() {
                String::new()
            } else {
                format!(" +{}", r.alternate_matches.len())
            }
        );
    }
    let popular = HdfilmVipProvider.get_popular().await;
    println!("\nHDFilm VIP popüler ({}):", popular.len());
    for p in &popular {
        println!("  {}", p.url);
    }
}
