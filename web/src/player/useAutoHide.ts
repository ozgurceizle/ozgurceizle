import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export interface AutoHide {
  visible: boolean;
  /** Kontrolleri göster ve gizleme sayacını yeniden başlat. */
  show: () => void;
  hide: () => void;
  /** Dokunmatikte tek dokunuş: görünürse gizle, gizliyse göster. */
  toggle: () => void;
}

/**
 * Oynatıcı kontrollerinin otomatik gizlenmesi. `canHide` yanlışken (duraklatıldı,
 * menü açık, odak kontrolde) kontroller hep görünür kalır.
 */
export function useAutoHide(canHide: boolean, delay = 2800): AutoHide {
  const [visible, setVisible] = useState(true);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const canHideRef = useRef(canHide);
  canHideRef.current = canHide;

  const schedule = useCallback(() => {
    clearTimeout(timerRef.current);
    if (!canHideRef.current) return;
    timerRef.current = setTimeout(() => setVisible(false), delay);
  }, [delay]);

  const show = useCallback(() => {
    setVisible(true);
    schedule();
  }, [schedule]);

  const hide = useCallback(() => {
    clearTimeout(timerRef.current);
    if (canHideRef.current) setVisible(false);
  }, []);

  const toggle = useCallback(() => {
    setVisible((current) => {
      if (current && canHideRef.current) {
        clearTimeout(timerRef.current);
        return false;
      }
      schedule();
      return true;
    });
  }, [schedule]);

  useEffect(() => {
    if (!canHide) {
      clearTimeout(timerRef.current);
      setVisible(true);
      return;
    }
    schedule();
  }, [canHide, schedule]);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  return useMemo(() => ({ visible, show, hide, toggle }), [hide, show, toggle, visible]);
}
