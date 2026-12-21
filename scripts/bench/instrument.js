/*
 * Sayfaya en başta (addInitScript) enjekte edilen ölçüm kodu. Uygulama kodundan önce çalışır.
 * Tüm zamanlar performance.now() tabanındadır. Sonuçlar window.__bench altında toplanır.
 */
(() => {
  if (window.__bench) return;
  const B = (window.__bench = {
    commits: 0,
    commitLog: [], // commit zamanları (performance.now)
    longtasks: [],
    events: [], // Event Timing (duration ≥ 16 ms)
    inputs: [], // {type, key, t0, paintAt, latency}
    videos: [], // {id, el, loads:[{at, firstFrame, presentation}], waits:[{start, end}]}
    armed: null, // {label} → sonraki kullanıcı eylemi zamanı kaydedilir
    actions: {}, // label → t0
  });

  /* React DevTools kancası taklidi: her commit'i sayar (react-refresh de bunu sarar, sayım korunur). */
  if (!window.__REACT_DEVTOOLS_GLOBAL_HOOK__) {
    let nextId = 1;
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      renderers: new Map(),
      supportsFiber: true,
      isDisabled: false,
      inject(renderer) {
        const id = nextId++;
        this.renderers.set(id, renderer);
        return id;
      },
      onCommitFiberRoot() {
        B.commits++;
        B.commitLog.push(performance.now());
      },
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
      onScheduleFiberRoot() {},
      checkDCE() {},
      sub() {
        return () => {};
      },
      emit() {},
      on() {},
      off() {},
    };
  }

  try {
    new PerformanceObserver(list => {
      for (const e of list.getEntries()) B.longtasks.push({start: e.startTime, duration: e.duration});
    }).observe({type: 'longtask', buffered: true});
  } catch {}
  try {
    new PerformanceObserver(list => {
      for (const e of list.getEntries())
        B.events.push({name: e.name, start: e.startTime, duration: e.duration, interactionId: e.interactionId || 0});
    }).observe({type: 'event', durationThreshold: 16, buffered: true});
  } catch {}

  /* Girdi → sonraki çizim: rAF (çizimden hemen önce) + MessageChannel (çizimin ardından ilk görev). */
  const afterNextPaint = cb =>
    requestAnimationFrame(() => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => cb(performance.now());
      ch.port2.postMessage(0);
    });
  const onInput = e => {
    const t0 = e.timeStamp;
    if (B.armed) {
      B.actions[B.armed] = t0;
      B.armed = null;
    }
    if (!B.trackInputs) return;
    const rec = {type: e.type, key: e.key || null, t0, paintAt: null, latency: null};
    B.inputs.push(rec);
    afterNextPaint(t => {
      rec.paintAt = t;
      rec.latency = t - t0;
    });
  };
  window.addEventListener('keydown', onInput, true);
  window.addEventListener('click', onInput, true);

  /* Video öğeleri: her yeni kaynak (loadstart) sonrasındaki ilk sunulan kare + bekleme (stall) aralıkları. */
  const tracked = new WeakSet();
  const track = el => {
    if (tracked.has(el)) return;
    tracked.add(el);
    const v = {id: B.videos.length, el, loads: [], waits: [], created: performance.now()};
    B.videos.push(v);
    const armFrame = load => {
      if (!el.requestVideoFrameCallback) return;
      el.requestVideoFrameCallback((now, meta) => {
        load.firstFrame = meta.expectedDisplayTime || now;
        load.presentation = meta.presentationTime || now;
        load.width = meta.width;
        load.height = meta.height;
        load.mediaTime = meta.mediaTime;
      });
    };
    const startLoad = () => {
      const load = {at: performance.now(), src: el.currentSrc || el.src || '', firstFrame: null, playingAt: null};
      v.loads.push(load);
      armFrame(load);
    };
    el.addEventListener('loadstart', startLoad);
    if (el.currentSrc || el.src) startLoad();
    el.addEventListener('playing', () => {
      const load = v.loads[v.loads.length - 1];
      if (load && load.playingAt == null) load.playingAt = performance.now();
      const w = v.waits[v.waits.length - 1];
      if (w && w.end == null) w.end = performance.now();
    });
    el.addEventListener('waiting', () => {
      const w = v.waits[v.waits.length - 1];
      if (!w || w.end != null) v.waits.push({start: performance.now(), end: null, at: el.currentTime});
    });
    // Bekleme bazen 'playing' olmadan, zaman ilerleyince biter.
    el.addEventListener('timeupdate', () => {
      const w = v.waits[v.waits.length - 1];
      if (w && w.end == null && !el.paused && el.readyState >= 3) w.end = performance.now();
    });
  };
  const scan = () => document.querySelectorAll('video').forEach(track);
  new MutationObserver(scan).observe(document, {childList: true, subtree: true});
  document.addEventListener('DOMContentLoaded', scan);

  /** Oynatıcının asıl videosu: en büyük görünür alanlı video. */
  B.mainVideo = () => {
    let best = null;
    let area = 0;
    for (const v of B.videos) {
      if (!v.el.isConnected) continue;
      const r = v.el.getBoundingClientRect();
      const a = r.width * r.height;
      if (a > area) {
        area = a;
        best = v;
      }
    }
    return best;
  };
  B.arm = label => {
    B.armed = label;
    delete B.actions[label];
  };
  /** Eylemden sonra yeni kaynak yükleyip ilk kareyi sunan video (yoksa null). */
  B.firstFrameAfter = label => {
    const t0 = B.actions[label];
    if (t0 == null) return null;
    let best = null;
    for (const v of B.videos)
      for (const l of v.loads)
        if (l.at >= t0 && l.firstFrame != null && (!best || l.firstFrame < best.firstFrame)) best = {...l, video: v.id};
    return best && {t0, ...best, ms: best.firstFrame - t0, playingMs: best.playingAt != null ? best.playingAt - t0 : null};
  };
  B.snapshot = () => {
    const v = B.mainVideo();
    const el = v?.el;
    let forward = null;
    let back = null;
    let total = 0;
    if (el) {
      const t = el.currentTime;
      for (let i = 0; i < el.buffered.length; i++) {
        const s = el.buffered.start(i);
        const e = el.buffered.end(i);
        total += e - s;
        if (t >= s - 0.1 && t <= e + 0.1) {
          forward = Math.max(0, e - t);
          back = Math.max(0, t - s);
        }
      }
    }
    const q = el?.getVideoPlaybackQuality?.();
    return {
      at: performance.now(),
      video: v ? v.id : null,
      currentTime: el?.currentTime ?? null,
      paused: el?.paused ?? null,
      width: el?.videoWidth ?? null,
      height: el?.videoHeight ?? null,
      dropped: q?.droppedVideoFrames ?? null,
      total: q?.totalVideoFrames ?? null,
      forward,
      back,
      bufferedTotal: el ? total : null,
      commits: B.commits,
    };
  };
})();
