/** @jsxImportSource solid-js */
import {createEffect, createMemo, createResource, createSignal, For, onCleanup, onMount, Show, untrack} from 'solid-js';
import {api, type LiveChannel, type MediaItem} from '../../api';
import {focused, isFocused, popScreen, pushScreen, setFocus, type Dir, type RowSpec} from '../core/focus';
import {Grid, gridRows} from '../core/Grid';
import {Rail} from '../core/Rail';
import {VList} from '../core/VList';
import {createCatalog, fallbackCatalog, shelves, visible} from '../data/catalog';
import {Player, type Playback} from '../Player';
import {Detail} from './Detail';
import './catalog.css';

type Props = {page: string; openNav: () => boolean; exit: () => boolean};
const keys = ['ABCDEFGHIJ', 'KLMNOPQRST', 'UVWXYZÇĞİÖ', '0123456789'].map(s => [...s]).concat([['Ş','Ü','Boşluk','Sil','Temizle']]);
const columns = 6;

export function Catalog(props: Props) {
  const page = props.page;
  const live = page === 'Canlı TV';
  const search = page === 'Arama';
  const rails = page === 'Ana sayfa' || page === 'Listem';
  const [input, type] = createSignal('');
  const [query, submit] = createSignal('');
  createEffect(() => {
    const value = input();
    const timer = setTimeout(() => submit(value), 350);
    onCleanup(() => clearTimeout(timer));
  });
  const [catalog, {refetch}] = createCatalog(page, query);
  const [channels, liveOps] = createResource(() => live, () => api.liveChannels());
  const [group, choose] = createSignal<string>();
  const [detail, open] = createSignal<MediaItem>();
  const [playing, play] = createSignal<Playback>();
  const [revision, refresh] = createSignal(0);
  const groups = createMemo(() => [...new Set((channels.error ? [] : channels() ?? []).map(c => c.group))]);
  const items = createMemo(() => visible(catalog.error
    ? (search || live ? [] : fallbackCatalog()) : catalog() ?? []));
  const lists = createMemo(() => {
    revision();
    return rails ? shelves(items(), page === 'Listem') : [];
  });
  const results = createMemo<(MediaItem | LiveChannel)[]>(() => {
    if (live) return channels.error ? [] : (channels() ?? []).filter(c => c.group === (group() ?? groups()[0]));
    if (search) return input().trim() === query().trim() ? items() : [];
    return rails ? [] : items().filter(i => i.mediaType === (page === 'Filmler' ? 'movie' : 'series'));
  });
  const [active, highlight] = createSignal('');
  const selection = createMemo(() => Math.max(0, lists().findIndex(r => r.id === active())));
  const edge = (dir: Dir) => dir === 'left' && props.openNav();
  const rows = createMemo<RowSpec[]>(() => {
    const specs: RowSpec[] = lists().map(r => ({id:r.id, size:() => r.items.length}));
    if (search) keys.forEach((k,i) => specs.push({id:'key'+i,size:() => k.length}));
    if (groups().length) specs.push({id:'groups',size:() => groups().length});
    specs.push(...gridRows('grid', results().length, columns));
    if (!specs.length || (search && catalog.error)) specs.push({id:'retry',size:() => 1});
    return specs.map(r => ({...r,onEdge:edge}));
  });

  function select(id: string, i: number) {
    if (id === 'retry') {
      if (live) void liveOps.refetch();
      else void refetch();
    } else if (id === 'groups') choose(groups()[i]);
    else if (id.startsWith('key')) {
      const k = keys[Number(id.slice(3))][i];
      type(s => k === 'Sil' ? s.slice(0,-1) : k === 'Temizle' ? '' : s + (k === 'Boşluk' ? ' ' : k));
    } else {
      const item = rails ? lists().find(r => r.id === id)?.items[i] : results()[Number(id.slice(4))*columns+i];
      if (item && 'mediaType' in item) open(item);
      else if (item) play({channel:item});
    }
  }

  onMount(() => pushScreen({id:page, rows, onSelect:select, onBack:props.exit, onFocus:highlight}));
  onCleanup(popScreen);
  createEffect(() => {
    const specs = rows();
    const f = focused();
    if (f.screen !== page) return;
    const row = specs.find(r => r.id === f.row);
    if (!row || f.index >= row.size()) untrack(() => setFocus(row?.id ?? specs[0].id, row ? f.index : 0));
  });

  function card(item: MediaItem | LiveChannel, row: string, index: number) {
    const selected = isFocused(row,index);
    const title = 'title' in item ? item.title : item.name;
    const poster = ('poster' in item ? item.poster : item.logo)?.replace(/\/t\/p\/w\d+\//, '/t/p/w342/');
    return <button class="tv-card" data-focused={selected()} onClick={() => select(row,index)}>
      <Show when={poster}><img src={poster} decoding="async" alt="" onError={e => e.currentTarget.hidden=true}/></Show>
      <strong>{title}</strong>
    </button>;
  }

  const loading = () => catalog.loading || channels.loading;
  const failed = () => catalog.error || channels.error;
  return <section class="catalog" classList={{search}}>
    <h1>{page} {input()}</h1>
    <Show when={search}>
      <For each={keys}>{(line,n) => <section class="key-line">
        <For each={line}>{(key,i) => <button data-focused={isFocused('key'+n(),i())()} onClick={() => select('key'+n(),i())}>{key}</button>}</For>
      </section>}</For>
    </Show>
    <Show when={groups().length}>
      <Rail row="groups" items={groups()} cardWidth={14} gap={1} visibleCount={6} unit="vw">
        {(g,i) => <button aria-pressed={g === (group() ?? groups()[0])} data-focused={isFocused('groups',i)()} onClick={() => choose(g)}>{g || 'Diğer'}</button>}
      </Rail>
    </Show>
    <Show when={failed()}><p role="alert">{items().length ? 'Çevrimdışı · Kayıtlı katalog gösteriliyor.' : 'Veriler alınamadı. İnternet bağlantınızı kontrol edin.'}</p></Show>
    <Show when={loading()}><p>Yükleniyor…</p></Show>
    <Show when={!loading() && !results().length && !lists().length && (!search || query().trim())}>
      <p>{failed() ? '' : page === 'Listem' ? 'Listeniz boş.' : 'İçerik bulunamadı.'}</p>
    </Show>
    <Show when={rows().some(r => r.id === 'retry') && !loading()}>
      <button data-focused={isFocused('retry',0)()} onClick={() => select('retry',0)}>Yenile</button>
    </Show>
    <Show when={rails}>
      <VList items={lists()} index={selection()} rowHeight={46} unit="vh">
        {row => <section><h2>{row.title}</h2>
          <Rail row={row.id} items={row.items} cardWidth={13} gap={1} visibleCount={7} unit="vw">
            {(item,i) => card(item,row.id,i)}
          </Rail>
        </section>}
      </VList>
    </Show>
    <Show when={results().length}>
      <Grid items={results()} columns={columns} rowHeight={search ? 24 : 38} prefix="grid" unit="vh">
        {(item,i) => card(item,'grid'+Math.floor(i/columns),i%columns)}
      </Grid>
    </Show>
    <Show when={detail()} keyed>{item => <Detail item={item} play={play} close={() => {open(); refresh(n=>n+1);}}/>}</Show>
    <Show when={playing()} keyed>{request => <Player request={request} close={() => play()}/>}</Show>
  </section>;
}

