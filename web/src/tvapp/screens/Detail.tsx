/** @jsxImportSource solid-js */
import {createMemo, createResource, createSignal, For, onCleanup, onMount, Show} from 'solid-js';
import {api, episodeTitle, playableSources, type MediaItem} from '../../api';
import {continueEpisode, historyEntryFor, historyKey} from '../../history';
import {toggleInList, useLists, WATCH_LATER_ID} from '../../lists';
import {isFocused, popScreen, pushScreen} from '../core/focus';
import {Rail} from '../core/Rail';
import type {Playback} from '../Player';

export function Detail(props: {item: MediaItem; close: () => void; play: (request: Playback) => void}) {
  const item = props.item;
  const series = item.mediaType === 'series';
  const [details, detailsOps] = createResource(async () => series ? await api.details(item) : item);
  const [stream, streamOps] = createResource(() => !series, () => api.movieStream(item));
  const show = () => details.error ? item : details() ?? item;
  const sources = createMemo(() => playableSources(stream.error ? null : stream() ?? null));
  const resume = continueEpisode(historyEntryFor(item))?.episode;
  const seasons = createMemo(() => [...new Set(show().episodes.map(ep => ep.season))]);
  const [season, choose] = createSignal(resume?.season);
  const current = () => seasons().find(s => s === season()) ?? seasons()[0];
  const episodes = createMemo(() => show().episodes.filter(ep => ep.season === current()));
  const contains = () => useLists().find(l => l.id === WATCH_LATER_ID)?.entries.some(e => e.key === historyKey(item));
  const [saved, save] = createSignal(contains());
  const busy = () => details.loading || stream.loading;
  const available = () => series ? episodes().length : sources().length;

  function select(row: string, i: number) {
    if (row === 'actions' && i === 1) {
      toggleInList(WATCH_LATER_ID,item);
      save(contains());
    } else if (row === 'season') choose(seasons()[i]);
    else if (!busy()) {
      if (!available()) {
        if (series) void detailsOps.refetch();
        else void streamOps.refetch();
      } else if (series) {
        const episode = row === 'episode' ? episodes()[i] : episodes().find(ep => ep.episode === resume?.episode && ep.season === resume.season) ?? episodes()[0];
        props.play({item:show(),episode});
      } else props.play({item,stream:stream()!,index:row === 'source' ? i : undefined});
    }
  }

  onMount(() => pushScreen({
    id:'detail',
    rows:() => [
      {id:'actions',size:() => 2},
      {id:'source',size:() => sources().length},
      {id:'season',size:() => seasons().length},
      {id:'episode',size:() => episodes().length},
    ],
    onSelect:select,
    onBack:() => {props.close(); return true;},
  }));
  onCleanup(popScreen);

  function choices(row:string, labels:string[]) {
    return <Rail row={row} items={labels} cardWidth={19} gap={1} visibleCount={5} unit="vw">
      {(label,i) => <button data-focused={isFocused(row,i)()} aria-pressed={row === 'season' ? current() === seasons()[i] : undefined}
        onClick={() => select(row,i)}>{label}</button>}
    </Rail>;
  }
  return <article class="tv-detail" role="dialog" aria-label="Detay">
    <h1>{item.title}</h1>
    <p>{show().description}</p>
    <Show when={!busy() && !available()}><p role="alert">{series ? 'Bölümler alınamadı.' : 'Oynatılabilir kaynak bulunamadı.'}</p></Show>
    {choices('actions',[busy() ? 'Yükleniyor…' : available() ? 'Oynat' : 'Tekrar dene',saved() ? 'Listemden çıkar' : 'Listeme ekle'])}
    <Show when={series} fallback={<><h2>Kaynaklar</h2>{choices('source',sources().map(s => [s.label,s.quality].filter(Boolean).join(' · ') || item.providerName))}</>}>
      <h2>Sezonlar</h2>
      {choices('season',seasons().map(s => s+'. sezon'))}
      <h2>Bölümler</h2>
      {choices('episode',episodes().map(episodeTitle))}
    </Show>
  </article>;
}
