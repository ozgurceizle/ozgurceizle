//! Debug helper for Çizgimax: resolves one episode page and prints its sources and subtitles.
//!
//!   cargo run --example cizgimaxcheck -- <episode url>
use ozgurceizle_lib::providers::cizgimax::CizgimaxProvider;
use ozgurceizle_lib::providers::trait_def::MediaProvider;

#[tokio::main]
async fn main() {
    let url = std::env::args().nth(1).expect("bölüm adresi");
    match CizgimaxProvider.extract_stream(&url).await {
        None => println!("kaynak yok"),
        Some(res) => {
            for v in &res.sources {
                println!(
                    "{} | {} | {} altyazı",
                    v.label,
                    v.quality,
                    v.subtitles.len()
                );
            }
            for s in &res.subtitles {
                println!("altyazı: {} {} {}", s.language, s.label, s.file);
            }
        }
    }
}
