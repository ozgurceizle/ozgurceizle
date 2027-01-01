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
import {isAndroid} from '../tv';
import {kopruyleCalisir} from '../kopruModu';
import {tusAdi} from './paket/cihaz';
import {kopru} from './paket/istemci';
import {Icon} from './core/Icon';
import {focused, useScreen} from './core/focus';
import {preferences} from './data/settings';
import {STALL_TICK_MS, stallWatch} from './data/stallWatch';

export interface Playback {
  item?: MediaItem;
  episode?: EpisodeItem;
  channel?: LiveChannel;
  stream?: StreamResult;
  index?: number;
  refresh?: boolean;
}

/** Bu kadar oynamış kaynak sağlamdır: koparsa ve başka kaynak kalmadıysa bir kez daha denenir. */
const HEALTHY_S = 10;
/** Aynı kurtarma bu süre dolmadan yinelenmez; işe yaramadıysa sıradaki kaynağa geçilir. */
const RECOVER_EVERY_MS = 30_000;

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
  let ran = 0;
  let recoveredAt = 0;
  let nudgedAt = 0;
  let resumeLater = false;
  const watch = stallWatch();

  function fail() {
    if (abort.signal.aborted) return;
    failed = true;
    markUnavailable(true);
    video.pause();
    message('');
    // Yayın köprüden geçer: kopan oysa bunu kendi ekranı anlatır.
    void kopru()?.yokla();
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
      ran += delta;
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

  /** Çözücü hatası çoğu zaman geçicidir: yayın aynı yerden bir kez yeniden bağlanır. */
  function mediaFailed() {
    if (abort.signal.aborted) return;
    const age = Date.now() - recoveredAt;
    if (!hls || failed) return advance();
    // Aynı hata hem videodan hem hls.js'ten gelir.
    if (age < 1000) return;
    if (age < RECOVER_EVERY_MS) return advance();
    recoveredAt = Date.now();
    if (started && !channel) resume = video.currentTime;
    started = false;
    hls.recoverMediaError();
  }

  /** Donan yayında önce yükleme tazelenir (canlıda canlı ana dönülür), yetmezse sıradaki kaynağa geçilir. */
  function unfreeze() {
    if (!hls || !started || Date.now() - nudgedAt < 2 * RECOVER_EVERY_MS) return advance();
    nudgedAt = Date.now();
    toLiveEdge();
    hls.startLoad(video.currentTime);
  }

  function toLiveEdge() {
    const edge = channel ? hls?.liveSyncPosition : null;
    if (edge && edge > video.currentTime + 1) last = video.currentTime = edge;
  }

  function visibility() {
    if (document.hidden) save();
    // Yalnız TV'de: ana ekrana dönülünce ses arkada sürmesin, ağ ve bellek boşalsın.
    if (!(kopruyleCalisir() || isAndroid) || failed) return;
    if (document.hidden) {
      resumeLater ||= started && !video.paused;
      video.pause();
      hls?.stopLoad();
    } else {
      hls?.startLoad();
      if (!resumeLater) return;
      resumeLater = false;
      toLiveEdge();
      toggle();
    }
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
      if (ran >= HEALTHY_S && attempt >= sources.length) attempt--;
      ran = 0;
      watch.reset();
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
          const engine = hls = new Hls({maxBufferLength: channel ? 12 : 24, maxBufferSize: 24000000, backBufferLength: 15});
          engine.on(Hls.Events.ERROR, (_, data) => {
            if (!data.fatal || engine !== hls) return;
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR) mediaFailed();
            else advance();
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

  useScreen({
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
  let guard: number;
  if (kopruyleCalisir()) onMount(() => {
    // Bu kumandalarda Oynat ve Duraklat ayrı tuşlardır; ikisi de OK gibi aç-kapa yapmamalı.
    const keydown = (e: KeyboardEvent) => {
      const key = tusAdi(e);
      if (failed || e.repeat || (key !== 'MediaPlay' && key !== 'MediaPause')) return;
      e.preventDefault();
      if (focused().screen === 'player' && video.paused === (key === 'MediaPlay')) toggle();
    };
    window.addEventListener('keydown', keydown, true);
    onCleanup(() => window.removeEventListener('keydown', keydown, true));
  });
  onMount(() => {
    window.addEventListener('pagehide', save, {signal: abort.signal});
    document.addEventListener('visibilitychange', visibility, {signal: abort.signal});
    // Bağlantı kesildiği için kapanan yayın, internet gelince kendiliğinden sürer.
    window.addEventListener('online', () => { if (failed) toggle(); }, {signal: abort.signal});
    guard = window.setInterval(() => {
      if (failed || !(hls || video.src)) return;
      const isIdle = !navigator.onLine || document.hidden || (started && (video.paused || video.ended));
      if (watch.tick({time: video.currentTime, isStarted: started, isIdle})) unfreeze();
    }, STALL_TICK_MS);
    void start().catch(fail);
  });
  onCleanup(() => {
    clearTimeout(timer);
    clearInterval(guard);
    abort.abort();
    save();
    hls?.destroy();
    video.removeAttribute('src');
    video.load();
  });

  /** İmleci olan TV ve konsollarda çubuğa basılan yere gidilir. */
  function seekAt(event: MouseEvent & {currentTarget: HTMLElement}) {
    if (!kopruyleCalisir() || !started || !duration()) return;
    const box = event.currentTarget.getBoundingClientRect();
    last = video.currentTime = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * duration();
    reveal();
  }

  return <section class="tv-player" onMouseMove={() => kopruyleCalisir() && !visible() && reveal()} style={{position:'fixed', top:0, right:0, bottom:0, left:0, 'z-index':100, background:'black'}}>
    <video ref={video} playsinline autoplay onClick={toggle} style={{width:'100%',height:'100%'}}
      onLoadedMetadata={() => {
        if (resume && !channel) video.currentTime = resume;
        started = true;
        if (video.paused) toggle();
      }}
      onTimeUpdate={progress} onEnded={ended} onError={mediaFailed}
      onWaiting={() => !failed && message('Yükleniyor…')}
      onSeeked={() => !failed && message('')}
      onPlaying={() => {
        // Arkadayken açılan yayın geri dönülünce başlar.
        if ((kopruyleCalisir() || isAndroid) && document.hidden) { resumeLater = true; video.pause(); return; }
        pause(false); reveal(); message('');
      }}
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
          {formatTime(elapsed())}<progress max={duration()} value={elapsed()} onClick={seekAt}/>{formatTime(duration())}
        </Show>
      </footer>
      <Show when={paused() && !status()}><strong class="paused"><Icon name="pause" filled/></strong></Show>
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
