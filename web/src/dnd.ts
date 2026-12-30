/**
 * Sürükle-bırak: film/dizi kartları sürüklenir, kenar çubuğundaki listeler
 * bırakma hedefidir. (Tauri'nin pencere düzeyindeki dosya sürükleme yakalaması
 * `dragDropEnabled: false` ile kapalı; yoksa Windows'ta HTML sürükle-bırak çalışmaz.)
 */
import {useState, useSyncExternalStore} from 'react';
import type {DragEvent} from 'react';

import type {MediaItem} from './api';

const MIME = 'application/x-ozgurceizle-item';

let dragging: MediaItem | null = null;
const listeners = new Set<() => void>();
function setDragging(item: MediaItem | null) {
  dragging = item;
  listeners.forEach(fn => fn());
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** The item being dragged right now, to light up the drop targets. */
export function useDraggedItem(): MediaItem | null {
  return useSyncExternalStore(subscribe, () => dragging);
}

/** Props for a card that can be dragged onto a list. */
export function dragItemProps(item: MediaItem) {
  return {
    draggable: true,
    onDragStart: (e: DragEvent<HTMLElement>) => {
      e.dataTransfer.setData(MIME, JSON.stringify({...item, episodes: []}));
      e.dataTransfer.setData('text/plain', item.title);
      e.dataTransfer.effectAllowed = 'copy';
      // Sürüklenen kart sökülürse `dragend` gelmez ve bırakma çekmecesi açık kalır (gridWindow.ts).
      e.currentTarget.dataset.keep = '';
      setDragging(item);
    },
    onDragEnd: (e: DragEvent<HTMLElement>) => {
      delete e.currentTarget.dataset.keep;
      setDragging(null);
    },
  };
}

/** Props for a drop target (a list) and whether a card hovers over it. */
export function useDropTarget(onDropItem: (item: MediaItem) => void) {
  const [isOver, setIsOver] = useState(false);
  const accepts = (e: DragEvent<HTMLElement>) => e.dataTransfer.types.includes(MIME);
  return {
    isOver,
    props: {
      onDragOver: (e: DragEvent<HTMLElement>) => {
        if (!accepts(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        if (!isOver) setIsOver(true);
      },
      onDragLeave: () => setIsOver(false),
      onDrop: (e: DragEvent<HTMLElement>) => {
        setIsOver(false);
        const raw = e.dataTransfer.getData(MIME);
        if (!raw) return;
        e.preventDefault();
        setDragging(null);
        try {
          onDropItem(JSON.parse(raw) as MediaItem);
        } catch {
          /* not one of our cards */
        }
      },
    },
  };
}
