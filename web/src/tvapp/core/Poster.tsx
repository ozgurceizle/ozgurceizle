/** @jsxImportSource solid-js */
import {createMemo, createSignal, Show, type JSX} from 'solid-js';
import type {MediaItem} from '../../api';
import {resolveArtwork} from '../../artwork';
import {hurried} from './focus';
import {createResource} from './resource';
import './poster.css';

/** Bu oturumda açılmış görseller: rafta geri dönünce yeniden belirme oynatılmaz. */
const shown = new Set<string>();

export const posterOf = (item: MediaItem) => item.poster?.replace(/\/t\/p\/(w\d+|original)\//, '/t/p/w342/');

/**
 * Kart görseli. Sitenin afişi yoksa ya da açılmazsa TMDB'dekine düşer; o da
 * yoksa içeriğin adı kart yüzünü doldurur. `wide` yatay sahne görseli ister.
 */
export function Poster(props: {item: MediaItem; focused: boolean; index: number; wide?: boolean; at?: string; children?: JSX.Element; caption?: boolean}) {
  const [broken, breakUrl] = createSignal<readonly string[]>([]);
  const own = () => posterOf(props.item);
  const usable = (url: string | null | undefined) => url && !broken().includes(url) ? url : undefined;
  // Hızla geçilen kart görsel de TMDB araması da istemez: kuyruk görünen kartlara kalır.
  const settled = createMemo<boolean>(before => before || !hurried(), false);
  const [art] = createResource(() => settled() && (props.wide || !usable(own())) && props.item,
    item => resolveArtwork(item, props.wide ? 'card' : 'small').catch(() => null));
  const src = () => {
    const url = props.wide
      ? usable(art()?.backdrop) ?? (art.loading ? undefined : usable(own()) ?? usable(art()?.poster))
      : usable(own()) ?? usable(art()?.poster);
    return url && (settled() || shown.has(url)) ? url : undefined;
  };
  return <button class="tv-card" classList={{wide: props.wide}} aria-label={props.item.title}
    data-index={props.index} data-at={props.at} data-focused={props.focused}>
    <figure data-morph="">
      <Show when={src()} fallback={<Show when={settled() && !art.loading}><strong>{props.item.title}</strong></Show>}>
        {url => <img src={url()} alt="" loading="lazy" decoding="async" data-ready={shown.has(url())}
          onLoad={e => { shown.add(url()); e.currentTarget.dataset.ready = 'true'; }}
          onError={() => breakUrl(old => [...old, url()])}/>}
      </Show>
      {props.children}
    </figure>
    <Show when={props.caption}><small>{props.item.title}</small></Show>
  </button>;
}
