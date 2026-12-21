/** @jsxImportSource solid-js */
import {For, createMemo, type JSX} from 'solid-js';

export type Unit = 'rem' | 'vh' | 'vw' | 'px';

export interface Items<T> {
  items: readonly T[];
  unit?: Unit;
  children: (item: T, index: number) => JSX.Element;
}

export function indices(start: number, end: number) {
  return Array.from({length: end - start}, (_, i) => i + start);
}

// Padding reserves the exact height of the two unmounted ranges.
export function VList<T>(props: Items<T> & {index: number; rowHeight: number}) {
  const active = createMemo(() => Math.max(0, Math.min(props.items.length - 1, props.index)));
  const start = () => Math.max(0, active() - 1);
  const end = () => Math.min(props.items.length, active() + 2);
  const length = (n: number) => n * props.rowHeight + (props.unit ?? 'rem');
  return (
    <section class="tv-viewport" style={{overflow: 'clip', 'overflow-clip-margin': '0.6rem'}}>
    <section class="vlist" style={{
      'padding-top': length(start()), 'padding-bottom': length(props.items.length - end()),
      transform: `translate3d(0,${length(-active())},0)`, 'will-change': 'transform',
    }}>
      <For each={indices(start(), end())}>{i =>
        <section style={{height: length(1)}}>{i < props.items.length && props.children(props.items[i], i)}</section>
      }</For>
    </section>
    </section>
  );
}