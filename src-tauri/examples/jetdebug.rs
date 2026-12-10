//! Geçici teşhis: JetFilm'in film sayfası ve jetplayer yanıtları.
use ozgurceizle_lib::net;
use ozgurceizle_lib::providers::jetfilm::JetfilmProvider;
use ozgurceizle_lib::providers::trait_def::MediaProvider;

#[tokio::main]
async fn main() {
    let p = JetfilmProvider;
    let pop = p.get_popular().await;
    println!("popular {}", pop.len());
    for item in pop.iter().take(2) {
        let url = &item.url;
        println!("\n=== {url}");
        match net::client().get(url.as_str()).header("Referer", "https://jetfilmizle.eu/").send().await {
            Ok(r) => {
                println!("raw status {} final {}", r.status(), r.url());
                for (k, v) in r.headers() { println!("  h {k}: {}", v.to_str().unwrap_or("?")); }
                let t = r.text().await.unwrap_or_default();
                println!("  body {} {:?}", t.len(), t.chars().take(600).collect::<String>());
            }
            Err(e) => println!("raw error {e}"),
        }
        let Some(html) = net::get_html(url, Some("https://jetfilmizle.eu")).await else {
            println!("page: none");
            continue;
        };
        println!("page len {}", html.len());
        for needle in ["film_id", "player-type-btn", "player-source-btn", "jetplayer", "<iframe"] {
            println!("  {needle}: {}", html.matches(needle).count());
        }
        for line in html.lines().filter(|l| l.contains("jetplayer") || l.contains("ajax") || l.contains("fetch(") || l.contains("player_type") || l.contains("source_index")).take(20) {
            println!("  | {}", line.trim().chars().take(240).collect::<String>());
        }
        let id = regex::Regex::new(r#"name="film_id" value="(\d+)""#).unwrap().captures(&html).map(|c| c[1].to_string()).unwrap_or_default();
        println!("film_id={id}");
        for t in ["dublaj", "altyazili", "genel"] {
            for i in 0..6 {
                let idx = i.to_string();
                let r = net::post_form("https://jetfilmizle.eu/jetplayer", &[("film_id", id.as_str()), ("source_index", idx.as_str()), ("player_type", t)], Some(url)).await;
                let body = r.unwrap_or_default();
                let src = regex::Regex::new(r#"(?i)<iframe[^>]+src=['"]([^'"]+)['"]"#).unwrap().captures(&body).map(|c| c[1].to_string());
                println!("  {t}#{i}: len={} iframe={src:?} head={:?}", body.len(), body.chars().take(160).collect::<String>());
                if let Some(s) = src {
                    let e = net::absolute_url(&s, "https://jetfilmizle.eu");
                    let res = net::resolve_embed(&e, "https://jetfilmizle.eu").await;
                    println!("     resolve -> {:?}", res.map(|r| r.stream_url));
                }
            }
        }
    }
    println!("\nunresolved: {:?}", net::unresolved_hosts());
}
