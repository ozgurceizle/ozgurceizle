//! Kullanıcının kendi IPTV listeleri: M3U (adres ya da yapıştırılan metin) ve
//! Xtream Codes girişi; XMLTV yayın rehberi.
//!
//! Uygulama kanal dağıtmaz: listeyi ve giriş bilgilerini kullanıcı getirir,
//! bilgiler yalnızca bu cihazda kalır. Akışlar her zaman yerel vekilden geçer.

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use futures::stream::{self, StreamExt};
use md5::{Digest, Md5};
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::Mutex;

use crate::live::LiveChannel;
use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;
use crate::util::{write_atomic, KeyLocks};

/// En büyük M3U listesi (indirilen bayt).
const MAX_M3U_BYTES: usize = 40 * 1024 * 1024;
/// En büyük XMLTV dosyası: indirilen ve (gzip ise) açılmış hali.
const MAX_EPG_DOWNLOAD: usize = 80 * 1024 * 1024;
const MAX_EPG_TEXT: u64 = 400 * 1024 * 1024;
const LIST_TTL: Duration = Duration::from_secs(60 * 60);
const EPG_TTL: Duration = Duration::from_secs(24 * 60 * 60);
const FETCH_TIMEOUT: Duration = Duration::from_secs(60);
/// Rehberde tutulan pencere: şu andan 3 saat öncesi ile 36 saat sonrası.
const EPG_KEEP_BEFORE: i64 = 3 * 3600;
const EPG_KEEP_AFTER: i64 = 36 * 3600;
/// Bir kanal için sayfaya gönderilen en fazla program (şimdi + sonrakiler).
const EPG_PER_CHANNEL: usize = 6;

/* ------------------------------------------------------------------ M3U */

/// One `#EXTINF` entry with everything the player and the guide need.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct M3uEntry {
    pub title: String,
    pub tvg_id: String,
    pub tvg_name: String,
    pub tvg_logo: String,
    pub group: String,
    pub chno: Option<u32>,
    pub catchup: String,
    pub catchup_source: String,
    pub catchup_days: Option<u32>,
    pub url: String,
    pub referer: String,
    pub user_agent: String,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct M3uPlaylist {
    /// `url-tvg` / `x-tvg-url` in the `#EXTM3U` header (first address).
    pub epg_url: String,
    pub entries: Vec<M3uEntry>,
}

/// `key="value"` (or `key='value'`, or `key=value`) pairs; keys lowercased.
pub fn attributes(s: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        // Key: up to '=' or whitespace.
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let key_start = i;
        while i < bytes.len() && bytes[i] != b'=' && !bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let key = &s[key_start..i];
        if i >= bytes.len() || bytes[i] != b'=' {
            i += 1;
            continue;
        }
        i += 1;
        let value = if i < bytes.len() && (bytes[i] == b'"' || bytes[i] == b'\'') {
            let quote = bytes[i];
            i += 1;
            let start = i;
            while i < bytes.len() && bytes[i] != quote {
                i += 1;
            }
            let v = &s[start..i.min(bytes.len())];
            i += 1;
            v
        } else {
            let start = i;
            while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            &s[start..i]
        };
        if !key.is_empty() {
            out.insert(key.to_ascii_lowercase(), value.to_string());
        }
    }
    out
}

/// Splits `-1 tvg-id="a,b" group-title="X",Kanal, adı` at the first comma
/// outside quotes: (attributes part, title).
fn split_extinf(rest: &str) -> (&str, &str) {
    let mut quote: Option<char> = None;
    for (i, ch) in rest.char_indices() {
        match (quote, ch) {
            (Some(q), c) if c == q => quote = None,
            (None, '"') | (None, '\'') => quote = Some(ch),
            (None, ',') => return (&rest[..i], rest[i + 1..].trim()),
            _ => {}
        }
    }
    (rest, "")
}

fn first_address(list: &str) -> String {
    list.split([',', ' '])
        .map(str::trim)
        .find(|s| !s.is_empty())
        .unwrap_or("")
        .to_string()
}

/// Parses an extended M3U playlist. Handles `#EXTINF` attributes, `#EXTGRP`,
/// `#EXTVLCOPT:http-user-agent / http-referrer`, Kodi-style `url|User-Agent=..`
/// and the `url-tvg` header.
pub fn parse_m3u(text: &str) -> M3uPlaylist {
    let mut list = M3uPlaylist::default();
    let mut pending: Option<M3uEntry> = None;
    let mut referer = String::new();
    let mut user_agent = String::new();
    let mut extgrp = String::new();
    for line in text.lines().map(str::trim) {
        if line.is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix("#EXTM3U") {
            let attrs = attributes(rest);
            for key in ["url-tvg", "x-tvg-url", "tvg-url"] {
                if let Some(v) = attrs.get(key).filter(|v| !v.trim().is_empty()) {
                    if list.epg_url.is_empty() {
                        list.epg_url = first_address(v);
                    }
                }
            }
        } else if let Some(rest) = line.strip_prefix("#EXTINF:") {
            referer.clear();
            user_agent.clear();
            extgrp.clear();
            let (head, title) = split_extinf(rest);
            let attrs = attributes(head);
            let get = |k: &str| {
                attrs
                    .get(k)
                    .map(|v| v.trim().to_string())
                    .unwrap_or_default()
            };
            pending = Some(M3uEntry {
                title: title.to_string(),
                tvg_id: get("tvg-id"),
                tvg_name: get("tvg-name"),
                tvg_logo: get("tvg-logo"),
                group: get("group-title"),
                chno: get("tvg-chno")
                    .parse()
                    .ok()
                    .or_else(|| get("channel-number").parse().ok()),
                catchup: {
                    let c = get("catchup");
                    if c.is_empty() {
                        get("catchup-type")
                    } else {
                        c
                    }
                },
                catchup_source: get("catchup-source"),
                catchup_days: get("catchup-days")
                    .parse()
                    .ok()
                    .or_else(|| get("tvg-rec").parse().ok()),
                ..Default::default()
            });
        } else if let Some(v) = line.strip_prefix("#EXTVLCOPT:") {
            if let Some((key, value)) = v.split_once('=') {
                match key.trim().to_ascii_lowercase().as_str() {
                    "http-referrer" | "http-referer" => referer = value.trim().to_string(),
                    "http-user-agent" => user_agent = value.trim().to_string(),
                    _ => {}
                }
            }
        } else if let Some(v) = line.strip_prefix("#EXTGRP:") {
            extgrp = v.trim().to_string();
        } else if line.starts_with('#') {
            continue;
        } else if let Some(mut entry) = pending.take() {
            let (url, extra) = line.split_once('|').unwrap_or((line, ""));
            for pair in extra.split('&').filter(|p| !p.is_empty()) {
                if let Some((k, v)) = pair.split_once('=') {
                    let v = urlencoding::decode(v)
                        .map(|c| c.into_owned())
                        .unwrap_or_else(|_| v.to_string());
                    match k.to_ascii_lowercase().as_str() {
                        "user-agent" if user_agent.is_empty() => user_agent = v,
                        "referer" | "referrer" if referer.is_empty() => referer = v,
                        _ => {}
                    }
                }
            }
            entry.url = url.trim().to_string();
            entry.referer = std::mem::take(&mut referer);
            entry.user_agent = std::mem::take(&mut user_agent);
            if entry.group.is_empty() {
                entry.group = std::mem::take(&mut extgrp);
            }
            if entry.title.is_empty() {
                entry.title = entry.tvg_name.clone();
            }
            if entry.url.starts_with("http://") || entry.url.starts_with("https://") {
                list.entries.push(entry);
            }
        }
    }
    list
}

/// User list entries as app channels. `id` is stable across refreshes
/// (tvg-id, else name + group) so favourites survive; duplicates get `#n`.
pub fn to_channels(entries: Vec<M3uEntry>) -> Vec<LiveChannel> {
    let mut seen: HashMap<String, u32> = HashMap::new();
    entries
        .into_iter()
        .map(|e| {
            let name = if e.title.is_empty() {
                "Adsız kanal".to_string()
            } else {
                e.title.clone()
            };
            let group = if e.group.is_empty() {
                "Diğer".to_string()
            } else {
                e.group.clone()
            };
            let base = if e.tvg_id.is_empty() {
                format!("{name}|{group}")
            } else {
                e.tvg_id.clone()
            };
            let n = seen.entry(base.clone()).or_insert(0);
            *n += 1;
            let id = if *n == 1 { base } else { format!("{base}#{n}") };
            LiveChannel {
                id,
                name,
                logo: e.tvg_logo,
                group,
                quality: String::new(),
                url: e.url,
                referer: e.referer,
                user_agent: e.user_agent,
                is_part_time: false,
                is_geo_blocked: false,
                tvg_id: e.tvg_id,
                tvg_name: e.tvg_name,
                chno: e.chno,
                has_catchup: !e.catchup.is_empty() || e.catchup_days.is_some_and(|d| d > 0),
            }
        })
        .collect()
}

/* --------------------------------------------------------------- kaynak */

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum IptvSource {
    M3u {
        #[serde(default)]
        url: Option<String>,
        #[serde(default)]
        text: Option<String>,
    },
    Xtream {
        server: String,
        username: String,
        password: String,
    },
}

impl IptvSource {
    fn cache_key(&self) -> String {
        match self {
            IptvSource::M3u { url, text } => {
                format!(
                    "m3u\n{}\n{}",
                    url.as_deref().unwrap_or(""),
                    hash_hex(text.as_deref().unwrap_or("").as_bytes())
                )
            }
            IptvSource::Xtream {
                server,
                username,
                password,
            } => format!("xt\n{server}\n{username}\n{password}"),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XtreamAccount {
    /// Unix seconds; None = unlimited / unknown.
    pub expires_at: Option<i64>,
    pub max_connections: Option<u32>,
    pub active_connections: Option<u32>,
    pub status: String,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IptvList {
    pub channels: Vec<LiveChannel>,
    /// XMLTV address from the list (`url-tvg`) or Xtream's `xmltv.php`.
    pub epg_url: String,
    pub account: Option<XtreamAccount>,
    /// Films and series found in an M3U list (sent by `iptv_vod`, not here).
    #[serde(skip)]
    pub vod: Vec<IptvVodItem>,
}

/// Bellekte aynı anda tutulan liste sayısı: her biri on binlerce kanal olabilir.
const LISTS_MAX: usize = 4;

/// Bir saatlik bellek önbelleği. Aynı listeyi aynı anda isteyenler (kanallar ve
/// filmler birlikte açılır) tek indirmeyi paylaşır.
struct ListCache<T> {
    kept: Mutex<HashMap<String, (Instant, Arc<T>)>>,
    loading: KeyLocks,
}

impl<T> Default for ListCache<T> {
    fn default() -> Self {
        Self {
            kept: Mutex::default(),
            loading: KeyLocks::default(),
        }
    }
}

impl<T> ListCache<T> {
    async fn get(
        &self,
        key: &str,
        force_refresh: bool,
        load: impl std::future::Future<Output = Result<T, String>>,
    ) -> Result<Arc<T>, String> {
        let asked = Instant::now();
        let loading = self.loading.get(key);
        let _turn = loading.lock().await;
        if let Some((at, list)) = self.kept.lock().await.get(key) {
            // Yenileme istendiyse yalnız beklerken inen liste sayılır.
            if at.elapsed() < LIST_TTL && (!force_refresh || *at >= asked) {
                return Ok(Arc::clone(list));
            }
        }
        let list = Arc::new(load.await?);
        let mut kept = self.kept.lock().await;
        kept.retain(|k, (at, _)| k != key && at.elapsed() < LIST_TTL);
        while kept.len() >= LISTS_MAX {
            let Some(oldest) = kept.iter().min_by_key(|e| e.1 .0).map(|e| e.0.clone()) else {
                break;
            };
            kept.remove(&oldest);
        }
        kept.insert(key.to_string(), (Instant::now(), Arc::clone(&list)));
        Ok(list)
    }
}

static LISTS: Lazy<ListCache<IptvList>> = Lazy::new(ListCache::default);

/// Büyük listeyi ayrıştırmak yüzlerce ms sürer; video aktaran iş parçacıkları beklemesin.
async fn in_background<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())
}

/// Channels of a list; its films and series are answered by [`vod`].
pub async fn load(source: IptvSource, force_refresh: bool) -> Result<IptvList, String> {
    let list = load_shared(source, force_refresh).await?;
    Ok(IptvList {
        channels: list.channels.clone(),
        epg_url: list.epg_url.clone(),
        account: list.account.clone(),
        vod: Vec::new(),
    })
}

async fn load_shared(source: IptvSource, force_refresh: bool) -> Result<Arc<IptvList>, String> {
    let key = source.cache_key();
    LISTS.get(&key, force_refresh, load_list(source)).await
}

async fn load_list(source: IptvSource) -> Result<IptvList, String> {
    match &source {
        IptvSource::M3u { url, text } => {
            let body = match (
                url.as_deref().map(str::trim).filter(|u| !u.is_empty()),
                text,
            ) {
                (Some(u), _) => fetch_limited(u, MAX_M3U_BYTES).await?,
                (None, Some(t)) if !t.trim().is_empty() => t.clone().into_bytes(),
                _ => return Err("liste adresi ya da metni boş".into()),
            };
            in_background(move || m3u_list(&String::from_utf8_lossy(&body))).await?
        }
        IptvSource::Xtream {
            server,
            username,
            password,
        } => xtream_load(server, username, password).await,
    }
}

fn m3u_list(body: &str) -> Result<IptvList, String> {
    if !body.trim_start().starts_with("#EXTM3U") && !body.contains("#EXTINF") {
        return Err("bu bir M3U listesi değil".into());
    }
    let parsed = parse_m3u(body);
    if parsed.entries.is_empty() {
        return Err("listede kanal bulunamadı".into());
    }
    let (vod, live): (Vec<M3uEntry>, Vec<M3uEntry>) =
        parsed.entries.into_iter().partition(is_vod_entry);
    Ok(IptvList {
        channels: to_channels(live),
        epg_url: parsed.epg_url,
        account: None,
        vod: m3u_vod_items(vod),
    })
}

fn check_http_url(raw: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(raw.trim()).map_err(|_| "geçersiz adres".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("adres http:// ya da https:// ile başlamalı".into());
    }
    Ok(url)
}

/// GET with a byte limit (big lists are cut off instead of filling memory).
async fn fetch_limited(raw: &str, limit: usize) -> Result<Vec<u8>, String> {
    let url = check_http_url(raw)?;
    // Sayfa istemcisi 7 sn sessizlikte keser; büyük listeyi hazırlayan panel
    // ilk baytı daha geç yollayabilir.
    // Adreste kullanıcının şifresi var: hata iletisine geçmesin.
    let failed = |e: reqwest::Error| format!("indirilemedi: {}", e.without_url());
    let mut resp = net::stream_client()
        .get(url)
        .timeout(FETCH_TIMEOUT)
        .send()
        .await
        .map_err(failed)?;
    if !resp.status().is_success() {
        return Err(format!("indirilemedi: HTTP {}", resp.status()));
    }
    if resp.content_length().is_some_and(|n| n as usize > limit) {
        return Err(format!(
            "dosya çok büyük (en fazla {} MB)",
            limit / (1024 * 1024)
        ));
    }
    let mut out = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(failed)? {
        out.extend_from_slice(&chunk);
        if out.len() > limit {
            return Err(format!(
                "dosya çok büyük (en fazla {} MB)",
                limit / (1024 * 1024)
            ));
        }
    }
    Ok(out)
}

/* --------------------------------------------------------------- Xtream */

/// `http://host:port` without a trailing slash; adds `http://` when missing.
pub fn xtream_base(server: &str) -> Result<String, String> {
    let s = server.trim().trim_end_matches('/');
    let with_scheme = if s.contains("://") {
        s.to_string()
    } else {
        format!("http://{s}")
    };
    let url = check_http_url(&with_scheme)?;
    if url.host_str().is_none() {
        return Err("sunucu adresi eksik".into());
    }
    Ok(with_scheme
        .trim_end_matches('/')
        .trim_end_matches("/player_api.php")
        .to_string())
}

fn value_str(v: &Value) -> String {
    match v {
        Value::String(s) => s.trim().to_string(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

fn value_u32(v: &Value) -> Option<u32> {
    value_str(v).parse().ok()
}

pub fn xtream_stream_url(base: &str, username: &str, password: &str, stream_id: &str) -> String {
    let enc = |s: &str| urlencoding::encode(s).into_owned();
    format!(
        "{base}/live/{}/{}/{}.m3u8",
        enc(username),
        enc(password),
        enc(stream_id)
    )
}

/// Channels from `get_live_categories` + `get_live_streams` (JSON values may be
/// numbers or strings depending on the panel).
pub fn xtream_channels(
    base: &str,
    username: &str,
    password: &str,
    categories: &Value,
    streams: &Value,
) -> Vec<LiveChannel> {
    let names: HashMap<String, String> = categories
        .as_array()
        .map(|a| {
            a.iter()
                .map(|c| (value_str(&c["category_id"]), value_str(&c["category_name"])))
                .collect()
        })
        .unwrap_or_default();
    let mut out = Vec::new();
    for s in streams.as_array().map(Vec::as_slice).unwrap_or(&[]) {
        let stream_id = value_str(&s["stream_id"]);
        if stream_id.is_empty() {
            continue;
        }
        let name = value_str(&s["name"]);
        let group = names
            .get(&value_str(&s["category_id"]))
            .cloned()
            .filter(|g| !g.is_empty())
            .unwrap_or_else(|| "Diğer".into());
        let tvg_id = value_str(&s["epg_channel_id"]);
        out.push(LiveChannel {
            id: format!("xt{stream_id}"),
            name: if name.is_empty() {
                format!("Kanal {stream_id}")
            } else {
                name.clone()
            },
            logo: value_str(&s["stream_icon"]),
            group,
            quality: String::new(),
            url: xtream_stream_url(base, username, password, &stream_id),
            referer: String::new(),
            user_agent: String::new(),
            is_part_time: false,
            is_geo_blocked: false,
            tvg_id,
            tvg_name: name,
            chno: value_u32(&s["num"]),
            has_catchup: value_u32(&s["tv_archive"]).is_some_and(|n| n > 0),
        });
    }
    out
}

pub fn xtream_account(info: &Value) -> Result<XtreamAccount, String> {
    let user = &info["user_info"];
    if value_u32(&user["auth"]) != Some(1) {
        return Err("giriş yapılamadı: kullanıcı adı ya da şifre yanlış".into());
    }
    let status = value_str(&user["status"]);
    Ok(XtreamAccount {
        expires_at: value_str(&user["exp_date"])
            .parse::<i64>()
            .ok()
            .filter(|t| *t > 0),
        max_connections: value_u32(&user["max_connections"]),
        active_connections: value_u32(&user["active_cons"]),
        status,
    })
}

async fn get_json(url: &str) -> Result<Value, String> {
    let bytes = fetch_limited(url, MAX_M3U_BYTES).await?;
    in_background(move || serde_json::from_slice(&bytes))
        .await?
        .map_err(|_| "sunucu beklenen yanıtı vermedi (Xtream Codes değil mi?)".to_string())
}

async fn xtream_load(server: &str, username: &str, password: &str) -> Result<IptvList, String> {
    let base = xtream_base(server)?;
    if username.trim().is_empty() || password.is_empty() {
        return Err("kullanıcı adı ve şifre gerekli".into());
    }
    let user = urlencoding::encode(username.trim()).into_owned();
    let pass = urlencoding::encode(password).into_owned();
    let api = format!("{base}/player_api.php?username={user}&password={pass}");
    let account = xtream_account(&get_json(&api).await?)?;
    let (cat_url, stream_url) = (
        format!("{api}&action=get_live_categories"),
        format!("{api}&action=get_live_streams"),
    );
    let (categories, streams) = tokio::try_join!(get_json(&cat_url), get_json(&stream_url))?;
    let (panel, name, secret) = (
        base.clone(),
        username.trim().to_string(),
        password.to_string(),
    );
    let channels =
        in_background(move || xtream_channels(&panel, &name, &secret, &categories, &streams))
            .await?;
    if channels.is_empty() {
        return Err("hesapta canlı kanal yok".into());
    }
    Ok(IptvList {
        channels,
        epg_url: format!("{base}/xmltv.php?username={user}&password={pass}"),
        account: Some(account),
        vod: Vec::new(),
    })
}

fn extract_year(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    if bytes.len() < 4 {
        return None;
    }
    for i in 0..=bytes.len() - 4 {
        let slice = &bytes[i..i + 4];
        if slice.iter().all(|b| b.is_ascii_digit())
            && (slice.starts_with(b"19") || slice.starts_with(b"20"))
        {
            return std::str::from_utf8(slice).ok().map(str::to_string);
        }
    }
    None
}

fn clean_rating(v: &Value) -> Option<String> {
    let s = value_str(v);
    if s.is_empty() || s == "0" || s == "0.0" || s.eq_ignore_ascii_case("n/a") {
        None
    } else {
        Some(s)
    }
}

/// Converts Xtream `get_vod_streams` and `get_series` JSON arrays into catalog
/// `MediaItem`s.
pub fn xtream_vod_items(
    base: &str,
    username: &str,
    password: &str,
    vods: &Value,
    series: &Value,
    vod_categories: &Value,
    series_categories: &Value,
) -> Vec<IptvVodItem> {
    let names = |cats: &Value| -> HashMap<String, String> {
        cats.as_array()
            .map(|a| {
                a.iter()
                    .map(|c| (value_str(&c["category_id"]), value_str(&c["category_name"])))
                    .collect()
            })
            .unwrap_or_default()
    };
    let (vod_names, series_names) = (names(vod_categories), names(series_categories));
    let group_of = |names: &HashMap<String, String>, v: &Value| {
        names
            .get(&value_str(&v["category_id"]))
            .cloned()
            .filter(|g| !g.is_empty())
            .unwrap_or_else(|| "Diğer".into())
    };
    let enc_user = urlencoding::encode(username).into_owned();
    let enc_pass = urlencoding::encode(password).into_owned();
    let mut out = Vec::new();

    for v in vods.as_array().map(Vec::as_slice).unwrap_or(&[]) {
        let stream_id = value_str(&v["stream_id"]);
        let title = value_str(&v["name"]);
        if stream_id.is_empty() || title.is_empty() {
            continue;
        }
        let ext = {
            let e = value_str(&v["container_extension"]);
            if e.is_empty() {
                "mp4".to_string()
            } else {
                e.trim_start_matches('.').to_string()
            }
        };
        let url = format!(
            "{base}/movie/{enc_user}/{enc_pass}/{}.{}",
            urlencoding::encode(&stream_id),
            urlencoding::encode(&ext)
        );
        let year = extract_year(&value_str(&v["year"]))
            .or_else(|| extract_year(&value_str(&v["releaseDate"])))
            .or_else(|| extract_year(&title));
        let rating = clean_rating(&v["rating"]).or_else(|| clean_rating(&v["rating_5based"]));
        let plot = value_str(&v["plot"]);
        let group = group_of(&vod_names, v);
        out.push(IptvVodItem {
            group,
            item: MediaItem {
                title,
                original_title: None,
                url,
                poster: value_str(&v["stream_icon"]),
                year,
                rating,
                description: (!plot.is_empty()).then_some(plot),
                media_type: MediaType::Movie,
                provider_id: "xtream".to_string(),
                provider_name: "IPTV (Xtream)".to_string(),
                episodes: Vec::new(),
                alternate_matches: Vec::new(),
                tmdb_id: None,
            },
        });
    }

    for s in series.as_array().map(Vec::as_slice).unwrap_or(&[]) {
        let series_id = value_str(&s["series_id"]);
        let title = value_str(&s["name"]);
        if series_id.is_empty() || title.is_empty() {
            continue;
        }
        let url = format!(
            "{base}/player_api.php?username={enc_user}&password={enc_pass}&action=get_series_info&series_id={}",
            urlencoding::encode(&series_id)
        );
        let year = extract_year(&value_str(&s["releaseDate"]))
            .or_else(|| extract_year(&value_str(&s["year"])))
            .or_else(|| extract_year(&title));
        let rating = clean_rating(&s["rating"]).or_else(|| clean_rating(&s["rating_5based"]));
        let plot = value_str(&s["plot"]);
        let group = group_of(&series_names, s);
        out.push(IptvVodItem {
            group,
            item: MediaItem {
                title,
                original_title: None,
                url,
                poster: value_str(&s["cover"]),
                year,
                rating,
                description: (!plot.is_empty()).then_some(plot),
                media_type: MediaType::Series,
                provider_id: "xtream".to_string(),
                provider_name: "IPTV (Xtream)".to_string(),
                episodes: Vec::new(),
                alternate_matches: Vec::new(),
                tmdb_id: None,
            },
        });
    }

    out
}

static XTREAM_VOD: Lazy<ListCache<Vec<IptvVodItem>>> = Lazy::new(ListCache::default);

/// Fetches VOD movies (`get_vod_streams`) and series (`get_series`) with their
/// categories from an Xtream Codes server.
pub async fn xtream_vod(
    server: &str,
    username: &str,
    password: &str,
) -> Result<Vec<IptvVodItem>, String> {
    let base = xtream_base(server)?;
    let user_trimmed = username.trim();
    if user_trimmed.is_empty() || password.is_empty() {
        return Err("kullanıcı adı ve şifre gerekli".into());
    }
    let enc_user = urlencoding::encode(user_trimmed).into_owned();
    let enc_pass = urlencoding::encode(password).into_owned();
    let api = format!("{base}/player_api.php?username={enc_user}&password={enc_pass}");
    let get = |action: &str| get_json_or_empty(format!("{api}&action={action}"));
    let vod_url = format!("{api}&action=get_vod_streams");
    let series_url = format!("{api}&action=get_series");
    let (vod_res, series_res, vod_cats, series_cats) = tokio::join!(
        get_json(&vod_url),
        get_json(&series_url),
        get("get_vod_categories"),
        get("get_series_categories"),
    );
    if let (Err(e), Err(_)) = (&vod_res, &series_res) {
        return Err(e.clone());
    }
    let vods = vod_res.unwrap_or(Value::Array(Vec::new()));
    let series = series_res.unwrap_or(Value::Array(Vec::new()));
    let (name, secret) = (user_trimmed.to_string(), password.to_string());
    in_background(move || {
        xtream_vod_items(
            &base,
            &name,
            &secret,
            &vods,
            &series,
            &vod_cats,
            &series_cats,
        )
    })
    .await
}

async fn get_json_or_empty(url: String) -> Value {
    get_json(&url).await.unwrap_or(Value::Array(Vec::new()))
}

/* ------------------------------------------------------- film ve diziler */

/// A film or series from the user's IPTV list, with the list's category.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IptvVodItem {
    #[serde(flatten)]
    pub item: MediaItem,
    pub group: String,
}

/// Provider ids of IPTV catalog items: `xtream` (Xtream VOD) and `iptv` (M3U).
pub fn is_iptv_provider(id: &str) -> bool {
    id == "xtream" || id == "iptv"
}

/// Films and series of a list: M3U entries come from the cached list, Xtream
/// from `get_vod_streams` / `get_series` (cached for an hour).
pub async fn vod(source: IptvSource, force_refresh: bool) -> Result<Vec<IptvVodItem>, String> {
    match &source {
        IptvSource::M3u { .. } => Ok(load_shared(source, force_refresh).await?.vod.clone()),
        IptvSource::Xtream {
            server,
            username,
            password,
        } => {
            let fetch = xtream_vod(server, username, password);
            let items = XTREAM_VOD
                .get(&source.cache_key(), force_refresh, fetch)
                .await?;
            Ok(items.to_vec())
        }
    }
}

const VIDEO_EXTS: [&str; 10] = [
    "mp4", "mkv", "avi", "mov", "m4v", "webm", "mpg", "mpeg", "wmv", "flv",
];

/// A file, not a channel: Xtream-style `/movie/` and `/series/` paths or a
/// video file extension. Group names alone are not trusted (live lists use
/// "Film" for film channels too).
pub fn is_vod_entry(e: &M3uEntry) -> bool {
    let Ok(url) = reqwest::Url::parse(&e.url) else {
        return false;
    };
    let path = url.path().to_ascii_lowercase();
    if path.contains("/movie/") || path.contains("/series/") {
        return true;
    }
    path.rsplit_once('.')
        .is_some_and(|(_, ext)| VIDEO_EXTS.contains(&ext))
}

static EPISODE_RE: Lazy<regex::Regex> = Lazy::new(|| {
    regex::Regex::new(r"(?i)^(.*?)[\s._\-:|]*\bS(\d{1,2})\s*[._\-]?\s*E(\d{1,4})\b")
        .expect("valid regex")
});
static EPISODE_TR_RE: Lazy<regex::Regex> = Lazy::new(|| {
    regex::Regex::new(
        r"(?i)^(.*?)[\s._\-:|]*(\d{1,2})\s*\.?\s*sezon\s*(\d{1,4})\s*\.?\s*b(?:ö|o)l(?:ü|u)m",
    )
    .expect("valid regex")
});

/// "Lost S01 E02" / "Lost - 1. Sezon 2. Bölüm" → ("Lost", 1, 2).
pub fn episode_of(title: &str) -> Option<(String, u32, u32)> {
    let caps = EPISODE_RE
        .captures(title)
        .or_else(|| EPISODE_TR_RE.captures(title))?;
    let name = caps[1]
        .trim()
        .trim_end_matches(['-', '|', ':', '.', '_'])
        .trim()
        .to_string();
    if name.is_empty() {
        return None;
    }
    Some((name, caps[2].parse().ok()?, caps[3].parse().ok()?))
}

fn series_key(name: &str) -> String {
    name.to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// M3U film/series entries as catalog items. Episodes are grouped under one
/// series per name; its url is `iptv-series:<name>`, which the page resolves
/// from the loaded lists (episodes are not kept in history).
pub fn m3u_vod_items(entries: Vec<M3uEntry>) -> Vec<IptvVodItem> {
    let mut out: Vec<IptvVodItem> = Vec::new();
    let mut series_at: HashMap<String, usize> = HashMap::new();
    for e in entries {
        let title = if e.title.is_empty() {
            e.tvg_name.clone()
        } else {
            e.title.clone()
        };
        if title.is_empty() {
            continue;
        }
        let group = if e.group.is_empty() {
            "Diğer".to_string()
        } else {
            e.group.clone()
        };
        if let Some((name, season, episode)) = episode_of(&title) {
            let key = series_key(&name);
            let at = *series_at.entry(key.clone()).or_insert_with(|| {
                out.push(IptvVodItem {
                    group: group.clone(),
                    item: MediaItem {
                        title: name.clone(),
                        url: format!("iptv-series:{key}"),
                        poster: e.tvg_logo.clone(),
                        year: extract_year(&name),
                        media_type: MediaType::Series,
                        provider_id: "iptv".into(),
                        provider_name: "IPTV".into(),
                        ..Default::default()
                    },
                });
                out.len() - 1
            });
            let item = &mut out[at].item;
            if item.poster.is_empty() {
                item.poster = e.tvg_logo.clone();
            }
            item.episodes.push(EpisodeItem {
                title: format!("{season}. Sezon {episode}. Bölüm"),
                url: e.url,
                season,
                episode,
            });
        } else {
            out.push(IptvVodItem {
                group,
                item: MediaItem {
                    year: extract_year(&title),
                    title,
                    url: e.url,
                    poster: e.tvg_logo,
                    media_type: MediaType::Movie,
                    provider_id: "iptv".into(),
                    provider_name: "IPTV".into(),
                    ..Default::default()
                },
            });
        }
    }
    for v in &mut out {
        v.item.episodes.sort_by_key(|ep| (ep.season, ep.episode));
        v.item
            .episodes
            .dedup_by(|a, b| a.season == b.season && a.episode == b.episode);
    }
    out
}

/// Episodes of an Xtream series from `get_series_info` (the item's url).
pub fn xtream_series_episodes(series_info_url: &str, info: &Value) -> Vec<EpisodeItem> {
    let Ok(url) = reqwest::Url::parse(series_info_url) else {
        return Vec::new();
    };
    let query: HashMap<String, String> = url.query_pairs().into_owned().collect();
    let (Some(user), Some(pass)) = (query.get("username"), query.get("password")) else {
        return Vec::new();
    };
    let base = series_info_url
        .split("/player_api.php")
        .next()
        .unwrap_or_default();
    let enc = |s: &str| urlencoding::encode(s).into_owned();
    let mut out = Vec::new();
    let seasons: Vec<&Value> = match &info["episodes"] {
        Value::Object(map) => map.values().collect(),
        Value::Array(list) => list.iter().collect(),
        _ => Vec::new(),
    };
    for season in seasons {
        for ep in season.as_array().map(Vec::as_slice).unwrap_or(&[]) {
            let id = value_str(&ep["id"]);
            if id.is_empty() {
                continue;
            }
            let ext = value_str(&ep["container_extension"]);
            let ext = if ext.is_empty() {
                "mp4".to_string()
            } else {
                ext
            };
            let season_no = value_u32(&ep["season"]).unwrap_or(1);
            let episode_no = value_u32(&ep["episode_num"]).unwrap_or(0);
            let raw_title = value_str(&ep["title"]);
            out.push(EpisodeItem {
                title: if raw_title.is_empty() {
                    format!("{season_no}. Sezon {episode_no}. Bölüm")
                } else {
                    raw_title
                },
                url: format!(
                    "{base}/series/{}/{}/{}.{}",
                    enc(user),
                    enc(pass),
                    enc(&id),
                    enc(ext.trim_start_matches('.'))
                ),
                season: season_no,
                episode: episode_no,
            });
        }
    }
    out.sort_by_key(|ep| (ep.season, ep.episode));
    out
}

/// Details for an IPTV catalog item: Xtream series fetch their episodes, the
/// rest are complete already (M3U series are resolved on the page).
pub async fn vod_details(mut item: MediaItem) -> Result<MediaItem, String> {
    if item.provider_id == "xtream" && item.media_type == MediaType::Series {
        let info = get_json(&item.url).await?;
        item.episodes = xtream_series_episodes(&item.url, &info);
        let plot = value_str(&info["info"]["plot"]);
        if item.description.as_deref().unwrap_or("").is_empty() && !plot.is_empty() {
            item.description = Some(plot);
        }
    }
    Ok(item)
}

/// A film or episode file as a player stream.
pub fn vod_stream(url: &str) -> Option<StreamResult> {
    let parsed = reqwest::Url::parse(url).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let is_hls = parsed.path().to_ascii_lowercase().ends_with(".m3u8");
    let quality = parsed
        .path()
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_uppercase())
        .unwrap_or_default();
    Some(StreamResult {
        stream_url: url.to_string(),
        quality: quality.clone(),
        is_hls,
        sources: vec![StreamVariant {
            label: "IPTV".into(),
            stream_url: url.to_string(),
            quality,
            is_hls,
            ..Default::default()
        }],
        ..Default::default()
    })
}

/* ----------------------------------------------------- catch-up / timeshift */

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    (y, m as u32, d as u32)
}

fn unix_to_utc(ts: i64) -> (i64, u32, u32, u32, u32, u32) {
    let days = ts.div_euclid(86_400);
    let secs = ts.rem_euclid(86_400) as u32;
    let (y, mo, d) = civil_from_days(days);
    let h = secs / 3600;
    let mi = (secs % 3600) / 60;
    let s = secs % 60;
    (y, mo, d, h, mi, s)
}

fn expand_catchup_template(
    template: &str,
    start_ts: i64,
    duration_sec: u32,
    now_ts: i64,
) -> String {
    let end_ts = start_ts + duration_sec as i64;
    let offset = (now_ts - start_ts).max(0);
    let (y, mo, d, h, mi, s) = unix_to_utc(start_ts);
    let yyyy = format!("{y:04}");
    let mm = format!("{mo:02}");
    let dd = format!("{d:02}");
    let hh = format!("{h:02}");
    let min = format!("{mi:02}");
    let sec = format!("{s:02}");
    let start_s = start_ts.to_string();
    let end_s = end_ts.to_string();
    let now_s = now_ts.to_string();
    let dur_s = duration_sec.to_string();
    let off_s = offset.to_string();

    template
        .replace("${start}", &start_s)
        .replace("{utc}", &start_s)
        .replace("${end}", &end_s)
        .replace("{utcend}", &end_s)
        .replace("${timestamp}", &now_s)
        .replace("{lutc}", &now_s)
        .replace("${duration}", &dur_s)
        .replace("{duration}", &dur_s)
        .replace("${offset}", &off_s)
        .replace("{offset}", &off_s)
        .replace("${Y}", &yyyy)
        .replace("{Y}", &yyyy)
        .replace("${m}", &mm)
        .replace("{m}", &mm)
        .replace("${d}", &dd)
        .replace("{d}", &dd)
        .replace("${H}", &hh)
        .replace("{H}", &hh)
        .replace("${M}", &min)
        .replace("{M}", &min)
        .replace("${S}", &sec)
        .replace("{S}", &sec)
}

fn append_query_or_suffix(base: &str, suffix: &str) -> String {
    let has_q = base.contains('?');
    if let Some(rest) = suffix.strip_prefix('?') {
        if has_q {
            format!("{base}&{rest}")
        } else {
            format!("{base}?{rest}")
        }
    } else if let Some(rest) = suffix.strip_prefix('&') {
        if has_q {
            format!("{base}&{rest}")
        } else {
            format!("{base}?{rest}")
        }
    } else {
        format!("{base}{suffix}")
    }
}

/// Builds a catch-up / timeshift stream URL for a channel.
/// Supports `default`, `append`, `shift`, `flussonic`, and Xtream `timeshift`.
pub fn build_catchup_url(
    channel_url: &str,
    catchup_mode: Option<&str>,
    catchup_source: Option<&str>,
    start_ts: i64,
    duration_sec: u32,
) -> Result<String, String> {
    build_catchup_url_at(
        channel_url,
        catchup_mode,
        catchup_source,
        start_ts,
        duration_sec,
        now_unix(),
    )
}

fn build_catchup_url_at(
    channel_url: &str,
    catchup_mode: Option<&str>,
    catchup_source: Option<&str>,
    start_ts: i64,
    duration_sec: u32,
    now_ts: i64,
) -> Result<String, String> {
    let base_url = check_http_url(channel_url)?;
    let duration_sec = duration_sec.max(60);
    let source = catchup_source.map(str::trim).unwrap_or("");
    let mode_raw = catchup_mode
        .map(str::trim)
        .unwrap_or("")
        .to_ascii_lowercase();
    let mode = if mode_raw.is_empty() {
        if !source.is_empty() {
            "default"
        } else {
            "shift"
        }
    } else {
        mode_raw.as_str()
    };

    match mode {
        "default" => {
            if source.is_empty() {
                return Err("catchup-source adresi eksik".into());
            }
            let expanded = expand_catchup_template(source, start_ts, duration_sec, now_ts);
            let lower = expanded.to_ascii_lowercase();
            if lower.starts_with("http://") || lower.starts_with("https://") {
                check_http_url(&expanded)?;
                Ok(expanded)
            } else if expanded.starts_with('?') || expanded.starts_with('&') {
                Ok(append_query_or_suffix(base_url.as_str(), &expanded))
            } else {
                base_url
                    .join(&expanded)
                    .map(|u| u.to_string())
                    .map_err(|_| "geçersiz catchup adresi".to_string())
            }
        }
        "append" => {
            if source.is_empty() {
                return Err("catchup-source adresi eksik".into());
            }
            let expanded = expand_catchup_template(source, start_ts, duration_sec, now_ts);
            Ok(append_query_or_suffix(base_url.as_str(), &expanded))
        }
        "shift" => {
            if !source.is_empty() {
                let expanded = expand_catchup_template(source, start_ts, duration_sec, now_ts);
                return Ok(append_query_or_suffix(base_url.as_str(), &expanded));
            }
            let q = format!("?utc={start_ts}&lutc={now_ts}");
            Ok(append_query_or_suffix(base_url.as_str(), &q))
        }
        "flussonic" | "flussonic-hls" | "flussonic-ts" | "fs" => {
            let mut u = base_url;
            let archive = format!("archive-{start_ts}-{duration_sec}.m3u8");
            let path = u.path().to_string();
            let new_path = if path.ends_with('/') {
                format!("{path}{archive}")
            } else if let Some((dir, _)) = path.rsplit_once('/') {
                format!("{dir}/{archive}")
            } else {
                format!("/{archive}")
            };
            u.set_path(&new_path);
            Ok(u.to_string())
        }
        "timeshift" | "xtream" | "xc" => {
            let mut u = base_url;
            let segs: Vec<String> = u
                .path()
                .split('/')
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect();
            let (prefix, user, pass, file) =
                if let Some(live_idx) = segs.iter().position(|s| s == "live") {
                    if segs.len() < live_idx + 4 {
                        return Err("Xtream timeshift için kanal adresi çözümlenemedi".into());
                    }
                    (
                        &segs[..live_idx],
                        &segs[live_idx + 1],
                        &segs[live_idx + 2],
                        &segs[live_idx + 3],
                    )
                } else if segs.len() == 3 {
                    (&segs[..0], &segs[0], &segs[1], &segs[2])
                } else {
                    return Err("Xtream timeshift için kanal adresi çözümlenemedi".into());
                };
            let file_with_ext = if file.contains('.') {
                file.clone()
            } else {
                format!("{file}.m3u8")
            };
            let duration_min = (duration_sec / 60).max(1);
            let (y, mo, d, h, mi, _) = unix_to_utc(start_ts);
            let date_str = format!("{y:04}-{mo:02}-{d:02}:{h:02}-{mi:02}");
            let prefix_part = if prefix.is_empty() {
                String::new()
            } else {
                format!("/{}", prefix.join("/"))
            };
            u.set_path(&format!(
                "{prefix_part}/timeshift/{user}/{pass}/{duration_min}/{date_str}/{file_with_ext}"
            ));
            Ok(u.to_string())
        }
        other => Err(format!("desteklenmeyen catchup modu: {other}")),
    }
}

/* ----------------------------------------------------------- sağlık testi */

const HEALTH_TIMEOUT: Duration = Duration::from_secs(5);
const HEALTH_CONCURRENCY: usize = 16;

/// Accepts either `{ id, url, referer?, userAgent? }` or `(id, url, referer)` / `(id, url)`.
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum ChannelProbe {
    Object {
        id: String,
        url: String,
        #[serde(default)]
        referer: String,
        #[serde(default, alias = "userAgent")]
        user_agent: String,
    },
    Tuple3(String, String, String),
    Tuple2(String, String),
}

impl ChannelProbe {
    pub fn into_parts(self) -> (String, String, String, String) {
        match self {
            ChannelProbe::Object {
                id,
                url,
                referer,
                user_agent,
            } => (id, url, referer, user_agent),
            ChannelProbe::Tuple3(id, url, referer) => (id, url, referer, String::new()),
            ChannelProbe::Tuple2(id, url) => (id, url, String::new(), String::new()),
        }
    }
}

async fn probe_one(url: &str, referer: &str, user_agent: &str) -> bool {
    let Ok(parsed) = check_http_url(url) else {
        return false;
    };
    let build = |method: reqwest::Method| {
        let mut req = net::home_client()
            .request(method, parsed.clone())
            .timeout(HEALTH_TIMEOUT);
        if !referer.trim().is_empty() {
            req = req.header(reqwest::header::REFERER, referer.trim());
        }
        if !user_agent.trim().is_empty() {
            req = req.header(reqwest::header::USER_AGENT, user_agent.trim());
        }
        req
    };

    if let Ok(resp) = build(reqwest::Method::HEAD).send().await {
        if resp.status().is_success() {
            return true;
        }
    }
    if let Ok(resp) = build(reqwest::Method::GET).send().await {
        return resp.status().is_success();
    }
    false
}

/// Probes user IPTV channels with bounded concurrency and a short timeout,
/// returning `id -> is_alive` so the UI can mark dead channels without hiding them.
pub async fn check_channels(
    channels: Vec<(String, String, String, String)>,
) -> HashMap<String, bool> {
    stream::iter(channels)
        .map(|(id, url, referer, user_agent)| async move {
            let ok = probe_one(&url, &referer, &user_agent).await;
            (id, ok)
        })
        .buffer_unordered(HEALTH_CONCURRENCY)
        .collect()
        .await
}

/* ---------------------------------------------------------------- XMLTV */

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Programme {
    /// Unix seconds.
    pub start: i64,
    pub stop: i64,
    pub title: String,
    pub desc: String,
}

#[derive(Debug, Default)]
pub struct Guide {
    /// channel id -> programmes sorted by start.
    pub programmes: HashMap<String, Vec<Programme>>,
    /// lowercased channel id -> channel id.
    pub ids_lower: HashMap<String, String>,
    /// normalised display name -> channel id.
    pub names: HashMap<String, String>,
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// XMLTV time `20261130183000 +0300` (offset optional) -> Unix seconds.
pub fn parse_xmltv_time(s: &str) -> Option<i64> {
    let s = s.trim();
    let digits: String = s.chars().take_while(char::is_ascii_digit).collect();
    if digits.len() < 12 {
        return None;
    }
    let n = |a: usize, b: usize| digits.get(a..b).and_then(|x| x.parse::<i64>().ok());
    let (y, mo, d, h, mi) = (n(0, 4)?, n(4, 6)?, n(6, 8)?, n(8, 10)?, n(10, 12)?);
    let sec = n(12, 14).unwrap_or(0);
    let mut t = days_from_civil(y, mo, d) * 86_400 + h * 3600 + mi * 60 + sec;
    let rest = s[digits.len()..].trim();
    if let Some(sign) = rest.chars().next().filter(|c| *c == '+' || *c == '-') {
        let off: String = rest[1..]
            .chars()
            .filter(char::is_ascii_digit)
            .take(4)
            .collect();
        if off.len() == 4 {
            let oh: i64 = off[..2].parse().ok()?;
            let om: i64 = off[2..].parse().ok()?;
            let total = oh * 3600 + om * 60;
            t -= if sign == '+' { total } else { -total };
        }
    }
    Some(t)
}

fn decode_text(raw: &str) -> String {
    let raw = raw.trim();
    let raw = raw
        .strip_prefix("<![CDATA[")
        .and_then(|r| r.strip_suffix("]]>"))
        .unwrap_or(raw);
    html_escape::decode_html_entities(raw).trim().to_string()
}

/// Text of the first `<tag …>text</tag>` inside `body`.
fn element_text(body: &str, tag: &str) -> String {
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let mut from = 0;
    while let Some(i) = body[from..].find(&open) {
        let at = from + i + open.len();
        // `<title` must not match `<titles`.
        match body[at..].chars().next() {
            Some(c) if c == '>' || c.is_whitespace() || c == '/' => {}
            _ => {
                from = at;
                continue;
            }
        }
        let Some(gt) = body[at..].find('>') else {
            return String::new();
        };
        if body[..at + gt].ends_with('/') {
            return String::new();
        }
        let start = at + gt + 1;
        let end = body[start..]
            .find(&close)
            .map(|e| start + e)
            .unwrap_or(body.len());
        return decode_text(&body[start..end]);
    }
    String::new()
}

pub fn normalize_name(s: &str) -> String {
    s.to_lowercase()
        .replace(" hd", "")
        .replace(" fhd", "")
        .replace(" sd", "")
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect()
}

/// Parses XMLTV, keeping programmes that overlap `[from, to]`.
pub fn parse_xmltv(text: &str, from: i64, to: i64) -> Guide {
    let mut parser = XmltvParser::new(from, to);
    parser.feed(text, true);
    parser.finish()
}

/// An element with no end tag within this much text is skipped, so a broken
/// file cannot make the parser hold everything that follows.
const MAX_EPG_ELEMENT: usize = 1024 * 1024;
/// Text read from a guide at a time.
const EPG_CHUNK: usize = 256 * 1024;

/// Builds a [`Guide`] from XMLTV text that arrives in pieces. A guide is
/// tens of MB zipped and hundreds unzipped, nearly all of it programmes
/// outside the kept window; only the piece in hand is ever in memory.
struct XmltvParser {
    guide: Guide,
    from: i64,
    to: i64,
}

impl XmltvParser {
    fn new(from: i64, to: i64) -> Self {
        Self {
            guide: Guide::default(),
            from,
            to,
        }
    }

    /// Handles every complete `<channel>` / `<programme>` element in `text`
    /// and returns how many bytes are done with; the rest (an element cut by
    /// the end of the piece) must come first in the next call. With `end`
    /// nothing more is coming: a cut element is read as far as it goes.
    fn feed(&mut self, text: &str, end: bool) -> usize {
        let mut pos = 0;
        while let Some(i) = text[pos..].find('<') {
            let at = pos + i;
            let rest = &text[at..];
            // Too little text to tell which element starts here.
            if !end && rest.len() < "<programme ".len() {
                return at;
            }
            let is_channel = rest.starts_with("<channel ")
                || rest.starts_with("<channel\t")
                || rest.starts_with("<channel\n");
            let is_prog = rest.starts_with("<programme ")
                || rest.starts_with("<programme\t")
                || rest.starts_with("<programme\n");
            if !is_channel && !is_prog {
                pos = at + 1;
                continue;
            }
            let cut_off = !end && rest.len() <= MAX_EPG_ELEMENT;
            let Some(gt) = rest.find('>') else {
                if cut_off {
                    return at;
                }
                if end {
                    break;
                }
                pos = at + 1;
                continue;
            };
            let head = &rest[..gt];
            let self_closing = head.ends_with('/');
            let attrs = attributes(head.trim_start_matches('<').trim_end_matches('/'));
            let close = if is_channel {
                "</channel>"
            } else {
                "</programme>"
            };
            let (body, next) = if self_closing {
                ("", at + gt + 1)
            } else {
                match rest[gt + 1..].find(close) {
                    Some(e) => (&rest[gt + 1..gt + 1 + e], at + gt + 1 + e + close.len()),
                    None if cut_off => return at,
                    None if end => (&rest[gt + 1..], text.len()),
                    None => {
                        pos = at + 1;
                        continue;
                    }
                }
            };
            pos = next;
            if is_channel {
                self.channel(&attrs, body);
            } else {
                self.programme(&attrs, body);
            }
        }
        text.len()
    }

    fn channel(&mut self, attrs: &HashMap<String, String>, body: &str) {
        let guide = &mut self.guide;
        let Some(id) = attrs
            .get("id")
            .map(|s| decode_text(s))
            .filter(|s| !s.is_empty())
        else {
            return;
        };
        guide.ids_lower.insert(id.to_lowercase(), id.clone());
        let mut from_dn = 0;
        while let Some(j) = body[from_dn..].find("<display-name") {
            let seg = &body[from_dn + j..];
            let name = element_text(seg, "display-name");
            if !name.is_empty() {
                guide
                    .names
                    .entry(normalize_name(&name))
                    .or_insert_with(|| id.clone());
            }
            from_dn += j + "<display-name".len();
        }
    }

    fn programme(&mut self, attrs: &HashMap<String, String>, body: &str) {
        let guide = &mut self.guide;
        let (Some(start), Some(channel)) = (
            attrs.get("start").and_then(|s| parse_xmltv_time(s)),
            attrs.get("channel"),
        ) else {
            return;
        };
        let stop = attrs
            .get("stop")
            .and_then(|s| parse_xmltv_time(s))
            .unwrap_or(start + 1800);
        if stop < self.from || start > self.to {
            return;
        }
        let channel = decode_text(channel);
        guide
            .ids_lower
            .entry(channel.to_lowercase())
            .or_insert_with(|| channel.clone());
        guide
            .programmes
            .entry(channel)
            .or_default()
            .push(Programme {
                start,
                stop,
                title: element_text(body, "title"),
                desc: element_text(body, "desc"),
            });
    }

    fn finish(mut self) -> Guide {
        for list in self.guide.programmes.values_mut() {
            list.sort_by_key(|p| p.start);
            list.dedup_by_key(|p| p.start);
            list.shrink_to_fit();
        }
        self.guide
    }
}

/// Length of `buf` without a multi-byte character cut off at its end.
fn complete_utf8_len(buf: &[u8]) -> usize {
    let n = buf.len();
    for back in 1..=n.min(3) {
        let b = buf[n - back];
        if b & 0xC0 == 0x80 {
            continue;
        }
        let need = match b {
            0xF0.. => 4,
            0xE0.. => 3,
            0xC0.. => 2,
            _ => 1,
        };
        return if need > back { n - back } else { n };
    }
    n
}

/// Reads XMLTV from `reader` and parses it piece by piece. Bytes that are
/// not UTF-8 become `\u{FFFD}` (some guides are in a legacy encoding).
fn parse_xmltv_reader(reader: impl Read, from: i64, to: i64) -> Result<Guide, String> {
    let mut reader = reader.take(MAX_EPG_TEXT);
    let mut parser = XmltvParser::new(from, to);
    let mut buf = vec![0u8; EPG_CHUNK];
    // Bytes of a character cut by the end of the last read, kept at the start of `buf`.
    let mut held = 0;
    let mut text = String::new();
    let mut is_xmltv = false;
    loop {
        let n = match reader.read(&mut buf[held..]) {
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(format!("rehber dosyası açılamadı: {e}")),
        };
        let end = n == 0;
        let filled = held + n;
        let cut = if end {
            filled
        } else {
            complete_utf8_len(&buf[..filled])
        };
        text.push_str(&String::from_utf8_lossy(&buf[..cut]));
        buf.copy_within(cut..filled, 0);
        held = filled - cut;
        is_xmltv = is_xmltv || text.contains("<tv");
        let used = parser.feed(&text, end);
        text.drain(..used);
        if end {
            break;
        }
    }
    if !is_xmltv {
        return Err("bu bir XMLTV rehberi değil".into());
    }
    Ok(parser.finish())
}

/// gzip (by magic bytes) or plain.
fn parse_epg_bytes(bytes: &[u8], from: i64, to: i64) -> Result<Guide, String> {
    if bytes.starts_with(&[0x1f, 0x8b]) {
        parse_xmltv_reader(flate2::read::MultiGzDecoder::new(bytes), from, to)
    } else {
        parse_xmltv_reader(bytes, from, to)
    }
}

/// The same from the copy kept on disk, read as it is parsed.
fn parse_epg_file(path: &Path, from: i64, to: i64) -> Result<Guide, String> {
    use std::io::BufRead;
    let file = std::fs::File::open(path).map_err(|e| format!("rehber dosyası açılamadı: {e}"))?;
    let mut reader = std::io::BufReader::with_capacity(EPG_CHUNK, file);
    let zipped = reader
        .fill_buf()
        .map_err(|e| format!("rehber dosyası açılamadı: {e}"))?
        .starts_with(&[0x1f, 0x8b]);
    if zipped {
        parse_xmltv_reader(flate2::read::MultiGzDecoder::new(reader), from, to)
    } else {
        parse_xmltv_reader(reader, from, to)
    }
}

impl Guide {
    /// tvg-id (exact, then case-insensitive), then display name.
    pub fn find(&self, tvg_id: &str, names: &[&str]) -> Option<&Vec<Programme>> {
        let tvg_id = tvg_id.trim();
        if !tvg_id.is_empty() {
            if let Some(p) = self.programmes.get(tvg_id) {
                return Some(p);
            }
            if let Some(p) = self
                .ids_lower
                .get(&tvg_id.to_lowercase())
                .and_then(|id| self.programmes.get(id))
            {
                return Some(p);
            }
        }
        names
            .iter()
            .map(|n| normalize_name(n))
            .filter(|n| !n.is_empty())
            .find_map(|n| self.names.get(&n).and_then(|id| self.programmes.get(id)))
    }
}

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn hash_hex(bytes: &[u8]) -> String {
    hex::encode(Md5::digest(bytes))
}

struct CachedGuide {
    loaded: Instant,
    guide: Arc<Guide>,
}

static GUIDES: Lazy<Mutex<HashMap<String, CachedGuide>>> = Lazy::new(|| Mutex::new(HashMap::new()));
/// Aynı rehberi bir kez indirir; yavaş rehber başka listenin rehberini bekletmez.
static GUIDE_LOADS: Lazy<KeyLocks> = Lazy::new(KeyLocks::default);
/// Çözülmüş rehber bu kadar geçerli: tutulan pencere 36 saat ileriye uzanır.
const GUIDE_TTL: Duration = Duration::from_secs(6 * 3600);

/// Artık kullanılmayan listelerin rehber dosyalarını (her biri onlarca MB) siler.
fn clean_guides(dir: &Path) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let is_guide = entry.file_name().to_string_lossy().starts_with("epg-");
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|at| at.elapsed().ok())
            .is_some_and(|age| age > EPG_TTL * 7);
        if is_guide && old {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

fn cache_file(dir: &Path, url: &str) -> PathBuf {
    dir.join(format!("epg-{}.bin", hash_hex(url.as_bytes())))
}

/// True when the copy on disk is recent enough to use.
fn is_fresh(path: &Path) -> bool {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|at| at.elapsed().ok())
        .is_some_and(|age| age <= EPG_TTL)
}

async fn guide_for(
    url: &str,
    cache_dir: Option<PathBuf>,
    force_refresh: bool,
) -> Result<Arc<Guide>, String> {
    let asked = Instant::now();
    let loading = GUIDE_LOADS.get(url);
    let _turn = loading.lock().await;
    if let Some(c) = GUIDES.lock().await.get(url) {
        if c.loaded.elapsed() < GUIDE_TTL && (!force_refresh || c.loaded >= asked) {
            return Ok(Arc::clone(&c.guide));
        }
    }
    let file = cache_dir.as_deref().map(|d| cache_file(d, url));
    let now = now_unix();
    let (from, to) = (now - EPG_KEEP_BEFORE, now + EPG_KEEP_AFTER);
    // The copy on disk is parsed straight from the file. A guide that cannot
    // be read (half-written file) is downloaded again.
    let cached = match file.clone().filter(|p| !force_refresh && is_fresh(p)) {
        Some(path) => tokio::task::spawn_blocking(move || parse_epg_file(&path, from, to).ok())
            .await
            .ok()
            .flatten(),
        None => None,
    };
    let guide = match cached {
        Some(guide) => guide,
        None => {
            let bytes = fetch_limited(url, MAX_EPG_DOWNLOAD).await?;
            tokio::task::spawn_blocking(move || -> Result<Guide, String> {
                let guide = parse_epg_bytes(&bytes, from, to)?;
                // Kept only once it parsed: a wrong file is not served again from disk.
                if let Some(path) = file.as_deref() {
                    if let Some(dir) = path.parent() {
                        let _ = std::fs::create_dir_all(dir);
                        clean_guides(dir);
                    }
                    let _ = write_atomic(path, &bytes);
                }
                Ok(guide)
            })
            .await
            .map_err(|e| e.to_string())??
        }
    };
    let guide = Arc::new(guide);
    let mut guides = GUIDES.lock().await;
    guides.retain(|_, c| c.loaded.elapsed() < GUIDE_TTL);
    guides.insert(
        url.to_string(),
        CachedGuide {
            loaded: Instant::now(),
            guide: Arc::clone(&guide),
        },
    );
    Ok(guide)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpgQuery {
    /// The page's channel id; the answer is keyed by it.
    pub id: String,
    #[serde(default)]
    pub tvg_id: String,
    #[serde(default)]
    pub names: Vec<String>,
}

/// Current and upcoming programmes for each asked channel.
pub async fn epg(
    url: &str,
    channels: Vec<EpgQuery>,
    cache_dir: Option<PathBuf>,
    force_refresh: bool,
) -> Result<HashMap<String, Vec<Programme>>, String> {
    check_http_url(url)?;
    let guide = guide_for(url.trim(), cache_dir, force_refresh).await?;
    let now = now_unix();
    Ok(channels
        .into_iter()
        .filter_map(|q| {
            let names: Vec<&str> = q.names.iter().map(String::as_str).collect();
            let list = guide.find(&q.tvg_id, &names)?;
            let upcoming: Vec<Programme> = list
                .iter()
                .filter(|p| p.stop > now)
                .take(EPG_PER_CHANNEL)
                .cloned()
                .collect();
            (!upcoming.is_empty()).then_some((q.id, upcoming))
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"#EXTM3U url-tvg="https://epg.example.com/guide.xml.gz,https://b.example/x.xml" tvg-shift="0"
#EXTINF:-1 tvg-id="TRT1.tr" tvg-name="TRT 1 HD" tvg-logo="https://l/trt1.png" group-title="Ulusal, HD" tvg-chno="1" catchup="default" catchup-days="7" catchup-source="?utc={utc}",TRT 1, Ulusal
https://example.com/trt1.m3u8
#EXTINF:-1 tvg-id="" group-title="Spor",Spor Kanalı
#EXTVLCOPT:http-user-agent=Mozilla/5.0 Test
#EXTVLCOPT:http-referrer=https://ref.example/
http://example.com/spor.m3u8
#EXTINF:-1,Grupsuz
#EXTGRP:Haber
https://example.com/haber.m3u8|User-Agent=Kodi%2F20&Referer=https://k.example/
#EXTINF:-1 tvg-id="TRT1.tr",TRT 1 Yedek
https://example.com/trt1b.m3u8
#EXTINF:-1,Yerel dosya
rtmp://example.com/live
"#;

    async fn serve(app: axum::Router) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await });
        base
    }

    /// Kanallar ve filmler aynı anda istenir: liste bir kez iner. İlk baytı
    /// 7 sn'den geç gelen panel de beklenir (sayfa istemcisi orada keserdi).
    #[tokio::test]
    async fn slow_list_is_waited_for_and_fetched_once() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let hits = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&hits);
        let app = axum::Router::new().route(
            "/list.m3u",
            axum::routing::get(move || {
                counter.fetch_add(1, Ordering::SeqCst);
                async {
                    tokio::time::sleep(Duration::from_millis(7300)).await;
                    "#EXTM3U\n#EXTINF:-1,TRT\nhttp://e.example/1.m3u8\n#EXTINF:-1,Film\nhttp://e.example/movie/2.mp4\n"
                }
            }),
        );
        let base = serve(app).await;
        let source = IptvSource::M3u {
            url: Some(format!("{base}/list.m3u")),
            text: None,
        };
        let (list, films) = tokio::join!(load(source.clone(), true), vod(source.clone(), true));
        assert_eq!(list.unwrap().channels.len(), 1);
        assert_eq!(films.unwrap().len(), 1);
        assert_eq!(hits.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn list_cache_keeps_a_few_and_refreshes_on_demand() {
        let cache = ListCache::<usize>::default();
        for i in 0..10 {
            cache
                .get(&format!("k{i}"), false, async { Ok(i) })
                .await
                .unwrap();
        }
        assert_eq!(cache.kept.lock().await.len(), LISTS_MAX);
        assert_eq!(*cache.get("k9", false, async { Ok(99) }).await.unwrap(), 9);
        assert_eq!(*cache.get("k9", true, async { Ok(99) }).await.unwrap(), 99);
        // Başarısız yenileme eldekini silmez.
        assert!(cache
            .get("k9", true, async { Err("x".into()) })
            .await
            .is_err());
        assert_eq!(*cache.get("k9", false, async { Ok(1) }).await.unwrap(), 99);
    }

    /// Yavaş bir rehber, başka listenin rehberini bekletmez.
    #[tokio::test]
    async fn slow_guide_does_not_block_another() {
        let guide = "<tv><channel id=\"a\"><display-name>A</display-name></channel></tv>";
        let app = axum::Router::new()
            .route(
                "/slow.xml",
                axum::routing::get(move || async move {
                    tokio::time::sleep(Duration::from_secs(3)).await;
                    guide
                }),
            )
            .route(
                "/fast.xml",
                axum::routing::get(move || async move { guide }),
            );
        let base = serve(app).await;
        let slow = tokio::spawn({
            let url = format!("{base}/slow.xml");
            async move { guide_for(&url, None, false).await.is_ok() }
        });
        tokio::time::sleep(Duration::from_millis(200)).await;
        let started = Instant::now();
        assert!(guide_for(&format!("{base}/fast.xml"), None, false)
            .await
            .is_ok());
        assert!(started.elapsed() < Duration::from_secs(2));
        assert!(!slow.is_finished());
        slow.abort();
    }

    #[test]
    fn parses_m3u_attributes() {
        let list = parse_m3u(SAMPLE);
        assert_eq!(list.epg_url, "https://epg.example.com/guide.xml.gz");
        assert_eq!(list.entries.len(), 4, "rtmp entry is skipped");
        let trt = &list.entries[0];
        assert_eq!(trt.title, "TRT 1, Ulusal");
        assert_eq!(trt.tvg_id, "TRT1.tr");
        assert_eq!(trt.tvg_name, "TRT 1 HD");
        assert_eq!(trt.tvg_logo, "https://l/trt1.png");
        assert_eq!(trt.group, "Ulusal, HD");
        assert_eq!(trt.chno, Some(1));
        assert_eq!(trt.catchup, "default");
        assert_eq!(trt.catchup_days, Some(7));
        assert_eq!(trt.catchup_source, "?utc={utc}");
        let spor = &list.entries[1];
        assert_eq!(spor.user_agent, "Mozilla/5.0 Test");
        assert_eq!(spor.referer, "https://ref.example/");
        assert!(
            list.entries[0].referer.is_empty(),
            "options do not leak to other entries"
        );
        let haber = &list.entries[2];
        assert_eq!(haber.group, "Haber");
        assert_eq!(haber.url, "https://example.com/haber.m3u8");
        assert_eq!(haber.user_agent, "Kodi/20");
        assert_eq!(haber.referer, "https://k.example/");
    }

    #[test]
    fn channel_ids_are_stable_and_unique() {
        let channels = to_channels(parse_m3u(SAMPLE).entries);
        let ids: Vec<&str> = channels.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(
            ids,
            ["TRT1.tr", "Spor Kanalı|Spor", "Grupsuz|Haber", "TRT1.tr#2"]
        );
        assert!(channels[0].has_catchup);
        assert_eq!(channels[0].chno, Some(1));
    }

    #[test]
    fn unquoted_and_single_quoted_attributes() {
        let a = attributes(r#" tvg-id=abc tvg-name='A B' group-title="X""#);
        assert_eq!(a["tvg-id"], "abc");
        assert_eq!(a["tvg-name"], "A B");
        assert_eq!(a["group-title"], "X");
    }

    #[test]
    fn xtream_json_to_channels() {
        let cats: Value =
            serde_json::from_str(r#"[{"category_id":"3","category_name":"Haber"}]"#).unwrap();
        let streams: Value = serde_json::from_str(
            r#"[{"num":5,"name":"Kanal A","stream_id":101,"stream_icon":"http://i/a.png","epg_channel_id":"a.tr","category_id":"3","tv_archive":1},
                {"num":"6","name":"Kanal B","stream_id":"102","category_id":9}]"#,
        )
        .unwrap();
        let base = xtream_base("example.com:8080/").unwrap();
        assert_eq!(base, "http://example.com:8080");
        let list = xtream_channels(&base, "ali", "p@ss", &cats, &streams);
        assert_eq!(list.len(), 2);
        assert_eq!(
            list[0].url,
            "http://example.com:8080/live/ali/p%40ss/101.m3u8"
        );
        assert_eq!(list[0].group, "Haber");
        assert_eq!(list[0].tvg_id, "a.tr");
        assert_eq!(list[0].chno, Some(5));
        assert!(list[0].has_catchup);
        assert_eq!(list[1].group, "Diğer");
        assert_eq!(list[1].chno, Some(6));

        let ok: Value = serde_json::from_str(r#"{"user_info":{"auth":1,"status":"Active","exp_date":"1798761600","max_connections":"2","active_cons":"0"}}"#).unwrap();
        let acc = xtream_account(&ok).unwrap();
        assert_eq!(acc.expires_at, Some(1_798_761_600));
        assert_eq!(acc.max_connections, Some(2));
        let bad: Value = serde_json::from_str(r#"{"user_info":{"auth":0}}"#).unwrap();
        assert!(xtream_account(&bad).is_err());
    }

    #[test]
    fn xmltv_time() {
        assert_eq!(parse_xmltv_time("19700101000000 +0000"), Some(0));
        assert_eq!(
            parse_xmltv_time("20261130183000 +0300"),
            Some(1_796_052_600)
        );
        assert_eq!(parse_xmltv_time("20261130153000"), Some(1_796_052_600));
        assert_eq!(parse_xmltv_time("2026"), None);
    }

    const XML: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<tv generator-info-name="test">
  <channel id="TRT1.tr"><display-name lang="tr">TRT 1</display-name><display-name>TRT1 HD</display-name></channel>
  <channel id="atv.tr"><display-name>ATV</display-name></channel>
  <programme start="20261130150000 +0000" stop="20261130160000 +0000" channel="TRT1.tr">
    <title lang="tr">Haberler &amp; Hava</title><desc>Gün&#252;n haberleri</desc>
  </programme>
  <programme start="20261130160000 +0000" stop="20261130170000 +0000" channel="TRT1.tr"><title><![CDATA[Dizi <1>]]></title></programme>
  <programme start="20261101000000 +0000" stop="20261101010000 +0000" channel="TRT1.tr"><title>Eski</title></programme>
  <programme start="20261130150000 +0000" stop="20261130180000 +0000" channel="atv.tr"><title>Film</title><sub-title>x</sub-title></programme>
</tv>"#;

    #[test]
    fn parses_xmltv_and_matches() {
        let from = parse_xmltv_time("20261130000000 +0000").unwrap();
        let guide = parse_xmltv(XML, from, from + 86_400);
        let trt = guide.find("TRT1.tr", &[]).unwrap();
        assert_eq!(trt.len(), 2, "programme outside the window is dropped");
        assert_eq!(trt[0].title, "Haberler & Hava");
        assert_eq!(trt[0].desc, "Günün haberleri");
        assert_eq!(trt[1].title, "Dizi <1>");
        assert_eq!(trt[1].start - trt[0].start, 3600);
        assert!(guide.find("trt1.TR", &[]).is_some(), "case-insensitive id");
        assert_eq!(guide.find("", &["ATV"]).unwrap()[0].title, "Film");
        assert_eq!(
            guide.find("yok", &["TRT1 HD"]).unwrap().len(),
            2,
            "display name fallback"
        );
        assert!(guide.find("yok", &["başka"]).is_none());
    }

    #[test]
    fn gzip_epg_is_decoded() {
        use std::io::Write;
        let mut enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        enc.write_all(XML.as_bytes()).unwrap();
        let gz = enc.finish().unwrap();
        let from = parse_xmltv_time("20261130000000 +0000").unwrap();
        let whole = parse_xmltv(XML, from, from + 86_400);
        for bytes in [gz.as_slice(), XML.as_bytes()] {
            let guide = parse_epg_bytes(bytes, from, from + 86_400).unwrap();
            assert_eq!(guide.programmes.len(), whole.programmes.len());
            assert_eq!(guide.find("TRT1.tr", &[]).unwrap().len(), 2);
            assert_eq!(guide.find("", &["ATV"]).unwrap()[0].title, "Film");
        }
        assert!(parse_epg_bytes(b"<html><body>404</body></html>", 0, 1).is_err());
    }

    /// Whatever the size of the pieces, the result is the same as parsing
    /// the whole text: elements and multi-byte characters cut by a piece
    /// boundary are put back together.
    #[test]
    fn xmltv_in_pieces_equals_whole() {
        struct Trickle<'a>(&'a [u8], usize);
        impl Read for Trickle<'_> {
            fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
                let n = self.1.min(self.0.len()).min(out.len());
                out[..n].copy_from_slice(&self.0[..n]);
                self.0 = &self.0[n..];
                Ok(n)
            }
        }
        let from = parse_xmltv_time("20261130000000 +0000").unwrap();
        let whole = parse_xmltv(XML, from, from + 86_400);
        // Everything a guide holds, in a fixed order, as text to compare.
        let shape = |g: &Guide| {
            let mut programmes: Vec<String> = g
                .programmes
                .iter()
                .map(|(channel, list)| format!("{channel}: {list:?}"))
                .collect();
            programmes.sort();
            let mut names: Vec<_> = g.names.iter().collect();
            names.sort();
            format!("{programmes:?} {names:?}")
        };
        for step in [1, 2, 3, 5, 7, 16, 64, 1000] {
            let guide = parse_xmltv_reader(Trickle(XML.as_bytes(), step), from, from + 86_400)
                .unwrap_or_else(|e| panic!("step {step}: {e}"));
            assert_eq!(shape(&guide), shape(&whole), "step {step}");
        }

        // The feeding API directly: nothing is lost at any split point.
        for split in 0..XML.len() {
            if !XML.is_char_boundary(split) {
                continue;
            }
            let mut parser = XmltvParser::new(from, from + 86_400);
            let used = parser.feed(&XML[..split], false);
            let rest = format!("{}{}", &XML[used..split], &XML[split..]);
            parser.feed(&rest, true);
            assert_eq!(shape(&parser.finish()), shape(&whole), "split {split}");
        }
    }

    #[test]
    fn broken_guides_do_not_stall_or_fail() {
        // Bytes that are not UTF-8 (a legacy encoding) are replaced, not fatal.
        let mut latin = b"<tv><programme start=\"20261130150000 +0000\" stop=\"20261130160000 +0000\" channel=\"a\"><title>G".to_vec();
        latin.extend_from_slice(&[0xFC, 0x6E]);
        latin.extend_from_slice(b"</title></programme></tv>");
        let from = parse_xmltv_time("20261130000000 +0000").unwrap();
        let guide = parse_epg_bytes(&latin, from, from + 86_400).unwrap();
        assert_eq!(guide.find("a", &[]).unwrap()[0].title, "G\u{FFFD}n");

        // An element that never ends is given up on after MAX_EPG_ELEMENT;
        // what follows it is still read.
        let mut parser = XmltvParser::new(from, from + 86_400);
        let open = "<programme start=\"20261130150000 +0000\" channel=\"b\"><title>x</title>";
        let filler = " ".repeat(MAX_EPG_ELEMENT + 10);
        let text = format!("{open}{filler}");
        let used = parser.feed(&text, false);
        assert_eq!(used, text.len(), "the endless element is not held on to");
        assert_eq!(complete_utf8_len("aç".as_bytes()), 3);
        assert_eq!(complete_utf8_len(&"aç".as_bytes()[..2]), 1);
        assert_eq!(complete_utf8_len(&"€".as_bytes()[..2]), 0);
        assert_eq!(complete_utf8_len(b""), 0);
    }

    #[test]
    fn catchup_url_modes() {
        // 2026-11-30 15:30:00 UTC
        let start = 1_796_052_600;
        let now = start + 7200;
        assert_eq!(unix_to_utc(0), (1970, 1, 1, 0, 0, 0));
        assert_eq!(unix_to_utc(start), (2026, 11, 30, 15, 30, 0));

        // default: full template URL
        let u = build_catchup_url_at(
            "https://cdn.example.com/ch1/index.m3u8",
            Some("default"),
            Some("https://arch.example.com/ch1/{Y}-{m}-{d}-{H}-{M}.m3u8?d={duration}"),
            start,
            3600,
            now,
        )
        .unwrap();
        assert_eq!(
            u,
            "https://arch.example.com/ch1/2026-11-30-15-30.m3u8?d=3600"
        );

        // append: query onto existing query
        let u = build_catchup_url_at(
            "https://cdn.example.com/live.m3u8?token=abc",
            Some("append"),
            Some("?utc={utc}&lutc={lutc}"),
            start,
            1800,
            now,
        )
        .unwrap();
        assert_eq!(
            u,
            format!("https://cdn.example.com/live.m3u8?token=abc&utc={start}&lutc={now}")
        );

        // shift
        let u = build_catchup_url_at(
            "https://cdn.example.com/live.m3u8",
            Some("shift"),
            None,
            start,
            1800,
            now,
        )
        .unwrap();
        assert_eq!(
            u,
            format!("https://cdn.example.com/live.m3u8?utc={start}&lutc={now}")
        );

        // flussonic
        let u = build_catchup_url_at(
            "https://cdn.example.com/trt1/index.m3u8?token=xyz",
            Some("flussonic"),
            None,
            start,
            3600,
            now,
        )
        .unwrap();
        assert_eq!(
            u,
            format!("https://cdn.example.com/trt1/archive-{start}-3600.m3u8?token=xyz")
        );

        // xtream timeshift
        let u = build_catchup_url_at(
            "http://example.com:8080/live/ali/p%40ss/101.m3u8",
            Some("timeshift"),
            None,
            start,
            3600,
            now,
        )
        .unwrap();
        assert_eq!(
            u,
            "http://example.com:8080/timeshift/ali/p%40ss/60/2026-11-30:15-30/101.m3u8"
        );
    }

    #[test]
    fn xtream_vod_and_series_conversion() {
        let vods: Value = serde_json::from_str(
            r#"[{"stream_id":42,"name":"Örnek Film (2024)","stream_icon":"https://i/f.jpg","container_extension":"mkv","rating":"8.1","plot":"Kısa özet"}]"#,
        )
        .unwrap();
        let series: Value = serde_json::from_str(
            r#"[{"series_id":99,"name":"Örnek Dizi","cover":"https://i/d.jpg","releaseDate":"2023-09-01","rating":"7.5","plot":"Dizi özeti"}]"#,
        )
        .unwrap();
        let items: Vec<MediaItem> = xtream_vod_items(
            "http://ex.com:8080",
            "ali",
            "p@ss",
            &vods,
            &series,
            &Value::Null,
            &Value::Null,
        )
        .into_iter()
        .map(|v| v.item)
        .collect();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].media_type, MediaType::Movie);
        assert_eq!(items[0].url, "http://ex.com:8080/movie/ali/p%40ss/42.mkv");
        assert_eq!(items[0].year.as_deref(), Some("2024"));
        assert_eq!(items[0].rating.as_deref(), Some("8.1"));
        assert_eq!(items[1].media_type, MediaType::Series);
        assert_eq!(
            items[1].url,
            "http://ex.com:8080/player_api.php?username=ali&password=p%40ss&action=get_series_info&series_id=99"
        );
        assert_eq!(items[1].year.as_deref(), Some("2023"));
    }

    #[test]
    fn m3u_files_become_films_and_series() {
        let text = "#EXTM3U\n\
#EXTINF:-1 group-title=\"Haber\",Haber TV\nhttp://a/live/1.m3u8\n\
#EXTINF:-1 tvg-logo=\"http://i/f.jpg\" group-title=\"Filmler\",Örnek Film (2021)\nhttp://a/movie/u/p/7.mkv\n\
#EXTINF:-1 group-title=\"Diziler\",Lost S01 E02\nhttp://a/series/u/p/12.mp4\n\
#EXTINF:-1 group-title=\"Diziler\",Lost S01E01\nhttp://a/series/u/p/11.mp4\n\
#EXTINF:-1 group-title=\"Diziler\",Kurtlar Vadisi - 2. Sezon 5. Bölüm\nhttp://a/v/kv.mp4\n";
        let (vod, live): (Vec<M3uEntry>, Vec<M3uEntry>) =
            parse_m3u(text).entries.into_iter().partition(is_vod_entry);
        assert_eq!(live.len(), 1);
        let items = m3u_vod_items(vod);
        assert_eq!(items.len(), 3);
        let film = &items[0];
        assert_eq!(film.item.media_type, MediaType::Movie);
        assert_eq!(film.item.year.as_deref(), Some("2021"));
        assert_eq!(film.group, "Filmler");
        let lost = &items[1].item;
        assert_eq!(lost.media_type, MediaType::Series);
        assert_eq!(lost.title, "Lost");
        assert_eq!(lost.url, "iptv-series:lost");
        assert_eq!(
            lost.episodes.iter().map(|e| e.episode).collect::<Vec<_>>(),
            vec![1, 2]
        );
        assert_eq!(items[2].item.title, "Kurtlar Vadisi");
        assert_eq!(
            (
                items[2].item.episodes[0].season,
                items[2].item.episodes[0].episode
            ),
            (2, 5)
        );
    }

    #[test]
    fn xtream_series_info_gives_episode_files() {
        let info: Value = serde_json::from_str(
            r#"{"info":{"plot":"Özet"},"episodes":{"2":[{"id":"31","episode_num":1,"season":2,"title":"","container_extension":"mkv"}],"1":[{"id":30,"episode_num":"3","season":"1","title":"Pilot"}]}}"#,
        )
        .unwrap();
        let eps = xtream_series_episodes(
            "http://ex.com:8080/player_api.php?username=ali&password=p%40ss&action=get_series_info&series_id=99",
            &info,
        );
        assert_eq!(eps.len(), 2);
        assert_eq!(eps[0].title, "Pilot");
        assert_eq!(eps[0].url, "http://ex.com:8080/series/ali/p%40ss/30.mp4");
        assert_eq!((eps[1].season, eps[1].episode), (2, 1));
        assert_eq!(eps[1].url, "http://ex.com:8080/series/ali/p%40ss/31.mkv");
    }

    #[test]
    fn vod_stream_marks_hls() {
        assert!(vod_stream("http://a/movie/1.m3u8").unwrap().is_hls);
        let mkv = vod_stream("http://a/movie/1.mkv").unwrap();
        assert!(!mkv.is_hls);
        assert_eq!(mkv.sources.len(), 1);
        assert!(vod_stream("iptv-series:lost").is_none());
    }

    #[test]
    fn channel_probe_accepts_tuple_and_object() {
        let t: ChannelProbe =
            serde_json::from_str(r#"["ch1","https://example.com/a.m3u8","https://ref/"]"#).unwrap();
        assert_eq!(
            t.into_parts(),
            (
                "ch1".into(),
                "https://example.com/a.m3u8".into(),
                "https://ref/".into(),
                String::new()
            )
        );
        let o: ChannelProbe = serde_json::from_str(
            r#"{"id":"ch2","url":"https://example.com/b.m3u8","userAgent":"VLC/3.0"}"#,
        )
        .unwrap();
        assert_eq!(
            o.into_parts(),
            (
                "ch2".into(),
                "https://example.com/b.m3u8".into(),
                String::new(),
                "VLC/3.0".into()
            )
        );
    }
}
