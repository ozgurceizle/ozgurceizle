//! Runs all providers in parallel, merges duplicate titles into a single card
//! (`alternate_matches`), combines stream variants across providers and keeps
//! only reachable sources.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures::future::join_all;
use futures::stream::{FuturesUnordered, StreamExt};
use futures::FutureExt;
use reqwest::header::{ORIGIN, RANGE, REFERER};
use tokio::sync::Mutex;
use url::Url;

use crate::health;
use crate::matching::{self, Identity};
use crate::models::{
    AlternateMatch, EpisodeItem, MediaItem, MediaType, ProviderInfo, StreamResult, StreamVariant,
};
use crate::net;
use crate::providers::trait_def::MediaProvider;
use crate::providers::{
    animecix::AnimecixProvider,
    animeizle::AnimeizleProvider,
    anizm::AnizmProvider,
    archive::ArchiveProvider,
    atv::AtvProvider,
    belgeselx::BelgeselxProvider,
    ddizi::DdiziProvider,
    diziasya::DiziasyaProvider,
    dizifilmizle::DizifilmizleProvider,
    dizifon::DizifonProvider,
    dizilla::DizillaProvider,
    dizipub::DizipubProvider,
    dizirella::DizirellaProvider,
    diziyou::DiziyouProvider,
    dramakolik::DramaKolikProvider,
    drfilm::DrfilmProvider,
    filmkovasi::FilmkovasiProvider,
    filmmodu::FilmmoduProvider,
    hdfilmcehennemi::{self, HdfilmcehennemiProvider},
    hdfilmvip::HdfilmVipProvider,
    izlemovie::IzleMovieProvider,
    jetfilm::JetfilmProvider,
    kanald::KanaldProvider,
    koreanturk::KoreanturkProvider,
    kultfilmler::KultfilmlerProvider,
    legal::LegalArchiveProvider,
    puhutv::PuhutvProvider,
    rarefilmm::RarefilmmProvider,
    showtv::ShowtvProvider,
    sinemaizle::SinemaizleProvider,
    startv::StartvProvider,
    tranimeizle::TranimeizleProvider,
    turkceanime::TurkceanimeProvider,
    tv2::Tv2Provider,
    tv8::Tv8Provider,
    youtube::YoutubeProvider,
};
use crate::sites::SendSite;

const POPULAR_CACHE_TTL: Duration = Duration::from_secs(5 * 60);
const SEARCH_TIMEOUT: Duration = Duration::from_secs(8);
const POPULAR_TIMEOUT: Duration = Duration::from_secs(10);
/// After a front page that came in past the soft limit, how long the others get.
const LATE_GRACE: Duration = Duration::from_millis(600);
const EXTRACT_TIMEOUT: Duration = Duration::from_secs(20);
const REACH_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_MERGED_PROVIDERS: usize = 4;
const HEDGE_DELAY: Duration = Duration::from_secs(4);
/// Resolved streams are reused this long (source picker, reopening, next episode).
const STREAM_CACHE_TTL: Duration = Duration::from_secs(8 * 60);
/// At most this many resolved streams are kept (prefetches add up quickly).
const STREAM_CACHE_MAX: usize = 48;
/// The same search (going back to the results, retyping) reuses the answer
/// this long instead of asking every site again.
const SEARCH_CACHE_TTL: Duration = Duration::from_secs(3 * 60);
const SEARCH_CACHE_MAX: usize = 24;
/// Longer queries are cut: no title is this long and sites reject huge URLs.
const MAX_QUERY_CHARS: usize = 120;

type Provider = Arc<dyn MediaProvider>;

type ListingReceiver = tokio::sync::watch::Receiver<Option<Vec<MediaItem>>>;
#[derive(Default)]
struct Listings {
    popular: Option<(Instant, Vec<MediaItem>)>,
    search: HashMap<String, (Instant, Vec<MediaItem>)>,
    running: HashMap<Option<String>, ListingReceiver>,
}

pub struct Aggregator {
    providers: Vec<Provider>,
    listings: Arc<Mutex<Listings>>,
    soft_limit: Duration,
    stream_cache: Mutex<HashMap<String, (Instant, StreamResult)>>,
    /// One resolve per stream at a time: a prefetch and a click on "Oynat"
    /// share the work instead of asking every site twice.
    stream_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

impl Default for Aggregator {
    fn default() -> Self {
        Self::new()
    }
}

impl Aggregator {
    pub fn new() -> Self {
        // Not queried; their code stays in providers/ in case the sites recover:
        // - cizgimax: mostly Dzen-only / 502 RubyVidHub
        // - dizipal: site down, no successor domain
        // - filmekseni: stream host answers 403 to everyone
        // - filmizle: domain redirects to another site
        // - fullhdfilm: site challenges the app's client
        // - hdfilmcenneti: connection reset
        // - hdfilmizle: stream hosts do not resolve
        // Keep `RETIRED` in the registry tests and web/src/sourceNames.ts in step.
        let mut providers: Vec<Provider> = vec![
            Arc::new(KultfilmlerProvider),
            Arc::new(JetfilmProvider),
            Arc::new(FilmmoduProvider),
            Arc::new(HdfilmVipProvider),
            Arc::new(DrfilmProvider),
            Arc::new(FilmkovasiProvider),
            Arc::new(DiziyouProvider),
            Arc::new(SinemaizleProvider),
            Arc::new(crate::providers::infilmizle::InfilmizleProvider),
            Arc::new(crate::providers::filmcix::FilmcixProvider),
            Arc::new(crate::providers::filmanya::FilmanyaProvider),
            Arc::new(crate::providers::blender::BlenderProvider),
            Arc::new(crate::providers::filmizleyin::FilmizleyinProvider),
            Arc::new(PuhutvProvider),
            Arc::new(ShowtvProvider),
            Arc::new(KanaldProvider),
            Arc::new(AtvProvider),
            Arc::new(StartvProvider),
            Arc::new(Tv2Provider),
            Arc::new(Tv8Provider),
            Arc::new(DizifonProvider),
            Arc::new(DizipubProvider),
            Arc::new(DizillaProvider),
            Arc::new(DizifilmizleProvider),
            Arc::new(IzleMovieProvider),
            Arc::new(DizirellaProvider),
            Arc::new(DdiziProvider),
            Arc::new(KoreanturkProvider),
            Arc::new(DiziasyaProvider),
            Arc::new(DramaKolikProvider),
            Arc::new(TranimeizleProvider),
            Arc::new(AnimecixProvider),
            Arc::new(AnizmProvider),
            Arc::new(AnimeizleProvider),
            Arc::new(TurkceanimeProvider),
            Arc::new(BelgeselxProvider),
            Arc::new(RarefilmmProvider),
            Arc::new(ArchiveProvider),
            Arc::new(LegalArchiveProvider),
            Arc::new(YoutubeProvider),
            Arc::new(crate::providers::nowtv::NowTv),
            Arc::new(crate::providers::minikago::MinikaGo),
            Arc::new(crate::providers::trtcocuk::TrtCocuk),
        ];
        // filmmakinesi kaldırıldı: Cloudflare doğrulaması gizli pencerede de geçilemiyordu.
        // hdfilmcehennemi doğrulama penceresi WebKit kimliğiyle açıldığından geri eklendi.
        if crate::cloudflare::is_cf_webview_supported() {
            crate::cloudflare::register_cf_host(hdfilmcehennemi::CF_HOST);
            providers.push(Arc::new(HdfilmcehennemiProvider));
        }
        // Stable sort keeps the declared order inside each priority tier.
        providers.sort_by_key(|p| p.priority());
        Self {
            providers,
            listings: Arc::default(),
            soft_limit: Duration::from_millis(2200),
            stream_cache: Mutex::new(HashMap::new()),
            stream_locks: Mutex::new(HashMap::new()),
        }
    }

    #[cfg(test)]
    pub(crate) fn with_providers(providers: Vec<Provider>) -> Self {
        Self {
            providers,
            ..Self::new()
        }
    }

    pub fn provider_infos(&self) -> Vec<ProviderInfo> {
        self.providers
            .iter()
            .map(|p| ProviderInfo {
                id: p.id().into(),
                name: p.name().into(),
                supports_series: p.supports_series(),
            })
            .collect()
    }

    fn find(&self, id_or_name: &str) -> Option<Provider> {
        let key = id_or_name.trim();
        self.providers
            .iter()
            .find(|p| p.id().eq_ignore_ascii_case(key) || p.name().eq_ignore_ascii_case(key))
            .cloned()
    }

    fn provider_for(&self, provider_id: &str, provider_name: &str) -> Option<Provider> {
        self.find(provider_id).or_else(|| self.find(provider_name))
    }

    /// For an item that came back from a TV (kopru.rs): every address must be a
    /// page of the provider it names. One that is not is dropped, so playback
    /// goes on with the other sites or a title search instead of opening it.
    pub fn keep_own_pages(&self, item: &mut MediaItem) {
        let own = |id: &str, name: &str, url: &str| {
            self.provider_for(id, name)
                .is_some_and(|p| crate::sites::belongs(p.id(), url))
        };
        if !own(&item.provider_id, &item.provider_name, &item.url) {
            item.provider_id.clear();
            item.provider_name.clear();
            item.url.clear();
        }
        item.alternate_matches
            .retain(|a| own(&a.provider_id, &a.provider_name, &a.url));
    }

    // ---------------------------------------------------------------- listing

    pub async fn search_all(&self, query: &str) -> Vec<MediaItem> {
        let query = clamp_query(query);
        if query.is_empty() {
            return Vec::new();
        }
        self.list(Some(query.to_owned()), false).await
    }

    pub async fn popular_all(&self, force_refresh: bool) -> Vec<MediaItem> {
        self.list(None, force_refresh).await
    }

    async fn list(&self, query: Option<String>, force: bool) -> Vec<MediaItem> {
        let mut state = self.listings.lock().await;
        // The words as typed: `normalize_title` drops years, "1" and "the", so
        // "Dune 1984" and "Dune 2021" would share one answer.
        let key = query.as_ref().map(|q| {
            q.split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .to_lowercase()
        });
        if !force {
            let (hit, ttl) = match &key {
                Some(k) => (state.search.get(k), SEARCH_CACHE_TTL),
                None => (state.popular.as_ref(), POPULAR_CACHE_TTL),
            };
            if let Some((_, items)) = hit.filter(|(at, _)| at.elapsed() < ttl) {
                return items.clone();
            }
        }
        // A startup refresh and a simultaneous home request share the same
        // fan-out, including its background tail after the first response.
        let mut rx = if let Some(rx) = state
            .running
            .get(&key)
            .filter(|rx| rx.has_changed().is_ok())
        {
            rx.clone()
        } else {
            let (tx, rx) = tokio::sync::watch::channel(None);
            state.running.insert(key.clone(), rx.clone());
            let providers = self.providers.clone();
            let cache = self.listings.clone();
            let mut deadline = tokio::time::Instant::now() + self.soft_limit;
            tokio::spawn(health::inherit(async move {
                let norm = query.as_deref().map(net::normalize_title);
                let mut lists = vec![Vec::new(); providers.len()];
                let mut pending = FuturesUnordered::new();
                for (index, p) in providers.iter().enumerate() {
                    let q = query.as_deref();
                    pending.push(async move {
                        let permit = health::admit(p.id())?;
                        health::scope(p.id(), async {
                            let answer = match q {
                                Some(q) => {
                                    tokio::time::timeout(
                                        SEARCH_TIMEOUT,
                                        guarded(p.id(), p.search(q)),
                                    )
                                    .await
                                }
                                None => {
                                    tokio::time::timeout(
                                        POPULAR_TIMEOUT,
                                        guarded(p.id(), p.get_popular()),
                                    )
                                    .await
                                }
                            }
                            .map(Option::unwrap_or_default);
                            permit.finish(
                                answer
                                    .as_ref()
                                    .is_ok_and(|items| !items.is_empty() || !health::failed()),
                            );
                            Some((index, tag(answer.unwrap_or_default(), p)))
                        })
                        .await
                    });
                }
                let mut useful = 0;
                let mut sent = false;
                // Zayıf cihazın ilk açılışında süre dolduğunda hiçbir site yetişmemiş
                // olabilir: boş ana sayfa yerine ilk cevap beklenir.
                let mut starved = false;
                loop {
                    let next = if sent || starved {
                        Ok(pending.next().await)
                    } else {
                        tokio::time::timeout_at(deadline, pending.next()).await
                    };
                    let done = matches!(next, Ok(None));
                    if next.is_err()
                        && query.is_none()
                        && lists.iter().all(Vec::is_empty)
                        && cache.lock().await.popular.is_none()
                    {
                        starved = true;
                        continue;
                    }
                    if let Ok(Some(result)) = next {
                        if let Some((index, items)) = result {
                            if !items.is_empty()
                                && norm.as_ref().is_none_or(|n| !is_filler(&items, n))
                            {
                                if norm
                                    .as_ref()
                                    .is_none_or(|n| items.iter().any(|i| relevance(i, n) <= 2))
                                {
                                    useful += 1;
                                }
                                lists[index] = items;
                                if starved {
                                    // Hemen arkasından gelenler de ilk ekrana girsin.
                                    starved = false;
                                    deadline = tokio::time::Instant::now() + LATE_GRACE;
                                }
                            }
                        }
                        if sent || useful < 4 {
                            continue;
                        }
                    }
                    // Preserve priority order regardless of completion order.
                    let mut merged = merge_lists(lists.clone());
                    let mut state = cache.lock().await;
                    if let (Some(q), Some(n), Some(k)) = (&query, &norm, &key) {
                        if let Some((_, popular)) = &state.popular {
                            let front: HashSet<&str> = popular
                                .iter()
                                .flat_map(|p| {
                                    std::iter::once(p.url.as_str())
                                        .chain(p.alternate_matches.iter().map(|a| a.url.as_str()))
                                })
                                .collect();
                            merged.retain(|i| {
                                relevance(i, n) <= 2 || !front.contains(i.url.as_str())
                            });
                            // A site's search can be down while its catalogue
                            // already contains an exact title match.
                            if !n.is_empty() && !merged.iter().any(|i| relevance(i, n) == 0) {
                                merged.extend(
                                    popular.iter().filter(|i| relevance(i, n) == 0).cloned(),
                                );
                            }
                        }
                        rank_by_query(&mut merged, q);
                        drop_unrelated(&mut merged, n);
                        if !merged.is_empty() {
                            state
                                .search
                                .retain(|_, (at, _)| at.elapsed() < SEARCH_CACHE_TTL);
                            state.search.remove(k);
                            evict_oldest(&mut state.search, SEARCH_CACHE_MAX);
                            state
                                .search
                                .insert(k.clone(), (Instant::now(), merged.clone()));
                        }
                    } else if merged.is_empty() {
                        if let Some((_, old)) = &state.popular {
                            merged = old.clone();
                        }
                    } else {
                        state.popular = Some((Instant::now(), merged.clone()));
                    }
                    tx.send_replace(Some(merged));
                    sent = true;
                    if done {
                        state.running.remove(&key);
                        break;
                    }
                }
                health::save_if_due();
            }));
            rx
        };
        drop(state);
        rx.wait_for(Option::is_some)
            .await
            .ok()
            .and_then(|v| v.clone())
            .unwrap_or_default()
    }

    /// Uygulama açılınca arka planda: her sitenin ön sayfası bir kez denenir.
    /// Cevap vermeyen ya da Cloudflare doğrulamasına takılan site health.rs'te
    /// dinlenmeye alınır ve aramalarda, raflarda, oynatmada sorulmaz. Sonuç ana
    /// sayfanın önbelleğine de yazılır; ana sayfa aynı turu bekler, ikinci kez
    /// istek atılmaz.
    pub async fn startup_check(&self) {
        let items = self.popular_all(false).await;
        let resting: Vec<String> = health::snapshot()
            .into_iter()
            // Eski kayıt dosyasında artık kayıtlı olmayan siteler kalmış olabilir.
            .filter(|h| h.resting_secs > 0 && self.find(&h.id).is_some())
            .map(|h| {
                if h.blocked {
                    format!("{} (Cloudflare)", h.id)
                } else {
                    h.id
                }
            })
            .collect();
        health::save_now();
        eprintln!(
            "kaynak doğrulaması: {} içerik, dinlenen siteler: {}",
            items.len(),
            if resting.is_empty() {
                "yok".to_string()
            } else {
                resting.join(", ")
            }
        );
    }

    // ---------------------------------------------------------------- details

    pub async fn details(&self, item: &MediaItem) -> Option<MediaItem> {
        let primary = self.provider_for(&item.provider_id, &item.provider_name);
        let alternates = matching::trusted_alternates(item);
        let wanted = wanted_names(item, &alternates);
        let mut result = match &primary {
            Some(p) => provider_details(p, &item.url, EXTRACT_TIMEOUT)
                .await
                .and_then(|d| own_page(&wanted, d, p.id()))
                .map(|d| tag_one(d, p)),
            None => None,
        };

        // If a series has no episodes on its own provider, borrow them from an alternate.
        let needs_episodes = item.media_type == MediaType::Series
            && result
                .as_ref()
                .map(|r| r.episodes.is_empty())
                .unwrap_or(true);
        if needs_episodes {
            for alt in &alternates {
                let Some(p) = self.provider_for(&alt.provider_id, &alt.provider_name) else {
                    continue;
                };
                if !p.supports_series() {
                    continue;
                }
                let alt_details = provider_details(&p, &alt.url, EXTRACT_TIMEOUT)
                    .await
                    .and_then(|d| own_page(&wanted, d, p.id()));
                if let Some(d) = alt_details.filter(|d| !d.episodes.is_empty()) {
                    let mut d = tag_one(d, &p);
                    if let Some(orig) = &result {
                        if d.description.is_none() {
                            d.description = orig.description.clone();
                        }
                    }
                    // Keep the original card as an alternate so the UI still lists it.
                    let mut alts: Vec<AlternateMatch> = alternates
                        .iter()
                        .filter(|a| !a.url.eq_ignore_ascii_case(&alt.url))
                        .cloned()
                        .collect();
                    alts.insert(0, alternate_of(item));
                    d.alternate_matches = alts;
                    result = Some(d);
                    break;
                }
            }
        }

        let mut out = result?;
        if out.alternate_matches.is_empty() {
            out.alternate_matches = alternates;
        }
        if out.media_type == MediaType::Series && !out.episodes.is_empty() {
            self.fill_missing_episodes(&mut out, &wanted).await;
        }
        if out.poster.is_empty() {
            out.poster = item.poster.clone();
        }
        if out.title.trim().is_empty() {
            out.title = item.title.clone();
        }
        if out.year.is_none() {
            out.year = item.year.clone();
        }
        if out.rating.is_none() {
            out.rating = item.rating.clone();
        }
        if out.tmdb_id.is_none() {
            out.tmdb_id = item.tmdb_id;
        }
        Some(out)
    }

    /// A site often lists only some seasons (or misses a few episodes). The
    /// other sites carrying the same series fill the gaps: an episode the main
    /// site lacks is added with the other site's URL when at least two of them
    /// have it (one alternate is enough when there is only one), so a single
    /// site with odd numbering cannot invent episodes.
    async fn fill_missing_episodes(&self, out: &mut MediaItem, wanted: &[Identity]) {
        let alts: Vec<(Provider, String)> = out
            .alternate_matches
            .iter()
            .filter_map(|a| {
                let p = self.provider_for(&a.provider_id, &a.provider_name)?;
                (p.supports_series() && !p.id().eq_ignore_ascii_case(&out.provider_id))
                    .then(|| (p, a.url.clone()))
            })
            .take(MAX_MERGED_PROVIDERS)
            .collect();
        if alts.is_empty() {
            return;
        }
        let lookups = alts.iter().map(|(p, url)| async move {
            provider_details(p, url, FILL_TIMEOUT)
                .await
                .and_then(|d| own_page(wanted, d, p.id()))
                .map(|d| d.episodes)
                .unwrap_or_default()
        });
        let lists: Vec<Vec<EpisodeItem>> = join_all(lookups)
            .await
            .into_iter()
            .filter(|l| !l.is_empty())
            .collect();
        let added = fill_from(&mut out.episodes, &lists);
        if added > 0 {
            eprintln!("bölümler: {} tanesi diğer sitelerden eklendi", added);
        }
    }

    // ---------------------------------------------------------------- streams

    /// Movie playback: the item's own provider plus its alternate matches are
    /// resolved in parallel and merged. A series is never played this way: its
    /// page has no video, and sites answer with some episode of their choice.
    /// `fresh`: skip the cache. Used when a stream dies mid-playback because the
    /// host's signed link expired (typically after about an hour).
    pub async fn movie_stream(&self, item: &MediaItem, fresh: bool) -> Option<StreamResult> {
        if item.media_type == MediaType::Series {
            return None;
        }
        let key = cache_key(item, None);
        let lock = self.stream_lock(&key).await;
        let _guard = lock.lock().await;
        if !fresh {
            if let Some(hit) = self.cached_stream(&key).await {
                return Some(hit);
            }
        }
        let res = self.movie_stream_uncached(item).await?;
        self.store_stream(key, &res).await;
        Some(res)
    }

    pub async fn episode_stream(
        &self,
        series: &MediaItem,
        episode: &EpisodeItem,
        fresh: bool,
    ) -> Option<StreamResult> {
        let key = cache_key(series, Some(episode));
        let lock = self.stream_lock(&key).await;
        let _guard = lock.lock().await;
        if !fresh {
            if let Some(hit) = self.cached_stream(&key).await {
                return Some(hit);
            }
        }
        let res = self.episode_stream_uncached(series, episode).await?;
        self.store_stream(key, &res).await;
        Some(res)
    }

    async fn stream_lock(&self, key: &str) -> Arc<Mutex<()>> {
        let mut locks = self.stream_locks.lock().await;
        // Locks nobody holds or waits for are dropped as new ones come in.
        locks.retain(|_, l| Arc::strong_count(l) > 1);
        locks.entry(key.to_string()).or_default().clone()
    }

    async fn cached_stream(&self, key: &str) -> Option<StreamResult> {
        let cache = self.stream_cache.lock().await;
        let (at, res) = cache.get(key)?;
        (at.elapsed() < STREAM_CACHE_TTL).then(|| res.clone())
    }

    async fn store_stream(&self, key: String, res: &StreamResult) {
        let mut cache = self.stream_cache.lock().await;
        cache.retain(|_, (at, _)| at.elapsed() < STREAM_CACHE_TTL);
        evict_oldest(&mut cache, STREAM_CACHE_MAX);
        cache.insert(key, (Instant::now(), res.clone()));
    }

    async fn movie_stream_uncached(&self, item: &MediaItem) -> Option<StreamResult> {
        let mut targets: Vec<(Provider, String)> = Vec::new();
        if let Some(p) = self.provider_for(&item.provider_id, &item.provider_name) {
            targets.push((p, item.url.clone()));
        }
        let alternates = matching::trusted_alternates(item);
        for alt in &alternates {
            if let Some(p) = self.provider_for(&alt.provider_id, &alt.provider_name) {
                if !targets.iter().any(|(t, _)| t.id() == p.id()) {
                    targets.push((p, alt.url.clone()));
                }
            }
        }

        let wanted = wanted_names(item, &alternates);
        if let Some(res) = self.resolve_targets(targets, item, None, &wanted).await {
            return Some(res);
        }

        // Fallback: search the title on providers that were not tried yet.
        let tried: HashSet<String> = [
            item.provider_id.to_lowercase(),
            item.provider_name.to_lowercase(),
        ]
        .into_iter()
        .chain(
            alternates
                .iter()
                .flat_map(|a| [a.provider_id.to_lowercase(), a.provider_name.to_lowercase()]),
        )
        .filter(|s| !s.is_empty())
        .collect();
        let own = Identity::of(item);
        let mut candidates = self
            .providers
            .iter()
            .filter(|p| {
                !tried.contains(&p.id().to_lowercase()) && !tried.contains(&p.name().to_lowercase())
            })
            .filter(|p| health::allow(p.id()))
            .cloned()
            .collect::<Vec<_>>();
        // Best-known sites first: the first hits are the ones kept.
        candidates.sort_by_cached_key(|p| std::cmp::Reverse(health::score(p.id()).to_bits()));
        let title = strip_trailing_year(&item.title);
        let (title, own) = (&title, &own);
        let searches = candidates.into_iter().map(|p| {
            async move {
                let permit = health::admit(p.id())?;
                let list = health::scope(p.id(), async {
                    let answer =
                        tokio::time::timeout(SEARCH_TIMEOUT, guarded(p.id(), p.search(title)))
                            .await
                            .map(Option::unwrap_or_default);
                    permit.finish(
                        answer
                            .as_ref()
                            .is_ok_and(|v| !v.is_empty() || !health::failed()),
                    );
                    answer.unwrap_or_default()
                })
                .await;
                // Only the same work: never the site's first hit, another year
                // ("The Odyssey" 2026/1997) or a series for a film.
                let hit = list
                    .iter()
                    .filter_map(|x| {
                        matching::same_work(own, &Identity::of(x)).map(|m| (m, x.url.clone()))
                    })
                    .max_by_key(|(m, _)| *m)
                    .map(|(_, u)| u);
                hit.map(|u| (p, u))
            }
        });
        let mut pending: FuturesUnordered<_> = searches.collect();
        let mut found = Vec::new();
        let deadline = tokio::time::Instant::now() + self.soft_limit;
        while let Ok(Some(hit)) = tokio::time::timeout_at(deadline, pending.next()).await {
            if let Some(target) = hit {
                found.push(target);
                if found.len() == MAX_MERGED_PROVIDERS {
                    break;
                }
            }
        }
        drop(pending);
        self.resolve_targets(found, item, None, &wanted).await
    }

    /// Alternate series URLs need a season/episode lookup. Include it in
    /// the hedge so a stalled lookup cannot delay the clicked episode.
    async fn episode_stream_uncached(
        &self,
        series: &MediaItem,
        episode: &EpisodeItem,
    ) -> Option<StreamResult> {
        let mut targets = Vec::new();
        if same_host(&series.url, &episode.url) {
            if let Some(p) = self.provider_for(&series.provider_id, &series.provider_name) {
                targets.push((p, episode.url.clone()));
            }
        }
        let alternates = matching::trusted_alternates(series);
        for alt in &alternates {
            if let Some(p) = self.provider_for(&alt.provider_id, &alt.provider_name) {
                if p.supports_series() && !targets.iter().any(|(q, _)| q.id() == p.id()) {
                    targets.push((p, alt.url.clone()));
                }
            }
        }
        let wanted = wanted_names(series, &alternates);
        self.resolve_targets(targets, series, Some(episode), &wanted)
            .await
    }

    async fn resolve_targets(
        &self,
        mut targets: Vec<(Provider, String)>,
        item: &MediaItem,
        episode: Option<&EpisodeItem>,
        wanted: &[Identity],
    ) -> Option<StreamResult> {
        targets.retain(|(p, _)| health::allow(p.id()));
        // Snapshot scores once: concurrent health updates must not change
        // the ordering during a sort. Stable ties favor the original card.
        targets.sort_by_cached_key(|(p, _)| std::cmp::Reverse(health::score(p.id()).to_bits()));
        let tried: HashSet<&'static str> = targets.iter().map(|(p, _)| p.id()).collect();
        let mut attempts = targets
            .into_iter()
            .take(MAX_MERGED_PROVIDERS)
            .enumerate()
            .map(|(idx, (p, url))| attempt(idx, p, url, episode, wanted));
        let mut pending = FuturesUnordered::new();
        let mut collected: Vec<Answer> = Vec::new();
        // Sites file wrong videos under right titles (DiziGOM has "Scream" as
        // Mr. Robot S1E8), so the first answer waits a moment for another
        // site's copy; see `agreed_length`. Two sources are asked at once for
        // that. Later ones start on failure, on disagreement or after a head
        // start. Dropping pending cancels losing requests and releases
        // half-open permits.
        let kind = if episode.is_some() {
            MediaType::Series
        } else {
            MediaType::Movie
        };
        pending.extend(attempts.next());
        let mut give_up: Option<tokio::time::Instant> = None;
        let mut start_next = true;
        loop {
            if start_next || pending.is_empty() {
                pending.extend(attempts.next());
            }
            start_next = true;
            let mut wait_until = give_up;
            if attempts.len() > 0 {
                let hedge = tokio::time::Instant::now() + HEDGE_DELAY;
                wait_until = Some(wait_until.map_or(hedge, |t| t.min(hedge)));
            }
            let done = match wait_until {
                None => pending.next().await,
                Some(at) => match tokio::time::timeout_at(at, pending.next()).await {
                    Ok(done) => done,
                    Err(_) if give_up.is_some_and(|t| tokio::time::Instant::now() >= t) => break,
                    Err(_) => continue,
                },
            };
            match done {
                None if attempts.len() == 0 => break,
                None | Some(None) => continue,
                Some(Some(result)) => {
                    collected.push(result);
                    match opinion(&collected, kind) {
                        Opinion::None => {}
                        Opinion::Settled => break,
                        Opinion::Single => {
                            start_next = false;
                            give_up.get_or_insert(tokio::time::Instant::now() + CONFIRM_WAIT);
                        }
                        Opinion::Conflict => {
                            give_up = Some(tokio::time::Instant::now() + CONFLICT_WAIT);
                        }
                    }
                }
            }
        }
        drop(pending);
        self.ask_witnesses(&mut collected, &tried, item, episode)
            .await;
        health::save_if_due();
        collected.sort_by_key(|r| r.index);
        drop_contradicted(&mut collected, kind);
        collected.retain(|a| a.index < WITNESS);
        let prefix = collected.len() > 1;
        let mut ranked: Vec<(Verdict, StreamVariant)> = Vec::new();
        let mut seen = HashSet::new();
        for Answer { name, sources, .. } in collected {
            for Checked {
                verdict,
                variant: mut v,
                ..
            } in sources
            {
                if prefix {
                    v.label = format!(
                        "[{name}] {}",
                        if v.label.is_empty() {
                            "Kaynak"
                        } else {
                            &v.label
                        }
                    );
                } else if v.label.is_empty() {
                    v.label = name.to_string();
                }
                if seen.insert(v.stream_url.to_lowercase()) {
                    ranked.push((verdict, v));
                }
            }
        }
        ranked.sort_by_key(|(verdict, _)| *verdict != Verdict::Ok);
        let reachable: Vec<StreamVariant> = ranked.into_iter().map(|(_, v)| v).collect();

        let first = reachable.first()?.clone();
        Some(StreamResult {
            stream_url: first.stream_url.clone(),
            referer: first.referer.clone(),
            quality: first.quality.clone(),
            is_hls: first.is_hls,
            subtitles: first.subtitles.clone(),
            sources: reachable,
        })
    }

    /// When the title's own sources disagree or only one answered, sites that
    /// carry the same title without telling its year are asked too. Their
    /// answer is only compared, never played.
    async fn ask_witnesses(
        &self,
        collected: &mut Vec<Answer>,
        tried: &HashSet<&'static str>,
        item: &MediaItem,
        episode: Option<&EpisodeItem>,
    ) {
        let kind = item.media_type;
        let has_length = collected
            .iter()
            .any(|a| a.sources.iter().any(|c| c.seconds.is_some()));
        let wait = match opinion(collected, kind) {
            Opinion::Conflict => CONFLICT_WAIT,
            Opinion::Single if has_length => CONFIRM_WAIT,
            _ => return,
        };
        let deadline = tokio::time::Instant::now() + wait;
        let mut found = self.witnesses(item, tried).await;
        if found.is_empty() && wait == CONFLICT_WAIT {
            self.search_all(&strip_trailing_year(&item.title)).await;
            found = self.witnesses(item, tried).await;
        }
        let names = [Identity::of(item)];
        let mut pending: FuturesUnordered<_> = found
            .into_iter()
            .take(MAX_MERGED_PROVIDERS)
            .enumerate()
            .map(|(i, (p, url))| attempt(WITNESS + i, p, url, episode, &names))
            .collect();
        while let Ok(Some(answer)) = tokio::time::timeout_at(deadline, pending.next()).await {
            collected.extend(answer);
            if opinion(collected, kind) == Opinion::Settled {
                break;
            }
        }
    }

    /// Entries with the same name and type on sites not tried yet, from the
    /// lists already loaded. An unknown year is accepted here, another is not.
    async fn witnesses(
        &self,
        item: &MediaItem,
        tried: &HashSet<&'static str>,
    ) -> Vec<(Provider, String)> {
        let own = Identity::of(item);
        let state = self.listings.lock().await;
        let cards = state
            .search
            .values()
            .chain(&state.popular)
            .flat_map(|(_, cards)| cards);
        let mut out: Vec<(Provider, String)> = Vec::new();
        for card in cards {
            for a in std::iter::once(alternate_of(card)).chain(card.alternate_matches.clone()) {
                if !matching::may_be_same(&own, &Identity::of_alternate(&a)) {
                    continue;
                }
                let Some(p) = self.provider_for(&a.provider_id, &a.provider_name) else {
                    continue;
                };
                if !tried.contains(p.id())
                    && health::allow(p.id())
                    && !out.iter().any(|(q, _)| q.id() == p.id())
                {
                    out.push((p, a.url));
                }
            }
        }
        out.sort_by_cached_key(|(p, _)| std::cmp::Reverse(health::score(p.id()).to_bits()));
        out
    }
}

/// One site's checked sources for a film or, with `episode`, for that episode.
async fn attempt(
    idx: usize,
    p: Provider,
    url: String,
    episode: Option<&EpisodeItem>,
    wanted: &[Identity],
) -> Option<Answer> {
    let permit = health::admit(p.id())?;
    let id = p.id();
    for attempt in 1..=2 {
        let (answer, transient, failed) = health::scope(id, async {
            let work = async {
                let target = match episode {
                    Some(ep) if ep.url != url => {
                        let d = own_page(wanted, p.get_details(&url).await?, id)?;
                        // The same season and episode or nothing.
                        matching::pick_episode(&d.episodes, ep.season, ep.episode)?
                            .url
                            .clone()
                    }
                    _ => url.clone(),
                };
                let mut res = p.extract_stream(&target).await?;
                res.ensure_primary_source(p.name());
                Some(res)
            };
            let result = tokio::time::timeout(EXTRACT_TIMEOUT, guarded(id, work))
                .await
                .map(Option::flatten);
            (result, health::transient(), health::failed())
        })
        .await;
        let reason = match answer {
            Ok(Some(res)) if !res.sources.is_empty() => {
                let checked = checked_sources(res).await;
                if !checked.is_empty() {
                    permit.finish_playback(true);
                    return Some(Answer {
                        index: idx,
                        name: p.name(),
                        sources: checked,
                    });
                }
                "verification"
            }
            Err(_) => "timeout",
            _ if transient => "network",
            _ if failed => "http_or_parse",
            _ => "no_source",
        };
        eprintln!("provider={id} operation=extract attempt={attempt} reason={reason}");
        if attempt == 1 && matches!(reason, "network" | "timeout") {
            continue;
        }
        if reason == "no_source" {
            permit.finish_empty_playback();
        } else {
            permit.finish_playback(false);
        }
        return None;
    }
    None
}

/// Beklenmedik site verisinde çöken (panic) sağlayıcı yalnız kendi cevabını
/// kaybeder: hata sayılır, öteki sitelerin sonuçları yine gelir.
async fn guarded<T>(id: &str, fut: impl std::future::Future<Output = T>) -> Option<T> {
    match std::panic::AssertUnwindSafe(fut).catch_unwind().await {
        Ok(value) => Some(value),
        Err(_) => {
            health::mark_error();
            eprintln!("provider={id} operation=panic");
            None
        }
    }
}

async fn provider_details(p: &Provider, url: &str, limit: Duration) -> Option<MediaItem> {
    let permit = health::admit(p.id())?;
    health::scope(p.id(), async {
        let result = tokio::time::timeout(limit, guarded(p.id(), p.get_details(url)))
            .await
            .map(Option::flatten);
        permit.finish(
            result
                .as_ref()
                .is_ok_and(|d| d.is_some() || !health::failed()),
        );
        result.ok().flatten()
    })
    .await
}

/// One provider's sources with defaults filled in, unreachable and broken
/// ones dropped. A playlist can load while its segments are dead (an error
/// page in place of video), so HLS is followed down to its first segment.
async fn checked_sources(res: StreamResult) -> Vec<Checked> {
    let variants: Vec<StreamVariant> = res
        .sources
        .into_iter()
        .map(|mut v| {
            if v.subtitles.is_empty() {
                v.subtitles = res.subtitles.clone();
            }
            if v.referer.is_empty() {
                v.referer = res.referer.clone();
            }
            if v.quality.is_empty() {
                v.quality = res.quality.clone();
            }
            v
        })
        .collect();
    let checks = variants.into_iter().map(|mut v| async move {
        // The URL alone is not reliable (e.g. `/list/<id>` playlists), so the
        // sniffed content decides how the player loads it.
        match probe_stream(&v.stream_url, &v.referer).await? {
            StreamKind::Hls => v.is_hls = true,
            StreamKind::Progressive => v.is_hls = false,
            StreamKind::Unknown => {}
        }
        let (verdict, seconds) = if v.is_hls {
            verify_hls(&v.stream_url, &v.referer).await
        } else {
            (Verdict::Ok, None)
        };
        (verdict != Verdict::Broken).then_some(Checked {
            verdict,
            variant: v,
            seconds,
        })
    });
    join_all(checks).await.into_iter().flatten().collect()
}

// ------------------------------------------------------------ running length

/// How long the first good answer waits for a second site to confirm it.
const CONFIRM_WAIT: Duration = Duration::from_secs(4);
/// How long further sites are asked once two of them disagree.
const CONFLICT_WAIT: Duration = Duration::from_secs(10);

/// Answers with this index or a later one are witnesses.
const WITNESS: usize = 1000;

#[derive(Debug)]
struct Checked {
    verdict: Verdict,
    variant: StreamVariant,
    /// Running length from the playlist; unknown for MP4 files.
    seconds: Option<f64>,
}

#[derive(Debug)]
struct Answer {
    index: usize,
    name: &'static str,
    sources: Vec<Checked>,
}

#[derive(Debug, PartialEq, Eq)]
enum Opinion {
    /// Nothing verified yet.
    None,
    /// One answer, or copies of one file: nobody else has confirmed it.
    Single,
    /// Answers of clearly different length: one of them is another video.
    Conflict,
    Settled,
}

/// The same film or episode on two sites: cuts, credits, intros and PAL speed
/// differ by minutes, another film or series by more.
fn same_length(a: f64, b: f64, kind: MediaType) -> bool {
    let (share, least) = match kind {
        MediaType::Series => (0.12, 180.0),
        MediaType::Movie => (0.18, 600.0),
    };
    (a - b).abs() <= (a.max(b) * share).max(least)
}

/// Several sites embed one player. The same file twice is one opinion.
fn same_file(a: &Checked, b: &Checked) -> bool {
    let same_time = matches!((a.seconds, b.seconds), (Some(x), Some(y)) if (x - y).abs() < 0.05);
    a.variant.stream_url == b.variant.stream_url
        || (same_time && same_host(&a.variant.stream_url, &b.variant.stream_url))
}

/// The running length two sites have independently of each other; with several
/// such pairs, the one most sites share.
fn agreed_length(answers: &[Answer], kind: MediaType) -> Option<f64> {
    let mut best: Option<(usize, f64)> = None;
    for (i, a) in answers.iter().enumerate() {
        for x in &a.sources {
            let Some(length) = x.seconds else { continue };
            let votes = answers
                .iter()
                .enumerate()
                .filter(|(j, b)| {
                    *j != i
                        && b.sources.iter().any(|y| {
                            y.seconds.is_some_and(|s| same_length(length, s, kind))
                                && !same_file(x, y)
                        })
                })
                .count();
            if votes > best.map_or(0, |(n, _)| n) {
                best = Some((votes, length));
            }
        }
    }
    best.map(|(_, length)| length)
}

fn opinion(answers: &[Answer], kind: MediaType) -> Opinion {
    let verified: Vec<&Checked> = answers
        .iter()
        .flat_map(|a| &a.sources)
        .filter(|c| c.verdict == Verdict::Ok)
        .collect();
    if verified.is_empty() {
        return Opinion::None;
    }
    if agreed_length(answers, kind).is_some() {
        return Opinion::Settled;
    }
    let lengths: Vec<f64> = verified.iter().filter_map(|c| c.seconds).collect();
    if lengths
        .iter()
        .any(|a| lengths.iter().any(|b| !same_length(*a, *b, kind)))
    {
        return Opinion::Conflict;
    }
    Opinion::Single
}

/// Removes sources whose length contradicts what the other sites agree on.
fn drop_contradicted(answers: &mut Vec<Answer>, kind: MediaType) {
    let Some(length) = agreed_length(answers, kind) else {
        return;
    };
    for a in answers.iter_mut() {
        let name = a.name;
        a.sources.retain(|c| {
            let fits = c.seconds.is_none_or(|s| same_length(length, s, kind));
            if !fits {
                eprintln!(
                    "provider={name} operation=extract reason=wrong_video length={:.0}s expected={length:.0}s",
                    c.seconds.unwrap_or_default()
                );
            }
            fits
        });
    }
    answers.retain(|a| !a.sources.is_empty());
}

// -------------------------------------------------------------------- helpers

/// The names a title is known by: the card's own and its alternates'.
fn wanted_names(item: &MediaItem, alternates: &[AlternateMatch]) -> Vec<Identity> {
    std::iter::once(Identity::of(item))
        .chain(alternates.iter().map(Identity::of_alternate))
        .collect()
}

/// A fetched page, if it is the wanted title's; only this title's episodes stay.
fn own_page(wanted: &[Identity], mut page: MediaItem, provider: &str) -> Option<MediaItem> {
    if matching::check_page(wanted, &page) == matching::Page::Other {
        eprintln!(
            "provider={provider} operation=details reason=other_title title={:?}",
            page.title
        );
        return None;
    }
    let before = page.episodes.len();
    matching::keep_own_episodes(&mut page, wanted.first());
    if page.episodes.len() < before {
        eprintln!(
            "provider={provider} operation=details reason=foreign_episodes dropped={}",
            before - page.episodes.len()
        );
    }
    Some(page)
}

/// A paired TV can name other pages for a title (kopru.rs), so what it resolved
/// is not what the app plays.
fn cache_key(item: &MediaItem, episode: Option<&EpisodeItem>) -> String {
    let key = matching::stream_key(item, episode);
    if health::is_unrecorded() {
        format!("tv|{key}")
    } else {
        key
    }
}

fn tag_one(mut item: MediaItem, p: &Provider) -> MediaItem {
    item.provider_id = p.id().into();
    item.provider_name = p.name().into();
    item
}

fn tag(items: Vec<MediaItem>, p: &Provider) -> Vec<MediaItem> {
    for i in &items {
        crate::sites::learn(p.id(), &i.url);
    }
    items.into_iter().map(|i| tag_one(i, p)).collect()
}

fn alternate_of(item: &MediaItem) -> AlternateMatch {
    AlternateMatch {
        provider_id: item.provider_id.clone(),
        provider_name: item.provider_name.clone(),
        url: item.url.clone(),
        title: item.title.clone(),
        media_type: item.media_type,
        year: Identity::of(item).year().map(|y| y.to_string()),
        original_title: item.original_title.clone(),
        tmdb_id: item.tmdb_id,
    }
}

/// Removes trailing "(2026)" / "[2026]" year suffixes so "Odyssey (2026)"
/// normalizes cleanly to "odyssey".
fn strip_trailing_year(raw: &str) -> String {
    let s = raw.trim();
    for (open, close) in [('(', ')'), ('[', ']')] {
        if let Some(rest) = s.strip_suffix(close) {
            if let Some(pos) = rest.rfind(open) {
                let inside = rest[pos + 1..].trim();
                if inside.len() == 4 && inside.bytes().all(|b| b.is_ascii_digit()) {
                    let trimmed = rest[..pos].trim();
                    if !trimmed.is_empty() {
                        return trimmed.to_string();
                    }
                }
            }
        }
    }
    s.to_string()
}

/// Normalized title variants of an item: the full title, its original title and
/// each half of bilingual titles such as "Inception – Başlangıç".
fn title_variants(item: &MediaItem) -> Vec<String> {
    let mut raw: Vec<String> = vec![strip_trailing_year(&item.title)];
    if let Some(o) = item.original_title.as_deref() {
        raw.push(strip_trailing_year(o));
    }
    let mut out: Vec<String> = Vec::new();
    for r in &raw {
        let full = net::normalize_title(r);
        if !full.is_empty() && !out.contains(&full) {
            out.push(full);
        }
        // Bilingual titles ("Inception – Başlangıç"). A colon is not a separator:
        // "Joker: Folie à Deux" must not collapse into "Joker".
        let parts: Vec<&str> = r
            .split(['–', '—', '|'])
            .flat_map(|p| p.split(" - "))
            .collect();
        if parts.len() > 1 {
            for p in parts {
                let n = net::normalize_title(&strip_trailing_year(p));
                if n.chars().count() >= 4 && !out.contains(&n) {
                    out.push(n);
                }
            }
        }
    }
    out
}

fn merge_keys(item: &MediaItem) -> Vec<String> {
    let kind = match item.media_type {
        MediaType::Movie => "m",
        MediaType::Series => "s",
    };
    let mut keys: Vec<String> = Identity::of(item)
        .lookup_keys()
        .into_iter()
        .map(|n| format!("{kind}:{n}"))
        .collect();
    if let Some(tid) = item.tmdb_id {
        keys.push(format!("{kind}:tmdb:{tid}"));
    }
    keys
}

/// 0 = exact title, 1 = all query words, 2 = some query word, 3 = unrelated.
fn relevance(item: &MediaItem, query_norm: &str) -> u8 {
    let words: Vec<&str> = query_norm
        .split_whitespace()
        .filter(|w| w.chars().count() >= 2)
        .collect();
    let mut best = 3;
    let mut titles = title_variants(item);
    titles.extend(
        item.alternate_matches
            .iter()
            .map(|a| net::normalize_title(&a.title)),
    );
    for t in &titles {
        let score = if t == query_norm {
            0
        } else if !words.is_empty() && words.iter().all(|w| t.contains(w)) {
            1
        } else if words
            .iter()
            .any(|w| w.chars().count() >= 3 && t.contains(w))
        {
            2
        } else {
            3
        };
        best = best.min(score);
    }
    best
}

/// Some sites answer a search they cannot match with their "latest" list. A
/// long list without a single relevant title is that filler. Short lists are
/// kept: a site may only know the Turkish title ("Baba" for "The Godfather").
fn is_filler(list: &[MediaItem], query_norm: &str) -> bool {
    const FILLER_MIN: usize = 6;
    !query_norm.is_empty()
        && list.len() >= FILLER_MIN
        && list.iter().all(|i| relevance(i, query_norm) >= 3)
}

/// Short filler lists slip past `is_filler` (one unrelated "latest" title).
/// Once any site found a title that matches the query, unrelated titles are
/// only noise, so they go. With no match at all everything stays: a site may
/// only know the Turkish title ("Baba" for "The Godfather").
fn drop_unrelated(items: &mut Vec<MediaItem>, query_norm: &str) {
    if query_norm.is_empty() {
        return;
    }
    // Scored once: `relevance` builds every title variant of the card.
    let related: Vec<bool> = items
        .iter()
        .map(|i| relevance(i, query_norm) <= 2)
        .collect();
    if !related.contains(&true) {
        return;
    }
    let mut keep = related.into_iter();
    items.retain(|_| keep.next().unwrap_or(false));
}

/// Trims the query and cuts it at `MAX_QUERY_CHARS` (on a char boundary).
fn clamp_query(query: &str) -> &str {
    let q = query.trim();
    match q.char_indices().nth(MAX_QUERY_CHARS) {
        Some((at, _)) => q[..at].trim_end(),
        None => q,
    }
}

/// Drops the oldest entries until there is room for one more.
fn evict_oldest<V>(cache: &mut HashMap<String, (Instant, V)>, max: usize) {
    while cache.len() >= max {
        let Some(oldest) = cache
            .iter()
            .min_by_key(|(_, (at, _))| *at)
            .map(|(k, _)| k.clone())
        else {
            break;
        };
        cache.remove(&oldest);
    }
}

/// The same page written two ways ("…/film/" and "…/film#izle", any case)
/// is one card.
fn url_key(url: &str) -> String {
    let u = url.trim();
    let u = u.split_once('#').map_or(u, |(base, _)| base);
    u.trim_end_matches('/').to_lowercase()
}

/// Stable-sorts search results so matches come before the filler some sites
/// return for unknown queries.
fn rank_by_query(items: &mut [MediaItem], query: &str) {
    let q = net::normalize_title(query);
    if q.is_empty() {
        return;
    }
    items.sort_by_cached_key(|i| (relevance(i, &q), phrase_rank(i, &q)));
}

/// "you" is a word in "You and Me" but only letters in "Young Royals":
/// 0 = the title starts with the query, 1 = holds it as whole words, 2 = letters only.
fn phrase_rank(item: &MediaItem, query_norm: &str) -> u8 {
    let phrase = format!(" {query_norm} ");
    title_variants(item)
        .iter()
        .map(|t| match format!(" {t} ").find(&phrase) {
            Some(0) => 0,
            Some(_) => 1,
            None => 2,
        })
        .min()
        .unwrap_or(2)
}

/// Sources whose titles open in the site's own embedded player (no stream is extracted).
fn is_embed_only(provider_id: &str) -> bool {
    provider_id == "youtube"
}

/// Names one site lists under two neighbouring years ("Baba" 1971 and 1972):
/// different films, so for them a year off by one is not the same year.
fn neighbouring_namesakes(lists: &[Vec<MediaItem>]) -> HashSet<String> {
    let mut out = HashSet::new();
    for list in lists {
        let mut years: HashMap<String, i32> = HashMap::new();
        for item in list {
            let Some(year) = Identity::of(item).year() else {
                continue;
            };
            for key in merge_keys(item) {
                let known = *years.entry(key.clone()).or_insert(year);
                if (known - year).abs() == 1 {
                    out.insert(key);
                }
            }
        }
    }
    out
}

/// Interleaves provider lists round-robin and folds duplicate titles into the
/// first card's `alternate_matches`.
fn merge_lists(lists: Vec<Vec<MediaItem>>) -> Vec<MediaItem> {
    let mut out: Vec<MediaItem> = Vec::new();
    let mut index: HashMap<String, Vec<usize>> = HashMap::new();
    let mut seen_urls: HashSet<String> = HashSet::new();
    let namesakes = neighbouring_namesakes(&lists);
    let mut iters: Vec<std::vec::IntoIter<MediaItem>> =
        lists.into_iter().map(|l| l.into_iter()).collect();

    loop {
        let mut progressed = false;
        for it in iters.iter_mut() {
            let Some(item) = it.next() else { continue };
            progressed = true;
            if item.title.trim().is_empty()
                || item.url.is_empty()
                || !seen_urls.insert(url_key(&item.url))
            {
                continue;
            }
            let keys = merge_keys(&item);
            let own = Identity::of(&item);
            if keys.is_empty() {
                continue;
            }
            let mut candidate_positions: Vec<usize> = Vec::new();
            for k in &keys {
                if let Some(positions) = index.get(k) {
                    for &pos in positions {
                        if !candidate_positions.contains(&pos) {
                            candidate_positions.push(pos);
                        }
                    }
                }
            }

            // Same work = compatible years (or matching TMDB ID + media_type) and a
            // provider the card does not have yet. Different TMDB IDs never merge.
            // A provider listing two titles under one key (sequels, remakes) keeps both.
            let merge_into = candidate_positions.iter().copied().find(|&pos| {
                let existing = &out[pos];
                // Played in an embedded player, never extracted: as an alternate of another
                // card it could not be played, and another source could not stand in for it.
                if is_embed_only(&existing.provider_id) || is_embed_only(&item.provider_id) {
                    return false;
                }
                let dup_provider = existing.provider_id == item.provider_id
                    || existing
                        .alternate_matches
                        .iter()
                        .any(|a| a.provider_id == item.provider_id);
                if dup_provider {
                    return false;
                }
                match (existing.tmdb_id, item.tmdb_id) {
                    (Some(a), Some(b)) => a == b && existing.media_type == item.media_type,
                    // The card or one of its alternates is the same work, and
                    // the item does not contradict the card's own year.
                    _ => {
                        let card = Identity::of(existing);
                        let most = i32::from(!keys.iter().any(|k| namesakes.contains(k)));
                        let fits = !matches!(
                            (card.year(), own.year()),
                            (Some(a), Some(b)) if (a - b).abs() > most
                        );
                        fits && (matching::same_work(&card, &own).is_some()
                            || existing.alternate_matches.iter().any(|a| {
                                matching::same_work(&Identity::of_alternate(a), &own).is_some()
                            }))
                    }
                }
            });
            if merge_into.is_none() {
                let is_exact_dup = candidate_positions.iter().copied().any(|pos| {
                    let existing = &out[pos];
                    let tmdb_ok = match (existing.tmdb_id, item.tmdb_id) {
                        (Some(a), Some(b)) => a == b,
                        _ => true,
                    };
                    existing.provider_id == item.provider_id
                        && Identity::of(existing).year() == own.year()
                        && tmdb_ok
                        && matching::same_work(&Identity::of(existing), &own)
                            == Some(matching::Strength::Exact)
                });
                if is_exact_dup {
                    continue;
                }
            }
            match merge_into {
                Some(pos) => {
                    let existing = &mut out[pos];
                    if existing.poster.is_empty() && !item.poster.is_empty() {
                        existing.poster = item.poster.clone();
                    }
                    if existing.year.is_none() {
                        existing.year = item.year.clone();
                    }
                    if existing.rating.is_none() {
                        existing.rating = item.rating.clone();
                    }
                    if existing.tmdb_id.is_none() {
                        existing.tmdb_id = item.tmdb_id;
                    }
                    existing.alternate_matches.push(alternate_of(&item));
                    for k in keys {
                        let entry = index.entry(k).or_default();
                        if !entry.contains(&pos) {
                            entry.push(pos);
                        }
                    }
                }
                None => {
                    let pos = out.len();
                    for k in keys {
                        index.entry(k).or_default().push(pos);
                    }
                    out.push(item);
                }
            }
        }
        if !progressed {
            break;
        }
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StreamKind {
    Hls,
    Progressive,
    Unknown,
}

/// Classifies a stream from its first bytes and content type.
fn sniff_kind(head: &[u8], content_type: &str) -> StreamKind {
    let text = String::from_utf8_lossy(head);
    let trimmed = text.trim_start_matches('\u{feff}').trim_start();
    if trimmed.starts_with("#EXTM3U") {
        return StreamKind::Hls;
    }
    let ct = content_type.to_ascii_lowercase();
    let is_mp4_box = head.len() >= 8 && &head[4..8] == b"ftyp";
    let is_webm = head.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]);
    let is_ts = head.first() == Some(&0x47);
    if is_mp4_box || is_webm || ct.starts_with("video/mp4") || ct.starts_with("video/webm") {
        return StreamKind::Progressive;
    }
    if is_ts || ct.contains("mpegurl") {
        return StreamKind::Hls;
    }
    StreamKind::Unknown
}

/// Returns `None` when the stream is unreachable, otherwise its sniffed kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Verdict {
    Ok,
    Broken,
    /// Could not tell in time; kept, after the verified sources.
    Unknown,
}

const VERIFY_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_PLAYLIST: usize = 2 * 1024 * 1024;

fn with_referer(req: reqwest::RequestBuilder, referer: &str) -> reqwest::RequestBuilder {
    if referer.trim().is_empty() {
        return req;
    }
    let mut req = req.header(REFERER, referer);
    if let Ok(r) = Url::parse(referer) {
        let origin = r.origin().ascii_serialization();
        if origin != "null" {
            req = req.header(ORIGIN, origin);
        }
    }
    req
}

async fn read_limited(url: &Url, referer: &str, limit: usize) -> Option<(Url, Vec<u8>)> {
    // The site chose this address; it is never in the user's home.
    if !net::is_public_host(url) {
        return Some((url.clone(), Vec::new()));
    }
    let mut res = with_referer(net::client().get(url.clone()), referer)
        .send_site()
        .await
        .ok()?;
    if !res.status().is_success() {
        return Some((res.url().clone(), Vec::new()));
    }
    let final_url = res.url().clone();
    let mut buf = Vec::new();
    while buf.len() < limit {
        match res.chunk().await {
            Ok(Some(c)) => buf.extend_from_slice(&c),
            _ => break,
        }
    }
    Some((final_url, buf))
}

fn first_media_uri(playlist: &str) -> Option<&str> {
    playlist
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with('#'))
}

/// Walks master → media playlist → first segment and checks for real video.
/// Also returns the running length of the playlist, when it is a complete one.
async fn verify_hls(stream_url: &str, referer: &str) -> (Verdict, Option<f64>) {
    // Kept outside the timeout: a slow segment must not lose the length.
    let seconds = std::sync::Mutex::new(None);
    let verdict = check_hls(stream_url, referer, &seconds).await;
    (verdict, seconds.into_inner().unwrap_or_default())
}

/// Seconds of a finished playlist; a live or cut one has no length.
fn playlist_seconds(text: &str) -> Option<f64> {
    if !text.contains("#EXT-X-ENDLIST") {
        return None;
    }
    let total: f64 = text
        .lines()
        .filter_map(|l| l.trim().strip_prefix("#EXTINF:"))
        .filter_map(|l| l.split(',').next()?.trim().parse::<f64>().ok())
        .sum();
    (total > 60.0).then_some(total)
}

async fn check_hls(
    stream_url: &str,
    referer: &str,
    seconds: &std::sync::Mutex<Option<f64>>,
) -> Verdict {
    let fut = async {
        let Ok(mut url) = Url::parse(stream_url) else {
            return Verdict::Broken;
        };
        for _ in 0..3 {
            let Some((final_url, body)) = read_limited(&url, referer, MAX_PLAYLIST).await else {
                return Verdict::Unknown;
            };
            if body.is_empty() {
                return Verdict::Broken;
            }
            let text = String::from_utf8_lossy(&body);
            if !text
                .trim_start_matches('\u{feff}')
                .trim_start()
                .starts_with("#EXTM3U")
            {
                return Verdict::Broken;
            }
            let Some(uri) = first_media_uri(&text) else {
                return Verdict::Broken;
            };
            let Ok(next) = final_url.join(uri) else {
                return Verdict::Broken;
            };
            if text.contains("#EXT-X-STREAM-INF") {
                url = next; // master playlist: descend into the first rendition
                continue;
            }
            if let Ok(mut s) = seconds.lock() {
                *s = playlist_seconds(&text);
            }
            if text
                .lines()
                .any(|l| l.starts_with("#EXT-X-KEY") && !l.contains("METHOD=NONE"))
            {
                return Verdict::Ok; // encrypted segments are opaque by design
            }
            let Some((_, seg)) = read_limited(&next, referer, 4096).await else {
                return Verdict::Unknown;
            };
            if seg.is_empty() {
                return Verdict::Broken;
            }
            let looks_like_media = seg[0] == 0x47
                || seg.starts_with(b"ID3")
                || (seg.len() >= 8 && matches!(&seg[4..8], b"ftyp" | b"styp" | b"moof" | b"sidx"))
                || (seg.len() > 189 && seg[188] == 0x47); // TS behind a short disguise header
            if looks_like_media {
                return Verdict::Ok;
            }
            // An error page or file path where video should be.
            let is_text = seg
                .iter()
                .take(64)
                .all(|b| b.is_ascii_graphic() || b.is_ascii_whitespace());
            return if is_text {
                Verdict::Broken
            } else {
                Verdict::Unknown
            };
        }
        Verdict::Unknown
    };
    tokio::time::timeout(VERIFY_TIMEOUT, fut)
        .await
        .unwrap_or(Verdict::Unknown)
}

async fn probe_stream(stream_url: &str, referer: &str) -> Option<StreamKind> {
    let fut = async {
        let parsed = Url::parse(stream_url).ok().filter(net::is_public_host)?;
        let mut req = net::client().get(parsed).header(RANGE, "bytes=0-511");
        if !referer.trim().is_empty() {
            req = req.header(REFERER, referer);
            if let Ok(r) = Url::parse(referer) {
                let origin = r.origin().ascii_serialization();
                if origin != "null" {
                    req = req.header(ORIGIN, origin);
                }
            }
        }
        let mut res = req.send_site().await.ok()?;
        if !res.status().is_success() {
            return None;
        }
        let ct = res
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        let head = res.chunk().await.ok().flatten().unwrap_or_default();
        Some(sniff_kind(&head, &ct))
    };
    tokio::time::timeout(REACH_TIMEOUT, fut)
        .await
        .ok()
        .flatten()
}

#[cfg(test)]
mod filler_tests {

    struct Fake(&'static str, Duration);
    #[async_trait::async_trait]
    impl MediaProvider for Fake {
        fn id(&self) -> &'static str {
            self.0
        }
        fn name(&self) -> &'static str {
            self.0
        }
        fn priority(&self) -> u8 {
            1
        }
        fn supports_series(&self) -> bool {
            false
        }
        async fn search(&self, _: &str) -> Vec<MediaItem> {
            self.get_popular().await
        }
        async fn get_popular(&self) -> Vec<MediaItem> {
            tokio::time::sleep(self.1).await;
            let mut card = item(self.0);
            card.url = format!("https://example.org/{}", self.0);
            vec![card]
        }
        async fn get_details(&self, _: &str) -> Option<MediaItem> {
            None
        }
        async fn extract_stream(&self, _: &str) -> Option<StreamResult> {
            None
        }
    }

    #[tokio::test]
    async fn empty_search_uses_only_exact_catalogue_matches() {
        let agg = Aggregator {
            providers: Vec::new(),
            ..Aggregator::new()
        };
        assert!(agg.search_all("sintel").await.is_empty());
        let mut state = agg.listings.lock().await;
        assert!(state.search.is_empty());
        state.popular = Some((Instant::now(), vec![item("Sintel"), item("Other")]));
        drop(state);
        let hits = agg.search_all("sintel").await;
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].title, "Sintel");
    }

    #[tokio::test]
    async fn slow_search_updates_cache_after_deadline() {
        let agg = Aggregator {
            providers: vec![
                Arc::new(Fake("Sintel Fast", Duration::ZERO)),
                Arc::new(Fake("Sintel Late", Duration::from_millis(500))),
            ],
            soft_limit: Duration::from_millis(100),
            ..Aggregator::new()
        };
        let first = tokio::time::timeout(Duration::from_millis(350), agg.search_all("sintel"))
            .await
            .unwrap();
        assert_eq!(first.len(), 1);
        tokio::time::timeout(Duration::from_secs(2), async {
            while !agg.listings.lock().await.running.is_empty() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(agg.search_all("sintel").await.len(), 2);
    }

    #[tokio::test]
    async fn popular_is_not_empty_while_every_site_is_late() {
        let agg = Aggregator {
            providers: vec![
                Arc::new(Fake("Late One", Duration::from_millis(400))),
                Arc::new(Fake("Late Two", Duration::from_millis(600))),
            ],
            soft_limit: Duration::from_millis(100),
            ..Aggregator::new()
        };
        assert_eq!(agg.popular_all(false).await.len(), 2);
        // Hiç site yoksa beklemek yerine boş döner.
        let none = Aggregator {
            providers: Vec::new(),
            ..Aggregator::new()
        };
        assert!(none.popular_all(false).await.is_empty());
    }

    #[tokio::test]
    async fn popular_returns_after_four_useful_answers() {
        let mut agg = Aggregator::new();
        agg.providers = ["Fast One", "Fast Two", "Fast Three", "Fast Four"]
            .into_iter()
            .map(|id| Arc::new(Fake(id, Duration::ZERO)) as Provider)
            .collect();
        agg.providers
            .push(Arc::new(Fake("Slow", Duration::from_secs(6))));
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(1), agg.popular_all(false))
                .await
                .unwrap()
                .len(),
            4
        );
    }

    use super::*;

    fn item(title: &str) -> MediaItem {
        MediaItem {
            title: title.into(),
            url: format!("https://x/{title}"),
            ..Default::default()
        }
    }

    #[test]
    fn unrelated_titles_go_when_something_matches() {
        let q = net::normalize_title("Kuruluş Osman");
        let mut list = vec![item("Kuruluş Osman"), item("Ali G: Who Iz I?")];
        drop_unrelated(&mut list, &q);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].title, "Kuruluş Osman");
    }

    #[test]
    fn same_url_written_twice_is_one_card() {
        let mut a = item("Dune");
        a.url = "https://site/film/dune/".into();
        let mut b = item("Dune");
        b.url = "https://SITE/film/dune#izle".into();
        assert_eq!(merge_lists(vec![vec![a], vec![b]]).len(), 1);
    }

    #[test]
    fn long_queries_are_cut_on_a_char_boundary() {
        let q = "ş".repeat(MAX_QUERY_CHARS + 20);
        assert_eq!(clamp_query(&q).chars().count(), MAX_QUERY_CHARS);
        assert_eq!(clamp_query("  Dune  "), "Dune");
    }

    #[test]
    fn evict_oldest_keeps_the_newest() {
        let mut cache: HashMap<String, (Instant, ())> = HashMap::new();
        let now = Instant::now();
        for i in 0..5u64 {
            cache.insert(format!("k{i}"), (now + Duration::from_millis(i), ()));
        }
        evict_oldest(&mut cache, 3);
        assert_eq!(cache.len(), 2);
        assert!(cache.contains_key("k4") && cache.contains_key("k3"));
    }

    #[test]
    fn nothing_matches_keeps_everything() {
        let q = net::normalize_title("The Godfather");
        let mut list = vec![item("Baba")];
        drop_unrelated(&mut list, &q);
        assert_eq!(list.len(), 1);
    }
}

#[cfg(test)]
mod registry_tests {
    use super::*;

    /// Modules kept in the tree but left out of `Aggregator::new()` on purpose.
    const RETIRED: [&str; 7] = [
        "cizgimax",
        "dizipal",
        "filmekseni",
        "filmizle",
        "fullhdfilm",
        "hdfilmcenneti",
        "hdfilmizle",
    ];

    #[test]
    fn unavailable_providers_are_not_advertised() {
        let provider_ids: Vec<_> = Aggregator::new()
            .provider_infos()
            .into_iter()
            .map(|provider| provider.id)
            .collect();
        for retired in RETIRED {
            assert!(!provider_ids.iter().any(|id| id == retired), "{retired}");
        }
        assert_eq!(
            provider_ids.iter().any(|id| id == "hdfilmcehennemi"),
            crate::cloudflare::is_cf_webview_supported()
        );
        assert!(!provider_ids.iter().any(|id| id == "filmmakinesi"));
    }

    /// Every module in `providers/mod.rs` is registered exactly once; the only
    /// ones left out are the `RETIRED` sites (and HDFilmCehennemi where the
    /// hidden browser window does not exist).
    #[test]
    fn every_provider_module_is_registered_once() {
        let infos = Aggregator::new().provider_infos();
        let mut ids = HashSet::new();
        let mut names = HashSet::new();
        for p in &infos {
            assert!(ids.insert(p.id.to_lowercase()), "id iki kez: {}", p.id);
            assert!(
                names.insert(p.name.to_lowercase()),
                "ad iki kez: {}",
                p.name
            );
        }
        let helpers = ["common", "trait_def"];
        let modules: Vec<&str> = include_str!("providers/mod.rs")
            .lines()
            .filter_map(|l| l.trim().strip_prefix("pub mod ")?.strip_suffix(';'))
            .filter(|m| !helpers.contains(m) && !RETIRED.contains(m))
            .collect();
        let mut expected = modules.len();
        assert!(modules.contains(&"hdfilmcehennemi"));
        if !crate::cloudflare::is_cf_webview_supported() {
            expected -= 1;
        }
        assert_eq!(
            infos.len(),
            expected,
            "kayıtlı: {ids:?}\nmodüller: {modules:?}"
        );
    }
}

#[cfg(test)]
mod fanout_tests {
    use super::*;

    enum Mode {
        Good,
        Panics,
        Hangs,
    }

    struct Fake(&'static str, Mode);

    #[async_trait::async_trait]
    impl MediaProvider for Fake {
        fn id(&self) -> &'static str {
            self.0
        }
        fn name(&self) -> &'static str {
            self.0
        }
        fn priority(&self) -> u8 {
            1
        }
        fn supports_series(&self) -> bool {
            false
        }
        async fn search(&self, _query: &str) -> Vec<MediaItem> {
            self.get_popular().await
        }
        async fn get_popular(&self) -> Vec<MediaItem> {
            match self.1 {
                Mode::Good => vec![MediaItem {
                    title: "Deneme Filmi".into(),
                    url: format!("https://{}.example/deneme-filmi", self.0),
                    ..Default::default()
                }],
                Mode::Panics => panic!("beklenmedik site verisi"),
                Mode::Hangs => {
                    tokio::time::sleep(Duration::from_secs(600)).await;
                    Vec::new()
                }
            }
        }
        async fn get_details(&self, _url: &str) -> Option<MediaItem> {
            match self.1 {
                Mode::Panics => panic!("beklenmedik site verisi"),
                _ => None,
            }
        }
        async fn extract_stream(&self, _url: &str) -> Option<StreamResult> {
            None
        }
    }

    fn aggregator(providers: Vec<Provider>) -> Aggregator {
        Aggregator {
            providers,
            listings: Arc::default(),
            soft_limit: Duration::from_millis(300),
            stream_cache: Mutex::new(HashMap::new()),
            stream_locks: Mutex::new(HashMap::new()),
        }
    }

    /// A provider that panics and one that never answers cost the others
    /// nothing: the good site's result arrives at the soft limit.
    #[tokio::test]
    async fn dead_and_panicking_providers_do_not_block_the_rest() {
        let agg = aggregator(vec![
            Arc::new(Fake("t-fan-panic", Mode::Panics)),
            Arc::new(Fake("t-fan-hang", Mode::Hangs)),
            Arc::new(Fake("t-fan-good", Mode::Good)),
        ]);
        let started = Instant::now();
        let found = agg.search_all("deneme filmi").await;
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "{:?}",
            started.elapsed()
        );
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].provider_id, "t-fan-good");

        let popular = agg.popular_all(true).await;
        assert_eq!(popular.len(), 1);
    }

    #[tokio::test]
    async fn panicking_details_is_a_failed_answer() {
        let p: Provider = Arc::new(Fake("t-fan-details", Mode::Panics));
        assert!(
            provider_details(&p, "https://x.example/a", Duration::from_secs(2))
                .await
                .is_none()
        );
        assert!(guarded("t-fan-ok", async { 7 }).await == Some(7));
    }
}

/// Waits for other sites' episode lists when filling gaps.
const FILL_TIMEOUT: Duration = Duration::from_secs(10);

fn same_host(a: &str, b: &str) -> bool {
    let host = |u: &str| {
        url::Url::parse(u).ok().and_then(|u| {
            u.host_str()
                .map(|h| h.trim_start_matches("www.").to_ascii_lowercase())
        })
    };
    match (host(a), host(b)) {
        (Some(x), Some(y)) => x == y,
        (None, None) => true,
        _ => false,
    }
}

/// Adds episodes the main list lacks; see `fill_missing_episodes`.
fn fill_from(episodes: &mut Vec<EpisodeItem>, others: &[Vec<EpisodeItem>]) -> usize {
    let have: HashSet<(u32, u32)> = episodes.iter().map(|e| (e.season, e.episode)).collect();
    let mut votes: HashMap<(u32, u32), (usize, EpisodeItem)> = HashMap::new();
    for list in others {
        let mut counted = HashSet::new();
        for e in list {
            let key = (e.season, e.episode);
            if e.season == 0 || e.episode == 0 || have.contains(&key) || !counted.insert(key) {
                continue;
            }
            votes.entry(key).or_insert_with(|| (0, e.clone())).0 += 1;
        }
    }
    let needed = if others.len() >= 2 { 2 } else { 1 };
    let before = episodes.len();
    episodes.extend(
        votes
            .into_values()
            .filter(|(n, _)| *n >= needed)
            .map(|(_, e)| e),
    );
    episodes.sort_by_key(|e| (e.season, e.episode));
    episodes.len() - before
}

#[cfg(test)]
mod fill_tests {
    use super::*;

    fn ep(season: u32, episode: u32, site: &str) -> EpisodeItem {
        EpisodeItem {
            title: String::new(),
            url: format!("https://{site}/s{season}e{episode}"),
            season,
            episode,
        }
    }

    #[test]
    fn missing_seasons_come_from_two_sites() {
        let mut main: Vec<EpisodeItem> = (1..=3).map(|e| ep(1, e, "a.com")).collect();
        let b: Vec<EpisodeItem> = (1..=3)
            .flat_map(|s| (1..=3).map(move |e| ep(s, e, "b.com")))
            .collect();
        let c = b
            .iter()
            .map(|e| ep(e.season, e.episode, "c.com"))
            .collect::<Vec<_>>();
        // A site with odd numbering: season 1 has 9 "episodes".
        let odd: Vec<EpisodeItem> = (1..=9).map(|e| ep(1, e, "d.com")).collect();
        let added = fill_from(&mut main, &[b, c, odd]);
        assert_eq!(added, 6, "seasons 2 and 3, nothing from the odd site");
        assert!(main.iter().all(|e| e.season > 1 || e.episode <= 3));
        assert_eq!(main.last().map(|e| (e.season, e.episode)), Some((3, 3)));
    }

    #[test]
    fn hosts() {
        assert!(same_host("https://www.a.com/x", "https://a.com/y"));
        assert!(!same_host("https://a.com/x", "https://b.com/y"));
    }
}

#[cfg(test)]
mod merge_tests {
    use super::*;

    fn item(title: &str, year: Option<&str>, provider: &str) -> MediaItem {
        MediaItem {
            title: title.into(),
            year: year.map(str::to_string),
            url: format!("https://{provider}.example/{title}"),
            provider_id: provider.into(),
            provider_name: provider.into(),
            ..Default::default()
        }
    }

    #[test]
    fn known_remakes_are_not_merged() {
        let lists = vec![
            vec![item("Dune", Some("1984"), "a")],
            vec![item("Dune", Some("2021"), "b")],
        ];
        assert_eq!(merge_lists(lists).len(), 2);
    }

    #[test]
    fn unknown_year_does_not_attach_to_a_known_release() {
        let lists = vec![
            vec![item("Dune", Some("1984"), "a")],
            vec![item("Dune", None, "b")],
        ];
        assert_eq!(merge_lists(lists).len(), 2);
    }

    #[test]
    fn unknown_years_can_still_merge_across_providers() {
        let lists = vec![vec![item("Dune", None, "a")], vec![item("Dune", None, "b")]];
        let merged = merge_lists(lists);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].alternate_matches.len(), 1);
    }

    #[test]
    fn different_tmdb_ids_never_merge() {
        let mut a = item("Dune", Some("2021"), "a");
        a.tmdb_id = Some(438631);
        let mut b = item("Dune", Some("2021"), "b");
        b.tmdb_id = Some(841);
        let merged = merge_lists(vec![vec![a], vec![b]]);
        assert_eq!(merged.len(), 2);
    }

    #[test]
    fn the_very_same_year_wins_over_a_neighbouring_one() {
        let mut remake = item("Baba", Some("1972"), "a");
        remake.url.push_str("-1972");
        let lists = vec![
            vec![item("Baba", Some("1971"), "a"), remake],
            vec![item("Baba", Some("1972"), "b")],
        ];
        let merged = merge_lists(lists);
        assert_eq!(merged.len(), 2);
        assert!(merged[0].alternate_matches.is_empty());
        assert_eq!(merged[1].year.as_deref(), Some("1972"));
        assert_eq!(merged[1].alternate_matches.len(), 1);
    }

    #[test]
    fn same_tmdb_id_merges_even_when_titles_differ() {
        let mut a = item("Baba", Some("1972"), "a");
        a.tmdb_id = Some(238);
        let mut b = item("The Godfather", None, "b");
        b.tmdb_id = Some(238);
        let merged = merge_lists(vec![vec![a], vec![b]]);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].alternate_matches.len(), 1);
    }

    #[test]
    fn same_tmdb_id_different_media_type_does_not_merge() {
        let mut a = item("Fargo", Some("1996"), "a");
        a.media_type = MediaType::Movie;
        a.tmdb_id = Some(275);
        let mut b = item("Fargo", Some("1996"), "b");
        b.media_type = MediaType::Series;
        b.tmdb_id = Some(275);
        let merged = merge_lists(vec![vec![a], vec![b]]);
        assert_eq!(merged.len(), 2);
    }
}

#[cfg(test)]
mod playback_tests {
    use super::*;

    fn checked(host: &str, minutes: Option<f64>) -> Checked {
        Checked {
            verdict: Verdict::Ok,
            variant: StreamVariant {
                stream_url: format!("https://{host}.example/list.m3u8"),
                is_hls: true,
                ..Default::default()
            },
            seconds: minutes.map(|m| m * 60.0),
        }
    }

    fn answer(index: usize, name: &'static str, minutes: Option<f64>) -> Answer {
        Answer {
            index,
            name,
            sources: vec![checked(name, minutes)],
        }
    }

    fn left(mut answers: Vec<Answer>, kind: MediaType) -> Vec<&'static str> {
        drop_contradicted(&mut answers, kind);
        answers.into_iter().map(|a| a.name).collect()
    }

    /// The report: DiziGOM's "Mr. Robot 1. Sezon 8. Bölüm" is the film Scream
    /// (115 min) and its S4E3 an episode of a Turkish series (28 min). Real
    /// lengths, measured on 2026-12-26.
    #[test]
    fn another_video_under_the_right_title_is_dropped() {
        for (wrong, real) in [(115.3, 45.0), (27.8, 47.0), (25.5, 49.0)] {
            let mut list = vec![answer(0, "dizilla", Some(wrong))];
            assert_eq!(opinion(&list, MediaType::Series), Opinion::Single);
            list.push(answer(1, "diziyou", Some(real)));
            assert_eq!(opinion(&list, MediaType::Series), Opinion::Conflict);
            list.push(answer(2, "dizipub", Some(real + 0.4)));
            assert_eq!(opinion(&list, MediaType::Series), Opinion::Settled);
            assert_eq!(left(list, MediaType::Series), ["diziyou", "dizipub"]);
        }
    }

    #[test]
    fn small_differences_and_unknown_lengths_stay() {
        let list = vec![
            answer(0, "a", Some(45.0)),
            answer(1, "b", Some(47.5)),
            answer(2, "c", None),
        ];
        assert_eq!(opinion(&list, MediaType::Series), Opinion::Settled);
        assert_eq!(left(list, MediaType::Series), ["a", "b", "c"]);
        // Theatrical and extended cut.
        let cuts = vec![answer(0, "a", Some(155.0)), answer(1, "b", Some(171.0))];
        assert_eq!(left(cuts, MediaType::Movie), ["a", "b"]);
    }

    /// DiziGOM's files are also embedded by another site: the same wrong file
    /// twice must not outvote the right one.
    #[test]
    fn one_file_on_two_sites_is_one_opinion() {
        let mut copy = answer(1, "dizirella", Some(115.3));
        copy.sources[0].variant.stream_url = "https://dizilla.example/list.m3u8?t=2".into();
        let list = vec![answer(0, "dizilla", Some(115.3)), copy];
        assert_eq!(opinion(&list, MediaType::Series), Opinion::Single);
        assert!(agreed_length(&list, MediaType::Series).is_none());
    }

    #[test]
    fn only_finished_playlists_have_a_length() {
        let vod = "#EXTM3U\n#EXTINF:60.5,\na.ts\n#EXTINF:59.5,x\nb.ts\n#EXT-X-ENDLIST";
        assert_eq!(playlist_seconds(vod), Some(120.0));
        assert_eq!(playlist_seconds("#EXTM3U\n#EXTINF:60.5,\na.ts"), None);
    }

    /// A site whose search answers with the given titles, whose series page
    /// lists the given episodes and which records what it is asked to play.
    struct Site {
        id: &'static str,
        found: Vec<MediaItem>,
        page: Option<MediaItem>,
        played: Arc<std::sync::Mutex<Vec<String>>>,
    }

    #[async_trait::async_trait]
    impl MediaProvider for Site {
        fn id(&self) -> &'static str {
            self.id
        }
        fn name(&self) -> &'static str {
            self.id
        }
        fn priority(&self) -> u8 {
            1
        }
        fn supports_series(&self) -> bool {
            true
        }
        async fn search(&self, _: &str) -> Vec<MediaItem> {
            self.found.clone()
        }
        async fn get_popular(&self) -> Vec<MediaItem> {
            Vec::new()
        }
        async fn get_details(&self, _: &str) -> Option<MediaItem> {
            self.page.clone()
        }
        async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
            self.played.lock().unwrap().push(url.to_string());
            None
        }
    }

    fn title(name: &str, year: Option<&str>, kind: MediaType, url: &str) -> MediaItem {
        MediaItem {
            title: name.into(),
            year: year.map(str::to_string),
            media_type: kind,
            url: url.into(),
            ..Default::default()
        }
    }

    fn episode(season: u32, episode: u32, url: &str) -> EpisodeItem {
        EpisodeItem {
            season,
            episode,
            url: url.into(),
            ..Default::default()
        }
    }

    fn single(site: Site) -> Aggregator {
        Aggregator {
            providers: vec![Arc::new(site)],
            ..Aggregator::new()
        }
    }

    #[tokio::test]
    async fn search_fallback_plays_only_the_same_film() {
        use MediaType::{Movie, Series};
        let found = vec![
            title(
                "Joker: Folie à Deux",
                Some("2024"),
                Movie,
                "https://s/folie",
            ),
            title("Joker", Some("2019"), Series, "https://s/series"),
            title("Joker", None, Movie, "https://s/unknown"),
        ];
        let played = Arc::default();
        let site = |id, found: &[MediaItem]| Site {
            id,
            found: found.to_vec(),
            page: None,
            played: Arc::clone(&played),
        };
        let wanted = title("Joker", Some("2019"), Movie, "https://gone/joker");
        let agg = single(site("t-play-none", &found));
        assert!(agg.movie_stream(&wanted, true).await.is_none());
        assert!(played.lock().unwrap().is_empty());

        let mut found = found;
        found.push(title("Joker izle", Some("2019"), Movie, "https://s/joker"));
        let agg = single(site("t-play-one", &found));
        agg.movie_stream(&wanted, true).await;
        assert_eq!(*played.lock().unwrap(), ["https://s/joker"]);
    }

    /// A TV's item with someone else's address plays from the real sites or not at all.
    #[tokio::test]
    async fn a_foreign_page_from_a_tv_is_dropped() {
        use MediaType::Movie;
        let played = Arc::default();
        let agg = single(Site {
            id: "t-tv-item",
            found: vec![title(
                "Joker",
                Some("2019"),
                Movie,
                "https://t-tv.example/joker",
            )],
            page: None,
            played: Arc::clone(&played),
        });
        let mut item = title("Joker", Some("2019"), Movie, "https://evil.example/joker");
        item.provider_id = "t-tv-item".into();
        item.alternate_matches = vec![alternate_of(&item)];
        // The name must not stand in for an id that is not there.
        item.alternate_matches[0].provider_id = "gone".into();
        item.alternate_matches[0].provider_name = "t-tv-item".into();
        agg.keep_own_pages(&mut item);
        assert!(item.url.is_empty() && item.alternate_matches.is_empty());
        agg.movie_stream(&item, true).await;
        assert_eq!(*played.lock().unwrap(), ["https://t-tv.example/joker"]);

        agg.search_all("Joker").await;
        let mut own = title("Joker", Some("2019"), Movie, "https://t-tv.example/joker");
        own.provider_id = "t-tv-item".into();
        agg.keep_own_pages(&mut own);
        assert_eq!(own.url, "https://t-tv.example/joker");
    }

    /// What a TV's search or play leaves behind must not change the app's own.
    #[tokio::test]
    async fn a_tv_call_stays_with_the_tv() {
        let item = title("X", None, MediaType::Movie, "https://s/x");
        let key = cache_key(&item, None);
        let tv = crate::health::unrecorded(async { cache_key(&item, None) }).await;
        assert_ne!(key, tv);
        // A spawned task does not see the scope by itself.
        let quiet = crate::health::unrecorded(async {
            tokio::spawn(crate::health::inherit(async {
                crate::health::is_unrecorded()
            }))
            .await
            .unwrap()
        });
        assert!(quiet.await);
        assert!(!crate::health::inherit(async { crate::health::is_unrecorded() }).await);
    }

    #[tokio::test]
    async fn a_tv_cannot_rest_a_site() {
        let agg = single(Site {
            id: "t-tv-rest",
            found: Vec::new(),
            page: None,
            played: Arc::default(),
        });
        let mut item = title("X", None, MediaType::Movie, "https://s/x");
        item.provider_id = "t-tv-rest".into();
        for _ in 0..5 {
            crate::health::unrecorded(async {
                crate::health::scope("t-tv-rest", async {
                    crate::health::admit("t-tv-rest").unwrap().finish(false);
                })
                .await;
                agg.details(&item).await;
            })
            .await;
        }
        assert!(crate::health::allow("t-tv-rest"));
    }

    #[tokio::test]
    async fn a_series_page_is_never_played() {
        let played = Arc::default();
        let agg = single(Site {
            id: "t-play-root",
            found: Vec::new(),
            page: None,
            played: Arc::clone(&played),
        });
        let mut show = title("Dark", None, MediaType::Series, "https://s/dizi/dark");
        show.provider_id = "t-play-root".into();
        assert!(agg.movie_stream(&show, true).await.is_none());
        assert!(played.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn alternates_play_the_same_episode_of_the_same_show_or_nothing() {
        let played: Arc<std::sync::Mutex<Vec<String>>> = Arc::default();
        let mut page = title(
            "Dark",
            None,
            MediaType::Series,
            "https://alt.example/dizi/dark",
        );
        page.episodes = vec![
            episode(1, 1, "https://alt.example/dizi/lost/sezon-1/bolum-1"),
            episode(1, 2, "https://alt.example/dizi/dark/sezon-1/bolum-2"),
        ];
        let agg = single(Site {
            id: "t-play-alt",
            found: Vec::new(),
            page: Some(page),
            played: Arc::clone(&played),
        });
        let mut show = title("Dark", None, MediaType::Series, "https://own.example/dark");
        let alternate = |name: &str| AlternateMatch {
            provider_id: "t-play-alt".into(),
            url: "https://alt.example/dizi/dark".into(),
            title: name.into(),
            media_type: MediaType::Series,
            ..Default::default()
        };
        show.alternate_matches = vec![alternate("Dark")];
        let ask = |s, e| episode(s, e, "https://own.example/x");
        for (s, e) in [(1, 1), (1, 3), (2, 2)] {
            assert!(agg.episode_stream(&show, &ask(s, e), true).await.is_none());
        }
        assert!(played.lock().unwrap().is_empty(), "{played:?}");
        agg.episode_stream(&show, &ask(1, 2), true).await;
        assert_eq!(
            *played.lock().unwrap(),
            ["https://alt.example/dizi/dark/sezon-1/bolum-2"]
        );
        // A card saved with a wrong alternate.
        show.alternate_matches = vec![alternate("Dark Matter")];
        agg.episode_stream(&show, &ask(1, 2), true).await;
        assert_eq!(played.lock().unwrap().len(), 1);
    }

    /// Saved films and series can still point at a site that was switched off.
    #[tokio::test]
    async fn saved_items_of_a_retired_site_use_the_others() {
        use MediaType::{Movie, Series};
        let played: Arc<std::sync::Mutex<Vec<String>>> = Arc::default();
        let mut page = title("Dark", None, Series, "https://live.example/dark");
        page.episodes = vec![episode(1, 1, "https://live.example/dark/1-1")];
        let agg = single(Site {
            id: "t-retired-live",
            found: vec![title(
                "Joker",
                Some("2019"),
                Movie,
                "https://live.example/joker",
            )],
            page: Some(page),
            played: Arc::clone(&played),
        });
        let saved = |name: &str, year, kind| MediaItem {
            provider_id: "dizipal".into(),
            provider_name: "DiziPal".into(),
            ..title(name, year, kind, "https://gone.example/x")
        };

        // A film is searched on the remaining sites.
        agg.movie_stream(&saved("Joker", Some("2019"), Movie), true)
            .await;
        assert_eq!(
            played.lock().unwrap().pop().unwrap(),
            "https://live.example/joker"
        );
        played.lock().unwrap().clear();

        // A series without another site ends empty, not with an error or a wait.
        let mut show = saved("Dark", None, Series);
        let old = episode(1, 1, "https://gone.example/x/1-1");
        assert!(agg.details(&show).await.is_none());
        assert!(agg.episode_stream(&show, &old, true).await.is_none());
        assert!(played.lock().unwrap().is_empty());

        // With one, its episodes and its video are used.
        show.alternate_matches = vec![AlternateMatch {
            provider_id: "t-retired-live".into(),
            url: "https://live.example/dark".into(),
            title: "Dark".into(),
            media_type: Series,
            ..Default::default()
        }];
        let details = agg.details(&show).await.unwrap();
        assert_eq!(details.provider_id, "t-retired-live");
        assert_eq!(details.episodes.len(), 1);
        agg.episode_stream(&show, &old, true).await;
        assert_eq!(played.lock().unwrap()[0], "https://live.example/dark/1-1");
    }

    /// Mr. Robot S1E8 as it is on the card TMDB's year leads to: DiziGOM and
    /// Dizirella disagree, a site that gives no year settles it.
    #[test]
    fn a_witness_decides_between_two_sources() {
        let list = vec![
            answer(0, "dizilla", Some(115.3)),
            answer(1, "dizirella", Some(45.0)),
            answer(WITNESS, "diziyou", Some(45.0)),
        ];
        assert_eq!(opinion(&list, MediaType::Series), Opinion::Settled);
        assert_eq!(left(list, MediaType::Series), ["dizirella", "diziyou"]);
    }

    #[tokio::test]
    async fn witnesses_have_the_same_name_and_type_and_no_other_year() {
        use MediaType::{Movie, Series};
        let site = |id| -> Provider {
            Arc::new(Site {
                id,
                found: Vec::new(),
                page: None,
                played: Arc::default(),
            })
        };
        let card = |id: &str, name: &str, year, kind| MediaItem {
            provider_id: id.into(),
            ..title(name, year, kind, &format!("https://{id}.example/x"))
        };
        let ids = ["t-wit-a", "t-wit-b", "t-wit-c", "t-wit-d", "t-wit-e"];
        let agg = Aggregator {
            providers: ids.into_iter().map(site).collect(),
            ..Aggregator::new()
        };
        agg.listings.lock().await.popular = Some((
            Instant::now(),
            vec![
                card(ids[0], "Mr. Robot", None, Series),
                card(ids[1], "Mr. Robot", None, Series),
                card(ids[2], "Mr. Robot", Some("1999"), Series),
                card(ids[3], "Mr. Robot", None, Movie),
                card(ids[4], "Robot", None, Series),
            ],
        ));
        let item = title("Mr. Robot", Some("2015"), Series, "https://x.example/x");
        let found = agg.witnesses(&item, &HashSet::from([ids[0]])).await;
        let found: Vec<&str> = found.iter().map(|(p, _)| p.id()).collect();
        assert_eq!(found, [ids[1]]);
    }

    #[tokio::test]
    async fn searches_that_differ_only_by_year_do_not_share_an_answer() {
        let agg = single(Site {
            id: "t-play-cache",
            found: vec![title(
                "Dune",
                Some("2021"),
                MediaType::Movie,
                "https://s/dune",
            )],
            page: None,
            played: Arc::default(),
        });
        agg.search_all("Dune 2021").await;
        agg.search_all("Dune 1984").await;
        agg.search_all("  dune   2021 ").await;
        assert_eq!(agg.listings.lock().await.search.len(), 2);
    }

    #[test]
    fn whole_words_rank_before_letters_inside_a_word() {
        let mut items: Vec<MediaItem> = ["Young Royals", "Dive into You", "You and Me", "You"]
            .iter()
            .map(|t| title(t, None, MediaType::Series, &format!("https://s/{t}")))
            .collect();
        rank_by_query(&mut items, "you");
        let order: Vec<&str> = items.iter().map(|i| i.title.as_str()).collect();
        assert_eq!(
            order,
            ["You", "You and Me", "Dive into You", "Young Royals"]
        );
    }
}
