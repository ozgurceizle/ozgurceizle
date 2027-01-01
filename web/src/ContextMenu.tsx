import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {Icon} from '@astryxdesign/core/Icon';
import {
  ArrowClockwise,
  ArrowSquareOut,
  ArrowsIn,
  ArrowsOut,
  ClipboardText,
  Copy,
  GearSix,
  LinkSimple,
  MagnifyingGlass,
  Scissors,
  TextAa,
} from '@phosphor-icons/react';
import type {Icon as PhosphorIcon} from '@phosphor-icons/react';

import {panoyaYaz} from './pano';
import styles from './contextmenu.module.css';

interface Entry {
  label: string;
  icon: PhosphorIcon;
  run: () => void;
  shortcut?: string;
}

type Field = HTMLInputElement | HTMLTextAreaElement;

function editableOf(el: Element | null): Field | HTMLElement | null {
  const field = el?.closest<HTMLElement>('input, textarea, [contenteditable=""], [contenteditable="true"]');
  if (!field) return null;
  if (field instanceof HTMLInputElement && ['button', 'checkbox', 'radio', 'range', 'submit', 'file', 'color'].includes(field.type)) {
    return null;
  }
  return field;
}

function insertText(field: Field | HTMLElement, text: string) {
  field.focus();
  // execCommand geri al (Ctrl+Z) geçmişini korur; olmazsa elle yaz.
  if (document.execCommand?.('insertText', false, text)) return;
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
    const start = field.selectionStart ?? field.value.length;
    const end = field.selectionEnd ?? start;
    field.setRangeText(text, start, end, 'end');
    field.dispatchEvent(new Event('input', {bubbles: true}));
  }
}

/**
 * Uygulamanın kendi sağ tık menüsü. Tarayıcının menüsü (Geri, Kaynağı
 * görüntüle, İncele…) hiçbir yerde açılmaz; yerine bağlama göre kısa bir
 * menü gelir: yazı alanında kes/kopyala/yapıştır, seçili yazıda kopyala,
 * kartta aç, her yerde ara/tam ekran/yenile/ayarlar.
 */
export function AppContextMenu({onSearch, onSettings}: {onSearch?: () => void; onSettings?: () => void}) {
  const [menu, setMenu] = useState<{x: number; y: number; entries: Entry[][]} | null>(null);
  const ref = useRef<HTMLElement>(null);
  const [pos, setPos] = useState<{left: number; top: number} | null>(null);
  // Menü kapanınca odak, açılmadan önceki öğeye döner (klavye / kumanda çıkmaza düşmesin).
  const returnFocus = useRef<HTMLElement | null>(null);
  // Geri çağrılar ref'te tutulur: üst bileşen her çizimde yeni fonksiyon verse de
  // belge düzeyindeki dinleyici yeniden kurulmaz.
  const actions = useRef({onSearch, onSettings});
  actions.current = {onSearch, onSettings};

  useEffect(() => {
    const onContext = (e: MouseEvent) => {
      const target = e.target as Element | null;
      // `http://` sayfası panoyu okuyamaz: yazı alanında yapıştırma tarayıcının kendi menüsünde kalır.
      if (!navigator.clipboard?.readText && editableOf(target)) return;
      e.preventDefault();
      // Açık menünün üstünde sağ tık yeni bir menü açmasın.
      if (target && ref.current?.contains(target)) return;
      const groups: Entry[][] = [];

      const field = editableOf(target);
      const selection = window.getSelection()?.toString() ?? '';
      if (field) {
        const isInput = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement;
        const selected = isInput ? field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0) : selection;
        const readOnly = isInput && (field.readOnly || field.disabled);
        const edit: Entry[] = [];
        if (selected && !readOnly) {
          edit.push({
            label: 'Kes',
            icon: Scissors,
            shortcut: 'Ctrl+X',
            run: () => {
              void panoyaYaz(selected);
              insertText(field, '');
            },
          });
        }
        if (selected) edit.push({label: 'Kopyala', icon: Copy, shortcut: 'Ctrl+C', run: () => void panoyaYaz(selected)});
        if (!readOnly) {
          edit.push({
            label: 'Yapıştır',
            icon: ClipboardText,
            shortcut: 'Ctrl+V',
            run: () => {
              void navigator.clipboard.readText().then(text => text && insertText(field, text));
            },
          });
        }
        edit.push({
          label: 'Tümünü seç',
          icon: TextAa,
          shortcut: 'Ctrl+A',
          run: () => {
            field.focus();
            if (isInput) field.select();
            else document.execCommand?.('selectAll');
          },
        });
        groups.push(edit);
      } else if (selection.trim()) {
        groups.push([{label: 'Kopyala', icon: Copy, shortcut: 'Ctrl+C', run: () => void panoyaYaz(selection)}]);
      }

      // Dış bağlantının üstünde: adresi panoya kopyala.
      const link = target?.closest<HTMLAnchorElement>('a[href^="http"]');
      if (link) {
        const href = link.href;
        groups.push([{label: 'Bağlantıyı kopyala', icon: LinkSimple, run: () => void panoyaYaz(href)}]);
      }

      const card = target?.closest<HTMLElement>('[data-card], [data-tv-card]');
      if (card) {
        const opener = card.querySelector<HTMLElement>('button, a, [role="button"]') ?? card;
        groups.push([{label: 'Aç', icon: ArrowSquareOut, run: () => opener.click()}]);
      }

      const app: Entry[] = [];
      const {onSearch: search, onSettings: settings} = actions.current;
      if (search) app.push({label: 'Ara', icon: MagnifyingGlass, run: search});
      const isFull = Boolean(document.fullscreenElement);
      if (document.fullscreenEnabled) app.push({
        label: isFull ? 'Tam ekrandan çık' : 'Tam ekran',
        icon: isFull ? ArrowsIn : ArrowsOut,
        run: () => {
          if (document.fullscreenElement) void document.exitFullscreen();
          else void document.documentElement.requestFullscreen?.();
        },
      });
      app.push({label: 'Yenile', icon: ArrowClockwise, run: () => window.location.reload()});
      if (settings) app.push({label: 'Ayarlar', icon: GearSix, run: settings});
      groups.push(app);

      // Klavyeden (Menü tuşu / Shift+F10) açılınca fare konumu 0,0 gelir: odaklı öğenin yanında aç.
      let x = e.clientX;
      let y = e.clientY;
      if (x === 0 && y === 0 && target instanceof HTMLElement && target !== document.body) {
        const r = target.getBoundingClientRect();
        x = Math.round(r.left + Math.min(r.width / 2, 24));
        y = Math.round(r.top + Math.min(r.height / 2, 24));
      }
      const active = document.activeElement;
      returnFocus.current = active instanceof HTMLElement && active !== document.body ? active : null;
      setPos(null);
      setMenu({x, y, entries: groups});
    };
    document.addEventListener('contextmenu', onContext, true);
    return () => document.removeEventListener('contextmenu', onContext, true);
  }, []);

  // Ekrandan taşmasın: sağ/alt kenara yakınsa sola/yukarı açılır.
  useLayoutEffect(() => {
    if (!menu || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const pad = 8;
    const left = menu.x + r.width + pad > window.innerWidth ? Math.max(pad, menu.x - r.width) : menu.x;
    const top = menu.y + r.height + pad > window.innerHeight ? Math.max(pad, menu.y - r.height) : menu.y;
    setPos({left, top});
    ref.current.querySelector<HTMLElement>('[role="menuitem"]')?.focus({preventScroll: true});
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const closeAndRestore = () => {
      close();
      returnFocus.current?.focus({preventScroll: true});
    };
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeAndRestore();
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        closeAndRestore();
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
      if (items.length === 0) return;
      const i = items.indexOf(document.activeElement as HTMLElement);
      const next =
        e.key === 'Home' ? items[0]
        : e.key === 'End' ? items[items.length - 1]
        : items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
      next?.focus();
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    document.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
      document.removeEventListener('scroll', close, true);
    };
  }, [menu]);

  if (!menu) return null;
  return (
    <nav
      ref={ref}
      role="menu"
      aria-label="Menü"
      className={styles.menu}
      style={{left: pos?.left ?? menu.x, top: pos?.top ?? menu.y, visibility: pos ? 'visible' : 'hidden'}}
      onContextMenu={e => e.preventDefault()}>
      {menu.entries.map((group, gi) => (
        <section key={gi} className={styles.group}>
          {group.map(entry => (
            <button
              key={entry.label}
              type="button"
              role="menuitem"
              className={styles.item}
              onClick={() => {
                setMenu(null);
                returnFocus.current?.focus({preventScroll: true});
                entry.run();
              }}>
              <Icon icon={entry.icon} size="sm" />
              <span className={styles.label}>{entry.label}</span>
              {entry.shortcut && <kbd className={styles.shortcut}>{entry.shortcut}</kbd>}
            </button>
          ))}
        </section>
      ))}
    </nav>
  );
}
