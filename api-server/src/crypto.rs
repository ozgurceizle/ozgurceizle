//! Cryptographic authentication, anti-replay, rate limiting and AES-256-GCM
//! payload encryption for the stealth Özgürce İzle API.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

type HmacSha256 = Hmac<Sha256>;

/// Maximum allowed clock skew between client and server (seconds).
const MAX_SKEW_SECS: i64 = 60;
/// Nonce retention window (seconds) to block replay attacks.
const NONCE_TTL_SECS: u64 = 120;
/// Cap replay cache entries to prevent memory exhaustion under flood.
const MAX_NONCES: usize = 16_384;

/// Encrypted JSON envelope transmitted on the wire.
#[derive(Debug, Serialize, Deserialize)]
pub struct EncryptedEnvelope {
    pub v: u8,
    /// Base64-encoded 12-byte random GCM nonce.
    pub n: String,
    /// Base64-encoded AES-256-GCM ciphertext + 16-byte authentication tag.
    pub d: String,
}

pub struct SecurityConfig {
    pub api_key: Vec<u8>,
    pub hmac_secret: Vec<u8>,
    pub enc_key: [u8; 32],
    pub secret_prefix: String,
    pub public_base_url: String,
    pub allowed_origin: String,
    pub allowed_referer_prefix: String,
    pub require_origin: bool,
    pub require_encryption: bool,
    pub rate_limit_per_min: u32,
    pub tmdb_api_key: Option<String>,
}

impl SecurityConfig {
    pub fn from_env() -> Result<Self, String> {
        let api_key = std::env::var("API_KEY")
            .map_err(|_| "missing API_KEY env var".to_string())?
            .trim()
            .as_bytes()
            .to_vec();
        if api_key.len() < 32 {
            return Err("API_KEY must be at least 32 chars".into());
        }

        let hmac_secret = std::env::var("HMAC_SECRET")
            .map_err(|_| "missing HMAC_SECRET env var".to_string())?
            .trim()
            .as_bytes()
            .to_vec();
        if hmac_secret.len() < 32 {
            return Err("HMAC_SECRET must be at least 32 chars".into());
        }

        let enc_hex = std::env::var("ENC_KEY")
            .map_err(|_| "missing ENC_KEY env var (64 hex chars)".to_string())?;
        let enc_bytes = hex::decode(enc_hex.trim())
            .map_err(|_| "ENC_KEY must be valid hex (64 hex chars = 32 bytes)".to_string())?;
        let enc_key: [u8; 32] = enc_bytes
            .try_into()
            .map_err(|_| "ENC_KEY must decode to exactly 32 bytes".to_string())?;

        let raw_prefix = std::env::var("API_SECRET_PREFIX")
            .map_err(|_| "missing API_SECRET_PREFIX env var".to_string())?;
        let trimmed = raw_prefix.trim().trim_matches('/');
        if trimmed.len() < 16 || !trimmed.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            return Err("API_SECRET_PREFIX must be >= 16 URL-safe chars".into());
        }

        let public_base_url = std::env::var("PUBLIC_BASE_URL")
            .unwrap_or_else(|_| "https://birlikteizlee.com".to_string())
            .trim()
            .trim_end_matches('/')
            .to_string();

        let allowed_origin = std::env::var("ALLOWED_ORIGIN")
            .unwrap_or_else(|_| "https://zersjs.github.io".to_string())
            .trim()
            .trim_end_matches('/')
            .to_string();

        let allowed_referer_prefix = std::env::var("ALLOWED_REFERER_PREFIX")
            .unwrap_or_else(|_| format!("{allowed_origin}/"))
            .trim()
            .to_string();

        let require_origin = std::env::var("REQUIRE_ORIGIN")
            .map(|v| !matches!(v.trim().to_ascii_lowercase().as_str(), "0" | "false" | "no"))
            .unwrap_or(true);

        let require_encryption = std::env::var("REQUIRE_ENCRYPTION")
            .map(|v| !matches!(v.trim().to_ascii_lowercase().as_str(), "0" | "false" | "no"))
            .unwrap_or(true);

        let rate_limit_per_min = std::env::var("RATE_LIMIT_PER_MIN")
            .ok()
            .and_then(|v| v.trim().parse::<u32>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(180);

        let tmdb_api_key = std::env::var("TMDB_API_KEY")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty());

        Ok(Self {
            api_key,
            hmac_secret,
            enc_key,
            secret_prefix: format!("/{trimmed}"),
            public_base_url,
            allowed_origin,
            allowed_referer_prefix,
            require_origin,
            require_encryption,
            rate_limit_per_min,
            tmdb_api_key,
        })
    }

    pub fn verify_api_key(&self, provided: &str) -> bool {
        let a = provided.as_bytes();
        let b = self.api_key.as_slice();
        if a.len() != b.len() {
            return false;
        }
        bool::from(a.ct_eq(b))
    }

    /// Verifies `HMAC-SHA256(HMAC_SECRET, "{METHOD}\n{PATH_AND_QUERY}\n{TS}\n{NONCE}\n{SHA256_HEX(BODY)}")`.
    pub fn verify_hmac(
        &self,
        method: &str,
        path_and_query: &str,
        ts: &str,
        nonce: &str,
        body: &[u8],
        sig_hex: &str,
    ) -> bool {
        let Ok(sig_bytes) = hex::decode(sig_hex.trim()) else {
            return false;
        };
        let body_hash = hex::encode(Sha256::digest(body));
        let canonical = format!("{method}\n{path_and_query}\n{ts}\n{nonce}\n{body_hash}");
        let Ok(mut mac) = <HmacSha256 as Mac>::new_from_slice(&self.hmac_secret) else {
            return false;
        };
        mac.update(canonical.as_bytes());
        mac.verify_slice(&sig_bytes).is_ok()
    }

    pub fn encrypt_json(&self, plaintext: &[u8], aad: &[u8]) -> Result<EncryptedEnvelope, ()> {
        let cipher = Aes256Gcm::new_from_slice(&self.enc_key).map_err(|_| ())?;
        let mut nonce_bytes = [0u8; 12];
        getrandom::getrandom(&mut nonce_bytes).map_err(|_| ())?;
        let nonce = Nonce::from_slice(&nonce_bytes);
        let ciphertext = cipher
            .encrypt(nonce, Payload { msg: plaintext, aad })
            .map_err(|_| ())?;
        Ok(EncryptedEnvelope {
            v: 1,
            n: B64.encode(nonce_bytes),
            d: B64.encode(ciphertext),
        })
    }

    pub fn decrypt_json(&self, env: &EncryptedEnvelope, aad: &[u8]) -> Result<Vec<u8>, ()> {
        if env.v != 1 {
            return Err(());
        }
        let nonce_raw = B64.decode(env.n.trim()).map_err(|_| ())?;
        if nonce_raw.len() != 12 {
            return Err(());
        }
        let ciphertext = B64.decode(env.d.trim()).map_err(|_| ())?;
        let cipher = Aes256Gcm::new_from_slice(&self.enc_key).map_err(|_| ())?;
        cipher
            .decrypt(
                Nonce::from_slice(&nonce_raw),
                Payload {
                    msg: &ciphertext,
                    aad,
                },
            )
            .map_err(|_| ())
    }
}

pub fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub fn is_fresh_timestamp(ts_str: &str) -> bool {
    let Ok(ts) = ts_str.trim().parse::<i64>() else {
        return false;
    };
    (now_unix() - ts).abs() <= MAX_SKEW_SECS
}

/// In-memory nonce cache preventing request replay within the timestamp window.
pub struct ReplayGuard {
    seen: Mutex<HashMap<String, Instant>>,
}

impl ReplayGuard {
    pub fn new() -> Self {
        Self {
            seen: Mutex::new(HashMap::new()),
        }
    }

    /// Returns `true` if the nonce is valid and has never been seen before.
    pub fn check_and_record(&self, nonce: &str) -> bool {
        if nonce.len() < 16 || nonce.len() > 128 {
            return false;
        }
        let now = Instant::now();
        let Ok(mut map) = self.seen.lock() else {
            return false;
        };
        if map.len() > MAX_NONCES / 2 {
            map.retain(|_, t| now.duration_since(*t).as_secs() < NONCE_TTL_SECS);
        }
        if map.len() >= MAX_NONCES {
            return false;
        }
        if map.contains_key(nonce) {
            return false;
        }
        map.insert(nonce.to_string(), now);
        true
    }
}

/// Simple per-IP fixed-window rate limiter.
pub struct RateLimiter {
    limit_per_min: u32,
    buckets: Mutex<HashMap<String, (Instant, u32)>>,
}

impl RateLimiter {
    pub fn new(limit_per_min: u32) -> Self {
        Self {
            limit_per_min,
            buckets: Mutex::new(HashMap::new()),
        }
    }

    pub fn allow(&self, ip: &str) -> bool {
        let now = Instant::now();
        let Ok(mut map) = self.buckets.lock() else {
            return false;
        };
        if map.len() > 4096 {
            map.retain(|_, (start, _)| now.duration_since(*start).as_secs() < 60);
        }
        let entry = map.entry(ip.to_string()).or_insert((now, 0));
        if now.duration_since(entry.0).as_secs() >= 60 {
            *entry = (now, 1);
            true
        } else if entry.1 < self.limit_per_min {
            entry.1 += 1;
            true
        } else {
            false
        }
    }
}

/// Automatic stealth IP penalty box: after `MAX_STRIKES` auth/origin/SSRF
/// violations within 5 minutes, the IP is silently banned for 15 minutes.
pub struct BanGuard {
    strikes: Mutex<HashMap<String, (Instant, u32, Option<Instant>)>>,
}

impl BanGuard {
    const WINDOW_SECS: u64 = 300;
    const BAN_SECS: u64 = 900;
    const MAX_STRIKES: u32 = 8;

    pub fn new() -> Self {
        Self {
            strikes: Mutex::new(HashMap::new()),
        }
    }

    pub fn is_banned(&self, ip: &str) -> bool {
        let Ok(map) = self.strikes.lock() else {
            return false;
        };
        if let Some((_, _, Some(until))) = map.get(ip) {
            return Instant::now() < *until;
        }
        false
    }

    pub fn record_strike(&self, ip: &str, weight: u32) {
        let now = Instant::now();
        let Ok(mut map) = self.strikes.lock() else {
            return;
        };
        if map.len() > 4096 {
            map.retain(|_, (start, _, until)| {
                until.map(|u| now < u).unwrap_or(false)
                    || now.duration_since(*start).as_secs() < Self::WINDOW_SECS
            });
        }
        let entry = map.entry(ip.to_string()).or_insert((now, 0, None));
        if now.duration_since(entry.0).as_secs() >= Self::WINDOW_SECS {
            entry.0 = now;
            entry.1 = weight;
        } else {
            entry.1 = entry.1.saturating_add(weight);
        }
        if entry.1 >= Self::MAX_STRIKES {
            entry.2 = Some(now + std::time::Duration::from_secs(Self::BAN_SECS));
        }
    }
}
