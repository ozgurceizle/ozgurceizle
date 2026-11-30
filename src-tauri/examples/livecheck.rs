//! Debug helper: which live channels pass the check.
//!
//!   cargo run --example livecheck -- [name filter]
use ozgurceizle_lib::live;

#[tokio::main]
async fn main() {
    let filter = std::env::args().nth(1).unwrap_or_default().to_lowercase();
    match live::channels(true).await {
        Err(e) => println!("hata: {e}"),
        Ok(list) => {
            for c in list
                .iter()
                .filter(|c| c.name.to_lowercase().contains(&filter))
            {
                println!("{} | {} | {}", c.name, c.group, c.url);
            }
        }
    }
}
