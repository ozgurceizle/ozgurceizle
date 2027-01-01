import {createSelector, createSignal, onCleanup, onMount, untrack, type Accessor} from 'solid-js';
import {tusAdi} from '../paket/cihaz';

export type Dir = 'up' | 'down' | 'left' | 'right';
export interface RowSpec {
  id: string;
  size: () => number;
  wrap?: boolean;
  initialIndex?: number;
  /** Klavye gibi ızgaralar: satırda son kalınan yere değil, aynı sütuna geçilir. */
  sameColumn?: boolean;
  onEdge?: (dir: Dir) => boolean;
}
export interface Screen {
  id: string;
  rows: () => RowSpec[];
  onBack?: () => boolean;
  onSelect?: (rowId: string, index: number) => void;
  onFocus?: (rowId: string, index: number) => void;
}

type Position = {screen: string; row: string; index: number};
interface Frame {
  screen: Screen;
  memory: Map<string, number>;
  row: string;
}
const stack: Frame[] = [];
const top = () => stack.at(-1);
const empty = {screen: '', row: '', index: 0};
const [position, publish] = createSignal<Position>(empty);
export const focused: Accessor<Position> = position;
const selected = createSelector(() => position().row + ':' + position().index);

export function isFocused(row: string, index: number): Accessor<boolean> {
  const key = row + ':' + index;
  return () => selected(key);
}

function apply(frame: Frame, row: RowSpec | undefined, column: number) {
  const index = row ? Math.max(0, Math.min(row.size() - 1, column)) : 0;
  if (row) {
    frame.memory.set(row.id, index);
    frame.row = row.id;
  }
  publish({screen: frame.screen.id, row: row?.id ?? '', index});
  if (row) frame.screen.onFocus?.(row.id, index);
}

function restore(frame: Frame, initial?: number) {
  const rows = frame.screen.rows();
  const row = rows.find(r => r.id === frame.row && r.size()) ?? rows.find(r => r.size());
  apply(frame, row, initial ?? frame.memory.get(row?.id ?? '') ?? 0);
}

export function pushScreen(s: Screen, initial?: {row?: string; index?: number}): () => void {
  const frame: Frame = {screen: s, memory: new Map<string, number>(), row: initial?.row ?? ''};
  stack.push(frame);
  untrack(() => restore(frame, initial?.index));
  return () => {
    if (top() === frame) return popScreen();
    const at = stack.indexOf(frame);
    if (at >= 0) stack.splice(at, 1);
  };
}

/**
 * Ekranın odağı bileşenle yaşar. Bileşen kurulurken çökerse hiç açılmamış ekran
 * yüzünden alttaki ekranın odağı silinmez.
 */
export function useScreen(s: Screen): void {
  let close: (() => void) | undefined;
  onMount(() => { close = pushScreen(s); });
  onCleanup(() => close?.());
}

export function popScreen(): void {
  stack.pop();
  const frame = top();
  if (frame) untrack(() => restore(frame));
  else publish(empty);
}

export function setFocus(row: string, index: number): void {
  untrack(() => {
    const frame = top();
    const target = frame?.screen.rows().find(r => r.id === row && r.size() > 0);
    if (frame && target) apply(frame, target, index);
  });
}

/**
 * İşaretçiyle (LG'nin kumandası, fare) tıklanan düğmenin yeri. Düğme bunu `data-at="satır:sıra"` ile söyler;
 * ekran `onClick`te odağı oraya taşıyıp seçer.
 */
export function clickedAt(event: Event): {row: string; index: number} | undefined {
  const at = event.target instanceof Element && event.target.closest<HTMLElement>('button[data-at]')?.dataset.at;
  if (!at) return;
  const cut = at.lastIndexOf(':');
  return {row: at.slice(0, cut), index: Number(at.slice(cut + 1))};
}

function move(frame: Frame, dir: Dir, stride: number) {
  const rows = frame.screen.rows();
  const {row, index} = position();
  const at = rows.findIndex(r => r.id === row);
  const current = rows[at];
  if (!current?.size()) return restore(frame);
  const step = dir === 'left' || dir === 'up' ? -1 : 1;
  if (dir === 'up' || dir === 'down') {
    for (let i = at + step; rows[i]; i += step) {
      const target = rows[i];
      if (target.size()) return apply(frame, target, target.sameColumn ? index : frame.memory.get(target.id) ?? target.initialIndex ?? index);
    }
    current.onEdge?.(dir);
    return;
  }
  const size = current.size();
  const column = Math.min(index, size - 1);
  const edge = step < 0 ? 0 : size - 1;
  if (column === edge && (current.onEdge?.(dir) || !current.wrap)) return;
  const next = column + step * stride;
  apply(frame, current, current.wrap ? ((next % size) + size) % size : next);
}

/** Tuş basılı tutulup hızla geçilirken doğru: o sırada kurulan kart bir iki kare yaşar, görsel istemez. */
const [hurried, hurry] = createSignal(false);
export {hurried};
const HURRY_END_MS = 200;

const directions = new Map<string, Dir>([
  ['ArrowLeft', 'left'], ['ArrowRight', 'right'], ['ArrowUp', 'up'], ['ArrowDown', 'down'],
  ['MediaRewind', 'left'], ['MediaFastForward', 'right'],
  ['MediaTrackPrevious', 'left'], ['MediaTrackNext', 'right'],
]);
const backKeys = ['Escape', 'Backspace', 'GoBack', 'BrowserBack', 'Back', 'MediaStop'];
const selectKeys = ['Enter', 'OK', 'Select', 'MediaPlayPause', 'MediaPlay', 'MediaPause'];

export function installRemote(): () => void {
  let held: Dir | undefined;
  let start = 0;
  let pending: number | undefined;
  let calm: number | undefined;
  function cancel() {
    if (pending !== undefined) cancelAnimationFrame(pending);
    pending = undefined;
  }
  function keydown(e: KeyboardEvent) {
    const frame = top();
    if (!frame || e.defaultPrevented || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
    const key = import.meta.env.VITE_TV_PAKET ? tusAdi(e) : e.key;
    const dir = directions.get(key);
    const back = backKeys.includes(key) || [4, 461, 10009].includes(e.keyCode);
    if (!dir && !back && !selectKeys.includes(key) && e.keyCode !== 23) return;
    e.preventDefault();
    if (dir && e.repeat) {
      if (pending !== undefined) return;
      if (dir !== held) start = performance.now();
      held = dir;
      pending = requestAnimationFrame(() => {
        pending = undefined;
        const duration = performance.now() - start;
        const stride = duration > 900 ? 3 : duration > 400 ? 2 : 1;
        if (stride > 1) {
          clearTimeout(calm);
          calm = window.setTimeout(hurry, HURRY_END_MS, false);
          hurry(true);
        }
        if (top() === frame) move(frame, dir, stride);
      });
      return;
    }
    if (e.repeat) return;
    cancel();
    held = dir;
    start = performance.now();
    if (dir) return move(frame, dir, 1);
    if (back) {
      if (!frame.screen.onBack?.() && top() === frame && stack.length > 1) popScreen();
      return;
    }
    const {row, index} = position();
    const active = frame.screen.rows().find(r => r.id === row);
    if (!active?.size() || index >= active.size()) return restore(frame);
    // Basılı tutulduğu sürece odaktaki öğe hafifçe içeri çöker.
    document.documentElement.dataset.pressed = '';
    frame.screen.onSelect?.(row, index);
  }
  const release = () => {
    delete document.documentElement.dataset.pressed;
    cancel();
    clearTimeout(calm);
    hurry(false);
  };
  window.addEventListener('keydown', keydown);
  window.addEventListener('keyup', release);
  window.addEventListener('blur', release);
  return () => {
    release();
    window.removeEventListener('keydown', keydown);
    window.removeEventListener('keyup', release);
    window.removeEventListener('blur', release);
  };
}