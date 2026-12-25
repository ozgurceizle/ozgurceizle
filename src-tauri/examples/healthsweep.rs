//! Live health sweep: every registered provider is asked for its popular list,
//! a search, details and a stream, and the stream is followed through the local
//! proxy down to real media bytes.
//!
//!   cargo run --release --example healthsweep -- [--out sweep.json] [--query "text"] [--items N] [id ...]
//!
//! With no ids every provider runs (concurrently). `--query` replaces the
//! per-provider default search text. `--items` is how many films and how many
//! series are opened per provider (default 3 each): half from the search, the
//! rest from the popular list.
//!
//! No hidden browser window exists here, so a site behind a Cloudflare challenge
//! answers nothing; the app itself may still open it (cloudflare.rs).
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures::future::join_all;
use ozgurceizle_lib::models::{MediaItem, MediaType, StreamResult};
use ozgurceizle_lib::providers::trait_def::MediaProvider;
use ozgurceizle_lib::providers::*;
use ozgurceizle_lib::proxy::StreamProxy;
use serde_json::{json, Value};
use tokio::sync::Semaphore;

const POPULAR_TIMEOUT: Duration = Duration::from_secs(30);
const SEARCH_TIMEOUT: Duration = Duration::from_secs(25);
const DETAILS_TIMEOUT: Duration = Duration::from_secs(30);
const EXTRACT_TIMEOUT: Duration = Duration::from_secs(60);
const FETCH_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_SOURCES_CHECKED: usize = 4;

/// Same set and order as `Aggregator::new()`.
fn providers() -> Vec<Arc<dyn MediaProvider>> {
    vec![
        Arc::new(kultfilmler::KultfilmlerProvider),
        Arc::new(jetfilm::JetfilmProvider),
        Arc::new(filmmodu::FilmmoduProvider),
        Arc::new(fullhdfilm::FullhdfilmProvider),
        Arc::new(hdfilmvip::HdfilmVipProvider),
        Arc::new(drfilm::DrfilmProvider),
        Arc::new(filmkovasi::FilmkovasiProvider),
        Arc::new(diziyou::DiziyouProvider),
        Arc::new(filmizle::FilmizleProvider),
        Arc::new(filmekseni::FilmekseniProvider),
        Arc::new(sinemaizle::SinemaizleProvider),
        Arc::new(hdfilmcenneti::HdfilmcennetiProvider),
        Arc::new(infilmizle::InfilmizleProvider),
        Arc::new(filmcix::FilmcixProvider),
        Arc::new(filmanya::FilmanyaProvider),
        Arc::new(blender::BlenderProvider),
        Arc::new(filmizleyin::FilmizleyinProvider),
        Arc::new(puhutv::PuhutvProvider),
        Arc::new(showtv::ShowtvProvider),
        Arc::new(kanald::KanaldProvider),
        Arc::new(atv::AtvProvider),
        Arc::new(startv::StartvProvider),
        Arc::new(tv2::Tv2Provider),
        Arc::new(tv8::Tv8Provider),
        Arc::new(dizifon::DizifonProvider),
        Arc::new(dizipub::DizipubProvider),
        Arc::new(dizilla::DizillaProvider),
        Arc::new(dizipal::DizipalProvider),
        Arc::new(dizifilmizle::DizifilmizleProvider),
        Arc::new(izlemovie::IzleMovieProvider),
        Arc::new(dizirella::DizirellaProvider),
        Arc::new(ddizi::DdiziProvider),
        Arc::new(koreanturk::KoreanturkProvider),
        Arc::new(diziasya::DiziasyaProvider),
        Arc::new(dramakolik::DramaKolikProvider),
        Arc::new(tranimeizle::TranimeizleProvider),
        Arc::new(animecix::AnimecixProvider),
        Arc::new(anizm::AnizmProvider),
        Arc::new(animeizle::AnimeizleProvider),
        Arc::new(turkceanime::TurkceanimeProvider),
        Arc::new(belgeselx::BelgeselxProvider),
        Arc::new(rarefilmm::RarefilmmProvider),
        Arc::new(archive::ArchiveProvider),
        Arc::new(legal::LegalArchiveProvider),
        Arc::new(youtube::YoutubeProvider),
        Arc::new(nowtv::NowTv),
        Arc::new(minikago::MinikaGo),
        Arc::new(trtcocuk::TrtCocuk),
        Arc::new(hdfilmcehennemi::HdfilmcehennemiProvider),
    ]
}

/// A search text the site is expected to know.
fn default_query(id: &str) -> &'static str {
    match id {
        "diziyou" | "dizifon" | "dizipub" | "dizilla" | "dizipal" | "dizifilmizle"
        | "dizirella" => "breaking bad",
        "ddizi" | "kanald" => "yargı",
        "atv" => "kuruluş",
        "showtv" => "kızılcık",
        "startv" => "kral",
        "tv8" => "masterchef",
        "tv2" => "survivor",
        "nowtv" => "yasak elma",
        "puhutv" => "şahsiyet",
        "koreanturk" | "diziasya" | "dramakolik" => "love",
        "tranimeizle" | "animecix" | "anizm" | "animeizle" | "turkceanime" => "naruto",
        "belgeselx" => "uzay",
        "archive" => "chaplin",
        "nasa" => "apollo",
        "rarefilmm" => "night",
        "youtube" => "film",
        "blender" => "spring",
        "minikago" => "sünger bob",
        "trtcocuk" => "rafadan tayfa",
        _ => "matrix",
    }
}

fn fold(text: &str) -> String {
    text.to_lowercase()
        .chars()
        .map(|c| match c {
            'ı' | 'i' | 'İ' => 'i',
            'ş' => 's',
            'ğ' => 'g',
            'ü' => 'u',
            'ö' => 'o',
            'ç' => 'c',
            other => other,
        })
        .filter(|c| c.is_alphanumeric() || c.is_whitespace())
        .collect()
}

/// How many results carry every query word in a title.
fn relevant(items: &[MediaItem], query: &str) -> usize {
    let q = fold(query);
    let words: Vec<&str> = q.split_whitespace().collect();
    items
        .iter()
        .filter(|i| {
            let hay = format!(
                "{} {}",
                fold(&i.title),
                fold(i.original_title.as_deref().unwrap_or(""))
            );
            words.iter().all(|w| hay.contains(w))
        })
        .count()
}

fn list_stats(items: &[MediaItem]) -> Value {
    json!({
        "n": items.len(),
        "noTitle": items.iter().filter(|i| i.title.trim().is_empty()).count(),
        "noPoster": items.iter().filter(|i| i.poster.trim().is_empty()).count(),
        "noUrl": items.iter().filter(|i| i.url.trim().is_empty()).count(),
        "movies": items.iter().filter(|i| i.media_type == MediaType::Movie).count(),
        "series": items.iter().filter(|i| i.media_type == MediaType::Series).count(),
        "sample": items.iter().take(3).map(|i| i.title.clone()).collect::<Vec<_>>(),
    })
}

async fn head_bytes(url: &str, limit: usize) -> Result<(u16, String, Vec<u8>), String> {
    let fut = async {
        let mut res = reqwest::Client::new()
            .get(url)
            .send()
            .await
            .map_err(|e| format!("send: {e}"))?;
        let status = res.status().as_u16();
        let ct = res
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        let mut buf = Vec::new();
        while buf.len() < limit {
            match res.chunk().await {
                Ok(Some(c)) => buf.extend_from_slice(&c),
                Ok(None) => break,
                Err(e) => {
                    if buf.is_empty() {
                        return Err(format!("body: {e}"));
                    }
                    break;
                }
            }
        }
        Ok((status, ct, buf))
    };
    tokio::time::timeout(FETCH_TIMEOUT, fut)
        .await
        .map_err(|_| "timeout".to_string())?
}

fn classify_media(b: &[u8]) -> Option<&'static str> {
    if b.first() == Some(&0x47) {
        return Some("ts");
    }
    if b.starts_with(b"ID3") {
        return Some("aac/id3");
    }
    if b.len() >= 8 && matches!(&b[4..8], b"ftyp" | b"styp" | b"moof" | b"sidx" | b"moov") {
        return Some("mp4");
    }
    if b.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
        return Some("webm");
    }
    None
}

fn is_playlist(text: &str) -> bool {
    text.trim_start_matches('\u{feff}')
        .trim_start()
        .starts_with("#EXTM3U")
}

fn first_uri(playlist: &str) -> Option<String> {
    playlist
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with('#'))
        .map(str::to_string)
}

/// Follows playlist → variant → first segment through the proxy.
/// Ok((what answered, variants in the master playlist)).
async fn deep_probe(proxied: &str) -> Result<(String, usize), String> {
    let (st, ct, body) = head_bytes(proxied, 2 * 1024 * 1024).await?;
    if !(200..300).contains(&st) {
        return Err(format!("source HTTP {st}"));
    }
    if let Some(kind) = classify_media(&body) {
        return Ok((format!("direct {kind} HTTP {st}"), 1));
    }
    let mut playlist = String::from_utf8_lossy(&body).to_string();
    if !is_playlist(&playlist) {
        let head: String = body.iter().take(12).map(|b| format!("{b:02x}")).collect();
        return Err(format!(
            "HTTP {st} but not media/playlist ct={ct} head={head}"
        ));
    }
    let variants = playlist
        .lines()
        .filter(|l| l.starts_with("#EXT-X-STREAM-INF"))
        .count()
        .max(1);
    for hop in 1..=3u32 {
        let uri = first_uri(&playlist).ok_or("empty playlist")?;
        let (st, ct, b) = head_bytes(&uri, 4096)
            .await
            .map_err(|e| format!("hop{hop}: {e}"))?;
        if !(200..300).contains(&st) {
            return Err(format!("hop{hop} HTTP {st}"));
        }
        if let Some(kind) = classify_media(&b) {
            return Ok((format!("hls {kind} HTTP {st} (hops={hop})"), variants));
        }
        let text = String::from_utf8_lossy(&b).to_string();
        if is_playlist(&text) {
            let (_, _, full) = head_bytes(&uri, 2 * 1024 * 1024).await?;
            playlist = String::from_utf8_lossy(&full).to_string();
            continue;
        }
        if playlist.contains("#EXT-X-KEY") && playlist.contains("AES-128") {
            return Ok((
                format!("hls aes-128 segment HTTP {st} (hops={hop}, not decrypted)"),
                variants,
            ));
        }
        let head: String = b.iter().take(12).map(|x| format!("{x:02x}")).collect();
        return Err(format!("hop{hop} segment not media ct={ct} head={head}"));
    }
    Err("playlist nesting too deep".into())
}

async fn check_stream(proxy: &StreamProxy, res: &StreamResult) -> Vec<Value> {
    let mut out = Vec::new();
    for v in res.sources.iter().take(MAX_SOURCES_CHECKED) {
        let referer = if v.referer.is_empty() {
            res.referer.clone()
        } else {
            v.referer.clone()
        };
        let proxied = proxy.proxy_stream_url(&v.stream_url, Some(&referer));
        let started = Instant::now();
        let r = deep_probe(&proxied).await;
        out.push(json!({
            "label": v.label, "quality": v.quality, "isHls": v.is_hls,
            "subs": v.subtitles.len(), "referer": referer,
            "ok": r.is_ok(),
            "detail": match &r { Ok((d, _)) => d.clone(), Err(e) => e.clone() },
            "variants": r.as_ref().map(|(_, n)| *n).unwrap_or(0),
            "ms": started.elapsed().as_millis() as u64,
            "url": v.stream_url.chars().take(160).collect::<String>(),
        }));
    }
    out
}

async fn stream_step(p: &Arc<dyn MediaProvider>, proxy: &StreamProxy, target: &str) -> Value {
    let started = Instant::now();
    let res = tokio::time::timeout(EXTRACT_TIMEOUT, p.extract_stream(target)).await;
    let secs = started.elapsed().as_secs_f32();
    let mut res = match res {
        Err(_) => return json!({"target": target, "extract": "timeout", "secs": secs}),
        Ok(None) => return json!({"target": target, "extract": "none", "secs": secs}),
        Ok(Some(r)) => r,
    };
    res.ensure_primary_source(p.name());
    let sources = check_stream(proxy, &res).await;
    json!({
        "target": target, "extract": "ok", "secs": secs,
        "sourceCount": res.sources.len(),
        "subs": res.subtitles.len(),
        "playable": sources.iter().filter(|s| s["ok"] == true).count(),
        "sources": sources,
    })
}

/// Details and a stream for one title (first episode, then the last one if that fails).
async fn title_step(p: &Arc<dyn MediaProvider>, proxy: &StreamProxy, item: &MediaItem) -> Value {
    let started = Instant::now();
    let details = tokio::time::timeout(DETAILS_TIMEOUT, p.get_details(&item.url)).await;
    let secs = started.elapsed().as_secs_f32();
    let is_series = item.media_type == MediaType::Series;
    let mut out = json!({
        "title": item.title, "url": item.url,
        "type": if is_series { "series" } else { "movie" },
        "detailsSecs": secs,
    });
    let details = match details {
        Err(_) => {
            out["details"] = json!("timeout");
            None
        }
        Ok(None) => {
            out["details"] = json!("none");
            None
        }
        Ok(Some(d)) => {
            let mut seasons: Vec<u32> = d.episodes.iter().map(|e| e.season).collect();
            seasons.sort_unstable();
            seasons.dedup();
            out["details"] = json!("ok");
            out["detailsType"] = json!(format!("{:?}", d.media_type));
            out["poster"] = json!(!d.poster.is_empty());
            out["description"] = json!(d.description.as_deref().is_some_and(|t| !t.is_empty()));
            out["year"] = json!(d.year);
            out["seasons"] = json!(seasons.len());
            out["episodes"] = json!(d.episodes.len());
            Some(d)
        }
    };
    let episodes = details.map(|d| d.episodes).unwrap_or_default();
    if episodes.is_empty() {
        if is_series {
            out["stream"] = json!({"extract": "skipped: no episodes"});
        } else {
            out["stream"] = stream_step(p, proxy, &item.url).await;
        }
        return out;
    }
    let first = &episodes[0];
    out["episode"] = json!(format!("S{}E{}", first.season, first.episode));
    let mut stream = stream_step(p, proxy, &first.url).await;
    if stream["playable"].as_u64().unwrap_or(0) == 0 && episodes.len() > 1 {
        let last = &episodes[episodes.len() - 1];
        let retry = stream_step(p, proxy, &last.url).await;
        out["firstEpisodeStream"] = stream;
        out["episode"] = json!(format!("S{}E{} (last)", last.season, last.episode));
        stream = retry;
    }
    out["stream"] = stream;
    out
}

/// Up to `n` titles of one kind: search hits and popular titles in turn, no repeats.
fn pick(found: &[MediaItem], popular: &[MediaItem], kind: MediaType, n: usize) -> Vec<MediaItem> {
    let of_kind = |list: &[MediaItem]| -> Vec<MediaItem> {
        list.iter()
            .filter(|i| i.media_type == kind && !i.url.is_empty())
            .cloned()
            .collect()
    };
    let (a, b) = (of_kind(found), of_kind(popular));
    let mut out: Vec<MediaItem> = Vec::new();
    for i in 0..a.len().max(b.len()) {
        for item in [a.get(i), b.get(i)].into_iter().flatten() {
            if out.len() < n && !out.iter().any(|o| o.url == item.url) {
                out.push(item.clone());
            }
        }
    }
    out
}

async fn sweep(
    p: Arc<dyn MediaProvider>,
    proxy: StreamProxy,
    query: Option<String>,
    items: usize,
) -> Value {
    let started = Instant::now();
    let popular = tokio::time::timeout(POPULAR_TIMEOUT, p.get_popular()).await;
    let popular_secs = started.elapsed().as_secs_f32();
    let popular_timed_out = popular.is_err();
    let popular = popular.unwrap_or_default();

    let mut query = query.unwrap_or_else(|| default_query(p.id()).to_string());
    let started = Instant::now();
    let found = tokio::time::timeout(SEARCH_TIMEOUT, p.search(&query)).await;
    let mut search_secs = started.elapsed().as_secs_f32();
    let mut search_timed_out = found.is_err();
    let mut found = found.unwrap_or_default();
    let mut first_query = None;
    if found.is_empty() {
        // The default text may simply not be in this catalog: ask for a title the site lists.
        let word = popular.iter().find_map(|i| {
            i.title
                .split_whitespace()
                .find(|w| w.chars().count() >= 4 && w.chars().all(char::is_alphabetic))
                .map(str::to_string)
        });
        if let Some(word) = word {
            first_query = Some(
                json!({"query": query, "n": 0, "secs": search_secs, "timeout": search_timed_out}),
            );
            query = word;
            let started = Instant::now();
            let again = tokio::time::timeout(SEARCH_TIMEOUT, p.search(&query)).await;
            search_secs = started.elapsed().as_secs_f32();
            search_timed_out = again.is_err();
            found = again.unwrap_or_default();
        }
    }

    let picked: Vec<MediaItem> = pick(&found, &popular, MediaType::Movie, items)
        .into_iter()
        .chain(pick(&found, &popular, MediaType::Series, items))
        .collect();
    let local = Arc::new(Semaphore::new(2));
    let titles: Vec<Value> = join_all(picked.iter().map(|item| {
        let (p, proxy, local) = (p.clone(), proxy.clone(), local.clone());
        async move {
            let _permit = local.acquire().await.unwrap();
            title_step(&p, &proxy, item).await
        }
    }))
    .await;

    let details_ok = !titles.is_empty()
        && titles.iter().all(|t| {
            t["details"] == "ok"
                && (t["type"] == "movie" || t["episodes"].as_u64().unwrap_or(0) > 0)
        });
    let playable = titles
        .iter()
        .filter(|t| t["stream"]["playable"].as_u64().unwrap_or(0) > 0)
        .count();
    let ratio = |kind: &str| -> (usize, usize) {
        let of_kind: Vec<&Value> = titles.iter().filter(|t| t["type"] == kind).collect();
        let ok = of_kind
            .iter()
            .filter(|t| t["stream"]["playable"].as_u64().unwrap_or(0) > 0)
            .count();
        (ok, of_kind.len())
    };
    let (movies, series) = (ratio("movie"), ratio("series"));
    // OK: lists, search and details answer and at least two thirds of each kind play.
    let enough = |(ok, n): (usize, usize)| n == 0 || ok * 3 >= n * 2;
    let status = if playable == 0 {
        "BROKEN"
    } else if popular.is_empty()
        || found.is_empty()
        || !details_ok
        || !enough(movies)
        || !enough(series)
    {
        "DEGRADED"
    } else {
        "OK"
    };
    println!(
        "{:16} {:8} popular={:3} {:5.1}s  search[{}]={:3} rel={:3} {:5.1}s  details={}  films {}/{}  series {}/{}",
        p.id(),
        status,
        popular.len(),
        popular_secs,
        query,
        found.len(),
        relevant(&found, &query),
        search_secs,
        if details_ok { "ok" } else { "NO" },
        movies.0,
        movies.1,
        series.0,
        series.1,
    );
    json!({
        "id": p.id(), "name": p.name(), "priority": p.priority(),
        "supportsSeries": p.supports_series(), "status": status,
        "moviesPlayable": [movies.0, movies.1], "seriesPlayable": [series.0, series.1],
        "popular": {"secs": popular_secs, "timeout": popular_timed_out, "stats": list_stats(&popular)},
        "search": {
            "query": query, "secs": search_secs, "timeout": search_timed_out,
            "relevant": relevant(&found, &query), "stats": list_stats(&found),
            "firstTry": first_query,
        },
        "titles": titles,
    })
}

#[tokio::main]
async fn main() {
    // The repository's site address map, as the app applies it (sites.rs).
    if let Some(map) =
        std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../sites.json"))
            .ok()
            .and_then(|t| ozgurceizle_lib::sites::parse(&t))
    {
        ozgurceizle_lib::sites::set(map);
    }
    let mut out_path = "healthsweep.json".to_string();
    let mut query = None;
    let mut items = 3usize;
    let mut ids: Vec<String> = Vec::new();
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--out" => out_path = args.next().expect("--out needs a path"),
            "--query" => query = args.next(),
            "--items" => items = args.next().and_then(|n| n.parse().ok()).expect("--items N"),
            _ => ids.push(arg.to_lowercase()),
        }
    }
    let chosen: Vec<_> = providers()
        .into_iter()
        .filter(|p| ids.is_empty() || ids.iter().any(|id| id == p.id()))
        .collect();
    if chosen.is_empty() {
        eprintln!("no provider matches {ids:?}");
        std::process::exit(2);
    }
    let proxy = StreamProxy::start().await.expect("proxy");
    let gate = Arc::new(Semaphore::new(16));
    let tasks = chosen.into_iter().map(|p| {
        let proxy = proxy.clone();
        let gate = gate.clone();
        let query = query.clone();
        tokio::spawn(async move {
            let _permit = gate.acquire().await.unwrap();
            sweep(p, proxy, query, items).await
        })
    });
    let all: Vec<Value> = join_all(tasks)
        .await
        .into_iter()
        .map(|r| r.unwrap_or_else(|e| json!({"status": "PANIC", "error": e.to_string()})))
        .collect();
    std::fs::write(&out_path, serde_json::to_string_pretty(&all).unwrap()).unwrap();
    let count = |s: &str| all.iter().filter(|r| r["status"] == s).count();
    println!(
        "\nOK {}  DEGRADED {}  BROKEN {}  PANIC {}  -> {out_path}",
        count("OK"),
        count("DEGRADED"),
        count("BROKEN"),
        count("PANIC")
    );
    let hosts = ozgurceizle_lib::net::unresolved_hosts();
    if !hosts.is_empty() {
        println!("UNRESOLVED embed hosts:");
        for (host, n) in hosts.iter().take(20) {
            println!("  {n:>4}  {host}");
        }
    }
}
