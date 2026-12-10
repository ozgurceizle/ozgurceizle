//! Yerel ağ (LAN) telefon kumandası, izleme geçmişi eşitleme ve yerel Birlikte İzle odası.
//!
//! Aynı Wi-Fi ağında hafif bir Axum HTTP sunucusu açar (`transfer::lan_ipv4()`)
//! ve rastgele 6 haneli bir PIN ile korur:
//! - `GET /`      — telefona uygun Türkçe kumanda + Birlikte İzle arayüzü
//! - `POST /cmd`  — `remote-command` Tauri olayını (`play`, `pause`, `seek`, `volume`, `search`,
//!   `key`: yön tuşları, OK, Geri, Enter, silme, oynat/duraklat; `mouse`: dokunmatik yüzeyden
//!   imleç, tık ve kaydırma; `text`: telefon klavyesinden yazı) yayınlar
//! - `GET/POST /sync`  — cihazlar arası izleme geçmişi / kaldığı yer JSON eşitlemesi
//! - `GET/POST /party` — iki cihaz arasında hafif yerel Birlikte İzle durumu + sohbet

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::Html;
use axum::routing::{get, post};
use axum::{Json, Router};
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use tokio::sync::{oneshot, Mutex};

const REMOTE_PORT_BASE: u16 = 47400;
const REMOTE_PORT_SLOTS: u16 = 20;
const MAX_SYNC_BYTES: usize = 8 * 1024 * 1024;
const MAX_PARTY_MESSAGES: usize = 100;

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteInfo {
    pub running: bool,
    pub url: String,
    pub address: String,
    pub pin: String,
    pub port: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteCommand {
    pub action: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub query: Option<String>,
    /// `mouse` komutunda yatay / dikey kayma (piksel).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartyMessage {
    pub sender: String,
    pub text: String,
    pub at: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartyState {
    pub playing: bool,
    pub time: f64,
    pub url: String,
    pub messages: Vec<PartyMessage>,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartyUpdate {
    pub playing: Option<bool>,
    pub time: Option<f64>,
    pub url: Option<String>,
    pub sender: Option<String>,
    pub text: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct PinQuery {
    pin: Option<String>,
}

pub type CommandEmitter = Arc<dyn Fn(RemoteCommand) + Send + Sync>;

#[derive(Clone)]
struct ServerState {
    pin: String,
    emitter: CommandEmitter,
    sync_payload: Arc<Mutex<serde_json::Value>>,
    party: Arc<Mutex<PartyState>>,
}

struct RunningServer {
    info: RemoteInfo,
    stop: Option<oneshot::Sender<()>>,
}

static SERVER: Lazy<Mutex<Option<RunningServer>>> = Lazy::new(|| Mutex::new(None));

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub fn random_pin() -> String {
    let mut bytes = [0u8; 4];
    if getrandom::getrandom(&mut bytes).is_ok() {
        let n = u32::from_le_bytes(bytes) % 1_000_000;
        return format!("{n:06}");
    }
    let mut h = RandomState::new().build_hasher();
    h.write_u128(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos(),
    );
    format!("{:06}", h.finish() % 1_000_000)
}

fn check_pin(expected: &str, headers: &HeaderMap, query: &PinQuery) -> bool {
    if let Some(h) = headers.get("x-pin").and_then(|v| v.to_str().ok()) {
        if h.trim() == expected {
            return true;
        }
    }
    if let Some(q) = query.pin.as_deref() {
        if q.trim() == expected {
            return true;
        }
    }
    false
}

pub fn is_valid_action(action: &str) -> bool {
    matches!(
        action,
        "play" | "pause" | "seek" | "volume" | "search" | "key" | "mouse" | "text"
    )
}

const MAX_REMOTE_TEXT: usize = 500;
const MAX_MOUSE_DELTA: f64 = 4000.0;

/// Komutun alanları eylemine uygun mu (tuş adı, fare hareketi, yazı uzunluğu).
pub fn is_valid_command(cmd: &RemoteCommand) -> bool {
    let action = cmd.action.trim();
    if !is_valid_action(action) {
        return false;
    }
    let query = cmd.query.as_deref().unwrap_or("");
    let delta_ok = |v: Option<f64>| v.is_none_or(|d| d.is_finite() && d.abs() <= MAX_MOUSE_DELTA);
    match action {
        "key" => is_valid_key(query.trim()),
        "mouse" => {
            matches!(query, "move" | "click" | "rightclick" | "scroll")
                && delta_ok(cmd.x)
                && delta_ok(cmd.y)
        }
        "text" => !query.is_empty() && query.chars().count() <= MAX_REMOTE_TEXT,
        _ => true,
    }
}

/// Telefondaki kumanda tuşları (`key` komutunun `query` alanı).
pub fn is_valid_key(key: &str) -> bool {
    matches!(
        key,
        "up" | "down" | "left" | "right" | "ok" | "back" | "playpause" | "enter" | "backspace"
    )
}

pub fn apply_party_update(state: &mut PartyState, update: PartyUpdate) {
    if let Some(p) = update.playing {
        state.playing = p;
    }
    if let Some(t) = update.time {
        if t.is_finite() && t >= 0.0 {
            state.time = t;
        }
    }
    if let Some(u) = update.url {
        state.url = u;
    }
    if let Some(text) = update
        .text
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        let sender = update
            .sender
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "Misafir".into());
        state.messages.push(PartyMessage {
            sender: sender.chars().take(32).collect(),
            text: text.chars().take(400).collect(),
            at: now_unix(),
        });
        if state.messages.len() > MAX_PARTY_MESSAGES {
            let excess = state.messages.len() - MAX_PARTY_MESSAGES;
            state.messages.drain(0..excess);
        }
    }
    state.updated_at = now_unix();
}

async fn handle_index() -> Html<&'static str> {
    Html(REMOTE_HTML)
}

async fn handle_cmd(
    State(st): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<PinQuery>,
    Json(cmd): Json<RemoteCommand>,
) -> StatusCode {
    if !check_pin(&st.pin, &headers, &q) {
        return StatusCode::FORBIDDEN;
    }
    if !is_valid_command(&cmd) {
        return StatusCode::BAD_REQUEST;
    }
    (st.emitter)(cmd);
    StatusCode::OK
}

async fn handle_sync_get(
    State(st): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<PinQuery>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    if !check_pin(&st.pin, &headers, &q) {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(Json(st.sync_payload.lock().await.clone()))
}

async fn handle_sync_post(
    State(st): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<PinQuery>,
    Json(payload): Json<serde_json::Value>,
) -> StatusCode {
    if !check_pin(&st.pin, &headers, &q) {
        return StatusCode::FORBIDDEN;
    }
    *st.sync_payload.lock().await = payload;
    StatusCode::OK
}

async fn handle_party_get(
    State(st): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<PinQuery>,
) -> Result<Json<PartyState>, StatusCode> {
    if !check_pin(&st.pin, &headers, &q) {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(Json(st.party.lock().await.clone()))
}

async fn handle_party_post(
    State(st): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<PinQuery>,
    Json(update): Json<PartyUpdate>,
) -> Result<Json<PartyState>, StatusCode> {
    if !check_pin(&st.pin, &headers, &q) {
        return Err(StatusCode::FORBIDDEN);
    }
    let mut guard = st.party.lock().await;
    apply_party_update(&mut guard, update);
    Ok(Json(guard.clone()))
}

fn build_router(state: ServerState) -> Router {
    Router::new()
        .route("/", get(handle_index))
        .route("/cmd", post(handle_cmd))
        .route("/sync", get(handle_sync_get).post(handle_sync_post))
        .route("/party", get(handle_party_get).post(handle_party_post))
        .layer(axum::extract::DefaultBodyLimit::max(MAX_SYNC_BYTES))
        .with_state(state)
}

/// Starts the LAN remote / sync / watch-party HTTP server (replaces any running one).
pub async fn start(emitter: CommandEmitter) -> Result<RemoteInfo, String> {
    stop().await;
    let ip = crate::transfer::lan_ipv4()?;
    let mut bound = None;
    for slot in 0..REMOTE_PORT_SLOTS {
        let port = REMOTE_PORT_BASE + slot;
        if let Ok(listener) =
            tokio::net::TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], port))).await
        {
            bound = Some((listener, port));
            break;
        }
    }
    let (listener, port) = bound.ok_or("Kumanda sunucusu için boş port bulunamadı")?;
    let pin = random_pin();
    let address = format!("{ip}:{port}");
    let url = format!("http://{address}/?pin={pin}");
    let info = RemoteInfo {
        running: true,
        url,
        address,
        pin: pin.clone(),
        port,
    };

    let state = ServerState {
        pin,
        emitter,
        sync_payload: Arc::new(Mutex::new(serde_json::json!({}))),
        party: Arc::new(Mutex::new(PartyState::default())),
    };
    let app = build_router(state);
    let (stop_tx, stop_rx) = oneshot::channel::<()>();

    *SERVER.lock().await = Some(RunningServer {
        info: info.clone(),
        stop: Some(stop_tx),
    });

    tokio::spawn(async move {
        let shutdown = async {
            let _ = stop_rx.await;
        };
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(shutdown)
            .await;
    });

    Ok(info)
}

pub async fn stop() {
    if let Some(mut srv) = SERVER.lock().await.take() {
        if let Some(stop) = srv.stop.take() {
            let _ = stop.send(());
        }
    }
}

pub async fn status() -> RemoteInfo {
    SERVER
        .lock()
        .await
        .as_ref()
        .map(|s| s.info.clone())
        .unwrap_or_default()
}

const REMOTE_HTML: &str = r#"<!DOCTYPE html>
<html lang="tr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<title>Özgürce İzle — Kumanda & Birlikte İzle</title>
<style>
  :root{--bg:#0d0f14;--card:#171a23;--border:#262b38;--text:#f1f5f9;--muted:#94a3b8;--accent:#e50914;}
  *{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;}
  body{margin:0;background:var(--bg);color:var(--text);padding:16px;max-width:480px;margin-inline:auto;}
  h1{font-size:1.15rem;margin:0 0 12px;display:flex;justify-content:space-between;align-items:center;}
  .card{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:14px;margin-bottom:14px;}
  .row{display:flex;gap:8px;align-items:center;}
  .grid{display:grid;grid-template-columns:repeat(2,1fr);gap:10px;margin-top:10px;}
  button{background:#232836;color:var(--text);border:1px solid var(--border);border-radius:10px;padding:12px;font-size:0.95rem;font-weight:600;cursor:pointer;}
  button.primary{background:var(--accent);border-color:var(--accent);}
  button:active{transform:scale(0.98);}
  input[type=text],input[type=number]{width:100%;background:#0f1219;color:var(--text);border:1px solid var(--border);border-radius:10px;padding:10px 12px;font-size:0.95rem;}
  input[type=range]{width:100%;accent-color:var(--accent);}
  label{display:block;font-size:0.8rem;color:var(--muted);margin-bottom:6px;}
  #status{font-size:0.8rem;color:var(--muted);min-height:1.1em;margin-top:6px;}
  #chat{max-height:160px;overflow-y:auto;background:#0f1219;border:1px solid var(--border);border-radius:10px;padding:8px;margin:8px 0;font-size:0.85rem;}
  .msg{margin-bottom:6px;line-height:1.35;}
  .msg b{color:#f8fafc;}
  .dpad{display:grid;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(3,64px);gap:8px;max-width:260px;margin:10px auto 0;}
  .dpad button{font-size:1.4rem;padding:0;border-radius:16px;}
  .dpad .ok{border-radius:50%;background:var(--accent);border-color:var(--accent);font-size:1rem;}
  .keys{display:grid;grid-template-columns:repeat(2,1fr);gap:10px;margin-top:12px;}
  #pad{height:220px;border-radius:14px;background:#0f1219;border:1px solid var(--border);touch-action:none;user-select:none;-webkit-user-select:none;display:flex;align-items:center;justify-content:center;color:var(--muted);font-size:.8rem;text-align:center;padding:12px;}
  #pad.on{border-color:var(--accent);}
  .keys3{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-top:10px;}
</style>
</head>
<body>
  <h1><span>Özgürce İzle Kumanda</span><span id="badge" style="font-size:.75rem;color:#94a3b8;">LAN</span></h1>
  <div class="card">
    <label for="pin">6 Haneli PIN</label>
    <input id="pin" type="text" inputmode="numeric" maxlength="6" placeholder="123456">
    <div id="status"></div>
  </div>
  <div class="card">
    <label>Kumanda</label>
    <div class="dpad">
      <span></span><button aria-label="Yukarı" onclick="key('up')">▲</button><span></span>
      <button aria-label="Sola" onclick="key('left')">◀</button><button class="ok" onclick="key('ok')">OK</button><button aria-label="Sağa" onclick="key('right')">▶</button>
      <span></span><button aria-label="Aşağı" onclick="key('down')">▼</button><span></span>
    </div>
    <div class="keys">
      <button onclick="key('back')">↩ Geri</button>
      <button onclick="key('playpause')">⏯ Oynat / Duraklat</button>
    </div>
  </div>
  <div class="card">
    <label>Fare</label>
    <div id="pad">Parmağını kaydır: imleç · Dokun: tık · İki parmak: kaydırma</div>
    <div class="keys">
      <button onclick="mouse('click')">Sol tık</button>
      <button onclick="mouse('rightclick')">Sağ tık</button>
    </div>
  </div>
  <div class="card">
    <label for="kb">Klavye</label>
    <input id="kb" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Buraya yaz, ekranda yazılsın…">
    <div class="keys3">
      <button onclick="key('backspace')">⌫ Sil</button>
      <button onclick="kbClear()">Temizle</button>
      <button class="primary" onclick="key('enter')">↵ Enter</button>
    </div>
  </div>
  <div class="card">
    <label>Oynatma Kontrolleri</label>
    <div class="grid">
      <button class="primary" onclick="sendCmd('play')">▶ Oynat</button>
      <button onclick="sendCmd('pause')">⏸ Duraklat</button>
      <button onclick="sendCmd('seek', -10)">↺ -10 sn</button>
      <button onclick="sendCmd('seek', 10)">↻ +10 sn</button>
    </div>
    <div style="margin-top:12px;">
      <label for="vol">Ses: <span id="volVal">100</span>%</label>
      <input id="vol" type="range" min="0" max="100" value="100" oninput="volVal.textContent=this.value" onchange="sendCmd('volume', Number(this.value))">
    </div>
  </div>
  <div class="card">
    <label for="q">TV / Masaüstünde Ara</label>
    <div class="row">
      <input id="q" type="text" placeholder="Film veya dizi adı..." onkeydown="if(event.key==='Enter')doSearch()">
      <button class="primary" onclick="doSearch()">Ara</button>
    </div>
  </div>
  <div class="card">
    <label>Birlikte İzle (Yerel Ağ Odası)</label>
    <div class="row" style="margin-bottom:8px;">
      <button onclick="partySync(true)">▶ Oda Oynat</button>
      <button onclick="partySync(false)">⏸ Oda Duraklat</button>
    </div>
    <div id="partyInfo" style="font-size:0.8rem;color:#94a3b8;margin-bottom:6px;">Oda bekleniyor…</div>
    <div id="chat"></div>
    <div class="row">
      <input id="nick" type="text" placeholder="Adın" style="max-width:100px;" value="Telefon">
      <input id="msg" type="text" placeholder="Mesaj yaz..." onkeydown="if(event.key==='Enter')sendChat()">
      <button class="primary" onclick="sendChat()">Gönder</button>
    </div>
  </div>
<script>
const qs = new URLSearchParams(location.search);
const pinEl = document.getElementById('pin');
if (qs.get('pin')) pinEl.value = qs.get('pin');
const statusEl = document.getElementById('status');

function hdrs() {
  return { 'Content-Type': 'application/json', 'X-Pin': pinEl.value.trim() };
}
async function sendCmd(action, value, query) {
  statusEl.textContent = 'Gönderiliyor…';
  try {
    const r = await fetch('/cmd', { method: 'POST', headers: hdrs(), body: JSON.stringify({ action, value, query }) });
    statusEl.textContent = r.ok ? 'Komut iletildi.' : (r.status === 403 ? 'PIN hatalı.' : 'Hata: ' + r.status);
  } catch (e) { statusEl.textContent = 'Bağlantı hatası.'; }
}
function key(name) {
  if (navigator.vibrate) navigator.vibrate(12);
  sendCmd('key', null, name);
}
// Sırayla gönder: silme ve yazı karışmasın, imleç adımları sırasını korusun.
let queue = Promise.resolve();
function post(body) {
  queue = queue.then(() => fetch('/cmd', { method: 'POST', headers: hdrs(), body: JSON.stringify(body) })).catch(() => {});
  return queue;
}
function mouse(kind, x, y) {
  if (kind !== 'move' && kind !== 'scroll' && navigator.vibrate) navigator.vibrate(10);
  post({ action: 'mouse', query: kind, x, y });
}
// Dokunmatik yüzey: hareketler biriktirilip ~30 kez/sn gönderilir.
const pad = document.getElementById('pad');
const SPEED = 1.8;
let last = null, moved = 0, fingers = 0, acc = { x: 0, y: 0, sx: 0, sy: 0 }, startAt = 0, timer = null;
function flush() {
  timer = null;
  if (acc.x || acc.y) { mouse('move', Math.round(acc.x), Math.round(acc.y)); acc.x = acc.y = 0; }
  if (acc.sx || acc.sy) { mouse('scroll', Math.round(acc.sx), Math.round(acc.sy)); acc.sx = acc.sy = 0; }
}
function center(t) {
  let x = 0, y = 0;
  for (const p of t) { x += p.clientX; y += p.clientY; }
  return { x: x / t.length, y: y / t.length };
}
pad.addEventListener('touchstart', e => {
  e.preventDefault();
  pad.classList.add('on');
  fingers = Math.max(fingers, e.touches.length);
  if (e.touches.length === 1) { moved = 0; startAt = Date.now(); }
  last = center(e.touches);
}, { passive: false });
pad.addEventListener('touchmove', e => {
  e.preventDefault();
  const c = center(e.touches);
  const dx = c.x - last.x, dy = c.y - last.y;
  last = c;
  moved += Math.abs(dx) + Math.abs(dy);
  if (e.touches.length >= 2) { acc.sx -= dx * 3; acc.sy -= dy * 3; }
  else { acc.x += dx * SPEED; acc.y += dy * SPEED; }
  if (!timer) timer = setTimeout(flush, 33);
}, { passive: false });
pad.addEventListener('touchend', e => {
  e.preventDefault();
  if (e.touches.length) { last = center(e.touches); return; }
  pad.classList.remove('on');
  if (moved < 8 && Date.now() - startAt < 300) mouse(fingers >= 2 ? 'rightclick' : 'click');
  fingers = 0;
}, { passive: false });
// Masaüstü tarayıcısından denerken fareyle de sürüklenebilir.
let mdown = null;
pad.addEventListener('mousedown', e => { mdown = { x: e.clientX, y: e.clientY, m: 0 }; });
window.addEventListener('mousemove', e => {
  if (!mdown) return;
  const dx = e.clientX - mdown.x, dy = e.clientY - mdown.y;
  mdown.x = e.clientX; mdown.y = e.clientY; mdown.m += Math.abs(dx) + Math.abs(dy);
  acc.x += dx * SPEED; acc.y += dy * SPEED;
  if (!timer) timer = setTimeout(flush, 33);
});
window.addEventListener('mouseup', () => { if (mdown && mdown.m < 4) mouse('click'); mdown = null; });
// Klavye: alandaki değişiklik farkı gönderilir (otomatik düzeltme ve Türkçe karakterler dahil).
const kb = document.getElementById('kb');
let sent = '';
kb.addEventListener('input', () => {
  const now = kb.value;
  let i = 0;
  while (i < sent.length && i < now.length && sent[i] === now[i]) i++;
  const removed = [...sent.slice(i)].length;
  for (let n = 0; n < removed; n++) post({ action: 'key', query: 'backspace' });
  const added = now.slice(i);
  if (added) post({ action: 'text', query: added });
  sent = now;
});
kb.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); key('enter'); } });
function kbClear() { kb.value = ''; sent = ''; kb.focus(); }
function doSearch() {
  const q = document.getElementById('q').value.trim();
  if (q) sendCmd('search', null, q);
}
async function partySync(playing) {
  try {
    const r = await fetch('/party', { method: 'POST', headers: hdrs(), body: JSON.stringify({ playing }) });
    if (r.ok) renderParty(await r.json());
  } catch {}
}
async function sendChat() {
  const msgEl = document.getElementById('msg');
  const text = msgEl.value.trim();
  if (!text) return;
  const sender = document.getElementById('nick').value.trim() || 'Telefon';
  msgEl.value = '';
  try {
    const r = await fetch('/party', { method: 'POST', headers: hdrs(), body: JSON.stringify({ sender, text }) });
    if (r.ok) renderParty(await r.json());
  } catch {}
}
function renderParty(st) {
  document.getElementById('partyInfo').textContent = (st.playing ? '▶ Oynatılıyor' : '⏸ Duraklatıldı') + ' · ' + Math.floor(st.time || 0) + ' sn';
  const box = document.getElementById('chat');
  box.innerHTML = (st.messages || []).map(m => '<div class="msg"><b>' + esc(m.sender) + ':</b> ' + esc(m.text) + '</div>').join('');
  box.scrollTop = box.scrollHeight;
}
function esc(s){return String(s||'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));}
setInterval(async () => {
  if (pinEl.value.trim().length !== 6) return;
  try {
    const r = await fetch('/party', { headers: hdrs() });
    if (r.ok) renderParty(await r.json());
  } catch {}
}, 2000);
</script>
</body>
</html>
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn random_pin_is_six_digits() {
        let p = random_pin();
        assert_eq!(p.len(), 6);
        assert!(p.chars().all(|c| c.is_ascii_digit()));
    }

    #[test]
    fn pin_check_accepts_header_or_query() {
        let mut h = HeaderMap::new();
        h.insert("x-pin", "654321".parse().unwrap());
        assert!(check_pin("654321", &h, &PinQuery::default()));
        assert!(!check_pin("111111", &h, &PinQuery::default()));
        assert!(check_pin(
            "123456",
            &HeaderMap::new(),
            &PinQuery {
                pin: Some("123456".into())
            }
        ));
    }

    #[test]
    fn party_state_updates_and_caps_messages() {
        let mut st = PartyState::default();
        apply_party_update(
            &mut st,
            PartyUpdate {
                playing: Some(true),
                time: Some(42.5),
                url: Some("https://example.com/v.m3u8".into()),
                sender: Some("Ali".into()),
                text: Some("Başlıyoruz!".into()),
            },
        );
        assert!(st.playing);
        assert_eq!(st.time, 42.5);
        assert_eq!(st.url, "https://example.com/v.m3u8");
        assert_eq!(st.messages.len(), 1);
        assert_eq!(st.messages[0].sender, "Ali");

        for i in 0..110 {
            apply_party_update(
                &mut st,
                PartyUpdate {
                    text: Some(format!("msg {i}")),
                    ..Default::default()
                },
            );
        }
        assert_eq!(st.messages.len(), MAX_PARTY_MESSAGES);
    }

    #[test]
    fn validates_remote_actions() {
        assert!(is_valid_action("play"));
        assert!(is_valid_action("pause"));
        assert!(is_valid_action("seek"));
        assert!(is_valid_action("volume"));
        assert!(is_valid_action("search"));
        assert!(is_valid_action("key"));
        assert!(!is_valid_action("reboot"));
    }

    #[test]
    fn validates_remote_keys() {
        for key in ["up", "down", "left", "right", "ok", "back", "playpause"] {
            assert!(is_valid_key(key), "{key}");
        }
        assert!(!is_valid_key("home"));
        assert!(!is_valid_key(""));
    }

    fn cmd(action: &str, query: Option<&str>, x: Option<f64>, y: Option<f64>) -> RemoteCommand {
        RemoteCommand {
            action: action.into(),
            value: None,
            query: query.map(Into::into),
            x,
            y,
        }
    }

    #[test]
    fn validates_mouse_and_text_commands() {
        assert!(is_valid_command(&cmd(
            "mouse",
            Some("move"),
            Some(12.0),
            Some(-4.0)
        )));
        assert!(is_valid_command(&cmd("mouse", Some("click"), None, None)));
        assert!(is_valid_command(&cmd(
            "mouse",
            Some("scroll"),
            None,
            Some(80.0)
        )));
        assert!(!is_valid_command(&cmd("mouse", Some("drag"), None, None)));
        assert!(!is_valid_command(&cmd(
            "mouse",
            Some("move"),
            Some(f64::NAN),
            None
        )));
        assert!(!is_valid_command(&cmd(
            "mouse",
            Some("move"),
            Some(1e9),
            None
        )));
        assert!(is_valid_command(&cmd("text", Some("ağ"), None, None)));
        assert!(!is_valid_command(&cmd("text", Some(""), None, None)));
        assert!(!is_valid_command(&cmd(
            "text",
            Some(&"a".repeat(501)),
            None,
            None
        )));
        assert!(is_valid_command(&cmd("key", Some("backspace"), None, None)));
        assert!(!is_valid_command(&cmd("key", None, None, None)));
    }
}
