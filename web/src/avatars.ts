/**
 * DiceBear profil resimleri. Uygulamanın içine gömülü üretilir (internet ya
 * da dış servis gerekmez); aynı tohum her cihazda aynı resmi verir.
 *
 * Üretici kütüphane büyük olduğu için açılışta yüklenmez: üretilen resimler
 * cihazda saklanır, kütüphane yalnızca saklanmamış bir resim istendiğinde
 * (ilk açılış, profil düzenleme ekranı) indirilir.
 */
import {useEffect, useState} from 'react';

import type {AvatarStyle} from './profiles';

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
  const key = `${style}|${seed}`;
  let job = pending.get(key);
  if (!job) {
    job = import('./avatarRender').then(({renderAvatar}) => {
      const uri = renderAvatar(style, seed);
      remember(key, uri);
      pending.delete(key);
      return uri;
    });
    pending.set(key, job);
  }
  return job;
}

/** Profil resminin adresi; saklı değilse üretilene kadar boş döner. */
export function useAvatarUri(style: AvatarStyle, seed: string): string {
  const key = `${style}|${seed}`;
  const [uri, setUri] = useState(() => cache.get(key) ?? '');
  useEffect(() => {
    const known = cache.get(key);
    if (known) {
      setUri(known);
      return undefined;
    }
    let isCurrent = true;
    setUri('');
    void load(style, seed).then(next => {
      if (isCurrent) setUri(next);
    });
    return () => {
      isCurrent = false;
    };
  }, [key, style, seed]);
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
export function avatarChoices(round: number, count = 12): Array<{style: AvatarStyle; seed: string}> {
  return Array.from({length: count}, (_, i) => ({
    style: AVATAR_STYLES[i % AVATAR_STYLES.length]!.style,
    seed: `oz-${round}-${i}`,
  }));
}
