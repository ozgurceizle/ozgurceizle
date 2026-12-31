/**
 * Android TV ana ekranındaki "Devam et" satırıyla köprü (HomeScreen.kt). Profil seçim ekranı da
 * kullandığı için küçük tutulur; listeyi hazırlayan bölüm homeScreen.ts'tedir.
 */
import {getProfiles} from '../../profiles';

const OPENED = 'ozgurceizle:izle';
/** Ana ekrandaki liste hangi profilin? */
const OWNER_KEY = 'ozgurceizle.anaEkran';

const bridge = () => (window as {OzgurceizleHome?: {sync(json: string): void; take(): string}}).OzgurceizleHome;
export const hasHomeScreen = () => !!bridge();

/** Profilin PIN'i varsa izledikleri uygulamanın dışında görünmez. */
const isPublic = (id: string) => getProfiles().some(p => p.id === id && !p.pin);

export const linkOf = (profile: string, key: string) => 'ozgurceizle://izle?' + new URLSearchParams({profil: profile, anahtar: key});

export function publish(profile: string, json: string) {
  try {
    localStorage.setItem(OWNER_KEY, profile);
  } catch {
    /* depolama dolu */
  }
  bridge()?.sync(isPublic(profile) ? json : '[]');
}

/** Listesi ana ekranda duran profil silindi ya da PIN aldıysa liste kaldırılır. */
export function hideLockedProfile() {
  let owner: string | null = null;
  try {
    owner = localStorage.getItem(OWNER_KEY);
  } catch {
    /* depolama kapalı */
  }
  if (owner && !isPublic(owner)) bridge()?.sync('[]');
}

let waiting: {profile: string; key: string} | null = null;

/** Ana ekrandan seçilen içerik; `use` açabildiyse true döner ve bağlantı biter. */
export function onHomeLink(use: (link: {profile: string; key: string}) => boolean): () => void {
  const look = () => {
    const link = bridge()?.take();
    if (link) {
      const query = new URLSearchParams(link.slice(link.indexOf('?')));
      waiting = {profile: query.get('profil') ?? '', key: query.get('anahtar') ?? ''};
    }
    if (waiting && use(waiting)) waiting = null;
  };
  look();
  window.addEventListener(OPENED, look);
  return () => window.removeEventListener(OPENED, look);
}
