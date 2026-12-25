//! What the app's own HTTP client (DoH, User-Agent, cookies, redirects) gets from a URL:
//! status, final address, size, Cloudflare challenge marker and the page title.
//!
//!   cargo run --release --example fetchcheck -- <url> [referer] [--save file] [--post "a=b&c=d"] [--xhr]
//!
//! `--app` asks through `net::get_html` instead (retry, Cloudflare detection and the
//! hidden-window route, which has no window here): prints the size it returned or `None`,
//! and whether the host ended up marked as Cloudflare-protected.
use std::time::Instant;

#[tokio::main]
async fn main() {
    if let Some(map) =
        std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../sites.json"))
            .ok()
            .and_then(|t| ozgurceizle_lib::sites::parse(&t))
    {
        ozgurceizle_lib::sites::set(map);
    }
    let mut url = None;
    let mut referer = None;
    let mut save = None;
    let mut post = None;
    let mut xhr = false;
    let mut app = false;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--save" => save = args.next(),
            "--post" => post = args.next(),
            "--xhr" => xhr = true,
            "--app" => app = true,
            _ if url.is_none() => url = Some(arg),
            _ => referer = Some(arg),
        }
    }
    let url = url.expect("usage: fetchcheck <url> [referer]");
    if app {
        let started = Instant::now();
        let got = ozgurceizle_lib::net::get_html(&url, referer.as_deref()).await;
        println!(
            "net::get_html -> {} in {:.1}s, cf_host={}",
            got.as_ref()
                .map_or("None".to_string(), |t| format!("{}b", t.len())),
            started.elapsed().as_secs_f32(),
            ozgurceizle_lib::cloudflare::is_cf_host(&url)
        );
        if let (Some(path), Some(text)) = (save, got) {
            std::fs::write(&path, text).expect("save");
            println!("  saved {path}");
        }
        return;
    }
    let client = ozgurceizle_lib::net::client();
    let mut req = match &post {
        Some(body) => client
            .post(&url)
            .header("content-type", "application/x-www-form-urlencoded")
            .body(body.clone()),
        None => client.get(&url),
    };
    if let Some(r) = &referer {
        req = req.header("referer", r);
    }
    if xhr {
        req = req.header("x-requested-with", "XMLHttpRequest");
    }
    let started = Instant::now();
    match req.send().await {
        Err(e) => println!(
            "ERR {:.1}s timeout={} connect={} {e:?}",
            started.elapsed().as_secs_f32(),
            e.is_timeout(),
            e.is_connect()
        ),
        Ok(res) => {
            let status = res.status().as_u16();
            let final_url = res.url().to_string();
            let header = |name: &str| {
                res.headers()
                    .get(name)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("")
                    .to_string()
            };
            let (ct, server, mitigated) = (
                header("content-type"),
                header("server"),
                header("cf-mitigated"),
            );
            let body = res.bytes().await.map(|b| b.to_vec()).unwrap_or_default();
            let text = String::from_utf8_lossy(&body);
            let title = text
                .find("<title")
                .and_then(|i| text[i..].find('>').map(|j| i + j + 1))
                .and_then(|i| {
                    text[i..]
                        .find('<')
                        .map(|j| text[i..i + j].trim().to_string())
                })
                .unwrap_or_default();
            println!(
                "HTTP {status} {:.1}s {}b ct={ct} server={server} cf-mitigated={mitigated}\n  final={final_url}\n  title={title}",
                started.elapsed().as_secs_f32(),
                body.len()
            );
            if title.is_empty() {
                println!(
                    "  head={}",
                    text.chars()
                        .take(300)
                        .collect::<String>()
                        .replace('\n', " ")
                );
            }
            if let Some(path) = save {
                std::fs::write(&path, &body).expect("save");
                println!("  saved {path}");
            }
        }
    }
}
