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

use futures::future::{select_ok, BoxFuture, FutureExt};
use once_cell::sync::Lazy;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use serde_json::Value;

const DOH_TIMEOUT: Duration = Duration::from_secs(4);
/// The second endpoint is asked as well when the first is silent this long.
const HEDGE_AFTER: Duration = Duration::from_millis(700);
/// The system resolver's answer counts when DoH is silent this long.
const SYSTEM_AFTER: Duration = Duration::from_secs(2);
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

static RUNNING: Lazy<crate::util::SingleFlight<Option<Vec<IpAddr>>>> = Lazy::new(Default::default);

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

type Lookup = Option<(Vec<IpAddr>, u64)>;

/// One endpoint's word on a host; `Err` when it had none (blocked, down, empty).
async fn ask_endpoint(endpoint: &'static str, host: String) -> Result<Lookup, ()> {
    let res = DOH_CLIENT
        .get(endpoint)
        .query(&[("name", host.as_str()), ("type", "A")])
        .header("accept", "application/dns-json")
        .send()
        .await
        .map_err(drop)?;
    match parse_doh_answer(&res.json::<Value>().await.map_err(drop)?) {
        DohAnswer::Found(ips, ttl) => Ok(Some((ips, ttl))),
        // NXDOMAIN from a public resolver is authoritative enough; the other
        // endpoint matters only when this one gave no usable answer at all.
        DohAnswer::NxDomain => Ok(None),
        DohAnswer::Empty => Err(()),
    }
}

/// `first`, joined by `second` when it fails or is slower than [`HEDGE_AFTER`].
async fn doh_lookup(
    first: BoxFuture<'static, Result<Lookup, ()>>,
    second: BoxFuture<'static, Result<Lookup, ()>>,
) -> Lookup {
    let mut first = first;
    match tokio::time::timeout(HEDGE_AFTER, &mut first).await {
        Ok(Ok(answer)) => answer,
        Ok(Err(())) => second.await.ok().flatten(),
        Err(_) => select_ok([first, second])
            .await
            .ok()
            .and_then(|(answer, _)| answer),
    }
}

/// The DoH answer, or the system resolver's when DoH has none. A network that
/// blocks both endpoints must not use up the page client's 4 s to connect: from
/// [`SYSTEM_AFTER`] on, whichever answers first is taken.
async fn with_system(
    doh: BoxFuture<'static, Lookup>,
    system: BoxFuture<'static, Option<Vec<IpAddr>>>,
) -> Lookup {
    let mut doh = doh;
    let mut system = system.map(|ips| Some((ips?, MIN_TTL))).boxed();
    match tokio::time::timeout(SYSTEM_AFTER, &mut doh).await {
        Ok(Some(found)) => return Some(found),
        Ok(None) => return system.await,
        Err(_) => {}
    }
    tokio::select! {
        found = &mut doh => match found {
            Some(found) => Some(found),
            None => system.await,
        },
        found = &mut system => match found {
            Some(found) => Some(found),
            None => doh.await,
        },
    }
}

async fn system_lookup(host: String) -> Option<Vec<IpAddr>> {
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
        return system_lookup(key).await;
    }
    // A page's parallel requests to a new host share one lookup, and its answer
    // is kept even when the request that started it has given up.
    RUNNING.run(&key, look_up(key.clone())).await.flatten()
}

async fn look_up(key: String) -> Option<Vec<IpAddr>> {
    let ask = |endpoint| ask_endpoint(endpoint, key.clone()).boxed();
    let doh = doh_lookup(ask(DOH_ENDPOINTS[0]), ask(DOH_ENDPOINTS[1]));
    let (ips, ttl) = with_system(doh.boxed(), system_lookup(key.clone()).boxed()).await?;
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

    fn after<T: Send + 'static>(ms: u64, answer: T) -> BoxFuture<'static, T> {
        async move {
            tokio::time::sleep(Duration::from_millis(ms)).await;
            answer
        }
        .boxed()
    }

    fn found(last: u8) -> Lookup {
        Some((vec![IpAddr::from([203, 0, 113, last])], 300))
    }

    /// 1.1.1.1 engelli ağ: ikinci sunucu ilkinin 3 sn'lik zaman aşımını beklemez.
    #[tokio::test]
    async fn silent_first_endpoint_is_hedged() {
        let started = Instant::now();
        let answer = doh_lookup(after(3000, Err(())), after(50, Ok(found(2)))).await;
        assert_eq!(answer, found(2));
        assert!(started.elapsed() < Duration::from_millis(1500));
        // İlki yanıt verirse onunki geçerli; NXDOMAIN de yanıttır.
        assert_eq!(
            doh_lookup(after(10, Ok(found(1))), after(0, Ok(found(2)))).await,
            found(1)
        );
        assert_eq!(
            doh_lookup(after(10, Ok(None)), after(0, Ok(found(2)))).await,
            None
        );
    }

    /// İkisi de engelliyse sistem çözümleyicisi sayfa istemcisinin 4 sn'si dolmadan yanıtlar.
    #[tokio::test]
    async fn system_resolver_steps_in_while_doh_is_silent() {
        let system = |ms| after(ms, Some(vec![IpAddr::from([198, 51, 100, 1])]));
        let started = Instant::now();
        let doh = doh_lookup(after(3000, Err(())), after(3000, Err(())));
        let answer = with_system(doh.boxed(), system(20)).await.unwrap();
        assert_eq!(answer, (vec![IpAddr::from([198, 51, 100, 1])], MIN_TTL));
        assert!(started.elapsed() < Duration::from_millis(3000));
        // DoH yanıt veriyorsa (engelli sayfa gösteren) sistem yanıtı kullanılmaz.
        assert_eq!(with_system(after(300, found(1)), system(0)).await, found(1));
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
