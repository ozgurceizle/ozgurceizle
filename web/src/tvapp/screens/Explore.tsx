/** @jsxImportSource solid-js */
import {createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, untrack} from 'solid-js';
import {api, type LiveChannel, type MediaItem} from '../../api';
import {getIptvConfig, toSource} from '../../iptvStore';
import {kopruyleCalisir} from '../../kopruModu';
import {rememberSearch, useRecentSearches} from '../../recentSearches';
import {hasVoiceSearch, listenRemoteSearch, listenVoiceSearch, startVoiceSearch} from '../../remoteControl';
import {followSearch, mergeResults} from '../../lateResults';
import {createResource} from '../core/resource';
import {Poster} from '../core/Poster';
import {clickedAt, focused, isFocused, setFocus, useScreen, type Dir, type RowSpec} from '../core/focus';
import {Icon} from '../core/Icon';
import {Grid, gridRows} from '../core/Grid';
import {byPopularity, createCatalog, fallbackCatalog, visible} from '../data/catalog';
import {Player, type Playback} from '../Player';
import {Detail} from './Detail';
import './explore.css';

type Props = {page:string; openNav:()=>boolean; exit:()=>boolean};
const keys = ['ABCÇDE','FGĞHIİ','JKLMNO','ÖPQRSŞ','TUÜVWX','YZ0123','456789'].map(s => [...s]).concat([['Sil','Boşluk','Temizle']]);
const COLUMNS = 4;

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
  /** İşaretçi iki bölmeye de basabilir: önce tıklanan bölmeye geçilir. */
  function click(event: MouseEvent) {
    const at = clickedAt(event);
    if (!at || focused().screen !== props.page) return;
    const has = (list: RowSpec[]) => list.some(row => row.id === at.row && row.size() > at.index);
    if (!has(rows())) {
      if (!has(second() ? left() : right())) return;
      if (!second()) previous = focused();
      change(!second());
    }
    setFocus(at.row, at.index);
    select(at.row, at.index);
  }
  useScreen({id:props.page,rows,onSelect:select,onFocus:highlight,onBack:back});
  createEffect(() => {
    const f = focused();
    if (f.screen !== props.page || rows().some(row => row.id === f.row)) return;
    untrack(() => {
      if (second() && !right().length) back();
      else if (rows().length) setFocus(rows()[0].id,0);
    });
  });
  return {enter,back,click};
}

function Loading() {
  return <section aria-label="Yükleniyor" class="tv-placeholders"><For each={keys}>{() => <i/>}</For></section>;
}

function Retry(props:{message:string}) {
  return <section class="tv-again"><p>{props.message}</p>
    <button data-at="exploreRetry:0" data-focused={isFocused('exploreRetry',0)()}>Tekrar dene</button></section>;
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
  // Yavaş sitelerin sonuçları ilk yanıttan sonra gelir; ekrana burada eklenir.
  const [late, setLate] = createSignal<MediaItem[]>();
  createEffect(() => {
    const first = catalog();
    const value = query();
    setLate(undefined);
    if (!value || !first || catalog.loading || catalog.error) return;
    onCleanup(followSearch(() => api.search(value), fresh => {
      const before = untrack(late) ?? first;
      const next = mergeResults(before, fresh, value, untrack(() => focused().row.startsWith('hit')));
      if (next !== before) setLate(next);
    }));
  });
  const results = createMemo(() => !term() || pending() || catalog.error ? [] : visible(late() ?? catalog() ?? []));
  const voice = hasVoiceSearch();
  const keyboard = [...(voice ? [{id:'voice',size:()=>1}] : []), ...keys.map((line,i) => ({id:'key'+i,size:()=>line.length}))];
  const popular = byPopularity(visible(fallbackCatalog())).slice(0,24);
  const shown = () => term() ? results() : popular;
  // Sesli arama ve telefondaki kumandadan gelen metin.
  const hear = (text:string) => type(text.slice(0,100));
  onMount(() => { onCleanup(listenVoiceSearch(hear)); onCleanup(listenRemoteSearch(hear)); });
  function right() {
    if (!term()) return [{id:'recent',size:()=>Math.min(4,recent().length)}, ...gridRows('hit',popular.length,COLUMNS)].filter(row => row.size());
    return pending() ? [] : results().length ? gridRows('hit',results().length,COLUMNS) : [retry];
  }
  const pane = panes(props,()=>keyboard,right,(row,i) => {
    if (row === retry.id) { void refetch(); return; }
    if (row === 'voice') startVoiceSearch();
    else if (row === 'recent') {
      const value = recent()[i]!;
      pane.back();
      type(value);
    } else if (row.startsWith('hit')) {
      const item = shown()[Number(row.slice(3))*COLUMNS+i];
      if (term()) { rememberSearch(term()); update(useRecentSearches()); }
      open(item);
    } else {
      const key = keys[Number(row.slice(3))][i];
      type(s => key === 'Sil' ? s.slice(0,-1) : key === 'Temizle' ? '' : (s + (key === 'Boşluk' ? ' ' : key)).slice(0,100));
    }
  });
  return <>
    <section class="tv-explore tv-search" onClick={pane.click}>
      <section>
        <h1>Arama</h1>
        <p class="tv-query" dir="rtl"><bdi>{input() || 'Film veya dizi ara'}</bdi></p>
        <Show when={voice}><button class="tv-voice" data-at="voice:0" data-focused={isFocused('voice',0)()}>
          <Icon name="mic"/>Sesle ara</button></Show>
        <section class="tv-keyboard">
          <For each={keys}>{(line,n) => <For each={line}>{(key,i) =>
            <button data-at={'key'+n()+':'+i()} data-focused={isFocused('key'+n(),i())()}>{key}</button>
          }</For>}</For>
        </section>
      </section>
      <section>
        <Show when={!term() && recent().length}>
          <h2>Son aramalar</h2>
          <section class="tv-recents"><For each={recent().slice(0,4)}>{(q,i) =>
            <button data-at={'recent:'+i()} data-focused={isFocused('recent',i())()}>{q}</button>}</For></section>
        </Show>
        <h2>{term() ? 'Sonuçlar' : 'Popüler'}</h2>
        <Show when={pending()}><Loading/></Show>
        <Show when={term() && !pending() && !results().length}>
          <Retry message={catalog.error ? 'Arama yapılamadı.' : 'Sonuç bulunamadı.'}/>
        </Show>
        <Show when={!pending() && shown().length}>
          <Grid items={shown()} prefix="hit" visibleRows={1} columns={COLUMNS} rowHeight={28}>
            {(item,i) => <Poster item={item} index={i} caption at={'hit'+Math.floor(i/COLUMNS)+':'+i%COLUMNS} focused={isFocused('hit'+Math.floor(i/COLUMNS),i%COLUMNS)()}/>}
          </Grid>
        </Show>
      </section>
    </section>
    <Show when={detail()} keyed>{item => <Detail item={item} play={play} open={open} close={() => open()}/>}</Show>
    <Show when={playing()} keyed>{request => <Player request={request} close={() => play()}/>}</Show>
  </>;
}

export async function loadChannels(force:boolean) {
  // Ev köprüsü kişisel listeyi ve yayın rehberini açmaz; köprüyle çalışan TV'de yalnız herkese açık kanallar vardır.
  const config = kopruyleCalisir() ? {...getIptvConfig(),lists:[],showPublic:true,publicEpgUrl:''} : getIptvConfig();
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
    <section class="tv-explore tv-live" onClick={pane.click}>
      <section>
        <h1>Canlı TV</h1>
        <Grid items={groups()} columns={1} rowHeight={4.5} prefix="group" visibleRows={11}>
          {(group,i) => <button class="tv-group" data-at={'group'+i+':0'} aria-pressed={i === index()} data-focused={isFocused('group'+i,0)()}>{group || 'Diğer'}</button>}
        </Grid>
      </section>
      <section>
        <h2>{groups()[index()] || 'Kanallar'} <small>{current().length || ''}</small></h2>
        <Show when={parts.loading}><Loading/></Show>
        <Show when={!parts.loading && !channels().length}><Retry message={parts.error ? 'Kanallar yüklenemedi.' : 'Kanal bulunamadı.'}/></Show>
        <Show when={current().length ? current() : undefined} keyed>{list =>
          <Grid items={list} columns={1} rowHeight={7} prefix="channel" visibleRows={7}>
            {(channel,i) => <button class="tv-channel" data-at={'channel'+i+':0'} data-focused={isFocused('channel'+i,0)()}>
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
