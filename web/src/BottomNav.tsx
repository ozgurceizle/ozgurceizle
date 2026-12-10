import {forwardRef, useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {ButtonHTMLAttributes, ReactNode} from 'react';
import {Icon} from '@astryxdesign/core/Icon';
import type {Icon as PhosphorIcon} from '@phosphor-icons/react';

import {attachLiquidGlass, isLowEndDevice, enableLiteGlass, watchGlassFrameRate} from './liquidGlass';
import styles from './bottomnav.module.css';

const SPRING = 'cubic-bezier(0.34, 1.45, 0.5, 1)';

/**
 * Alt menü (bilgisayar ve telefon): kırılan, liquid glass bir çubuk.
 *
 * - Seçili sekmenin arkasındaki cam damla sekmeler arasında yaylanarak
 *   kayar; yol boyunca uzayıp basıklaşır.
 * - Aşağı kaydırınca çubuk küçülür (yalnız simgeler), yukarı kaydırınca açılır.
 * - Düğmeler basınca esner.
 * TV'de kullanılmaz (TvApp kendi sade üst menüsünü çizer).
 */
export function BottomNav({children, label}: {children: ReactNode; label: string}) {
  const barRef = useRef<HTMLElement>(null);
  const dropRef = useRef<HTMLSpanElement>(null);
  const last = useRef<{x: number; w: number} | null>(null);
  /** Basılı tutup sürüklerken damla parmağı izler; o sırada yerine oturtulmaz. */
  const dragging = useRef(false);
  const [isCompact, setIsCompact] = useState(false);

  // İçerik çubuğun altında kalmasın: ana kaydırma alanına alttan boşluk (bottomnav.module.css).
  useEffect(() => {
    document.documentElement.dataset.bottomNav = '';
    return () => {
      delete document.documentElement.dataset.bottomNav;
    };
  }, []);

  // Cam kırılması: çubuğun boyutuna göre kenar haritası.
  // Zayıf ya da takılan cihazda cam kapalı: düz arka plan.
  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    if (isLowEndDevice()) {
      enableLiteGlass();
      return;
    }
    const detach = attachLiquidGlass(bar, {strength: 14, frost: 1.5});
    const stopWatch = watchGlassFrameRate(() => {
      detach();
      enableLiteGlass(true);
    });
    return () => {
      stopWatch();
      detach();
    };
  }, []);

  // Aşağı kaydırınca küçül, yukarı kaydırınca aç.
  useEffect(() => {
    const main = document.getElementById('astryx-app-shell-main');
    const target: HTMLElement | Window = main ?? window;
    let lastY = main ? main.scrollTop : window.scrollY;
    const onScroll = () => {
      const y = main ? main.scrollTop : window.scrollY;
      const dy = y - lastY;
      if (Math.abs(dy) < 12) return;
      setIsCompact(dy > 0 && y > 120);
      lastY = y;
    };
    target.addEventListener('scroll', onScroll, {passive: true});
    return () => target.removeEventListener('scroll', onScroll);
  }, []);

  // Seçili sekmeyi izleyen damla: konum değişince uzayarak, yaylanarak gider.
  useLayoutEffect(() => {
    const bar = barRef.current;
    const drop = dropRef.current;
    if (!bar || !drop) return;
    const place = (animate: boolean) => {
      if (dragging.current) return;
      const sel = bar.querySelector<HTMLElement>('[data-nav-item][data-selected]');
      if (!sel) {
        drop.style.opacity = '0';
        last.current = null;
        return;
      }
      const x = sel.offsetLeft;
      const w = sel.offsetWidth;
      drop.style.opacity = '1';
      drop.style.height = `${sel.offsetHeight}px`;
      drop.style.top = `${sel.offsetTop}px`;
      const prev = last.current;
      last.current = {x, w};
      const to = `translateX(${x}px)`;
      drop.style.width = `${w}px`;
      drop.style.transform = to;
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!animate || !prev || reduce || (prev.x === x && prev.w === w)) return;
      // Yol boyunca uzayan damla: önce iki sekmeyi kaplayacak kadar uzar, sonra yerine oturur.
      const left = Math.min(prev.x, x);
      const span = Math.max(prev.x + prev.w, x + w) - left;
      drop.animate(
        [
          {transform: `translateX(${prev.x}px) scaleY(1)`, width: `${prev.w}px`},
          {transform: `translateX(${left}px) scaleY(0.82)`, width: `${span}px`, offset: 0.45},
          {transform: `${to} scaleY(1.06)`, width: `${w}px`, offset: 0.8},
          {transform: `${to} scaleY(1)`, width: `${w}px`},
        ],
        {duration: 520, easing: SPRING},
      );
    };
    place(false);
    const mo = new MutationObserver(() => place(true));
    mo.observe(bar, {subtree: true, attributes: true, attributeFilter: ['data-selected'], childList: true});
    // Küçülüp büyürken ve pencere boyu değişirken damla sekmeyle birlikte kalsın.
    const ro = new ResizeObserver(() => place(false));
    ro.observe(bar);
    const settle = () => place(false);
    bar.addEventListener('transitionend', settle);

    // Basılı tut ve sürükle: damla kalkar, parmağı izler; bırakınca altındaki sekme açılır.
    const items = () => [...bar.querySelectorAll<HTMLElement>('[data-nav-item]')];
    const itemAt = (clientX: number) => {
      let best: HTMLElement | null = null;
      let bestD = Infinity;
      for (const el of items()) {
        const r = el.getBoundingClientRect();
        const d = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
        if (d < bestD) {
          bestD = d;
          best = el;
        }
      }
      return best;
    };
    let press: {id: number; x: number; timer: number; start: HTMLElement} | null = null;
    let hovered: HTMLElement | null = null;
    let swallowClick = false;

    const follow = (clientX: number) => {
      const target = itemAt(clientX);
      if (target !== hovered) {
        hovered?.removeAttribute('data-drag-over');
        target?.setAttribute('data-drag-over', '');
        hovered = target;
        navigator.vibrate?.(4);
      }
      const barRect = bar.getBoundingClientRect();
      const w = target?.offsetWidth ?? drop.offsetWidth;
      const x = Math.min(Math.max(clientX - barRect.left + bar.scrollLeft - w / 2, 0), bar.scrollWidth - w);
      drop.style.width = `${w}px`;
      drop.style.transform = `translateX(${x}px) scale(1.14)`;
    };
    const beginDrag = (clientX: number) => {
      if (!press) return;
      dragging.current = true;
      bar.dataset.dragging = '';
      bar.setPointerCapture(press.id);
      drop.style.opacity = '1';
      const h = press.start.offsetHeight;
      drop.style.height = `${h}px`;
      drop.style.top = `${press.start.offsetTop}px`;
      drop.getAnimations().forEach(a => a.cancel());
      follow(clientX);
    };
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || !e.isPrimary) return;
      const start = (e.target as Element | null)?.closest<HTMLElement>('[data-nav-item]');
      if (!start) return;
      press = {id: e.pointerId, x: e.clientX, start, timer: window.setTimeout(() => beginDrag(e.clientX), 220)};
    };
    const onMove = (e: PointerEvent) => {
      if (!press || e.pointerId !== press.id) return;
      if (dragging.current) {
        e.preventDefault();
        follow(e.clientX);
      } else if (Math.abs(e.clientX - press.x) > 10) {
        window.clearTimeout(press.timer);
        beginDrag(e.clientX);
      }
    };
    const onUp = (e: PointerEvent) => {
      if (!press || e.pointerId !== press.id) return;
      window.clearTimeout(press.timer);
      const wasDragging = dragging.current;
      press = null;
      if (!wasDragging) return;
      const target = itemAt(e.clientX);
      hovered?.removeAttribute('data-drag-over');
      hovered = null;
      dragging.current = false;
      delete bar.dataset.dragging;
      // Tarayıcının kendi tıklamasını yut, seçilen sekmeye biz tıklayalım.
      swallowClick = true;
      window.setTimeout(() => {
        swallowClick = false;
        if (target && !target.hasAttribute('data-selected')) target.click();
        else place(true);
        // Sekme seçilmeyen bir düğmeyse (menü, ayarlar) damla eski yerine yaylanarak döner.
        window.setTimeout(() => place(true), 30);
      }, 0);
      const prev = last.current;
      if (prev) last.current = {x: parseFloat(drop.style.transform.replace(/[^\d.-]+/, '')) || prev.x, w: drop.offsetWidth};
    };
    const onCancel = (e: PointerEvent) => {
      if (!press || e.pointerId !== press.id) return;
      window.clearTimeout(press.timer);
      press = null;
      hovered?.removeAttribute('data-drag-over');
      hovered = null;
      dragging.current = false;
      delete bar.dataset.dragging;
      place(true);
    };
    const onClick = (e: MouseEvent) => {
      if (!swallowClick) return;
      e.preventDefault();
      e.stopPropagation();
    };
    bar.addEventListener('pointerdown', onDown);
    bar.addEventListener('pointermove', onMove);
    bar.addEventListener('pointerup', onUp);
    bar.addEventListener('pointercancel', onCancel);
    bar.addEventListener('click', onClick, true);
    return () => {
      mo.disconnect();
      ro.disconnect();
      bar.removeEventListener('transitionend', settle);
      bar.removeEventListener('pointerdown', onDown);
      bar.removeEventListener('pointermove', onMove);
      bar.removeEventListener('pointerup', onUp);
      bar.removeEventListener('pointercancel', onCancel);
      bar.removeEventListener('click', onClick, true);
    };
  }, []);

  return (
    <nav ref={barRef} className={styles.bar} aria-label={label} data-compact={isCompact ? '' : undefined}>
      <span ref={dropRef} className={styles.drop} aria-hidden="true" />
      {children}
    </nav>
  );
}

type ItemProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  label: string;
  icon?: PhosphorIcon;
  /** Simge yerine özel görsel (profil resmi, logo). */
  media?: ReactNode;
  isSelected?: boolean;
};

/** Simge ve altında kısa yazı; seçili sayfanın arkasında cam damla durur. */
export const BottomNavItem = forwardRef<HTMLButtonElement, ItemProps>(function BottomNavItem(
  {label, icon, media, isSelected = false, className, ...rest},
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      aria-current={isSelected ? 'page' : undefined}
      data-nav-item=""
      data-selected={isSelected ? '' : undefined}
      className={`${styles.item} ${className ?? ''}`}
      {...rest}>
      {media ?? (icon && <Icon icon={icon} size="md" />)}
      <span className={styles.label}>{label}</span>
    </button>
  );
});

/** Çubuktaki grupları ayıran ince çizgi (yalnız bilgisayarda görünür). */
export function BottomNavDivider() {
  return <span className={styles.divider} aria-hidden="true" />;
}
