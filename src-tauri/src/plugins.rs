//! Kaynak eklentileri.
//!
//! Uygulama yalnız yasal kaynaklarla gelir; öteki kaynaklar kullanıcının
//! eklediği eklenti depolarından yüklenir. Eklentiler JavaScript dosyalarıdır
//! ve web görünümünde, her biri kendi Web Worker'ında çalışır (web/src/plugins).
//! Worker'ların uygulama komutlarına erişimi yoktur; internete yalnız buradaki
//! [`fetch`] ile çıkarlar.
//!
//! Akış: toplayıcı bir eklentiden arama/ayrıntı/yayın isteyince
//! [`PluginProvider`] `plugin-call` olayını yayar, web tarafı ilgili worker'ı
//! çalıştırır ve sonucu `plugin_reply` komutuyla geri verir.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use once_cell::sync::{Lazy, OnceCell};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;

use reqwest::dns::{Addrs, Name, Resolve, Resolving};

use crate::models::{MediaItem, StreamResult};
use crate::providers::trait_def::MediaProvider;

/// Bir eklenti çağrısının en uzun süresi (toplayıcı kendi süresiyle daha önce keser).
const CALL_TIMEOUT: Duration = Duration::from_secs(30);
/// `host.fetch` yanıtının en büyük boyu.
const MAX_BODY: usize = 8 * 1024 * 1024;
const FETCH_TIMEOUT: Duration = Duration::from_secs(20);

static APP: OnceCell<AppHandle> = OnceCell::new();
static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static PENDING: Lazy<Mutex<HashMap<u64, oneshot::Sender<Option<Value>>>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
/// Eklenti kimlik ve adları ömür boyu yaşar (`MediaProvider` `&'static str` ister);
/// aynı ad ikinci kez sızdırılmaz.
static NAMES: Lazy<Mutex<HashMap<String, &'static str>>> = Lazy::new(|| Mutex::new(HashMap::new()));

pub fn init(app: AppHandle) {
    let _ = APP.set(app);
}

fn intern(text: &str) -> &'static str {
    let mut names = NAMES.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(found) = names.get(text) {
        return found;
    }
    let leaked: &'static str = Box::leak(text.to_string().into_boxed_str());
    names.insert(text.to_string(), leaked);
    leaked
}

/// Web tarafının bildirdiği, yüklenmiş ve açık bir eklenti.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginMeta {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub supports_series: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct CallEvent<'a> {
    call_id: u64,
    plugin: &'a str,
    method: &'a str,
    arg: &'a str,
}

/// Geçerli bir eklenti kimliği: küçük harf, rakam, tire; 2–40 karakter.
pub fn valid_id(id: &str) -> bool {
    (2..=40).contains(&id.len())
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

pub fn provider(meta: &PluginMeta) -> Option<PluginProvider> {
    if !valid_id(&meta.id) {
        return None;
    }
    let name = meta.name.trim();
    let name = if name.is_empty() {
        meta.id.as_str()
    } else {
        name
    };
    let name: String = name.chars().take(40).collect();
    Some(PluginProvider {
        id: intern(&format!("eklenti-{}", meta.id)),
        plugin: intern(&meta.id),
        name: intern(&name),
        supports_series: meta.supports_series,
    })
}

pub struct PluginProvider {
    /// Toplayıcıdaki kimlik: yerleşik kaynaklarla karışmasın diye "eklenti-" önekli.
    id: &'static str,
    /// Web tarafındaki eklenti kimliği.
    plugin: &'static str,
    name: &'static str,
    supports_series: bool,
}

impl PluginProvider {
    async fn call(&self, method: &str, arg: &str) -> Option<Value> {
        let app = APP.get()?;
        let call_id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        PENDING
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(call_id, tx);
        let event = CallEvent {
            call_id,
            plugin: self.plugin,
            method,
            arg,
        };
        if app.emit("plugin-call", event).is_err() {
            PENDING
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&call_id);
            return None;
        }
        let answer = tokio::time::timeout(CALL_TIMEOUT, rx).await;
        // Zaman aşımında bekleyen kaydı temizle (yanıt sonra gelirse yok sayılır).
        PENDING
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&call_id);
        answer.ok()?.ok()?
    }

    fn tag(&self, mut items: Vec<MediaItem>) -> Vec<MediaItem> {
        items.retain(|i| !i.title.trim().is_empty() && !i.url.trim().is_empty());
        for item in &mut items {
            item.provider_id = self.id.to_string();
            item.provider_name = self.name.to_string();
        }
        items.truncate(60);
        items
    }
}

#[async_trait::async_trait]
impl MediaProvider for PluginProvider {
    fn id(&self) -> &'static str {
        self.id
    }
    fn name(&self) -> &'static str {
        self.name
    }
    fn priority(&self) -> u8 {
        // Yerleşik kaynaklardan sonra sorulur.
        50
    }
    fn supports_series(&self) -> bool {
        self.supports_series
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let items = self
            .call("search", query)
            .await
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        self.tag(items)
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let items = self
            .call("popular", "")
            .await
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        self.tag(items)
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let item: MediaItem = serde_json::from_value(self.call("details", url).await?).ok()?;
        self.tag(vec![item]).pop()
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut stream: StreamResult =
            serde_json::from_value(self.call("stream", url).await?).ok()?;
        stream.ensure_primary_source(self.name);
        (!stream.stream_url.is_empty() && stream.stream_url.starts_with("http")).then_some(stream)
    }
}

/// Web tarafı bir eklenti çağrısını bitirdi (`value` yoksa başarısız).
pub fn reply(call_id: u64, value: Option<Value>) {
    let sender = PENDING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&call_id);
    if let Some(sender) = sender {
        let _ = sender.send(value);
    }
}

// ------------------------------------------------------------------ host.fetch

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FetchRequest {
    pub url: String,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub body: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchResponse {
    pub status: u16,
    pub url: String,
    pub text: String,
}

fn private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.octets()[0] == 100 && (64..128).contains(&v4.octets()[1])
        }
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || (v6.segments()[0] & 0xfe00) == 0xfc00
                || (v6.segments()[0] & 0xffc0) == 0xfe80
                || v6
                    .to_ipv4_mapped()
                    .is_some_and(|v4| private_ip(IpAddr::V4(v4)))
        }
    }
}

/// Ad çözümlemesi: yerel adrese çıkan alan adları eklentilere kapalı (DNS rebinding).
struct PublicOnly;

impl Resolve for PublicOnly {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            let ips: Vec<IpAddr> = crate::dns::resolve_host(&host)
                .await
                .unwrap_or_default()
                .into_iter()
                .filter(|ip| !private_ip(*ip))
                .collect();
            if ips.is_empty() {
                return Err(format!("{host}: açık bir adres yok").into());
            }
            let addrs: Addrs = Box::new(ips.into_iter().map(|ip| SocketAddr::new(ip, 0)));
            Ok(addrs)
        })
    }
}

/// Eklentilerin istemcisi: çerezsiz, her yönlendirme önceden denetlenir.
static CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    reqwest::Client::builder()
        .user_agent(crate::net::USER_AGENT)
        .timeout(FETCH_TIMEOUT)
        .connect_timeout(Duration::from_secs(8))
        .gzip(true)
        .brotli(true)
        .deflate(true)
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 8 || allowed_url(attempt.url().as_str()).is_err() {
                attempt.stop()
            } else {
                attempt.follow()
            }
        }))
        .dns_resolver(std::sync::Arc::new(PublicOnly))
        .build()
        .expect("eklenti istemcisi kurulamadı")
});

/// Eklentinin çıkabileceği adres: http(s), ve bu bilgisayar ya da yerel ağ değil
/// (yerel proxy ve evdeki cihazlar eklentilere kapalı).
pub fn allowed_url(raw: &str) -> Result<url::Url, String> {
    let url = url::Url::parse(raw.trim()).map_err(|_| "geçersiz adres".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("yalnız http(s)".into());
    }
    let host = url.host_str().ok_or("adres yok")?.trim_matches(['[', ']']);
    let lower = host.to_ascii_lowercase();
    if lower == "localhost" || lower.ends_with(".localhost") || lower.ends_with(".local") {
        return Err("yerel adres".into());
    }
    if host.parse::<IpAddr>().is_ok_and(private_ip) {
        return Err("yerel adres".into());
    }
    Ok(url)
}

pub async fn fetch(req: FetchRequest) -> Result<FetchResponse, String> {
    let url = allowed_url(&req.url)?;
    let method = req.method.as_deref().unwrap_or("GET").to_ascii_uppercase();
    let method = reqwest::Method::from_bytes(method.as_bytes()).map_err(|_| "geçersiz yöntem")?;
    let mut builder = CLIENT.request(method, url);
    for (name, value) in &req.headers {
        // Bağlantıyı yöneten başlıklar eklentiye bırakılmaz.
        if matches!(
            name.to_ascii_lowercase().as_str(),
            "host" | "content-length" | "connection" | "transfer-encoding"
        ) {
            continue;
        }
        builder = builder.header(name.as_str(), value.as_str());
    }
    if let Some(body) = req.body {
        builder = builder.body(body);
    }
    let res = builder.send().await.map_err(|e| e.to_string())?;
    let status = res.status().as_u16();
    let final_url = res.url().to_string();
    let bytes = res.bytes().await.map_err(|e| e.to_string())?;
    if bytes.len() > MAX_BODY {
        return Err("yanıt çok büyük".into());
    }
    Ok(FetchResponse {
        status,
        url: final_url,
        text: String::from_utf8_lossy(&bytes).into_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_addresses_are_closed() {
        for bad in [
            "http://localhost:1420/",
            "http://127.0.0.1:8080/x",
            "http://192.168.1.10/",
            "http://10.0.0.1/",
            "http://[::1]/",
            "http://169.254.169.254/latest",
            "file:///etc/passwd",
            "http://tv.local/",
        ] {
            assert!(allowed_url(bad).is_err(), "{bad}");
        }
        assert!(allowed_url("https://example.com/a?b=1").is_ok());
        assert!(allowed_url("http://93.184.216.34/").is_ok());
    }

    #[test]
    fn plugin_ids_are_namespaced() {
        assert!(!valid_id("Bad Id"));
        assert!(!valid_id("x"));
        let p = provider(&PluginMeta {
            id: "ornek-kaynak".into(),
            name: "Örnek".into(),
            supports_series: true,
        })
        .unwrap();
        assert_eq!(p.id(), "eklenti-ornek-kaynak");
        assert_eq!(p.name(), "Örnek");
    }
}
