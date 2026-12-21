//! DNS-over-HTTPS resolver for the shared HTTP client.
//!
//! Some ISPs answer queries for streaming CDNs with NXDOMAIN or a block page,
//! even though the hosts resolve on public resolvers. Like a browser's
//! "secure DNS" setting, names are resolved over HTTPS (Cloudflare, then
//! Google), cached, and the system resolver is the last resort.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use serde_json::Value;

const DOH_TIMEOUT: Duration = Duration::from_secs(4);
const MIN_TTL: u64 = 60;
const MAX_TTL: u64 = 600;
/// Above this many names, expired answers are thrown out before a new one is
/// kept. A long session meets a new CDN host with nearly every title, and
/// nothing else ever removed them.
const CACHE_SWEEP_AT: usize = 256;

/// DoH endpoints addressed by IP, so they never depend on the system resolver.
const DOH_ENDPOINTS: [&str; 2] = ["https://1.1.1.1/dns-query", "https://8.8.8.8/resolve"];

static DOH_CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    reqwest::Client::builder()
        .timeout(DOH_TIMEOUT)
        .connect_timeout(Duration::from_secs(3))
        .build()
        .expect("failed to build DoH client")
});

type Resolved = (Vec<IpAddr>, Instant);
static CACHE: Lazy<Mutex<HashMap<String, Resolved>>> = Lazy::new(|| Mutex::new(HashMap::new()));

#[derive(Debug, Default, Clone, Copy)]
pub struct DohResolver;

#[derive(Debug, PartialEq)]
enum DohAnswer {
    /// A records and the TTL to keep them for (clamped).
    Found(Vec<IpAddr>, u64),
    NxDomain,
    Empty,
}

/// Reads a `application/dns-json` reply (Cloudflare / Google format).
fn parse_doh_answer(json: &Value) -> DohAnswer {
    let answers = json
        .get("Answer")
        .and_then(|a| a.as_array())
        .map(Vec::as_slice)
        .unwrap_or_default();
    let mut ttl = MAX_TTL;
    let ips: Vec<IpAddr> = answers
        .iter()
        .filter(|a| a.get("type").and_then(|t| t.as_u64()) == Some(1))
        .filter_map(|a| {
            if let Some(t) = a.get("TTL").and_then(|t| t.as_u64()) {
                ttl = ttl.min(t);
            }
            a.get("data")?.as_str()?.parse().ok()
        })
        .collect();
    if !ips.is_empty() {
        return DohAnswer::Found(ips, ttl.clamp(MIN_TTL, MAX_TTL));
    }
    if json.get("Status").and_then(|s| s.as_u64()) == Some(3) {
        return DohAnswer::NxDomain;
    }
    DohAnswer::Empty
}

async fn doh_lookup(host: &str) -> Option<(Vec<IpAddr>, u64)> {
    for endpoint in DOH_ENDPOINTS {
        let res = DOH_CLIENT
            .get(endpoint)
            .query(&[("name", host), ("type", "A")])
            .header("accept", "application/dns-json")
            .send()
            .await;
        let Ok(res) = res else { continue };
        let Ok(json) = res.json::<Value>().await else {
            continue;
        };
        match parse_doh_answer(&json) {
            DohAnswer::Found(ips, ttl) => return Some((ips, ttl)),
            // NXDOMAIN from a public resolver is authoritative enough; try the
            // next endpoint only when this one gave no usable answer at all.
            DohAnswer::NxDomain => return None,
            DohAnswer::Empty => {}
        }
    }
    None
}

async fn system_lookup(host: &str) -> Option<Vec<IpAddr>> {
    let addrs = tokio::net::lookup_host((host, 0)).await.ok()?;
    let ips: Vec<IpAddr> = addrs.map(|a| a.ip()).collect();
    (!ips.is_empty()).then_some(ips)
}

pub async fn resolve_host(host: &str) -> Option<Vec<IpAddr>> {
    let key = host.to_ascii_lowercase();
    if let Some((ips, expires)) = CACHE.lock().ok()?.get(&key).cloned() {
        if Instant::now() < expires {
            return Some(ips);
        }
    }
    if key == "localhost" || key.ends_with(".localhost") {
        return system_lookup(host).await;
    }
    let (ips, ttl) = match doh_lookup(&key).await {
        Some(found) => found,
        None => (system_lookup(host).await?, MIN_TTL),
    };
    if let Ok(mut cache) = CACHE.lock() {
        let now = Instant::now();
        if cache.len() >= CACHE_SWEEP_AT {
            cache.retain(|_, (_, expires)| now < *expires);
        }
        cache.insert(key, (ips.clone(), now + Duration::from_secs(ttl)));
    }
    Some(ips)
}

impl Resolve for DohResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            match resolve_host(&host).await {
                Some(ips) => {
                    let addrs: Addrs = Box::new(ips.into_iter().map(|ip| SocketAddr::new(ip, 0)));
                    Ok(addrs)
                }
                None => Err(format!("could not resolve {host}").into()),
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn doh_answer_keeps_a_records_and_smallest_ttl() {
        let reply = json!({
            "Status": 0,
            "Answer": [
                {"name": "cdn.example", "type": 5, "TTL": 5, "data": "alias.example."},
                {"name": "alias.example", "type": 1, "TTL": 300, "data": "203.0.113.7"},
                {"name": "alias.example", "type": 1, "TTL": 120, "data": "203.0.113.8"}
            ]
        });
        assert_eq!(
            parse_doh_answer(&reply),
            DohAnswer::Found(
                vec![
                    "203.0.113.7".parse().unwrap(),
                    "203.0.113.8".parse().unwrap()
                ],
                120
            )
        );
    }

    #[test]
    fn doh_ttl_is_clamped() {
        let short = json!({"Answer": [{"type": 1, "TTL": 3, "data": "198.51.100.1"}]});
        let long = json!({"Answer": [{"type": 1, "TTL": 86400, "data": "198.51.100.1"}]});
        let none = json!({"Answer": [{"type": 1, "data": "198.51.100.1"}]});
        let ip: IpAddr = "198.51.100.1".parse().unwrap();
        assert_eq!(
            parse_doh_answer(&short),
            DohAnswer::Found(vec![ip], MIN_TTL)
        );
        assert_eq!(parse_doh_answer(&long), DohAnswer::Found(vec![ip], MAX_TTL));
        assert_eq!(parse_doh_answer(&none), DohAnswer::Found(vec![ip], MAX_TTL));
    }

    #[test]
    fn doh_nxdomain_and_empty_replies() {
        assert_eq!(parse_doh_answer(&json!({"Status": 3})), DohAnswer::NxDomain);
        assert_eq!(
            parse_doh_answer(&json!({"Status": 0, "Answer": []})),
            DohAnswer::Empty
        );
        // Bozuk adres ya da yanlış tür sayılmaz.
        assert_eq!(
            parse_doh_answer(&json!({"Status": 2, "Answer": [
                {"type": 1, "data": "blok-sayfasi"},
                {"type": 28, "data": "2001:db8::1"}
            ]})),
            DohAnswer::Empty
        );
        assert_eq!(parse_doh_answer(&json!("garip")), DohAnswer::Empty);
    }
}
