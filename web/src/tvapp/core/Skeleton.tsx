/** @jsxImportSource solid-js */
import {For, Show} from 'solid-js';
import './skeleton.css';

/**
 * Ana sayfanın iskeleti: vitrin, düğmeler ve ilk raf gerçek yerlerinde durur;
 * içerik gelince hiçbir şey kaymaz. `menu`, menü henüz yüklenmemişken onun yerini de tutar.
 */
export function Skeleton(props: {menu?: boolean; plain?: boolean}) {
  return <section class="skeleton" classList={{plain: props.plain}} role="status" aria-label="Yükleniyor">
    <Show when={props.menu}><aside><For each={Array(10)}>{() => <i/>}</For></aside></Show>
    <Show when={!props.plain}>
      <header><i/><i/><i/><i/><footer><i/><i/><i/></footer></header>
    </Show>
    <section><i/><footer><For each={Array(7)}>{() => <i/>}</For></footer></section>
  </section>;
}
