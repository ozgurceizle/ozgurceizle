//! Live smoke test: `cargo run --example smoke -- [query]`
use ozgurceizle_lib::aggregator::Aggregator;
use ozgurceizle_lib::models::MediaType;
use std::time::Instant;

#[tokio::main]
async fn main() {
    let q = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "inception".into());
    let agg = Aggregator::new();

    let t = Instant::now();
    let pop = agg.popular_all(true).await;
    println!("popular: {} items in {:?}", pop.len(), t.elapsed());
    let mut per: std::collections::BTreeMap<String, usize> = Default::default();
    for i in &pop {
        *per.entry(i.provider_id.clone()).or_default() += 1;
        for a in &i.alternate_matches {
            *per.entry(format!("{}(alt)", a.provider_id)).or_default() += 1;
        }
    }
    println!("  per provider: {per:?}");

    let t = Instant::now();
    let found = agg.search_all(&q).await;
    println!("search '{q}': {} items in {:?}", found.len(), t.elapsed());
    for i in found.iter().take(8) {
        println!(
            "  [{}] {:?} {} +{} {}",
            i.provider_id,
            i.media_type,
            i.title,
            i.alternate_matches.len(),
            i.url
        );
    }

    if let Some(m) = found
        .iter()
        .find(|i| i.media_type == MediaType::Movie)
        .or(pop.iter().find(|i| i.media_type == MediaType::Movie))
    {
        let t = Instant::now();
        match agg.movie_stream(m, false).await {
            Some(s) => {
                println!(
                    "movie stream for '{}' in {:?}: {} sources",
                    m.title,
                    t.elapsed(),
                    s.sources.len()
                );
                for v in &s.sources {
                    println!(
                        "  - {} | {} | hls={} subs={} | {}",
                        v.label,
                        v.quality,
                        v.is_hls,
                        v.subtitles.len(),
                        &v.stream_url[..v.stream_url.len().min(90)]
                    );
                }
            }
            None => println!("movie stream for '{}': NONE ({:?})", m.title, t.elapsed()),
        }
    }

    if let Some(s) = pop.iter().find(|i| i.media_type == MediaType::Series) {
        let t = Instant::now();
        match agg.details(s).await {
            Some(d) => {
                println!(
                    "series details '{}' [{}]: {} episodes in {:?}",
                    d.title,
                    d.provider_id,
                    d.episodes.len(),
                    t.elapsed()
                );
                if let Some(ep) = d.episodes.first() {
                    let t = Instant::now();
                    match agg.episode_stream(&d, ep, false).await {
                        Some(st) => println!(
                            "  episode '{}' stream: {} sources in {:?}, first={}",
                            ep.title,
                            st.sources.len(),
                            t.elapsed(),
                            st.sources[0].label
                        ),
                        None => {
                            println!("  episode '{}' stream: NONE ({:?})", ep.title, t.elapsed())
                        }
                    }
                }
            }
            None => println!("series details '{}': NONE", s.title),
        }
    }
}
