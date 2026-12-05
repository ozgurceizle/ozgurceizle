import type {CSSProperties} from 'react';

import styles from './card.module.css';

/** Başlıktan türetilen sabit renk tonu (0–359): aynı içerik her yerde aynı renkte görünür. */
export function titleHue(title: string): number {
  let hash = 0;
  for (const char of title) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 360;
  return hash;
}

/** Başlığın ilk harfi ya da rakamı; baştaki tırnak, parantez gibi işaretler atlanır. */
export function titleInitial(title: string): string {
  return (/[\p{L}\p{N}]/u.exec(title)?.[0] ?? '').toLocaleUpperCase('tr');
}

/**
 * Görseli olmayan (ya da görseli yüklenemeyen) kartın yüzü: başlığa özgü renkli bir zemin ve
 * başlığın baş harfi. `isFilling`: çerçevenin üstüne binmek yerine bulunduğu kutuyu doldurur.
 */
export function CardFallback({title, isFilling = false}: {title: string; isFilling?: boolean}) {
  return (
    <div
      className={isFilling ? `${styles.fallback} ${styles.fallbackFill}` : styles.fallback}
      style={{'--card-hue': titleHue(title)} as CSSProperties}
      aria-hidden="true">
      <span className={styles.initial}>{titleInitial(title)}</span>
    </div>
  );
}
