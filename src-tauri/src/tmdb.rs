use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use md5::{Digest, Md5};
use serde_json::Value;
use tauri::Manager;
use tokio::sync::Mutex;

/// Herkese açık TMDB demo anahtarı: derlemede `TMDB_API_KEY` verilmezse bu kullanılır.
const PUBLIC_TMDB_KEY: &str = "095262b2872d2235d6da623056c10cd9";

const CACHE_TTL: Duration = Duration::from_secs(24 * 60 * 60);
const REQUEST_GAP: Duration = Duration::from_millis(100);

static LAST_REQUEST: OnceLock<Mutex<Instant>> = OnceLock::new();

fn cache_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path().app_cache_dir().ok().map(|dir| dir.join("tmdb"))
}

fn cache_file(
    app: &tauri::AppHandle,
    key: &str,
    path: &str,
    params: &BTreeMap<String, String>,
) -> Option<PathBuf> {
    let mut hasher = Md5::new();
    hasher.update(key.as_bytes());
    hasher.update(path.as_bytes());
    for (key, value) in params {
        hasher.update(key.as_bytes());
        hasher.update(value.as_bytes());
    }
    let name = hex::encode(hasher.finalize());
    let dir = cache_dir(app)?;
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join(format!("{name}.json")))
}

fn cache_read(file: &PathBuf) -> Option<Value> {
    let raw = std::fs::read(file).ok()?;
    let entry: Value = serde_json::from_slice(&raw).ok()?;
    let at = entry.get("at")?.as_u64()?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_secs();
    if now.saturating_sub(at) > CACHE_TTL.as_secs() {
        return None;
    }
    entry.get("data").cloned()
}

fn cache_write(file: &PathBuf, data: &Value) {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let entry = serde_json::json!({"at": now, "data": data});
    let _ = std::fs::write(file, serde_json::to_vec(&entry).unwrap_or_default());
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
    if key.is_empty() {
        return Err("TMDB anahtarı bulunamadı".into());
    }

    let file = cache_file(app, &key, &path, &params);
    if let Some(file) = &file {
        if let Some(data) = cache_read(file) {
            return Ok(data);
        }
    }

    {
        let guard = LAST_REQUEST
            .get_or_init(|| Mutex::new(Instant::now()))
            .lock()
            .await;
        let elapsed = guard.elapsed();
        if elapsed < REQUEST_GAP {
            tokio::time::sleep(REQUEST_GAP - elapsed).await;
        }
    }
    *LAST_REQUEST
        .get_or_init(|| Mutex::new(Instant::now()))
        .lock()
        .await = Instant::now();

    let is_bearer = key.starts_with("eyJ");
    let url = format!("https://api.themoviedb.org/3{path}");
    let mut request = crate::net::client().get(&url);
    if is_bearer {
        request = request
            .bearer_auth(&key)
            .header(reqwest::header::ACCEPT, "application/json");
    } else {
        request = request.query(&params).query(&[("api_key", key)]);
    }
    if is_bearer {
        request = request.query(&params);
    }

    let response = request.send().await.map_err(|e| format!("TMDB {e}"))?;
    if !response.status().is_success() {
        return Err(format!("TMDB {}", response.status()));
    }
    let data: Value = response
        .json()
        .await
        .map_err(|e| format!("TMDB yanıtı okunamadı: {e}"))?;
    if let Some(file) = file {
        cache_write(&file, &data);
    }
    Ok(data)
}
