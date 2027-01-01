/**
 * Android TV / uzaktan kumanda desteği.
 *
 * - D-pad yön tuşları odağı ekrandaki en yakın odaklanabilir öğeye taşır
 *   (WebView'de yerleşik uzamsal gezinme yok).
 * - Geri tuşu: açık menü/diyalog/oynatıcıyı kapatır (Escape gibi davranır).
 * - Kumandanın oynat/duraklat tuşları videoyu yönetir.
 *
 * Masaüstünde de çalışır ama yalnızca odak zaten bir kontroldeyken devreye
 * girer; oynatıcının kendi ok tuşu kısayolları (sarma, ses) korunur.
 */
import {exit, onBackButtonPress} from '@tauri-apps/api/app';

import {kopruArayuzu, kopruModu} from './kopruModu';

type Direction = 'left' | 'right' | 'up' | 'down';

const KEY_DIRECTION: Record<string, Direction> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
};

const FOCUSABLE = [
  'button:not([disabled])',
  'a[href]',
  'input:not([disabled]):not([type="hidden"])',
  'textarea:not([disabled])',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
  '[role="menuitem"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="tab"]',
  '[role="slider"]',
].join(',');

export const isAndroid = /android/i.test(navigator.userAgent);

/** True once the remote has moved focus; until then the TV start screen may re-seat it. */
export let remoteNavigated = false;

/** TV düzeni yeniden açıldığında çağrılır: açılış ekranı odağı yine ilk karta oturtabilsin. */
export function resetRemoteNavigated(): void {
  remoteNavigated = false;
}

/**
 * The Android activity tags its user agent with `OzgurceizleTV` or
 * `OzgurceizleMobile`. On a TV remote navigation is always on (touch keeps
 * working too); phones and desktop only navigate once a control has focus.
 * Without a tag (very old WebView), a TV is the Android device without "Mobile".
 */
const ua = navigator.userAgent;
// Köprünün sayfasında arayüzü `kopruArayuzu` seçer: "Mobile" yazmayan Android tablet TV sayılmaz.
export const isTv = kopruModu()
  ? kopruArayuzu() === 'tv'
  : isAndroid && (/OzgurceizleTV/.test(ua) || (!/OzgurceizleMobile/.test(ua) && !/Mobile/i.test(ua)));

/** Üzerine gelme yok (telefon, tablet): önizlemeyle verilen bilgi kartta yazılır. */
export const hasNoHover = typeof window !== 'undefined' && !!window.matchMedia?.('(hover: none)').matches;

/** TV düzeni ayardan bağımsız olarak zorunlu: gerçek TV ya da masaüstünde `?tv` önizlemesi. */
export const isTvForced = isTv || (!kopruModu() && new URLSearchParams(window.location.search).has('tv'));

/**
 * Astryx cards (ClickableCard) focus a visually hidden 1×1 button; the card
 * around it is what the user sees, so its box stands in for the button.
 */
function rectFor(el: Element): DOMRect {
  const r = el.getBoundingClientRect();
  if (r.width >= 2 && r.height >= 2) return r;
  const card = el.closest('[data-pressable-container]');
  return card ? card.getBoundingClientRect() : r;
}

function isVisible(el: Element): boolean {
  const r = rectFor(el);
  if (r.width < 2 || r.height < 2) return false;
  const style = getComputedStyle(el);
  return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.05;
}

/** The top-most open layer: a modal dialog or popover menu, else the page. */
function activeScope(): ParentNode {
  const menus = [...document.querySelectorAll('[role="menu"], [role="listbox"]')].filter(isVisible);
  if (menus.length) return menus[menus.length - 1];
  const dialogs = [...document.querySelectorAll('dialog[open]')];
  if (dialogs.length) return dialogs[dialogs.length - 1];
  return document;
}

function candidates(scope: ParentNode): HTMLElement[] {
  const all = [...scope.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    el => isVisible(el) && !el.closest('[inert], [aria-hidden="true"]'),
  );
  // Scroll regions (e.g. a Carousel) are focusable too; land on their items instead.
  const controls = new Set(all);
  const containers = new Set<HTMLElement>();
  for (const el of all) {
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      if (controls.has(parent)) containers.add(parent);
      if (parent === scope) break;
    }
  }
  return all.filter(el => !containers.has(el));
}

function center(r: DOMRect) {
  return {x: r.left + r.width / 2, y: r.top + r.height / 2};
}

/** Picks the nearest element in `dir`, preferring ones aligned with the current row/column. */
function nearest(from: DOMRect, dir: Direction, list: HTMLElement[], self: Element | null): HTMLElement | null {
  const a = center(from);
  const horizontal = dir === 'left' || dir === 'right';
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const el of list) {
    if (el === self || el.contains(self) || (self && self.contains(el))) continue;
    const r = rectFor(el);
    const b = center(r);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const forward = dir === 'left' ? -dx : dir === 'right' ? dx : dir === 'up' ? -dy : dy;
    if (forward <= 4) continue;
    const overlaps = horizontal
      ? r.bottom > from.top && r.top < from.bottom
      : r.right > from.left && r.left < from.right;
    // Left/right stays on the same row so wide elements above/below (e.g. the
    // video timeline or a chat input) never hijack horizontal navigation.
    if (horizontal && !overlaps) continue;
    // Edge-to-edge gap: the next row/column wins over something far away
    // that merely lines up (e.g. a top tab above a card row, or a wide input
    // below a wrapped row of suggestion chips).
    const gap = Math.max(
      0,
      dir === 'left'
        ? from.left - r.right
        : dir === 'right'
          ? r.left - from.right
          : dir === 'up'
            ? from.top - r.bottom
            : r.top - from.bottom,
    );
    const across = overlaps ? 0 : horizontal ? Math.abs(dy) : Math.abs(dx);
    const score = horizontal
      ? gap * 2 + across * 0.5 + forward * 0.1
      : gap * 10 + across * 0.25 + forward * 0.1;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

function isTextEntry(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement | HTMLElement {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) return !['button', 'checkbox', 'radio', 'range', 'submit'].includes(el.type);
  return (el as HTMLElement).isContentEditable;
}

/** Lets the caret move inside text fields; only leaves the field at its edges. */
function caretAtEdge(el: Element, dir: Direction): boolean {
  if (dir === 'up' || dir === 'down') return true;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const pos = el.selectionStart ?? 0;
    return dir === 'left' ? pos === 0 && el.selectionEnd === 0 : pos >= el.value.length;
  }
  return (el.textContent ?? '').length === 0;
}

/** Kaydırma sırasında raf kartları sabit menüyle aynı hizaya gelebilir. */
function inHeaderRow(el: Element | null): boolean {
  return Boolean(el?.closest('[data-tv-header]'));
}

/** En son odaklanan içerik öğesi (üst menü ve pencereler dışında): üst menüden inince dönülür. */
let lastContent: HTMLElement | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener('focusin', e => {
    const el = e.target as HTMLElement | null;
    if (!el || el === document.body) return;
    if (el.closest('dialog, [role="menu"], [role="listbox"]') || inHeaderRow(el)) return;
    lastContent = el;
  });
}

function moveFocus(dir: Direction): boolean {
  const current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const scope = activeScope();
  // Only measure controls in the relevant rail. A held arrow should not
  // read the geometry and computed style of every poster in the catalogue.
  const row = scope === document ? current?.closest('[data-tv-row]') : null;
  const adjacent = dir === 'up' ? row?.previousElementSibling : row?.nextElementSibling;
  const rail = dir === 'left' || dir === 'right' ? row : adjacent?.matches('[data-tv-row]') ? adjacent : null;
  const list = candidates(rail ?? scope);
  if (list.length === 0) return false;
  const inScope = current && current !== document.body && (scope === document || (scope as Element).contains(current));
  // Odak boştayken TV sayfasında ilk içerik kartından başla (logo ya da menü değil).
  const firstCard =
    !inScope && scope === document && document.documentElement.hasAttribute('data-tv')
      ? list.find(el => el.closest('[data-tv-card], [data-card]'))
      : undefined;
  const isTvLayout = document.documentElement.hasAttribute('data-tv');
  let target: HTMLElement | null;
  if (inScope && current && isTvLayout && (dir === 'up' || dir === 'down') && scope === document) {
    const currentRow = current.closest<HTMLElement>('[data-tv-row]');
    const rows = [...document.querySelectorAll<HTMLElement>('[data-tv-row]')];
    const rowIndex = currentRow ? rows.indexOf(currentRow) : -1;
    const adjacentRow = rows[rowIndex + (dir === 'up' ? -1 : 1)];
    const rowCandidates = adjacentRow && list.filter(el => el.closest('[data-tv-row]') === adjacentRow);
    target =
      currentRow && adjacentRow
        ? nearest(rectFor(current), dir, rowCandidates ?? [], current)
        : nearest(rectFor(current), dir, list, current);
  } else {
    target = inScope ? nearest(rectFor(current), dir, list, current) : firstCard ?? list[0];
  }
  if (!target) return false;
  // İçerikten üst menüye çıkınca seçili sekmeye (Netflix TV gibi), en yakın düğmeye değil.
  const fromHeader = inHeaderRow(current);
  if (dir === 'up' && !fromHeader && scope === document && inHeaderRow(target)) {
    target =
      document.querySelector<HTMLElement>('[data-tv-tabs] [data-selected="selected"], [data-tv-tabs] [aria-selected="true"]') ??
      target;
  }
  // Üst menüden içeriğe inince en son bırakılan karta dön.
  if (
    dir === 'down' &&
    fromHeader &&
    scope === document &&
    lastContent?.isConnected &&
    !lastContent.closest('header') &&
    isVisible(lastContent)
  ) {
    target = lastContent;
  } else if (dir === 'down' && fromHeader && scope === document) {
    // Sekme değişince eski kart yok: yeni sayfanın ilk kartına in.
    target = list.find(el => el.closest('[data-tv-card], [data-card]')) ?? target;
  }
  // `focusVisible` keeps the focus ring on for remote navigation (Chromium/WebView).
  target.focus({preventScroll: true, focusVisible: true} as FocusOptions);
  const visual = target.closest('[data-pressable-container]') ?? target;
  const targetRow = isTvLayout && visual.closest('[data-tv-row]');
  if (targetRow) {
    // React expands the new poster after focus. Scroll the actual card
    // after that commit, skipping stale requests during rapid key repeats.
    requestAnimationFrame(() => {
      if (document.activeElement !== target || !target.isConnected) return;
      visual.scrollIntoView({block: 'nearest', inline: 'nearest', behavior: 'instant'});
      if (targetRow !== row) targetRow.scrollIntoView({block: 'center', behavior: 'instant'});
    });
  } else {
    visual.scrollIntoView({
      block: isTvLayout ? 'center' : 'nearest',
      inline: 'nearest',
      behavior: isTvLayout ? 'instant' : 'smooth',
    });
  }
  return true;
}

/**
 * Astryx's layer stack listens for Escape on the document and dismisses the
 * top-most layer (menu, dialog, player), marking the event as handled.
 */
export function closeTopLayer(): boolean {
  const target = document.activeElement ?? document.body;
  const esc = new KeyboardEvent('keydown', {key: 'Escape', code: 'Escape', bubbles: true, cancelable: true});
  target.dispatchEvent(esc);
  return esc.defaultPrevented;
}

/** Kumandanın ileri/geri sarma tuşları: canlı yayın dışında 10 sn sarar. */
function playbackVideo() {
  return document.querySelector<HTMLVideoElement>('[data-player-stage] video');
}

function seekPlayback(seconds: number): boolean {
  const video = playbackVideo();
  if (!video || video.dataset.live === 'true' || !Number.isFinite(video.duration) || video.duration <= 0) return false;
  const seek = new CustomEvent('ozgurceizle:seek-by', {cancelable: true, detail: seconds});
  if (!video.dispatchEvent(seek)) return true;
  video.currentTime = Math.min(Math.max(0, video.currentTime + seconds), Math.max(0, video.duration - 1));
  return true;
}

function transport(video: HTMLVideoElement, key: string) {
  const play = key === 'MediaPlay' || (key !== 'MediaPause' && video.paused);
  if (play && video.paused) void video.play().catch(() => undefined);
  else if (!play && !video.paused) video.pause();
}

export function installTvNavigation(): () => void {
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;

    if (e.key === 'MediaPlayPause' || e.key === 'MediaPlay' || e.key === 'MediaPause') {
      const video = playbackVideo();
      if (!video) return;
      e.preventDefault();
      if (!e.repeat) transport(video, e.key);
      return;
    }

    if (e.key === 'MediaFastForward' || e.key === 'MediaRewind') {
      if (seekPlayback(e.key === 'MediaFastForward' ? 10 : -10)) e.preventDefault();
      return;
    }

    const dir = KEY_DIRECTION[e.key];
    const ok = e.key === 'Enter' || e.key === 'Select' || e.key === 'NumpadEnter';
    if (!dir && !ok) return;
    const active = document.activeElement;
    // Avatar seçici kendi satır ve sütunlarını bilir.
    if (dir && active?.closest('[data-own-arrows]')) return;
    const video = playbackVideo();
    const tvLayout = isTv || document.documentElement.hasAttribute('data-tv');
    const onControl = active instanceof HTMLElement && active !== document.body && active.matches(FOCUSABLE);
    if (ok) {
      if (!video || !tvLayout || onControl || isTextEntry(active)) return;
      const scope = activeScope();
      if (scope !== document && !(scope as Element).contains(video)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat) transport(video, 'MediaPlayPause');
      return;
    }
    const playerOpen = Boolean(video);

    if (isTextEntry(active) && !caretAtEdge(active, dir)) return;
    // Sliders (seek, volume) use left/right themselves.
    if (active?.getAttribute('role') === 'slider' && (dir === 'left' || dir === 'right')) return;

    if (playerOpen && !onControl) {
      // In the player, left/right seek. Down (TV) brings up the control bar.
      if (!tvLayout || dir !== 'down') return;
    } else if (!isTv && !onControl && !document.documentElement.hasAttribute('data-tv')) {
      // On desktop, arrows only navigate once a control already has focus
      // (the TV layout on a computer navigates like a TV).
      return;
    }

    const moved = moveFocus(dir);
    if (moved) remoteNavigated = true;
    // On TV, also swallow arrows that lead nowhere (top row, last card):
    // otherwise the WebView's own D-pad navigation jumps somewhere unexpected.
    if (moved || (tvLayout && (!playerOpen || onControl))) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  };

  window.addEventListener('keydown', onKeyDown, true);

  let unlistenBack: (() => void) | undefined;
  if (isAndroid) {
    void onBackButtonPress(() => {
      if (!closeTopLayer()) {
        // Nothing to close: leave the app like a native TV app would.
        void exit(0).catch(() => undefined);
      }
    })
      .then(listener => {
        unlistenBack = () => void listener.unregister();
      })
      .catch(() => undefined);
  }


  return () => {
    window.removeEventListener('keydown', onKeyDown, true);
    unlistenBack?.();
  };
}
