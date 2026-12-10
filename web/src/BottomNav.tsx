import {forwardRef, useEffect} from 'react';
import type {ButtonHTMLAttributes, ReactNode} from 'react';
import {Icon} from '@astryxdesign/core/Icon';
import type {Icon as PhosphorIcon} from '@phosphor-icons/react';

import styles from './bottomnav.module.css';

/**
 * Alt menü (bilgisayar ve telefon). Üst başlığın yerine geçer: bilgisayarda
 * ekranın altında ortalanmış yüzen bir çubuk, telefonda kenardan kenara
 * sekme çubuğu. TV'de kullanılmaz (TvApp kendi sade üst menüsünü çizer).
 */
export function BottomNav({children, label}: {children: ReactNode; label: string}) {
  // İçerik çubuğun altında kalmasın: ana kaydırma alanına alttan boşluk (bottomnav.module.css).
  useEffect(() => {
    document.documentElement.dataset.bottomNav = '';
    return () => {
      delete document.documentElement.dataset.bottomNav;
    };
  }, []);
  return (
    <nav className={styles.bar} aria-label={label}>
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

/** Simge ve altında kısa yazı; seçili sayfa vurgulanır. */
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
