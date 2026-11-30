//! Manual test for the TV page: starts the proxy and its LAN door, turns the
//! TV page on and, once a TV (browser) has the page open, sends it a stream.
//!
//!   cargo run --example tvpageserve -- [code] [hls_url]
//!
//! Then open the printed address in a browser on the same network.
use std::time::Duration;

use ozgurceizle_lib::proxy::StreamProxy;
use ozgurceizle_lib::tvpage;

#[tokio::main]
async fn main() {
    let mut args = std::env::args().skip(1);
    let code = args.next().unwrap_or_else(|| "test42".into());
    let source = args
        .next()
        .unwrap_or_else(|| "https://tv-trt1.medya.trt.com.tr/master.m3u8".into());

    let proxy = StreamProxy::start().await.expect("proxy");
    tvpage::set_code(Some(&code)).await;
    let (base, _) = proxy.lan_door().await.expect("lan door");
    println!("TV sayfası: {base}/tv/{code}");

    let local = proxy.proxy_stream_url(&source, None);
    let lan = proxy.lan_url(&local).await.expect("lan url");
    println!("yayın (ağ adresi): {lan}");

    // Every TV that opens the page gets the stream (for 10 minutes).
    let mut sent = std::collections::HashSet::new();
    for _ in 0..1200 {
        for c in tvpage::clients().await {
            if sent.insert(c.id.clone()) {
                println!("bağlanan: {} ({})", c.name, c.id);
                tvpage::play(tvpage::TvMedia {
                    url: lan.clone(),
                    title: "TRT 1 (deneme)".into(),
                    poster: String::new(),
                    is_hls: true,
                    is_live: true,
                    start_at: 0.0,
                    target: c.id.clone(),
                })
                .await;
            }
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}
