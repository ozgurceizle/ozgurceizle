import {flushSync} from 'react-dom';

type ViewTransition = {finished: Promise<void>; ready: Promise<void>; updateCallbackDone: Promise<void>};
type WithTransitions = Document & {startViewTransition?: (update: () => void) => ViewTransition};

/** Yalnız bu geçiş süresince taşınan ad (bkz. motion.css). */
const SHARED = 'kategori';

/**
 * Ekranın içeriğini değiştiren güncellemeyi yumuşak geçişle uygular. `from` verilirse o öğe
 * (kategori karosu) büyüyüp yeni sayfaya dönüşür. Destek yoksa güncelleme düz yapılır.
 */
export function glide(update: () => void, from?: HTMLElement | null) {
  const page = document as WithTransitions;
  if (!page.startViewTransition || document.hidden || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    update();
    return;
  }
  if (from) from.style.viewTransitionName = SHARED;
  let target: HTMLElement | null = null;
  const transition = page.startViewTransition(() => {
    flushSync(update);
    if (!from) return;
    from.style.viewTransitionName = '';
    target = document.getElementById('astryx-app-shell-main');
    if (target) target.style.viewTransitionName = SHARED;
  });
  // Yenisi başlayınca eskisi atlanır; bu bir hata değildir.
  transition.ready.catch(() => undefined);
  void transition.finished.catch(() => undefined).then(() => {
    if (target) target.style.viewTransitionName = '';
  });
}
