/** @jsxImportSource solid-js */
import {createEffect, createMemo, createResource, createSignal, For, onCleanup, onMount, Show, untrack} from 'solid-js';
import {api, type LiveChannel, type MediaItem} from '../../api';
import {getIptvConfig, toSource} from '../../iptvStore';
import {rememberSearch, useRecentSearches} from '../../recentSearches';
import {focused, isFocused, popScreen, pushScreen, setFocus, type Dir, type RowSpec} from '../core/focus';
import {Grid, gridRows} from '../core/Grid';
import {createCatalog, visible} from '../data/catalog';
import {Player, type Playback} from '../Player';
import {Detail} from './Detail';
import './explore.css';

type Props = {page:string; openNav:()=>boolean; exit:()=>boolean};
const keys = ['ABCÇDE','FGĞHIİ','JKLMNO','ÖPQRSŞ','TUÜVWX','YZ0123','456789'].map(s => [...s]).concat([['Sil','Boşluk','Temizle']]);

// Only the active pane contributes rows so vertical navigation never leaks across panes.
function panes(props: Props, left: () => RowSpec[], right: () => RowSpec[],
  select: (id:string, index:number) => void, highlight?: (id:string) => void) {
  const [second, change] = createSignal(false);
  let previous = {row:'', index:0};
  function back() {
    if (!second()) return props.exit();
    change(false);
    setFocus(previous.row, previous.index);
    return true;
  }
  function enter() {
    const first = right()[0];
    if (!first) return false;
    previous = focused();
    change(true);
    setFocus(first.id, 0);
    return true;
  }
  function edge(dir:Dir) {
    if (dir === 'left') return second() ? back() : props.openNav();
    return dir === 'right' && !second() && enter();
  }
  const rows = createMemo(() => (second() ? right() : left()).map(row => ({...row,onEdge:edge})));
  onMount(() => pushScreen({id:props.page,rows,onSelect:select,onFocus:highlight,onBack:back}));
  onCleanup(popScreen);
  createEffect(() => {
    const f = focused();
    if (f.screen !== props.page || rows().some(row => row.id === f.row)) return;
    untrack(() => {
      if (second() && !right().length) back();
      else if (rows().length) setFocus(rows()[0].id,0);
    });
  });
  return {enter,back};
}

function Loading() {
  return <section aria-label="Yükleniyor" class="tv-placeholders"><For each={keys}>{() => <i/>}</For></section>;
}

function Retry(props:{message:string}) {
  return <section class="tv-again"><strong>↻</strong><p>{props.message}</p>
    <button data-focused={isFocused('exploreRetry',0)()}>Tekrar dene</button></section>;
}
const retry = {id:'exploreRetry',size:()=>1};

function Search(props: Props) {
  const [input, type] = createSignal('');
  const [query, submit] = createSignal('');
  const [recent, update] = createSignal(useRecentSearches());
  const [detail, open] = createSignal<MediaItem>();
  const [playing, play] = createSignal<Playback>();
  const term = () => input().trim();
  createEffect(() => {
    const value = term();
    const timer = setTimeout(() => submit(value), 300);
    onCleanup(() => clearTimeout(timer));
  });
  const [catalog, {refetch}] = createCatalog('Arama',query);
  const pending = () => !!term() && (term() !== query() || catalog.loading);
  const results = createMemo(() => !term() || pending() || catalog.error ? [] : visible(catalog() ?? []));
  const keyboard = keys.map((line,i) => ({id:'key'+i,size:()=>line.length}));
  const suggestions = () => !term() && recent().length > 0;
  function right() {
    if (!term()) return gridRows('recent',recent().length,1);
    return pending() ? [] : results().length ? gridRows('hit',results().length,4) : [retry];
  }
  const pane = panes(props,()=>keyboard,right,(row,i) => {
    if (row === retry.id) { void refetch(); return; }
    if (row.startsWith('recent')) {
      const value = recent()[Number(row.slice(6))];
      pane.back();
      type(value);
    } else if (row.startsWith('hit')) {
      rememberSearch(term());
      update(useRecentSearches());
      open(results()[Number(row.slice(3))*4+i]);
    } else {
      const key = keys[Number(row.slice(3))][i];
      type(s => key === 'Sil' ? s.slice(0,-1) : key === 'Temizle' ? '' : (s + (key === 'Boşluk' ? ' ' : key)).slice(0,100));
    }
  });
  return <>
    <section class="tv-explore tv-search">
      <section>
        <h1>Arama</h1>
        <p class="tv-query" dir="rtl"><bdi>{input() || 'Film veya dizi ara'}</bdi></p>
        <section class="tv-keyboard">
          <For each={keys}>{(line,n) => <For each={line}>{(key,i) =>
            <button data-focused={isFocused('key'+n(),i())()}>{key}</button>
          }</For>}</For>
        </section>
      </section>
      <section>
        <h2>{term() ? 'Arama sonuçları' : 'Son aramalar'}</h2>
        <Show when={suggestions()}><For each={recent()}>{(q,i) =>
          <button class="tv-recent" data-focused={isFocused('recent'+i(),0)()}>↶　{q}</button>
        }</For></Show>
        <Show when={!term() && !suggestions()}><p>Henüz arama yapmadınız.</p></Show>
        <Show when={pending()}><Loading/></Show>
        <Show when={term() && !pending() && !results().length}>
          <Retry message={catalog.error ? 'Arama yapılamadı.' : 'Sonuç bulunamadı.'}/>
        </Show>
        <Show when={results().length}>
          <Grid items={results()} prefix="hit" visibleRows={2} columns={4} rowHeight={25}>
            {(item,i) => <button class="tv-hit" classList={{typographic: !item.poster}} data-focused={isFocused('hit'+Math.floor(i/4),i%4)()}>
              <Show when={item.poster}><img alt="" loading="lazy" decoding="async" src={item.poster?.replace(/\/t\/p\/(w\d+|original)\//,'/t/p/w342/')}/></Show>
              <Show when={!item.poster}><small>{item.mediaType === 'movie' ? 'FİLM' : 'DİZİ'}</small></Show>
              <strong>{item.title}</strong>
            </button>}
          </Grid>
        </Show>
      </section>
    </section>
    <Show when={detail()} keyed>{item => <Detail item={item} play={play} close={() => open()}/>}</Show>
    <Show when={playing()} keyed>{request => <Player request={request} close={() => play()}/>}</Show>
  </>;
}

export async function loadChannels(force:boolean) {
  const config = getIptvConfig();
  const sources = config.lists.map(async list => {
    const data = await api.iptvLoad(toSource(list),force);
    return {channels:data.channels.map(channel => ({...channel,id:list.id+':'+channel.id,source:list.id} as LiveChannel)),
      guide:list.epgUrl.trim() || data.epgUrl};
  });
  if (config.showPublic) sources.push(api.liveChannels(force).then(channels => ({channels,guide:config.publicEpgUrl})));
  const loaded = await Promise.allSettled(sources);
  const parts = loaded.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
  if (sources.length && !parts.length) throw new Error('Kanallar yüklenemedi.');
  return parts.map(part => ({...part,channels:part.channels.filter(c => !config.hiddenGroups.includes(c.group))}));
}

function Live(props:Props) {
  const [playing,play] = createSignal<Playback>();
  const [parts,{refetch}] = createResource<Awaited<ReturnType<typeof loadChannels>>>((_,info) => loadChannels(!!info.refetching));
  const [guide] = createResource(() => !parts.error && parts(),async sources => {
    const entries = await Promise.all(sources.filter(p => p.guide).map(p =>
      api.iptvEpg(p.guide,p.channels.map(c => ({id:c.id,tvgId:c.tvgId,names:[c.tvgName,c.name].filter(Boolean)}))).catch(() => ({}))));
    return Object.assign({},...entries) as Record<string,import('../../api').Programme[]>;
  });
  const [time,tick] = createSignal(Date.now()/1000);
  const clock = setInterval(() => tick(Date.now()/1000),30000);
  onCleanup(() => clearInterval(clock));
  const programme = (id:string) => guide()?.[id]?.find(p => p.start <= time() && p.stop > time())?.title;
  const channels = createMemo(() => parts.error ? [] : parts()?.flatMap(p => p.channels) ?? []);
  const groups = createMemo(() => channels().length ? ['Tüm kanallar',...new Set(channels().map(c => c.group))] : []);
  const [index,choose] = createSignal(0);
  const current = createMemo(() => index() === 0 ? channels() : channels().filter(c => c.group === groups()[index()]));
  const pane = panes(props,
    () => groups().length ? gridRows('group',groups().length,1) : parts.loading ? [] : [retry],
    () => gridRows('channel',current().length,1),
    row => {
      if (row === retry.id) void refetch();
      else if (row.startsWith('group')) pane.enter();
      else play({channel:current()[Number(row.slice(7))]});
    },row => { if (row.startsWith('group')) choose(Number(row.slice(5))); });
  return <>
    <section class="tv-explore tv-live">
      <section>
        <h1>Canlı TV</h1>
        <Grid items={groups()} columns={1} rowHeight={4.5} prefix="group" visibleRows={11}>
          {(group,i) => <button class="tv-group" aria-pressed={i === index()} data-focused={isFocused('group'+i,0)()}>{group || 'Diğer'}</button>}
        </Grid>
      </section>
      <section>
        <h2>{groups()[index()] || 'Kanallar'} <small>{current().length || ''}</small></h2>
        <Show when={parts.loading}><Loading/></Show>
        <Show when={!parts.loading && !channels().length}><Retry message={parts.error ? 'Kanallar yüklenemedi.' : 'Kanal bulunamadı.'}/></Show>
        <Show when={current().length ? current() : undefined} keyed>{list =>
          <Grid items={list} columns={1} rowHeight={7} prefix="channel" visibleRows={7}>
            {(channel,i) => <button class="tv-channel" data-focused={isFocused('channel'+i,0)()}>
              <small>{channel.chno ?? i+1}</small>
              <figure><Show when={channel.logo} fallback={channel.name.split(/\s+/).map(s => s[0]).join('').slice(0,3).toLocaleUpperCase('tr')}><img src={channel.logo} decoding="async" loading="lazy" alt=""/></Show></figure>
              <strong>{channel.name}<Show when={programme(channel.id)}>{title => <small>Şimdi · {title()}</small>}</Show></strong>
              <small>{channel.quality}</small>
            </button>}
          </Grid>}
        </Show>
      </section>
    </section>
    <Show when={playing()} keyed>{request => <Player request={request} close={() => play()}/>}</Show>
  </>;
}

export function Explore(props:Props) {
  return props.page === 'Arama' ? <Search {...props}/> : <Live {...props}/>;
}
