import {looksLikeHls, playableSources, subtitlesFor} from './api';
import type {EpisodeItem, MediaItem, StreamResult} from './api';
import {recordProgress} from './history';
import {maxVideoHeight} from './quality';
import {addWatchTime} from './stats';

/** Native side of the Android build (MainActivity.PlayerBridge → PlayerActivity). */
interface PlayerBridge {
  play(payload: string): boolean;
}

function bridge(): PlayerBridge | null {
  return (window as unknown as {OzgurceizlePlayer?: PlayerBridge}).OzgurceizlePlayer ?? null;
}

/** True on Android phones and TVs, where playback uses ExoPlayer instead of the web player. */
export function hasNativePlayer(): boolean {
  return bridge() !== null;
}

/**
 * Opens the native player with every source of the title, starting at the
 * chosen one; the native side falls back to the next source on its own.
 */
export function playNatively(
  title: string,
  stream: StreamResult,
  startIndex = 0,
  startAt = 0,
  history?: {item: MediaItem | null; episode: EpisodeItem | null},
): boolean {
  const native = bridge();
  if (!native) return false;
  // The native player reports its position back (MainActivity.reportProgress);
  // it lands in the same watch history as the web player.
  const target = history?.item ? {item: history.item, episode: history.episode} : null;
  // Reports come every 5 s; the gap between two of them is time actually watched (a seek makes a jump that is skipped).
  let last = startAt;
  (window as unknown as {__ozNativeProgress?: (position: number, duration: number) => void}).__ozNativeProgress =
    target
      ? (position, duration) => {
          recordProgress(target.item, target.episode, position, duration);
          const delta = position - last;
          last = position;
          if (delta > 0 && delta <= 15) addWatchTime(delta, target.episode ? 'series' : 'movie', target.item.title);
        }
      : undefined;
  const sources = playableSources(stream).map(s => ({
    label: s.label,
    url: s.streamUrl,
    isHls: looksLikeHls(s),
    subtitles: subtitlesFor(s, stream).map(t => ({
      url: t.file,
      label: t.label,
      language: t.language,
      default: t.default,
    })),
  }));
  if (sources.length === 0) return false;
  return native.play(JSON.stringify({title, startIndex, startAt, sources, maxHeight: maxVideoHeight()}));
}
