/** @jsxImportSource solid-js */
import {For, createMemo} from 'solid-js';
import {focused, type RowSpec} from './focus';
import {Cell, indices, type Items} from './VList';

export function gridRows(prefix: string, count: number, columns: number): RowSpec[] {
  return indices(0, Math.ceil(count / columns)).map(i => ({
    id: prefix + i,
    size: () => Math.min(columns, count - i * columns),
  }));
}

export function Grid<T>(props: Items<T> & {prefix: string; columns: number; rowHeight: number; visibleRows?: number}) {
  const count = () => Math.ceil(props.items.length / props.columns);
  const first = createMemo<number>(last => {
    const row = focused().row;
    const target = row.startsWith(props.prefix) ? Number(row.slice(props.prefix.length)) : NaN;
    return Math.max(0, Math.min(count() - 1, Number.isInteger(target) ? target : last));
  }, 0);
  const offset = () => Math.max(0, Math.min(first() - Math.floor((props.visibleRows ?? 1) / 2), count() - (props.visibleRows ?? 1)));
  const length = (n: number) => n * props.rowHeight + (props.unit ?? 'rem');
  const start = () => Math.max(0, offset() - 1);
  const end = () => Math.min(count(), offset() + (props.visibleRows ? props.visibleRows + 2 : 5));
  return (
    <section class="tv-viewport" style={{overflow: 'clip', 'overflow-clip-margin': '0.6rem'}}>
    <section class="grid" style={{
      display: 'grid', 'grid-template-columns': `repeat(${props.columns}, minmax(0, 1fr))`,
      'grid-auto-rows': length(1), 'padding-top': length(start()),
      transform: `translate3d(0,${length(-offset())},0)`, 'will-change': 'transform',
    }}>
      <For each={indices(start() * props.columns, Math.min(props.items.length, end() * props.columns))}>
        {i => <article data-past={Math.floor(i / props.columns) < offset()}><Cell items={props.items} index={i} render={props.children}/></article>}
      </For>
    </section>
    </section>
  );
}
