/**
 * Uyumlu çekirdek: eski Android WebView ve tarayıcılarda uygulamanın açılmasını sağlar.
 *
 * - Eksik JavaScript işlevleri tamamlanır (yalnız yoksa).
 * - Güncel CSS'i anlamayan motorda stil dosyalarının `.eski.css` kopyaları yüklenir
 *   (scripts/eski/css.ts derlemede üretir). Güncel motorlar hiçbir ek dosya indirmez.
 * - Açılır pencere (popover) ve çapa konumlaması katman.ts ile tamamlanır.
 *
 * main.tsx'in ilk içe aktarmasıdır; başka hiçbir modüle dayanmamalı.
 */

type Loose = Record<string, unknown>;

/** Yoksa ekler; varsa tarayıcınınkine dokunmaz. */
function fill(target: object, name: string, value: unknown) {
  if ((target as Loose)[name] === undefined) {
    Object.defineProperty(target, name, {value, configurable: true, writable: true});
  }
}

export function installPolyfills() {
  fill(window, 'globalThis', window);
  fill(window, 'queueMicrotask', (task: () => void) => {
    Promise.resolve().then(task).catch(error => setTimeout(() => { throw error; }));
  });
  fill(window, 'structuredClone', (value: unknown) => (value === undefined ? value : JSON.parse(JSON.stringify(value))));
  // Zayıf başvuru yoksa güçlüsü iş görür; nesneler ekran kapanınca zaten bırakılıyor.
  fill(window, 'WeakRef', class {
    private held: unknown;
    constructor(value: unknown) { this.held = value; }
    deref() { return this.held; }
  });
  fill(Object, 'fromEntries', (entries: Iterable<[string, unknown]>) => {
    const out: Loose = {};
    for (const [key, value] of Array.from(entries)) out[key] = value;
    return out;
  });
  fill(Object, 'hasOwn', (target: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(target, key));
  fill(Promise, 'allSettled', (items: Iterable<unknown>) => Promise.all(Array.from(items, item => Promise.resolve(item).then(
    value => ({status: 'fulfilled', value}), reason => ({status: 'rejected', reason})))));

  const at = function (this: ArrayLike<unknown>, index: number) {
    const i = Math.trunc(index) || 0;
    return this[i < 0 ? this.length + i : i];
  };
  fill(Array.prototype, 'at', at);
  fill(String.prototype, 'at', at);
  fill(Array.prototype, 'flat', function flat(this: unknown[], depth = 1): unknown[] {
    return this.reduce<unknown[]>((out, item) => out.concat(
      Array.isArray(item) && depth > 1 ? (flat as (this: unknown[], d: number) => unknown[]).call(item, depth - 1) : item), []);
  });
  fill(Array.prototype, 'flatMap', function (this: unknown[], make: (item: unknown, i: number, all: unknown[]) => unknown, self?: unknown) {
    return this.reduce<unknown[]>((out, item, i) => out.concat(make.call(self, item, i, this)), []);
  });
  fill(Array.prototype, 'findLast', function (this: unknown[], test: (item: unknown, i: number, all: unknown[]) => unknown) {
    for (let i = this.length - 1; i >= 0; i--) if (test(this[i], i, this)) return this[i];
    return undefined;
  });
  fill(Array.prototype, 'toSorted', function (this: unknown[], order?: (a: unknown, b: unknown) => number) { return this.slice().sort(order); });
  fill(Array.prototype, 'toReversed', function (this: unknown[]) { return this.slice().reverse(); });
  fill(String.prototype, 'replaceAll', function (this: string, find: string | RegExp, value: never) {
    if (find instanceof RegExp) return this.replace(find, value);
    return this.replace(new RegExp(String(find).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), value);
  });
  fill(String.prototype, 'matchAll', function (this: string, find: RegExp | string) {
    const scan = new RegExp(find, find instanceof RegExp ? find.flags : 'g');
    const out: RegExpExecArray[] = [];
    for (let hit = scan.exec(this); hit; hit = scan.exec(this)) {
      out.push(hit);
      if (hit[0] === '') scan.lastIndex++;
    }
    return out[Symbol.iterator]();
  });
  fill(Element.prototype, 'replaceChildren', function (this: Element, ...nodes: (Node | string)[]) {
    while (this.firstChild) this.removeChild(this.firstChild);
    this.append(...nodes);
  });

  fill(AbortSignal, 'timeout', (ms: number) => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), ms);
    return stop.signal;
  });
  fill(AbortSignal, 'any', (signals: AbortSignal[]) => {
    const stop = new AbortController();
    if (signals.some(signal => signal.aborted)) stop.abort();
    else signals.forEach(signal => signal.addEventListener('abort', () => stop.abort(), {once: true, signal: stop.signal} as AddEventListenerOptions));
    return stop.signal;
  });

  // Eski motorda tanınmayan `:popover-open` araması hata fırlatır; işaretli karşılığıyla aranır.
  if (!('showPopover' in HTMLElement.prototype)) {
    for (const name of ['matches', 'closest', 'querySelector', 'querySelectorAll'] as const) {
      for (const proto of [Element.prototype, Document.prototype, DocumentFragment.prototype] as unknown as Record<string, unknown>[]) {
        const own = Object.getOwnPropertyDescriptor(proto, name)?.value as ((selector: string) => unknown) | undefined;
        if (!own) continue;
        proto[name] = function (this: unknown, selector: string) {
          return own.call(this, typeof selector === 'string' && selector.indexOf(':popover-open') >= 0
            ? selector.split(':popover-open').join('[data-ec-acik]') : selector);
        };
      }
    }
  }
}

const supports = (prop: string, value: string) => {
  try {
    return !!window.CSS?.supports?.(prop, value);
  } catch {
    return false;
  }
};

/** Motor, sürümün istediği CSS'i anlamıyor mu? TV arayüzü sade stillerle yazıldığı için daha eskisine iner. */
export function needsOldStyles(tv: boolean): boolean {
  if (tv) return !supports('inset', '0') || !supports('aspect-ratio', '1');
  return !supports('color', 'light-dark(red,red)') || !('showPopover' in HTMLElement.prototype);
}

/** Esnek kutuda `gap` çalışıyor mu? `CSS.supports` ızgaradaki desteği söylediği için ölçülür. */
function hasFlexGap(): boolean {
  const box = document.createElement('i');
  box.style.cssText = 'display:flex;flex-direction:column;row-gap:1px;position:absolute;visibility:hidden';
  box.appendChild(document.createElement('b'));
  box.appendChild(document.createElement('b'));
  document.documentElement.appendChild(box);
  const works = box.scrollHeight === 1;
  document.documentElement.removeChild(box);
  return works;
}

/** Derlemenin eklediği stil bağlantılarını `.eski.css` kopyalarına çevirir. */
function redirectStyles() {
  const swap = (node: unknown) => {
    if (node instanceof HTMLLinkElement && (node.rel === 'stylesheet' || node.as === 'style') && /\/assets\/[^/]+\.css$/.test(node.href)
      && !/\.eski\.css$/.test(node.href)) node.href = node.href.replace(/\.css$/, '.eski.css');
  };
  const append = document.head.appendChild;
  document.head.appendChild = function <T extends Node>(this: HTMLHeadElement, node: T): T {
    swap(node);
    return append.call(this, node) as T;
  };
}

/** Kodun öğeye doğrudan yazdığı `90dvh` gibi değerler de stil dosyalarındaki gibi çevrilir. */
function translateInlineUnits() {
  if (supports('height', '1dvh')) return;
  const proto = CSSStyleDeclaration.prototype;
  const set = proto.setProperty;
  proto.setProperty = function (this: CSSStyleDeclaration, name: string, value: string | null, priority?: string) {
    set.call(this, name, typeof value === 'string' ? value.replace(/(\d)[dsl](v[hw])\b/g, '$1$2') : value, priority ?? '');
  };
}

/** Uygulama yüklenmeden önce çağrılır. Güncel motorda hiçbir şey indirmeden döner. */
export async function prepareEngine(tv: boolean): Promise<void> {
  installPolyfills();
  // Geliştirme sunucusunda kopyalar üretilmez.
  if (import.meta.hot || !needsOldStyles(tv)) return;
  document.documentElement.setAttribute('data-ec', '');
  redirectStyles();
  translateInlineUnits();
  const gap = hasFlexGap();
  const ratio = supports('aspect-ratio', '1');
  if (!tv) (await import('./katman')).installLayers();
  if (!gap || !ratio) (await import('./bosluk')).installLayout({gap: !gap, ratio: !ratio});
}
