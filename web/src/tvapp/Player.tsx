/** @jsxImportSource solid-js */
import {createSignal, onCleanup, onMount, Show} from 'solid-js';
import {api, episodeTitle, liveStream, looksLikeHls, playableSources, subtitlesFor} from '../api';
import type {EpisodeItem, LiveChannel, MediaItem, StreamResult} from '../api';
import {recordProgress, resumePosition} from '../history';
import {hasNativePlayer, playNatively} from '../nativePlayer';
import {isAgeBlocked, limitMessage, watchLimit} from '../parental';
import {cueAt, formatTime, parseWebVTT, type SubtitleCue} from '../player/playerUtils';
import {SUBTITLE_HEX} from '../player/subtitleStyle';
import {addWatchTime} from '../stats';
import {popScreen, pushScreen} from './core/focus';
import {preferences} from './data/settings';

export interface Playback {
  item?: MediaItem;
  episode?: EpisodeItem;
  channel?: LiveChannel;
  stream?: StreamResult;
  index?: number;
  refresh?: boolean;
}

export function Player(props: {request: Playback; close: () => void}) {
  const [request, change] = createSignal(props.request);
  return <Show when={request()} keyed>{current =>
    <Session request={current} close={props.close} change={change} />
  }</Show>;
}

function Session(props: {request: Playback; close: () => void; change: (r: Playback) => void}) {
  const {item, channel, episode = null, index = 0, stream} = props.request;
  const title = channel?.name ?? (episode ? `${item?.title} • ${episodeTitle(episode)}` : item?.title ?? '');
  const [status, message] = createSignal('Yükleniyor…');
  const [caption, setCaption] = createSignal('');
  const settings = preferences();
  const abort = new AbortController();
  let video!: HTMLVideoElement;
  let hls: import('hls.js').default | undefined;
  let cues: SubtitleCue[] = [];
  const [visible, display] = createSignal(true);
  const [paused, pause] = createSignal(false);
  const [elapsed, tick] = createSignal(0);
  const [duration, length] = createSignal(0);
  let timer: number;
  function reveal() {
    display(true);
    clearTimeout(timer);
    timer = window.setTimeout(() => display(false), 4000);
  }
  let resume = resumePosition(item ?? null, episode);
  let saved = Date.now();
  let last = resume;
  const [unavailable, markUnavailable] = createSignal(false);
  let failed = false;
  let started = false;
  let advance: () => void = fail;

  function fail() {
    if (abort.signal.aborted) return;
    failed = true;
    markUnavailable(true);
    video.pause();
    message('');
  }

  function save() {
    if (started && item) recordProgress(item, episode, video.currentTime, video.duration);
    saved = Date.now();
  }

  function progress() {
    if (!started) return;
    const time = video.currentTime;
    tick(Math.floor(time));
    length(Number.isFinite(video.duration) ? video.duration : 0);
    setCaption(cueAt(cues, time));
    const delta = time - last;
    last = time;
    if (delta > 0 && delta < 5 && !video.seeking) {
      addWatchTime(delta, channel ? 'live' : episode ? 'series' : 'movie', title);
    }
    if (Date.now() - saved >= 15000) save();
  }

  function ended() {
    save();
    if (item && episode && settings.autoNext) {
      const sorted = [...item.episodes].sort((a,b) => a.season - b.season || a.episode - b.episode);
      const at = sorted.findIndex(e => e.url === episode.url);
      if (at >= 0 && sorted[at + 1]) return props.change({item, episode: sorted[at + 1]});
    }
    props.close();
  }

  function toggle() {
    if (failed) return props.change({...props.request, stream: undefined, refresh: true});
    if (!video.paused) video.pause();
    else if (video.src) void video.play().catch(() => {
      if (!failed && video.paused) message('Oynatmak için OK tuşuna basın.');
    });
  }

  async function start() {
    const limit = limitMessage(watchLimit());
    if (limit) return message(limit.description);
    if (item && isAgeBlocked(item)) return message('Bu içerik profilin yaş sınırının üstünde.');
    const refresh = props.request.refresh;
    const result = stream ?? (channel ? liveStream(channel) : item
      ? await (episode ? api.episodeStream(item, episode, refresh) : api.movieStream(item, refresh)) : null);
    if (abort.signal.aborted) return;
    const sources = playableSources(result);
    if (!result || !sources.length) return fail();
    const first = sources[index] ? index : 0;
    const trackFor = (source: typeof sources[number]) => {
      const tracks = subtitlesFor(source, result).filter(t => t.language === settings.subtitle);
      return tracks.find(t => t.default) ?? tracks[0];
    };
    if (item && !channel && hasNativePlayer()) {
      // The bridge infers auto-next from the supplied episode list.
      const show = episode && !settings.autoNext ? {...item, episodes: [episode]} : item;
      const variants = sources.map(source => {
        const track = trackFor(source);
        return {...source, subtitles: track ? [{...track, default: true}] : []};
      });
      const native = {...result, subtitles: [], sources: variants};
      if (playNatively(title, native, first, resume, {item: show, episode})) return props.close();
    }

    let attempt = 0;
    async function load() {
      if (abort.signal.aborted) return;
      save();
      if (started && !channel) resume = video.currentTime;
      started = false;
      hls?.destroy();
      hls = undefined;
      if (attempt >= sources.length) return fail();
      const source = sources[(first + attempt++) % sources.length];
      const generation = attempt;
      cues = [];
      setCaption('');
      message('Yükleniyor…');
      const track = trackFor(source);
      if (track) void fetch(track.file, {signal: abort.signal}).then(r => r.text()).then(text => {
        if (generation === attempt) cues = parseWebVTT(text);
      }).catch(() => {
        if (generation === attempt) setCaption('');
      });
      if (looksLikeHls(source)) {
        const {default: Hls} = await import('hls.js');
        if (abort.signal.aborted || generation !== attempt) return;
        if (Hls.isSupported()) {
          const engine = hls = new Hls({maxBufferLength: channel ? 12 : 24, maxBufferSize: 24000000});
          engine.on(Hls.Events.ERROR, (_, data) => {
            if (data.fatal && generation === attempt) advance();
          });
          engine.on(Hls.Events.MANIFEST_PARSED, () => {
            if (!settings.quality) return;
            let cap = 0;
            engine.levels.forEach((level, i) => {
              if (level.height <= settings.quality) cap = i;
            });
            engine.autoLevelCapping = cap;
          });
          engine.loadSource(source.streamUrl);
          engine.attachMedia(video);
          return;
        }
      }
      video.src = source.streamUrl;
    }
    advance = () => {
      if (!failed) void load().catch(fail);
    };
    advance();
  }

  onMount(() => {
    pushScreen({
      id: 'player',
      rows: () => [{id: 'video', size: () => 1, onEdge(dir) {
        reveal();
        if (started && (dir === 'left' || dir === 'right') && video.seekable.length) {
          const ranges = video.seekable;
          const target = video.currentTime + (dir === 'left' ? -10 : 10);
          video.currentTime = Math.max(ranges.start(0), Math.min(target, ranges.end(ranges.length - 1)));
          last = video.currentTime;
        }
        return true;
      }}],
      onBack() { props.close(); return true; },
      onSelect: toggle,
    });
    window.addEventListener('pagehide', save, {signal: abort.signal});
    void start().catch(fail);
  });
  onCleanup(() => {
    clearTimeout(timer);
    abort.abort();
    save();
    popScreen();
    hls?.destroy();
    video.removeAttribute('src');
    video.load();
  });

  return <section class="tv-player" style={{position:'fixed', inset:0, 'z-index':100, background:'black'}}>
    <video ref={video} playsinline autoplay style={{width:'100%',height:'100%'}}
      onLoadedMetadata={() => {
        if (resume && !channel) video.currentTime = resume;
        started = true;
        if (video.paused) toggle();
      }}
      onTimeUpdate={progress} onEnded={ended} onError={() => advance()}
      onWaiting={() => !failed && message('Yükleniyor…')}
      onSeeked={() => !failed && message('')}
      onPlaying={() => { pause(false); reveal(); message(''); }}
      onPause={() => {
        save();
        if (started && !failed && !abort.signal.aborted) { pause(true); reveal(); }
      }}/>
    <Show when={unavailable()}>
      <section class="confirm">
        <h2>Yayın açılamadı</h2>
        <button data-focused="true" onClick={toggle}>Tekrar dene</button>
      </section>
    </Show>
    <Show when={visible() && !unavailable()}>
      <footer class="transport">
        <h2>{title}</h2>
        <Show when={!channel && duration() > 0} fallback={channel && <b>● CANLI</b>}>
          {formatTime(elapsed())}<progress max={duration()} value={elapsed()}/>{formatTime(duration())}
        </Show>
      </footer>
      <Show when={paused() && !status()}><strong class="paused"><svg viewBox="0 0 24 24" aria-label="Duraklatıldı"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg></strong></Show>
    </Show>
    <output style={{position:'absolute', left:'5%', top:'5%'}}>{status()}</output>
    <p style={{position:'absolute', bottom:Math.max(visible() ? 18 : 0,settings.style.position) + '%', width:'100%', 'text-align':'center',
      'white-space':'pre-line', 'font-size':settings.style.size * .03 + 'vh', 'font-weight':settings.style.bold ? 800 : 500,
      color:SUBTITLE_HEX[settings.style.color], 'text-shadow':'0 .08em .08em black'}}>
      <Show when={caption()}><span style={{padding:'.1em .4em', 'box-decoration-break':'clone', '-webkit-box-decoration-break':'clone',
        background:`rgba(0,0,0,${settings.style.background / 100})`}}>{caption()}</span></Show>
    </p>
  </section>;
}
