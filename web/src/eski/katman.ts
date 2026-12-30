/**
 * Açılır pencerelerin eski motor karşılığı: Popover API yoksa kendisi, CSS çapa konumlaması
 * yoksa yalnız yerleşimi tamamlanır. Hangi kenara yaslanacağını `.eski.css` içindeki
 * `--ec-t / b / s / e` işaretleri söyler (dis: çapanın dışına, ic: kenarıyla aynı hizaya).
 */
type Source = {source?: HTMLElement};
type PopoverProto = HTMLElement & {showPopover?: (options?: Source) => void; hidePopover?: () => void};

const EDGE = 8;
const OPEN = 'data-ec-acik';

export interface Box {left: number; top: number; right: number; bottom: number; width: number; height: number}
export type Marks = Record<'t' | 'b' | 's' | 'e', string>;

/** Katmanın ekrandaki yeri: istenen kenarda yer yoksa karşıya geçer, ekrandan taşmaz. */
export function placeBeside(anchor: Box, size: {width: number; height: number}, marks: Marks, gap: number,
  view: {width: number; height: number}): {left: number; top: number} {
  const axis = (start: string, end: string, a0: number, a1: number, length: number, limit: number, fallbackOutside: boolean) => {
    let at: number;
    if (start === 'dis' || end === 'dis' || fallbackOutside) {
      const after = a1 + gap;
      const before = a0 - gap - length;
      const wantsAfter = end !== 'dis';
      const fitsAfter = after + length <= limit - EDGE;
      const fitsBefore = before >= EDGE;
      if (wantsAfter) at = fitsAfter || (!fitsBefore && limit - a1 >= a0) ? after : before;
      else at = fitsBefore || (!fitsAfter && a0 > limit - a1) ? before : after;
    } else if (start === 'ic') at = a0;
    else if (end === 'ic') at = a1 - length;
    else at = (a0 + a1 - length) / 2;
    return Math.round(Math.max(EDGE, Math.min(at, limit - length - EDGE)));
  };
  const sideways = marks.s === 'dis' || marks.e === 'dis';
  const vertical = marks.t || marks.b;
  return {
    left: axis(marks.s, marks.e, anchor.left, anchor.right, size.width, view.width, false),
    top: axis(marks.t, marks.b, anchor.top, anchor.bottom, size.height, view.height, !sideways && !vertical),
  };
}

const open: HTMLElement[] = [];
const anchors = new Map<HTMLElement, HTMLElement>();
const stops = new Map<HTMLElement, () => void>();
const invokers = new Map<HTMLElement, HTMLElement>();

/** React, tanınmayan stil adlarını düz özellik olarak yazar; çapa adı oradan okunur. */
const styleName = (el: HTMLElement, name: string) => (el.style as unknown as Record<string, string | undefined>)[name] ?? '';

function findAnchor(el: HTMLElement, source?: HTMLElement): HTMLElement | null {
  const wanted = styleName(el, 'positionAnchor');
  if (!wanted) return null;
  const has = (node: HTMLElement) => styleName(node, 'anchorName').split(',').some(name => name.trim() === wanted);
  if (source && has(source)) return source;
  for (const node of Array.from(document.querySelectorAll<HTMLElement>('body *'))) if (node.style && has(node)) return node;
  return source ?? null;
}

function place(el: HTMLElement) {
  const anchor = anchors.get(el);
  if (!anchor || !el.isConnected) return;
  const a = anchor.getBoundingClientRect();
  const set = (name: string, value: string) => el.style.setProperty(name, value, 'important');
  el.style.setProperty('--ec-w', `${a.width}px`);
  el.style.setProperty('--ec-h', `${a.height}px`);
  el.style.removeProperty('margin');
  const style = getComputedStyle(el);
  const gap = Math.max(0, ...[style.marginTop, style.marginBottom, style.marginLeft, style.marginRight].map(v => parseFloat(v) || 0));
  const mark = (side: string) => style.getPropertyValue(`--ec-${side}`).trim();
  const marks = {t: mark('t'), b: mark('b'), s: mark('s'), e: mark('e')};
  set('margin', '0');
  set('right', 'auto');
  set('bottom', 'auto');
  const at = placeBeside(a, {width: el.offsetWidth, height: el.offsetHeight}, marks, Math.min(gap, 24),
    {width: document.documentElement.clientWidth, height: window.innerHeight});
  set('left', `${at.left}px`);
  set('top', `${at.top}px`);
}

const raised = new Map<HTMLElement, () => void>();

/** Gerçek üst katman yok: pencereyi saran katmanlar da açık kaldığı sürece öne alınır. */
function raise(el: HTMLElement) {
  const undo: (() => void)[] = [];
  for (let up = el.parentElement; up && up !== document.body && up.tagName !== 'DIALOG'; up = up.parentElement) {
    const node = up;
    const {zIndex, position} = node.style;
    if (getComputedStyle(node).position === 'static') node.style.position = 'relative';
    node.style.zIndex = '2147480000';
    undo.push(() => {
      node.style.zIndex = zIndex;
      node.style.position = position;
    });
  }
  raised.set(el, () => undo.forEach(back => back()));
}

function follow(el: HTMLElement, source?: HTMLElement) {
  const anchor = findAnchor(el, source);
  if (!anchor) return;
  anchors.set(el, anchor);
  place(el);
  let frame = 0;
  const again = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => place(el));
  };
  const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(again) : null;
  watch?.observe(el);
  window.addEventListener('scroll', again, true);
  window.addEventListener('resize', again);
  stops.set(el, () => {
    cancelAnimationFrame(frame);
    watch?.disconnect();
    window.removeEventListener('scroll', again, true);
    window.removeEventListener('resize', again);
    anchors.delete(el);
    for (const name of ['margin', 'left', 'top', 'right', 'bottom']) el.style.removeProperty(name);
  });
}

function release(el: HTMLElement) {
  stops.get(el)?.();
  stops.delete(el);
}

function announce(el: HTMLElement, type: 'beforetoggle' | 'toggle', isOpen: boolean): boolean {
  const event = new Event(type, {cancelable: type === 'beforetoggle' && isOpen});
  Object.defineProperty(event, 'newState', {value: isOpen ? 'open' : 'closed'});
  Object.defineProperty(event, 'oldState', {value: isOpen ? 'closed' : 'open'});
  return el.dispatchEvent(event);
}

const isAuto = (el: HTMLElement) => el.getAttribute('popover') !== 'manual';
/** `inner`, `outer` içinden mi açıldı (DOM'da içinde ya da düğmesi içinde)? */
const isNested = (outer: HTMLElement, inner: HTMLElement): boolean => {
  if (outer.contains(inner)) return true;
  const from = invokers.get(inner);
  return !!from && outer.contains(from);
};

function hide(el: HTMLElement) {
  const at = open.indexOf(el);
  if (at < 0) return;
  open.splice(at, 1);
  // İçinden açılanlar da kapanır.
  for (const other of open.slice(at)) if (isAuto(other) && isNested(el, other)) hide(other);
  announce(el, 'beforetoggle', false);
  const back = invokers.get(el);
  const hadFocus = el.contains(document.activeElement);
  invokers.delete(el);
  el.removeAttribute(OPEN);
  raised.get(el)?.();
  raised.delete(el);
  release(el);
  if (hadFocus && back?.isConnected) back.focus({preventScroll: true});
  setTimeout(() => announce(el, 'toggle', false), 0);
}

function show(el: HTMLElement, source?: HTMLElement) {
  for (const gone of open.filter(other => !other.isConnected)) hide(gone);
  if (open.includes(el)) return;
  if (!announce(el, 'beforetoggle', true) || !el.isConnected) return;
  const from = source ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  if (from) invokers.set(el, from);
  if (isAuto(el)) for (const other of open.slice().reverse()) if (isAuto(other) && !isNested(other, el)) hide(other);
  open.push(el);
  el.setAttribute(OPEN, '');
  raise(el);
  follow(el, source);
  el.querySelector<HTMLElement>('[autofocus]')?.focus();
  setTimeout(() => announce(el, 'toggle', true), 0);
}

export function installLayers() {
  const proto = HTMLElement.prototype as PopoverProto;
  const nativeShow = proto.showPopover;
  if ('showPopover' in proto && nativeShow) {
    if (window.CSS?.supports?.('anchor-name', '--a')) return;
    proto.showPopover = function (this: HTMLElement, options?: Source) {
      nativeShow.call(this, options);
      release(this);
      follow(this, options?.source);
    };
    // Dışarı dokununca tarayıcı kendisi kapatır; izleme de o zaman biter.
    document.addEventListener('toggle', event => {
      if ((event as Event & {newState?: string}).newState === 'closed') release(event.target as HTMLElement);
    }, true);
    return;
  }
  // Tarayıcının açılır pencereye verdiği hazır stiller; en başa konur ki uygulamanınkiler geçsin.
  const base = document.createElement('style');
  base.textContent = `[popover]{position:fixed;top:0;right:0;bottom:0;left:0;width:-webkit-fit-content;width:fit-content;height:-webkit-fit-content;height:fit-content;margin:auto;overflow:auto;z-index:2147480000;--ec-t:;--ec-b:;--ec-s:;--ec-e:}
[popover]:not([${OPEN}]){display:none!important}
dialog[open]{top:0;bottom:0}
html[data-theme=dark]{background:#121212;color:#fff}`;
  document.head.insertBefore(base, document.head.firstChild);
  Object.assign(proto, {
    showPopover(this: HTMLElement, options?: Source) { show(this, options?.source); },
    hidePopover(this: HTMLElement) { hide(this); },
    togglePopover(this: HTMLElement, force?: boolean) {
      const next = typeof force === 'boolean' ? force : !open.includes(this);
      if (next) show(this);
      else hide(this);
      return next;
    },
  });
  // Dışarı dokunma, tarayıcınınki gibi parmak kalkarken kapatır; kapanan menünün düğmesi sonra yine açabilir.
  document.addEventListener('pointerup', event => {
    const target = event.target as Node;
    const keep = new Set<HTMLElement>();
    for (const el of open.slice().reverse()) {
      if (el.contains(target) || Array.from(keep).some(inner => isNested(el, inner))) keep.add(el);
      else if (isAuto(el)) hide(el);
    }
  }, true);
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    const top = open.filter(isAuto).pop();
    if (!top) return;
    event.preventDefault();
    hide(top);
  });
}
