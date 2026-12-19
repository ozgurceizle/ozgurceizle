import type {PlayerHandle} from './player.types';

type Transport = Pick<PlayerHandle, 'play' | 'pause' | 'getDuration' | 'getCurrentTime' | 'seekTo'>;

// Bind once per player, so replacing the video on source fallback keeps media keys working.
export function bindMediaControls(
  session: MediaSession,
  current: () => Transport | null,
  live: boolean,
  previous?: () => void,
  next?: () => void,
) {
  const bind = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
    try { session.setActionHandler(action, handler); } catch { /* WebViews support different subsets. */ }
  };
  function seek(target: number | undefined, relative = false) {
    const player = current();
    if (!player || target == null || !Number.isFinite(target)) return;
    const duration = player.getDuration();
    const time = relative ? player.getCurrentTime() + target : target;
    if (Number.isFinite(time) && Number.isFinite(duration) && duration > 0) {
      player.seekTo(Math.max(0, Math.min(time, duration)));
    }
  }
  bind('play', () => current()?.play());
  bind('pause', () => current()?.pause());
  bind('seekbackward', live ? null : d => seek(-(d.seekOffset ?? 10), true));
  bind('seekforward', live ? null : d => seek(d.seekOffset ?? 10, true));
  bind('seekto', live ? null : d => seek(d.seekTime));
  bind('previoustrack', previous ?? null);
  bind('nexttrack', next ?? null);
  return () => {
    for (const action of ['play', 'pause', 'seekbackward', 'seekforward', 'seekto', 'previoustrack', 'nexttrack'] as const) {
      bind(action, null);
    }
  };
}
