/** @jsxImportSource solid-js */
import {For, createMemo, untrack, type JSX} from 'solid-js';

export type Unit = 'rem' | 'vh' | 'vw' | 'px';

export interface Items<T> {
  items: readonly T[];
  unit?: Unit;
  children: (item: T, index: number) => JSX.Element;
}

export function indices(start: number, end: number) {
  return Array.from({length: end - start}, (_, i) => i + start);
}

/**
 * Listenin bir gözü. Liste yenilense bile gözdeki öğe aynı nesneyse kart yeniden
 * kurulmaz; arka planda bilgi geldikçe ekranın baştan çizilip takılmasını önler.
 */
export function Cell<T>(props: {items: readonly T[]; index: number; render: (item: T, index: number) => JSX.Element}) {
  const item = createMemo(() => props.items[props.index]);
  const view = createMemo(() => {
    const value = item();
    return value === undefined ? null : untrack(() => props.render(value, props.index));
  });
  return <>{view()}</>;
}

/** Ekranı dolduracak kadar satır, artı bir yedek; satırlar farklı yükseklikte olabilir. */
const VIEW = 62;

// Padding reserves the exact height of the unmounted ranges.
export function VList<T>(props: Items<T> & {index: number; rowHeight: (item: T) => number}) {
  const active = createMemo(() => Math.max(0, Math.min(props.items.length - 1, props.index)));
  const tops = createMemo(() => {
    const out = [0];
    for (const item of props.items) out.push(out.at(-1)! + props.rowHeight(item));
    return out;
  });
  const start = () => Math.max(0, active() - 1);
  const end = createMemo(() => {
    let last = active() + 1;
    while (last < props.items.length && tops()[last]! - tops()[active()]! < VIEW) last++;
    return Math.min(props.items.length, last + 1);
  });
  const length = (n: number) => n + (props.unit ?? 'rem');
  return (
    <section class="tv-viewport">
    <section class="vlist" style={{
      'padding-top': length(tops()[start()]!), 'padding-bottom': length(tops().at(-1)! - tops()[end()]!),
      transform: `translate3d(0,${length(-tops()[active()]!)},0)`, 'will-change': 'transform',
    }}>
      <For each={indices(start(), end())}>{i =>
        <section class="shelf" data-past={i < active()} style={{height: length(tops()[i + 1]! - tops()[i]!)}}>
          <Cell items={props.items} index={i} render={props.children}/>
        </section>
      }</For>
    </section>
    </section>
  );
}
