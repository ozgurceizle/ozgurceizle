import {useEffect, useRef, useState} from 'react';

/** YouTube oynatmaya başlayınca başlığını ve duraklat simgesini bu kadar gösterir. */
const CHROME_FADE_MS = 3500;

export function trailerStart(seconds: number) {
  return seconds < 25 ? 0 : Math.min(32, Math.floor(seconds * 0.42));
}

export function useTrailer(key?: string, dialog = false) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [muted, setMuted] = useState(false);
  /** Video oynuyor ve YouTube'un açılıştaki başlığı ile düğmeleri kayboldu. */
  const [isPlaying, setIsPlaying] = useState(false);
  const wantsSound = useRef(true);
  const origin = dialog ? 'https://www.youtube-nocookie.com' : 'https://www.youtube.com';
  const src = origin + '/embed/' + encodeURIComponent(key ?? '') +
    '?enablejsapi=1&playsinline=1&rel=0&autoplay=0&mute=0' +
    (dialog ? '' : '&controls=0&disablekb=1&iv_load_policy=3');

  function command(func: string, ...args: (string | number | boolean)[]) {
    frame.current?.contentWindow?.postMessage(JSON.stringify({event: 'command', func, args}), origin);
  }

  function sound(enabled: boolean) {
    wantsSound.current = enabled;
    if (!enabled) return command('mute');
    command('unMute');
    command('setVolume', 85);
    command('playVideo');
  }

  useEffect(() => {
    if (!key) return;
    wantsSound.current = true;
    setMuted(false);
    setIsPlaying(false);
    let ready = false;
    let duration = 0;
    let playing = false;
    let reveal = 0;
    let start: number | undefined;
    // Keep third-party scripts inside the iframe, outside the Tauri app.
    const listen = () => frame.current?.contentWindow?.postMessage(
      JSON.stringify({event: 'listening', id: key, channel: 'widget'}), origin);
    const timer = window.setInterval(listen, 300);
    const timeout = window.setTimeout(() => window.clearInterval(timer), 10000);
    function receive(e: MessageEvent) {
      if (e.origin !== origin || e.source !== frame.current?.contentWindow || typeof e.data !== 'string') return;
      let data;
      try { data = JSON.parse(e.data); } catch { return; }
      if (!data) return;
      const info = data.info;
      if (!ready && (data.event === 'initialDelivery' || data.event === 'onReady')) {
        ready = true;
        window.clearInterval(timer);
        command('addEventListener', 'onAutoplayBlocked');
        command('addEventListener', 'onStateChange');
        sound(wantsSound.current);
        if (!wantsSound.current) command('playVideo');
      }
      if (data.event === 'onAutoplayBlocked' && wantsSound.current) {
        sound(false);
        setMuted(true);
        command('playVideo');
      }
      if (data.event === 'initialDelivery' || data.event === 'infoDelivery') {
        if (typeof info?.muted === 'boolean') setMuted(info.muted || info.volume === 0);
        if (Number.isFinite(info?.duration) && info.duration > 0) duration = info.duration;
        if (info?.playerState === 1) playing = true;
      }
      if (data.event === 'onStateChange' && info === 1) playing = true;
      if (playing && !reveal) reveal = window.setTimeout(() => setIsPlaying(true), CHROME_FADE_MS);
      // Seeking during initialDelivery can stall YouTube before it loads media.
      if (start === undefined && playing && duration) {
        start = trailerStart(duration);
        if (start) command('seekTo', start, true);
      }
      if (!dialog && data.event === 'onStateChange' && info === 0) {
        command('seekTo', start ?? 0, true);
        command('playVideo');
      }
    }
    window.addEventListener('message', receive);
    return () => {
      window.removeEventListener('message', receive);
      window.clearInterval(timer);
      window.clearTimeout(timeout);
      window.clearTimeout(reveal);
    };
  }, [key, origin, dialog]);

  return {frame, src, muted, isPlaying, sound};
}
