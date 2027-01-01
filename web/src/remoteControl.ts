/**
 * Yerel ağ (LAN) telefon kumandası / birlikte izle köprüsü ve
 * Android TV sesli arama (`ozgurceizle:voice`) olay dinleyicisi.
 */
import {invoke} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';

import {isTauriRuntime} from './webApi';

export interface RemoteInfo {
  running: boolean;
  url: string;
  address: string;
  pin: string;
  port: number;
}

export interface RemoteCommandPayload {
  action: 'play' | 'pause' | 'seek' | 'volume' | 'search' | 'key' | 'mouse' | 'text';
  value?: number;
  query?: string;
  /** `mouse` komutunda yatay / dikey kayma (piksel). */
  x?: number;
  y?: number;
}

const STOPPED_INFO: RemoteInfo = {
  running: false,
  url: '',
  address: '',
  pin: '',
  port: 0,
};

export async function remoteStart(): Promise<RemoteInfo> {
  if (!isTauriRuntime()) {
    throw new Error('LAN kumanda sunucusu yalnızca masaüstü / uygulama sürümünde kullanılabilir.');
  }
  return invoke<RemoteInfo>('remote_start');
}

export async function remoteStop(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke<void>('remote_stop');
}

export async function remoteStatus(): Promise<RemoteInfo> {
  if (!isTauriRuntime()) return STOPPED_INFO;
  return invoke<RemoteInfo>('remote_status');
}

/**
 * Android TV WebView sesli arama köprüsünden gelen `ozgurceizle:voice`
 * CustomEvent'ini dinler ve konuşulan metni arama kutusuna aktarır.
 */
export function listenVoiceSearch(onQuery: (text: string) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail;
    const text = typeof detail === 'string' ? detail.trim() : '';
    if (text) onQuery(text);
  };
  window.addEventListener('ozgurceizle:voice', handler);
  return () => {
    window.removeEventListener('ozgurceizle:voice', handler);
  };
}

let blocked: (() => void) | undefined;
/**
 * Telefon kumandası ağda şifresiz konuşur. Kurtarma kodu yazılırken telefondan gelen yazı, tuş ve
 * imleç işlenmez (tuşların sırası da kodu ele verir), `onTry` çağrılır; yalnız Geri çalışır.
 */
export function blockPhoneInput(onTry: () => void): () => void {
  blocked = onTry;
  return () => {
    if (blocked === onTry) blocked = undefined;
  };
}

/** LAN telefon kumandasından gelen `search` komutunu dinler. */
export function listenRemoteSearch(onQuery: (text: string) => void): () => void {
  if (!isTauriRuntime()) return () => {};
  let disposed = false;
  let unlisten: (() => void) | null = null;

  void listen<RemoteCommandPayload>('remote-command', event => {
    if (disposed) return;
    if (blocked) return;
    if (event.payload?.action === 'search' && typeof event.payload.query === 'string') {
      const q = event.payload.query.trim();
      if (q) onQuery(q);
    }
  }).then(fn => {
    if (disposed) fn();
    else unlisten = fn;
  });

  return () => {
    disposed = true;
    unlisten?.();
  };
}

interface VoiceBridgeWindow extends Window {
  OzgurceizleVoice?: {
    start?: () => void;
  };
}

export function hasVoiceSearch(): boolean {
  return typeof window !== 'undefined' && typeof (window as VoiceBridgeWindow).OzgurceizleVoice?.start === 'function';
}

export function startVoiceSearch(): boolean {
  if (!hasVoiceSearch()) return false;
  try {
    (window as VoiceBridgeWindow).OzgurceizleVoice?.start?.();
    return true;
  } catch {
    return false;
  }
}

/** Telefondaki kumanda tuşu → uygulamadaki klavye / kumanda tuşu. */
const PHONE_KEYS: Record<string, string> = {
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
  back: 'Escape',
  playpause: 'MediaPlayPause',
  enter: 'Enter',
  backspace: 'Backspace',
};

function pressKey(target: EventTarget, key: string, type: 'keydown' | 'keyup' = 'keydown'): KeyboardEvent {
  const event = new KeyboardEvent(type, {key, code: key, bubbles: true, cancelable: true});
  target.dispatchEvent(event);
  return event;
}

/* ── Klavye: telefonda yazılan yazı odaktaki alana ── */

type TextField = HTMLInputElement | HTMLTextAreaElement;

function focusedTextField(): TextField | HTMLElement | null {
  const el = document.activeElement;
  if (el instanceof HTMLTextAreaElement) return el;
  if (el instanceof HTMLInputElement && /^(text|search|url|email|tel|number|password|)$/.test(el.type)) return el;
  if (el instanceof HTMLElement && el.isContentEditable) return el;
  return null;
}

/** React'in kontrollü alanları da görsün diye değeri yerel setter ile yazıp `input` olayı yayar. */
function setFieldValue(field: TextField, value: string, caret: number) {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(field, value);
  try {
    field.setSelectionRange(caret, caret);
  } catch {
    // number gibi seçim desteklemeyen alanlar
  }
  field.dispatchEvent(new Event('input', {bubbles: true}));
}

function typeText(text: string) {
  const field = focusedTextField();
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
    const start = field.selectionStart ?? field.value.length;
    const end = field.selectionEnd ?? start;
    setFieldValue(field, field.value.slice(0, start) + text + field.value.slice(end), start + text.length);
  } else if (field) {
    document.execCommand('insertText', false, text);
  } else {
    // Yazı alanı yoksa tuş olarak gönder (kısayollar, yazarak arama).
    const target = document.activeElement ?? document.body;
    for (const ch of text) pressKey(target, ch);
  }
}

function deleteBackward(): boolean {
  const field = focusedTextField();
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
    const start = field.selectionStart ?? field.value.length;
    const end = field.selectionEnd ?? start;
    if (start === end && start === 0) return true;
    const from = start === end ? start - 1 : start;
    setFieldValue(field, field.value.slice(0, from) + field.value.slice(end), from);
    return true;
  }
  if (field) {
    document.execCommand('delete');
    return true;
  }
  return false;
}

/* ── Fare: telefondaki dokunmatik yüzeyle sürülen sanal imleç ── */

const CURSOR_SVG =
  '<svg width="28" height="28" viewBox="0 0 24 24"><path d="M4 2l15 11.5-6.6 1 3.9 7.2-2.9 1.4-3.8-7.3L4 20z" fill="#fff" stroke="#000" stroke-width="1.4" stroke-linejoin="round"/></svg>';

class VirtualCursor {
  private x = window.innerWidth / 2;
  private y = window.innerHeight / 2;
  private el: HTMLElement | null = null;
  private hovered: Element | null = null;
  private hideTimer = 0;

  private show() {
    if (!this.el) {
      const el = document.createElement('div');
      el.setAttribute('aria-hidden', 'true');
      el.dataset.phoneCursor = '';
      el.innerHTML = CURSOR_SVG;
      Object.assign(el.style, {
        position: 'fixed',
        left: '0',
        top: '0',
        zIndex: '2147483647',
        pointerEvents: 'none',
        filter: 'drop-shadow(0 2px 4px rgb(0 0 0 / .5))',
        transition: 'opacity .3s',
      });
      document.body.appendChild(el);
      this.el = el;
    }
    this.el.style.opacity = '1';
    this.el.style.transform = `translate(${this.x - 4}px, ${this.y - 2}px)`;
    window.clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => {
      if (this.el) this.el.style.opacity = '0';
    }, 5000);
  }

  private target(): Element {
    return document.elementFromPoint(this.x, this.y) ?? document.body;
  }

  private mouseInit(extra: MouseEventInit = {}): MouseEventInit {
    return {bubbles: true, cancelable: true, composed: true, view: window, clientX: this.x, clientY: this.y, ...extra};
  }

  move(dx: number, dy: number) {
    this.x = Math.min(window.innerWidth - 1, Math.max(0, this.x + dx));
    this.y = Math.min(window.innerHeight - 1, Math.max(0, this.y + dy));
    this.show();
    const el = this.target();
    if (el !== this.hovered) {
      // React onMouseEnter/Leave mouseover/mouseout'tan türetilir: kart önizlemesi de açılır.
      this.hovered?.dispatchEvent(new MouseEvent('mouseout', this.mouseInit({relatedTarget: el})));
      el.dispatchEvent(new MouseEvent('mouseover', this.mouseInit({relatedTarget: this.hovered})));
      this.hovered = el;
    }
    el.dispatchEvent(new MouseEvent('mousemove', this.mouseInit()));
  }

  click(button: 0 | 2) {
    this.show();
    const el = this.target();
    const init = this.mouseInit({button, buttons: button === 0 ? 1 : 2});
    el.dispatchEvent(new PointerEvent('pointerdown', {...init, pointerType: 'mouse', isPrimary: true}));
    el.dispatchEvent(new MouseEvent('mousedown', init));
    const focusable = el.closest<HTMLElement>('button, a[href], input, textarea, select, [tabindex], [contenteditable="true"]');
    focusable?.focus({preventScroll: true});
    el.dispatchEvent(new PointerEvent('pointerup', {...init, buttons: 0, pointerType: 'mouse', isPrimary: true}));
    el.dispatchEvent(new MouseEvent('mouseup', {...init, buttons: 0}));
    el.dispatchEvent(new MouseEvent(button === 0 ? 'click' : 'contextmenu', {...init, buttons: 0}));
  }

  scroll(dx: number, dy: number) {
    this.show();
    let node: Element | null = this.target();
    while (node && node !== document.documentElement) {
      const style = getComputedStyle(node);
      const canY = /(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight;
      const canX = /(auto|scroll)/.test(style.overflowX) && node.scrollWidth > node.clientWidth;
      if ((dy && canY) || (dx && canX)) break;
      node = node.parentElement;
    }
    const scroller = node && node !== document.documentElement ? node : document.getElementById('astryx-app-shell-main');
    (scroller ?? document.scrollingElement ?? document.documentElement).scrollBy({left: dx, top: dy});
  }
}

/**
 * Telefon kumandasını uygulamaya bağlar:
 * - tuşlar: yön tuşları odağı taşır (tv.ts'teki uzamsal gezinme), OK odaktaki
 *   öğeyi seçer, Geri açık pencereyi kapatır, oynat/duraklat videoyu yönetir;
 *   Enter ve silme yazı alanlarında da çalışır;
 * - fare: dokunmatik yüzeyle sanal imleç, tık, sağ tık ve kaydırma;
 * - klavye: telefonda yazılan yazı odaktaki alana yazılır.
 */
export function installPhoneRemoteKeys(): () => void {
  if (!isTauriRuntime()) return () => {};
  let disposed = false;
  let unlisten: (() => void) | null = null;
  const cursor = new VirtualCursor();

  const handleKey = (name: string) => {
    if (name === 'backspace' && deleteBackward()) return;
    let active = document.activeElement as HTMLElement | null;
    if (!active || active === document.body) {
      const first = document.querySelector<HTMLElement>('[data-card] button, [data-card] [tabindex], [role="tab"]');
      if (first && PHONE_KEYS[name]?.startsWith('Arrow')) {
        first.focus();
        return;
      }
      if (first && name === 'ok') {
        first.focus();
        return;
      }
      active = document.body;
    }
    if (name === 'ok') {
      // Kartlarda OK'un kısa / uzun basışını TvApp tuş olaylarından okur.
      if (active.closest('[data-media-url]')) {
        pressKey(active, 'Enter');
        pressKey(active, 'Enter', 'keyup');
      } else {
        active.click();
      }
      return;
    }
    const key = PHONE_KEYS[name];
    if (!key) return;
    pressKey(active, key);
    if (key === 'Enter') pressKey(active, key, 'keyup');
  };

  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

  void listen<RemoteCommandPayload>('remote-command', event => {
    if (disposed) return;
    const p = event.payload;
    if (!p || typeof p.query !== 'string') return;
    if (blocked && !(p.action === 'key' && p.query.trim() === 'back')) return blocked();
    if (p.action === 'key') handleKey(p.query.trim());
    else if (p.action === 'text') typeText(p.query);
    else if (p.action === 'mouse') {
      if (p.query === 'move') cursor.move(num(p.x), num(p.y));
      else if (p.query === 'scroll') cursor.scroll(num(p.x), num(p.y));
      else if (p.query === 'click') cursor.click(0);
      else if (p.query === 'rightclick') cursor.click(2);
    }
  }).then(fn => {
    if (disposed) fn();
    else unlisten = fn;
  });

  return () => {
    disposed = true;
    unlisten?.();
  };
}
