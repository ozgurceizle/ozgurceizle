/**
 * Geliştirme yardımcısı: arayüzü Tauri olmadan, düz tarayıcıda (`npm run dev`)
 * çalıştırmak için sahte arka uç. Yalnızca `import.meta.env.DEV` iken ve
 * sayfa Tauri içinde değilken yüklenir; sürüm paketine girmez.
 *
 * Katalog birkaç örnek başlıktan oluşur; hepsi herkese açık test yayınlarını
 * (Blender açık filmleri) oynatır. TMDB istekleri, Ayarlar → Görseller (TMDB)
 * penceresinden girilen anahtarla doğrudan TMDB'ye gider. Anahtar olarak
 * `dev` yazılırsa ağa çıkılmaz, uydurma ama biçimi doğru yanıtlar döner
 * (görselsiz); TMDB'ye bağlı ekranlar böyle de denenebilir.
 */
import {mockIPC, mockWindows} from '@tauri-apps/api/mocks';

import type {EpisodeItem, LiveChannel, MediaItem, MediaType, StreamResult, StreamVariant} from './api';

const STREAMS = [
  'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
  'https://bitdash-a.akamaihd.net/content/sintel/hls/playlist.m3u8',
  'https://demo.unified-streaming.com/k8s/features/stable/video/tears-of-steel/tears-of-steel.ism/.m3u8',
];

const PROVIDERS = [
  {id: 'ornek', name: 'Örnek Kaynak', supportsSeries: true},
  {id: 'yedek', name: 'Yedek Kaynak', supportsSeries: true},
  {id: 'youtube', name: 'YouTube (resmî kanallar)', supportsSeries: false},
];

function item(
  title: string,
  year: string,
  mediaType: MediaType,
  rating: string,
  extra: Partial<MediaItem> = {},
): MediaItem {
  const slug = `${title}-${year}`.toLocaleLowerCase('tr-TR').replace(/[^a-z0-9]+/g, '-');
  return {
    title,
    originalTitle: null,
    url: `https://ornek.test/${mediaType}/${slug}`,
    poster: '',
    year,
    rating,
    description: null,
    mediaType,
    providerId: 'ornek',
    providerName: 'Örnek Kaynak',
    episodes: [],
    alternateMatches: [
      {providerId: 'yedek', providerName: 'Yedek Kaynak', url: `https://yedek.test/${slug}`, title, mediaType},
    ],
    ...extra,
  };
}

const CATALOG: MediaItem[] = [
  // Blender açık filmlerinin herkese açık afişleri: vitrin ve kartlar görselli denenebilsin.
  item('Big Buck Bunny', '2008', 'movie', '6.4', {
    poster: 'https://upload.wikimedia.org/wikipedia/commons/c/c5/Big_buck_bunny_poster_big.jpg',
    description: 'Ormanın en iri ve en yumuşak kalpli tavşanı, kendisine eziyet eden üç kemirgene unutamayacakları bir ders vermeye karar verir.',
  }),
  item('Sintel', '2010', 'movie', '7.4', {
    poster: 'https://upload.wikimedia.org/wikipedia/commons/8/8f/Sintel_poster.jpg',
    description: 'Yalnız bir genç kadın, yaralıyken bakıp büyüttüğü yavru ejderhayı aramak için tehlikeli bir yolculuğa çıkar.',
  }),
  item('Tears of Steel', '2012', 'movie', '5.5'),
  item('Elephants Dream', '2006', 'movie', '5.4'),
  item('Yüzüklerin Efendisi: Yüzük Kardeşliği', '2001', 'movie', '8.9', {
    originalTitle: 'The Lord of the Rings: The Fellowship of the Ring',
  }),
  item('Yüzüklerin Efendisi: İki Kule', '2002', 'movie', '8.8', {originalTitle: 'The Lord of the Rings: The Two Towers'}),
  item('Dune: Çöl Gezegeni', '2021', 'movie', '8.0', {originalTitle: 'Dune'}),
  item('Dune: Çöl Gezegeni', '1984', 'movie', '6.3', {originalTitle: 'Dune'}),
  item('Yıldızlararası', '2014', 'movie', '8.7', {originalTitle: 'Interstellar'}),
  item('Başlangıç', '2010', 'movie', '8.8', {originalTitle: 'Inception'}),
  item('Ruhların Kaçışı', '2001', 'movie', '8.6', {originalTitle: 'Spirited Away'}),
  item('Parazit', '2019', 'movie', '8.5', {originalTitle: 'Parasite'}),
  item('Nosferatu', '1922', 'movie', '7.8'),
  item('Metropolis', '1927', 'movie', '8.3'),
  item('The General', '1926', 'movie', '8.1'),
  item('Night of the Living Dead', '1968', 'movie', '7.8'),
  item('Breaking Bad', '2008', 'series', '9.5'),
  item('Lost', '2004', 'series', '8.3'),
  item('Chernobyl', '2019', 'series', '9.3'),
  item('Dark', '2017', 'series', '8.7'),
  item('Sherlock', '2010', 'series', '9.0'),
  item('Black Mirror', '2011', 'series', '8.7'),
  item('Şaban Oğlu Şaban | FULL HD', '1977', 'movie', '', {
    url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
    poster: 'https://i.ytimg.com/vi/aqz-KE-bpKQ/hqdefault.jpg',
    description: 'Arzu Film · YouTube',
    providerId: 'youtube',
    providerName: 'YouTube (resmî kanallar)',
    alternateMatches: [],
  }),
];

const ART_COUNT = (window as unknown as {__DEV_ART__?: number}).__DEV_ART__ ?? 0;

/**
 * Tanıtım ekran görüntüleri için uydurma başlıklar: görseller açık lisanslı Blender
 * filmlerinden (Sintel, Tears of Steel, Big Buck Bunny) kareler olduğundan gerçek film
 * adları kullanılmaz. Yalnızca ekran görüntüsü betiği `__DEV_ART__` verince devreye girer.
 */
const SHOWCASE: [string, string, MediaType, string, string][] = [
  ['Ejderin Kızı', '2024', 'movie', '8.4', 'Kaybettiği küçük ejderhayı aramak için karlı dağları aşan genç bir savaşçının yolculuğu.'],
  ['Köprüdeki Yabancı', '2023', 'series', '8.1', 'Amsterdam’da bir köprüde başlayan tesadüf, iki yabancıyı geleceği kurtarma görevine sürükler.'],
  ['Çayırın Kralı', '2022', 'movie', '7.6', 'Sakin bir çayırda yaşayan dev tavşan, ormanın haylazlarına unutamayacakları bir ders verir.'],
  ['Pazar Yeri', '2024', 'series', '8.7', 'Çölün kıyısındaki eski pazarda her tezgâhın ardında başka bir sır saklanır.'],
  ['Yeşil Hat', '2021', 'movie', '7.9', 'Şehri saran görünmez ağın peşine düşen bir ekip, zamana karşı yarışır.'],
  ['Su Kenarı', '2020', 'movie', '7.2', 'Bir derenin kıyısında geçen, sessiz ve büyüleyici bir doğa masalı.'],
  ['Kızıl Kanatlar', '2025', 'series', '8.9', 'Harabeye dönmüş bir kentin üzerinde süzülen kanatlı muhafızların destanı.'],
  ['Son Nöbet', '2023', 'movie', '8.2', 'Emekliliğine günler kalan bir komutan, son görevinde hiç beklemediği bir düşmanla karşılaşır.'],
  ['Dev Dostum', '2019', 'movie', '7.4', 'Ormanın en büyük ama en yumuşak kalpli sakininin sıcacık hikâyesi.'],
  ['Sisli Tepe', '2024', 'series', '8.5', 'Sisin hiç dağılmadığı bir tepede kaybolan kervanın izini süren bir iz sürücü.'],
  ['Gece Vardiyası', '2022', 'series', '7.8', 'Şehrin karanlık sokaklarında gece boyunca açık kalan tek dükkânın müdavimleri.'],
  ['Elma Ağacı', '2018', 'movie', '7.1', 'Tek bir elma yüzünden başlayan ve bütün ormanı birbirine katan komik bir kovalamaca.'],
  ['Kum Fırtınası', '2025', 'movie', '8.0', 'Uçsuz bucaksız çölde tek başına kalan bir yolcunun hayatta kalma mücadelesi.'],
  ['Makine Mezarlığı', '2021', 'series', '7.7', 'Terk edilmiş robotların arasında yaşayan bir tamircinin keşfettiği eski bir sır.'],
  ['Ormanın Sesi', '2020', 'movie', '7.5', 'Doğanın kendi dilini anlamaya çalışan bir çocuğun büyülü yazı.'],
];

if (ART_COUNT) {
  CATALOG.splice(
    0,
    CATALOG.length,
    ...SHOWCASE.map(([title, year, type, rating, description], k) =>
      item(title, year, type, rating, {description, poster: `https://image.tmdb.org/t/p/w500/devart-p${k % ART_COUNT}.jpg`}),
    ),
  );
}

const SEASONS: Record<string, number[]> = {
  'Breaking Bad': [7, 13, 13, 13, 16],
  Lost: [25, 24, 23, 14, 17, 18],
  Chernobyl: [5],
  Dark: [10, 8, 8],
  Sherlock: [3, 3, 3, 3],
  'Black Mirror': [3, 4, 6],
};

const EPISODE_NAMES = ['Başlangıç', 'Köprü', 'İlk İz', 'Gece Yarısı', 'Eski Dost', 'Fırtına Öncesi', 'Kayıp Harita', 'Son Sahne'];
if (ART_COUNT) for (const [title, , type] of SHOWCASE) if (type === 'series') SEASONS[title] = [8, 8, 6];

function episodesOf(series: MediaItem): EpisodeItem[] {
  const out: EpisodeItem[] = [];
  (SEASONS[series.title] ?? [8]).forEach((count, s) => {
    for (let e = 1; e <= count; e++) {
      out.push({title: '', url: `${series.url}/${s + 1}/${e}`, season: s + 1, episode: e});
    }
  });
  return out;
}

/** Tanıtım görüntülerinde filigransız açık film (ekran görüntüsü betiği yerelden verir). */
const SHOWCASE_VIDEO = 'https://showcase.invalid/sintel.mp4';

function streamFor(seed: string): StreamResult {
  let hash = 0;
  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const variant = (label: string, offset: number): StreamVariant => ({
    label,
    streamUrl: ART_COUNT ? SHOWCASE_VIDEO : STREAMS[(hash + offset) % STREAMS.length],
    referer: '',
    quality: '1080p',
    isHls: !ART_COUNT,
    subtitles: [],
  });
  const sources = ART_COUNT
    ? [variant('Atlas • Türkçe Dublaj', 0), variant('Vega • Altyazılı', 1), variant('Real-Debrid · 1080p', 2)]
    : [variant('Örnek Kaynak • Türkçe Dublaj', 0), variant('Yedek Kaynak • Altyazılı', 1)];
  return {...sources[0], sources};
}

const CHANNELS: LiveChannel[] = ['Haber Bir', 'Spor Bir', 'Belgesel Bir', 'Çocuk Bir', 'Müzik Bir', 'Haber İki'].map(
  (name, index) => ({
    id: `kanal-${index + 1}`,
    name,
    logo: '',
    group: name.split(' ')[0],
    quality: '720p',
    url: STREAMS[index % STREAMS.length],
    isPartTime: false,
    isGeoBlocked: false,
    tvgId: `kanal${index + 1}.tr`,
    tvgName: name,
    chno: index + 1,
    hasCatchup: false,
  }),
);

function programmes(): Record<string, Array<{start: number; stop: number; title: string; desc: string}>> {
  const hour = 3600;
  const base = Math.floor(Date.now() / 1000 / hour) * hour - 3 * hour;
  const names = ['Sabah Kuşağı', 'Ana Haber', 'Belgesel Saati', 'Sinema Kuşağı', 'Gece Yarısı', 'Tekrar'];
  const out: Record<string, Array<{start: number; stop: number; title: string; desc: string}>> = {};
  CHANNELS.forEach((channel, c) => {
    out[channel.id] = Array.from({length: 14}, (_, i) => ({
      start: base + i * hour,
      stop: base + (i + 1) * hour,
      title: `${names[(i + c) % names.length]}`,
      desc: `${channel.name} kanalında örnek program.`,
    }));
  });
  return out;
}

// ── Uydurma TMDB (anahtar "dev" iken) ──────────────────────────────────

const idOf = (media: MediaItem) => 1000 + CATALOG.indexOf(media);
const byId = (id: number) => CATALOG[id - 1000] ?? null;
const LOTR = [1004, 1005];
const FAKE_GENRES = [
  {id: 28, name: 'Aksiyon'},
  {id: 878, name: 'Bilim-Kurgu'},
  {id: 18, name: 'Dram'},
  {id: 12, name: 'Macera'},
];
const person = (id: number, name: string) => ({id, name, profile_path: null, popularity: 30, known_for_department: 'Acting'});
const PEOPLE = ART_COUNT
  ? [person(1, 'Deniz Aydın'), person(2, 'Ece Kaya'), person(3, 'Mert Yalçın')]
  : [person(1, 'Örnek Oyuncu'), person(2, 'Deneme Yıldız'), person(3, 'Tom Hanks')];

/**
 * Tanıtım ekran görüntüleri için yerel görseller (açık lisanslı Blender filmlerinden kareler).
 * Ekran görüntüsü betiği `window.__DEV_ART__` ile kaç görsel olduğunu söyler; TMDB'ye gidilmez,
 * görsel adresleri betiğin kendi dosyalarına yönlendirilir.
 */
function devArt(media: MediaItem): {backdrop_path: string | null; poster_path: string | null} {
  if (!ART_COUNT) return {backdrop_path: null, poster_path: null};
  const k = CATALOG.indexOf(media) % ART_COUNT;
  return {backdrop_path: `/devart-b${k}.jpg`, poster_path: `/devart-p${k}.jpg`};
}

function searchResult(media: MediaItem) {
  const isTv = media.mediaType === 'series';
  const date = `${media.year}-06-01`;
  return {
    id: idOf(media),
    ...(isTv
      ? {name: media.title, original_name: media.originalTitle ?? media.title, first_air_date: date}
      : {title: media.title, original_title: media.originalTitle ?? media.title, release_date: date}),
    overview: media.description ?? `${media.title} için örnek açıklama.`,
    ...devArt(media),
    vote_average: Number(media.rating) || 7,
    media_type: isTv ? 'tv' : 'movie',
  };
}

function fakeTmdb(path: string, params: Record<string, string>): unknown {
  const query = fold(params.query ?? '');
  const search = /^\/search\/(movie|tv|person)$/.exec(path);
  if (search) {
    if (search[1] === 'person') return {results: PEOPLE.filter(p => fold(p.name).includes(query))};
    const type = search[1] === 'tv' ? 'series' : 'movie';
    const year = params.year ?? params.first_air_date_year;
    return {
      results: CATALOG.filter(
        i => i.mediaType === type && fold(`${i.title} ${i.originalTitle ?? ''}`).includes(query) && (!year || i.year === year),
      ).map(searchResult),
    };
  }
  if (/\/images$/.test(path)) return {logos: [], backdrops: []};
  const season = /^\/tv\/(\d+)\/season\/(\d+)$/.exec(path);
  if (season) {
    const media = byId(Number(season[1]));
    const number = Number(season[2]);
    const count = (media && SEASONS[media.title]?.[number - 1]) || 8;
    return {
      season_number: number,
      name: `${number}. Sezon`,
      overview: '',
      episodes: Array.from({length: count}, (_, i) => ({
        season_number: number,
        episode_number: i + 1,
        name: ART_COUNT ? EPISODE_NAMES[i % EPISODE_NAMES.length] : `Örnek bölüm adı ${i + 1}`,
        overview: ART_COUNT
          ? 'Ekip eski köprüde buluşur; ama kimse karşısındakinin gerçekte kim olduğunu bilmemektedir.'
          : `${number}. sezonun ${i + 1}. bölümünde olanların kısa özeti.`,
        still_path: ART_COUNT ? `/devart-b${(i * 4 + number) % ART_COUNT}.jpg` : null,
        air_date: `${Number(media?.year ?? 2010) + number - 1}-01-${String(i + 1).padStart(2, '0')}`,
        runtime: 47,
        vote_average: 8.1,
      })),
    };
  }
  const collection = /^\/collection\/(\d+)$/.exec(path);
  if (collection) {
    return {id: 119, name: 'Yüzüklerin Efendisi [Seri]', overview: '', parts: LOTR.map(id => searchResult(byId(id)!))};
  }
  const who = /^\/person\/(\d+)$/.exec(path);
  if (who) {
    const p = PEOPLE.find(x => x.id === Number(who[1])) ?? PEOPLE[0];
    return {
      ...p,
      biography: `${p.name} için örnek biyografi.`,
      birthday: '1970-05-05',
      place_of_birth: 'İzmir, Türkiye',
      also_known_as: [],
      external_ids: {imdb_id: 'nm0000001', instagram_id: 'ornek', twitter_id: 'ornek'},
      combined_credits: {cast: CATALOG.slice(0, 8).map(m => ({...searchResult(m), character: 'Başrol', vote_count: 900})), crew: []},
      images: {profiles: []},
    };
  }
  const details = /^\/(movie|tv)\/(\d+)$/.exec(path);
  if (details) {
    const id = Number(details[2]);
    const media = byId(id);
    if (!media) throw new Error('TMDB 404');
    const isTv = details[1] === 'tv';
    const seasons = SEASONS[media.title] ?? [];
    return {
      ...searchResult(media),
      tagline: ART_COUNT ? '' : 'Örnek slogan',
      genres: FAKE_GENRES.slice(id % 2, (id % 2) + 3),
      runtime: 118,
      episode_run_time: [47],
      status: isTv ? 'Returning Series' : 'Released',
      vote_count: 4200,
      production_countries: [{name: 'Amerika Birleşik Devletleri'}],
      spoken_languages: [{name: 'İngilizce'}],
      production_companies: [{name: 'Örnek Yapım'}],
      networks: isTv ? [{name: 'Örnek Kanal'}] : [],
      created_by: isTv ? [PEOPLE[1]] : [],
      seasons: seasons.map((count, i) => ({season_number: i + 1, name: `${i + 1}. Sezon`, episode_count: count, overview: ''})),
      number_of_seasons: seasons.length,
      number_of_episodes: seasons.reduce((a, b) => a + b, 0),
      next_episode_to_air: isTv
        ? {season_number: seasons.length, episode_number: 3, name: 'Yeni bölüm', air_date: new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10)}
        : null,
      belongs_to_collection: LOTR.includes(id) ? {id: 119, name: 'Yüzüklerin Efendisi [Seri]'} : null,
      credits: {cast: PEOPLE.map(p => ({...p, character: 'Rol'})), crew: [{...PEOPLE[1], job: 'Director'}]},
      aggregate_credits: {cast: PEOPLE.map(p => ({...p, roles: [{character: 'Rol'}]})), crew: []},
      videos: {results: [{site: 'YouTube', key: 'aqz-KE-bpKQ', name: 'Fragman', type: 'Trailer', iso_639_1: 'en', official: true}]},
      recommendations: {results: CATALOG.filter(m => m !== media && m.mediaType === media.mediaType).slice(0, 6).map(searchResult)},
      similar: {results: []},
      keywords: {keywords: [{name: 'örnek'}]},
      external_ids: {imdb_id: 'tt0000001'},
      release_dates: {results: [{iso_3166_1: 'US', release_dates: [{certification: id % 3 === 0 ? 'R' : 'PG-13'}]}]},
      content_ratings: {results: [{iso_3166_1: 'US', rating: id % 3 === 0 ? 'TV-MA' : 'TV-14'}]},
      reviews: {
        results: [
          {id: 'r1', author: 'ornek', author_details: {name: 'Örnek İzleyici', rating: 8}, content: 'Güzel bir yapım. '.repeat(40), created_at: '2024-03-02T10:00:00Z'},
          {id: 'r2', author: 'deneme', author_details: {rating: null}, content: 'Kısa bir yorum.', created_at: '2023-11-12T10:00:00Z'},
        ],
      },
      'watch/providers': {
        results: {
          TR: {
            link: 'https://www.themoviedb.org/',
            flatrate: [{provider_id: 8, provider_name: 'Örnek Yayın', logo_path: null}],
            rent: [{provider_id: 2, provider_name: 'Örnek Kiralama', logo_path: null}],
          },
        },
      },
    };
  }
  if (path === '/configuration') return {};
  throw new Error(`Uydurma TMDB'de yok: ${path}`);
}

const MOCK_GENRES = ['Aksiyon', 'Komedi', 'Dram', 'Korku', 'Gerilim', 'Bilim Kurgu', 'Macera', 'Animasyon'];

/** `?n=1500`: performans denemeleri için o kadar başlıklı örnek katalog. */
function bigCatalog(): MediaItem[] {
  const wanted = Number(new URLSearchParams(window.location.search).get('n')) || 0;
  if (wanted <= CATALOG.length) return CATALOG;
  const extra = Array.from({length: wanted - CATALOG.length}, (_, i) =>
    item(`Örnek ${i % 3 === 0 ? 'Dizi' : 'Film'} ${i + 1}`, String(1970 + (i % 56)), i % 3 === 0 ? 'series' : 'movie', (5 + (i % 45) / 10).toFixed(1)),
  );
  return [...CATALOG, ...extra];
}

async function tmdbRequest(key: string, path: string, params: Record<string, string>): Promise<unknown> {
  if (!key) throw new Error('TMDB anahtarı yok (Ayarlar → Görseller).');
  if (key === 'dev') return fakeTmdb(path, params);
  const url = new URL(`https://api.themoviedb.org/3${path}`);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  const isToken = key.startsWith('eyJ');
  if (!isToken) url.searchParams.set('api_key', key);
  const response = await fetch(url, isToken ? {headers: {Authorization: `Bearer ${key}`}} : undefined);
  if (!response.ok) throw new Error(`TMDB ${response.status}`);
  return response.json();
}

const fold = (text: string) =>
  text
    .toLocaleLowerCase('tr-TR')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ı/g, 'i');

type Args = Record<string, unknown>;

export function installDevMock() {
  mockWindows('main');
  mockIPC(
    async (cmd, payload) => {
      const args = (payload ?? {}) as Args;
      switch (cmd) {
        case 'set_youtube_key':
        case 'set_debrid':
          return null;
        case 'get_providers':
          return PROVIDERS;
        case 'get_popular':
          return bigCatalog();
        case 'search_media': {
          const query = fold(String(args.query ?? ''));
          return CATALOG.filter(i => fold(`${i.title} ${i.originalTitle ?? ''}`).includes(query));
        }
        case 'get_media_details': {
          const media = args.item as MediaItem;
          return media.mediaType === 'series' ? {...media, episodes: episodesOf(media)} : media;
        }
        case 'extract_movie_stream':
          return streamFor((args.item as MediaItem).url);
        case 'extract_episode_stream':
          return streamFor((args.episode as EpisodeItem).url);
        case 'media_meta': {
          // Gerçek taramadaki gibi: her istek biraz sürer, her başlığa tür ve süre döner.
          await new Promise(resolve => window.setTimeout(resolve, 120));
          const out: Record<string, unknown> = {};
          for (const request of (args.requests ?? []) as Array<{key: string}>) {
            let hash = 0;
            for (const ch of request.key) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
            out[request.key] = {
              genres: [MOCK_GENRES[hash % MOCK_GENRES.length], MOCK_GENRES[(hash >>> 3) % MOCK_GENRES.length]],
              cast: [],
              directors: [],
              durationMin: 70 + (hash % 90),
              description: null,
              rating: null,
            };
          }
          return out;
        }
        case 'tmdb_request':
          return tmdbRequest(String(args.key ?? ''), String(args.path), (args.params ?? {}) as Record<string, string>);
        case 'live_channels':
          return CHANNELS;
        case 'iptv_load':
          return {channels: [], epgUrl: '', account: null};
        case 'iptv_epg':
          return programmes();
        case 'panic_shortcut':
        case 'set_panic_shortcut':
          return null;
        case 'transfer_receive_start':
          return {code: '23-07-4821', address: '192.168.1.20'};
        case 'transfer_receive_poll':
        case 'transfer_receive_stop':
          return null;
        case 'cast_status':
        case 'tv_page_session':
          return {active: false};
        case 'cast_discover':
        case 'tv_page_clients':
          return [];
        // Eklentiler: geliştirmede tarayıcının fetch'i (CORS'a takılabilir; asıl uygulamada Rust yapar).
        case 'plugin_fetch': {
          const req = (args.request ?? {}) as {url: string; method?: string; headers?: Record<string, string>; body?: string};
          const res = await fetch(req.url, {method: req.method, headers: req.headers, body: req.body});
          return {status: res.status, url: res.url, text: await res.text()};
        }
        case 'plugins_set':
          (window as unknown as {__devPlugins?: unknown}).__devPlugins = args.list;
          return Array.isArray(args.list) ? args.list.length : 0;
        case 'plugin_reply':
          return null;
        case 'plugin:app|version':
          return '0.0.0-dev';
        case 'plugin:event|listen':
          return 0;
        case 'plugin:event|unlisten':
          return null;
        case 'plugin:notification|is_permission_granted':
          return false;
        default:
          throw new Error(`Geliştirme modunda yok: ${cmd}`);
      }
    },
    {shouldMockEvents: true},
  );
}
