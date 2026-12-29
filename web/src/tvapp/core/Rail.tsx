/** @jsxImportSource solid-js */
import {For, createMemo} from 'solid-js';
import {focused} from './focus';
import {Cell, indices, type Items} from './VList';

interface RailProps<T> extends Items<T> {
  row: string;
  cardWidth: number;
  gap: number;
  visibleCount: number;
}

export function Rail<T>(props: RailProps<T>) {
  const active = createMemo<number>(last => Math.max(0, Math.min(props.items.length - 1,
    focused().row === props.row ? focused().index : last)), 0);
  const offset = (i: number) => i * (props.cardWidth + props.gap) + (props.unit ?? 'rem');
  const left = () => Math.min(active(), Math.max(0, props.items.length - props.visibleCount));
  const start = () => Math.max(0, left() - 3);
  const end = () => Math.min(props.items.length, left() + props.visibleCount + 4);
  return (
    <section class="tv-viewport" style={{overflow: 'clip', 'overflow-clip-margin': '0.6rem'}}>
    <section class="rail" style={{
      display: 'flex', gap: props.gap + (props.unit ?? 'rem'), 'padding-left': offset(start()),
      transform: `translate3d(${offset(-left())},0,0)`, 'will-change': 'transform',
    }}>
      <For each={indices(start(), end())}>{i =>
        <article data-past={i < left()} style={{flex: '0 0 ' + props.cardWidth + (props.unit ?? 'rem')}}>
          <Cell items={props.items} index={i} render={props.children}/>
        </article>
      }</For>
    </section>
    </section>
  );
}