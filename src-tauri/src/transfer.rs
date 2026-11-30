//! Cihazlar arası taşıma (aynı Wi-Fi ağında, sunucusuz).
//!
//! Alan cihaz yerel ağda geçici bir HTTP ucu açar ve kısa bir kod gösterir:
//! `23-07-4821` = IP'nin son hanesi, port sırası (47100 + 07) ve 4 haneli
//! PIN. Gönderen cihaz kendi ağ önekiyle IP'yi tamamlar ve verileri bu uca
//! POST eder. Uç tek bir aktarımı kabul eder, PIN yanlışsa reddeder ve 10
//! dakika sonra kendiliğinden kapanır.

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::post;
use axum::Router;
use once_cell::sync::Lazy;
use serde::Serialize;
use tokio::sync::{oneshot, Mutex};

const PORT_BASE: u16 = 47100;
const PORT_SLOTS: u16 = 100;
const MAX_BYTES: usize = 8 * 1024 * 1024;
const LIFETIME: Duration = Duration::from_secs(10 * 60);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiveInfo {
    /// What the other device types: "23-07-4821".
    pub code: String,
    /// This device's address, shown so the user can check both are on the same network.
    pub address: String,
}

struct Session {
    pin: String,
    payload: Option<String>,
    stop: Option<oneshot::Sender<()>>,
}

static SESSION: Lazy<Arc<Mutex<Option<Session>>>> = Lazy::new(|| Arc::new(Mutex::new(None)));

/// The address this device uses on the local network (no packet is sent).
pub(crate) fn lan_ipv4() -> Result<Ipv4Addr, String> {
    let socket = UdpSocket::bind("0.0.0.0:0").map_err(|e| e.to_string())?;
    socket
        .connect("8.8.8.8:80")
        .map_err(|_| "Bu cihaz bir ağa bağlı görünmüyor".to_string())?;
    match socket.local_addr().map_err(|e| e.to_string())?.ip() {
        IpAddr::V4(ip) if !ip.is_loopback() => Ok(ip),
        _ => Err("Yerel ağ adresi bulunamadı".into()),
    }
}

fn random_pin() -> String {
    let mut h = RandomState::new().build_hasher();
    h.write_u128(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos(),
    );
    format!("{:04}", h.finish() % 10_000)
}

async fn accept(
    State(session): State<Arc<Mutex<Option<Session>>>>,
    Path(pin): Path<String>,
    body: Bytes,
) -> StatusCode {
    let mut guard = session.lock().await;
    let Some(s) = guard.as_mut() else {
        return StatusCode::GONE;
    };
    if s.pin != pin {
        return StatusCode::FORBIDDEN;
    }
    if s.payload.is_some() {
        return StatusCode::CONFLICT;
    }
    if body.len() > MAX_BYTES {
        return StatusCode::PAYLOAD_TOO_LARGE;
    }
    match String::from_utf8(body.to_vec()) {
        Ok(text) => {
            s.payload = Some(text);
            // One transfer per code: close the endpoint once it has arrived.
            if let Some(stop) = s.stop.take() {
                let _ = stop.send(());
            }
            StatusCode::OK
        }
        Err(_) => StatusCode::BAD_REQUEST,
    }
}

/// Opens the receiving endpoint and returns the code to type on the other device.
pub async fn receive_start() -> Result<ReceiveInfo, String> {
    receive_stop().await;
    let ip = lan_ipv4()?;
    let mut bound = None;
    for slot in 0..PORT_SLOTS {
        if let Ok(listener) =
            tokio::net::TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], PORT_BASE + slot))).await
        {
            bound = Some((listener, slot));
            break;
        }
    }
    let (listener, slot) = bound.ok_or("Aktarım için boş port bulunamadı")?;
    let pin = random_pin();
    let (stop_tx, stop_rx) = oneshot::channel::<()>();
    *SESSION.lock().await = Some(Session {
        pin: pin.clone(),
        payload: None,
        stop: Some(stop_tx),
    });

    let app = Router::new()
        .route("/t/:pin", post(accept))
        .layer(axum::extract::DefaultBodyLimit::max(MAX_BYTES))
        .with_state(SESSION.clone());
    tokio::spawn(async move {
        let shutdown = async {
            tokio::select! {
                _ = stop_rx => {},
                _ = tokio::time::sleep(LIFETIME) => {},
            }
        };
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(shutdown)
            .await;
    });

    Ok(ReceiveInfo {
        code: format!("{}-{:02}-{}", ip.octets()[3], slot, pin),
        address: ip.to_string(),
    })
}

/// The data, once the other device has sent it (taken only once).
pub async fn receive_poll() -> Option<String> {
    SESSION.lock().await.as_mut().and_then(|s| s.payload.take())
}

pub async fn receive_stop() {
    if let Some(mut s) = SESSION.lock().await.take() {
        if let Some(stop) = s.stop.take() {
            let _ = stop.send(());
        }
    }
}

/// Sends `payload` to the device showing `code`.
pub async fn send(code: &str, payload: String) -> Result<(), String> {
    let parts: Vec<&str> = code
        .trim()
        .split(['-', ' ', '.'])
        .filter(|p| !p.is_empty())
        .collect();
    let [octet, slot, pin] = parts.as_slice() else {
        return Err("Kod üç parçalı olmalı, örneğin 23-07-4821".into());
    };
    let octet: u8 = octet
        .parse()
        .map_err(|_| "Kodun ilk kısmı 0-255 arası bir sayı olmalı")?;
    let slot: u16 = slot
        .parse()
        .ok()
        .filter(|s| *s < PORT_SLOTS)
        .ok_or("Kodun ikinci kısmı geçersiz")?;
    if pin.len() != 4 || !pin.chars().all(|c| c.is_ascii_digit()) {
        return Err("Kodun son kısmı 4 haneli olmalı".into());
    }
    let mine = lan_ipv4()?.octets();
    let target = Ipv4Addr::new(mine[0], mine[1], mine[2], octet);
    let url = format!("http://{target}:{}/t/{pin}", PORT_BASE + slot);
    let resp = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .no_proxy()
        .build()
        .map_err(|e| e.to_string())?
        .post(url)
        .header("Content-Type", "application/json")
        .body(payload)
        .send()
        .await
        .map_err(|_| {
            "Diğer cihaza ulaşılamadı. İkisi de aynı Wi-Fi ağında mı, kod doğru mu?".to_string()
        })?;
    match resp.status() {
        s if s.is_success() => Ok(()),
        StatusCode::FORBIDDEN => Err("Kod yanlış".into()),
        StatusCode::CONFLICT | StatusCode::GONE => {
            Err("Bu kod kullanılmış ya da süresi dolmuş; yeni kod al".into())
        }
        s => Err(format!("Aktarım başarısız: HTTP {s}")),
    }
}
