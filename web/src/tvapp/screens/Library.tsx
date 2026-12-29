/** @jsxImportSource solid-js */
import {createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, untrack, type Accessor} from 'solid-js';
import type {MediaItem, MediaType} from '../../api';
import {focused, isFocused, popScreen, pushScreen, setFocus, type Dir} from '../core/focus';
import {Grid, gridRows} from '../core/Grid';
import {CategoryTile} from '../core/CategoryTile';
import {Poster} from '../core/Poster';
import {Rail} from '../core/Rail';
import {CATEGORIES, POPULAR, loadCategoryArt, localTitles, mergeTitles, moreOf, readFeed, type Category} from '../data/categories';
import {byPopularity, createCatalog, fallbackCatalog, metaVersion, sections, visible} from '../data/catalog';
import {Player, type Playback} from '../Player';
import {Detail} from './Detail';
import './library.css';

const COLUMNS = 6;
const NO_ITEMS: MediaItem[] = [];
export interface Section {
  id: string;
  title: string;
  items: MediaItem[];
  /** Doluysa liste TMDB'deki kategoriyle sürer ve aşağı indikçe uzar. */
  feed?: [Category, MediaType];
}

/** Üstte süzgeç şeridi, altta aşağı indikçe uzayan afiş ızgarası. */
export function Library(props: {
  id: string; title: string; sections: Accessor<Section[]>; loading: boolean; failed?: boolean; retry?: () => void;
  edge?: () => boolean; back: () => boolean; overlay?: boolean;
}) {
  const [detail, open] = createSignal<MediaItem>();
  const [playing, play] = createSignal<Playback>();
  const [chosen, choose] = createSignal('');
  const current = createMemo(() => props.sections().find(s => s.id === chosen()) ?? props.sections()[0]);
  const chosenIndex = () => Math.max(0, props.sections().findIndex(s => s.id === current()?.id));
  const feed = () => { const f = current()?.feed; return f && readFeed(...f); };
  const items = createMemo(() => mergeTitles(current()?.items ?? NO_ITEMS, feed()?.items ?? NO_ITEMS));
  const waiting = () => props.loading || (!items().length && !!feed() && !feed()!.done);
  const more = () => { const f = current()?.feed; if (f) void moreOf(...f); };
  createEffect(() => { if (current()?.feed) untrack(() => { if (!feed()!.page) more(); }); });

  const onEdge = (dir: Dir) => dir === 'left' && !!props.edge?.();
  const filter = {id: 'filter', size: () => props.sections().length, onEdge};
  const rows = createMemo(() => [
    ...(props.sections().length ? [filter] : []),
    ...gridRows('title', items().length, COLUMNS).map(row => ({...row, onEdge})),
    ...(!props.sections().length || (!items().length && !waiting()) ? [{id: 'retry', size: () => 1, onEdge}] : []),
  ]);
  let timer: number;
  function select(row: string, i: number) {
    if (row === 'retry') { if (props.sections().length) more(); else props.retry?.(); }
    else if (row === 'filter') { clearTimeout(timer); choose(props.sections()[i]!.id); if (items().length) setFocus('title0', 0); }
    else open(items()[Number(row.slice(5)) * COLUMNS + i]);
  }
  onMount(() => pushScreen({
    id: props.id, rows, onSelect: select,
    onFocus(row, i) {
      clearTimeout(timer);
      // Şeritte hızla geçilen her tür için ızgara kurulmasın.
      if (row === 'filter') timer = window.setTimeout(() => choose(props.sections()[i]?.id ?? ''), 260);
      else if (row.startsWith('title') && (Number(row.slice(5)) + 4) * COLUMNS >= items().length) more();
    },
    onBack() {
      if (!focused().row.startsWith('title')) return props.back();
      setFocus('filter', chosenIndex());
      return true;
    },
  }));
  onCleanup(() => { clearTimeout(timer); popScreen(); });
  // Katalog gelince ya da liste kısalınca odak var olan bir satıra taşınır.
  createEffect(() => {
    const f = focused();
    if (f.screen !== props.id) return;
    const row = rows().find(r => r.id === f.row);
    if (!row || f.index >= row.size()) untrack(() => setFocus(row?.id ?? rows()[0]!.id, row ? f.index : 0));
  });
  const inGrid = () => focused().screen === props.id ? focused().row.startsWith('title') && focused().row !== 'title0' : undefined;
  const lifted = createMemo<boolean>(last => inGrid() ?? last, false);
  function activate(event: MouseEvent) {
    const button = event.target instanceof Element && event.target.closest<HTMLElement>('button[data-index]');
    if (!button || focused().screen !== props.id) return;
    const index = Number(button.dataset.index);
    if (button.closest('.library-filters')) select('filter', index);
    else { setFocus('title' + Math.floor(index / COLUMNS), index % COLUMNS); open(items()[index]); }
  }
  return <section class="library" classList={{overlay: props.overlay, lifted: lifted()}} onClick={activate}>
    <section class="library-page">
      <h1>{props.title}</h1>
      <Show when={props.sections().length}>
        <section class="library-filters">
          <Rail row="filter" items={props.sections()} cardWidth={12.5} gap={.75} visibleCount={7}>
            {(s, i) => <button data-index={i} data-focused={isFocused('filter', i)()} aria-pressed={s.id === current()?.id}>{s.title}</button>}
          </Rail>
        </section>
      </Show>
      <Show when={items().length} fallback={<Show when={!waiting()} fallback={
        <section class="library-wait" aria-label="Yükleniyor"><For each={Array(12)}>{() => <i/>}</For></section>}>
        <section class="library-empty"><h2>{props.failed ? 'Katalog yüklenemedi' : 'Burada henüz içerik yok'}</h2>
          <p>Bağlantını ve Ayarlar’daki kaynakları kontrol et.</p>
          <button data-focused={isFocused('retry', 0)()} onClick={() => select('retry', 0)}>Yeniden dene</button></section>
      </Show>}>
        <Show when={current()?.id} keyed>{_id =>
          <Grid items={items()} columns={COLUMNS} rowHeight={31.25} prefix="title" visibleRows={1}>
            {(item, i) => <Poster item={item} index={i} caption focused={isFocused('title' + Math.floor(i / COLUMNS), i % COLUMNS)()}/>}
          </Grid>}
        </Show>
      </Show>
    </section>
    <Show when={detail()} keyed>{item => <Detail item={item} play={play} open={open} close={() => open()}/>}</Show>
    <Show when={playing()} keyed>{request => <Player request={request} close={() => play()}/>}</Show>
  </section>;
}

/** Filmler ve Diziler: sıralamalar, ardından bütün kategoriler. */
export function Browse(props: {page: string; openNav: () => boolean; exit: () => boolean}) {
  const type = props.page === 'Filmler' ? 'movie' : 'series';
  const [catalog, {refetch}] = createCatalog(props.page, () => '');
  const all = createMemo(() => visible(catalog() ?? fallbackCatalog()).filter(i => i.mediaType === type));
  const list = createMemo<Section[]>(() => {
    metaVersion();
    if (!all().length) return [];
    const of = localTitles(byPopularity(all()));
    return [...sections(all()).map((s): Section => s.id === 'popular' ? {...s, feed: [POPULAR, type]} : s), ...CATEGORIES.filter(c => c[type === 'movie' ? 'movie' : 'tv'] !== undefined)
      .map((c): Section => ({id: c.id, title: c.title, items: of(c), feed: [c, type]}))];
  });
  return <Library id={props.page} title={props.page} sections={list} loading={catalog.loading} failed={!!catalog.error} retry={refetch}
    edge={props.openNav} back={props.exit}/>;
}

/** Tek kategori: filmleri ve dizileri ayrı sekmede. Ana sayfanın ya da Kategoriler'in üstünde açılır. */
export function CategoryPage(props: {category: Category; close: () => void}) {
  const c = props.category;
  const popular = byPopularity(visible(fallbackCatalog()));
  const list = createMemo<Section[]>(() => {
    metaVersion();
    const local = localTitles(popular)(c);
    const of = (type: MediaType) => local.filter(i => i.mediaType === type);
    return [
      ...(c.movie !== undefined ? [{id: 'movie', title: 'Filmler', items: of('movie'), feed: [c, 'movie'] as [Category, MediaType]}] : []),
      ...(c.tv !== undefined ? [{id: 'series', title: 'Diziler', items: of('series'), feed: [c, 'series'] as [Category, MediaType]}] : []),
    ];
  });
  return <Library id="category" title={c.title} sections={list} loading={false} overlay back={() => { props.close(); return true; }}/>;
}

/** Kategoriler sayfası: görselli büyük karolar. */
export function Categories(props: {openNav: () => boolean; exit: () => boolean}) {
  const [category, enter] = createSignal<Category>();
  const rows = gridRows('tile', CATEGORIES.length, 4).map(row => ({...row, onEdge: (dir: Dir) => dir === 'left' && props.openNav()}));
  onMount(() => {
    void loadCategoryArt();
    pushScreen({
      id: 'Kategoriler', rows: () => rows, onBack: props.exit,
      onSelect: (row, i) => enter(CATEGORIES[Number(row.slice(4)) * 4 + i]),
    });
  });
  onCleanup(popScreen);
  return <section class="library" onClick={event => {
    const button = event.target instanceof Element && event.target.closest<HTMLElement>('.tv-tile');
    if (button && !category()) enter(CATEGORIES[Number(button.dataset.index)]);
  }}>
    <section class="library-page tiles">
      <h1>Kategoriler</h1>
      <Grid items={CATEGORIES} columns={4} rowHeight={16.75} prefix="tile" visibleRows={3}>
        {(c, i) => <CategoryTile category={c} index={i} focused={isFocused('tile' + Math.floor(i / 4), i % 4)()}/>}
      </Grid>
    </section>
    <Show when={category()} keyed>{c => <CategoryPage category={c} close={() => enter()}/>}</Show>
  </section>;
}
