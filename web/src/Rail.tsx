import {useCallback, useEffect, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import {Carousel} from '@astryxdesign/core/Carousel';
import {IconButton} from '@astryxdesign/core/IconButton';
import {Icon} from '@astryxdesign/core/Icon';
import {isTvForced} from './tv';
import styles from './rail.module.css';

/**
 * İçerik şeridi: Astryx Carousel'in küçük köşe okları yerine şeridin iki
 * yanında duran büyük, yuvarlak geri/ileri düğmeleri çizer. Düğme yalnız o
 * yöne kaydırılacak içerik varsa görünür; kaydırınca, içerik ya da pencere
 * boyutu değişince yeniden ölçülür. TV'de düğme yoktur (kumanda odakla gezinir).
 */
export function Rail({
  children,
  gap = 3,
  label,
  arrows = 'always',
}: {
  children: ReactNode;
  gap?: 0 | 0.5 | 1 | 1.5 | 2 | 3 | 4;
  label: string;
  /** `hover`: oklar yalnızca imleç ya da odak şeridin üstündeyken görünür. */
  arrows?: 'always' | 'hover';
}) {
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLElement | null>(null);
  const [edges, setEdges] = useState({start: false, end: false});
  const frame = useRef(0);

  // Kaydırma alanını bir kez bul, ölçümü onun gerçek genişliklerinden yap.
  // (Carousel'in imperative sorgusu yerleşim oturmadan false dönebiliyor.)
  const measure = useCallback(() => {
    const el = root.current;
    if (!el) return;
    if (!scroller.current?.isConnected) scroller.current = null;
    scroller.current ??=
      [...el.querySelectorAll<HTMLElement>('*')].find(
        node => node.scrollWidth > node.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(node).overflowX),
      ) ?? null;
    const box = scroller.current;
    const start = box ? box.scrollLeft > 4 : false;
    const end = box ? box.scrollLeft + box.clientWidth < box.scrollWidth - 4 : false;
    setEdges(previous => (previous.start === start && previous.end === end ? previous : {start, end}));
  }, []);

  // Kaydırma, gözlemciler ve DOM değişiklikleri kare başına tek ölçüme
  // indirgenir: kaydırma alanı yokken her olayda tüm alt öğeleri getComputedStyle
  // ile taramak pahalıydı.
  const schedule = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      measure();
    });
  }, [measure]);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    measure();
    window.addEventListener('resize', schedule);
    const resize = new ResizeObserver(schedule);
    resize.observe(el);
    // Kartlar yüklenince/azalınca kenarlar değişir.
    const mutations = new MutationObserver(schedule);
    mutations.observe(el, {childList: true, subtree: true});
    return () => {
      window.removeEventListener('resize', schedule);
      resize.disconnect();
      mutations.disconnect();
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [measure, schedule]);

  const page = useCallback((direction: 1 | -1) => {
    const box = scroller.current;
    if (!box) return;
    // Hareket azaltma tercihinde kayma animasyonsuz yapılır.
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    box.scrollBy({left: direction * box.clientWidth * 0.9, behavior: reduce ? 'auto' : 'smooth'});
  }, []);

  return (
    <div
      ref={root}
      className={styles.rail}
      data-arrows={arrows}
      data-start={edges.start ? '' : undefined}
      data-end={edges.end ? '' : undefined}
      onScrollCapture={schedule}>
      <Carousel gap={gap} hasButtons={false} aria-label={label}>
        {children}
      </Carousel>
      {!isTvForced && (
        <>
          <div className={`${styles.nav} ${styles.start}`}>
            <IconButton
              size="lg"
              variant="secondary"
              elevation="med"
              tooltip="Geri kaydır"
              label="Geri kaydır"
              icon={<Icon icon="chevronLeft" size="md" />}
              isDisabled={!edges.start}
              onClick={() => page(-1)}
            />
          </div>
          <div className={`${styles.nav} ${styles.end}`}>
            <IconButton
              size="lg"
              variant="secondary"
              elevation="med"
              tooltip="İleri kaydır"
              label="İleri kaydır"
              icon={<Icon icon="chevronRight" size="md" />}
              isDisabled={!edges.end}
              onClick={() => page(1)}
            />
          </div>
        </>
      )}
    </div>
  );
}
