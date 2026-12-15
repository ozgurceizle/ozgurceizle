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
}: {
  children: ReactNode;
  gap?: 0 | 0.5 | 1 | 1.5 | 2 | 3 | 4;
  label: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLElement | null>(null);
  const [edges, setEdges] = useState({start: false, end: false});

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

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    measure();
    window.addEventListener('resize', measure);
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    // Kartlar yüklenince/azalınca kenarlar değişir.
    const mutations = new MutationObserver(measure);
    mutations.observe(el, {childList: true, subtree: true});
    return () => {
      window.removeEventListener('resize', measure);
      resize.disconnect();
      mutations.disconnect();
    };
  }, [measure]);

  return (
    <div
      ref={root}
      className={styles.rail}
      data-start={edges.start ? '' : undefined}
      data-end={edges.end ? '' : undefined}
      onScrollCapture={measure}>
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
              onClick={() => scroller.current?.scrollBy({left: -scroller.current.clientWidth * 0.9, behavior: 'smooth'})}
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
              onClick={() => scroller.current?.scrollBy({left: scroller.current.clientWidth * 0.9, behavior: 'smooth'})}
            />
          </div>
        </>
      )}
    </div>
  );
}
