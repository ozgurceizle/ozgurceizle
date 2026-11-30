//! Live check for the Internet Archive provider: popular, search, details and
//! stream, then a Range request against the chosen MP4.
//!
//!   cargo run --example archiveprobe -- ["search query"]
use ozgurceizle_lib::models::MediaType;
use ozgurceizle_lib::providers::archive::ArchiveProvider;
use ozgurceizle_lib::providers::trait_def::MediaProvider;

async fn range_check(url: &str, referer: &str) -> String {
    let res = reqwest::Client::new()
        .get(url)
        .header("Range", "bytes=0-1023")
        .header("Referer", referer)
        .send()
        .await;
    match res {
        Ok(r) => format!(
            "{} {} final={}",
            r.status().as_u16(),
            r.headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("-"),
            r.url()
        ),
        Err(e) => format!("error: {e}"),
    }
}

#[tokio::main]
async fn main() {
    let query = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "Night of the Living Dead".into());
    let p = ArchiveProvider;

    let popular = p.get_popular().await;
    let movies = popular
        .iter()
        .filter(|i| i.media_type == MediaType::Movie)
        .count();
    println!("popular: {} items ({movies} movies)", popular.len());
    for i in popular.iter().take(5) {
        println!("  {:?} {} ({:?}) {}", i.media_type, i.title, i.year, i.url);
    }

    let found = p.search(&query).await;
    println!("search {query:?}: {} items", found.len());
    for i in found.iter().take(5) {
        println!("  {:?} {} ({:?}) {}", i.media_type, i.title, i.year, i.url);
    }

    let mut checked = 0;
    let picks = found.iter().take(3).chain(
        popular
            .iter()
            .filter(|i| i.media_type == MediaType::Series)
            .take(1),
    );
    for item in picks {
        let Some(d) = p.get_details(&item.url).await else {
            println!("details FAIL {}", item.url);
            continue;
        };
        println!(
            "details: {} {:?} episodes={}",
            d.title,
            d.media_type,
            d.episodes.len()
        );
        let target = d
            .episodes
            .first()
            .map(|e| e.url.clone())
            .unwrap_or(d.url.clone());
        let Some(s) = p.extract_stream(&target).await else {
            println!("  stream FAIL {target}");
            continue;
        };
        println!(
            "  stream {} [{}] sources={} subs={}",
            s.stream_url,
            s.quality,
            s.sources.len(),
            s.subtitles.len()
        );
        println!("  range: {}", range_check(&s.stream_url, &s.referer).await);
        checked += 1;
    }
    println!("streams checked: {checked}");
}
