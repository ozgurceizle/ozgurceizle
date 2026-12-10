#!/usr/bin/env node
/**
 * Tanıtım sitesi için TMDB'den "şu an popüler" listesini çeker ve
 * site/public/trending.json'a yazar. Liste derleme sırasında alınır, görseller tarayıcıda image.tmdb.org'dan yüklenir.
 *
 * Vitrin için yazısız, en az 3840 px genişliğinde (4K) arka planı olan ilk
 * popüler yapım seçilir; yoksa en geniş arka plan kullanılır.
 *
 *   node scripts/site-trending.mjs
 */
import {writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

/** Herkese açık TMDB demo anahtarı; ortamda başka anahtar varsa o kullanılır. */
const KEY = (process.env.TMDB_API_KEY ?? '').trim() || '095262b2872d2235d6da623056c10cd9';
const OUT = fileURLToPath(new URL('../site/public/trending.json', import.meta.url));

async function tmdb(path, params = {}) {
  const url = new URL(`https://api.themoviedb.org/3${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const bearer = KEY.startsWith('eyJ');
  if (!bearer) url.searchParams.set('api_key', KEY);
  const res = await fetch(url, bearer ? {headers: {Authorization: `Bearer ${KEY}`, Accept: 'application/json'}} : undefined);
  if (!res.ok) throw new Error(`TMDB ${res.status} ${path}`);
  return res.json();
}

const trending = await tmdb('/trending/all/week', {language: 'tr-TR'});
const items = trending.results
  .filter(r => (r.media_type === 'movie' || r.media_type === 'tv') && r.poster_path && r.backdrop_path)
  .slice(0, 16)
  .map(r => ({
    id: r.id,
    type: r.media_type,
    title: r.title ?? r.name,
    year: (r.release_date ?? r.first_air_date ?? '').slice(0, 4),
    rating: Math.round((r.vote_average ?? 0) * 10) / 10,
    overview: r.overview ?? '',
    poster: r.poster_path,
    backdrop: r.backdrop_path,
  }));

/** Yazısız (dil etiketi olmayan) en geniş arka plan; 4K varsa o. */
async function bestBackdrop(item) {
  const images = await tmdb(`/${item.type}/${item.id}/images`, {include_image_language: 'null'});
  const list = (images.backdrops ?? []).filter(b => b.iso_639_1 === null).sort((a, b) => b.width - a.width || b.vote_average - a.vote_average);
  return list[0] ?? null;
}

let hero = null;
for (const item of items.slice(0, 8)) {
  const best = await bestBackdrop(item).catch(() => null);
  if (!best) continue;
  const candidate = {...item, backdrop: best.file_path, width: best.width, height: best.height};
  if (!hero || candidate.width > hero.width) hero = candidate;
  if (best.width >= 3840) break;
}

await writeFile(OUT, `${JSON.stringify({updated: new Date().toISOString(), hero, items}, null, 2)}\n`);
console.log(`site-trending: ${items.length} yapım, vitrin: ${hero?.title ?? '-'} (${hero?.width ?? 0}px)`);
