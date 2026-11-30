/**
 * İçerik robotu: serbest metin isteğini yerel olarak anlar ve kataloğdan
 * (tüm sağlayıcıların popüler listeleri) öneri seçer. Tanımadığı bir istek
 * başlık araması olarak bütün sağlayıcılarda aranır. Ağ dışında model yok.
 */
import type {MediaItem, MediaType} from './api';
import {metaOf} from './meta';

export interface RobotReply {
  text: string;
  items: MediaItem[];
}

export interface RobotSuggestion {
  label: string;
  prompt: string;
}

export const ROBOT_SUGGESTIONS: RobotSuggestion[] = [
  {label: 'Şaşırt beni', prompt: 'Şaşırt beni'},
  {label: 'Güldürecek bir şey', prompt: 'Bu akşam güldürecek bir film'},
  {label: 'Korku', prompt: 'Korku filmi'},
  {label: 'Yüksek puanlı filmler', prompt: 'En yüksek puanlı filmler'},
  {label: 'Yeni diziler', prompt: 'Yeni çıkan diziler'},
  {label: 'Dublaj + altyazı', prompt: 'Çok kaynaklı içerikler'},
  {label: 'Bu yılın filmleri', prompt: `${new Date().getFullYear()} filmleri`},
];

const MAX_RESULTS = 8;

export const fold = (raw: string) =>
  raw
    .toLocaleLowerCase('tr-TR')
    .replace(/ı/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c');

const INTENTS = {
  greet: /\b(merhaba|selam|hey|naber|sa)\b/,
  series: /\bdizi(ler|leri|si)?\b/,
  movie: /\bfilm(ler|leri|i)?\b/,
  newest: /\b(yeni|son cikan|guncel|taze|vizyon)\w*/,
  top: /\b(puan|iyi|en iyi|imdb|kaliteli|begenilen|efsane|klasik)\w*/,
  random: /\b(rastgele|sasirt|ne izlesem|bilmiyorum|fark etmez|oner|surpriz|karar veremedim)\w*/,
  multi: /\b(dublaj|altyazi|cok kaynak|kaynakli|kaynak)\w*/,
};

/** Mood / genre words (folded) → genre names from meta.ts. */
const GENRE_WORDS: [RegExp, string][] = [
  [/\b(gul|guldur|komik|komedi|eglen|kahkaha)\w*/, 'Komedi'],
  [/\b(kork|gerilim|gergin|heyecan|thriller)\w*/, 'Korku'],
  [/\b(aksiyon|patlama|dovus)\w*/, 'Aksiyon'],
  [/\b(romant|ask|sevgili)\w*/, 'Romantik'],
  [/\b(dram|duygusal|aglat|hüzün|huzun)\w*/, 'Dram'],
  [/\b(bilim ?kurgu|uzay|gelecek)\w*/, 'Bilim Kurgu'],
  [/\b(fantastik|buyu|ejderha)\w*/, 'Fantastik'],
  [/\b(animasyon|cizgi|cocuk)\w*/, 'Animasyon'],
  [/\b(anime)\b/, 'Anime'],
  [/\b(aile)\w*/, 'Aile'],
  [/\b(macera)\w*/, 'Macera'],
  [/\b(suc|polisiye|dedektif|mafya)\w*/, 'Suç'],
  [/\b(gizem|esrar)\w*/, 'Gizem'],
  [/\b(belgesel)\w*/, 'Belgesel'],
  [/\b(savas)\w*/, 'Savaş'],
  [/\b(tarih)\w*/, 'Tarih'],
];

/** Words that only steer the robot and are dropped before a title search. */
const FILLER =
  /\b(bana|beni|bize|bir|bi|biraz|lutfen|icin|izle|izlemek|istiyorum|ister|misin|bul|goster|getir|ara|en|cok|ve|ile|olan|tane|bu|aksam|gece|bugun|yuksek|dusuk|cikan|cikmis|icerik\w*|seyir\w*|guzel|harika|sey\w*|tur\w*|yapim\w*|oneri\w*|liste\w*)\b/g;

export function ratingOf(item: MediaItem): number {
  const value = parseFloat(String(item.rating ?? '').replace(',', '.'));
  return Number.isFinite(value) && value <= 10 ? value : 0;
}

export function yearOf(item: MediaItem): number {
  const value = parseInt(String(item.year ?? ''), 10);
  return Number.isFinite(value) ? value : 0;
}

/** Deterministic shuffle so "today's pick" stays stable for the day. */
export function seededShuffle<T>(list: T[], seed: number): T[] {
  const out = [...list];
  let state = seed || 1;
  for (let i = out.length - 1; i > 0; i -= 1) {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    const j = state % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function todaySeed(): number {
  const d = new Date();
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

function typeLabel(type: MediaType | null): string {
  if (type === 'series') return 'dizi';
  if (type === 'movie') return 'film';
  return 'içerik';
}

export async function askRobot(
  input: string,
  catalog: MediaItem[],
  search: (query: string) => Promise<MediaItem[]>,
): Promise<RobotReply> {
  const text = fold(input.trim());
  if (!text) return {text: 'Ne izlemek istediğini yazman yeterli; ruh haline göre de önerebilirim.', items: []};

  const wantsSeries = INTENTS.series.test(text);
  const wantsMovie = INTENTS.movie.test(text);
  const type: MediaType | null = wantsSeries && !wantsMovie ? 'series' : wantsMovie && !wantsSeries ? 'movie' : null;
  const yearMatch = text.match(/\b(19|20)\d{2}\b/);
  const year = yearMatch ? Number(yearMatch[0]) : null;

  const flags = {
    greet: INTENTS.greet.test(text),
    newest: INTENTS.newest.test(text),
    top: INTENTS.top.test(text),
    random: INTENTS.random.test(text),
    multi: INTENTS.multi.test(text),
  };

  let pool = catalog.filter(item => !type || item.mediaType === type);
  const reasons: string[] = [];

  // "Bu akşam güldürecek bir şey" → Komedi; genres come from the titles' pages (meta.ts).
  const genres = GENRE_WORDS.filter(([re]) => re.test(text)).map(([, g]) => g);
  if (genres.length > 0) {
    const matching = pool.filter(item => metaOf(item)?.genres.some(g => genres.includes(g)));
    if (matching.length > 0) {
      pool = seededShuffle(matching, Date.now() % 2147483647);
      reasons.push(genres.map(g => g.toLocaleLowerCase('tr-TR')).join(' / ') + ' türünde');
    }
  }

  if (year) {
    pool = pool.filter(item => yearOf(item) === year);
    reasons.push(`${year} yapımı`);
  }
  if (flags.multi) {
    pool = pool.filter(item => item.alternateMatches.length > 0);
    pool.sort((a, b) => b.alternateMatches.length - a.alternateMatches.length);
    reasons.push('birden çok kaynakta (dublaj/altyazı seçenekli)');
  }
  if (flags.newest && !year) {
    pool = [...pool].sort((a, b) => yearOf(b) - yearOf(a));
    reasons.push('en yeni');
  }
  if (flags.top) {
    pool = pool.filter(item => ratingOf(item) > 0).sort((a, b) => ratingOf(b) - ratingOf(a));
    reasons.push('en yüksek puanlı');
  }
  if (flags.random) {
    pool = seededShuffle(pool, Date.now() % 2147483647);
    reasons.push('rastgele seçilmiş');
  }

  const understood = Boolean(year) || Object.values(flags).some(Boolean) || type !== null || genres.length > 0;
  let leftover = text;
  for (const [re] of GENRE_WORDS) leftover = leftover.replace(new RegExp(re.source, 'g'), ' ');
  leftover = leftover
    .replace(INTENTS.series, ' ')
    .replace(INTENTS.movie, ' ')
    .replace(INTENTS.newest, ' ')
    .replace(INTENTS.top, ' ')
    .replace(INTENTS.random, ' ')
    .replace(INTENTS.multi, ' ')
    .replace(INTENTS.greet, ' ')
    .replace(/\b(19|20)\d{2}\b/g, ' ')
    .replace(FILLER, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Anything left that is not an instruction is most likely a title.
  if (leftover.length >= 2) {
    const results = await search(input.replace(/\b(dizisi|filmi|dizi|film)\b/gi, '').trim() || input);
    // Some sites answer unknown queries with filler; keep titles that share a word.
    const words = leftover.split(' ').filter(w => w.length >= 3);
    const titlesOf = (item: MediaItem) =>
      fold([item.title, item.originalTitle ?? '', ...item.alternateMatches.map(m => m.title)].join(' '));
    const typed = results.filter(item => !type || item.mediaType === type);
    const relevant = words.length ? typed.filter(item => words.some(w => titlesOf(item).includes(w))) : typed;
    const hits = (relevant.length > 0 ? relevant : typed).slice(0, MAX_RESULTS);
    if (hits.length > 0) {
      return {text: `“${input.trim()}” için ${hits.length} sonuç buldum. Birine tıklaman yeterli.`, items: hits};
    }
    if (!understood) {
      return {
        text: `“${input.trim()}” için hiçbir sağlayıcıda eşleşme bulamadım. Farklı yazımla dene ya da “şaşırt beni” de.`,
        items: [],
      };
    }
  }

  if (flags.greet && !understood) {
    return {text: 'Merhaba! Ruh haline göre film ya da dizi önerebilirim. Aşağıdaki önerilerden birini seç ya da bir başlık yaz.', items: []};
  }

  if (!understood) {
    pool = seededShuffle(pool, Date.now() % 2147483647);
    reasons.push('rastgele seçilmiş');
  }

  const items = pool.slice(0, MAX_RESULTS);
  if (items.length === 0) {
    return {text: `Bu ölçütlere uyan bir ${typeLabel(type)} bulamadım. Ölçütü biraz gevşetmeyi dene.`, items: []};
  }
  const why = reasons.length ? reasons.join(', ') : 'senin için seçilmiş';
  return {text: `İşte ${why} ${items.length} ${typeLabel(type)}:`, items};
}
