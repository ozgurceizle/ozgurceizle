/**
 * Uzun ızgaralarda yalnız ekrandaki ve ona yakın satırlar çizilir; gerisinin yerini
 * ızgaranın iç boşluğu tutar. On binlik listede de DOM sabit kalır, kaydırma çubuğu ve
 * konum değişmez. Bütün kartlar aynı boyda olduğu için bir satırın ölçüsü yeter.
 */
import {startTransition, useLayoutEffect, useRef, useState} from 'react';
import type {CSSProperties, RefObject} from 'react';

export interface GridMetrics {
  columns: number;
  /** Satır yüksekliği + aradaki boşluk. */
  pitch: number;
  columnWidth: number;
  gap: number;
}

/** Çizilecek satırlar [first, last). */
export function visibleRows(top: number, viewport: number, pitch: number, rowCount: number): [number, number] {
  // Yukarıda ve aşağıda birer ekran fazladan: hızlı kaydırmada boşluk görünmez, oklarla
  // gezinirken sıradaki satır hep hazırdır.
  const spare = Math.ceil(viewport / pitch);
  const first = Math.floor(Math.max(0, -top) / pitch) - spare;
  const last = Math.ceil((viewport - top) / pitch) + spare;
  const end = Math.min(rowCount, Math.max(last, spare));
  return [Math.max(0, Math.min(first, end - spare)), end];
}

interface View extends GridMetrics {
  first: number;
  last: number;
  /** Ekran dışında da çizili kalan kartlar (`data-media-url`). */
  kept: string[];
}

/** Odağı ya da süren işi (indirme, sürükleme) olan kart sökülmez. */
function keptCards(grid: HTMLElement): string[] {
  return [...grid.querySelectorAll<HTMLElement>('[data-media-url]')]
    .filter(card => card.matches(':focus-within, [data-keep]') || card.querySelector('[data-keep]'))
    .map(card => card.dataset.mediaUrl!);
}

function measure(grid: HTMLElement): GridMetrics | null {
  const cells = [...grid.children].filter((cell): cell is HTMLElement => (cell as HTMLElement).style.position !== 'absolute');
  const style = getComputedStyle(grid);
  const tracks = style.gridTemplateColumns.split(' ').filter(Boolean);
  const height = cells[0]?.getBoundingClientRect().height ?? 0;
  // jsdom ya da görünmeyen sayfa: ölçü yok.
  if (!height || !tracks.length) return null;
  const columns = tracks.length;
  const rows = Math.floor((cells.length - 1) / columns);
  // Çok satırın ortalaması: küsuratlı yükseklik yüzlerce satırda birikip kaydırmayı oynatmasın.
  const pitch = rows > 0
    ? (cells[rows * columns]!.getBoundingClientRect().top - cells[0]!.getBoundingClientRect().top) / rows
    : height + (parseFloat(style.rowGap) || 0);
  return {columns, pitch, columnWidth: parseFloat(tracks[0]!), gap: parseFloat(style.columnGap) || 0};
}

export interface GridSlice {
  start: number;
  end: number;
  kept: string[];
  /** Izgaranın kendisi: çizilmeyen satırların yeri. */
  style: CSSProperties | undefined;
  /** Pencerenin dışında tutulan kart kendi yerinde durur. */
  placeOf: (index: number) => CSSProperties;
}

/** `initial`: ilk ölçüme kadar (aynı karede biter) çizilen kart sayısı. */
export function useGridWindow(ref: RefObject<HTMLElement | null>, count: number, initial: number, layoutKey: string): GridSlice {
  const [view, setView] = useState<View | null>(null);
  /** Ekrandaki ve son istenen aralık: satır değişmedikçe çizim istenmez. */
  const drawn = useRef<View | null>(null);
  const wanted = useRef<View | null>(null);
  useLayoutEffect(() => { drawn.current = view; }, [view]);
  useLayoutEffect(() => {
    const grid = ref.current;
    if (!grid) return undefined;
    let metrics = measure(grid);
    const update = () => {
      if (!metrics) return;
      const {columns, pitch, columnWidth} = metrics;
      const top = grid.getBoundingClientRect().top;
      const viewport = window.innerHeight;
      const [first, last] = visibleRows(top, viewport, pitch, Math.ceil(count / columns));
      const old = wanted.current;
      if (old && old.first === first && old.last === last && old.columns === columns && Math.abs(old.pitch - pitch) < 0.01
        && old.columnWidth === columnWidth) return;
      const next = {...metrics, first, last, kept: keptCards(grid)};
      wanted.current = next;
      const now = drawn.current;
      const isCovered = now && now.columns === columns && now.pitch === pitch
        && now.first * pitch <= Math.max(0, -top) && (now.last >= last || now.last * pitch >= viewport - top);
      // Yedek satırlar ekranı doldururken yenileri kareler arasında, parça parça hazırlanır.
      if (isCovered) startTransition(() => setView(next));
      else setView(next);
    };
    update();
    const onScroll = (event: Event) => {
      if (event.target === document || (event.target as Element).contains?.(grid)) update();
    };
    // Yakalama evresi: ızgara hangi kayan alanda (sayfa, pencere) olursa olsun duyulur.
    document.addEventListener('scroll', onScroll, {capture: true, passive: true});
    window.addEventListener('resize', update);
    const resized = new ResizeObserver(() => {
      metrics = measure(grid) ?? metrics;
      update();
    });
    resized.observe(grid);
    return () => {
      document.removeEventListener('scroll', onScroll, {capture: true});
      window.removeEventListener('resize', update);
      resized.disconnect();
    };
  }, [ref, count, layoutKey]);

  if (!view) return {start: 0, end: Math.min(count, initial), kept: [], style: undefined, placeOf: () => ({})};
  const {columns, pitch, columnWidth, gap, kept} = view;
  const rowCount = Math.ceil(count / columns);
  // Liste kısaldıysa (süzgeç) eski aralık bir çizim boyunca dışarıda kalabilir.
  const last = Math.min(view.last, rowCount);
  const first = Math.min(view.first, Math.max(0, last - 1));
  return {
    start: first * columns,
    end: Math.min(count, last * columns),
    kept,
    style: {position: 'relative', paddingBlockStart: first * pitch, paddingBlockEnd: (rowCount - last) * pitch},
    placeOf: index => ({
      position: 'absolute',
      top: Math.floor(index / columns) * pitch,
      insetInlineStart: (index % columns) * (columnWidth + gap),
      width: columnWidth,
    }),
  };
}
