/** @jsxImportSource solid-js */
import {Show} from 'solid-js';
import {categoryArt, type Category} from '../data/categories';
import './poster.css';

export function CategoryTile(props: {category: Category; index: number; focused: boolean}) {
  return <button class="tv-card tv-tile wide" aria-label={props.category.title} data-index={props.index} data-focused={props.focused}>
    <figure>
      <Show when={categoryArt(props.category)}>{url => <img src={url()} alt="" data-ready="true" loading="lazy" decoding="async"/>}</Show>
      <strong>{props.category.title}</strong>
    </figure>
  </button>;
}
