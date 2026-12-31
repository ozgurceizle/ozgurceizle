/** Android TV ana ekranındaki "Devam et" satırına seçili profilin yarım kalanlarını yazar. */
import {episodeTitle} from '../../api';
import {resolveArtwork} from '../../artwork';
import {continueEpisode, historyEntries, isUnfinished, subscribeHistory, type HistoryEntry} from '../../history';
import {activeProfile, subscribeProfiles} from '../../profiles';
import {visible} from './catalog';
import {hasHomeScreen, linkOf, publish} from './homeLink';

/** Ana ekran satırı bütün uygulamalarca paylaşılır; yalnız en yeniler yazılır. */
const LIMIT = 8;
const SETTLE_MS = 1_500;

export async function homeCard(profile: string, entry: HistoryEntry) {
  const {item} = entry;
  const upcoming = continueEpisode(entry);
  const progress = upcoming ? upcoming.progress : entry;
  const art = await resolveArtwork(item, 'card').catch(() => null);
  // Yerel vekilden geçen afişi ana ekran açamaz: adresi yalnız bu oturumda ve bu uygulamada geçerli.
  const poster = art?.poster ?? (item.poster.startsWith('https://') ? item.poster : '');
  return {
    link: linkOf(profile, entry.key),
    title: item.title,
    series: item.mediaType === 'series',
    next: !!upcoming && !progress,
    ...(upcoming && {
      episodeTitle: episodeTitle(upcoming.episode),
      season: String(upcoming.episode.season || ''),
      episode: String(upcoming.episode.episode || ''),
    }),
    position: Math.round((progress?.position ?? 0) * 1000),
    duration: Math.round((progress?.duration ?? 0) * 1000),
    updatedAt: entry.updatedAt,
    image: art?.backdrop ?? poster,
    tall: !art?.backdrop && !!poster,
  };
}

export function watchHomeScreen(): () => void {
  if (!hasHomeScreen()) return () => undefined;
  let timer: number;
  let sent = '';
  let round = 0;
  async function send() {
    const mine = ++round;
    // Hesaba bağlanınca açık profilin kimliği değişebilir (splitMainProfile): her seferinde yeniden okunur.
    const profile = activeProfile();
    if (!profile) return;
    const entries = historyEntries().filter(e => isUnfinished(e) && visible([e.item]).length)
      .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, LIMIT);
    const json = JSON.stringify(await Promise.all(entries.map(e => homeCard(profile.id, e))));
    if (mine !== round || activeProfile()?.id !== profile.id) return;
    const now = profile.id + !!activeProfile()?.pin + json;
    if (now === sent) return;
    sent = now;
    publish(profile.id, json);
  }
  const soon = () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => void send(), SETTLE_MS);
  };
  soon();
  const stops = [subscribeHistory(soon), subscribeProfiles(soon)];
  return () => { round++; clearTimeout(timer); stops.forEach(stop => stop()); };
}
