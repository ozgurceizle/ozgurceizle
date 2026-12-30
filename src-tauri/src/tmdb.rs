//! TMDB istekleri: sınırlı eşzamanlılık, aynı isteğin tek kez gitmesi ve disk
//! önbelleği. Ağ yokken ya da TMDB yanıt vermezken süresi geçmiş kopya kullanılır.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use md5::{Digest, Md5};
use once_cell::sync::Lazy;
use serde_json::Value;
use tauri::Manager;
use tokio::sync::Semaphore;
use tokio::time::Instant;

/// Herkese açık TMDB demo anahtarı: derlemede `TMDB_API_KEY` verilmezse bu kullanılır.
const PUBLIC_TMDB_KEY: &str = "095262b2872d2235d6da623056c10cd9";
const API: &str = "https://api.themoviedb.org/3";

const CACHE_TTL: Duration = Duration::from_secs(24 * 60 * 60);
/// Süresi geçen kopya çevrimdışı kullanım için bu kadar daha saklanır.
const CACHE_KEEP: Duration = Duration::from_secs(30 * 24 * 60 * 60);
/// Disk önbelleğinin üst sınırı; aşılınca en eskiler silinir.
const CACHE_MAX_BYTES: u64 = 64 * 1024 * 1024;
/// Bu kadar yazmada bir (ve ilk istekte) klasör temizlenir.
const CLEAN_EVERY: usize = 500;

/// TMDB'nin sınırı saniyede ~40 istek. Bir ekranlık istek (`BURST`) beklemeden
/// gider; uzun katalog kaydırmasında gerisi bu arayla başlar.
const REQUEST_GAP: Duration = Duration::from_millis(25);
const BURST: u32 = 20;
const MAX_PARALLEL: usize = 20;
/// 429 ya da geçici sunucu hatasında toplam deneme.
const ATTEMPTS: usize = 3;
const RETRY_AFTER_DEFAULT: Duration = Duration::from_secs(1);
const RETRY_AFTER_MAX: Duration = Duration::from_secs(10);

type Answer = Result<Arc<Value>, String>;

struct Tmdb {
    base: String,
    slots: Semaphore,
    /// Sıradaki isteğin başlayabileceği an.
    next_start: Mutex<Instant>,
    running: crate::util::SingleFlight<Answer>,
    writes: AtomicUsize,
}

static TMDB: Lazy<Arc<Tmdb>> = Lazy::new(|| Arc::new(Tmdb::new(API)));

fn cache_name(key: &str, path: &str, params: &BTreeMap<String, String>) -> String {
    let mut hasher = Md5::new();
    hasher.update(key.as_bytes());
    hasher.update(path.as_bytes());
    for (key, value) in params {
        hasher.update(key.as_bytes());
        hasher.update(value.as_bytes());
    }
    format!("{}.json", hex::encode(hasher.finalize()))
}

/// Önbellekteki yanıt ve hâlâ taze olup olmadığı. Bozuk dosya yok sayılır.
fn cache_read(file: &Path) -> Option<(Value, bool)> {
    let raw = std::fs::read(file).ok()?;
    let mut entry: Value = serde_json::from_slice(&raw).ok()?;
    let at = entry.get("at")?.as_u64()?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_secs();
    let data = entry.get_mut("data")?.take();
    Some((data, now.saturating_sub(at) <= CACHE_TTL.as_secs()))
}

fn cache_write(file: &Path, data: &Value) {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let Ok(text) = serde_json::to_vec(&serde_json::json!({"at": now, "data": data})) else {
        return;
    };
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = crate::util::write_atomic(file, &text);
}

/// Çok eski, yarım kalmış ve sınırı aşan (en eskiden başlayarak) dosyaları siler.
fn cache_clean(dir: &Path, keep: Duration, max_bytes: u64) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(Duration, u64, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let age = meta
            .modified()
            .ok()
            .and_then(|at| at.elapsed().ok())
            .unwrap_or_default();
        let path = entry.path();
        // Yazılmakta olan geçici dosyaya dokunulmaz.
        let leftover = path.extension().is_some_and(|e| e == crate::util::TMP_EXT)
            && age > Duration::from_secs(60);
        if leftover || age > keep {
            let _ = std::fs::remove_file(path);
        } else {
            files.push((age, meta.len(), path));
        }
    }
    let mut total: u64 = files.iter().map(|f| f.1).sum();
    if total <= max_bytes {
        return;
    }
    // Her yazmada yeniden taşmasın diye biraz altına inilir.
    let target = max_bytes / 4 * 3;
    files.sort_by_key(|f| std::cmp::Reverse(f.0));
    for (_, size, path) in files {
        if total <= target {
            break;
        }
        if std::fs::remove_file(path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
}

fn retry_after(response: &reqwest::Response) -> Duration {
    response
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse().ok())
        .map_or(RETRY_AFTER_DEFAULT, Duration::from_secs)
        .min(RETRY_AFTER_MAX)
}

/// `Err((ileti, geçici mi))`: geçici hatada eski kopya kullanılabilir.
type Fetched = Result<Value, (String, bool)>;

impl Tmdb {
    fn new(base: &str) -> Self {
        Self {
            base: base.to_string(),
            slots: Semaphore::new(MAX_PARALLEL),
            // Başlangıçta `BURST` hakkı dolu.
            next_start: Mutex::new(
                Instant::now()
                    .checked_sub(REQUEST_GAP * BURST)
                    .unwrap_or_else(Instant::now),
            ),
            running: Default::default(),
            writes: AtomicUsize::new(0),
        }
    }

    /// Kendi başlama anını ayırır ve o ana kadar bekler. Kilit beklerken
    /// tutulmaz; iki istek aynı ana denk gelmez.
    async fn wait_turn(&self) {
        let at = {
            let now = Instant::now();
            let mut next = self.next_start.lock().unwrap_or_else(|e| e.into_inner());
            // Boş geçen süre birikir, en çok `BURST` isteklik.
            let earliest = now.checked_sub(REQUEST_GAP * BURST).unwrap_or(now);
            let at = (*next).max(earliest);
            *next = at + REQUEST_GAP;
            at
        };
        tokio::time::sleep_until(at).await;
    }

    /// TMDB "yavaşla" dedi: yalnız bu istek değil, sıradakiler de bekler.
    fn pause(&self, wait: Duration) {
        let mut next = self.next_start.lock().unwrap_or_else(|e| e.into_inner());
        *next = (*next).max(Instant::now() + wait);
    }

    async fn fetch(&self, key: &str, path: &str, params: &BTreeMap<String, String>) -> Fetched {
        let _slot = self.slots.acquire().await;
        let mut last = String::new();
        for _ in 0..ATTEMPTS {
            self.wait_turn().await;
            let mut request = crate::net::client()
                .get(format!("{}{path}", self.base))
                .query(params);
            request = if key.starts_with("eyJ") {
                request
                    .bearer_auth(key)
                    .header(reqwest::header::ACCEPT, "application/json")
            } else {
                request.query(&[("api_key", key)])
            };
            // Hata iletisinde adres (içinde anahtar) geçmesin.
            let response = match request.send().await {
                Ok(r) => r,
                Err(e) => return Err((format!("TMDB {}", e.without_url()), true)),
            };
            let status = response.status();
            if status.is_success() {
                return response
                    .json()
                    .await
                    .map_err(|e| (format!("TMDB yanıtı okunamadı: {}", e.without_url()), true));
            }
            last = format!("TMDB {status}");
            if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
                self.pause(retry_after(&response));
            } else if status.is_server_error() {
                self.pause(REQUEST_GAP * 10);
            } else {
                return Err((last, false));
            }
        }
        Err((last, true))
    }

    /// Disk işleri ayrı iş parçacığında: eşzamansız iş parçacıkları (video
    /// aktarımı da onlarda) disk beklemesin.
    async fn answer(
        self: Arc<Self>,
        file: Option<PathBuf>,
        key: String,
        path: String,
        params: BTreeMap<String, String>,
    ) -> Answer {
        let cached = match file.clone() {
            Some(f) => tokio::task::spawn_blocking(move || cache_read(&f))
                .await
                .ok()
                .flatten(),
            None => None,
        };
        let stale = match cached {
            Some((data, true)) => return Ok(Arc::new(data)),
            Some((data, false)) => Some(data),
            None => None,
        };
        match self.fetch(&key, &path, &params).await {
            Ok(data) => {
                let data = Arc::new(data);
                if let Some(file) = file {
                    let copy = Arc::clone(&data);
                    let clean = self
                        .writes
                        .fetch_add(1, Ordering::Relaxed)
                        .is_multiple_of(CLEAN_EVERY);
                    // Yanıt yazmayı beklemez.
                    tokio::task::spawn_blocking(move || {
                        cache_write(&file, &copy);
                        if let Some(dir) = file.parent().filter(|_| clean) {
                            cache_clean(dir, CACHE_KEEP, CACHE_MAX_BYTES);
                        }
                    });
                }
                Ok(data)
            }
            Err((error, temporary)) => match stale {
                Some(data) if temporary => Ok(Arc::new(data)),
                _ => Err(error),
            },
        }
    }

    /// Aynı istek zaten yoldaysa onun yanıtını paylaşır.
    async fn get(
        self: &Arc<Self>,
        dir: Option<PathBuf>,
        key: String,
        path: String,
        params: BTreeMap<String, String>,
    ) -> Answer {
        let name = cache_name(&key, &path, &params);
        let file = dir.map(|d| d.join(&name));
        let work = Arc::clone(self).answer(file, key, path, params);
        self.running
            .run(&name, work)
            .await
            .unwrap_or_else(|| Err("TMDB isteği yarıda kaldı".into()))
    }
}

pub async fn request(
    app: &tauri::AppHandle,
    key: String,
    path: String,
    params: BTreeMap<String, String>,
) -> Result<Value, String> {
    if !path.starts_with('/') || path.contains("..") {
        return Err("geçersiz TMDB yolu".into());
    }
    let key = if key.trim().is_empty() {
        option_env!("TMDB_API_KEY")
            .map(str::trim)
            .filter(|k| !k.is_empty())
            .unwrap_or(PUBLIC_TMDB_KEY)
            .to_string()
    } else {
        key.trim().to_string()
    };
    let dir = app.path().app_cache_dir().ok().map(|dir| dir.join("tmdb"));
    let data = TMDB.get(dir, key, path, params).await?;
    Ok(Arc::try_unwrap(data).unwrap_or_else(|shared| (*shared).clone()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::{Path as Route, State};
    use axum::http::StatusCode;
    use axum::response::IntoResponse;

    #[derive(Default)]
    struct Host {
        hits: AtomicUsize,
        active: AtomicUsize,
        peak: AtomicUsize,
        /// Bu kadar yanıt 429 döner.
        limited: AtomicUsize,
        down: std::sync::atomic::AtomicBool,
    }

    /// Her yanıtı 100 ms'de veren sahte TMDB.
    async fn host() -> (Arc<Host>, Arc<Tmdb>) {
        async fn page(State(h): State<Arc<Host>>, Route(id): Route<String>) -> impl IntoResponse {
            h.hits.fetch_add(1, Ordering::SeqCst);
            let now = h.active.fetch_add(1, Ordering::SeqCst) + 1;
            h.peak.fetch_max(now, Ordering::SeqCst);
            tokio::time::sleep(Duration::from_millis(100)).await;
            h.active.fetch_sub(1, Ordering::SeqCst);
            if h.down.load(Ordering::SeqCst) {
                return StatusCode::SERVICE_UNAVAILABLE.into_response();
            }
            if h.limited.load(Ordering::SeqCst) > 0 {
                h.limited.fetch_sub(1, Ordering::SeqCst);
                return (StatusCode::TOO_MANY_REQUESTS, [("retry-after", "1")]).into_response();
            }
            if id == "yok" {
                return StatusCode::NOT_FOUND.into_response();
            }
            axum::Json(serde_json::json!({ "id": id })).into_response()
        }
        let state = Arc::new(Host::default());
        let app = axum::Router::new()
            .route("/:id", axum::routing::get(page))
            .with_state(Arc::clone(&state));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await });
        (state, Arc::new(Tmdb::new(&base)))
    }

    fn dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("oz-tmdb-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    async fn ask(t: &Arc<Tmdb>, dir: Option<PathBuf>, path: &str) -> Answer {
        t.get(dir, "k".into(), path.into(), BTreeMap::new()).await
    }

    #[tokio::test]
    async fn a_screenful_goes_at_once_and_the_rest_is_paced() {
        let (host, tmdb) = host().await;
        let ask_many = |from: usize, to: usize| {
            let tmdb = Arc::clone(&tmdb);
            async move {
                let started = std::time::Instant::now();
                let all = futures::future::join_all((from..to).map(|i| {
                    let tmdb = Arc::clone(&tmdb);
                    async move { ask(&tmdb, None, &format!("/{i}")).await }
                }))
                .await;
                assert!(all.iter().all(Result::is_ok));
                started.elapsed()
            }
        };
        // Beklenen: 20 hemen, 4'ü ilk yanıtlardan sonra.
        let screen = ask_many(0, 24).await;
        eprintln!("24 TMDB isteği: {} ms", screen.as_millis());
        assert!(screen < Duration::from_millis(900), "{screen:?}");
        // Ardı ardına gelen 40 istek saniyede ~40'ı aşmaz.
        let flood = ask_many(100, 140).await;
        assert!(flood > Duration::from_millis(500), "{flood:?}");
        let peak = host.peak.load(Ordering::SeqCst);
        assert!((2..=MAX_PARALLEL).contains(&peak), "{peak}");
    }

    #[tokio::test]
    async fn the_same_request_goes_out_once() {
        let (host, tmdb) = host().await;
        let answers = futures::future::join_all((0..10).map(|_| ask(&tmdb, None, "/550"))).await;
        assert!(answers.iter().all(|a| a.as_ref().unwrap()["id"] == "550"));
        assert_eq!(host.hits.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn rate_limit_waits_as_told_then_succeeds() {
        let (host, tmdb) = host().await;
        host.limited.store(1, Ordering::SeqCst);
        let started = std::time::Instant::now();
        assert!(ask(&tmdb, None, "/1").await.is_ok());
        assert!(started.elapsed() >= Duration::from_secs(1));
        assert_eq!(host.hits.load(Ordering::SeqCst), 2);
        // Kalıcı hata tekrar denenmez.
        assert_eq!(
            ask(&tmdb, None, "/yok").await.unwrap_err(),
            "TMDB 404 Not Found"
        );
        assert_eq!(host.hits.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn expired_copy_is_used_only_when_tmdb_is_down() {
        let (host, tmdb) = host().await;
        let dir = dir("stale");
        let file = dir.join(cache_name("k", "/7", &BTreeMap::new()));
        std::fs::write(&file, br#"{"at": 1, "data": {"id": "eski"}}"#).unwrap();
        host.down.store(true, Ordering::SeqCst);
        assert_eq!(
            ask(&tmdb, Some(dir.clone()), "/7").await.unwrap()["id"],
            "eski"
        );
        host.down.store(false, Ordering::SeqCst);
        assert_eq!(
            ask(&tmdb, Some(dir.clone()), "/7").await.unwrap()["id"],
            "7"
        );
        // Yarım yazılmış dosya yok sayılır ve yenisiyle değişir.
        std::fs::write(&file, br#"{"at": 99999999999, "da"#).unwrap();
        assert_eq!(
            ask(&tmdb, Some(dir.clone()), "/7").await.unwrap()["id"],
            "7"
        );
        for _ in 0..100 {
            if cache_read(&file).is_some() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let before = host.hits.load(Ordering::SeqCst);
        assert_eq!(
            ask(&tmdb, Some(dir.clone()), "/7").await.unwrap()["id"],
            "7"
        );
        assert_eq!(host.hits.load(Ordering::SeqCst), before);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cleaning_removes_the_oldest_until_it_fits() {
        let dir = dir("clean");
        for i in 0..8u64 {
            let file = std::fs::File::create(dir.join(format!("{i}.json"))).unwrap();
            file.set_len(1000).unwrap();
            // 0 en eski.
            file.set_modified(SystemTime::now() - Duration::from_secs(1000 - i * 100))
                .unwrap();
        }
        cache_clean(&dir, Duration::from_secs(950), 4000);
        let mut left: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        left.sort();
        assert_eq!(left, ["5.json", "6.json", "7.json"]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
