//! Pure-Rust, zero-dependency Discord Rich Presence over local Discord IPC
//! (`\\.\pipe\discord-ipc-0..9` on Windows, Unix domain sockets on macOS/Linux).
//!
//! Android and iOS builds compile a silent no-op so mobile targets stay light.
//! Uses `ActivityType = 3` ("Watching") with movie/series title, episode state,
//! elapsed/remaining timestamps and HTTPS poster artwork when available.

use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresencePayload {
    /// Optional runtime Discord Application ID (overrides build-time `DISCORD_CLIENT_ID`).
    #[serde(default)]
    pub client_id: Option<String>,
    /// Primary line: movie or series title.
    pub details: String,
    /// Secondary line: e.g. "1. Sezon 3. Bölüm" or "Duraklatıldı".
    #[serde(default)]
    pub state: Option<String>,
    /// Direct HTTPS poster/backdrop URL (ignored if local/empty).
    #[serde(default)]
    pub image_url: Option<String>,
    /// Tooltip for the large image.
    #[serde(default)]
    pub image_text: Option<String>,
    /// Unix epoch seconds when playback started (for progress bar).
    #[serde(default)]
    pub start_ts: Option<i64>,
    /// Unix epoch seconds when playback ends (for progress bar).
    #[serde(default)]
    pub end_ts: Option<i64>,
}

const BUILD_CLIENT_ID: Option<&str> = option_env!("DISCORD_CLIENT_ID");

fn resolve_client_id(provided: Option<&str>) -> Option<String> {
    let raw = provided
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| BUILD_CLIENT_ID.map(str::trim).filter(|s| !s.is_empty()))?;
    // Discord application IDs are numeric snowflakes.
    if raw.len() >= 15 && raw.len() <= 24 && raw.bytes().all(|b| b.is_ascii_digit()) {
        Some(raw.to_string())
    } else {
        None
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod desktop {
    use super::{resolve_client_id, PresencePayload};
    use serde_json::{json, Value};
    use std::io::{Read, Write};
    use std::sync::Mutex;
    use std::time::{SystemTime, UNIX_EPOCH};

    const OP_HANDSHAKE: u32 = 0;
    const OP_FRAME: u32 = 1;
    const OP_CLOSE: u32 = 2;

    #[cfg(windows)]
    type Pipe = std::fs::File;
    #[cfg(unix)]
    type Pipe = std::os::unix::net::UnixStream;

    struct Conn {
        client_id: String,
        pipe: Pipe,
    }

    #[derive(Default)]
    pub struct DiscordPresenceState {
        conn: Mutex<Option<Conn>>,
    }

    #[cfg(windows)]
    fn open_pipe() -> Option<Pipe> {
        use std::fs::OpenOptions;
        for i in 0..10 {
            let path = format!(r"\\.\pipe\discord-ipc-{i}");
            if let Ok(file) = OpenOptions::new().read(true).write(true).open(&path) {
                return Some(file);
            }
        }
        None
    }

    #[cfg(unix)]
    fn open_pipe() -> Option<Pipe> {
        use std::os::unix::net::UnixStream;
        use std::path::PathBuf;
        use std::time::Duration;

        let mut dirs: Vec<PathBuf> = Vec::new();
        for var in ["XDG_RUNTIME_DIR", "TMPDIR", "TMP", "TEMP"] {
            if let Ok(v) = std::env::var(var) {
                if !v.is_empty() {
                    let base = PathBuf::from(&v);
                    dirs.push(base.clone());
                    dirs.push(base.join("app/com.discordapp.Discord"));
                    dirs.push(base.join("snap.discord"));
                }
            }
        }
        dirs.push(PathBuf::from("/tmp"));

        for dir in dirs {
            for i in 0..10 {
                let p = dir.join(format!("discord-ipc-{i}"));
                if let Ok(stream) = UnixStream::connect(&p) {
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
                    return Some(stream);
                }
            }
        }
        None
    }

    fn write_frame(pipe: &mut Pipe, opcode: u32, payload: &Value) -> std::io::Result<()> {
        let data = serde_json::to_vec(payload)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        let mut header = [0u8; 8];
        header[0..4].copy_from_slice(&opcode.to_le_bytes());
        header[4..8].copy_from_slice(&(data.len() as u32).to_le_bytes());
        pipe.write_all(&header)?;
        pipe.write_all(&data)?;
        pipe.flush()
    }

    fn read_frame(pipe: &mut Pipe) -> std::io::Result<(u32, Vec<u8>)> {
        let mut header = [0u8; 8];
        pipe.read_exact(&mut header)?;
        let opcode = u32::from_le_bytes([header[0], header[1], header[2], header[3]]);
        let len = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
        if len > 256 * 1024 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "discord frame too large",
            ));
        }
        let mut buf = vec![0u8; len];
        pipe.read_exact(&mut buf)?;
        Ok((opcode, buf))
    }

    fn connect(client_id: &str) -> Option<Conn> {
        let mut pipe = open_pipe()?;
        let handshake = json!({ "v": 1, "client_id": client_id });
        write_frame(&mut pipe, OP_HANDSHAKE, &handshake).ok()?;
        let (op, _) = read_frame(&mut pipe).ok()?;
        if op == OP_CLOSE {
            return None;
        }
        Some(Conn {
            client_id: client_id.to_string(),
            pipe,
        })
    }

    fn nonce() -> String {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        format!("ozg-{nanos}")
    }

    fn build_activity(p: &PresencePayload) -> Value {
        let mut activity = serde_json::Map::new();
        // 3 = Watching ("İzliyor")
        activity.insert("type".into(), json!(3));
        activity.insert("details".into(), json!(truncate(&p.details, 128)));
        if let Some(st) = p.state.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            activity.insert("state".into(), json!(truncate(st, 128)));
        }
        if let Some(start) = p.start_ts {
            let mut ts = serde_json::Map::new();
            ts.insert("start".into(), json!(start));
            if let Some(end) = p.end_ts.filter(|&e| e > start) {
                ts.insert("end".into(), json!(end));
            }
            activity.insert("timestamps".into(), Value::Object(ts));
        }
        if let Some(img) = p
            .image_url
            .as_deref()
            .map(str::trim)
            .filter(|u| u.starts_with("https://") && u.len() <= 256)
        {
            let mut assets = serde_json::Map::new();
            assets.insert("large_image".into(), json!(img));
            if let Some(txt) = p
                .image_text
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                assets.insert("large_text".into(), json!(truncate(txt, 128)));
            }
            activity.insert("assets".into(), Value::Object(assets));
        }
        activity.insert(
            "buttons".into(),
            json!([
                {
                    "label": "Özgürce İzle'yi indir",
                    "url": "https://ozgurceizle.github.io/ozgurceizle/"
                }
            ]),
        );
        Value::Object(activity)
    }

    fn truncate(s: &str, max_chars: usize) -> String {
        if s.chars().count() <= max_chars {
            s.to_string()
        } else {
            s.chars()
                .take(max_chars.saturating_sub(1))
                .collect::<String>()
                + "…"
        }
    }

    impl DiscordPresenceState {
        pub fn set(&self, payload: PresencePayload) -> bool {
            let Some(client_id) = resolve_client_id(payload.client_id.as_deref()) else {
                return false;
            };
            let Ok(mut guard) = self.conn.lock() else {
                return false;
            };
            let needs_connect = guard
                .as_ref()
                .map(|c| c.client_id != client_id)
                .unwrap_or(true);
            if needs_connect {
                *guard = connect(&client_id);
            }
            let frame = json!({
                "cmd": "SET_ACTIVITY",
                "args": {
                    "pid": std::process::id(),
                    "activity": build_activity(&payload),
                },
                "nonce": nonce(),
            });
            if let Some(conn) = guard.as_mut() {
                if write_frame(&mut conn.pipe, OP_FRAME, &frame).is_ok() {
                    let _ = read_frame(&mut conn.pipe);
                    return true;
                }
            }
            // Retry once with a fresh pipe in case Discord restarted.
            *guard = connect(&client_id);
            if let Some(conn) = guard.as_mut() {
                if write_frame(&mut conn.pipe, OP_FRAME, &frame).is_ok() {
                    let _ = read_frame(&mut conn.pipe);
                    return true;
                }
            }
            *guard = None;
            false
        }

        pub fn clear(&self) {
            let Ok(mut guard) = self.conn.lock() else {
                return;
            };
            if let Some(conn) = guard.as_mut() {
                let frame = json!({
                    "cmd": "SET_ACTIVITY",
                    "args": { "pid": std::process::id(), "activity": Value::Null },
                    "nonce": nonce(),
                });
                if write_frame(&mut conn.pipe, OP_FRAME, &frame).is_ok() {
                    let _ = read_frame(&mut conn.pipe);
                } else {
                    *guard = None;
                }
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn activity_includes_download_button() {
            let act = build_activity(&PresencePayload {
                client_id: None,
                details: "Örnek Film".into(),
                state: Some("1. Sezon 2. Bölüm".into()),
                image_url: None,
                image_text: None,
                start_ts: None,
                end_ts: None,
            });
            let buttons = act["buttons"].as_array().expect("buttons array");
            assert_eq!(buttons.len(), 1);
            assert_eq!(buttons[0]["label"], "Özgürce İzle'yi indir");
            assert_eq!(
                buttons[0]["url"],
                "https://ozgurceizle.github.io/ozgurceizle/"
            );
        }
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
mod desktop {
    use super::PresencePayload;
    #[derive(Default)]
    pub struct DiscordPresenceState;
    impl DiscordPresenceState {
        pub fn set(&self, _payload: PresencePayload) -> bool {
            false
        }
        pub fn clear(&self) {}
    }
}

pub use desktop::DiscordPresenceState;
