import {invoke} from '@tauri-apps/api/core';

/**
 * Birlikte İzle artık tamamen birlikteizlee.com'da: uygulama içinde oda,
 * kod alışverişi ya da senkron yok; her "Birlikte İzle" düğmesi siteyi açar.
 */
export const WATCH_TOGETHER_URL = 'https://birlikteizlee.com/';

/** Siteyi sistem tarayıcısında açar; başlık verilirse o adla yeni bir film odası açılır. */
export function openWatchTogether(title?: string) {
  const t = title?.trim().slice(0, 120);
  const url = t
    ? `${WATCH_TOGETHER_URL}?${new URLSearchParams({oda: 'yeni', mod: 'film', baslik: t}).toString()}`
    : WATCH_TOGETHER_URL;
  // Masaüstünde Rust komutu varsayılan tarayıcıyı açar; web ve Android'de yeni sekme.
  invoke('open_watch_together', {title: t || null}).catch(() => {
    window.open(url, '_blank', 'noopener,noreferrer');
  });
}
