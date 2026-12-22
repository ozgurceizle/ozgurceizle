//! Mass playback test: for every provider, take popular movies and series,
//! resolve their streams and follow each source through the local proxy down
//! to real video bytes (TS / fMP4 / MP4), the way the player would.
//!
//!   cargo run --release --example massprobe -- [movies_per_provider] [series_per_provider] [out.json]
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures::future::join_all;
use ozgurceizle_lib::aggregator::Aggregator;
use ozgurceizle_lib::models::{MediaItem, MediaType, StreamResult};
use ozgurceizle_lib::providers::trait_def::MediaProvider;
use ozgurceizle_lib::providers::*;
use ozgurceizle_lib::proxy::StreamProxy;
use serde_json::json;
use tokio::sync::Semaphore;

const ITEM_TIMEOUT: Duration = Duration::from_secs(60);
const FETCH_TIMEOUT: Duration = Duration::from_secs(25);

fn providers() -> Vec<Arc<dyn MediaProvider>> {
    vec![
        Arc::new(kultfilmler::KultfilmlerProvider),
        Arc::new(jetfilm::JetfilmProvider),
        Arc::new(filmmodu::FilmmoduProvider),
        Arc::new(hdfilmvip::HdfilmVipProvider),
        Arc::new(drfilm::DrfilmProvider),
        Arc::new(diziyou::DiziyouProvider),
        Arc::new(filmizle::FilmizleProvider),
        Arc::new(infilmizle::InfilmizleProvider),
        Arc::new(filmcix::FilmcixProvider),
        Arc::new(filmanya::FilmanyaProvider),
        Arc::new(blender::BlenderProvider),
        Arc::new(filmizleyin::FilmizleyinProvider),
        Arc::new(dizifon::DizifonProvider),
        Arc::new(dizipub::DizipubProvider),
        Arc::new(dizilla::DizillaProvider),
        Arc::new(dizipal::DizipalProvider),
        Arc::new(dizifilmizle::DizifilmizleProvider),
        Arc::new(izlemovie::IzleMovieProvider),
        Arc::new(dizirella::DizirellaProvider),
        Arc::new(cizgimax::CizgimaxProvider),
        Arc::new(archive::ArchiveProvider),
        Arc::new(nowtv::NowTv),
        Arc::new(minikago::MinikaGo),
        Arc::new(dramakolik::DramaKolikProvider),
        Arc::new(turkceanime::TurkceanimeProvider),
        Arc::new(trtcocuk::TrtCocuk),
    ]
}

/// Reads at most `limit` bytes of a response body.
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

fn first_uri(playlist: &str) -> Option<String> {
    playlist
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with('#'))
        .map(str::to_string)
}

fn classify_media(b: &[u8]) -> Option<&'static str> {
    if b.len() > 188 && b[0] == 0x47 && b[188] == 0x47 {
        return Some("ts");
    }
    if b.first() == Some(&0x47) {
        return Some("ts");
    }
    if b.starts_with(b"ID3") {
        return Some("aac/id3");
    }
    if b.len() >= 8 && matches!(&b[4..8], b"ftyp" | b"styp" | b"moof" | b"sidx") {
        return Some("mp4");
    }
    if b.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
        return Some("webm");
    }
    None
}

/// Follows playlist → variant → first segment through the proxy.
async fn deep_probe(proxied: &str) -> Result<String, String> {
    let (st, ct, body) = head_bytes(proxied, 2 * 1024 * 1024).await?;
    if !(200..300).contains(&st) {
        return Err(format!("source HTTP {st}"));
    }
    if let Some(kind) = classify_media(&body) {
        return Ok(format!("direct {kind}"));
    }
    let text = String::from_utf8_lossy(&body).to_string();
    if !text
        .trim_start_matches('\u{feff}')
        .trim_start()
        .starts_with("#EXTM3U")
    {
        let head: String = body.iter().take(12).map(|b| format!("{b:02x}")).collect();
        return Err(format!("not media/playlist ct={ct} head={head}"));
    }
    let mut playlist = text;
    let mut hops: u32 = 0;
    loop {
        hops += 1;
        let uri = first_uri(&playlist).ok_or("empty playlist")?;
        if !uri.starts_with("http://127.0.0.1") {
            return Err(format!(
                "playlist URI not proxied: {}",
                &uri[..uri.len().min(80)]
            ));
        }
        let (st, ct, b) = head_bytes(&uri, 4096)
            .await
            .map_err(|e| format!("hop{hops}: {e}"))?;
        if !(200..300).contains(&st) {
            return Err(format!("hop{hops} HTTP {st}"));
        }
        if let Some(kind) = classify_media(&b) {
            return Ok(format!("hls {kind} (hops={hops})"));
        }
        let t = String::from_utf8_lossy(&b).to_string();
        if t.trim_start().starts_with("#EXTM3U") && hops < 3 {
            // Re-fetch the whole nested playlist.
            let (_, _, full) = head_bytes(&uri, 2 * 1024 * 1024).await?;
            playlist = String::from_utf8_lossy(&full).to_string();
            continue;
        }
        // Encrypted segment: fetch the key the way hls.js would and decrypt.
        if let Some(key_line) = playlist
            .lines()
            .find(|l| l.starts_with("#EXT-X-KEY") && l.contains("AES-128"))
        {
            return check_aes(&playlist, key_line, &b, hops).await;
        }
        let head: String = b.iter().take(12).map(|x| format!("{x:02x}")).collect();
        return Err(format!("hop{hops} segment not media ct={ct} head={head}"));
    }
}

fn attr(line: &str, name: &str) -> Option<String> {
    let key = format!("{name}=");
    let i = line.find(&key)? + key.len();
    let rest = &line[i..];
    match rest.strip_prefix('"') {
        Some(quoted) => quoted.split('"').next().map(str::to_string),
        None => rest.split(',').next().map(str::to_string),
    }
}

async fn check_aes(
    playlist: &str,
    key_line: &str,
    segment: &[u8],
    hops: u32,
) -> Result<String, String> {
    use cbc::cipher::{block_padding::NoPadding, BlockDecryptMut, KeyIvInit};
    let key_uri = attr(key_line, "URI").ok_or("key without URI")?;
    if !key_uri.starts_with("http://127.0.0.1") {
        return Err(format!(
            "key URI not proxied: {}",
            &key_uri[..key_uri.len().min(80)]
        ));
    }
    let (kst, _, key) = head_bytes(&key_uri, 64)
        .await
        .map_err(|e| format!("key: {e}"))?;
    if kst >= 300 || key.len() != 16 {
        return Err(format!("key HTTP {kst} len {}", key.len()));
    }
    let seq: u128 = playlist
        .lines()
        .find_map(|l| l.strip_prefix("#EXT-X-MEDIA-SEQUENCE:"))
        .and_then(|v| v.trim().parse().ok())
        .unwrap_or(0);
    let iv: [u8; 16] = match attr(key_line, "IV") {
        Some(hex_iv) => {
            let h = hex_iv.trim_start_matches("0x").trim_start_matches("0X");
            let bytes = hex::decode(format!("{h:0>32}")).map_err(|_| "bad IV".to_string())?;
            let mut out = [0u8; 16];
            out.copy_from_slice(&bytes[bytes.len() - 16..]);
            out
        }
        None => seq.to_be_bytes(),
    };
    let mut buf = segment[..(segment.len() / 16) * 16].to_vec();
    let dec = cbc::Decryptor::<aes::Aes128>::new_from_slices(&key, &iv)
        .map_err(|_| "bad key".to_string())?;
    let plain = dec
        .decrypt_padded_mut::<NoPadding>(&mut buf)
        .map_err(|_| "decrypt failed".to_string())?;
    match classify_media(plain) {
        Some(kind) => Ok(format!("hls aes-128 {kind} (hops={hops})")),
        None => Err(format!(
            "aes segment decrypts to non-media ({:02x}{:02x})",
            plain[0], plain[1]
        )),
    }
}

async fn check_stream(proxy: &StreamProxy, res: &StreamResult) -> Vec<serde_json::Value> {
    let mut out = Vec::new();
    for v in &res.sources {
        let referer = if v.referer.is_empty() {
            res.referer.clone()
        } else {
            v.referer.clone()
        };
        let proxied = proxy.proxy_stream_url(&v.stream_url, Some(&referer));
        let started = Instant::now();
        let r = deep_probe(&proxied).await;
        out.push(json!({
            "label": v.label, "isHls": v.is_hls, "subs": v.subtitles.len(),
            "ok": r.is_ok(), "detail": r.clone().unwrap_or_else(|e| e),
            "ms": started.elapsed().as_millis() as u64,
            "url": v.stream_url.chars().take(140).collect::<String>(),
        }));
    }
    out
}

async fn test_item(
    p: Arc<dyn MediaProvider>,
    proxy: StreamProxy,
    item: MediaItem,
) -> serde_json::Value {
    let started = Instant::now();
    let fut = async {
        let (target_url, episode) = if item.media_type == MediaType::Series {
            let d = p.get_details(&item.url).await;
            match d.as_ref().and_then(|d| d.episodes.first().cloned()) {
                Some(ep) => (
                    ep.url.clone(),
                    Some(format!("S{}E{}", ep.season, ep.episode)),
                ),
                None => {
                    return json!({"stage": "details", "error": format!("no episodes (details={})", d.is_some())});
                }
            }
        } else {
            (item.url.clone(), None)
        };
        let Some(mut res) = p.extract_stream(&target_url).await else {
            return json!({"stage": "extract", "error": "no stream", "episode": episode, "target": target_url});
        };
        res.ensure_primary_source(p.name());
        let sources = check_stream(&proxy, &res).await;
        let any_ok = sources.iter().any(|s| s["ok"] == true);
        json!({"stage": if any_ok {"ok"} else {"play"}, "episode": episode, "target": target_url, "sources": sources})
    };
    let mut v = match tokio::time::timeout(ITEM_TIMEOUT, fut).await {
        Ok(v) => v,
        Err(_) => json!({"stage": "timeout"}),
    };
    v["title"] = json!(item.title);
    v["type"] = json!(if item.media_type == MediaType::Series {
        "series"
    } else {
        "movie"
    });
    v["url"] = json!(item.url);
    v["secs"] = json!(started.elapsed().as_secs());
    v
}

/// "User" mode: titles from the merged catalog, played the way the app does
/// (merged sources across providers, fallback search), first source first.
async fn user_mode(movies_n: usize, series_n: usize, out_path: &str, queries: &[String]) {
    let proxy = StreamProxy::start().await.expect("proxy");
    let agg = Arc::new(Aggregator::new());
    let items: Vec<MediaItem> = if queries.is_empty() {
        let catalog = agg.popular_all(true).await;
        let pick = |t: MediaType, n: usize| -> Vec<MediaItem> {
            catalog
                .iter()
                .filter(|i| i.media_type == t)
                .step_by(3)
                .take(n)
                .cloned()
                .collect()
        };
        println!("catalog={}", catalog.len());
        pick(MediaType::Movie, movies_n)
            .into_iter()
            .chain(pick(MediaType::Series, series_n))
            .collect()
    } else {
        // Search mode: what a user typing these titles would open (top hit).
        let mut found = Vec::new();
        for q in queries {
            let hits = agg.search_all(q).await;
            match hits.into_iter().next() {
                Some(hit) => found.push(hit),
                None => println!("NOHIT    {q}"),
            }
        }
        found
    };
    println!("testing={}", items.len());
    let sem = Arc::new(Semaphore::new(4));
    let tasks = items.into_iter().map(|item| {
        let agg = agg.clone();
        let proxy = proxy.clone();
        let sem = sem.clone();
        async move {
            let _permit = sem.acquire().await.unwrap();
            let started = Instant::now();
            let fut = async {
                let res = if item.media_type == MediaType::Series {
                    let d = agg.details(&item).await;
                    match d.as_ref().and_then(|d| d.episodes.first().cloned().map(|e| (d.clone(), e))) {
                        Some((d, e)) => agg.episode_stream(&d, &e, false).await,
                        None => return json!({"stage": "details"}),
                    }
                } else {
                    agg.movie_stream(&item, false).await
                };
                let Some(res) = res else { return json!({"stage": "extract"}) };
                let sources = check_stream(&proxy, &res).await;
                let first_ok = sources.first().map(|s| s["ok"] == true).unwrap_or(false);
                let any_ok = sources.iter().any(|s| s["ok"] == true);
                json!({"stage": if any_ok {"ok"} else {"play"}, "firstOk": first_ok, "sources": sources})
            };
            let mut v = tokio::time::timeout(Duration::from_secs(90), fut)
                .await
                .unwrap_or_else(|_| json!({"stage": "timeout"}));
            v["title"] = json!(item.title);
            v["type"] = json!(if item.media_type == MediaType::Series { "series" } else { "movie" });
            v["provider"] = json!(item.provider_id);
            v["alts"] = json!(item.alternate_matches.iter().map(|a| a.provider_id.clone()).collect::<Vec<_>>());
            v["secs"] = json!(started.elapsed().as_secs());
            let note = if v["stage"] == "ok" && v["firstOk"] != true { "  (ilk kaynak değil)" } else { "" };
            println!(
                "{:8} {:6} {:3}s {:12} {}{}",
                v["stage"].as_str().unwrap_or(""),
                v["type"].as_str().unwrap_or(""),
                v["secs"],
                item.provider_id,
                item.title,
                note
            );
            v
        }
    });
    let results = join_all(tasks).await;
    let ok = results.iter().filter(|r| r["stage"] == "ok").count();
    let first = results.iter().filter(|r| r["firstOk"] == true).count();
    std::fs::write(out_path, serde_json::to_string_pretty(&results).unwrap()).unwrap();
    println!(
        "\nUSER playable {ok}/{} (first source ok {first}) -> {out_path}",
        results.len()
    );
    report_unresolved(out_path);
}

/// Embed hosts no resolver could open: written next to the report as
/// `<out>.embeds.json` and printed, most failures first.
fn report_unresolved(out_path: &str) {
    let hosts = ozgurceizle_lib::net::unresolved_hosts();
    if hosts.is_empty() {
        return;
    }
    println!(
        "
UNRESOLVED embed hosts:"
    );
    for (host, n) in hosts.iter().take(15) {
        println!("  {n:>4}  {host}");
    }
    let json: Vec<_> = hosts
        .iter()
        .map(|(host, n)| serde_json::json!({"host": host, "count": n}))
        .collect();
    let _ = std::fs::write(
        format!("{out_path}.embeds.json"),
        serde_json::to_string_pretty(&json).unwrap(),
    );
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
    let args: Vec<String> = std::env::args().collect();
    let movies_n: usize = args.get(1).and_then(|s| s.parse().ok()).unwrap_or(5);
    let series_n: usize = args.get(2).and_then(|s| s.parse().ok()).unwrap_or(3);
    let out_path = args
        .get(3)
        .cloned()
        .unwrap_or_else(|| "massprobe.json".into());
    if args.get(4).map(String::as_str) == Some("user") {
        let queries: Vec<String> = args.iter().skip(5).cloned().collect();
        user_mode(movies_n, series_n, &out_path, &queries).await;
        return;
    }

    let proxy = StreamProxy::start().await.expect("proxy");
    let per_provider = Arc::new(Semaphore::new(2));
    let tasks = providers().into_iter().map(|p| {
        let proxy = proxy.clone();
        let sem = per_provider.clone();
        async move {
            let popular = tokio::time::timeout(Duration::from_secs(30), p.get_popular())
                .await
                .unwrap_or_default();
            let mut picked: Vec<MediaItem> = popular
                .iter()
                .filter(|i| i.media_type == MediaType::Movie)
                .take(movies_n)
                .cloned()
                .collect();
            if p.supports_series() {
                picked.extend(
                    popular
                        .iter()
                        .filter(|i| i.media_type == MediaType::Series)
                        .take(series_n)
                        .cloned(),
                );
            }
            let _ = sem; // concurrency is per provider below
            let local = Arc::new(Semaphore::new(2));
            let item_tasks = picked.into_iter().map(|item| {
                let p = p.clone();
                let proxy = proxy.clone();
                let local = local.clone();
                async move {
                    let _permit = local.acquire().await.unwrap();
                    test_item(p, proxy, item).await
                }
            });
            let results = join_all(item_tasks).await;
            let ok = results.iter().filter(|r| r["stage"] == "ok").count();
            println!(
                "{:12} popular={:3} tested={:2} playable={:2}  {}",
                p.id(),
                popular.len(),
                results.len(),
                ok,
                results
                    .iter()
                    .filter(|r| r["stage"] != "ok")
                    .map(|r| format!(
                        "[{}:{}] {}",
                        r["stage"].as_str().unwrap_or(""),
                        r["type"].as_str().unwrap_or(""),
                        r["title"].as_str().unwrap_or("")
                    ))
                    .collect::<Vec<_>>()
                    .join(" | ")
            );
            json!({"provider": p.id(), "popular": popular.len(), "results": results})
        }
    });
    let all = join_all(tasks).await;
    std::fs::write(&out_path, serde_json::to_string_pretty(&all).unwrap()).unwrap();
    let total: usize = all
        .iter()
        .map(|p| p["results"].as_array().map(|a| a.len()).unwrap_or(0))
        .sum();
    let ok: usize = all
        .iter()
        .flat_map(|p| p["results"].as_array().cloned().unwrap_or_default())
        .filter(|r| r["stage"] == "ok")
        .count();
    println!("\nTOTAL playable {ok}/{total}  -> {out_path}");
    report_unresolved(&out_path);
}
