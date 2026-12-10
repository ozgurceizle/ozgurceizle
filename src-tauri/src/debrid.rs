//! Debrid hizmetleri (Real-Debrid, AllDebrid, Premiumize).
//!
//! Kullanıcı ayarlardan bir hizmet ve anahtar girerse, sitelerin gösterdiği
//! barındırıcı bağlantıları (Streamtape, DoodStream, Voe, Uqload…) hizmetin
//! desteklediği listede ise doğrudan, hızlı bir dosya bağlantısına çevrilir.
//! Sonuç ayrı bir kaynak olarak eklenir; böylece çözücünün açamadığı
//! barındırıcılar da oynar, açabildikleri için de yedek bir bağlantı çıkar.
//!
//! Anahtar yalnızca bellekte tutulur (ön uç her açılışta gönderir) ve yalnızca
//! seçili hizmetin kendi API adresine gider.

use std::collections::HashSet;
use std::sync::RwLock;
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::Url;

use crate::models::{StreamResult, StreamVariant};

const AGENT: &str = "ozgurceizle";
const TIMEOUT: Duration = Duration::from_secs(8);
const HOSTS_TTL: Duration = Duration::from_secs(6 * 60 * 60);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Service {
    RealDebrid,
    AllDebrid,
    Premiumize,
}

impl Service {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "realdebrid" | "real-debrid" | "rd" => Some(Self::RealDebrid),
            "alldebrid" | "ad" => Some(Self::AllDebrid),
            "premiumize" | "pm" => Some(Self::Premiumize),
            _ => None,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::RealDebrid => "Real-Debrid",
            Self::AllDebrid => "AllDebrid",
            Self::Premiumize => "Premiumize",
        }
    }
}

#[derive(Clone)]
struct Config {
    service: Service,
    token: String,
}

static CONFIG: Lazy<RwLock<Option<Config>>> = Lazy::new(|| RwLock::new(None));
/// Seçili hizmetin barındırıcı listesi ve alındığı an.
type HostCache = Option<(Service, Instant, HashSet<String>)>;
static HOSTS: Lazy<RwLock<HostCache>> = Lazy::new(|| RwLock::new(None));

fn config() -> Option<Config> {
    CONFIG.read().ok()?.clone()
}

/// Ayarlardaki hizmeti ve anahtarı uygular; boş anahtar debridi kapatır.
pub fn configure(service: &str, token: &str) {
    let token = token.trim();
    let next = Service::parse(service)
        .filter(|_| !token.is_empty())
        .map(|service| Config {
            service,
            token: token.to_string(),
        });
    if let Ok(mut c) = CONFIG.write() {
        *c = next;
    }
}

pub fn is_enabled() -> bool {
    config().is_some()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub service: String,
    pub username: String,
    pub is_premium: bool,
    /// Üyeliğin bittiği an (Unix saniye), biliniyorsa.
    pub expires_at: Option<i64>,
}

fn host_of(url: &str) -> Option<String> {
    let host = Url::parse(url).ok()?.host_str()?.to_ascii_lowercase();
    Some(host.trim_start_matches("www.").to_string())
}

fn matches_host(host: &str, domains: &HashSet<String>) -> bool {
    let mut h = host;
    loop {
        if domains.contains(h) {
            return true;
        }
        match h.split_once('.') {
            Some((_, rest)) if rest.contains('.') => h = rest,
            _ => return false,
        }
    }
}

fn form(pairs: &[(&str, &str)]) -> String {
    let mut s = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in pairs {
        s.append_pair(k, v);
    }
    s.finish()
}

async fn get_json(url: &str, bearer: Option<&str>) -> Result<Value, String> {
    let mut req = crate::net::client().get(url).timeout(TIMEOUT);
    if let Some(t) = bearer {
        req = req.bearer_auth(t);
    }
    let res = req.send().await.map_err(|e| e.to_string())?;
    let status = res.status();
    let body: Value = res.json().await.map_err(|e| e.to_string())?;
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Err("Anahtar kabul edilmedi".into());
    }
    Ok(body)
}

async fn post_form(
    url: &str,
    bearer: Option<&str>,
    pairs: &[(&str, &str)],
) -> Result<Value, String> {
    let mut req = crate::net::client()
        .post(url)
        .timeout(TIMEOUT)
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/x-www-form-urlencoded",
        )
        .body(form(pairs));
    if let Some(t) = bearer {
        req = req.bearer_auth(t);
    }
    let res = req.send().await.map_err(|e| e.to_string())?;
    let status = res.status();
    let body: Value = res.json().await.unwrap_or(Value::Null);
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Err("Anahtar kabul edilmedi".into());
    }
    Ok(body)
}

fn str_list(v: &Value) -> impl Iterator<Item = String> + '_ {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|d| d.as_str())
        .map(|d| d.trim().trim_start_matches("www.").to_ascii_lowercase())
}

async fn fetch_hosts(service: Service, token: &str) -> Result<HashSet<String>, String> {
    let mut set = HashSet::new();
    match service {
        Service::RealDebrid => {
            let v = get_json("https://api.real-debrid.com/rest/1.0/hosts/domains", None).await?;
            set.extend(str_list(&v));
        }
        Service::AllDebrid => {
            let url = format!("https://api.alldebrid.com/v4/hosts/domains?agent={AGENT}");
            let v = get_json(&url, Some(token)).await?;
            let data = &v["data"];
            for key in ["hosts", "streams", "redirectors"] {
                set.extend(str_list(&data[key]));
            }
        }
        Service::Premiumize => {
            let url = format!(
                "https://www.premiumize.me/api/services/list?{}",
                form(&[("apikey", token)])
            );
            let v = get_json(&url, None).await?;
            set.extend(str_list(&v["directdl"]));
            if let Some(aliases) = v["aliases"].as_object() {
                for list in aliases.values() {
                    set.extend(str_list(list));
                }
            }
        }
    }
    if set.is_empty() {
        return Err("Hizmetin barındırıcı listesi alınamadı".into());
    }
    Ok(set)
}

/// Bağlantının barındırıcısı seçili hizmetçe destekleniyor mu (liste 6 saat saklanır).
pub async fn supports(url: &str) -> bool {
    let Some(cfg) = config() else { return false };
    let Some(host) = host_of(url) else {
        return false;
    };
    if let Ok(cache) = HOSTS.read() {
        if let Some((svc, at, set)) = cache.as_ref() {
            if *svc == cfg.service && at.elapsed() < HOSTS_TTL {
                return matches_host(&host, set);
            }
        }
    }
    match fetch_hosts(cfg.service, &cfg.token).await {
        Ok(set) => {
            let ok = matches_host(&host, &set);
            if let Ok(mut cache) = HOSTS.write() {
                *cache = Some((cfg.service, Instant::now(), set));
            }
            ok
        }
        Err(_) => false,
    }
}

fn quality_from_name(name: &str) -> String {
    let l = name.to_ascii_lowercase();
    for (needle, q) in [
        ("2160", "4K"),
        ("4k", "4K"),
        ("1080", "1080p"),
        ("720", "720p"),
        ("480", "480p"),
    ] {
        if l.contains(needle) {
            return q.to_string();
        }
    }
    String::new()
}

fn variant(service: Service, link: String, filename: &str) -> Option<StreamVariant> {
    if !link.starts_with("http") {
        return None;
    }
    let quality = quality_from_name(filename);
    let is_hls = link.to_ascii_lowercase().contains(".m3u8");
    let label = if quality.is_empty() {
        service.label().to_string()
    } else {
        format!("{} · {quality}", service.label())
    };
    Some(StreamVariant {
        label,
        stream_url: link,
        referer: String::new(),
        quality: if quality.is_empty() {
            "Debrid".into()
        } else {
            quality
        },
        is_hls,
        subtitles: Vec::new(),
    })
}

async fn unrestrict_with(cfg: &Config, link: &str) -> Result<StreamVariant, String> {
    let token = cfg.token.as_str();
    match cfg.service {
        Service::RealDebrid => {
            let v = post_form(
                "https://api.real-debrid.com/rest/1.0/unrestrict/link",
                Some(token),
                &[("link", link)],
            )
            .await?;
            if let Some(err) = v["error"].as_str() {
                return Err(err.to_string());
            }
            let url = v["download"].as_str().unwrap_or_default().to_string();
            variant(cfg.service, url, v["filename"].as_str().unwrap_or_default())
                .ok_or_else(|| "Bağlantı açılamadı".into())
        }
        Service::AllDebrid => {
            let url = format!(
                "https://api.alldebrid.com/v4/link/unlock?{}",
                form(&[("agent", AGENT), ("link", link)])
            );
            let v = get_json(&url, Some(token)).await?;
            if v["status"] != "success" {
                return Err(v["error"]["message"]
                    .as_str()
                    .unwrap_or("Bağlantı açılamadı")
                    .to_string());
            }
            let data = &v["data"];
            let filename = data["filename"].as_str().unwrap_or_default().to_string();
            let direct = data["link"].as_str().unwrap_or_default();
            if !direct.is_empty() {
                return variant(cfg.service, direct.to_string(), &filename)
                    .ok_or_else(|| "Bağlantı açılamadı".into());
            }
            // Akış barındırıcıları kalite seçeneği verir: en yükseği istenir.
            let best = data["streams"]
                .as_array()
                .into_iter()
                .flatten()
                .max_by_key(|s| s["quality"].as_i64().unwrap_or(0))
                .ok_or("Bağlantı açılamadı")?;
            let id = data["id"].as_str().unwrap_or_default();
            let stream = best["id"].as_str().unwrap_or_default();
            let url = format!(
                "https://api.alldebrid.com/v4/link/streaming?{}",
                form(&[("agent", AGENT), ("id", id), ("stream", stream)])
            );
            let v = get_json(&url, Some(token)).await?;
            let link = v["data"]["link"].as_str().unwrap_or_default().to_string();
            let name = match best["quality"].as_i64() {
                Some(q) if q > 0 => format!("{q}p"),
                _ => filename,
            };
            variant(cfg.service, link, &name).ok_or_else(|| "Bağlantı açılamadı".into())
        }
        Service::Premiumize => {
            let v = post_form(
                "https://www.premiumize.me/api/transfer/directdl",
                None,
                &[("apikey", token), ("src", link)],
            )
            .await?;
            if v["status"] != "success" {
                return Err(v["message"]
                    .as_str()
                    .unwrap_or("Bağlantı açılamadı")
                    .to_string());
            }
            let best = v["content"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|f| {
                    let p = f["path"].as_str().unwrap_or_default().to_ascii_lowercase();
                    [".mp4", ".mkv", ".webm", ".m4v", ".avi", ".mov"]
                        .iter()
                        .any(|e| p.ends_with(e))
                        || f["stream_link"].as_str().is_some_and(|s| !s.is_empty())
                })
                .max_by_key(|f| f["size"].as_u64().unwrap_or(0))
                .ok_or("Bağlantı açılamadı")?;
            let path = best["path"].as_str().unwrap_or_default();
            let link = best["stream_link"]
                .as_str()
                .filter(|s| !s.is_empty())
                .or_else(|| best["link"].as_str())
                .unwrap_or_default()
                .to_string();
            variant(cfg.service, link, path).ok_or_else(|| "Bağlantı açılamadı".into())
        }
    }
}

/// Barındırıcı bağlantısını debrid üzerinden doğrudan bir akışa çevirir.
/// Debrid kapalıysa, barındırıcı desteklenmiyorsa ya da hizmet reddederse `None`.
pub async fn unrestrict(link: &str) -> Option<StreamVariant> {
    let cfg = config()?;
    if !supports(link).await {
        return None;
    }
    tokio::time::timeout(TIMEOUT * 2, unrestrict_with(&cfg, link))
        .await
        .ok()?
        .ok()
}

/// Çözücünün sonucuna debrid kaynağını ekler (önce gelir: doğrudan ve hızlıdır).
/// Çözücü hiçbir şey bulamadıysa yalnızca debrid kaynağıyla bir sonuç kurar.
pub fn merge(
    resolved: Option<StreamResult>,
    debrid: Option<StreamVariant>,
) -> Option<StreamResult> {
    let Some(extra) = debrid else { return resolved };
    let mut res = resolved.unwrap_or_default();
    res.ensure_primary_source("Kaynak");
    if res.sources.iter().any(|s| s.stream_url == extra.stream_url) {
        return Some(res);
    }
    res.sources.insert(0, extra.clone());
    res.stream_url = extra.stream_url;
    res.referer = extra.referer;
    res.quality = extra.quality;
    res.is_hls = extra.is_hls;
    Some(res)
}

/// Anahtarı dener ve hesap bilgisini verir (ayarlardaki “Dene” düğmesi).
pub async fn account(service: &str, token: &str) -> Result<Account, String> {
    let service = Service::parse(service).ok_or("Bilinmeyen hizmet")?;
    let token = token.trim();
    if token.is_empty() {
        return Err("Anahtar boş".into());
    }
    let label = service.label().to_string();
    match service {
        Service::RealDebrid => {
            let v = get_json("https://api.real-debrid.com/rest/1.0/user", Some(token)).await?;
            let username = v["username"]
                .as_str()
                .ok_or("Anahtar kabul edilmedi")?
                .to_string();
            let expires_at = v["expiration"].as_str().and_then(chrono_like_unix);
            Ok(Account {
                service: label,
                username,
                is_premium: v["type"] == "premium",
                expires_at,
            })
        }
        Service::AllDebrid => {
            let url = format!("https://api.alldebrid.com/v4/user?agent={AGENT}");
            let v = get_json(&url, Some(token)).await?;
            if v["status"] != "success" {
                return Err(v["error"]["message"]
                    .as_str()
                    .unwrap_or("Anahtar kabul edilmedi")
                    .to_string());
            }
            let user = &v["data"]["user"];
            Ok(Account {
                service: label,
                username: user["username"].as_str().unwrap_or_default().to_string(),
                is_premium: user["isPremium"].as_bool().unwrap_or(false),
                expires_at: user["premiumUntil"].as_i64().filter(|t| *t > 0),
            })
        }
        Service::Premiumize => {
            let url = format!(
                "https://www.premiumize.me/api/account/info?{}",
                form(&[("apikey", token)])
            );
            let v = get_json(&url, None).await?;
            if v["status"] != "success" {
                return Err(v["message"]
                    .as_str()
                    .unwrap_or("Anahtar kabul edilmedi")
                    .to_string());
            }
            let until = v["premium_until"].as_i64().filter(|t| *t > 0);
            Ok(Account {
                service: label,
                username: v["customer_id"].to_string().trim_matches('"').to_string(),
                is_premium: until.is_some(),
                expires_at: until,
            })
        }
    }
}

/// "2027-01-31T12:00:00.000Z" → Unix saniye (yalnızca tarih kısmı; gün hassasiyeti yeter).
fn chrono_like_unix(s: &str) -> Option<i64> {
    let date = s.get(..10)?;
    let mut parts = date.split('-').map(|p| p.parse::<i64>().ok());
    let (y, m, d) = (parts.next()??, parts.next()??, parts.next()??);
    // Gregoryen takvimden gün sayısı (Howard Hinnant'ın days_from_civil'i).
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some((era * 146_097 + doe - 719_468) * 86_400)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_services() {
        assert_eq!(Service::parse("realdebrid"), Some(Service::RealDebrid));
        assert_eq!(Service::parse("AllDebrid"), Some(Service::AllDebrid));
        assert_eq!(Service::parse("pm"), Some(Service::Premiumize));
        assert_eq!(Service::parse("x"), None);
    }

    #[test]
    fn matches_subdomains() {
        let set: HashSet<String> = ["streamtape.com".to_string(), "dood.wf".to_string()].into();
        assert!(matches_host("streamtape.com", &set));
        assert!(matches_host("cdn.streamtape.com", &set));
        assert!(!matches_host("ok.ru", &set));
        assert!(!matches_host("com", &set));
    }

    #[test]
    fn date_to_unix() {
        assert_eq!(chrono_like_unix("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(
            chrono_like_unix("2026-12-09T10:00:00.000Z"),
            Some(1_796_774_400)
        );
    }

    #[test]
    fn merge_puts_debrid_first() {
        let resolved = StreamResult {
            stream_url: "https://a/x.m3u8".into(),
            is_hls: true,
            ..Default::default()
        };
        let extra = variant(
            Service::RealDebrid,
            "https://dl/x.1080p.mp4".into(),
            "x.1080p.mp4",
        )
        .unwrap();
        let out = merge(Some(resolved), Some(extra)).unwrap();
        assert_eq!(out.sources.len(), 2);
        assert_eq!(out.stream_url, "https://dl/x.1080p.mp4");
        assert_eq!(out.sources[0].label, "Real-Debrid · 1080p");
        assert!(!out.is_hls);
        assert!(merge(None, None).is_none());
    }
}
