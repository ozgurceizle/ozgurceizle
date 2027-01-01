//! Sağlayıcı sağlığı: her sitenin son denemeleri, devre kesici ve puan.
//!
//! - **Devre kesici:** bir site üst üste [`TRIP_AFTER`] kez zaman aşımına
//!   veya hata verirse 90 sn dinlenir. Sure ikiye katlanir (en cok 10 dk).
//! - **Cloudflare engeli:** sitenin isteği Cloudflare doğrulamasına takılır
//!   (gizli tarayıcı penceresi de geçemezse) ve liste boş dönerse site hemen
//!   [`BLOCKED_COOLDOWN`] boyunca dinlenir: her açılışta boşuna denenip
//!   sistemi yormaz. Süre dolunca yine tek istekle denenir.
//! - **Puan:** son denemelerin başarı oranı (az denemede 1'e yakın başlar) ve
//!   doğrulanmış kaynağa kadar geçen süre. Oynatmada kaynaklar bu puana göre
//!   sıralanır; yeni açılan site öğrenilene kadar ortada durur.
//!
//! Kayıtlar diske yazılır (`provider-health.json`); uygulama yeniden açılınca
//! öğrenilen sıra kaybolmaz. Hiçbir şey dışarı gönderilmez.

use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};

/// Bu kadar art arda sert hatadan sonra site dinlenmeye alınır.
pub const TRIP_AFTER: u32 = 3;
const BASE_COOLDOWN: Duration = Duration::from_secs(90);
const MAX_COOLDOWN: Duration = Duration::from_secs(600);
/// Cloudflare engeline takılan site bu kadar sorulmaz.
pub const BLOCKED_COOLDOWN: Duration = Duration::from_secs(24 * 60 * 60);
/// Puan için tutulan son deneme sayısı.
const WINDOW: usize = 30;
/// Bundan eski denemeler puana girmez.
const MAX_AGE: Duration = Duration::from_secs(14 * 24 * 60 * 60);
const SAVE_EVERY: Duration = Duration::from_secs(30);
const FILE: &str = "provider-health.json";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub enum Kind {
    /// Liste (arama, popüler): sert hata devre kesiciyi besler.
    Listing,
    /// Oynatma: yalnız puanı etkiler (tek bir ölü video siteyi kapatmasın).
    Playback,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Event {
    /// Unix saniyesi.
    at: u64,
    ok: bool,
    ms: u32,
    kind: Kind,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Site {
    events: VecDeque<Event>,
    /// Art arda sert hata sayısı.
    strikes: u32,
    /// Kaç kez dinlenmeye alındı (bekleme süresi bununla büyür).
    trips: u32,
    /// Bu Unix saniyesine kadar sorulmaz.
    open_until: u64,
    /// Bekleme bitti, deneme isteği yolda.
    #[serde(skip)]
    probing: bool,
    #[serde(skip)]
    generation: u64,
    /// Son dinlenme Cloudflare engeli yüzünden.
    #[serde(default)]
    blocked: bool,
    /// Bu denemede bir istek Cloudflare doğrulamasına takıldı.
    #[serde(skip)]
    block_seen: bool,
}

// Providers often collapse transport errors into empty vectors. Track
// errors per call so concurrent queries cannot poison one another.
#[derive(Clone, Copy, Default)]
enum Failure {
    #[default]
    None,
    Permanent,
    Transient,
}

tokio::task_local! {
    static FAILURE: std::cell::Cell<Failure>;
    /// Şu an hangi sitenin adına istek atılıyor (net.rs engeli ona yazar).
    static CURRENT: &'static str;
    static UNRECORDED: ();
}

/// A paired TV chooses the page it asks about, so its failures must not rest a
/// site for the app's own user: nothing inside `fut` is recorded.
pub async fn unrecorded<F: std::future::Future>(fut: F) -> F::Output {
    UNRECORDED.scope((), fut).await
}

pub fn is_unrecorded() -> bool {
    UNRECORDED.try_with(|()| ()).is_ok()
}

/// Carries [`unrecorded`] into a spawned task, which does not see the caller's scope.
pub fn inherit<F: std::future::Future>(fut: F) -> impl std::future::Future<Output = F::Output> {
    let quiet = is_unrecorded();
    async move {
        if quiet {
            unrecorded(fut).await
        } else {
            fut.await
        }
    }
}

/// `fut` içindeki ağ istekleri `id` sitesi adına sayılır.
pub async fn scope<F: std::future::Future>(id: &'static str, fut: F) -> F::Output {
    FAILURE
        .scope(Default::default(), CURRENT.scope(id, fut))
        .await
}

pub fn mark_transient() {
    let _ = FAILURE.try_with(|f| f.set(Failure::Transient));
}

pub fn mark_error() {
    let _ = FAILURE.try_with(|f| {
        if matches!(f.get(), Failure::None) {
            f.set(Failure::Permanent);
        }
    });
}

pub fn transient() -> bool {
    matches!(
        FAILURE.try_with(std::cell::Cell::get),
        Ok(Failure::Transient)
    )
}

pub fn failed() -> bool {
    matches!(
        FAILURE.try_with(std::cell::Cell::get),
        Ok(Failure::Permanent | Failure::Transient)
    )
}

/// net.rs: o anki sitenin isteği Cloudflare doğrulamasını geçemedi.
pub fn note_blocked() {
    mark_error();
    if is_unrecorded() {
        return;
    }
    let Ok(id) = CURRENT.try_with(|id| *id) else {
        return;
    };
    if let Ok(mut st) = STATE.lock() {
        st.sites.entry(id.to_string()).or_default().block_seen = true;
    }
}

/// Bu sitenin son denemesinde Cloudflare engeli görüldü mü?
pub fn block_seen(id: &str) -> bool {
    STATE
        .lock()
        .ok()
        .and_then(|st| st.sites.get(id).map(|s| s.block_seen))
        .unwrap_or(false)
}

#[derive(Default)]
struct State {
    sites: HashMap<String, Site>,
    path: Option<PathBuf>,
    saved_at: u64,
    dirty: bool,
}

static STATE: Lazy<Mutex<State>> = Lazy::new(Default::default);

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn cooldown(trips: u32) -> u64 {
    let secs = BASE_COOLDOWN.as_secs() << trips.saturating_sub(1).min(8);
    secs.min(MAX_COOLDOWN.as_secs())
}

/// Read-only prefilter. Reserve the probe only after selecting candidates.
pub fn allow(id: &str) -> bool {
    let Ok(st) = STATE.lock() else { return true };
    match st.sites.get(id) {
        None => true,
        Some(site) => !site.probing && (site.strikes < TRIP_AFTER || now() >= site.open_until),
    }
}

pub struct Permit {
    id: String,
    generation: u64,
    started: std::time::Instant,
    probe: bool,
}

pub fn admit(id: &str) -> Option<Permit> {
    admit_at(id, now())
}

fn admit_at(id: &str, t: u64) -> Option<Permit> {
    let mut st = STATE.lock().ok()?;
    let site = st.sites.entry(id.to_owned()).or_default();
    let probe = site.strikes >= TRIP_AFTER;
    if site.probing || (probe && t < site.open_until) {
        return None;
    }
    site.probing = probe;
    Some(Permit {
        id: id.to_owned(),
        generation: site.generation,
        started: std::time::Instant::now(),
        probe,
    })
}

impl Permit {
    /// A successful response includes valid empty results.
    pub fn finish(self, success: bool) {
        self.complete(Kind::Listing, success, success);
    }

    pub fn finish_playback(self, success: bool) {
        self.complete(Kind::Playback, success, success);
    }

    /// A healthy site with no source is less useful for playback.
    pub fn finish_empty_playback(self) {
        self.complete(Kind::Playback, false, true);
    }

    fn complete(mut self, kind: Kind, success: bool, healthy: bool) {
        // Dropping the permit still gives a probe back.
        if is_unrecorded() {
            return;
        }
        update(
            &self.id,
            kind,
            success,
            self.started.elapsed(),
            now(),
            Some(self.generation),
            healthy,
        );
        self.probe = false;
    }
}

// A cancelled hedge must release its probe without counting as a failure.
impl Drop for Permit {
    fn drop(&mut self) {
        if !self.probe {
            return;
        }
        let Ok(mut st) = STATE.lock() else { return };
        if let Some(site) = st.sites.get_mut(&self.id) {
            if site.generation == self.generation {
                site.probing = false;
            }
        }
    }
}

#[cfg(test)]
fn allow_at(id: &str, t: u64) -> bool {
    let Some(mut permit) = admit_at(id, t) else {
        return false;
    };
    permit.probe = false;
    true
}

pub fn record(id: &str, kind: Kind, ok: bool, elapsed: Duration) {
    record_at(id, kind, ok, elapsed, now());
}

fn record_at(id: &str, kind: Kind, ok: bool, elapsed: Duration, t: u64) {
    update(id, kind, ok, elapsed, t, None, ok);
}

fn update(
    id: &str,
    kind: Kind,
    ok: bool,
    elapsed: Duration,
    t: u64,
    generation: Option<u64>,
    healthy: bool,
) {
    let Ok(mut st) = STATE.lock() else { return };
    let site = st.sites.entry(id.to_string()).or_default();
    // Older concurrent calls cannot extend cooldown or settle a later probe.
    if generation.is_some_and(|g| g != site.generation) {
        return;
    }
    site.events.push_back(Event {
        at: t,
        ok,
        ms: elapsed.as_millis().min(u32::MAX as u128) as u32,
        kind,
    });
    while site.events.len() > WINDOW {
        site.events.pop_front();
    }
    let blocked_now = std::mem::take(&mut site.block_seen);
    if kind == Kind::Listing || generation.is_some() {
        if site.probing {
            site.generation += 1;
        }
        site.probing = false;
        if healthy {
            site.strikes = 0;
            site.trips = 0;
            site.open_until = 0;
            site.blocked = false;
        } else if blocked_now {
            // Cloudflare engeli: üç deneme beklemeden uzun dinlenme.
            site.strikes = site.strikes.max(TRIP_AFTER);
            site.generation += 1;
            site.trips += 1;
            site.blocked = true;
            site.open_until = t + BLOCKED_COOLDOWN.as_secs();
        } else {
            site.strikes += 1;
            if site.strikes >= TRIP_AFTER {
                site.generation += 1;
                site.trips += 1;
                site.open_until = t + cooldown(site.trips);
            }
        }
    }
    st.dirty = true;
}

/// 0–1: higher is better. Unknown providers sit at 0.7 so a new site is tried
/// before known-bad ones and after known-good ones.
pub fn score(id: &str) -> f64 {
    score_at(id, now())
}

fn score_at(id: &str, t: u64) -> f64 {
    let Ok(st) = STATE.lock() else { return 0.7 };
    let Some(site) = st.sites.get(id) else {
        return 0.7;
    };
    let recent: Vec<&Event> = site
        .events
        .iter()
        .filter(|e| t.saturating_sub(e.at) <= MAX_AGE.as_secs())
        .collect();
    // Beta(2.1, 0.9) prior: 0.7 with no data, moves with every attempt.
    let ok = recent.iter().filter(|e| e.ok).count() as f64;
    let rate = (ok + 2.1) / (recent.len() as f64 + 3.0);
    let fast: Vec<u32> = recent
        .iter()
        .filter(|e| e.ok && e.kind == Kind::Playback)
        .map(|e| e.ms)
        .collect();
    // Up to 0.15 off for a slow site (8 s and more to a verified source).
    let slowness = if fast.is_empty() {
        0.0
    } else {
        let avg = fast.iter().map(|&m| m as f64).sum::<f64>() / fast.len() as f64;
        (avg / 8000.0).min(1.0) * 0.15
    };
    let resting = if site.strikes >= TRIP_AFTER && t < site.open_until {
        0.5
    } else {
        0.0
    };
    (rate - slowness - resting).clamp(0.0, 1.0)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthInfo {
    pub id: String,
    pub score: f64,
    pub tries: usize,
    pub resting_secs: u64,
    /// Cloudflare engeli yüzünden dinleniyor.
    pub blocked: bool,
}

/// Every known provider's state, for the settings screen and `massprobe`.
pub fn snapshot() -> Vec<HealthInfo> {
    let t = now();
    let ids: Vec<String> = STATE
        .lock()
        .map(|st| st.sites.keys().cloned().collect())
        .unwrap_or_default();
    let mut list: Vec<HealthInfo> = ids
        .into_iter()
        .map(|id| {
            let (tries, resting_secs, blocked) = STATE
                .lock()
                .ok()
                .and_then(|st| {
                    let s = st.sites.get(&id)?;
                    let rest = if s.strikes >= TRIP_AFTER {
                        s.open_until.saturating_sub(t)
                    } else {
                        0
                    };
                    Some((s.events.len(), rest, s.blocked && rest > 0))
                })
                .unwrap_or((0, 0, false));
            HealthInfo {
                score: score_at(&id, t),
                id,
                tries,
                resting_secs,
                blocked,
            }
        })
        .collect();
    list.sort_by(|a, b| b.score.total_cmp(&a.score).then(a.id.cmp(&b.id)));
    list
}

/// Loads the saved state; call once at startup with the app data folder.
pub fn load(dir: Option<PathBuf>) {
    let Some(dir) = dir else { return };
    let path = dir.join(FILE);
    let saved: HashMap<String, Site> = std::fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    if let Ok(mut st) = STATE.lock() {
        for (id, mut site) in saved {
            // Migrate the old six-hour network backoff.
            if !site.blocked {
                site.open_until = site.open_until.min(now() + MAX_COOLDOWN.as_secs());
            }
            st.sites.entry(id).or_insert(site);
        }
        st.path = Some(path);
    }
}

/// Writes the state now if it changed (startup check results).
pub fn save_now() {
    if let Ok(mut st) = STATE.lock() {
        st.saved_at = 0;
    }
    save_if_due();
}

/// Writes the state when it changed and the last write is old enough.
pub fn save_if_due() {
    let (path, text) = {
        let Ok(mut st) = STATE.lock() else { return };
        let t = now();
        if !st.dirty || t.saturating_sub(st.saved_at) < SAVE_EVERY.as_secs() {
            return;
        }
        let Some(path) = st.path.clone() else { return };
        let Ok(text) = serde_json::to_string(&st.sites) else {
            return;
        };
        st.dirty = false;
        st.saved_at = t;
        (path, text)
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = crate::util::write_atomic(&path, text.as_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;

    // Each test uses its own provider id: the state is shared.

    #[test]
    fn breaker_opens_and_lets_one_probe_through() {
        let id = "t-breaker";
        let t = 1_000_000;
        for _ in 0..TRIP_AFTER {
            assert!(allow_at(id, t));
            record_at(id, Kind::Listing, false, Duration::from_secs(8), t);
        }
        assert!(!allow_at(id, t + 60), "dinlenmede sorulmamalı");
        let after = t + cooldown(1) + 1;
        assert!(allow_at(id, after), "süre dolunca bir deneme geçer");
        assert!(!allow_at(id, after), "ikinci deneme beklemeli");
        record_at(id, Kind::Listing, true, Duration::from_secs(1), after);
        assert!(allow_at(id, after + 1));
    }

    #[tokio::test]
    async fn cloudflare_block_rests_a_site_at_once() {
        let id = "t-cloudflare";
        let t = 3_000_000;
        scope(id, async { note_blocked() }).await;
        assert!(block_seen(id));
        record_at(id, Kind::Listing, false, Duration::from_secs(2), t);
        assert!(!block_seen(id), "işaret bir denemede tüketilir");
        assert!(!allow_at(id, t + 6 * 3600), "tek engelde uzun dinlenme");
        assert!(allow_at(id, t + BLOCKED_COOLDOWN.as_secs() + 1));
        record_at(
            id,
            Kind::Listing,
            true,
            Duration::from_secs(1),
            t + BLOCKED_COOLDOWN.as_secs() + 1,
        );
        assert!(
            allow_at(id, t + BLOCKED_COOLDOWN.as_secs() + 2),
            "başarılı deneme siteyi geri getirir"
        );
    }

    #[test]
    fn note_outside_a_scope_is_ignored() {
        note_blocked();
    }

    #[test]
    fn cancelled_probe_and_late_results() {
        let id = "t-cancel";
        let late = admit_at(id, 100).unwrap();
        for _ in 0..TRIP_AFTER {
            record_at(id, Kind::Listing, false, Duration::ZERO, 100);
        }
        late.finish(true);
        assert!(admit_at(id, 101).is_none());
        let t = 100 + cooldown(1);
        let probe = admit_at(id, t).unwrap();
        assert!(admit_at(id, t).is_none());
        drop(probe);
        admit_at(id, t).unwrap().finish(true);
        assert!(admit_at(id, t).is_some());
    }

    #[tokio::test]
    async fn empty_answers_are_healthy_and_errors_are_scoped() {
        let id = "t-empty";
        scope(id, async {
            mark_transient();
            assert!(transient() && failed());
        })
        .await;
        for _ in 0..=TRIP_AFTER {
            let permit = admit(id).unwrap();
            let ok = scope(id, async { !failed() }).await;
            permit.finish(ok);
        }
        assert!(allow(id));
    }

    #[test]
    fn cooldown_grows_and_caps() {
        assert_eq!(cooldown(1), 90);
        assert_eq!(cooldown(2), 180);
        assert_eq!(cooldown(3), 360);
        assert_eq!(cooldown(9), 600);
    }

    #[test]
    fn playback_failures_lower_score_but_never_trip() {
        let id = "t-playback";
        let t = 2_000_000;
        assert!((score_at(id, t) - 0.7).abs() < 1e-9);
        for _ in 0..6 {
            record_at(id, Kind::Playback, false, Duration::from_secs(5), t);
        }
        assert!(score_at(id, t) < 0.3);
        assert!(allow_at(id, t));
    }

    #[test]
    fn good_fast_site_beats_good_slow_site() {
        let t = 3_000_000;
        for _ in 0..5 {
            record_at(
                "t-fast",
                Kind::Playback,
                true,
                Duration::from_millis(900),
                t,
            );
            record_at(
                "t-slow",
                Kind::Playback,
                true,
                Duration::from_millis(9000),
                t,
            );
        }
        assert!(score_at("t-fast", t) > score_at("t-slow", t));
        assert!(score_at("t-fast", t) > 0.7);
    }

    #[test]
    fn old_events_are_forgotten() {
        let id = "t-old";
        let t = 4_000_000;
        for _ in 0..5 {
            record_at(id, Kind::Playback, false, Duration::from_secs(1), t);
        }
        let later = t + MAX_AGE.as_secs() + 10;
        assert!((score_at(id, later) - 0.7).abs() < 1e-9);
    }
}
