import type {Profile} from '../../profiles';

// Share the desktop cache format so warm starts can skip the DiceBear chunk.
const storage = 'ozgurceizle.avatarCache.v1';
function stored() {
  try {
    return new Map<string,string>(JSON.parse(localStorage.getItem(storage) || '[]'));
  } catch { return new Map<string,string>(); }
}

export async function avatarFor(profile:Profile) {
  const key = profile.avatarStyle+'|'+profile.avatarSeed;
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
