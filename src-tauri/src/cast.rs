//! Chromecast'e gönderme (Google Cast, CASTV2), masaüstünde ve Android'de.
//!
//! - Cihazlar yerel ağda mDNS ile bulunur (`_googlecast._tcp`).
//! - Cihazla 8009 portundan TLS üzerinden konuşulur. Mesajlar 4 baytlık
//!   uzunluk + küçük bir protobuf (`CastMessage`) zarfı içinde JSON taşır;
//!   zarf burada elle kodlanır, ayrı bir protobuf kütüphanesi gerekmez.
//! - Videoyu Google'ın varsayılan medya alıcısı (CC1AD845) oynatır. Adres,
//!   yerel aktarıcının ağa açılan, anahtarlı kapısıdır (proxy.rs → LAN).
//!
//! Bir gönderim sürerken bağlantı açık tutulur (kalp atışı), arayüz duraklat /
//! devam / durdur / sar komutlarını ve durum bilgisini bu oturum üzerinden alır.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Arc;
use std::time::Duration;

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{mpsc, Mutex};
use tokio_rustls::rustls;

const SERVICE: &str = "_googlecast._tcp.local.";
const DEFAULT_RECEIVER: &str = "CC1AD845";
const NS_CONNECTION: &str = "urn:x-cast:com.google.cast.tp.connection";
const NS_HEARTBEAT: &str = "urn:x-cast:com.google.cast.tp.heartbeat";
const NS_RECEIVER: &str = "urn:x-cast:com.google.cast.receiver";
const NS_MEDIA: &str = "urn:x-cast:com.google.cast.media";
const SENDER: &str = "sender-0";
const RECEIVER: &str = "receiver-0";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CastDevice {
    pub id: String,
    pub name: String,
    pub model: String,
    pub host: String,
    pub port: u16,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CastStatus {
    pub active: bool,
    pub device: String,
    pub title: String,
    /// "PLAYING", "PAUSED", "BUFFERING", "IDLE" or "" before the first status.
    pub state: String,
    pub position: f64,
    pub duration: f64,
    /// Why the session ended, when it ended on its own.
    pub error: Option<String>,
}

/* ------------------------------------------------------------ discovery */

/// Looks for Cast devices on the local network: first mDNS for `wait_ms`
/// milliseconds, then, if nothing answered, a direct check of port 8009 on
/// every address of this device's /24 network. The second way is needed on
/// networks Windows treats as "public": its firewall drops the mDNS replies,
/// while an outgoing TCP connection is allowed.
pub async fn discover(wait_ms: u64) -> Result<Vec<CastDevice>, String> {
    let found = discover_mdns(wait_ms).await.unwrap_or_default();
    if !found.is_empty() {
        return Ok(found);
    }
    let scanned = scan_subnet().await;
    if scanned.is_empty() {
        // Report the mDNS error only when the fallback found nothing either.
        discover_mdns(0).await?;
    }
    Ok(scanned)
}

async fn discover_mdns(wait_ms: u64) -> Result<Vec<CastDevice>, String> {
    tokio::task::spawn_blocking(move || {
        let daemon =
            mdns_sd::ServiceDaemon::new().map_err(|e| format!("ağ taraması başlatılamadı: {e}"))?;
        let receiver = daemon.browse(SERVICE).map_err(|e| e.to_string())?;
        let deadline = std::time::Instant::now() + Duration::from_millis(wait_ms);
        let mut found: HashMap<String, CastDevice> = HashMap::new();
        while let Some(left) = deadline.checked_duration_since(std::time::Instant::now()) {
            match receiver.recv_timeout(left) {
                Ok(mdns_sd::ServiceEvent::ServiceResolved(info)) => {
                    let Some(addr) = info
                        .get_addresses()
                        .iter()
                        .find(|a| a.is_ipv4())
                        .or(info.get_addresses().iter().next())
                    else {
                        continue;
                    };
                    let prop =
                        |k: &str| info.get_property_val_str(k).unwrap_or_default().to_string();
                    let id = prop("id");
                    let name = prop("fn");
                    let key = if id.is_empty() {
                        info.get_fullname().to_string()
                    } else {
                        id.clone()
                    };
                    found.insert(
                        key.clone(),
                        CastDevice {
                            id: key,
                            name: if name.is_empty() {
                                info.get_hostname().trim_end_matches('.').to_string()
                            } else {
                                name
                            },
                            model: prop("md"),
                            host: addr.to_string(),
                            port: info.get_port(),
                        },
                    );
                }
                Ok(_) => {}
                Err(_) => break,
            }
        }
        let _ = daemon.shutdown();
        let mut list: Vec<CastDevice> = found.into_values().collect();
        list.sort_by_key(|a| a.name.to_lowercase());
        Ok(list)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Tries port 8009 on every address of the local /24 network; for each that
/// answers, asks the device its name (`/setup/eureka_info` on port 8008).
async fn scan_subnet() -> Vec<CastDevice> {
    use futures::stream::{self, StreamExt};
    let Ok(me) = crate::transfer::lan_ipv4() else {
        return Vec::new();
    };
    let [a, b, c, mine] = me.octets();
    let open: Vec<std::net::Ipv4Addr> = stream::iter((1u8..=254).filter(|d| *d != mine))
        .map(|d| async move {
            let ip = std::net::Ipv4Addr::new(a, b, c, d);
            let ok = tokio::time::timeout(
                Duration::from_millis(500),
                tokio::net::TcpStream::connect((ip, 8009)),
            )
            .await
            .map(|r| r.is_ok())
            .unwrap_or(false);
            ok.then_some(ip)
        })
        .buffer_unordered(64)
        .filter_map(|ip| async move { ip })
        .collect()
        .await;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .no_proxy()
        .build();
    let mut list = Vec::new();
    for ip in open {
        let mut name = String::new();
        let mut model = String::new();
        if let Ok(client) = &client {
            if let Ok(resp) = client
                .get(format!(
                    "http://{ip}:8008/setup/eureka_info?params=name,device_info"
                ))
                .send()
                .await
            {
                if let Ok(v) = resp.json::<Value>().await {
                    name = v["name"].as_str().unwrap_or_default().to_string();
                    model = v["device_info"]["model_name"]
                        .as_str()
                        .unwrap_or_default()
                        .to_string();
                }
            }
        }
        list.push(CastDevice {
            id: ip.to_string(),
            name: if name.is_empty() {
                format!("Cast cihazı ({ip})")
            } else {
                name
            },
            model,
            host: ip.to_string(),
            port: 8009,
        });
    }
    list.sort_by_key(|x| x.name.to_lowercase());
    list
}

/* ------------------------------------------------- CastMessage framing */

fn put_varint(out: &mut Vec<u8>, mut v: u64) {
    loop {
        let byte = (v & 0x7f) as u8;
        v >>= 7;
        if v == 0 {
            out.push(byte);
            return;
        }
        out.push(byte | 0x80);
    }
}

fn put_str(out: &mut Vec<u8>, field: u64, s: &str) {
    put_varint(out, (field << 3) | 2);
    put_varint(out, s.len() as u64);
    out.extend_from_slice(s.as_bytes());
}

/// `CastMessage { protocol_version=0, source_id, destination_id, namespace, payload_type=STRING, payload_utf8 }`.
fn encode(source: &str, destination: &str, namespace: &str, payload: &str) -> Vec<u8> {
    let mut msg = Vec::with_capacity(payload.len() + 96);
    put_varint(&mut msg, 1 << 3);
    put_varint(&mut msg, 0);
    put_str(&mut msg, 2, source);
    put_str(&mut msg, 3, destination);
    put_str(&mut msg, 4, namespace);
    put_varint(&mut msg, 5 << 3);
    put_varint(&mut msg, 0);
    put_str(&mut msg, 6, payload);
    let mut framed = (msg.len() as u32).to_be_bytes().to_vec();
    framed.extend_from_slice(&msg);
    framed
}

fn get_varint(buf: &[u8], pos: &mut usize) -> Option<u64> {
    let mut v = 0u64;
    let mut shift = 0;
    loop {
        let b = *buf.get(*pos)?;
        *pos += 1;
        v |= u64::from(b & 0x7f) << shift;
        if b & 0x80 == 0 {
            return Some(v);
        }
        shift += 7;
        if shift > 63 {
            return None;
        }
    }
}

struct Incoming {
    namespace: String,
    payload: Value,
}

fn decode(buf: &[u8]) -> Option<Incoming> {
    let mut pos = 0;
    let mut namespace = String::new();
    let mut payload = String::new();
    while pos < buf.len() {
        let key = get_varint(buf, &mut pos)?;
        match key & 7 {
            0 => {
                get_varint(buf, &mut pos)?;
            }
            2 => {
                let len = get_varint(buf, &mut pos)? as usize;
                let bytes = buf.get(pos..pos + len)?;
                pos += len;
                match key >> 3 {
                    4 => namespace = String::from_utf8_lossy(bytes).into_owned(),
                    6 => payload = String::from_utf8_lossy(bytes).into_owned(),
                    _ => {}
                }
            }
            _ => return None,
        }
    }
    Some(Incoming {
        namespace,
        payload: serde_json::from_str(&payload).unwrap_or(Value::Null),
    })
}

/* ------------------------------------------------------------ TLS */

/// Cast devices present a self-signed certificate; the connection is only
/// used on the local network to the address the user picked.
#[derive(Debug)]
struct AcceptAnyCert(Arc<rustls::crypto::CryptoProvider>);

impl rustls::client::danger::ServerCertVerifier for AcceptAnyCert {
    fn verify_server_cert(
        &self,
        _: &rustls::pki_types::CertificateDer<'_>,
        _: &[rustls::pki_types::CertificateDer<'_>],
        _: &rustls::pki_types::ServerName<'_>,
        _: &[u8],
        _: rustls::pki_types::UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }
    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

type TlsStream = tokio_rustls::client::TlsStream<tokio::net::TcpStream>;

async fn connect_tls(host: &str, port: u16) -> Result<TlsStream, String> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(AcceptAnyCert(provider)))
        .with_no_client_auth();
    let ip: IpAddr = host
        .parse()
        .map_err(|_| format!("geçersiz cihaz adresi: {host}"))?;
    let tcp = tokio::time::timeout(
        Duration::from_secs(6),
        tokio::net::TcpStream::connect((ip, port)),
    )
    .await
    .map_err(|_| "Televizyona bağlanılamadı (zaman aşımı)".to_string())?
    .map_err(|e| format!("Televizyona bağlanılamadı: {e}"))?;
    let name = rustls::pki_types::ServerName::IpAddress(ip.into());
    tokio_rustls::TlsConnector::from(Arc::new(config))
        .connect(name, tcp)
        .await
        .map_err(|e| format!("Televizyonla güvenli bağlantı kurulamadı: {e}"))
}

async fn read_message(stream: &mut TlsStream) -> Result<Incoming, String> {
    let mut len = [0u8; 4];
    stream
        .read_exact(&mut len)
        .await
        .map_err(|e| e.to_string())?;
    let len = u32::from_be_bytes(len) as usize;
    if len > 1 << 20 {
        return Err("çok büyük mesaj".into());
    }
    let mut buf = vec![0u8; len];
    stream
        .read_exact(&mut buf)
        .await
        .map_err(|e| e.to_string())?;
    decode(&buf).ok_or_else(|| "çözülemeyen mesaj".into())
}

async fn send(stream: &mut TlsStream, dest: &str, ns: &str, payload: Value) -> Result<(), String> {
    stream
        .write_all(&encode(SENDER, dest, ns, &payload.to_string()))
        .await
        .map_err(|e| e.to_string())
}

/* ------------------------------------------------------------ session */

#[derive(Debug)]
pub enum Command {
    Play,
    Pause,
    Stop,
    Seek(f64),
}

struct Session {
    commands: mpsc::UnboundedSender<Command>,
}

static SESSION: Lazy<Mutex<Option<Session>>> = Lazy::new(|| Mutex::new(None));
static STATUS: Lazy<Arc<Mutex<CastStatus>>> =
    Lazy::new(|| Arc::new(Mutex::new(CastStatus::default())));

pub struct LoadRequest {
    pub url: String,
    pub content_type: String,
    pub title: String,
    pub poster: String,
    pub is_live: bool,
    pub start_at: f64,
}

/// Starts playback on `device` and keeps the session alive in the background.
pub async fn play(device: CastDevice, req: LoadRequest) -> Result<(), String> {
    stop().await;
    let mut stream = connect_tls(&device.host, device.port).await?;
    send(
        &mut stream,
        RECEIVER,
        NS_CONNECTION,
        json!({"type": "CONNECT"}),
    )
    .await?;
    send(
        &mut stream,
        RECEIVER,
        NS_RECEIVER,
        json!({"type": "LAUNCH", "appId": DEFAULT_RECEIVER, "requestId": 1}),
    )
    .await?;

    // Wait for the media receiver app to come up and tell us where to talk to it.
    let transport = tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let msg = read_message(&mut stream).await?;
            match msg.namespace.as_str() {
                NS_HEARTBEAT if msg.payload["type"] == "PING" => {
                    send(&mut stream, RECEIVER, NS_HEARTBEAT, json!({"type": "PONG"})).await?;
                }
                NS_RECEIVER if msg.payload["type"] == "RECEIVER_STATUS" => {
                    let app = msg.payload["status"]["applications"]
                        .as_array()
                        .and_then(|apps| {
                            apps.iter()
                                .find(|a| a["appId"] == DEFAULT_RECEIVER)
                                .cloned()
                        });
                    if let Some(t) = app.and_then(|a| a["transportId"].as_str().map(str::to_string))
                    {
                        return Ok::<String, String>(t);
                    }
                }
                NS_RECEIVER if msg.payload["type"] == "LAUNCH_ERROR" => {
                    return Err(format!(
                        "Televizyon oynatıcıyı açmadı: {}",
                        msg.payload["reason"]
                    ));
                }
                _ => {}
            }
        }
    })
    .await
    .map_err(|_| "Televizyon yanıt vermedi".to_string())??;

    send(
        &mut stream,
        &transport,
        NS_CONNECTION,
        json!({"type": "CONNECT"}),
    )
    .await?;
    send(
        &mut stream,
        &transport,
        NS_MEDIA,
        json!({
            "type": "LOAD",
            "requestId": 2,
            "autoplay": true,
            "currentTime": req.start_at.max(0.0),
            "media": {
                "contentId": req.url,
                "contentType": req.content_type,
                "streamType": if req.is_live { "LIVE" } else { "BUFFERED" },
                "metadata": {
                    "metadataType": 0,
                    "title": req.title,
                    "images": if req.poster.is_empty() { json!([]) } else { json!([{"url": req.poster}]) },
                },
            },
        }),
    )
    .await?;

    *STATUS.lock().await = CastStatus {
        active: true,
        device: device.name.clone(),
        title: req.title.clone(),
        ..Default::default()
    };
    let (tx, rx) = mpsc::unbounded_channel();
    *SESSION.lock().await = Some(Session { commands: tx });
    tokio::spawn(run_session(stream, transport, rx));
    Ok(())
}

/// Answers heartbeats, forwards commands and keeps `STATUS` current until the session ends.
async fn run_session(
    mut stream: TlsStream,
    transport: String,
    mut commands: mpsc::UnboundedReceiver<Command>,
) {
    let mut media_session: Option<i64> = None;
    let mut request_id = 10;
    let mut ping = tokio::time::interval(Duration::from_secs(5));
    let mut poll = tokio::time::interval(Duration::from_secs(2));
    let mut loaded = false;
    let end = |error: Option<String>| async move {
        let mut s = STATUS.lock().await;
        s.active = false;
        s.error = error;
        *SESSION.lock().await = None;
    };
    loop {
        tokio::select! {
            msg = read_message(&mut stream) => {
                let Ok(msg) = msg else { end(Some("Televizyonla bağlantı koptu".into())).await; return };
                match msg.namespace.as_str() {
                    NS_HEARTBEAT if msg.payload["type"] == "PING" => {
                        let _ = send(&mut stream, RECEIVER, NS_HEARTBEAT, json!({"type": "PONG"})).await;
                    }
                    NS_MEDIA => match msg.payload["type"].as_str() {
                        Some("MEDIA_STATUS") => {
                            if let Some(st) = msg.payload["status"].as_array().and_then(|a| a.first()) {
                                media_session = st["mediaSessionId"].as_i64().or(media_session);
                                let state = st["playerState"].as_str().unwrap_or("").to_string();
                                let mut s = STATUS.lock().await;
                                if let Some(t) = st["currentTime"].as_f64() { s.position = t; }
                                if let Some(d) = st["media"]["duration"].as_f64() { s.duration = d; }
                                if state == "IDLE" && loaded {
                                    let reason = st["idleReason"].as_str().unwrap_or("");
                                    drop(s);
                                    end(match reason {
                                        "ERROR" => Some("Televizyon bu yayını oynatamadı".into()),
                                        _ => None,
                                    }).await;
                                    return;
                                }
                                if state != "IDLE" { loaded = true; }
                                s.state = state;
                            }
                        }
                        Some("LOAD_FAILED") | Some("LOAD_CANCELLED") | Some("INVALID_REQUEST") => {
                            end(Some("Televizyon bu yayını açamadı".into())).await;
                            return;
                        }
                        _ => {}
                    },
                    NS_CONNECTION if msg.payload["type"] == "CLOSE" => {
                        end(None).await;
                        return;
                    }
                    _ => {}
                }
            }
            cmd = commands.recv() => {
                let Some(cmd) = cmd else { return };
                let Some(id) = media_session else { continue };
                request_id += 1;
                let payload = match cmd {
                    Command::Play => json!({"type": "PLAY", "mediaSessionId": id, "requestId": request_id}),
                    Command::Pause => json!({"type": "PAUSE", "mediaSessionId": id, "requestId": request_id}),
                    Command::Seek(t) => json!({"type": "SEEK", "mediaSessionId": id, "requestId": request_id, "currentTime": t}),
                    Command::Stop => {
                        let _ = send(&mut stream, &transport, NS_MEDIA, json!({"type": "STOP", "mediaSessionId": id, "requestId": request_id})).await;
                        let _ = send(&mut stream, RECEIVER, NS_CONNECTION, json!({"type": "CLOSE"})).await;
                        end(None).await;
                        return;
                    }
                };
                let _ = send(&mut stream, &transport, NS_MEDIA, payload).await;
            }
            _ = ping.tick() => {
                if send(&mut stream, RECEIVER, NS_HEARTBEAT, json!({"type": "PING"})).await.is_err() {
                    end(Some("Televizyonla bağlantı koptu".into())).await;
                    return;
                }
            }
            _ = poll.tick() => {
                request_id += 1;
                let _ = send(&mut stream, &transport, NS_MEDIA, json!({"type": "GET_STATUS", "requestId": request_id})).await;
            }
        }
    }
}

pub async fn command(cmd: Command) -> Result<(), String> {
    let guard = SESSION.lock().await;
    let session = guard
        .as_ref()
        .ok_or("Şu an televizyona gönderilen bir şey yok")?;
    session
        .commands
        .send(cmd)
        .map_err(|_| "Oturum kapanmış".to_string())
}

pub async fn stop() {
    let session = SESSION.lock().await.take();
    if let Some(s) = session {
        let _ = s.commands.send(Command::Stop);
    }
}

pub async fn status() -> CastStatus {
    STATUS.lock().await.clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_round_trip() {
        let framed = encode(
            SENDER,
            RECEIVER,
            NS_RECEIVER,
            r#"{"type":"GET_STATUS","requestId":1}"#,
        );
        let len = u32::from_be_bytes([framed[0], framed[1], framed[2], framed[3]]) as usize;
        assert_eq!(len, framed.len() - 4);
        let msg = decode(&framed[4..]).unwrap();
        assert_eq!(msg.namespace, NS_RECEIVER);
        assert_eq!(msg.payload["type"], "GET_STATUS");
    }
}
