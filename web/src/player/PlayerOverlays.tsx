import type { ReactNode } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Spinner } from '@astryxdesign/core/Spinner';
import { ArrowCounterClockwise, CaretDoubleLeft, CaretDoubleRight, FastForward, WarningCircle } from '@phosphor-icons/react';
import type { GestureFeedback } from './usePlayerGestures.ts';
import { formatTime } from './playerUtils.ts';
import styles from './player.module.css';

/** Çift dokunma dalgası, kaydırma önizlemesi ve 2× hız rozeti. */
export function GestureFeedbackView({ feedback }: { feedback: GestureFeedback | null }) {
  if (!feedback) return null;
  if (feedback.kind === 'seek') {
    const Icon = feedback.side === 'left' ? CaretDoubleLeft : CaretDoubleRight;
    return (
      <div key={feedback.key} className={styles.ripple} data-side={feedback.side} aria-hidden="true">
        <Icon weight="fill" />
        <span>{feedback.side === 'left' ? '−' : '+'}{feedback.amount} sn</span>
      </div>
    );
  }
  if (feedback.kind === 'swipe') {
    const delta = Math.round(feedback.delta);
    return (
      <div className={styles.pill} role="status">
        {formatTime(feedback.time)}
        <small>/ {formatTime(feedback.duration)} · {delta >= 0 ? '+' : '−'}{Math.abs(delta)} sn</small>
      </div>
    );
  }
  return (
    <div className={styles.pill} role="status">
      <FastForward weight="fill" aria-hidden="true" /> 2× hız
    </div>
  );
}

/** Yükleniyor / arabelleğe alınıyor göstergesi (arka planı karartmaz). */
export function LoadingOverlay({
  label = 'Yükleniyor', title, logo, detail,
}: { label?: string; title?: string; logo?: string; detail?: string }) {
  return (
    <div className={styles.status} role="status" aria-live="polite">
      {logo ? <img className={styles.loadingLogo} src={logo} alt={title ?? ''} /> : title ? <p className={styles.loadingTitle}>{title}</p> : null}
      <Spinner size="xl" shade="onMedia" aria-label={label} />
      {detail && <p className={styles.statusHint}>{detail}</p>}
    </div>
  );
}

export interface ErrorOverlayProps {
  message: string;
  hint?: string;
  onRetry?: () => void;
  /** Yeniden dene yerine ya da yanına ek eylemler. */
  actions?: ReactNode;
}

/** Hata ekranı: ne olduğu, ne yapılacağı ve bir eylem. */
export function ErrorOverlay({ message, hint, onRetry, actions }: ErrorOverlayProps) {
  return (
    <div className={styles.status} data-opaque="true" role="alert">
      <WarningCircle className={styles.statusIcon} aria-hidden="true" />
      <p className={styles.statusText}>{message}</p>
      {hint && <p className={styles.statusHint}>{hint}</p>}
      {(onRetry || actions) && (
        <div className={styles.statusActions}>
          {onRetry && (
            <Button variant="primary" label="Yeniden dene" icon={<ArrowCounterClockwise aria-hidden="true" />} onClick={onRetry} />
          )}
          {actions}
        </div>
      )}
    </div>
  );
}
