/**
 * Zaman çizelgesi önizlemesi: gizli ikinci bir `<video>` istenen saniyeye
 * sarılır, karesi küçük bir tuvale çizilip önbelleğe alınır. HLS'te en düşük
 * kalite kullanılır ve yalnızca fare çizelgenin üstüne gelince yüklenir;
 * oynatıcı kapanınca her şey serbest bırakılır.
 */
import {useEffect, useRef, useState} from 'react';
import type Hls from 'hls.js';

const WIDTH = 192;
const HEIGHT = 108;
/** Aynı kare bu kadar saniyelik dilim için kullanılır. */
const BUCKET_SECONDS = 10;
const MAX_FRAMES = 360;

export interface ThumbnailSource {
  url: string;
  isFile: boolean;
}

class Thumbnailer {
  private video: HTMLVideoElement | null = null;
  private hls: Hls | null = null;
  private canvas = document.createElement('canvas');
  private frames = new Map<number, string>();
  private wanted: number | null = null;
  private busy = false;
  private ready = false;
  private dead = false;
  private listeners = new Set<() => void>();

  constructor(private source: ThumbnailSource) {
    this.canvas.width = WIDTH;
    this.canvas.height = HEIGHT;
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  frame(time: number): string | null {
    return this.frames.get(Math.floor(time / BUCKET_SECONDS)) ?? null;
  }

  request(time: number) {
    if (this.dead) return;
    const bucket = Math.floor(time / BUCKET_SECONDS);
    if (this.frames.has(bucket)) return;
    this.wanted = bucket;
    if (!this.video) this.start();
    else this.pump();
  }

  private start() {
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'auto';
    video.crossOrigin = 'anonymous';
    video.playsInline = true;
    this.video = video;
    video.addEventListener('seeked', () => this.capture());
    video.addEventListener('error', () => this.destroy());
    const onReady = () => {
      this.ready = true;
      this.pump();
    };
    if (this.source.isFile) {
      video.addEventListener('loadedmetadata', onReady, {once: true});
      video.src = this.source.url;
      return;
    }
    void import('hls.js').then(({default: HlsClass}) => {
      if (this.dead) return;
      if (!HlsClass.isSupported()) {
        if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.addEventListener('loadedmetadata', onReady, {once: true});
          video.src = this.source.url;
        }
        return;
      }
      const hls = new HlsClass({
        enableWorker: false,
        startLevel: 0,
        capLevelToPlayerSize: false,
        maxBufferLength: 2,
        maxMaxBufferLength: 4,
        backBufferLength: 0,
        maxBufferSize: 6 * 1000 * 1000,
      });
      this.hls = hls;
      hls.on(HlsClass.Events.MANIFEST_PARSED, () => {
        // Seviyeler bit hızına göre sıralı: 0 en düşük kalite.
        hls.currentLevel = 0;
        hls.autoLevelCapping = 0;
        onReady();
      });
      hls.on(HlsClass.Events.ERROR, (_event, data) => {
        if (data.fatal) this.destroy();
      });
      hls.loadSource(this.source.url);
      hls.attachMedia(video);
    });
  }

  private pump() {
    if (!this.ready || this.busy || this.wanted === null || !this.video) return;
    const bucket = this.wanted;
    this.wanted = null;
    if (this.frames.has(bucket)) return;
    this.busy = true;
    try {
      this.video.currentTime = bucket * BUCKET_SECONDS + BUCKET_SECONDS / 2;
    } catch {
      this.busy = false;
    }
  }

  private capture() {
    const video = this.video;
    if (!video) return;
    const bucket = Math.floor(video.currentTime / BUCKET_SECONDS);
    try {
      const context = this.canvas.getContext('2d');
      if (context && video.videoWidth > 0) {
        context.drawImage(video, 0, 0, WIDTH, HEIGHT);
        this.frames.set(bucket, this.canvas.toDataURL('image/jpeg', 0.6));
        if (this.frames.size > MAX_FRAMES) this.frames.delete(this.frames.keys().next().value as number);
        this.listeners.forEach(fn => fn());
      }
    } catch {
      // Kaynak CORS vermiyorsa tuval okunamaz: önizleme sessizce kapanır.
      this.destroy();
      return;
    }
    this.busy = false;
    this.pump();
  }

  destroy() {
    this.dead = true;
    this.hls?.destroy();
    this.hls = null;
    if (this.video) {
      this.video.removeAttribute('src');
      this.video.load();
    }
    this.video = null;
    this.frames.clear();
    this.listeners.clear();
  }
}

/**
 * Verilen saniyenin küçük resmi; `time` null iken hiçbir şey yüklenmez.
 * Kare hazır değilse null döner ve gelince yeniden çizilir.
 */
export function useThumbnail(source: ThumbnailSource | null, time: number | null): string | null {
  const ref = useRef<Thumbnailer | null>(null);
  const [, setVersion] = useState(0);
  const url = source?.url ?? '';
  const isFile = source?.isFile ?? false;

  useEffect(() => {
    if (!url) return undefined;
    const thumbnailer = new Thumbnailer({url, isFile});
    ref.current = thumbnailer;
    const unsubscribe = thumbnailer.subscribe(() => setVersion(v => v + 1));
    return () => {
      unsubscribe();
      thumbnailer.destroy();
      ref.current = null;
    };
  }, [url, isFile]);

  useEffect(() => {
    if (time !== null) ref.current?.request(time);
  }, [time]);

  return time !== null ? ref.current?.frame(time) ?? null : null;
}
