//! İndirilen dosyayı vekilden sunma denemesi: cargo run --example localplay -- <dosya>
use ozgurceizle_lib::proxy::StreamProxy;
#[tokio::main]
async fn main() {
    let path = std::path::PathBuf::from(std::env::args().nth(1).unwrap());
    let proxy = StreamProxy::start().await.unwrap();
    let url = proxy.local_file_url(path).await.unwrap();
    let c = reqwest::Client::builder().no_proxy().build().unwrap();
    let full = c.get(&url).send().await.unwrap();
    println!(
        "tam: {} {:?} {:?}",
        full.status(),
        full.headers().get("content-type"),
        full.headers().get("content-length")
    );
    let r = c
        .get(&url)
        .header("Range", "bytes=100-199")
        .send()
        .await
        .unwrap();
    let (st, cr) = (r.status(), r.headers().get("content-range").cloned());
    println!(
        "aralık: {} {:?} {} bayt",
        st,
        cr,
        r.bytes().await.unwrap().len()
    );
    let end = c
        .get(&url)
        .header("Range", "bytes=9000000-")
        .send()
        .await
        .unwrap();
    println!(
        "son: {} {:?}",
        end.status(),
        end.headers().get("content-range")
    );
    let bad = c.get(url.replace("&f=", "&f=x")).send().await.unwrap();
    println!("kayıtsız: {}", bad.status());
    let nokey = c
        .get(url.split("?k=").next().unwrap().to_string() + "?f=abc")
        .send()
        .await
        .unwrap();
    println!("anahtarsız: {}", nokey.status());
}
