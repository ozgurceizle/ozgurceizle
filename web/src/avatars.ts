/**
 * DiceBear profil resimleri. Uygulamanın içine gömülü üretilir (internet ya
 * da dış servis gerekmez); aynı tohum her cihazda aynı resmi verir.
 *
 * Üretici kütüphane büyük olduğu için açılışta yüklenmez: üretilen resimler
 * cihazda saklanır, kütüphane yalnızca saklanmamış bir resim istendiğinde
 * (ilk açılış, profil düzenleme ekranı) indirilir.
 */
import {useEffect, useMemo, useState} from 'react';

import type {AvatarStyle} from './profiles';
import {decodeTitleAvatar, drawingKey, loadPicture, loadedPicture} from './titleAvatar';

const CACHE_KEY = 'ozgurceizle.avatarCache.v1';
/** Saklanan resim sayısı; profil düzenleme ekranındaki öneriler de buraya düşer. */
const MAX_STORED = 30;

function readStored(): Map<string, string> {
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    const value: unknown = raw ? JSON.parse(raw) : [];
    return new Map(Array.isArray(value) ? (value as Array<[string, string]>) : []);
  } catch {
    return new Map();
  }
}

const cache: Map<string, string> = typeof window === 'undefined' ? new Map() : readStored();
let saveTimer: number | undefined;

function remember(key: string, uri: string) {
  // En son kullanılan sonda: sınır aşılınca en eskiler düşer.
  cache.delete(key);
  cache.set(key, uri);
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    try {
      window.localStorage.setItem(CACHE_KEY, JSON.stringify([...cache].slice(-MAX_STORED)));
    } catch {
      /* depolama dolu ya da kapalı: resimler yalnızca bu oturumda kalır */
    }
  }, 500);
}

const pending = new Map<string, Promise<string>>();

function load(style: AvatarStyle, seed: string): Promise<string> {
  const key = drawingKey(style, seed);
  let job = pending.get(key);
  if (!job) {
    job = import('./avatarRender').then(({renderAvatar}) => {
      const uri = renderAvatar(style, seed);
      remember(key, uri);
      return uri;
    }).finally(() => pending.delete(key)); // Kütüphane inemediyse sonraki istek yeniden dener.
    pending.set(key, job);
  }
  return job;
}

/** Yavaş bağlantıda film / dizi resmi bu kadar beklenir, sonra çizim gösterilir (resim gelince yerini alır). */
const PICTURE_WAIT_MS = 4000;

/**
 * Profil resminin adresi; hazır olana kadar boş döner. Dönen adres her zaman
 * açılabilen bir resimdir: film / dizi resmi yüklenemezse çizime düşülür.
 * `cssPx`: resmin ekrandaki genişliği.
 */
export function useAvatarUri(style: AvatarStyle, seed: string, cssPx = 168): string {
  const key = drawingKey(style, seed);
  // Film / dizi resmi; diğer türlerde ve bozuk kayıtta null.
  const picture = useMemo(() => (style === 'title' ? decodeTitleAvatar(seed) : null), [style, seed]);
  const [uri, setUri] = useState(() => (picture ? loadedPicture(picture, cssPx) : cache.get(key)) ?? '');
  useEffect(() => {
    let isCurrent = true;
    const drawing = () => {
      const known = cache.get(key);
      if (known) setUri(known);
      else
        void load(style, seed).then(
          next => isCurrent && setUri(next),
          () => undefined,
        );
    };
    if (!picture) {
      if (!cache.has(key)) setUri('');
      drawing();
      return () => {
        isCurrent = false;
      };
    }
    let timer: number | undefined;
    let hasPicture = false;
    const show = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => !hasPicture && drawing(), PICTURE_WAIT_MS);
      void loadPicture(picture, cssPx).then(url => {
        if (!isCurrent) return;
        window.clearTimeout(timer);
        hasPicture = url !== null;
        if (url) setUri(url);
        else drawing();
      });
    };
    const known = loadedPicture(picture, cssPx);
    if (known) {
      hasPicture = true;
      setUri(known);
    } else {
      setUri('');
      show();
    }
    // Bağlantı gelince çizimin yerine asıl resim konur.
    const retry = () => !hasPicture && show();
    window.addEventListener('online', retry);
    return () => {
      isCurrent = false;
      window.clearTimeout(timer);
      window.removeEventListener('online', retry);
    };
  }, [key, style, seed, picture, cssPx]);
  return uri;
}

export const AVATAR_STYLES: Array<{style: AvatarStyle; label: string}> = [
  {style: 'adventurer', label: 'Maceracı'},
  {style: 'bigSmile', label: 'Gülen yüz'},
  {style: 'lorelei', label: 'Çizim'},
  {style: 'funEmoji', label: 'Emoji'},
  {style: 'bottts', label: 'Robot'},
  {style: 'thumbs', label: 'Başparmak'},
];

/** Seçim ekranı için karışık avatar önerileri. */
export function avatarChoices(round: number, count = 24): Array<{style: AvatarStyle; seed: string}> {
  return Array.from({length: count}, (_, i) => ({
    style: AVATAR_STYLES[i % AVATAR_STYLES.length]!.style,
    seed: `oz-${round}-${i}`,
  }));
}
