import {useEffect} from 'react';

/** Yalnızca video gerçekten oynatılırken görünür ekranı açık tutar. */
export function usePlaybackWakeLock(video: HTMLVideoElement | null) {
  useEffect(() => {
    if (!video || !navigator.wakeLock?.request) return;
    let active = true;
    let playing = !video.paused && video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA;
    let lock: WakeLockSentinel | null = null;
    let pending = false;

    const needed = () => active && playing && !video.paused && !video.ended &&
      !video.error && document.visibilityState === 'visible';
    function release() {
      const previous = lock;
      lock = null;
      if (previous && !previous.released) void previous.release().catch(() => {});
    }
    async function sync() {
      if (!needed()) return release();
      if (pending || (lock && !lock.released)) return;
      pending = true;
      try {
        lock = await navigator.wakeLock.request('screen');
        // İzin beklenirken oynatıcı kapanmış veya sekme gizlenmiş olabilir.
        if (!needed()) release();
      } catch {
        // Pil tasarrufu ve izin reddi oynatmayı etkilememeli.
      } finally {
        pending = false;
      }
    }
    function start() {
      playing = true;
      void sync();
    }
    function stop() {
      playing = false;
      release();
    }
    const stops = ['pause', 'ended', 'error', 'emptied', 'waiting'];
    video.addEventListener('playing', start);
    stops.forEach(event => video.addEventListener(event, stop));
    document.addEventListener('visibilitychange', sync);
    void sync();
    return () => {
      active = false;
      video.removeEventListener('playing', start);
      stops.forEach(event => video.removeEventListener(event, stop));
      document.removeEventListener('visibilitychange', sync);
      release();
    };
  }, [video]);
}
