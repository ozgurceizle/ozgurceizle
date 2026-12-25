//! Tek bir oynatıcı adresini çözer: `cargo run --example embedcheck -- <embed> [referer] [--check]`
//!
//! `--check`: çözülen her kaynağın ilk baytlarını uygulamanın akış istemcisiyle
//! (aynı çerezler, aynı `Referer`) ister; durum, içerik türü ve dosya imzasını yazar.
use std::time::{Duration, Instant};

async fn probe(url: &str, referer: &str) -> String {
    let mut req = ozgurceizle_lib::net::stream_client()
        .get(url)
        .timeout(Duration::from_secs(15))
        .header("range", "bytes=0-2047");
    if !referer.is_empty() {
        req = req.header("referer", referer);
    }
    match req.send().await {
        Err(e) => format!("ERR {e}"),
        Ok(mut res) => {
            let status = res.status().as_u16();
            let ct = res
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_string();
            let head = res.chunk().await.ok().flatten().unwrap_or_default();
            let kind = if head.starts_with(b"#EXTM3U") {
                "#EXTM3U"
            } else if head.len() > 8 && &head[4..8] == b"ftyp" {
                "mp4 ftyp"
            } else if head.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
                "matroska"
            } else {
                "?"
            };
            format!("HTTP {status} ct={ct} first={kind}")
        }
    }
}

#[tokio::main]
async fn main() {
    let mut embed = None;
    let mut referer = String::new();
    let mut check = false;
    for arg in std::env::args().skip(1) {
        match arg.as_str() {
            "--check" => check = true,
            _ if embed.is_none() => embed = Some(arg),
            _ => referer = arg,
        }
    }
    let embed = embed.expect("embed adresi");
    let started = Instant::now();
    let res = ozgurceizle_lib::net::resolve_embed(&embed, &referer).await;
    let secs = started.elapsed().as_secs_f32();
    match res {
        Some(r) => {
            println!(
                "OK {secs:.1}s {} hls={} q={} ref={} subs={}",
                r.stream_url,
                r.is_hls,
                r.quality,
                r.referer,
                r.subtitles.len()
            );
            for s in &r.sources {
                println!(
                    "  - {} [{} hls={}] {}",
                    s.label, s.quality, s.is_hls, s.stream_url
                );
                if check {
                    println!("      {}", probe(&s.stream_url, &s.referer).await);
                }
            }
        }
        None => println!("ÇÖZÜLEMEDİ {secs:.1}s"),
    }
}
