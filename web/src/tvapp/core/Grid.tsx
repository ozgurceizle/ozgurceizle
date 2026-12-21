/** @jsxImportSource solid-js */
import {For, createMemo} from 'solid-js';
import {focused, type RowSpec} from './focus';
import {indices, type Items} from './VList';

export function gridRows(prefix: string, count: number, columns: number): RowSpec[] {
  return indices(0, Math.ceil(count / columns)).map(i => ({
    id: prefix + i,
    size: () => Math.min(columns, count - i * columns),
  }));
}

export function Grid<T>(props: Items<T> & {prefix: string; columns: number; rowHeight: number}) {
  const count = () => Math.ceil(props.items.length / props.columns);
  const first = createMemo<number>(last => {
    const row = focused().row;
    const target = row.startsWith(props.prefix) ? Number(row.slice(props.prefix.length)) : NaN;
    return Math.max(0, Math.min(count() - 1, Number.isInteger(target) ? target : last));
  }, 0);
  const length = (n: number) => n * props.rowHeight + (props.unit ?? 'rem');
  const start = () => Math.max(0, first() - 1);
  const end = () => Math.min(count(), first() + 5);
  return (
    <section class="tv-viewport" style={{overflow: 'clip', 'overflow-clip-margin': '0.6rem'}}>
    <section class="grid" style={{
      display: 'grid', 'grid-template-columns': `repeat(${props.columns}, minmax(0, 1fr))`,
      'grid-auto-rows': length(1), 'padding-top': length(start()),
      transform: `translate3d(0,${length(-first())},0)`, 'will-change': 'transform',
    }}>
      <For each={indices(start() * props.columns, Math.min(props.items.length, end() * props.columns))}>
        {i => <article>{i < props.items.length && props.children(props.items[i], i)}</article>}
      </For>
    </section>
    </section>
  );
}