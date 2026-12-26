import type {Profile} from '../../profiles';
import {decodeTitleAvatar, drawingKey, loadPicture} from '../../titleAvatar';

// Share the desktop cache format so warm starts can skip the DiceBear chunk.
const storage = 'ozgurceizle.avatarCache.v1';
function stored() {
  try {
    return new Map<string,string>(JSON.parse(localStorage.getItem(storage) || '[]'));
  } catch { return new Map<string,string>(); }
}

/** Film / dizi resmi bu kadar beklenir; gelmezse çizim gösterilir. */
const PICTURE_WAIT = 4000;

/** cssPx: seçim ekranında 10rem (1080p'de 160 px). */
async function pictureFor(profile:Profile, cssPx:number) {
  const picture = profile.avatarStyle === 'title' ? decodeTitleAvatar(profile.avatarSeed) : null;
  if (!picture) return null;
  const timeout = new Promise<null>(done => window.setTimeout(() => done(null),PICTURE_WAIT));
  return Promise.race([loadPicture(picture,cssPx),timeout]);
}

export async function avatarFor(profile:Profile, cssPx = window.innerWidth/12) {
  const picture = await pictureFor(profile,cssPx);
  if (picture) return picture;
  const key = drawingKey(profile.avatarStyle,profile.avatarSeed);
  const cached = stored().get(key);
  if (cached?.startsWith('data:image/')) return cached;
  const {renderAvatar} = await import('../../avatarRender');
  const uri = renderAvatar(profile.avatarStyle,profile.avatarSeed);
  const entries = stored();
  entries.set(key,uri);
  try { localStorage.setItem(storage,JSON.stringify([...entries].slice(-30))); }
  catch { /* The rendered image is usable even if storage is full. */ }
  return uri;
}
