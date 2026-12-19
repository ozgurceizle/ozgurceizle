import { memo, useCallback, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react';
import { ARROW_SEEK_STEP, SEEK_STEP, clamp, finiteOr, formatTime, spokenTime } from './playerUtils.ts';
import { useThumbnail } from './thumbnails.ts';
import { fineScrub } from './fineScrub';
import type { ThumbnailSource } from './thumbnails.ts';
import styles from './player.module.css';

/** Çizgi üstünde renkli işaret: giriş / son jenerik aralığı, kalınan yer. */
export interface TimelineMark {
  kind: 'intro' | 'credits' | 'resume' | 'scene' | 'loop';
  /** Saniye. `fromEnd` verilmişse yok sayılır. */
  start?: number;
  end?: number;
  /** Bitişten geriye doğru saniye (son jenerik). */
  fromEnd?: number;
  label?: string;
}

export interface PlayerTimelineProps {
  marks?: TimelineMark[];
  /** Fareyle üstüne gelince o saniyenin küçük resmi için kaynak. */
  thumbnailSource?: ThumbnailSource | null;
  currentTime: number;
  duration: number;
  /** Arabelleğe alınmış son saniye. */
  buffered?: number;
  /** Sürükleme bırakıldığında ya da klavyeyle konum değişince. */
  onSeek: (time: number) => void;
  /** Sürüklerken (önizleme); kontrollerin gizlenmesini ertelemek için. */
  onScrub?: (time: number | null) => void;
  isDisabled?: boolean;
  label?: string;
}

/**
 * İlerleme çubuğu. Görünen çizgi ince, dokunma hedefi 44 px yüksekliğinde;
 * çubuğun herhangi bir yerine basmak oraya atlar, sürüklemek önizleme gösterir,
 * bırakınca sarar. Klavye: ←/→ 5 sn, Shift ile 10 sn, Home/End.
 */
function PlayerTimeline({
  currentTime, duration, buffered = 0, onSeek, onScrub, isDisabled = false, label = 'Oynatma konumu', marks, thumbnailSource,
}: PlayerTimelineProps) {
  const ref = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ id: number; time: number; x: number; y: number; width: number; touch: boolean } | null>(null);
  const [precision, setPrecision] = useState(0);
  const [dragTime, setDragTime] = useState<number | null>(null);
  const [hover, setHover] = useState<{ time: number; ratio: number } | null>(null);

  const total = Math.max(0, finiteOr(duration));
  const disabled = isDisabled || total <= 0;
  const shown = clamp(dragTime ?? finiteOr(currentTime), 0, total || 0);
  const ratio = total > 0 ? shown / total : 0;
  const bufferedRatio = total > 0 ? clamp(Math.max(finiteOr(buffered), shown) / total, 0, 1) : 0;

  const timeAt = useCallback((clientX: number) => {
    const rect = ref.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return { time: 0, ratio: 0 };
    const r = clamp((clientX - rect.left) / rect.width, 0, 1);
    return { time: r * total, ratio: r };
  }, [total]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || event.isPrimary === false) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const { time } = timeAt(event.clientX);
    const touch = event.pointerType === 'touch';
    dragRef.current = {
      id: event.pointerId, time, touch, x: event.clientX, y: event.clientY,
      width: event.currentTarget.getBoundingClientRect().width,
    };
    setPrecision(touch ? 1 : 0);
    setDragTime(time);
    onScrub?.(time);
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* isteğe bağlı */ }
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (drag?.touch && drag.id === event.pointerId) {
      const next = fineScrub(drag.time, event.clientX - drag.x, drag.y - event.clientY, drag.width, total);
      drag.time = next.time;
      drag.x = event.clientX;
      setPrecision(next.precision);
      setDragTime(next.time);
      onScrub?.(next.time);
      return;
    }
    const next = timeAt(event.clientX);
    // Fare her pikselde değil, önizleme gözle görülür kaydığında çizimi yeniler.
    if (event.pointerType === 'mouse' && !disabled) {
      setHover((prev) => (prev && Math.abs(prev.ratio - next.ratio) < 0.0005 ? prev : next));
    }
    if (!drag || drag.id !== event.pointerId) return;
    drag.time = next.time;
    setDragTime(next.time);
    onScrub?.(next.time);
  };

  const finish = (event: PointerEvent<HTMLDivElement>, commit: boolean) => {
    const drag = dragRef.current;
    if (!drag || drag.id !== event.pointerId) return;
    dragRef.current = null;
    const final = commit && !drag.touch ? timeAt(event.clientX).time : drag.time;
    setPrecision(0);
    setDragTime(null);
    onScrub?.(null);
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    } catch { /* tarayıcı zaten bıraktı */ }
    if (commit) onSeek(final);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const step = event.shiftKey ? SEEK_STEP : ARROW_SEEK_STEP;
    let next: number | null = null;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next = shown - step;
    else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = shown + step;
    else if (event.key === 'PageDown') next = shown - total * 0.1;
    else if (event.key === 'PageUp') next = shown + total * 0.1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = total;
    if (next == null) return;
    event.preventDefault();
    event.stopPropagation();
    onSeek(clamp(next, 0, total));
  };

  const preview = dragTime != null ? { time: dragTime, ratio } : hover;
  const thumbnail = useThumbnail(thumbnailSource ?? null, preview && !disabled ? preview.time : null);
  // Çubuk her zaman güncellemesinde çizilir; işaretler yalnızca süre ya da işaret değişince hesaplanır.
  const shownMarks = useMemo(() => (total > 0
    ? (marks ?? []).flatMap((mark) => {
      const start = mark.fromEnd != null ? total - mark.fromEnd : mark.start ?? 0;
      const end = mark.fromEnd != null ? total : mark.end ?? start;
      if (!(start >= 0) || start > total) return [];
      const left = clamp(start / total, 0, 1) * 100;
      const width = Math.max(0, clamp(end / total, 0, 1) * 100 - left);
      return [{ kind: mark.kind, label: mark.label, left, width }];
    })
    : []), [marks, total]);
  const style = {
    '--progress': `${(ratio * 100).toFixed(3)}%`,
    '--buffered': `${(bufferedRatio * 100).toFixed(3)}%`,
    '--preview-left': preview ? `clamp(var(--preview-edge), ${(preview.ratio * 100).toFixed(2)}%, calc(100% - var(--preview-edge)))` : undefined,
  } as CSSProperties;

  return (
    <div
      ref={ref}
      className={styles.timeline}
      style={style}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-disabled={disabled || undefined}
      aria-valuemin={0}
      aria-valuemax={Math.round(total)}
      aria-valuenow={Math.round(shown)}
      aria-valuetext={`${spokenTime(shown)} / ${spokenTime(total)}`}
      data-dragging={dragTime != null}
      data-touch-scrub={precision > 0}
      data-has-thumbnail={Boolean(thumbnail && preview && !disabled)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => finish(event, true)}
      onPointerCancel={(event) => finish(event, false)}
      onLostPointerCapture={(event) => finish(event, false)}
      onPointerLeave={() => setHover(null)}
      onKeyDown={onKeyDown}
    >
      <div className={styles.track} aria-hidden="true">
        <div className={styles.buffered} />
        <div className={styles.played} />
      </div>
      {shownMarks.map((mark, index) => (
        <div
          key={`${mark.kind}-${index}`}
          className={styles.mark}
          data-kind={mark.kind}
          data-point={mark.width === 0}
          style={{ left: `${mark.left.toFixed(3)}%`, width: mark.width > 0 ? `${mark.width.toFixed(3)}%` : undefined }}
          title={mark.label}
          aria-hidden="true"
        />
      ))}
      <div className={styles.thumb} aria-hidden="true" />
      {preview && !disabled && (
        <div className={styles.timePreview} aria-hidden="true">
          {thumbnail && <img className={styles.thumbnail} src={thumbnail} alt="" />}
          <span>{formatTime(preview.time)}</span>
          {precision > 0 && (precision === 1 ? '↑ Hassas sar' : `Hassas ×${precision}`)}
        </div>
      )}
    </div>
  );
}

export default memo(PlayerTimeline);
