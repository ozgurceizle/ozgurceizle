/** @jsxImportSource solid-js */
import {createEffect, createMemo, createResource, createSignal, For, onCleanup, onMount, Show, untrack} from 'solid-js';
import {api, type MediaItem} from '../../api';
import {resolveTmdbRef, tmdbImage} from '../../artwork';
import {fetchDetails} from '../../tmdbData';
import {continueEpisode, historyEntryFor, progressRatio, remainingLabel} from '../../history';
import {useListIdsFor, toggleInList, WATCH_LATER_ID} from '../../lists';
import {metaOf} from '../../meta';
import {focused, isFocused, popScreen, pushScreen, setFocus, type Dir} from '../core/focus';
import {Rail} from '../core/Rail';
import {VList} from '../core/VList';
import {createCatalog, fallbackCatalog, shelves, visible} from '../data/catalog';
import {Player, type Playback} from '../Player';
import {Detail} from './Detail';
import {Explore, loadChannels} from './Explore';
import './catalog.css';

type Props = {page: string; openNav: () => boolean; exit: () => boolean};
const poster = (item:MediaItem) => item.poster?.replace(/\/t\/p\/(w\d+|original)\//,'/t/p/w342/');

function Billboard(props:{item:MediaItem; compact:boolean; saved:boolean; busy:boolean}) {
  const [info] = createResource(() => props.item, async item => {
    const ref = await resolveTmdbRef(item);
    return {item, data: ref ? await fetchDetails(ref) : null};
  });
  const details = () => !info.error && info()?.item === props.item ? info()?.data : null;
  const meta = () => metaOf(props.item);
  const series = () => props.item.mediaType === 'series';
  const facts = () => {
    const data = details();
    const minutes = data?.runtime || meta()?.durationMin;
    const seasons = data?.numberOfSeasons || new Set(props.item.episodes.map(e => e.season)).size;
    return [props.item.year, ...(data?.genres.map(g=>g.name) ?? meta()?.genres ?? []).slice(0,2),
      series() && seasons ? seasons+' sezon' : minutes ? minutes+' dk' : '', props.item.rating && '★ '+props.item.rating].filter(Boolean).join('   ·   ');
  };
  const [front, reveal] = createSignal(0);
  const [pictures, replace] = createSignal(['','']);
  createEffect(() => {
    const src = tmdbImage(details()?.backdropPath,'w1280') || (info.loading ? '' : poster(props.item));
    if (!src) {
      if (!info.loading) replace(['','']);
      return;
    }
    const i = untrack(front);
    if (untrack(pictures)[i] !== src) replace(old=>i ? [src,old[1]] : [old[0],src]);
  });
  return <header class="billboard">
    <For each={[0,1]}>{i=><img src={pictures()[i] || undefined} alt="" decoding="async"
      style={{opacity:front()===i && pictures()[i] ? 1 : 0}}
      onLoad={()=>reveal(i)} onError={e=>{
        const fallback = poster(props.item);
        if (fallback && e.currentTarget.getAttribute('src') !== fallback) e.currentTarget.src = fallback;
        else replace(['','']);
      }}/>}</For>
    <section>
      <strong>{series() ? 'DİZİ' : 'FİLM'}</strong>
      <h1>{props.item.title}</h1>
      <p>{facts()}</p>
      <article>{details()?.overview || props.item.description || meta()?.description}</article>
      <Show when={!props.compact}>
        <footer>
          <button data-focused={isFocused('hero',0)()}>{props.busy ? 'Açılıyor…' : '▶　Oynat'}</button>
          <button data-focused={isFocused('hero',1)()}>ⓘ　Detay</button>
          <button data-focused={isFocused('hero',2)()}>{props.saved ? '✓' : '＋'}　Listem</button>
        </footer>
      </Show>
    </section>
  </header>;
}

export function Catalog(props: Props) {
  const page = props.page;
  if (page === 'Arama' || page === 'Canlı TV') return <Explore {...props}/>;
  const [catalog, {refetch}] = createCatalog(page, ()=>'');
  const [detail, open] = createSignal<MediaItem>();
  const [playing, play] = createSignal<Playback>();
  const [busy, wait] = createSignal(false);
  const [revision, refresh] = createSignal(0);
  const update = () => refresh(n=>n+1);
  const items = createMemo(() => visible(catalog.error ? fallbackCatalog() : catalog() ?? []));
  const media = createMemo(() => {
    revision();
    if (page === 'Filmler' || page === 'Diziler') {
      const all = items().filter(i=>i.mediaType === (page==='Filmler'?'movie':'series'));
      return Array.from({length:Math.ceil(all.length/16)},(_,i)=>({
        id:'all'+i, title:page, items:all.slice(i*16,i*16+16),
      }));
    }
    return shelves(items(),page==='Listem');
  });
  // Defer IPTV parsing until the viewer browses beyond the first two shelves.
  const [browse, requestChannels] = createSignal(false);
  const [channels] = createResource(browse, async () =>
    (await loadChannels(false)).flatMap(p=>p.channels).slice(0,20));
  const lists = createMemo(() => {
    const live = channels.error ? [] : channels();
    return live?.length ? [...media(), {id:'channels',title:'Canlı TV',items:live,live:true}] : media();
  });
  const [channelIndex, tune] = createSignal(0);
  const [active, highlight] = createSignal('');
  const [featured, display] = createSignal<MediaItem>();
  const selection = createMemo(() => Math.max(0, lists().findIndex(r => r.id === active())));
  const compact = () => active() !== 'hero';
  const spotlight = () => featured() ?? media()[0]?.items[0];
  const saved = () => {
    revision();
    return useListIdsFor(spotlight()).has(WATCH_LATER_ID);
  };
  const edge = (dir:Dir) => dir==='left' && props.openNav();
  const rows = createMemo(() => lists().length ? [
    {id:'hero',size:()=>3,onEdge:edge},
    ...lists().map(r=>({id:r.id,size:()=>r.items.length,onEdge:edge})),
  ] : [{id:'retry',size:()=>1,onEdge:edge}]);
  let timer:number;
  function focus(id:string,index:number) {
    highlight(id);
    clearTimeout(timer);
    if (page==='Ana sayfa' && compact() && media().length && selection()>=Math.min(2,media().length-1)) {
      requestChannels(true);
    }
    if (id==='channels') { tune(index); return; }
    if (id==='hero') display(media()[0]?.items[0]);
    else {
      const item = media().find(r=>r.id===id)?.items[index];
      timer = window.setTimeout(()=>display(item),250);
    }
  }

  let generation = 0;
  async function select(id:string,index:number) {
    if (id==='retry') { void refetch(); return; }
    if (id==='channels') { play({channel:channels()?.[index]}); return; }
    if (id!=='hero') { open(media()[selection()].items[index]); return; }
    const item = spotlight();
    if (index===1) open(item);
    else if (index===2) {
      toggleInList(WATCH_LATER_ID,item);
      update();
      display(media()[0]?.items[0]);
    } else if (item.mediaType==='movie') play({item});
    else if (!busy()) {
      const ticket = ++generation;
      wait(true);
      try {
        const full = await api.details(item) ?? item;
        if (ticket!==generation) return;
        const resume = continueEpisode(historyEntryFor(full))?.episode;
        // Kalınan bölüm listede yoksa başka bölüm başlatılmaz; dizinin sayfası açılır.
        const episode = resume
          ? full.episodes.find(e=>e.season===resume.season && e.episode===resume.episode)
          : full.episodes[0];
        if (episode) play({item:full,episode});
        else open(item);
      } catch {
        if (ticket===generation) open(item);
      } finally { if (ticket===generation) wait(false); }
    }
  }
  onMount(()=>pushScreen({id:page,rows,onSelect:select,onFocus:focus,onBack:()=>{
    if (compact() && lists().length) { setFocus('hero',0); return true; }
    return props.exit();
  }}));
  onCleanup(()=>{ generation++; clearTimeout(timer); popScreen(); });
  createEffect(()=>{
    const f = focused();
    if (f.screen!==page || f.row!=='hero' || f.index!==0) { generation++; wait(false); }
    if (f.screen!==page) return;
    const row = rows().find(r=>r.id===f.row);
    if (!row || f.index>=row.size()) untrack(()=>setFocus(row?.id ?? rows()[0].id,row ? f.index : 0));
  });

  function card(item:MediaItem,row:string,index:number) {
    const entry = row==='resume' ? historyEntryFor(item) : null;
    const next = continueEpisode(entry);
    const progress = next ? next.progress : entry;
    return <button class="tv-card" classList={{resuming:!!progress}} data-index={index} data-focused={isFocused(row,index)()}>
      <strong>{item.title}</strong>
      <Show when={poster(item)}><img loading="lazy" src={poster(item)} decoding="async" alt=""/></Show>
      <Show when={progress}>{p=><footer>
        <strong>{item.title}</strong>
        {[next && 'S'+next.episode.season+' B'+next.episode.episode,remainingLabel(p())].filter(Boolean).join(' · ')}
        <progress value={progressRatio(p())} max="1"/>
      </footer>}</Show>
    </button>;
  }
  function hideBroken(e:Event) {
    if (e.target instanceof HTMLImageElement && e.target.closest('.tv-card')) e.target.hidden=true;
  }
  onMount(()=>document.addEventListener('error',hideBroken,true));
  onCleanup(()=>document.removeEventListener('error',hideBroken,true));
  function activate(event:MouseEvent) {
    if (focused().screen!==page || !(event.target instanceof Element)) return;
    const button = event.target.closest('button');
    if (!button) return;
    const id = button.closest<HTMLElement>('[data-row]')?.dataset.row;
    const row = id || (button.closest('.billboard') ? 'hero' : 'retry');
    const index = id ? Number(button.dataset.index) : row==='hero'
      ? Array.from(button.parentElement!.children).indexOf(button) : 0;
    setFocus(row,index);
    void select(row,index);
  }
  return <section class="catalog" classList={{compact:compact()}} onClick={activate}>
    <Show when={lists().length} fallback={
      <section class="catalog-state">
        <Show when={!catalog.loading} fallback={<For each={[1,2,3,4,5,6,7]}>{()=> <article/>}</For>}>
          <h2>{catalog.error ? '⚠　Katalog yüklenemedi.' : page==='Listem' ? '♡　Listen henüz boş.' : '◌　İçerik bulunamadı.'}</h2>
          <button data-focused={isFocused('retry',0)()}>Yenile</button>
        </Show>
      </section>
    }>
      <Show when={!detail() && !playing()}>
        <Show when={active()==='channels' && channels()?.[channelIndex()]}
          fallback={<Billboard item={spotlight()} compact={compact()} saved={saved()} busy={busy()}/>}>
          {ch=><header class="billboard"><section>
            <strong>CANLI TV</strong><h1>{ch().name}</h1>
            <p>{[ch().group,ch().quality].filter(Boolean).join(' · ')}</p>
          </section></header>}
        </Show>
      </Show>
      <VList items={lists()} index={selection()} rowHeight={27.25}>
        {row=><section data-row={row.id}>
          <h2>{row.title}</h2>
          {'live' in row ? <Rail row={row.id} items={row.items} cardWidth={18} gap={1.5} visibleCount={5}>
            {(ch,i)=><button class="tv-card" data-index={i} data-focused={isFocused(row.id,i)()}>
              <Show when={ch.logo}><img loading="lazy" decoding="async" alt="" src={ch.logo}/></Show>
              <strong>{ch.name}</strong>
            </button>}
          </Rail> : <Rail row={row.id} items={row.items} cardWidth={row.id==='resume'?25:13.75} gap={1.5} visibleCount={row.id==='resume'?4:7}>
            {(item,i)=>card(item,row.id,i)}
          </Rail>}
        </section>}
      </VList>
    </Show>
    <Show when={catalog.error && lists().length}><aside>Çevrimdışı · Kayıtlı katalog</aside></Show>
    <Show when={detail()} keyed>{item=><Detail item={item} play={play} close={()=>{open(); update();}}/>}</Show>
    <Show when={playing()} keyed>{request=><Player request={request} close={()=>{play(); update();}}/>}</Show>
  </section>;
}
