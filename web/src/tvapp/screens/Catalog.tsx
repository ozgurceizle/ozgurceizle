/** @jsxImportSource solid-js */
import {createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, untrack} from 'solid-js';
import {api, type LiveChannel, type MediaItem} from '../../api';
import {isDarkLogo, resolveArtwork, resolveTmdbRef} from '../../artwork';
import {fetchDetails} from '../../tmdbData';
import {continueEpisode, historyEntryFor, progressRatio, remainingLabel, useContinueWatching} from '../../history';
import {useListIdsFor, toggleInList, WATCH_LATER_ID} from '../../lists';
import {metaOf} from '../../meta';
import {createResource} from '../core/resource';
import {Poster, posterOf as poster} from '../core/Poster';
import {focused, isFocused, setFocus, useScreen, type Dir} from '../core/focus';
import {CategoryTile} from '../core/CategoryTile';
import {Icon} from '../core/Icon';
import {Skeleton} from '../core/Skeleton';
import {Rail} from '../core/Rail';
import {VList} from '../core/VList';
import {catalogShelves, createCatalog, fallbackCatalog, metaVersion, shelves, visible} from '../data/catalog';
import {CATEGORIES, loadCategoryArt, type Category} from '../data/categories';
import {preferences} from '../data/settings';
import {Player, type Playback} from '../Player';
import {Detail} from './Detail';
import {Explore, loadChannels} from './Explore';
import {CategoryPage} from './Library';
import './catalog.css';

type Props = {
  page: string; openNav: () => boolean; exit: () => boolean;
  /** Android TV ana ekranından seçilen içeriğin geçmiş anahtarı; açılınca `onLinked` çağrılır. */
  linked?: string; onLinked?: () => void;
};
const HERO_EVERY_MS = 9_000;

/** Tam ekran sahne. Raflarda gezerken aynı katman kısılır ve odaktaki içeriğin renklerini verir. */
function Backdrop(props:{item:MediaItem; dim:boolean}) {
  const [art] = createResource(() => props.item, item => resolveArtwork(item,'hero').catch(()=>null));
  const [front, reveal] = createSignal(0);
  const [pictures, replace] = createSignal(['','']);
  createEffect(() => {
    if (art.loading) return;
    // Kısık katman küçük görselin büyütülmüş hâlidir: yumuşak görünür, TV'yi yormaz.
    const wide = art()?.backdrop;
    const src = wide ? (props.dim ? wide.replace('/w1280/','/w300/') : wide) : poster(props.item) ?? '';
    const i = untrack(front);
    if (untrack(pictures)[i] !== src) replace(old=>i ? [src,old[1]!] : [old[0]!,src]);
  });
  return <section class="backdrop" data-dim={props.dim}>
    <For each={[0,1]}>{i=><img src={pictures()[i] || undefined} alt="" decoding="async"
      data-front={front()===i && !!pictures()[i]}
      onLoad={()=>reveal(i)} onError={()=>replace(['',''])}/>}</For>
  </section>;
}

function Billboard(props:{item:MediaItem; hidden:boolean; saved:boolean; busy:boolean; slot:number; slots:number; cycle:object|undefined}) {
  const [info] = createResource(() => props.item, async item => {
    const ref = await resolveTmdbRef(item);
    return {item, data: ref ? await fetchDetails(ref) : null};
  });
  const [logo] = createResource(() => props.item, async item => {
    const url = (await resolveArtwork(item,'hero').catch(()=>null))?.logo;
    return url ? {item, url, dark: await isDarkLogo(url)} : null;
  });
  const details = () => info()?.item === props.item ? info()?.data : null;
  const meta = () => metaOf(props.item);
  const series = () => props.item.mediaType === 'series';
  const facts = () => {
    const data = details();
    const minutes = data?.runtime || meta()?.durationMin;
    const seasons = data?.numberOfSeasons || new Set(props.item.episodes.map(e => e.season)).size;
    return [series() ? 'Dizi' : 'Film', ...(data?.genres.map(g=>g.name) ?? meta()?.genres ?? []).slice(0,2), props.item.year,
      series() && seasons ? seasons+' sezon' : minutes ? minutes+' dk' : '', props.item.rating && '★ '+props.item.rating].filter(Boolean).join('  ·  ');
  };
  return <header class="billboard" data-hidden={props.hidden}>
    <Show when={props.item} keyed>{item=><section class="hero-text">
      <Show when={logo()?.item === item && logo()} fallback={<Show when={!logo.loading}><h1>{item.title}</h1></Show>}>
        {art=><img class="title-logo" classList={{light:art().dark}} src={art().url} alt={item.title} decoding="async"/>}
      </Show>
      <p>{facts()}</p>
      <article>{details()?.overview || item.description || meta()?.description}</article>
    </section>}</Show>
    <footer>
      <button data-focused={isFocused('hero',0)()}><Icon name="play" filled/>{props.busy ? 'Açılıyor…' : 'Oynat'}</button>
      <button data-focused={isFocused('hero',1)()}><Icon name="info"/>Detay</button>
      <button data-focused={isFocused('hero',2)()}><Icon name={props.saved ? 'check' : 'plus'}/>{props.saved ? 'Listemde' : 'Listeme ekle'}</button>
      <Show when={props.slots > 1}><nav aria-hidden="true"><For each={Array.from({length:props.slots},(_,i)=>i)}>{i=>
        <i data-on={i===props.slot}><Show when={i===props.slot && props.cycle} keyed>{_=><b style={{'animation-duration':HERO_EVERY_MS+'ms'}}/>}</Show></i>}</For></nav></Show>
    </footer>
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
  const items = createMemo(() => visible(catalog() ?? fallbackCatalog()));
  // Detay ya da oynatıcı kapanınca yalnız kişisel raflar tazelenir; katalog rafları bütün kataloğu tarar.
  const general = createMemo(() => {
    metaVersion();
    return page==='Listem' ? null : catalogShelves(items());
  });
  const media = createMemo(() => {
    revision();
    return shelves(items(),general());
  });
  createEffect(() => {
    if (!props.linked || page!=='Ana sayfa' || !items().length) return;
    untrack(() => {
      const item = visible(useContinueWatching(items()).filter(e=>e.key===props.linked).map(e=>e.item))[0];
      props.onLinked?.();
      if (item) open(item);
    });
  });
  // Defer IPTV parsing until the viewer browses beyond the first two shelves.
  const [browse, requestChannels] = createSignal(false);
  const [channels] = createResource(browse, async () =>
    (await loadChannels(false)).flatMap(p=>p.channels).slice(0,20));
  type Shelf = {id:string; title:string} & ({kind:'media'; items:MediaItem[]} | {kind:'live'; items:LiveChannel[]} | {kind:'category'; items:Category[]});
  // Değişmeyen raf aynı nesne olarak kalır; yalnız içeriği değişen raf yeniden çizilir.
  const keep = (old:Shelf[]|undefined, next:Shelf[]) => next.map(row => {
    const same = old?.find(o=>o.id===row.id);
    return same && same.title===row.title && same.items.length===row.items.length
      && same.items.every((item,i)=>item===row.items[i]) ? same : row;
  });
  const lists = createMemo<Shelf[]>(old => keep(old,build()));
  function build() {
    const out = media().map((r):Shelf=>({id:r.id,title:r.title,items:r.items,kind:'media'}));
    if (page!=='Ana sayfa' || !out.length) return out;
    // Kategoriler hep üst sıralarda: popüler film ve dizilerin hemen altında.
    const at = out.findIndex(r=>r.id==='series');
    if (!import.meta.env.VITE_TV_PAKET) out.splice(at<0 ? 1 : at+1,0,{id:'categories',title:'Kategoriler',items:CATEGORIES,kind:'category'});
    const live = channels.error ? [] : channels();
    if (live?.length) out.push({id:'channels',title:'Canlı TV',items:live,kind:'live'});
    return out;
  }
  const [category, enter] = createSignal<Category>();
  const [active, highlight] = createSignal('');
  const [ambient, display] = createSignal<MediaItem>();
  const selection = createMemo(() => Math.max(0, lists().findIndex(r => r.id === active())));
  // Listem vitrinsiz açılır: kullanıcı doğrudan kaydettiklerini görür.
  const withHero = page!=='Listem';
  const compact = () => !withHero || active() !== 'hero';
  const heroes = createMemo(() => {
    const top = (id:string) => media().find(r=>r.id===id)?.items.slice(0,3) ?? [];
    const films = top('movies'), series = top('series');
    const mixed = films.flatMap((film,i) => series[i] ? [film,series[i]] : [film]);
    return mixed.length ? mixed.slice(0,5) : media()[0]?.items.slice(0,1) ?? [];
  });
  const [slot, turn] = createSignal(0);
  /** Vitrin sayacı her baştan başladığında yenilenir; göstergedeki çubuk da onunla başlar. */
  const [cycle, restart] = createSignal<object>();
  const spotlight = () => heroes()[slot() % Math.max(1,heroes().length)]!;
  const saved = () => {
    revision();
    return useListIdsFor(spotlight()).has(WATCH_LATER_ID);
  };
  const edge = (dir:Dir) => dir==='left' && props.openNav();
  const rows = createMemo(() => lists().length ? [
    ...(withHero ? [{id:'hero',size:()=>3,onEdge:edge}] : []),
    ...lists().map(r=>({id:r.id,size:()=>r.items.length,onEdge:edge})),
  ] : [{id:'retry',size:()=>1,onEdge:edge}]);
  let timer:number;
  function focus(id:string,index:number) {
    highlight(id);
    clearTimeout(timer);
    if (page==='Ana sayfa' && compact() && media().length && selection()>=Math.min(2,lists().length-1)) {
      requestChannels(true);
    }
    if (id==='hero') { display(undefined); return; }
    if (id==='categories') void loadCategoryArt();
    const item = media().find(r=>r.id===id)?.items[index];
    if (item) timer = window.setTimeout(()=>display(item),420);
  }

  let generation = 0;
  async function select(id:string,index:number) {
    if (id==='retry') { void refetch(); return; }
    if (id==='channels') { play({channel:channels()?.[index]}); return; }
    if (id==='categories') { enter(CATEGORIES[index]); return; }
    if (id!=='hero') { open(media().find(r=>r.id===id)?.items[index]); return; }
    const item = spotlight();
    if (index===1) open(item);
    else if (index===2) {
      toggleInList(WATCH_LATER_ID,item);
      update();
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
  useScreen({id:page,rows,onSelect:select,onFocus:focus,onBack:()=>{
    if (withHero && compact() && lists().length) { setFocus('hero',0); return true; }
    return props.exit();
  }});
  onCleanup(()=>{ generation++; clearTimeout(timer); });
  createEffect(()=>{
    const f = focused();
    if (f.screen!==page || f.row!=='hero' || f.index!==0) { generation++; wait(false); }
    if (f.screen!==page) return;
    const row = rows().find(r=>r.id===f.row);
    if (!row || f.index>=row.size()) untrack(()=>setFocus(row?.id ?? rows()[0].id,row ? f.index : 0));
  });

  // Her tuş süreyi baştan başlatır: düğmeye basılırken vitrin değişmez.
  createEffect(()=>{
    const f = focused();
    if (f.screen!==page || f.row!=='hero' || busy() || heroes().length<2 || preferences().reduced) return;
    restart({});
    // Arkadayken (yerel oynatıcı, ana ekran) yeni görsel açılmaz.
    const next = setInterval(()=>{ if (!document.hidden) turn(n=>(n+1)%heroes().length); },HERO_EVERY_MS);
    onCleanup(()=>{ clearInterval(next); restart(); });
  });

  function card(item:MediaItem,row:string,index:number) {
    const entry = row==='resume' ? historyEntryFor(item) : null;
    const next = continueEpisode(entry);
    const progress = next ? next.progress : entry;
    return <Poster item={item} index={index} wide={row==='resume'} caption={row!=='resume'} focused={isFocused(row,index)()}>
      <Show when={progress}>{p=><footer>
        <strong>{item.title}</strong>
        {[next && 'S'+next.episode.season+' B'+next.episode.episode,remainingLabel(p())].filter(Boolean).join(' · ')}
        <progress value={progressRatio(p())} max="1"/>
      </footer>}</Show>
    </Poster>;
  }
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
  const heightOf = (row:Shelf) => row.kind==='category' ? 19.5 : row.kind==='live' ? 18 : row.id==='resume' ? 22.5 : 33.5;
  onMount(()=>{ if (!import.meta.env.VITE_TV_PAKET && page==='Ana sayfa') window.setTimeout(()=>void loadCategoryArt(),3000); });
  return <section class="catalog" classList={{compact:compact(),plain:!withHero}} onClick={activate}>
    <Show when={lists().length} fallback={
      <Show when={!catalog.loading} fallback={<Skeleton plain={!withHero}/>}>
        <section class="catalog-state">
          <div>
            <h2>{catalog.error ? 'Katalog yüklenemedi' : page==='Listem' ? 'Listen henüz boş' : 'İçerik bulunamadı'}</h2>
            <p>{page==='Listem' && !catalog.error ? 'Bir film ya da dizinin sayfasında “Listeme ekle”yi seç, burada toplansın.' : 'Bağlantını ve Ayarlar’daki kaynakları kontrol et.'}</p>
            <button data-focused={isFocused('retry',0)()}>Yeniden dene</button>
          </div>
        </section>
      </Show>
    }>
      <Show when={!playing()}><Backdrop item={compact() ? ambient() ?? spotlight() : spotlight()} dim={compact()}/></Show>
      <Show when={withHero} fallback={<h1 class="page-title">{page}</h1>}>
        <Billboard item={spotlight()} hidden={compact()} saved={saved()} busy={busy()} slot={slot()} slots={heroes().length} cycle={cycle()}/>
      </Show>
      <section class="shelves">
        <VList items={lists()} index={selection()} rowHeight={heightOf}>
          {row=><section data-row={row.id}>
            <h2>{row.title}</h2>
            {row.kind==='live' ? <Rail row={row.id} items={row.items} cardWidth={18} gap={2} visibleCount={5}>
              {(ch,i)=><button class="tv-channel-card" data-index={i} data-focused={isFocused(row.id,i)()}>
                <Show when={ch.logo}><img loading="lazy" decoding="async" alt="" src={ch.logo} onError={e=>{e.currentTarget.hidden=true;}}/></Show>
                <strong>{ch.name}</strong>
              </button>}
            </Rail> : row.kind==='category' ? <Rail row={row.id} items={row.items} cardWidth={19.4} gap={2} visibleCount={5}>
              {(c,i)=><CategoryTile category={c} index={i} focused={isFocused(row.id,i)()}/>}
            </Rail> : <Rail row={row.id} items={row.items} cardWidth={row.id==='resume'?25:15} gap={row.id==='resume'?2:2.25} visibleCount={row.id==='resume'?4:6}>
              {(item,i)=>card(item,row.id,i)}
            </Rail>}
          </section>}
        </VList>
      </section>
    </Show>
    <Show when={catalog.error && lists().length}><aside>Çevrimdışı · Kayıtlı katalog</aside></Show>
    <Show when={category()} keyed>{c=><CategoryPage category={c} close={()=>{enter(); update();}}/>}</Show>
    <Show when={detail()} keyed>{item=><Detail item={item} play={play} open={open} close={()=>{open(); update();}}/>}</Show>
    <Show when={playing()} keyed>{request=><Player request={request} close={()=>{play(); update();}}/>}</Show>
  </section>;
}
