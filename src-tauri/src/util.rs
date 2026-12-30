//! Birkaç modülün paylaştığı küçük yardımcılar: yarım kalmayan dosya yazımı,
//! aynı işin tek kez yapılması, sınırlı gövde okuma ve iptal edilince beklemeyi bırakma.

use std::collections::HashMap;
use std::future::Future;
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures::future::{BoxFuture, FutureExt, Shared};

/// Yazım bitmeden kapanan uygulamadan kalan geçici dosyaların uzantısı.
pub const TMP_EXT: &str = "tmp";

/// Dosyayı önce yanına yazar, sonra yerine taşır: okuyan ya eskisini ya
/// yenisini görür, uygulama ortada kapansa da yarım dosya kalmaz.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let mut name = path.file_name().unwrap_or_default().to_owned();
    name.push(format!(
        ".{}-{}.{TMP_EXT}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let tmp = path.with_file_name(name);
    let written = std::fs::File::create(&tmp)
        .and_then(|mut f| f.write_all(bytes))
        .and_then(|()| std::fs::rename(&tmp, path));
    if written.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    written
}

/// Anahtar başına kilit: aynı şeyi isteyenler sıraya girer, ilki getirir,
/// ötekiler önbellekten alır. Farklı anahtarlar birbirini bekletmez.
#[derive(Default)]
pub struct KeyLocks(Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>);

impl KeyLocks {
    pub fn get(&self, key: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut locks = self.0.lock().unwrap_or_else(|e| e.into_inner());
        // Kimsenin tutmadığı kilitler yenisi istendikçe atılır.
        locks.retain(|_, l| Arc::strong_count(l) > 1);
        locks.entry(key.to_string()).or_default().clone()
    }
}

type Flights<T> = Mutex<HashMap<String, Shared<BoxFuture<'static, Option<T>>>>>;

/// Aynı anahtarla süren iş varsa yeni gelen onun sonucunu paylaşır. İş ayrı
/// görevdedir: ilk isteyen vazgeçse de ötekiler yanıtı alır.
pub struct SingleFlight<T>(Arc<Flights<T>>);

impl<T> Default for SingleFlight<T> {
    fn default() -> Self {
        Self(Arc::default())
    }
}

impl<T: Clone + Send + Sync + 'static> SingleFlight<T> {
    /// `None`: iş çöktü.
    pub async fn run(
        &self,
        key: &str,
        work: impl Future<Output = T> + Send + 'static,
    ) -> Option<T> {
        /// İş çökse de kaydı siler; anahtar sonsuza dek çökük kalmasın.
        struct Done<T>(Arc<Flights<T>>, String);
        impl<T> Drop for Done<T> {
            fn drop(&mut self) {
                let mut running = self.0.lock().unwrap_or_else(|e| e.into_inner());
                running.remove(&self.1);
            }
        }
        let shared = {
            let mut running = self.0.lock().unwrap_or_else(|e| e.into_inner());
            match running.get(key) {
                Some(r) => r.clone(),
                None => {
                    let done = Done(Arc::clone(&self.0), key.to_string());
                    let task = tokio::spawn(async move {
                        let _done = done;
                        work.await
                    });
                    let shared = task.map(Result::ok).boxed().shared();
                    running.insert(key.to_string(), shared.clone());
                    shared
                }
            }
        };
        shared.await
    }
}

/// `fut` biterse sonucu, önce iptal edilirse `None`: susan bir sunucu iptali
/// akışın kendi zaman aşımına (20 sn) kadar bekletmesin.
pub async fn unless_cancelled<F: Future>(cancelled: &AtomicBool, fut: F) -> Option<F::Output> {
    let mut fut = std::pin::pin!(fut);
    loop {
        if cancelled.load(Ordering::SeqCst) {
            return None;
        }
        if let Ok(out) = tokio::time::timeout(Duration::from_millis(200), &mut fut).await {
            return Some(out);
        }
    }
}

/// Gövdeyi en çok `max` bayta kadar okur; aşarsa `None`. Uzunluğunu söylemeyen
/// (ya da sayfa diye video gönderen) sunucu belleği doldurmasın.
pub async fn read_capped(
    mut res: reqwest::Response,
    max: usize,
) -> reqwest::Result<Option<Vec<u8>>> {
    if res.content_length().is_some_and(|n| n > max as u64) {
        return Ok(None);
    }
    let mut body = Vec::with_capacity(res.content_length().unwrap_or(0) as usize);
    while let Some(chunk) = res.chunk().await? {
        if body.len() + chunk.len() > max {
            return Ok(None);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(Some(body))
}

/// Metin gövdesi, `reqwest::Response::text` gibi başlıktaki karakter kümesiyle çözülür.
pub async fn text_capped(res: reqwest::Response, max: usize) -> reqwest::Result<Option<String>> {
    let charset = res
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| {
            v.split(';').find_map(|p| {
                let (name, value) = p.split_once('=')?;
                name.trim()
                    .eq_ignore_ascii_case("charset")
                    .then(|| value.trim().trim_matches('"').to_string())
            })
        })
        .and_then(|name| encoding_rs::Encoding::for_label(name.as_bytes()))
        .unwrap_or(encoding_rs::UTF_8);
    let body = read_capped(res, max).await?;
    Ok(body.map(|b| charset.decode(&b).0.into_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_panicking_job_does_not_block_its_key() {
        let flights = SingleFlight::<u8>::default();
        assert_eq!(flights.run("a", async { panic!("deneme") }).await, None);
        assert_eq!(flights.run("a", async { 1 }).await, Some(1));
        assert!(flights.0.lock().unwrap().is_empty());
    }

    /// Uzunluğunu söylemeyen sonsuz gövde sınırda kesilir; eski kodlama çözülür.
    #[tokio::test]
    async fn bodies_are_capped_and_decoded() {
        let app = axum::Router::new()
            .route(
                "/sonsuz",
                axum::routing::get(|| async {
                    let chunk = bytes::Bytes::from(vec![b'x'; 64 * 1024]);
                    axum::body::Body::from_stream(futures::stream::repeat_with(move || {
                        Ok::<_, std::io::Error>(chunk.clone())
                    }))
                }),
            )
            .route(
                "/eski",
                axum::routing::get(|| async {
                    (
                        [("content-type", "text/html; Charset=\"windows-1254\"")],
                        vec![0xDEu8, b'a', 0xFE],
                    )
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await });
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let get = |path: &str| client.get(format!("{base}{path}")).send();
        let endless = get("/sonsuz").await.unwrap();
        assert!(text_capped(endless, 1 << 20).await.unwrap().is_none());
        let old = get("/eski").await.unwrap();
        assert_eq!(text_capped(old, 100).await.unwrap().unwrap(), "Şaş");
    }

    #[test]
    fn atomic_write_replaces_and_leaves_no_temp_file() {
        let dir = std::env::temp_dir().join(format!("oz-util-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.json");
        write_atomic(&file, b"eski ve uzun").unwrap();
        write_atomic(&file, b"yeni").unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"yeni");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        // Yazılamayan yer: hata döner, artık kalmaz.
        assert!(write_atomic(&dir.join("yok").join("a"), b"x").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn unused_key_locks_are_dropped() {
        let locks = KeyLocks::default();
        let held = locks.get("a");
        for i in 0..50 {
            locks.get(&format!("k{i}"));
        }
        assert!(Arc::ptr_eq(&held, &locks.get("a")));
        assert!(locks.0.lock().unwrap().len() <= 2);
    }

    #[tokio::test]
    async fn cancelling_stops_the_wait() {
        let flag = Arc::new(AtomicBool::new(false));
        let setter = Arc::clone(&flag);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(50)).await;
            setter.store(true, Ordering::SeqCst);
        });
        let started = std::time::Instant::now();
        let out = unless_cancelled(&flag, tokio::time::sleep(Duration::from_secs(20))).await;
        assert!(out.is_none());
        assert!(started.elapsed() < Duration::from_secs(2));
        let ready = AtomicBool::new(false);
        assert_eq!(unless_cancelled(&ready, async { 7 }).await, Some(7));
    }
}
