/**
 * Kartın büyüyüp sayfaya dönüştüğü geçiş (iOS'ta uygulama açılır gibi).
 *
 * Dokunulan kartın kopyası, açılan sayfanın içinde kartın tam yerinden başlar; sayfa
 * bir yayla ekranı kaplarken kopya sayfanın kendisine karışır. Kapanınca aynı yol geri
 * yürünür ve kart yerine oturur. Yay her karede ilerletildiği için geçiş yarıda
 * döndürülebilir: hız korunur, kesinti ya da baştan başlama olmaz.
 *
 * Çerçeveden bağımsızdır; React arayüzü ve SolidJS TV arayüzü ortak kullanır.
 * Kartın görsel çerçevesi `data-morph` taşır (`scene`: vitrin görseli, kopyası alınmaz).
 */

interface Box {x: number; y: number; w: number; h: number}
interface Source {element: HTMLElement; box: Box; radius: number; copy: HTMLElement | null; at: number}

/** Tıklamayla sayfanın açılması arasında geçebilecek en uzun süre (sayfanın kodu ilk kez inerken). */
const SOURCE_TTL_MS = 4000;
/** Yay: ~0,4 sn'de oturur, sonunda belli belirsiz esner. */
const OMEGA = 15.5;
const DAMPING = 0.88;
/** Geç kalan kare geçişi ileri sıçratmaz, kaldığı yerden sürdürür. */
const MAX_FRAME_S = 1 / 30;
/** Büyük görsel bu sürede gelmezse kartın kopyası yine de sayfaya karışır. */
const ARTWORK_WAIT_MS = 450;

let last: Source | null = null;
const open: Morph[] = [];

const boxOf = (element: Element): Box => {
  const r = element.getBoundingClientRect();
  return {x: r.left, y: r.top, w: r.width, h: r.height};
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (n: number) => Math.min(1, Math.max(0, n));

/** Yayı bir adım ilerletir; hız dışarıda tutulduğu için hedef yolda değişebilir. */
export function springStep(position: number, velocity: number, target: number, dt: number): [number, number] {
  const steps = Math.max(1, Math.ceil(dt / 0.004));
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    velocity += (-OMEGA * OMEGA * (position - target) - 2 * DAMPING * OMEGA * velocity) * h;
    position += velocity * h;
  }
  return [position, velocity];
}

/** Basılan öğeye ait tek görsel çerçeve; birden çok kart varsa hangisi olduğu bilinemez. */
function frameOf(start: Element | null): HTMLElement | null {
  let element = start;
  for (; element && element !== document.body; element = element.parentElement) {
    if (element.matches('[data-morph]')) return element as HTMLElement;
    const frames = element.querySelectorAll<HTMLElement>('[data-morph]');
    if (frames.length) return frames.length === 1 ? frames[0] : null;
  }
  return null;
}

/**
 * Kopyadaki görseller ekrandakinden çizilir: yeniden yüklenmez, ilk karede hazırdır.
 * Kopya kartın dışında durduğu için kartı dolduran görselin yerleşimi üstüne yazılır.
 */
function paintImages(original: HTMLElement, copy: HTMLElement, box: Box) {
  const images = original.querySelectorAll('img');
  copy.querySelectorAll('img').forEach((img, i) => {
    const source = images[i];
    const style = getComputedStyle(source);
    let node: HTMLElement = img;
    if (source.complete && source.naturalWidth > 0) {
      const canvas = document.createElement('canvas');
      const shrink = Math.min(1, 1000 / Math.max(source.naturalWidth, source.naturalHeight));
      canvas.width = Math.round(source.naturalWidth * shrink);
      canvas.height = Math.round(source.naturalHeight * shrink);
      canvas.getContext('2d')?.drawImage(source, 0, 0, canvas.width, canvas.height);
      canvas.className = img.className;
      img.replaceWith(canvas);
      node = canvas;
    }
    Object.assign(node.style, {objectFit: style.objectFit, objectPosition: style.objectPosition, opacity: '1', transition: 'none', animation: 'none'});
    const size = boxOf(source);
    if (size.w >= box.w * 0.9 && size.h >= box.h * 0.9) {
      Object.assign(node.style, {position: 'absolute', inset: '0', width: '100%', height: '100%', maxWidth: 'none'});
    }
  });
}

function capture(target: EventTarget | null): Source | null {
  const element = target instanceof Element ? frameOf(target) : null;
  if (!element) return null;
  const box = boxOf(element);
  if (box.w < 8 || box.h < 8) return null;
  let copy: HTMLElement | null = null;
  if (element.dataset.morph !== 'scene') {
    // Kart hemen sökülebilir (arama penceresi, önizleme): kopya basıldığı anda alınır.
    copy = element.cloneNode(true) as HTMLElement;
    paintImages(element, copy, box);
    copy.removeAttribute('data-morph');
    copy.removeAttribute('id');
    copy.querySelectorAll('button, iframe').forEach(node => node.remove());
  }
  return {element, box, copy, radius: parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0, at: performance.now()};
}

if (typeof window !== 'undefined') {
  // Uygulamanın kendi tıklama işinden önce: kart hâlâ yerindeyken ölçülür.
  window.addEventListener('click', event => { last = capture(event.target); }, true);
  // TV: kumandanın OK tuşu tıklama üretmez, odak `data-focused` ile gösterilir.
  window.addEventListener('keydown', event => {
    if (event.repeat || (event.key !== 'Enter' && event.key !== 'OK' && event.key !== 'Select')) return;
    const focused = [...document.querySelectorAll('[data-focused=true]')].pop();
    if (focused) last = capture(focused);
  }, true);
}

export interface MorphOptions {
  /** Kartların `data-media-url` değeri: ilk kart söküldüyse dönüşte aynı içeriğin kartı bulunur. */
  mediaUrl?: string;
  /** Kartın üstüne oturacağı bölge ve büyük görseli. */
  hero?: string;
  /** Kendi içinde kayan öğe. */
  scroller?: string;
  onSettled?: () => void;
  /** Dokunmatikte sayfa başındayken aşağı çekip bırakınca. Verilmezse çekme kapalıdır. */
  onPull?: () => void;
  /** Çekilince alttaki bütün sayfalar mı kapanır. */
  isPullWhole?: () => boolean;
  /** Geçişsiz açılır (oynatıcıdan geri dönen sayfa); kapanışı yine karta döner. */
  isInstant?: boolean;
  isReduced?: boolean;
}

const prefersStill = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

function isOnScreen(element: HTMLElement | null | undefined): element is HTMLElement {
  if (!element?.isConnected) return false;
  const b = boxOf(element);
  const width = Math.min(b.x + b.w, window.innerWidth) - Math.max(b.x, 0);
  const height = Math.min(b.y + b.h, window.innerHeight) - Math.max(b.y, 0);
  return b.w > 8 && b.h > 8 && width > b.w * 0.4 && height > b.h * 0.4;
}

export class Morph {
  private position = 0;
  private velocity = 0;
  private target = 1;
  private frame = 0;
  private previous = 0;
  private started = 0;
  private reveal = 0;
  private isSettled = false;
  private done: (() => void) | null = null;
  private home: HTMLElement | null;
  private box: Box | null;
  private radius: number;
  private copy: HTMLElement | null;
  private isScene: boolean;
  private region: {anchorY: number; height: number} | null = null;
  private dim: Animation | null = null;
  private isWhole = false;
  private isArranged = false;
  private pull: {x: number; y: number; at: number; lastY: number; speed: number; isActive: boolean} | null = null;

  constructor(private surface: HTMLElement, private options: MorphOptions = {}) {
    const source = last && performance.now() - last.at < SOURCE_TTL_MS ? last : null;
    // `last` burada silinmez: Suspense sayfayı açılırken bir kez söküp yeniden kurar, ikincisi de kartı bulmalı.
    this.home = source?.element ?? null;
    this.box = source?.box ?? null;
    this.radius = source?.radius ?? 0;
    this.copy = source?.copy ?? null;
    this.isScene = Boolean(source && !source.copy);
    open.push(this);
    surface.style.animation = 'none';
    surface.addEventListener('pointerdown', this.catch, true);
    if (options.onPull) {
      surface.addEventListener('touchstart', this.pullStart, {passive: true});
      surface.addEventListener('touchmove', this.pullMove, {passive: false});
      surface.addEventListener('touchend', this.pullEnd);
      surface.addEventListener('touchcancel', this.pullEnd);
    }
    if (options.isInstant || options.isReduced || prefersStill()) {
      this.settle();
      return;
    }
    // Oynatıcıdan dönüş gibi kartsız açılışlarda sayfa yalnız öne gelir.
    this.prepare();
    this.paint();
    this.run();
  }

  /** Geri küçülür, kart yerine oturunca `done` çağrılır. `isWhole`: altındaki sayfalar da kapanıyor. */
  close(done: () => void, isWhole = false) {
    if (this.done) return;
    this.done = done;
    if (this.options.isReduced || prefersStill()) {
      this.finish();
      return;
    }
    if (!this.isArranged) this.arrange(isWhole);
    this.isArranged = false;
    this.target = 0;
    this.run();
  }

  /** Dönülecek kartı bulur ve sayfayı küçülmeye hazırlar. */
  private arrange(isWhole: boolean) {
    last = null;
    const root = isWhole ? open[0] : this;
    this.isWhole = isWhole && root !== this;
    if (this.isWhole) {
      for (const other of open) if (other !== this) other.surface.style.visibility = 'hidden';
      root.showHome();
    }
    let home = isOnScreen(root.home) ? root.home : null;
    if (!home && root.options.mediaUrl) {
      home = [...document.querySelectorAll<HTMLElement>(`[data-media-url="${CSS.escape(root.options.mediaUrl)}"]`)]
        .map(card => card.querySelector<HTMLElement>('[data-morph]')).find(isOnScreen) ?? null;
    }
    if (home !== this.home || this.isSettled) {
      this.showHome();
      this.home = home;
      this.isScene = home?.dataset.morph === 'scene';
      this.box = home && boxOf(home);
      this.radius = home ? parseFloat(getComputedStyle(home).borderTopLeftRadius) || 0 : 0;
      if (home && !this.isScene) {
        this.copy?.remove();
        this.copy = capture(home)?.copy ?? null;
      } else if (!home) {
        this.copy?.remove();
        this.copy = null;
      }
      this.region = null;
    }
    this.reveal = 1;
    if (this.isSettled) {
      this.isSettled = false;
      this.position = 1;
      this.velocity = 0;
    }
    this.prepare();
  }

  private pullStart = (event: TouchEvent) => {
    const touch = event.touches[0];
    const scroller = this.options.scroller ? this.surface.querySelector(this.options.scroller) : null;
    const isFree = event.touches.length === 1 && this.isSettled && !this.done && (scroller?.scrollTop ?? 0) <= 0;
    this.pull = isFree ? {x: touch.clientX, y: touch.clientY, at: event.timeStamp, lastY: touch.clientY, speed: 0, isActive: false} : null;
  };

  /** Sayfa parmağın altında kartına doğru küçülür. */
  private pullMove = (event: TouchEvent) => {
    const pull = this.pull;
    if (!pull) return;
    const {clientX, clientY} = event.touches[0];
    const down = clientY - pull.y;
    if (!pull.isActive) {
      if (Math.abs(down) < 8 && Math.abs(clientX - pull.x) < 8) return;
      if (down <= 0 || down < Math.abs(clientX - pull.x) * 1.3 || !event.cancelable || prefersStill()) {
        this.pull = null;
        return;
      }
      pull.isActive = true;
      this.isArranged = true;
      this.arrange(this.options.isPullWhole?.() ?? false);
    }
    event.preventDefault();
    const elapsed = Math.max(1, event.timeStamp - pull.at);
    pull.speed = mix(pull.speed, (clientY - pull.lastY) / elapsed, 0.5);
    pull.at = event.timeStamp;
    pull.lastY = clientY;
    this.position = 1 - Math.min(0.5, Math.max(0, (down / window.innerHeight) * 0.8));
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.paint());
  };

  private pullEnd = (event: TouchEvent) => {
    const pull = this.pull;
    this.pull = null;
    if (!pull?.isActive) return;
    this.velocity = (-pull.speed * 800) / window.innerHeight;
    const isDismissed = event.type === 'touchend' && (pull.lastY - pull.y > window.innerHeight * 0.16 || pull.speed > 0.6) && pull.speed > -0.2;
    if (isDismissed) {
      this.options.onPull?.();
      return;
    }
    this.isArranged = false;
    for (const other of open) other.surface.style.visibility = '';
    this.target = 1;
    this.run();
  };

  /** Sayfa başka yoldan kapandı (oynatıcı, arama): iz bırakmadan çekilir. */
  dispose() {
    cancelAnimationFrame(this.frame);
    this.dim?.cancel();
    this.copy?.remove();
    this.showHome();
    this.surface.removeEventListener('pointerdown', this.catch, true);
    this.surface.removeEventListener('touchstart', this.pullStart);
    this.surface.removeEventListener('touchmove', this.pullMove);
    this.surface.removeEventListener('touchend', this.pullEnd);
    this.surface.removeEventListener('touchcancel', this.pullEnd);
    const at = open.indexOf(this);
    if (at >= 0) open.splice(at, 1);
  }

  /** Küçülürken sayfaya dokunulursa yeniden açılır. */
  private catch = (event: PointerEvent) => {
    if (!this.done || this.isWhole) return;
    event.preventDefault();
    event.stopPropagation();
    this.done = null;
    this.target = 1;
  };

  private showHome() {
    if (this.home) this.home.style.visibility = '';
  }

  private prepare() {
    const {surface, home, copy, box} = this;
    surface.style.transformOrigin = '0 0';
    surface.style.willChange = 'transform, clip-path';
    surface.style.transition = 'none';
    if (copy && box) {
      Object.assign(copy.style, {
        position: 'absolute', inset: 'auto', left: '0', top: '0', margin: '0', zIndex: '50', pointerEvents: 'none',
        width: `${box.w}px`, height: `${box.h}px`, maxWidth: 'none', aspectRatio: 'auto', borderRadius: '0', boxShadow: 'none',
        overflow: 'hidden', transformOrigin: '0 0', transition: 'none', animation: 'none', visibility: 'visible', willChange: 'transform, opacity',
      });
      copy.setAttribute('aria-hidden', 'true');
      copy.inert = true;
      surface.append(copy);
      if (home) home.style.visibility = 'hidden';
    }
    if (surface instanceof HTMLDialogElement && !this.dim) {
      try {
        this.dim = surface.animate({opacity: [0, 1]}, {duration: 1000, fill: 'both', pseudoElement: '::backdrop'});
        this.dim.pause();
      } catch {
        /* eski WebView: arka plan kararmadan sürer */
      }
    }
  }

  private run() {
    cancelAnimationFrame(this.frame);
    this.previous = 0;
    this.frame = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    if (!this.previous) {
      this.previous = now - 1000 / 60;
      this.started ||= now;
    }
    const dt = Math.min(MAX_FRAME_S, (now - this.previous) / 1000);
    this.previous = now;
    [this.position, this.velocity] = springStep(this.position, this.velocity, this.target, dt);
    if (this.reveal < 1 && this.position > 0.15) {
      const image = this.options.hero ? this.surface.querySelector<HTMLImageElement>(`${this.options.hero} > img`) : null;
      if ((image?.complete && image.naturalWidth > 0) || now - this.started > ARTWORK_WAIT_MS) {
        this.reveal = Math.min(1, this.reveal + dt / 0.18);
      }
    }
    // Kart bu sırada kımıldadıysa (odak büyümesi, kayma) yeni yerine döner.
    if (this.target === 0 && this.home?.isConnected) this.box = boxOf(this.home);
    if (Math.abs(this.position - this.target) < 0.002 && Math.abs(this.velocity) < 0.06 && (this.target === 0 || this.reveal === 1 || !this.copy)) {
      this.position = this.target;
      this.paint();
      if (this.target === 1) this.settle();
      else this.finish();
      return;
    }
    this.paint();
    this.frame = requestAnimationFrame(this.tick);
  };

  private measure() {
    if (this.region) return this.region;
    const height = window.innerHeight;
    const hero = this.options.hero ? this.surface.querySelector<HTMLElement>(this.options.hero) : null;
    const scroller = this.options.scroller ? this.surface.querySelector<HTMLElement>(this.options.scroller) : null;
    const heroHeight = hero?.offsetHeight ?? 0;
    const scrolled = scroller?.scrollTop ?? 0;
    // Aşağı kaydırılmışken ekranda duran kısım küçülür; sayfa başa sıçramaz.
    const usesHero = heroHeight > 0 && scrolled < heroHeight * 0.4;
    const region = usesHero
      ? {anchorY: Math.min(heroHeight, height) / 2 - scrolled, height: Math.min(heroHeight, height)}
      : {anchorY: height / 2, height};
    // Pencere (dialog) ilk karede henüz yerleşmemiş olabilir; o zaman sonraki karede ölçülür.
    if (heroHeight > 0 || !hero) this.region = region;
    return region;
  }

  private paint() {
    const {surface, copy, box} = this;
    const p = this.position;
    const W = window.innerWidth;
    const H = window.innerHeight;
    if (this.dim) this.dim.currentTime = clamp(p) * 1000;
    if (!box) {
      const s = mix(0.94, 1, p);
      surface.style.transform = `translate3d(${(W * (1 - s)) / 2}px, ${(H * (1 - s)) / 2}px, 0) scale(${s})`;
      surface.style.opacity = String(clamp(p * 1.6));
      return;
    }
    surface.style.opacity = '';
    const region = this.measure();
    const small = Math.max(box.w / W, box.h / region.height);
    const s = mix(small, 1, p);
    const tx = mix(box.x + box.w / 2 - (small * W) / 2, 0, p);
    const ty = mix(box.y + box.h / 2 - small * region.anchorY, 0, p);
    // Ekranda görünen pencere: karttan tam ekrana.
    const left = (mix(box.x, 0, p) - tx) / s;
    const top = (mix(box.y, 0, p) - ty) / s;
    const width = mix(box.w, W, p) / s;
    const height = mix(box.h, H, p) / s;
    surface.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${s})`;
    surface.style.clipPath =
      `inset(${top}px ${W - left - width}px ${H - top - height}px ${left}px round ${Math.max(0, mix(this.radius, 0, p)) / s}px)`;
    if (copy) {
      const cover = Math.max(width / box.w, height / box.h);
      copy.style.transform =
        `translate3d(${left + (width - box.w * cover) / 2}px, ${top + (height - box.h * cover) / 2}px, 0) scale(${cover})`;
      copy.style.opacity = String(Math.max(1 - clamp((p - 0.12) / 0.5), 1 - this.reveal));
    }
  }

  private settle() {
    this.isSettled = true;
    last = null;
    this.position = 1;
    this.velocity = 0;
    this.copy?.remove();
    for (const name of ['transform', 'transform-origin', 'clip-path', 'will-change', 'opacity', 'transition']) {
      this.surface.style.removeProperty(name);
    }
    this.options.onSettled?.();
  }

  private finish() {
    this.showHome();
    const done = this.done;
    this.done = null;
    cancelAnimationFrame(this.frame);
    done?.();
  }
}
