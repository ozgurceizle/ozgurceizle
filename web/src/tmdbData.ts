import {useEffect, useState} from 'react';

import type {MediaItem} from './api';
import {resolveTmdbRef, tmdb, useMatchVersion, useTmdbKey} from './artwork';
import type {TmdbRef, TmdbType} from './artwork';

/**
 * TMDB'den detay sayfası, sezon/bölüm ve oyuncu verisi. Türkçe metin
 * (`tr-TR`) istenir; Türkçe açıklaması olmayan içerikte ve kişilerde
 * İngilizce metne düşülür. Sonuçlar oturum boyunca bellekte tutulur.
 */

export interface Genre {
  id: number;
  name: string;
}

export interface CastMember {
  id: number;
  name: string;
  character: string;
  profilePath: string | null;
}

export interface CrewMember {
  id: number;
  name: string;
  job: string;
  profilePath: string | null;
}

export interface Recommendation {
  id: number;
  type: TmdbType;
  title: string;
  originalTitle: string;
  year: string | null;
  backdropPath: string | null;
  posterPath: string | null;
  rating: number;
}

export interface Video {
  key: string;
  name: string;
  type: string;
  language: string;
}

export interface SeasonSummary {
  number: number;
  name: string;
  episodeCount: number;
  airDate: string | null;
  posterPath: string | null;
  overview: string;
}

export interface TmdbDetails {
  ref: TmdbRef;
  title: string;
  originalTitle: string;
  tagline: string;
  overview: string;
  genres: Genre[];
  /** Dakika; dizilerde tipik bölüm süresi. */
  runtime: number | null;
  releaseDate: string | null;
  lastAirDate: string | null;
  status: string;
  rating: number;
  voteCount: number;
  certification: string | null;
  countries: string[];
  languages: string[];
  companies: string[];
  networks: string[];
  creators: CrewMember[];
  directors: CrewMember[];
  writers: CrewMember[];
  cast: CastMember[];
  seasons: SeasonSummary[];
  numberOfSeasons: number;
  numberOfEpisodes: number;
  nextEpisode: {season: number; episode: number; name: string; airDate: string} | null;
  videos: Video[];
  recommendations: Recommendation[];
  imdbId: string | null;
  homepage: string | null;
  backdropPath: string | null;
  posterPath: string | null;
  keywords: string[];
  collection: {id: number; name: string} | null;
}

export interface TmdbEpisode {
  season: number;
  episode: number;
  name: string;
  overview: string;
  stillPath: string | null;
  airDate: string | null;
  runtime: number | null;
  rating: number;
  guestStars: CastMember[];
}

export interface TmdbSeason {
  number: number;
  name: string;
  overview: string;
  posterPath: string | null;
  airDate: string | null;
  episodes: TmdbEpisode[];
}

export interface PersonCredit {
  id: number;
  type: TmdbType;
  title: string;
  originalTitle: string;
  year: string | null;
  role: string;
  department: string;
  posterPath: string | null;
  backdropPath: string | null;
  popularity: number;
  rating: number;
  voteCount: number;
  episodeCount: number | null;
}

export interface TmdbPerson {
  id: number;
  name: string;
  biography: string;
  birthday: string | null;
  deathday: string | null;
  placeOfBirth: string | null;
  knownFor: string;
  profilePath: string | null;
  alsoKnownAs: string[];
  photos: string[];
  credits: PersonCredit[];
  imdbId: string | null;
  homepage: string | null;
  instagramId: string | null;
  twitterId: string | null;
  facebookId: string | null;
}

/** Bir film serisi (TMDB "collection"), filmleri çıkış sırasıyla. */
export interface TmdbCollection {
  id: number;
  name: string;
  overview: string;
  backdropPath: string | null;
  parts: Recommendation[];
}

export interface Review {
  id: string;
  author: string;
  /** 10 üzerinden; yazar puan vermediyse null. */
  rating: number | null;
  content: string;
  createdAt: string | null;
  url: string | null;
}

export type WatchKind = 'flatrate' | 'free' | 'ads' | 'rent' | 'buy';

export interface WatchProvider {
  id: number;
  name: string;
  logoPath: string | null;
  kind: WatchKind;
}

/** Yorumlar ve Türkiye'de yasal olarak izlenebildiği yerler. */
export interface TmdbExtras {
  reviews: Review[];
  providers: WatchProvider[];
  providersLink: string | null;
}

export interface PersonHit {
  id: number;
  name: string;
  profilePath: string | null;
  knownFor: string;
  /** Bilinen birkaç işinin adı. */
  titles: string[];
}

// ── Ham TMDB yanıtları (yalnızca kullanılan alanlar) ───────────────────

/* eslint-disable @typescript-eslint/no-explicit-any */
type Raw = any;

const DEPARTMENTS: Record<string, string> = {
  Acting: 'Oyunculuk',
  Directing: 'Yönetmenlik',
  Writing: 'Senaryo',
  Production: 'Yapımcılık',
  Sound: 'Müzik ve ses',
  Camera: 'Görüntü',
  Editing: 'Kurgu',
  Art: 'Sanat',
  'Costume & Make-Up': 'Kostüm ve makyaj',
  Crew: 'Ekip',
  'Visual Effects': 'Görsel efekt',
  Lighting: 'Işık',
  Creator: 'Yaratıcı',
};

export function departmentName(department: string): string {
  return DEPARTMENTS[department] ?? department;
}

const STATUSES: Record<string, string> = {
  'Returning Series': 'Devam ediyor',
  Ended: 'Sona erdi',
  Canceled: 'İptal edildi',
  'In Production': 'Yapım aşamasında',
  Planned: 'Planlandı',
  Pilot: 'Pilot',
  Released: 'Yayında',
  'Post Production': 'Post prodüksiyon',
  Rumored: 'Söylenti',
};

const yearOfDate = (date: string | null | undefined): string | null => (date && date.length >= 4 ? date.slice(0, 4) : null);

function toCast(raw: Raw[], limit = 40): CastMember[] {
  return (raw ?? []).slice(0, limit).map((c: Raw) => ({
    id: c.id,
    name: c.name,
    character:
      c.character ??
      (Array.isArray(c.roles) ? c.roles.map((r: Raw) => r.character).filter(Boolean).slice(0, 2).join(', ') : '') ??
      '',
    profilePath: c.profile_path ?? null,
  }));
}

function toCrew(raw: Raw[], jobs: string[]): CrewMember[] {
  const seen = new Set<number>();
  const out: CrewMember[] = [];
  for (const c of raw ?? []) {
    const job: string = c.job ?? c.jobs?.[0]?.job ?? '';
    if (!jobs.includes(job) || seen.has(c.id)) continue;
    seen.add(c.id);
    out.push({id: c.id, name: c.name, job, profilePath: c.profile_path ?? null});
  }
  return out;
}

function toRecommendation(r: Raw, fallbackType: TmdbType): Recommendation {
  const type: TmdbType = r.media_type === 'tv' || r.media_type === 'movie' ? r.media_type : fallbackType;
  return {
    id: r.id,
    type,
    title: r.title ?? r.name ?? '',
    originalTitle: r.original_title ?? r.original_name ?? '',
    year: yearOfDate(r.release_date ?? r.first_air_date),
    backdropPath: r.backdrop_path ?? null,
    posterPath: r.poster_path ?? null,
    rating: r.vote_average ?? 0,
  };
}

export function certificationOf(raw: Raw, type: TmdbType): string | null {
  if (type === 'tv') {
    const list: Raw[] = raw.content_ratings?.results ?? [];
    return (list.find(r => r.iso_3166_1 === 'TR') ?? list.find(r => r.iso_3166_1 === 'US'))?.rating || null;
  }
  const list: Raw[] = raw.release_dates?.results ?? [];
  for (const country of ['TR', 'US']) {
    const entry = list.find(r => r.iso_3166_1 === country);
    const cert = entry?.release_dates?.find((d: Raw) => d.certification)?.certification;
    if (cert) return cert;
  }
  return null;
}

function videosOf(raw: Raw): Video[] {
  const list: Raw[] = raw.videos?.results ?? [];
  const rank = (v: Raw) =>
    (v.site === 'YouTube' ? 0 : 100) +
    (v.type === 'Trailer' ? 0 : v.type === 'Teaser' ? 1 : 5) +
    (v.iso_639_1 === 'tr' ? 0 : 2) +
    (v.official ? 0 : 1);
  return list
    .filter(v => v.site === 'YouTube' && v.key)
    .sort((a, b) => rank(a) - rank(b))
    .map(v => ({key: v.key, name: v.name, type: v.type, language: v.iso_639_1}));
}

// ── İstekler ───────────────────────────────────────────────────────────

// Uzun oturumda bellek şişmesin: en eski sonuçlar atılır (en son kullanılan sona taşınır).
const MEMO_LIMIT = 300;
const memo = new Map<string, Promise<unknown>>();
export function once<T>(key: string, load: () => Promise<T>): Promise<T> {
  let pending = memo.get(key) as Promise<T> | undefined;
  if (pending) {
    memo.delete(key);
    memo.set(key, pending);
    return pending;
  }
  pending = load();
  const own = pending;
  memo.set(key, own);
  // Yalnızca kendi kaydını sil: arada aynı anahtara yeni istek konduysa ona dokunma.
  own.catch(() => {
    if (memo.get(key) === own) memo.delete(key);
  });
  while (memo.size > MEMO_LIMIT) {
    const oldest = memo.keys().next().value;
    if (oldest === undefined) break;
    memo.delete(oldest);
  }
  return pending;
}

export function fetchDetails(ref: TmdbRef): Promise<TmdbDetails> {
  return once(`details:${ref.type}:${ref.id}`, async () => {
    const isTv = ref.type === 'tv';
    const raw: Raw = await tmdb(`/${ref.type}/${ref.id}`, {
      language: 'tr-TR',
      append_to_response: [
        isTv ? 'aggregate_credits' : 'credits',
        isTv ? 'content_ratings' : 'release_dates',
        'videos',
        'recommendations',
        'similar',
        'keywords',
        'external_ids',
      ].join(','),
      include_video_language: 'tr,en,null',
    });
    // Türkçe açıklama yoksa İngilizcesini al.
    let overview: string = raw.overview ?? '';
    let tagline: string = raw.tagline ?? '';
    if (!overview) {
      const en: Raw = await tmdb(`/${ref.type}/${ref.id}`, {language: 'en-US'}).catch(() => ({}));
      overview = en.overview ?? '';
      tagline = tagline || en.tagline || '';
    }
    const credits = isTv ? raw.aggregate_credits : raw.credits;
    const recs: Raw[] = [...(raw.recommendations?.results ?? []), ...(raw.similar?.results ?? [])];
    const seenRec = new Set<number>();
    return {
      ref,
      title: raw.title ?? raw.name ?? '',
      originalTitle: raw.original_title ?? raw.original_name ?? '',
      tagline,
      overview,
      genres: raw.genres ?? [],
      runtime: isTv ? raw.episode_run_time?.[0] ?? raw.last_episode_to_air?.runtime ?? null : raw.runtime || null,
      releaseDate: (isTv ? raw.first_air_date : raw.release_date) || null,
      lastAirDate: raw.last_air_date || null,
      status: STATUSES[raw.status] ?? raw.status ?? '',
      rating: raw.vote_average ?? 0,
      voteCount: raw.vote_count ?? 0,
      certification: certificationOf(raw, ref.type),
      countries: (raw.production_countries ?? []).map((c: Raw) => c.name),
      languages: (raw.spoken_languages ?? []).map((l: Raw) => l.name || l.english_name).filter(Boolean),
      companies: (raw.production_companies ?? []).map((c: Raw) => c.name),
      networks: (raw.networks ?? []).map((n: Raw) => n.name),
      creators: (raw.created_by ?? []).map((c: Raw) => ({id: c.id, name: c.name, job: 'Yaratıcı', profilePath: c.profile_path ?? null})),
      directors: toCrew(credits?.crew, ['Director']),
      writers: toCrew(credits?.crew, ['Screenplay', 'Writer', 'Novel', 'Story']).slice(0, 4),
      cast: toCast(credits?.cast),
      seasons: (raw.seasons ?? [])
        .map((s: Raw) => ({
          number: s.season_number,
          name: s.name,
          episodeCount: s.episode_count,
          airDate: s.air_date || null,
          posterPath: s.poster_path ?? null,
          overview: s.overview ?? '',
        }))
        .sort((a: SeasonSummary, b: SeasonSummary) => (a.number === 0 ? 1 : b.number === 0 ? -1 : a.number - b.number)),
      numberOfSeasons: raw.number_of_seasons ?? 0,
      numberOfEpisodes: raw.number_of_episodes ?? 0,
      nextEpisode: raw.next_episode_to_air
        ? {
            season: raw.next_episode_to_air.season_number,
            episode: raw.next_episode_to_air.episode_number,
            name: raw.next_episode_to_air.name,
            airDate: raw.next_episode_to_air.air_date,
          }
        : null,
      videos: videosOf(raw),
      recommendations: recs
        .filter(r => !seenRec.has(r.id) && seenRec.add(r.id))
        .map(r => toRecommendation(r, ref.type))
        .slice(0, 20),
      imdbId: raw.imdb_id ?? raw.external_ids?.imdb_id ?? null,
      homepage: raw.homepage || null,
      backdropPath: raw.backdrop_path ?? null,
      posterPath: raw.poster_path ?? null,
      keywords: (raw.keywords?.keywords ?? raw.keywords?.results ?? []).map((k: Raw) => k.name).slice(0, 12),
      collection: raw.belongs_to_collection ? {id: raw.belongs_to_collection.id, name: raw.belongs_to_collection.name} : null,
    };
  });
}

export function fetchSeason(tvId: number, season: number): Promise<TmdbSeason> {
  return once(`season:${tvId}:${season}`, async () => {
    const raw: Raw = await tmdb(`/tv/${tvId}/season/${season}`, {language: 'tr-TR'});
    // Bölüm açıklamalarının çoğu Türkçe yoksa İngilizcelerini ekle.
    const episodes: Raw[] = raw.episodes ?? [];
    let english: Raw[] = [];
    if (episodes.some(e => !e.overview)) {
      english = ((await tmdb<Raw>(`/tv/${tvId}/season/${season}`, {language: 'en-US'}).catch(() => ({}))).episodes ?? []) as Raw[];
    }
    const genericName = (name: string) => /^(\d+\. Bölüm|Bölüm \d+|Episode \d+)$/i.test(name.trim());
    return {
      number: raw.season_number ?? season,
      name: raw.name ?? `${season}. Sezon`,
      overview: raw.overview ?? '',
      posterPath: raw.poster_path ?? null,
      airDate: raw.air_date || null,
      episodes: episodes.map(e => {
        const en = english.find(x => x.episode_number === e.episode_number);
        const name: string = e.name && !genericName(e.name) ? e.name : en?.name && !genericName(en.name) ? en.name : e.name ?? '';
        return {
          season: e.season_number ?? season,
          episode: e.episode_number,
          name,
          overview: e.overview || en?.overview || '',
          stillPath: e.still_path ?? null,
          airDate: e.air_date || null,
          runtime: e.runtime ?? null,
          rating: e.vote_average ?? 0,
          guestStars: toCast(e.guest_stars ?? [], 12),
        };
      }),
    };
  });
}

export function fetchPerson(id: number): Promise<TmdbPerson> {
  return once(`person:${id}`, async () => {
    const raw: Raw = await tmdb(`/person/${id}`, {
      language: 'tr-TR',
      append_to_response: 'combined_credits,images,external_ids',
    });
    let biography: string = raw.biography ?? '';
    if (!biography) {
      const en: Raw = await tmdb(`/person/${id}`, {language: 'en-US'}).catch(() => ({}));
      biography = en.biography ?? '';
    }
    const credits: PersonCredit[] = [];
    const byKey = new Map<string, PersonCredit>();
    const add = (c: Raw, role: string, department: string) => {
      if (c.media_type !== 'movie' && c.media_type !== 'tv') return;
      // Talk show, haber ve ödül törenleri filmografiyi doldurmasın.
      if (c.media_type === 'tv' && (c.genre_ids ?? []).some((g: number) => g === 10767 || g === 10763)) return;
      const key = `${c.media_type}:${c.id}`;
      const existing = byKey.get(key);
      if (existing) {
        if (role && !existing.role.includes(role)) existing.role = existing.role ? `${existing.role}, ${role}` : role;
        return;
      }
      const credit: PersonCredit = {
        id: c.id,
        type: c.media_type,
        title: c.title ?? c.name ?? '',
        originalTitle: c.original_title ?? c.original_name ?? '',
        year: yearOfDate(c.release_date ?? c.first_air_date),
        role,
        department,
        posterPath: c.poster_path ?? null,
        backdropPath: c.backdrop_path ?? null,
        popularity: c.popularity ?? 0,
        rating: c.vote_average ?? 0,
        voteCount: c.vote_count ?? 0,
        episodeCount: c.episode_count ?? null,
      };
      byKey.set(key, credit);
      credits.push(credit);
    };
    for (const c of raw.combined_credits?.cast ?? []) add(c, c.character ?? '', 'Acting');
    for (const c of raw.combined_credits?.crew ?? []) add(c, c.job ?? '', c.department ?? 'Crew');
    return {
      id: raw.id,
      name: raw.name ?? '',
      biography,
      birthday: raw.birthday || null,
      deathday: raw.deathday || null,
      placeOfBirth: raw.place_of_birth || null,
      knownFor: departmentName(raw.known_for_department ?? ''),
      profilePath: raw.profile_path ?? null,
      alsoKnownAs: raw.also_known_as ?? [],
      photos: (raw.images?.profiles ?? []).map((p: Raw) => p.file_path).slice(0, 12),
      credits,
      imdbId: raw.imdb_id ?? raw.external_ids?.imdb_id ?? null,
      homepage: raw.homepage || null,
      instagramId: raw.external_ids?.instagram_id || null,
      twitterId: raw.external_ids?.twitter_id || null,
      facebookId: raw.external_ids?.facebook_id || null,
    };
  });
}

export function fetchCollection(id: number): Promise<TmdbCollection> {
  return once(`collection:${id}`, async () => {
    const raw: Raw = await tmdb(`/collection/${id}`, {language: 'tr-TR'});
    const parts: Raw[] = [...(raw.parts ?? [])].sort((a, b) =>
      // Tarihi olmayan (duyurulmuş) filmler sona.
      (a.release_date || '9999').localeCompare(b.release_date || '9999'),
    );
    return {
      id: raw.id,
      name: raw.name ?? '',
      overview: raw.overview ?? '',
      backdropPath: raw.backdrop_path ?? null,
      parts: parts.map(p => toRecommendation(p, 'movie')),
    };
  });
}

const WATCH_KINDS: WatchKind[] = ['flatrate', 'free', 'ads', 'rent', 'buy'];

export function fetchExtras(ref: TmdbRef): Promise<TmdbExtras> {
  return once(`extras:${ref.type}:${ref.id}`, async () => {
    // Dil verilmez: Türkçe yorum neredeyse hiç yok, TMDB varsayılanı (İngilizce) gelir.
    const raw: Raw = await tmdb(`/${ref.type}/${ref.id}`, {append_to_response: 'reviews,watch/providers'});
    const reviews: Review[] = ((raw.reviews?.results ?? []) as Raw[])
      .filter(r => typeof r.content === 'string' && r.content.trim().length > 0)
      .slice(0, 8)
      .map(r => ({
        id: String(r.id),
        author: r.author_details?.name || r.author || 'Anonim',
        rating: typeof r.author_details?.rating === 'number' ? r.author_details.rating : null,
        content: r.content.replace(/\r/g, '').trim(),
        createdAt: typeof r.created_at === 'string' ? r.created_at.slice(0, 10) : null,
        url: r.url || null,
      }));
    const tr: Raw = raw['watch/providers']?.results?.TR ?? null;
    const seen = new Set<number>();
    const providers: WatchProvider[] = [];
    for (const kind of WATCH_KINDS) {
      for (const p of (tr?.[kind] ?? []) as Raw[]) {
        if (seen.has(p.provider_id)) continue;
        seen.add(p.provider_id);
        providers.push({id: p.provider_id, name: p.provider_name, logoPath: p.logo_path ?? null, kind});
      }
    }
    return {reviews, providers, providersLink: tr?.link || null};
  });
}

/** Kişi araması: fotoğrafı olan, en bilinen birkaç sonuç. */
export function searchPeople(query: string): Promise<PersonHit[]> {
  const text = query.trim();
  if (text.length < 3) return Promise.resolve([]);
  return once(`people:${text.toLocaleLowerCase('tr-TR')}`, async () => {
    const raw: Raw = await tmdb('/search/person', {query: text, language: 'tr-TR'});
    return ((raw.results ?? []) as Raw[])
      .filter(p => p.profile_path && (p.popularity ?? 0) >= 1)
      .slice(0, 8)
      .map(p => ({
        id: p.id,
        name: p.name ?? '',
        profilePath: p.profile_path ?? null,
        knownFor: departmentName(p.known_for_department ?? ''),
        titles: ((p.known_for ?? []) as Raw[])
          .map(k => k.title ?? k.name)
          .filter(Boolean)
          .slice(0, 2),
      }));
  });
}

// ── Hook'lar ───────────────────────────────────────────────────────────

export type Loadable<T> = {status: 'loading'} | {status: 'ready'; data: T} | {status: 'missing'} | {status: 'error'; error: string};

function useLoad<T>(key: string | null, load: () => Promise<T | null>): Loadable<T> {
  const [state, setState] = useState<Loadable<T>>({status: 'loading'});
  useEffect(() => {
    if (key === null) {
      setState({status: 'missing'});
      return;
    }
    let isCurrent = true;
    setState({status: 'loading'});
    load().then(
      data => isCurrent && setState(data ? {status: 'ready', data} : {status: 'missing'}),
      err => isCurrent && setState({status: 'error', error: String(err?.message ?? err)}),
    );
    return () => {
      isCurrent = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state;
}

/** Uygulamadaki içeriğin TMDB detayları. */
export function useTmdbDetails(item: MediaItem | null): Loadable<TmdbDetails> {
  const key = useTmdbKey();
  // Elle eşleştirme değişince yeniden yüklenir.
  const version = useMatchVersion();
  return useLoad(item && key ? `${item.mediaType}|${item.url}|${key.length}|${version}` : null, async () => {
    const ref = item ? await resolveTmdbRef(item) : null;
    return ref ? fetchDetails(ref) : null;
  });
}

/** TMDB kimliğiyle bilinen içeriğin detayları (oyuncu sayfasından açılanlar). */
export function useTmdbDetailsByRef(ref: TmdbRef | null): Loadable<TmdbDetails> {
  return useLoad(ref ? `${ref.type}:${ref.id}` : null, () => (ref ? fetchDetails(ref) : Promise.resolve(null)));
}

export function useTmdbSeason(tvId: number | null, season: number | null): Loadable<TmdbSeason> {
  return useLoad(tvId !== null && season !== null ? `${tvId}:${season}` : null, () =>
    tvId !== null && season !== null ? fetchSeason(tvId, season) : Promise.resolve(null),
  );
}

export function useTmdbPerson(id: number | null): Loadable<TmdbPerson> {
  return useLoad(id !== null ? String(id) : null, () => (id !== null ? fetchPerson(id) : Promise.resolve(null)));
}

export function useTmdbCollection(id: number | null): Loadable<TmdbCollection> {
  return useLoad(id !== null ? `collection:${id}` : null, () => (id !== null ? fetchCollection(id) : Promise.resolve(null)));
}

export function useTmdbExtras(ref: TmdbRef | null): Loadable<TmdbExtras> {
  return useLoad(ref ? `extras:${ref.type}:${ref.id}` : null, () => (ref ? fetchExtras(ref) : Promise.resolve(null)));
}

/** Arama metnine uyan kişiler; anahtar yoksa ya da metin kısaysa boş. */
export function usePeopleSearch(query: string): PersonHit[] {
  const key = useTmdbKey();
  const text = query.trim();
  const state = useLoad(key && text.length >= 3 ? `people:${text}` : null, () => searchPeople(text));
  return state.status === 'ready' ? state.data : [];
}

/** Dizinin bir bölümünün TMDB görsel yolu ("Devam et" kartı); yoksa null. */
export function useEpisodeStill(item: MediaItem | null, season: number | null, episode: number | null, isEnabled = true): string | null {
  const key = useTmdbKey();
  const wanted = item && key && isEnabled && item.mediaType === 'series' && season !== null && episode !== null;
  const state = useLoad(wanted ? `still|${item.url}|${season}|${episode}` : null, async () => {
    const ref = item ? await resolveTmdbRef(item) : null;
    if (!ref || ref.type !== 'tv' || season === null) return null;
    const data = await fetchSeason(ref.id, season);
    return data.episodes.find(e => e.episode === episode)?.stillPath ?? null;
  });
  return state.status === 'ready' ? state.data : null;
}

// ── Biçimlendirme ──────────────────────────────────────────────────────

export function formatDate(date: string | null | undefined): string | null {
  if (!date) return null;
  const d = new Date(`${date}T00:00:00`);
  return Number.isNaN(d.getTime()) ? date : d.toLocaleDateString('tr-TR', {day: 'numeric', month: 'long', year: 'numeric'});
}

export function formatRuntime(minutes: number | null | undefined): string | null {
  if (!minutes) return null;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? (m ? `${h} sa ${m} dk` : `${h} sa`) : `${m} dk`;
}

export function ageOf(birthday: string | null, deathday: string | null): number | null {
  if (!birthday) return null;
  const end = deathday ? new Date(deathday) : new Date();
  const start = new Date(birthday);
  let age = end.getFullYear() - start.getFullYear();
  const m = end.getMonth() - start.getMonth();
  if (m < 0 || (m === 0 && end.getDate() < start.getDate())) age--;
  return Number.isFinite(age) ? age : null;
}

export function isFuture(date: string | null | undefined): boolean {
  return !!date && new Date(`${date}T00:00:00`).getTime() > Date.now();
}
