/**
 * Giriş jeneriği otomatik bulucu.
 *
 * Bir bölüm izlenirken ilk 10 dakikanın ses parmak izi çıkarılır (saniyede
 * 10 kare; her kare 32 bitlik bir özet: komşu frekans bantlarının enerji farkı
 * bir önceki kareye göre arttı mı azaldı mı). Aynı diziden iki bölümün izi
 * olunca ikisinde de aynı sırayla geçen en uzun bölüm (15 sn–2,5 dk) giriş
 * jeneriği sayılır ve şablon olarak saklanır. Sonraki bölümlerde şablonun ilk
 * saniyeleri duyulduğu anda "Girişi atla" düğmesi çıkar.
 *
 * Hepsi cihazda çalışır; ses ya da iz hiçbir yere gönderilmez.
 */

const STORE_KEY = 'ozgurceizle.introPrints.v1';
export const FPS = 10;
/** Parmak izi çıkarılan süre (sn). */
export const LISTEN_SECONDS = 600;
const FRAMES = LISTEN_SECONDS * FPS;
const BANDS = 33;
/** Bir karenin "aynı" sayılması için en fazla farklı bit (32 üzerinden). */
const FRAME_BITS = 10;
const MIN_INTRO = 15 * FPS;
const MAX_INTRO = 150 * FPS;
/** Eşleşme içinde tolere edilen kısa kopukluk (kare). */
const GAP = 8;
const MAX_SERIES = 40;

/* ------------------------------------------------------------- kayıt */

interface SeriesPrints {
  /** Bölüm anahtarı → base64 parmak izi (0 = o kare dinlenmedi). */
  episodes: Record<string, string>;
  /** Bulunan giriş jeneriğinin izi. */
  template?: string;
  updatedAt: number;
}

type Store = Record<string, SeriesPrints>;

function load(): Store {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(STORE_KEY) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Store) : {};
  } catch {
    return {};
  }
}

function save(store: Store) {
  const entries = Object.entries(store).sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, MAX_SERIES);
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* kota dolduysa en eski diziler düşer */
    try {
      window.localStorage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(entries.slice(0, 10))));
    } catch {
      /* noop */
    }
  }
}

function encode(frames: Uint32Array): string {
  const bytes = new Uint8Array(frames.buffer, frames.byteOffset, frames.byteLength);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function decode(b64: string): Uint32Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new Uint32Array(bytes.buffer, 0, Math.floor(bytes.length / 4));
}

export function introTemplate(seriesKey: string): Uint32Array | null {
  const t = load()[seriesKey]?.template;
  return t ? decode(t) : null;
}

/* -------------------------------------------------------- parmak izi */

function popcount(x: number): number {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** Ses analiz düğümünden kare kare iz çıkaran dinleyici. */
export function createPrinter(analyser: AnalyserNode) {
  const spectrum = new Float32Array(analyser.frequencyBinCount);
  const binHz = analyser.context.sampleRate / analyser.fftSize;
  // 300 Hz – 3 kHz arası, logaritmik bantlar (konuşma ve müzik ağırlıklı).
  const edges = Array.from({length: BANDS + 1}, (_, i) =>
    Math.max(1, Math.round((300 * Math.pow(10, i / BANDS)) / binHz)),
  );
  const prev = new Float32Array(BANDS);
  const energy = new Float32Array(BANDS);
  let hasPrev = false;
  return {
    /** O anki kareyi döndürür; sessizlikte 0 (eşleşmede yok sayılır). */
    frame(): number {
      analyser.getFloatFrequencyData(spectrum);
      let loud = false;
      for (let b = 0; b < BANDS; b += 1) {
        let sum = 0;
        for (let k = edges[b]!; k < edges[b + 1]!; k += 1) sum += Math.pow(10, (spectrum[k] ?? -140) / 10);
        energy[b] = Math.log10(sum + 1e-12);
        if ((spectrum[edges[b]!] ?? -140) > -90) loud = true;
      }
      let bits = 0;
      if (hasPrev) {
        for (let b = 0; b < 32; b += 1) {
          const d = energy[b]! - energy[b + 1]! - (prev[b]! - prev[b + 1]!);
          if (d > 0) bits |= 1 << b;
        }
      }
      prev.set(energy);
      hasPrev = true;
      return loud ? bits >>> 0 || 1 : 0;
    },
  };
}

export function newPrint(): Uint32Array {
  return new Uint32Array(FRAMES);
}

/* ---------------------------------------------------------- eşleştirme */

interface Match {
  aStart: number;
  bStart: number;
  length: number;
}

/** İki izde aynı sırayla geçen en uzun bölüm (giriş jeneriği adayı). */
export function longestCommon(a: Uint32Array, b: Uint32Array, maxShift = 300 * FPS): Match | null {
  let best: Match | null = null;
  for (let shift = -maxShift; shift <= maxShift; shift += 1) {
    let runStart = -1;
    let lastHit = -1;
    let streak = 0;
    let hits = 0;
    const from = Math.max(0, -shift);
    const to = Math.min(a.length, b.length - shift);
    for (let i = from; i < to; i += 1) {
      const x = a[i]!;
      const y = b[i + shift]!;
      const errors = x && y ? popcount(x ^ y) : 32;
      if (errors > FRAME_BITS) {
        streak = 0;
        continue;
      }
      streak++;
      if (runStart < 0 || i - lastHit > GAP) {
        if (streak < 3) continue;
        runStart = i - 2;
        hits = 3;
      } else hits++;
      lastHit = i;
      const length = i - runStart + 1;
      // Aralıklı tesadüfler kısa kopukluklar üzerinden birbirine bağlanmasın.
      if (length >= MIN_INTRO && length <= MAX_INTRO && streak >= 3 &&
          hits >= length * 0.75 && (!best || length > best.length)) {
        best = {aStart: runStart, bStart: runStart + shift, length};
      }
    }
  }
  return best;
}

/**
 * Şablonun başı, izin `around` karesinin hemen öncesinde duyuldu mu?
 * Bulursa jeneriğin başladığı kareyi döndürür.
 */
export function findTemplateStart(print: Uint32Array, template: Uint32Array, around: number): number | null {
  const probe = Math.min(5 * FPS, template.length);
  for (let start = Math.max(0, around - probe - 2 * FPS); start <= around - probe; start += 1) {
    let hits = 0;
    let heard = 0;
    for (let i = 0; i < probe; i += 1) {
      const x = print[start + i]!;
      const y = template[i]!;
      if (x === 0 || y === 0) continue;
      heard += 1;
      if (popcount(x ^ y) <= FRAME_BITS) hits += 1;
    }
    if (heard >= probe * 0.6 && hits >= heard * 0.7) return start;
  }
  return null;
}

/* ------------------------------------------------------------ öğrenme */

/** Dinlenen karelerin oranı (izin ne kadarı dolu). */
function coverage(print: Uint32Array, upTo: number): number {
  let n = 0;
  for (let i = 0; i < upTo; i += 1) if (print[i] !== 0) n += 1;
  return upTo > 0 ? n / upTo : 0;
}

/**
 * Bölümün izini saklar; diğer bir bölümün izi varsa ortak bölümü arayıp
 * şablon çıkarır. Şablon bulunduysa true.
 */
export function learnFromEpisode(seriesKey: string, episodeKey: string, print: Uint32Array): boolean {
  if (coverage(print, Math.min(print.length, 4 * 60 * FPS)) < 0.5) return false;
  const store = load();
  const entry: SeriesPrints = store[seriesKey] ?? {episodes: {}, updatedAt: 0};
  entry.updatedAt = Date.now();
  let found = false;
  if (!entry.template) {
    for (const [key, other] of Object.entries(entry.episodes)) {
      if (key === episodeKey) continue;
      const match = longestCommon(print, decode(other));
      if (match) {
        entry.template = encode(print.slice(match.aStart, match.aStart + match.length));
        found = true;
        break;
      }
    }
  }
  // Şablon çıkınca bölüm izlerine gerek kalmaz; yoksa en fazla 3 bölüm tutulur.
  if (entry.template) entry.episodes = {};
  else {
    entry.episodes[episodeKey] = encode(print);
    const keys = Object.keys(entry.episodes);
    for (const k of keys.slice(0, Math.max(0, keys.length - 3))) delete entry.episodes[k];
  }
  store[seriesKey] = entry;
  save(store);
  return found;
}

export function forgetTemplate(seriesKey: string) {
  const store = load();
  if (store[seriesKey]) {
    delete store[seriesKey].template;
    save(store);
  }
}
