//! Runs all providers in parallel, merges duplicate titles into a single card
//! (`alternate_matches`), combines stream variants across providers and keeps
//! only reachable sources.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures::future::join_all;
use futures::stream::{FuturesUnordered, StreamExt};
use reqwest::header::{ORIGIN, RANGE, REFERER};
use tokio::sync::Mutex;
use url::Url;

use crate::health::{self, Kind};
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
    dizipal::DizipalProvider,
    dizipub::DizipubProvider,
    dizirella::DizirellaProvider,
    diziyou::DiziyouProvider,
    drfilm::DrfilmProvider,
    filmekseni::FilmekseniProvider,
    filmizle::FilmizleProvider,
    filmkovasi::FilmkovasiProvider,
    filmmodu::FilmmoduProvider,
    fullhdfilm::FullhdfilmProvider,
    hdfilmcehennemi::{self, HdfilmcehennemiProvider},
    hdfilmcenneti::HdfilmcennetiProvider,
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
    tv2::Tv2Provider,
    tv8::Tv8Provider,
    youtube::YoutubeProvider,
};
use crate::sites::SendSite;

const POPULAR_CACHE_TTL: Duration = Duration::from_secs(5 * 60);
const SEARCH_TIMEOUT: Duration = Duration::from_secs(8);
const POPULAR_TIMEOUT: Duration = Duration::from_secs(10);
const EXTRACT_TIMEOUT: Duration = Duration::from_secs(20);
const REACH_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_MERGED_PROVIDERS: usize = 4;
/// Once one provider has a verified source, the slower ones get this long.
const RESOLVE_GRACE: Duration = Duration::from_millis(2500);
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

pub struct Aggregator {
    providers: Vec<Provider>,
    popular_cache: Mutex<Option<(Instant, Vec<MediaItem>)>>,
    /// One front-page round at a time: the startup check and the home page share it.
    popular_lock: Mutex<()>,
    search_cache: Mutex<HashMap<String, (Instant, Vec<MediaItem>)>>,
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
        // HDFilmizle (video hosts dead/ISP-blocked) and Çizgimax (mostly
        // Dzen-only / 502 RubyVidHub) are not queried; their code stays in
        // providers/ in case the sites recover.
        let mut providers: Vec<Provider> = vec![
            Arc::new(KultfilmlerProvider),
            Arc::new(JetfilmProvider),
            Arc::new(FilmmoduProvider),
            Arc::new(FullhdfilmProvider),
            Arc::new(HdfilmVipProvider),
            Arc::new(DrfilmProvider),
            Arc::new(FilmkovasiProvider),
            Arc::new(DiziyouProvider),
            Arc::new(FilmizleProvider),
            Arc::new(FilmekseniProvider),
            Arc::new(SinemaizleProvider),
            Arc::new(HdfilmcennetiProvider),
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
            Arc::new(DizipalProvider),
            Arc::new(DizifilmizleProvider),
            Arc::new(IzleMovieProvider),
            Arc::new(DizirellaProvider),
            Arc::new(DdiziProvider),
            Arc::new(KoreanturkProvider),
            Arc::new(DiziasyaProvider),
            Arc::new(TranimeizleProvider),
            Arc::new(AnimecixProvider),
            Arc::new(AnizmProvider),
            Arc::new(AnimeizleProvider),
            Arc::new(BelgeselxProvider),
            Arc::new(RarefilmmProvider),
            Arc::new(ArchiveProvider),
            Arc::new(LegalArchiveProvider),
            Arc::new(YoutubeProvider),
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
            popular_cache: Mutex::new(None),
            popular_lock: Mutex::new(()),
            search_cache: Mutex::new(HashMap::new()),
            stream_cache: Mutex::new(HashMap::new()),
            stream_locks: Mutex::new(HashMap::new()),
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

    // ---------------------------------------------------------------- listing

    pub async fn search_all(&self, query: &str) -> Vec<MediaItem> {
        let query = clamp_query(query);
        if query.is_empty() {
            return Vec::new();
        }
        let query_norm = net::normalize_title(query);
        let cache_key = if query_norm.is_empty() {
            query.to_lowercase()
        } else {
            query_norm.clone()
        };
        if let Some((at, items)) = self.search_cache.lock().await.get(&cache_key) {
            if at.elapsed() < SEARCH_CACHE_TTL {
                return items.clone();
            }
        }
        // Sites resting after repeated failures are not asked (health.rs).
        let tasks = self
            .providers
            .iter()
            .filter(|p| health::allow(p.id()))
            .map(|p| {
                let p = p.clone();
                async move {
                    let started = Instant::now();
                    let answer = health::scope(
                        p.id(),
                        tokio::time::timeout(SEARCH_TIMEOUT, p.search(query)),
                    )
                    .await;
                    // A search may rightly find nothing; a timeout, or nothing behind a
                    // Cloudflare check, is a failure.
                    let ok = answer
                        .as_ref()
                        .is_ok_and(|items| !items.is_empty() || !health::block_seen(p.id()));
                    health::record(p.id(), Kind::Listing, ok, started.elapsed());
                    tag(answer.unwrap_or_default(), &p)
                }
            });
        let lists: Vec<Vec<MediaItem>> = join_all(tasks)
            .await
            .into_iter()
            .filter(|list| !is_filler(list, &query_norm))
            .collect();
        let mut merged = merge_lists(lists);
        rank_by_query(&mut merged, query);
        drop_unrelated(&mut merged, &query_norm);
        // Even with no match at all, an unrelated title that is also on that
        // site's front page is its "latest" filler, not an answer.
        if let Some((_, popular)) = self.popular_cache.lock().await.as_ref() {
            let front: HashSet<&str> = popular
                .iter()
                .flat_map(|p| {
                    std::iter::once(p.url.as_str())
                        .chain(p.alternate_matches.iter().map(|a| a.url.as_str()))
                })
                .collect();
            merged.retain(|i| relevance(i, &query_norm) <= 2 || !front.contains(i.url.as_str()));
        }
        // Nothing found may be a passing network failure: only answers are kept.
        if !merged.is_empty() {
            let mut cache = self.search_cache.lock().await;
            cache.retain(|_, (at, _)| at.elapsed() < SEARCH_CACHE_TTL);
            evict_oldest(&mut cache, SEARCH_CACHE_MAX);
            cache.insert(cache_key, (Instant::now(), merged.clone()));
        }
        merged
    }

    pub async fn popular_all(&self, force_refresh: bool) -> Vec<MediaItem> {
        let started_at = Instant::now();
        let _round = self.popular_lock.lock().await;
        // A round that finished while this call waited counts as fresh too.
        let waited = started_at.elapsed() > Duration::from_millis(50);
        if !force_refresh || waited {
            if let Some((at, items)) = self.popular_cache.lock().await.as_ref() {
                if at.elapsed() < POPULAR_CACHE_TTL && !items.is_empty() {
                    return items.clone();
                }
            }
        }
        let tasks = self
            .providers
            .iter()
            .filter(|p| health::allow(p.id()))
            .map(|p| {
                let p = p.clone();
                async move {
                    let started = Instant::now();
                    let items = health::scope(
                        p.id(),
                        tokio::time::timeout(POPULAR_TIMEOUT, p.get_popular()),
                    )
                    .await
                    .unwrap_or_default();
                    // A front page is never empty: an empty list means the site broke.
                    health::record(p.id(), Kind::Listing, !items.is_empty(), started.elapsed());
                    tag(items, &p)
                }
            });
        let combined = merge_lists(join_all(tasks).await);
        health::save_if_due();
        let mut cache = self.popular_cache.lock().await;
        if combined.is_empty() {
            // Every site failed (offline, a refresh during a network blip): an
            // older front page beats an empty home screen.
            return cache
                .as_ref()
                .map(|(_, items)| items.clone())
                .unwrap_or_default();
        }
        *cache = Some((Instant::now(), combined.clone()));
        combined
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
            .filter(|h| h.resting_secs > 0)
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
        let mut result = match &primary {
            Some(p) => tokio::time::timeout(EXTRACT_TIMEOUT, p.get_details(&item.url))
                .await
                .ok()
                .flatten()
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
            for alt in &item.alternate_matches {
                let Some(p) = self.provider_for(&alt.provider_id, &alt.provider_name) else {
                    continue;
                };
                if !p.supports_series() {
                    continue;
                }
                let alt_details = tokio::time::timeout(EXTRACT_TIMEOUT, p.get_details(&alt.url))
                    .await
                    .ok()
                    .flatten();
                if let Some(d) = alt_details.filter(|d| !d.episodes.is_empty()) {
                    let mut d = tag_one(d, &p);
                    if let Some(orig) = &result {
                        if d.description.is_none() {
                            d.description = orig.description.clone();
                        }
                    }
                    // Keep the original card as an alternate so the UI still lists it.
                    let mut alts: Vec<AlternateMatch> = item
                        .alternate_matches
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
            out.alternate_matches = item.alternate_matches.clone();
        }
        if out.media_type == MediaType::Series && !out.episodes.is_empty() {
            self.fill_missing_episodes(&mut out).await;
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
    async fn fill_missing_episodes(&self, out: &mut MediaItem) {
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
            tokio::time::timeout(FILL_TIMEOUT, p.get_details(url))
                .await
                .ok()
                .flatten()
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

    async fn extract_with(&self, p: &Provider, url: &str) -> Option<StreamResult> {
        let mut res = tokio::time::timeout(EXTRACT_TIMEOUT, p.extract_stream(url))
            .await
            .ok()
            .flatten()?;
        res.ensure_primary_source(p.name());
        (!res.sources.is_empty()).then_some(res)
    }

    /// Movie (or episode-less series) playback: the item's own provider plus
    /// its alternate matches are resolved in parallel and merged.
    /// `fresh`: skip the cache. Used when a stream dies mid-playback because the
    /// host's signed link expired (typically after about an hour).
    pub async fn movie_stream(&self, item: &MediaItem, fresh: bool) -> Option<StreamResult> {
        let key = format!("movie|{}", item.url);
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
        let key = format!("episode|{}", episode.url);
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
        for alt in &item.alternate_matches {
            if let Some(p) = self.provider_for(&alt.provider_id, &alt.provider_name) {
                if !targets.iter().any(|(t, _)| t.id() == p.id()) {
                    targets.push((p, alt.url.clone()));
                }
            }
        }
        targets.truncate(MAX_MERGED_PROVIDERS);

        if let Some(res) = self.resolve_targets(targets).await {
            return Some(res);
        }

        // Fallback: search the title on providers that were not tried yet.
        let tried: HashSet<String> = [
            item.provider_id.to_lowercase(),
            item.provider_name.to_lowercase(),
        ]
        .into_iter()
        .chain(
            item.alternate_matches
                .iter()
                .flat_map(|a| [a.provider_id.to_lowercase(), a.provider_name.to_lowercase()]),
        )
        .filter(|s| !s.is_empty())
        .collect();
        let wanted_variants = title_variants(item);
        if wanted_variants.is_empty() {
            return None;
        }
        let mut candidates = self
            .providers
            .iter()
            .filter(|p| {
                !tried.contains(&p.id().to_lowercase()) && !tried.contains(&p.name().to_lowercase())
            })
            .filter(|p| item.media_type != MediaType::Series || p.supports_series())
            .filter(|p| health::allow(p.id()))
            .cloned()
            .collect::<Vec<_>>();
        // Best-known sites first: the first hits are the ones kept.
        candidates.sort_by(|a, b| health::score(b.id()).total_cmp(&health::score(a.id())));
        let title = strip_trailing_year(&item.title);
        let (title, wanted_variants) = (&title, &wanted_variants);
        let searches = candidates.into_iter().map(|p| {
            let item_ref = item;
            let media_type = item.media_type;
            async move {
                let list = tokio::time::timeout(SEARCH_TIMEOUT, p.search(title))
                    .await
                    .unwrap_or_default();
                // Strict match: same media type, compatible release year, and matching title variant.
                // Never fall back across movie <-> series or incompatible years (prevents e.g.
                // "The Odyssey (2026)" playing "The Odyssey (1997)" series).
                let hit = list
                    .iter()
                    .find(|x| {
                        x.media_type == media_type
                            && years_compatible(item_ref, x)
                            && title_variants(x)
                                .iter()
                                .any(|v| wanted_variants.contains(v))
                    })
                    .map(|x| x.url.clone());
                hit.map(|u| (p, u))
            }
        });
        let found: Vec<(Provider, String)> = join_all(searches)
            .await
            .into_iter()
            .flatten()
            .take(MAX_MERGED_PROVIDERS)
            .collect();
        self.resolve_targets(found).await
    }

    /// Episode playback: the series' own provider first; if that fails, the
    /// same season/episode is looked up on alternate providers.
    async fn episode_stream_uncached(
        &self,
        series: &MediaItem,
        episode: &EpisodeItem,
    ) -> Option<StreamResult> {
        // Episodes borrowed from another site (fill_missing_episodes) carry
        // that site's URL; the series' own site cannot open it.
        if same_host(&series.url, &episode.url) {
            if let Some(p) = self.provider_for(&series.provider_id, &series.provider_name) {
                if let Some(res) = self.resolve_targets(vec![(p, episode.url.clone())]).await {
                    return Some(res);
                }
            }
        }

        let alts = series.alternate_matches.iter().filter_map(|alt| {
            let p = self.provider_for(&alt.provider_id, &alt.provider_name)?;
            if !p.supports_series() || p.id().eq_ignore_ascii_case(&series.provider_id) {
                return None;
            }
            Some((p, alt.url.clone()))
        });
        let lookups = alts.map(|(p, url)| async move {
            let d = tokio::time::timeout(EXTRACT_TIMEOUT, p.get_details(&url))
                .await
                .ok()
                .flatten()?;
            let ep = d
                .episodes
                .iter()
                .find(|e| e.season == episode.season && e.episode == episode.episode)?;
            Some((p, ep.url.clone()))
        });
        let targets: Vec<(Provider, String)> = join_all(lookups)
            .await
            .into_iter()
            .flatten()
            .take(MAX_MERGED_PROVIDERS)
            .collect();
        self.resolve_targets(targets).await
    }

    /// Extracts every target in parallel; each provider's sources are probed
    /// and verified as soon as that provider answers. When one provider has a
    /// verified source, the others get `RESOLVE_GRACE` instead of holding
    /// playback hostage to the slowest site.
    async fn resolve_targets(&self, targets: Vec<(Provider, String)>) -> Option<StreamResult> {
        if targets.is_empty() {
            return None;
        }
        let mut pending: FuturesUnordered<_> = targets
            .iter()
            .enumerate()
            .map(|(idx, (p, url))| async move {
                let started = Instant::now();
                let checked = match self.extract_with(p, url).await {
                    Some(res) => checked_sources(res).await,
                    None => Vec::new(),
                };
                let ok = checked.iter().any(|(v, _)| *v == Verdict::Ok);
                health::record(p.id(), Kind::Playback, ok, started.elapsed());
                if checked.is_empty() {
                    return None;
                }
                Some((idx, p.id(), p.name(), checked))
            })
            .collect();

        type Checked = (
            usize,
            &'static str,
            &'static str,
            Vec<(Verdict, StreamVariant)>,
        );
        let mut collected: Vec<Checked> = Vec::new();
        let mut deadline: Option<tokio::time::Instant> = None;
        loop {
            let next = match deadline {
                Some(at) => match tokio::time::timeout_at(at, pending.next()).await {
                    Ok(next) => next,
                    Err(_) => break,
                },
                None => pending.next().await,
            };
            let Some(done) = next else { break };
            let Some((idx, id, name, sources)) = done else {
                continue;
            };
            if deadline.is_none() && sources.iter().any(|(v, _)| *v == Verdict::Ok) {
                deadline = Some(tokio::time::Instant::now() + RESOLVE_GRACE);
            }
            collected.push((idx, id, name, sources));
        }
        drop(pending);

        health::save_if_due();
        // Best-scoring site first (health.rs); the clicked card's own site wins ties.
        collected.sort_by(|a, b| {
            health::score(b.1)
                .total_cmp(&health::score(a.1))
                .then(a.0.cmp(&b.0))
        });
        let prefix = collected.len() > 1;
        let mut ranked: Vec<(Verdict, StreamVariant)> = Vec::new();
        let mut seen = HashSet::new();
        for (_, _, name, sources) in collected {
            for (verdict, mut v) in sources {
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
}

/// One provider's sources with defaults filled in, unreachable and broken
/// ones dropped. A playlist can load while its segments are dead (an error
/// page in place of video), so HLS is followed down to its first segment.
async fn checked_sources(res: StreamResult) -> Vec<(Verdict, StreamVariant)> {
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
        let verdict = if v.is_hls {
            verify_hls(&v.stream_url, &v.referer).await
        } else {
            Verdict::Ok
        };
        (verdict != Verdict::Broken).then_some((verdict, v))
    });
    join_all(checks).await.into_iter().flatten().collect()
}

// -------------------------------------------------------------------- helpers

fn tag_one(mut item: MediaItem, p: &Provider) -> MediaItem {
    item.provider_id = p.id().into();
    item.provider_name = p.name().into();
    item
}

fn tag(items: Vec<MediaItem>, p: &Provider) -> Vec<MediaItem> {
    items.into_iter().map(|i| tag_one(i, p)).collect()
}

fn alternate_of(item: &MediaItem) -> AlternateMatch {
    AlternateMatch {
        provider_id: item.provider_id.clone(),
        provider_name: item.provider_name.clone(),
        url: item.url.clone(),
        title: item.title.clone(),
        media_type: item.media_type,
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

fn extract_plausible_year(text: &str) -> Option<i32> {
    let bytes = text.as_bytes();
    for i in 0..bytes.len().saturating_sub(3) {
        if bytes[i..i + 4].iter().all(|b| b.is_ascii_digit()) {
            let before_ok = i == 0 || !bytes[i - 1].is_ascii_digit();
            let after_ok = i + 4 == bytes.len() || !bytes[i + 4].is_ascii_digit();
            if before_ok && after_ok {
                if let Ok(y) = text[i..i + 4].parse::<i32>() {
                    if (1920..=2030).contains(&y) {
                        return Some(y);
                    }
                }
            }
        }
    }
    None
}

fn year_of(item: &MediaItem) -> Option<i32> {
    item.year
        .as_deref()
        .and_then(|y| y.trim().get(..4))
        .and_then(|y| y.parse::<i32>().ok())
        .filter(|y| (1920..=2030).contains(y))
        .or_else(|| extract_plausible_year(&item.title))
        .or_else(|| extract_plausible_year(&item.url))
}

/// Different releases share titles (remakes, "Dune" 1984/2021). An unknown
/// year must not attach to a known release: it could belong to either.
fn years_compatible(a: &MediaItem, b: &MediaItem) -> bool {
    match (year_of(a), year_of(b)) {
        (Some(x), Some(y)) => (x - y).abs() <= 1,
        (None, None) => true,
        _ => false,
    }
}

fn merge_keys(item: &MediaItem) -> Vec<String> {
    let kind = match item.media_type {
        MediaType::Movie => "m",
        MediaType::Series => "s",
    };
    let mut keys: Vec<String> = title_variants(item)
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
    items.sort_by_cached_key(|i| relevance(i, &q));
}

/// Sources whose titles open in the site's own embedded player (no stream is extracted).
fn is_embed_only(provider_id: &str) -> bool {
    provider_id == "youtube"
}

/// Interleaves provider lists round-robin and folds duplicate titles into the
/// first card's `alternate_matches`.
fn merge_lists(lists: Vec<Vec<MediaItem>>) -> Vec<MediaItem> {
    let mut out: Vec<MediaItem> = Vec::new();
    let mut index: HashMap<String, Vec<usize>> = HashMap::new();
    let mut seen_urls: HashSet<String> = HashSet::new();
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
                    _ => years_compatible(existing, &item),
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
                        && tmdb_ok
                        && net::normalize_title(&strip_trailing_year(&existing.title))
                            == net::normalize_title(&strip_trailing_year(&item.title))
                        && years_compatible(existing, &item)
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
async fn verify_hls(stream_url: &str, referer: &str) -> Verdict {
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
        let parsed = Url::parse(stream_url).ok()?;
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

    #[test]
    fn unavailable_providers_are_not_advertised() {
        let provider_ids: Vec<_> = Aggregator::new()
            .provider_infos()
            .into_iter()
            .map(|provider| provider.id)
            .collect();
        assert!(!provider_ids.iter().any(|id| id == "cizgimax"));
        assert!(!provider_ids.iter().any(|id| id == "hdfilmizle"));
        assert!(provider_ids.iter().any(|id| id == "fullhdfilm"));
        assert_eq!(
            provider_ids.iter().any(|id| id == "hdfilmcehennemi"),
            crate::cloudflare::is_cf_webview_supported()
        );
        assert!(!provider_ids.iter().any(|id| id == "filmmakinesi"));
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
        _ => true,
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
