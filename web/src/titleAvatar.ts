/**
 * Film, dizi ve anime karakterli profil avatarları. Kayıtta resmin kendisi değil,
 * kaynağı, görsel yolu ve etiketi durur; resim her cihazda kaynağından yüklenir.
 * Yüklenemezse (çevrimdışı, silinmiş görsel) aynı kayıttan üretilen çizim gösterilir.
 *
 * Görsel yolu üç biçimdedir:
 *   "/abc.jpg"            TMDB (ilk sürümün kayıtları da böyledir)
 *   "tvm:602/1506062.jpg" TVmaze karakter fotoğrafı
 *   "al:b40-MNyp.png"     AniList karakter çizimi
 *
 * Bu dosyayı TV sürümü de kullanır: React ya da mağaza içe aktarmaz.
 */
import type {AvatarStyle} from './profiles';

/** Kare kırpma: sol, üst ve kenar; üçü de resim genişliğinin binde biri. */
export type Crop = readonly [x: number, y: number, side: number];

export interface TitleAvatar {
  path: string;
  /** Film, dizi ya da animenin adı. */
  title: string;
  character: string;
  person: string;
  /** Boy resimlerinde yüzün yeri; yoksa üst yarıdan kırpılır. */
  crop?: Crop;
}

const PATH = /^(?:\/[\w-]+\.(?:jpe?g|png|webp)|tvm:\d+\/\d+\.(?:jpe?g|png|webp)|al:[\w-]+\.(?:jpe?g|png|webp))$/i;
const text = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 80) : '');

export function isAvatarPath(path: unknown): path is string {
  return typeof path === 'string' && path.length <= 80 && PATH.test(path);
}

function isCrop(value: unknown): value is Crop {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isInteger)) return false;
  const [x, y, side] = value as number[];
  return x! >= 0 && y! >= 0 && y! <= 5000 && side! >= 50 && x! + side! <= 1000;
}

export function encodeTitleAvatar({path, title, character, person, crop}: TitleAvatar): string {
  return JSON.stringify([path, text(title), text(character), text(person), ...(crop ? [crop] : [])]);
}

/** Bozuk ya da tanınmayan kayıtta null. */
export function decodeTitleAvatar(seed: string): TitleAvatar | null {
  try {
    const value: unknown = JSON.parse(seed);
    if (!Array.isArray(value) || !isAvatarPath(value[0])) return null;
    const picture = {path: value[0], title: text(value[1]), character: text(value[2]), person: text(value[3])};
    return isCrop(value[4]) ? {...picture, crop: value[4]} : picture;
  } catch {
    return null;
  }
}

const TVMAZE = 'https://static.tvmaze.com/uploads/images';
/** TVmaze'in hazır küçük boyu 210 px geniştir; seçicideki döşemeye yeter. */
const TVMAZE_SMALL_PX = 140;

/** Ekrandaki genişliğe (CSS pikseli) yeten en küçük boy; TMDB'de h632 dikey resimde ~421 px geniştir. */
export function avatarImageUrl(path: string, cssPx: number, ratio = window.devicePixelRatio || 1, isCropped = false): string {
  if (path.startsWith('tvm:')) {
    // Kırpılan resim büyütülür: küçük boy bulanık kalır.
    const size = cssPx <= TVMAZE_SMALL_PX && !isCropped ? 'medium_portrait' : 'original_untouched';
    return `${TVMAZE}/${size}/${path.slice(4)}`;
  }
  // AniList'in en büyük boyu budur (230 px).
  if (path.startsWith('al:')) return `https://s4.anilist.co/file/anilistcdn/character/large/${path.slice(3)}`;
  // Olağan ekranda da iki kat istenir: odakta büyüyünce ve yakınlaştırınca net kalsın.
  const px = cssPx * Math.max(2, ratio);
  const size = px <= 185 ? 'w185' : px <= 300 ? 'w300' : px <= 421 ? 'h632' : 'w500';
  return `https://image.tmdb.org/t/p/${size}${path}`;
}

/** Resim yüklenemediğinde gösterilecek çizim: aynı kayıt hep aynı çizimi verir. */
export function fallbackAvatar(seed: string): {style: Exclude<AvatarStyle, 'title'>; seed: string} {
  return {style: 'adventurer', seed: decodeTitleAvatar(seed)?.path ?? seed};
}

/** Üretilen çizimin önbellek anahtarı; sondaki ek, köşeleri kesilmemiş çizimi eskisinden ayırır. */
export const drawingKey = (style: AvatarStyle, seed: string) => `${style}|${seed}|kare`;

/** `isReadable`: pikselleri okunacak (sunucunun izin vermesi gerekir; TVmaze ve TMDB verir). */
export function openImage(url: string, isReadable = false): Promise<HTMLImageElement | null> {
  return new Promise(resolve => {
    const image = new Image();
    image.decoding = 'async';
    if (isReadable) image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = url;
  });
}

const loaded = new Map<string, string>();
const keyOf = (url: string, crop: Crop | undefined, cssPx: number) => `${url}|${crop ?? ''}|${cssPx}`;

/** Kareye kırpar ve ekrandaki boya indirir: TVmaze'in asıl dosyaları birkaç bin piksel olabilir. */
function square(image: HTMLImageElement, crop: Crop | undefined, cssPx: number): string | null {
  const {naturalWidth: w, naturalHeight: h} = image;
  const side = crop ? (crop[2] * w) / 1000 : Math.min(w, h);
  const x = crop ? (crop[0] * w) / 1000 : (w - side) / 2;
  const y = crop ? Math.min((crop[1] * w) / 1000, Math.max(0, h - side)) : (h - side) * 0.2;
  const size = Math.round(Math.min(side, cssPx * Math.max(2, window.devicePixelRatio || 1)));
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, x, y, side, side, 0, 0, size, size);
  return canvas.toDataURL('image/webp', 0.92);
}

/** Resim bu oturumda daha önce yüklendiyse adresi (beklemeden gösterilebilir). */
export function loadedPicture({path, crop}: TitleAvatar, cssPx: number): string | undefined {
  return loaded.get(keyOf(avatarImageUrl(path, cssPx, undefined, !!crop), crop, cssPx));
}

/** Resmi yükler ve gösterilecek adresi verir; açılamazsa null. */
export async function loadPicture(picture: TitleAvatar, cssPx: number): Promise<string | null> {
  const known = loadedPicture(picture, cssPx);
  if (known) return known;
  const {path, crop} = picture;
  const url = avatarImageUrl(path, cssPx, undefined, !!crop);
  const isTvmaze = path.startsWith('tvm:');
  const image = await openImage(url, isTvmaze);
  if (!image) return null;
  let uri = url;
  if (isTvmaze) {
    try {
      uri = square(image, crop, cssPx) ?? url;
    } catch {
      /* pikseller okunamadı: resim kırpılmadan gösterilir */
    }
  }
  loaded.set(keyOf(url, crop, cssPx), uri);
  return uri;
}
