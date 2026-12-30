/**
 * Liquid glass: liquidGL'in (naughtyduk/liquidGL, MIT) görünüm tarifi,
 * WebGL ve sayfa kopyası olmadan.
 *
 * liquidGL sayfanın tamamını bir tuvale çizip her değişiklikte yeniden
 * çizer; poster dolu, sürekli değişen bir uygulamada bu ağır ve dış
 * görsellerde CORS'a takılır. Burada aynı kenar kırılması tarayıcının
 * kendi `backdrop-filter`'ı ile yapılır: elemanın boyutunda bir yer
 * değiştirme haritası çizilir (kenarda içe doğru, ortada düz), SVG
 * `feDisplacementMap` arkadaki görüntüyü o haritaya göre büker.
 *
 * Chromium (Windows WebView2, Android WebView) SVG backdrop filtresini
 * destekler; WebKit'te (macOS, Linux) buzlu cam görünümüne düşülür.
 */
import {isLight} from './hafif';


const SVG_NS = 'http://www.w3.org/2000/svg';
let counter = 0;
let host: SVGSVGElement | null = null;

/** SVG filtreli backdrop-filter yalnız Chromium'da çalışır. */
export const supportsRefraction =
  typeof navigator !== 'undefined' && /Chrome\/|Chromium\/|Edg\//.test(navigator.userAgent) && !/Firefox\//.test(navigator.userAgent);

function svgHost(): SVGSVGElement {
  if (host && host.isConnected) return host;
  host = document.createElementNS(SVG_NS, 'svg');
  host.setAttribute('aria-hidden', 'true');
  host.setAttribute('width', '0');
  host.setAttribute('height', '0');
  host.style.position = 'absolute';
  host.style.pointerEvents = 'none';
  document.body.appendChild(host);
  return host;
}

/**
 * Yuvarlak köşeli dikdörtgen için yer değiştirme haritası.
 * R = yatay, G = dikey kayma (128 = yok). Kenara yaklaştıkça içe doğru büyür.
 */
function displacementMap(w: number, h: number, radius: number, bevel: number): string {
  const canvas = document.createElement('canvas');
  // Harita yumuşak; yarım çözünürlük yeter, filtre ölçekler.
  const s = 0.5;
  const cw = Math.max(2, Math.round(w * s));
  const ch = Math.max(2, Math.round(h * s));
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const img = ctx.createImageData(cw, ch);
  const r = Math.min(radius, w / 2, h / 2) * s;
  const b = Math.max(1, bevel * s);
  const hw = cw / 2;
  const hh = ch / 2;
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      // Yuvarlak dikdörtgenin işaretli uzaklığı (içeride negatif).
      const px = x + 0.5 - hw;
      const py = y + 0.5 - hh;
      const qx = Math.abs(px) - (hw - r);
      const qy = Math.abs(py) - (hh - r);
      const ox = Math.max(qx, 0);
      const oy = Math.max(qy, 0);
      const dist = Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
      const inside = -dist; // kenara uzaklık
      let nx = 0;
      let ny = 0;
      if (inside < b) {
        // Normal: kenardan merkeze doğru.
        let gx: number;
        let gy: number;
        if (qx > 0 && qy > 0) {
          const len = Math.hypot(ox, oy) || 1;
          gx = (ox / len) * Math.sign(px);
          gy = (oy / len) * Math.sign(py);
        } else if (qx > qy) {
          gx = Math.sign(px);
          gy = 0;
        } else {
          gx = 0;
          gy = Math.sign(py);
        }
        const t = 1 - Math.max(0, inside) / b;
        const mag = t * t; // kenarda dik, içe doğru sönümlü (liquidGL bevel)
        nx = -gx * mag;
        ny = -gy * mag;
      }
      const i = (y * cw + x) * 4;
      img.data[i] = 128 + nx * 127;
      img.data[i + 1] = 128 + ny * 127;
      img.data[i + 2] = 128;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL();
}

/**
 * Zayıf cihaz: cam efekti (bulanıklık + kırılma) her karede arka planı
 * yeniden işler; düşük bellekli, az çekirdekli ya da veri tasarrufundaki
 * cihazlarda hiç açılmaz. Açıldıktan sonra kare hızı düşerse de kapatılır.
 */
export function isLowEndDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & {deviceMemory?: number; connection?: {saveData?: boolean}};
  if (isLight() || document.documentElement.hasAttribute('data-tv')) return true;
  if (nav.connection?.saveData) return true;
  if (typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 4) return true;
  if (typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency <= 4) return true;
  if (window.matchMedia?.('(prefers-reduced-transparency: reduce)').matches) return true;
  try {
    return localStorage.getItem(LITE_KEY) === '1';
  } catch {
    return false;
  }
}

const LITE_KEY = 'ozgurceizle.liteGlass';

/** Cam efektini kapatır: html[data-lite-glass] düz, saydam olmayan arka plana geçer. */
export function enableLiteGlass(remember = false) {
  document.documentElement.dataset.liteGlass = '';
  if (remember) {
    try {
      localStorage.setItem(LITE_KEY, '1');
    } catch {
      /* depolama yoksa yalnız bu oturum */
    }
  }
}

/**
 * Cam açıkken ilk birkaç saniye kare hızını ölçer; takılma varsa (ortalama
 * 40 fps altı ya da çok sayıda uzun kare) camı kapatır ve bu cihazda hatırlar.
 */
export function watchGlassFrameRate(onSlow: () => void, durationMs = 2500): () => void {
  let frames = 0;
  let long = 0;
  let start = 0;
  let prev = 0;
  let raf = 0;
  const tick = (t: number) => {
    if (!start) start = prev = t;
    else {
      frames++;
      if (t - prev > 50) long++;
      prev = t;
    }
    if (t - start < durationMs) {
      raf = requestAnimationFrame(tick);
      return;
    }
    const fps = (frames * 1000) / (t - start);
    if (fps < 40 || long > 6) onSlow();
  };
  // Açılıştaki ağır işler bitince ölç.
  const timer = window.setTimeout(() => {
    if (document.visibilityState === 'visible') raf = requestAnimationFrame(tick);
  }, 2000);
  return () => {
    window.clearTimeout(timer);
    cancelAnimationFrame(raf);
  };
}

export interface GlassOptions {
  /** Köşe yarıçapı (px). Varsayılan: elemanın border-radius'u. */
  radius?: number;
  /** Kırılmanın etkili olduğu kenar kalınlığı (px). */
  bevel?: number;
  /** Kenarda en çok kaç px bükülür. */
  strength?: number;
  /** Arka plan bulanıklığı (px): liquidGL "frost". */
  frost?: number;
}

/**
 * Elemana kırılan cam arka planı bağlar; boyutu değişince harita yenilenir.
 * Dönen işlev bağı ve filtreyi kaldırır.
 */
export function attachLiquidGlass(el: HTMLElement, opts: GlassOptions = {}): () => void {
  if (!supportsRefraction || typeof ResizeObserver === 'undefined' || document.documentElement.hasAttribute('data-lite-glass')) {
    return () => {};
  }
  const id = `liquid-glass-${++counter}`;
  const filter = document.createElementNS(SVG_NS, 'filter');
  filter.setAttribute('id', id);
  filter.setAttribute('color-interpolation-filters', 'sRGB');
  filter.setAttribute('filterUnits', 'userSpaceOnUse');
  filter.setAttribute('primitiveUnits', 'userSpaceOnUse');
  const image = document.createElementNS(SVG_NS, 'feImage');
  image.setAttribute('result', 'map');
  image.setAttribute('preserveAspectRatio', 'none');
  const blur = document.createElementNS(SVG_NS, 'feGaussianBlur');
  blur.setAttribute('in', 'SourceGraphic');
  blur.setAttribute('result', 'frost');
  const disp = document.createElementNS(SVG_NS, 'feDisplacementMap');
  disp.setAttribute('in', 'frost');
  disp.setAttribute('in2', 'map');
  disp.setAttribute('xChannelSelector', 'R');
  disp.setAttribute('yChannelSelector', 'G');
  filter.append(image, blur, disp);
  svgHost().appendChild(filter);

  let lastKey = '';
  const update = () => {
    const w = Math.round(el.offsetWidth);
    const h = Math.round(el.offsetHeight);
    if (!w || !h) return;
    const radius = opts.radius ?? (parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0);
    const bevel = opts.bevel ?? Math.max(8, Math.min(w, h) * 0.3);
    const key = `${w}x${h}:${radius}:${bevel}`;
    if (key === lastKey) return;
    lastKey = key;
    for (const node of [filter, image]) {
      node.setAttribute('x', '0');
      node.setAttribute('y', '0');
      node.setAttribute('width', String(w));
      node.setAttribute('height', String(h));
    }
    image.setAttribute('href', displacementMap(w, h, radius, bevel));
    blur.setAttribute('stdDeviation', String(opts.frost ?? 2));
    disp.setAttribute('scale', String((opts.strength ?? 18) * 2));
    el.style.setProperty('--liquid-glass-filter', `url(#${id})`);
    el.dataset.liquid = '';
  };
  update();
  const ro = new ResizeObserver(update);
  ro.observe(el);
  return () => {
    ro.disconnect();
    filter.remove();
    el.style.removeProperty('--liquid-glass-filter');
    delete el.dataset.liquid;
  };
}
