//! İndirme hızı ölçümü: cargo run --release --example dlspeed -- "<film adı>" [parça sayısı]
use std::sync::atomic::AtomicBool;
use std::time::Instant;

use ozgurceizle_lib::aggregator::Aggregator;
use ozgurceizle_lib::hlsdl::{self, Progress};

#[tokio::main]
async fn main() {
    let q = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "Açlık Oyunları".into());
    let n: usize = std::env::args()
        .nth(2)
        .and_then(|s| s.parse().ok())
        .unwrap_or(96);
    let agg = Aggregator::new();
    let item = agg
        .search_all(&q)
        .await
        .into_iter()
        .find(|i| matches!(i.media_type, ozgurceizle_lib::models::MediaType::Movie))
        .expect("film yok");
    println!("film: {} ({})", item.title, item.provider_name);
    let stream = agg.movie_stream(&item, false).await.expect("akış yok");
    let never = AtomicBool::new(false);
    for v in &stream.sources {
        let Ok(url) = url::Url::parse(&v.stream_url) else {
            continue;
        };
        let Ok((_, mut pl)) = hlsdl::resolve_media(&url, &v.referer, None, &never).await else {
            continue;
        };
        println!("kaynak: {} — {} parça", v.label, pl.segments.len());
        pl.segments.truncate(n);
        let out = std::env::temp_dir().join("dlspeed.ts");
        for parallel in [4usize, 16, 32] {
            let progress = Progress::default();
            let t = Instant::now();
            let r =
                hlsdl::fetch_track_with(&pl, &v.referer, &out, &progress, None, &never, parallel)
                    .await;
            let secs = t.elapsed().as_secs_f64();
            let mb = progress.bytes.load(std::sync::atomic::Ordering::Relaxed) as f64 / 1e6;
            println!(
                "  {parallel:>2} paralel: {mb:.1} MB / {secs:.1} sn = {:.1} MB/s {}",
                mb / secs,
                r.err().unwrap_or_default()
            );
        }
        let _ = std::fs::remove_file(out);
        break;
    }
}
