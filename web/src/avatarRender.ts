/**
 * DiceBear ile profil resmi üretimi. Kütüphane büyük (~600 KB) olduğu için
 * bu modül yalnızca önbellekte olmayan bir resim gerektiğinde yüklenir
 * (bkz. avatars.ts).
 */
import {createAvatar} from '@dicebear/core';
import {adventurer, bigSmile, bottts, funEmoji, lorelei, thumbs} from '@dicebear/collection';

import type {AvatarStyle} from './profiles';

const STYLES = {adventurer, bigSmile, bottts, funEmoji, lorelei, thumbs} as const;

/** Netflix profil kutuları gibi canlı, birbirinden ayrışan zeminler. */
const BACKGROUNDS = ['e50914', '0071eb', 'f5a623', '2bb673', '8e44ad', 'ff6b81', '00b4d8', 'ff8c42'];

export function renderAvatar(style: AvatarStyle, seed: string): string {
  return createAvatar(STYLES[style] as Parameters<typeof createAvatar>[0], {
    seed,
    backgroundColor: BACKGROUNDS,
    backgroundType: ['solid'],
    radius: 12,
  }).toDataUri();
}
