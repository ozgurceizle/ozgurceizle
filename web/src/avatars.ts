/**
 * DiceBear profil resimleri. Uygulamanın içine gömülü üretilir (internet ya
 * da dış servis gerekmez); aynı tohum her cihazda aynı resmi verir.
 */
import {createAvatar} from '@dicebear/core';
import {adventurer, bigSmile, bottts, funEmoji, lorelei, thumbs} from '@dicebear/collection';

import type {AvatarStyle} from './profiles';

const STYLES = {adventurer, bigSmile, bottts, funEmoji, lorelei, thumbs} as const;

/** Netflix profil kutuları gibi canlı, birbirinden ayrışan zeminler. */
const BACKGROUNDS = ['e50914', '0071eb', 'f5a623', '2bb673', '8e44ad', 'ff6b81', '00b4d8', 'ff8c42'];

const cache = new Map<string, string>();

export function avatarUri(style: AvatarStyle, seed: string): string {
  const key = `${style}|${seed}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const uri = createAvatar(STYLES[style] as Parameters<typeof createAvatar>[0], {
    seed,
    backgroundColor: BACKGROUNDS,
    backgroundType: ['solid'],
    radius: 12,
  }).toDataUri();
  cache.set(key, uri);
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
