//! Which source plays for a title, and why.
//!
//! ```text
//! cargo run --example matchcheck -- "Mr. Robot" --year 2015 --series 1x8 4x3
//! cargo run --example matchcheck -- "Dune" --year 2021 --movie
//! cargo run --example matchcheck -- --pages "Mr. Robot" "Dark"
//! ```
//!
//! Lists every card the search returns with the verdict of the strict matcher
//! against the wanted title, then resolves the given episodes (or the film) and
//! prints the sources left with their running length. `--each` also asks every
//! site alone, which shows a site that files the wrong video. `--pages` opens
//! the series pages of the given titles and reports what the page check and the
//! episode filter change.

use std::time::Duration;

use ozgurceizle_lib::aggregator::Aggregator;
use ozgurceizle_lib::matching::{self, Identity};
use ozgurceizle_lib::models::{EpisodeItem, MediaItem, MediaType, StreamResult};
use ozgurceizle_lib::net;

/// Late sites are still added to a search after its first answer.
const LATE_SITES: Duration = Duration::from_secs(8);

async fn search(agg: &Aggregator, query: &str) -> Vec<MediaItem> {
    agg.search_all(query).await;
    tokio::time::sleep(LATE_SITES).await;
    agg.search_all(query).await
}

/// Each site's own entry of a card.
fn entries(card: &MediaItem) -> Vec<MediaItem> {
    let own = MediaItem {
        alternate_matches: Vec::new(),
        ..card.clone()
    };
    let others = card.alternate_matches.iter().map(|a| MediaItem {
        title: a.title.clone(),
        original_title: a.original_title.clone(),
        year: a.year.clone(),
        url: a.url.clone(),
        provider_id: a.provider_id.clone(),
        provider_name: a.provider_name.clone(),
        media_type: a.media_type,
        ..Default::default()
    });
    std::iter::once(own).chain(others).collect()
}

async fn minutes(url: &str, referer: &str) -> Option<u32> {
    let mut url = url.to_string();
    for _ in 0..3 {
        let text = net::get_html(&url, Some(referer)).await?;
        let first = text
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty() && !l.starts_with('#'))?;
        if text.contains("#EXT-X-STREAM-INF") {
            url = net::absolute_url(first, &url);
            continue;
        }
        let total: f64 = text
            .lines()
            .filter_map(|l| {
                l.strip_prefix("#EXTINF:")?
                    .split(',')
                    .next()?
                    .parse::<f64>()
                    .ok()
            })
            .sum();
        return Some((total / 60.0).round() as u32);
    }
    None
}

async fn print_sources(result: Option<StreamResult>) {
    let Some(result) = result else {
        println!("      bulunamadı");
        return;
    };
    for s in result.sources {
        let length = match s.is_hls {
            true => minutes(&s.stream_url, &s.referer).await,
            false => None,
        };
        println!(
            "      {} | {} | {}",
            s.label,
            length.map_or("süre ?".into(), |m| format!("{m} dk")),
            s.stream_url.chars().take(90).collect::<String>()
        );
    }
}

async fn check_pages(agg: &Aggregator, titles: &[String]) {
    for title in titles {
        for card in search(agg, title).await {
            if card.media_type != MediaType::Series
                || matching::title_key(&card.title) != matching::title_key(title)
            {
                continue;
            }
            for entry in entries(&card) {
                let page = agg.details(&entry).await;
                println!(
                    "{title} | {} | {} | {}",
                    entry.provider_id,
                    entry.url,
                    page.map_or("SAYFA YOK".into(), |p| format!(
                        "{} bölüm, {:?} {:?}",
                        p.episodes.len(),
                        p.title,
                        p.year
                    ))
                );
            }
        }
    }
}

#[tokio::main]
async fn main() {
    let mut args = std::env::args().skip(1).peekable();
    let (mut titles, mut wanted_episodes) = (Vec::new(), Vec::new());
    let (mut year, mut kind, mut each, mut pages) = (None, None, false, false);
    while let Some(arg) = args.next() {
        let numbers = arg
            .split_once('x')
            .and_then(|(s, e)| Some((s.parse::<u32>().ok()?, e.parse::<u32>().ok()?)));
        match arg.as_str() {
            "--year" => year = args.next(),
            "--series" => kind = Some(MediaType::Series),
            "--movie" => kind = Some(MediaType::Movie),
            "--each" => each = true,
            "--pages" => pages = true,
            _ if numbers.is_some() => wanted_episodes.extend(numbers),
            _ => titles.push(arg),
        }
    }
    let agg = Aggregator::new();
    if pages {
        check_pages(&agg, &titles).await;
        return;
    }
    for title in &titles {
        println!("\n## {title} {year:?} {kind:?}");
        let mut chosen = Vec::new();
        for card in search(&agg, title).await {
            for entry in entries(&card) {
                let kind = kind.unwrap_or(entry.media_type);
                // Without --year the card's own year stands in: the question is
                // then only whether the title and type are the same.
                let year = year.as_deref().or(entry.year.as_deref());
                let wanted = Identity::new(title, None, year, "", kind);
                let verdict = matching::same_work(&wanted, &Identity::of(&entry));
                println!(
                    "  {} {} | {} | {:?} | {:?} | {}",
                    verdict.map_or("-   ".into(), |v| format!("{v:?}")),
                    entry.provider_id,
                    entry.title,
                    entry.year,
                    entry.media_type,
                    entry.url
                );
            }
            let kind = kind.unwrap_or(card.media_type);
            let year = year.as_deref().or(card.year.as_deref());
            let wanted = Identity::new(title, None, year, "", kind);
            // A card without a year is a card of its own; the user can open it.
            if entries(&card)
                .iter()
                .any(|e| matching::same_work(&wanted, &Identity::of(e)).is_some())
                || (card.media_type == kind
                    && card.year.is_none()
                    && matching::title_key(&card.title) == matching::title_key(title))
            {
                chosen.push(card);
            }
        }
        for card in chosen {
            println!(
                "  = {} {:?} ({} + {} site)",
                card.title,
                card.year,
                card.provider_id,
                card.alternate_matches.len()
            );
            if card.media_type == MediaType::Movie {
                print_sources(agg.movie_stream(&card, true).await).await;
                continue;
            }
            let Some(show) = agg.details(&card).await else {
                println!("      sayfa yok");
                continue;
            };
            println!("    {} bölüm", show.episodes.len());
            for &(season, episode) in &wanted_episodes {
                println!("    S{season}E{episode}");
                let find = |list: &[EpisodeItem]| {
                    list.iter()
                        .find(|e| (e.season, e.episode) == (season, episode))
                        .cloned()
                };
                let Some(ep) = find(&show.episodes) else {
                    println!("      bölüm yok");
                    continue;
                };
                print_sources(agg.episode_stream(&show, &ep, true).await).await;
                if !each {
                    continue;
                }
                for entry in entries(&card) {
                    let alone = agg.details(&entry).await;
                    let Some(ep) = alone.as_ref().and_then(|d| find(&d.episodes)) else {
                        continue;
                    };
                    println!("     yalnız {} {}", entry.provider_id, ep.url);
                    print_sources(agg.episode_stream(&entry, &ep, true).await).await;
                }
            }
        }
    }
}
