/** @jsxImportSource solid-js */
import {createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, untrack, type Accessor} from 'solid-js';
import type {MediaItem, MediaType} from '../../api';
import {focused, isFocused, setFocus, useScreen, type Dir} from '../core/focus';
import {Grid, gridRows} from '../core/Grid';
import {CategoryTile} from '../core/CategoryTile';
import {Poster} from '../core/Poster';
import {Rail} from '../core/Rail';
import {CATEGORIES, hasCategories, hasType, loadCategoryArt, localTitles, queryOf, readFeed, tmdbTypeOf, type Category} from '../data/categories';
import {feedFor, type LibraryQuery} from '../../library';
import {growingMerge} from '../data/growingMerge';
import {ratingOf, yearOf} from '../../robot';
import {byPopularity, createCatalog, fallbackCatalog, metaVersion, sections, visible} from '../data/catalog';
import {Player, type Playback} from '../Player';
import {Detail} from './Detail';
import './library.css';

const COLUMNS = 6;
const NO_ITEMS: MediaItem[] = [];
export interface Section {
  id: string;
  title: string;
  /** Seçilince okunur: açılmayan süzgeçlerin listesi kurulmaz. */
  items: () => MediaItem[];
  /** Doluysa liste tam katalogla sürer ve aşağı indikçe uzar. */
  feed?: LibraryQuery;
  compare?: (a: MediaItem, b: MediaItem) => number;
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
  const source = createMemo(() => { const query = current()?.feed; return query && feedFor(query); });
  const feed = () => { const f = source(); return f && readFeed(f); };
  // Yalnız `isLoading` değişince liste yeniden birleştirilmesin.
  const remote = createMemo(() => feed()?.items ?? NO_ITEMS);
  const done = createMemo(() => feed()?.isDone ?? true);
  const local = createMemo(() => current()?.items() ?? NO_ITEMS);
  const merge = growingMerge();
  const items = createMemo(() => merge(local(), remote(), current()?.compare, done()));
  const waiting = () => props.loading || (!items().length && !!feed() && !feed()!.isDone && !feed()!.hasFailed);
  const more = () => void source()?.more();
  createEffect(() => { if (source()) untrack(() => { if (!feed()!.items.length) more(); }); });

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
  useScreen({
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
  });
  onCleanup(() => clearTimeout(timer));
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

const SORTED: Record<string, {sort: 'newest' | 'rating'; compare: (a: MediaItem, b: MediaItem) => number}> = {
  new: {sort: 'newest', compare: (a, b) => yearOf(b) - yearOf(a)},
  top: {sort: 'rating', compare: (a, b) => ratingOf(b) - ratingOf(a)},
};

/** Filmler ve Diziler: sıralamalar, ardından bütün kategoriler. */
export function Browse(props: {page: string; openNav: () => boolean; exit: () => boolean}) {
  const type = props.page === 'Filmler' ? 'movie' : 'series';
  const [catalog, {refetch}] = createCatalog(props.page, () => '');
  const all = createMemo(() => visible(catalog() ?? fallbackCatalog()).filter(i => i.mediaType === type));
  const list = createMemo<Section[]>(() => {
    metaVersion();
    if (!all().length) return [];
    const popular = byPopularity(all());
    let groups: ReturnType<typeof localTitles> | undefined;
    const of = (c: Category) => (groups ??= localTitles(popular))(c);
    return [...sections(popular).map((s): Section => ({...s, ...SORTED[s.id], feed: {types: [tmdbTypeOf(type)], sort: SORTED[s.id]?.sort}})),
      ...CATEGORIES.filter(c => hasType(c, type) && (hasCategories() || of(c).length)).map((c): Section => ({id: c.id, title: c.title, items: () => of(c), feed: queryOf(c, type)}))];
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
      ...(hasType(c, 'movie') ? [{id: 'movie', title: 'Filmler', items: () => of('movie'), feed: queryOf(c, 'movie')}] : []),
      ...(hasType(c, 'series') ? [{id: 'series', title: 'Diziler', items: () => of('series'), feed: queryOf(c, 'series')}] : []),
    ];
  });
  return <Library id="category" title={c.title} sections={list} loading={false} overlay back={() => { props.close(); return true; }}/>;
}

/** Kategoriler sayfası: görselli büyük karolar. */
export function Categories(props: {openNav: () => boolean; exit: () => boolean}) {
  const [category, enter] = createSignal<Category>();
  const rows = gridRows('tile', CATEGORIES.length, 4).map(row => ({...row, onEdge: (dir: Dir) => dir === 'left' && props.openNav()}));
  onMount(() => void loadCategoryArt());
  useScreen({
    id: 'Kategoriler', rows: () => rows, onBack: props.exit,
    onSelect: (row, i) => enter(CATEGORIES[Number(row.slice(4)) * 4 + i]),
  });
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
