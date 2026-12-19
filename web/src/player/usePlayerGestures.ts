import { useCallback, useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { SEEK_STEP, clamp } from './playerUtils.ts';

export type GestureSide = 'left' | 'center' | 'right';

export type GestureFeedback =
  | { kind: 'seek'; side: 'left' | 'right'; amount: number; key: number }
  | { kind: 'swipe'; time: number; delta: number; duration: number }
  | { kind: 'speed' };

export interface GestureOptions {
  /** Jestler tamamen kapalıysa (ör. hata ekranı) false. */
  enabled: boolean;
  /** Canlı sinema odasında sarma ve hız yok. */
  canSeek: boolean;
  getTime: () => number;
  getDuration: () => number;
  /** Tek dokunuş/tıklama. Dokunmatikte kontrolleri aç/kapat, farede oynat/duraklat. */
  onTap: (pointerType: string) => void;
  /** Farede çift tıklama (tam ekran). */
  onMouseDoubleClick?: () => void;
  /** Çift dokunmayla sarma; `target` saniye cinsinden yeni konum. */
  onSeek: (target: number) => void;
  /** Basılı tutunca geçici 2× hız; bırakınca false. */
  onLongPress?: (active: boolean) => void;
}

interface PointerTrack {
  id: number;
  type: string;
  startX: number;
  startY: number;
  startTime: number;
  width: number;
  side: GestureSide;
  mode: 'pending' | 'swipe' | 'speed' | 'scroll';
  swipeTarget: number;
  timer: ReturnType<typeof setTimeout> | undefined;
}

const DOUBLE_TAP_MS = 320;
const SEEK_CHAIN_MS = 700;
const LONG_PRESS_MS = 480;
const MOVE_SLOP = 12;
/** Yüzeyin tamamı boyunca kaydırma en çok bu kadar saniye sarar. */
const SWIPE_RANGE_SECONDS = 120;

function sideOf(clientX: number, rect: DOMRect): GestureSide {
  const ratio = (clientX - rect.left) / Math.max(1, rect.width);
  if (ratio < 0.36) return 'left';
  if (ratio > 0.64) return 'right';
  return 'center';
}

/**
 * Video yüzeyi jestleri: tek dokunuş, çift dokunuşla ±10 sn (art arda
 * dokunuşlar birikir), yatay kaydırarak sarma (önizlemeli), basılı tutarak 2×.
 *
 * Jest yüzeyi kontrollerin *altında* ayrı bir katmandır; düğmelerin olayları
 * buraya kabarmaz. Dikey hareket sayfa kaydırmasına bırakılır (`touch-action: pan-y`).
 */
export function usePlayerGestures(options: GestureOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const trackRef = useRef<PointerTrack | null>(null);
  const lastTapRef = useRef<{ at: number; side: GestureSide; type: string }>({ at: 0, side: 'center', type: '' });
  const chainRef = useRef<{ until: number; side: 'left' | 'right' | null; amount: number }>({ until: 0, side: null, amount: 0 });
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [feedback, setFeedback] = useState<GestureFeedback | null>(null);

  const flash = useCallback((next: GestureFeedback, ms: number) => {
    clearTimeout(feedbackTimerRef.current);
    setFeedback(next);
    feedbackTimerRef.current = setTimeout(() => setFeedback(null), ms);
  }, []);

  const release = (event: ReactPointerEvent<HTMLElement>) => {
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    } catch { /* tarayıcı zaten bıraktı */ }
  };

  const endSpeed = (track: PointerTrack) => {
    if (track.mode === 'speed') {
      optionsRef.current.onLongPress?.(false);
      setFeedback(null);
    }
  };

  const cancel = useCallback(() => {
    const track = trackRef.current;
    trackRef.current = null;
    clearTimeout(track?.timer);
    clearTimeout(feedbackTimerRef.current);
    lastTapRef.current = { at: 0, side: 'center', type: '' };
    chainRef.current = { until: 0, side: null, amount: 0 };
    if (track?.mode === 'speed') optionsRef.current.onLongPress?.(false);
    setFeedback(null);
  }, []);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const opts = optionsRef.current;
    if (!opts.enabled) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (event.isPrimary === false || trackRef.current) {
      cancel();
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const track: PointerTrack = {
      id: event.pointerId,
      type: event.pointerType,
      startX: event.clientX,
      startY: event.clientY,
      startTime: opts.getTime(),
      width: rect.width,
      side: sideOf(event.clientX, rect),
      mode: 'pending',
      swipeTarget: 0,
      timer: undefined,
    };
    if (event.pointerType !== 'mouse') {
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* isteğe bağlı */ }
      if (opts.canSeek && opts.onLongPress) {
        track.timer = setTimeout(() => {
          if (trackRef.current !== track || track.mode !== 'pending' || !optionsRef.current.canSeek || !optionsRef.current.enabled) return;
          track.mode = 'speed';
          optionsRef.current.onLongPress?.(true);
          clearTimeout(feedbackTimerRef.current);
          setFeedback({ kind: 'speed' });
        }, LONG_PRESS_MS);
      }
    }
    trackRef.current = track;
  }, [cancel]);

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const track = trackRef.current;
    if (!track || track.id !== event.pointerId || track.type === 'mouse') return;
    const dx = event.clientX - track.startX;
    const dy = event.clientY - track.startY;

    if (track.mode === 'pending') {
      if (Math.hypot(dx, dy) < MOVE_SLOP) return;
      clearTimeout(track.timer);
      const duration = optionsRef.current.getDuration();
      if (optionsRef.current.canSeek && duration > 0 && Math.abs(dx) > Math.abs(dy) * 1.3) {
        track.mode = 'swipe';
      } else {
        track.mode = 'scroll';
        release(event);
        return;
      }
    }

    if (track.mode === 'swipe') {
      const duration = optionsRef.current.getDuration();
      const range = Math.min(duration, SWIPE_RANGE_SECONDS);
      const target = clamp(track.startTime + (dx / Math.max(1, track.width)) * range, 0, duration);
      track.swipeTarget = target;
      clearTimeout(feedbackTimerRef.current);
      setFeedback({ kind: 'swipe', time: target, delta: target - track.startTime, duration });
    }
  }, []);

  const onPointerUp = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const track = trackRef.current;
    if (!track || track.id !== event.pointerId) return;
    trackRef.current = null;
    clearTimeout(track.timer);
    release(event);
    const opts = optionsRef.current;

    if (track.mode !== 'pending') {
      lastTapRef.current = { at: 0, side: 'center', type: '' };
      chainRef.current = { until: 0, side: null, amount: 0 };
    }
    if (track.mode === 'speed') { endSpeed(track); return; }
    if (track.mode === 'swipe') {
      setFeedback(null);
      if (opts.enabled && opts.canSeek && Math.abs(track.swipeTarget - track.startTime) >= 1) opts.onSeek(track.swipeTarget);
      return;
    }
    if (!opts.enabled || track.mode === 'scroll') return;

    const now = Date.now();
    const last = lastTapRef.current;

    if (track.type === 'mouse') {
      opts.onTap('mouse');
      if (last.type === 'mouse' && now - last.at < DOUBLE_TAP_MS) {
        opts.onMouseDoubleClick?.();
        lastTapRef.current = { at: 0, side: 'center', type: '' };
      } else {
        lastTapRef.current = { at: now, side: track.side, type: 'mouse' };
      }
      return;
    }

    const chain = chainRef.current;
    const seekSide = track.side === 'center' ? null : track.side;
    const continuesChain = seekSide && chain.side === seekSide && now < chain.until;
    const isDoubleTap = seekSide && last.type !== 'mouse' && last.side === track.side && now - last.at < DOUBLE_TAP_MS;

    if (opts.canSeek && seekSide && (continuesChain || isDoubleTap)) {
      const amount = (continuesChain ? chain.amount : 0) + SEEK_STEP;
      const base = opts.getTime();
      const direction = seekSide === 'left' ? -1 : 1;
      const duration = opts.getDuration();
      const target = clamp(base + direction * SEEK_STEP, 0, duration > 0 ? duration : Number.MAX_SAFE_INTEGER);
      opts.onSeek(target);
      chainRef.current = { until: now + SEEK_CHAIN_MS, side: seekSide, amount };
      flash({ kind: 'seek', side: seekSide, amount, key: now }, SEEK_CHAIN_MS);
      lastTapRef.current = { at: 0, side: 'center', type: '' };
      return;
    }

    chainRef.current = { until: 0, side: null, amount: 0 };
    lastTapRef.current = { at: now, side: track.side, type: track.type };
    opts.onTap(track.type);
  }, [flash]);

  const onPointerCancel = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const track = trackRef.current;
    if (!track || track.id !== event.pointerId) return;
    cancel();
  }, [cancel]);

  /* Jestler kapatıldığında (hata, içerik değişimi) yarım kalan hızlandırmayı bırak. */
  useEffect(() => {
    if (!options.enabled || !options.canSeek) cancel();
  }, [options.enabled, options.canSeek, cancel]);

  useEffect(() => {
    const hidden = () => { if (document.hidden) cancel(); };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('blur', cancel);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('blur', cancel);
      cancel();
    };
  }, [cancel]);

  return {
    feedback,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onLostPointerCapture: onPointerCancel },
  };
}
