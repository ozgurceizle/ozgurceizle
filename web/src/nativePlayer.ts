import {looksLikeHls, playableSources, subtitlesFor} from './api';
import type {StreamResult} from './api';
import {maxVideoHeight} from './quality';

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
export function playNatively(title: string, stream: StreamResult, startIndex = 0, startAt = 0): boolean {
  const native = bridge();
  if (!native) return false;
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
