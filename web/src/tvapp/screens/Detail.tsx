/** @jsxImportSource solid-js */
import {createMemo, createResource, createSignal, For, onCleanup, onMount, Show} from 'solid-js';
import {api, playableSources, providerSummary, type MediaItem} from '../../api';
import {resolveTmdbRef, tmdbImage} from '../../artwork';
import {fetchDetails, fetchSeason, formatRuntime} from '../../tmdbData';
import {continueEpisode, episodeKey, historyEntryFor, historyKey, progressRatio} from '../../history';
import {toggleInList, useLists, WATCH_LATER_ID} from '../../lists';
import {metaOf} from '../../meta';
import {youtubeVideoOf} from '../../youtube';
import {focused, isFocused, popScreen, pushScreen, setFocus} from '../core/focus';
import {Rail} from '../core/Rail';
import {indices} from '../core/VList';
import type {Playback} from '../Player';
import './detail.css';

export function Detail(props: {item: MediaItem; close: () => void; play: (request: Playback) => void}) {
  const item = props.item;
  const series = item.mediaType === 'series';
  const youtube = youtubeVideoOf(item);
  const history = historyEntryFor(item);
  const resume = continueEpisode(history)?.episode;
  const meta = metaOf(item);
  const [failedArt, markFailed] = createSignal('');
  const [info] = createResource(async () => {
    const ref = await resolveTmdbRef(item).catch(() => null);
    return ref && fetchDetails(ref).catch(() => null);
  });
  const [details, retry] = createResource(async () => series ? api.details(item).catch(() => null) : item);
  const show = () => details() ?? item;
  const seasons = createMemo(() => [...new Set(show().episodes.map(ep => ep.season))].sort((a,b) => a-b));
  const [season, choose] = createSignal(resume?.season);
  const current = () => seasons().find(s => s === season()) ?? seasons()[0];
  const episodes = createMemo(() => show().episodes.filter(ep => ep.season === current()));
  const first = () => episodes().find(ep => ep.season === resume?.season && ep.episode === resume.episode) ?? episodes()[0];
  const [stills] = createResource(() => series && info() && current(), async n => {
    const data = await fetchSeason(info()!.ref.id,n).catch(() => null);
    return new Map(data?.episodes.map(ep => [episodeKeyForStill(ep), ep]));
  });
  function episodeKeyForStill(ep: {season:number; episode:number}) {
    return ep.season + '/' + ep.episode;
  }
  const contains = () => useLists().find(l => l.id === WATCH_LATER_ID)?.entries.some(e => e.key === historyKey(item));
  const [saved, save] = createSignal(contains());
  const [sheet, openSheet] = createSignal(false);
  const [video, embed] = createSignal('');
  const trailer = () => info()?.videos.find(v => v.type === 'Trailer' && /^[\w-]{11}$/.test(v.key))?.key;
  const [stream, refresh] = createResource(() => sheet() && (series ? first() : item), async target =>
    ('season' in target ? api.episodeStream(show(),target) : api.movieStream(item)).catch(() => null));
  const sources = createMemo(() => playableSources(stream.loading ? null : stream() ?? null));
  const missing = () => series && !details.loading && !first();
  const playLabel = () => {
    if (details.loading && series) return 'Yükleniyor…';
    if (missing()) return '↻  Tekrar dene';
    if (series && resume && episodeKey(first()) === episodeKey(resume)) return '▶  Devam et S'+resume.season+' B'+resume.episode;
    return !series && history && !history.finished ? '▶  Devam et' : '▶  Oynat';
  };
  const actions = () => [playLabel(), ...(!youtube ? ['Kaynak seç'] : []),
    saved() ? '✓  Listem' : '＋  Listem', ...(trailer() ? ['Fragman'] : [])];
  const chips = () => [
    series ? 'Dizi' : 'Film', item.year || info()?.releaseDate?.slice(0,4),
    ...(info()?.genres.map(g => g.name) ?? meta?.genres ?? []).slice(0,2),
    series ? seasons().length ? seasons().length+' sezon' : null : formatRuntime(info()?.runtime ?? meta?.durationMin),
    info()?.certification, item.rating ? '★ '+item.rating : info()?.rating ? '★ '+info()!.rating.toFixed(1) : null,
  ].filter(Boolean);
  let lastAction = 0;
  function closeLayer() {
    openSheet(false);
    embed('');
    setFocus('actions', lastAction);
    return true;
  }
  function select(row: string, i: number) {
    if (row === 'video') return closeLayer();
    if (row.startsWith('source-')) {
      if (stream.loading) return closeLayer();
      if (!sources().length) { void refresh.refetch(); return; }
      const request = {item:show(), episode:first(), stream:stream()!, index:Number(row.slice(7))};
      closeLayer();
      props.play(request);
      return;
    }
    if (row === 'season') { choose(seasons()[i]); return; }
    if (row === 'episode') { props.play({item:show(),episode:episodes()[i]}); return; }
    lastAction = i;
    if (i === 1 + Number(!youtube)) {
      toggleInList(WATCH_LATER_ID,item);
      save(contains());
    } else if (i > 1 || youtube) {
      embed((i ? trailer() : youtube?.id) ?? '');
      if (video()) setFocus('video',0);
    } else if (missing()) void retry.refetch();
    else if (!series || !details.loading) {
      if (!i) props.play({item:show(),episode:first()});
      else { openSheet(true); setFocus('source-0',0); }
    }
  }
  onMount(() => pushScreen({
    id:'detail',
    rows:() => video() ? [{id:'video',size:() => 1}] : sheet()
      ? indices(0,Math.max(1,sources().length)).map(i => ({id:'source-'+i,size:() => 1,
          onEdge:(dir:string) => dir === 'left' && closeLayer()}))
      : [
          {id:'actions',size:() => actions().length},
          {id:'season',initialIndex:seasons().indexOf(current()),size:() => seasons().length},
          {id:'episode',initialIndex:0,size:() => episodes().length},
        ],
    onSelect:select,
    onBack:() => {
      if (sheet() || video()) return closeLayer();
      props.close();
      return true;
    },
  }));
  onCleanup(popScreen);
  const sourceStart = () => Math.max(0,(Number(focused().row.split('-')[1]) || 0)-5);
  const poster = item.poster?.replace(/\/t\/p\/(w\d+|original)\//,'/t/p/w342/');
  const background = () => {
    const url = tmdbImage(info()?.backdropPath,'w1280');
    return url && failedArt() !== url ? url : poster;
  };
  return <article class="tv-detail" role="dialog" aria-label="Detay" data-series={series}>
    <Show when={background()} keyed>{src =>
      <img class="detail-art" data-poster={src === poster} src={src} alt="" decoding="async"
        onError={e => { e.currentTarget.hidden = true; markFailed(src); }}/>}
    </Show>
    <header>
      <h1>{item.title}</h1>
      <section class="detail-meta"><For each={chips()}>{chip => <small>{chip}</small>}</For></section>
      <p>{info()?.overview || show().description || item.description || meta?.description}</p>
      <section class="detail-actions">
        <For each={actions()}>{(label,i) => <button data-focused={isFocused('actions',i())()}>{label}</button>}</For>
      </section>
      <Show when={missing()}><p role="alert">ⓘ Bölümler alınamadı.</p></Show>
    </header>
    <Show when={series && seasons().length > 0}>
      <section class="detail-episodes">
        <section data-row="season">
          <Rail row="season" items={seasons()} cardWidth={10} gap={1} visibleCount={10}>
            {(s,i) => <button data-focused={isFocused('season',i)()} aria-pressed={current() === s}>{s}. Sezon</button>}
          </Rail>
        </section>
        <section data-row="episode">
          <Show when={String(current())} keyed>{_season =>
            <Rail row="episode" items={episodes()} cardWidth={25} gap={2} visibleCount={4}>
              {(ep,i) => {
                const data = () => stills()?.get(episodeKeyForStill(ep));
                const progress = history?.episodes[episodeKey(ep)];
                const runtime = () => data()?.runtime || (progress && progress.duration > 60 ? Math.round(progress.duration/60) : info()?.runtime);
                return <button data-focused={isFocused('episode',i)()}>
                  <figure>
                    <Show when={tmdbImage(data()?.stillPath || info()?.backdropPath,'w300') || poster}>
                      {src => <img loading="lazy" decoding="async" src={src()} alt=""/>}
                    </Show>
                    <Show when={progress}><i style={{width:100 * progressRatio(progress!)+'%'}}/></Show>
                  </figure>
                  <strong>{ep.episode}. {data()?.name || ep.title || 'Bölüm'}</strong>
                  <small>{runtime() ? runtime()+' dk' : providerSummary(item)}</small>
                </button>;
              }}
            </Rail>}
          </Show>
        </section>
      </section>
    </Show>
    <Show when={sheet()}>
      <aside class="detail-sources" role="dialog" aria-label="Kaynak seç">
        <h2>Kaynak seç</h2>
        <p>{series ? 'S'+first().season+' B'+first().episode+' · ' : ''}{item.title}</p>
        <Show when={sources().length} fallback={<>
          <p>{stream.loading ? 'Kaynaklar aranıyor…' : 'ⓘ Kaynak bulunamadı.'}</p>
          <button data-focused="true">{stream.loading ? 'Vazgeç' : 'Tekrar dene'}</button>
        </>}>
          <For each={indices(sourceStart(), Math.min(sourceStart()+8,sources().length))}>{i =>
            <button data-focused={isFocused('source-'+i,0)()}>
              <strong>{sources()[i].label || providerSummary(item)}</strong>
              <Show when={sources()[i].quality}><small>{sources()[i].quality}</small></Show>
            </button>}
          </For>
        </Show>
      </aside>
    </Show>
    <Show when={video()}>
      <section class="detail-video">
        <iframe src={'https://www.youtube.com/embed/'+video()+'?autoplay=1&rel=0'} title={item.title}
          tabindex="-1" allow="autoplay; encrypted-media" />
        <button data-focused="true">Kapat</button>
      </section>
    </Show>
  </article>;
}
