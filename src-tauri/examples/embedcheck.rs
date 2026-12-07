//! Tek bir oynatıcı adresini çözer: `cargo run --example embedcheck -- <embed> [referer]`
#[tokio::main]
async fn main() {
    let mut args = std::env::args().skip(1);
    let embed = args.next().expect("embed adresi");
    let referer = args.next().unwrap_or_default();
    match ozgurceizle_lib::net::resolve_embed(&embed, &referer).await {
        Some(r) => {
            println!("OK {} hls={} ref={}", r.stream_url, r.is_hls, r.referer);
            for s in &r.sources {
                println!("  - {} {}", s.label, s.stream_url);
            }
        }
        None => println!("ÇÖZÜLEMEDİ"),
    }
}
