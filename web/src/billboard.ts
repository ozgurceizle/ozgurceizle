/**
 * Vitrin modu: ana sayfada büyük vitrin varken üst menü vitrinin üstüne
 * biner, sayfa kayınca koyulaşır (akış platformlarındaki gibi). Kök öğeye
 * `data-billboard` (ve kaydırılmışsa `data-scrolled`) yazar; görünüm
 * hero.module.css içindeki genel kurallarda.
 */
import {useEffect} from 'react';

import {isTv} from './tv';

export function useBillboardShell(isActive: boolean) {
  useEffect(() => {
    if (!isActive || isTv) return;
    const root = document.documentElement;
    const main = document.getElementById('astryx-app-shell-main');
    root.dataset.billboard = '';
    const onScroll = () => {
      const scrolled = (main?.scrollTop ?? window.scrollY) > 8;
      if (scrolled) root.dataset.scrolled = '';
      else delete root.dataset.scrolled;
    };
    onScroll();
    const target: HTMLElement | Window = main ?? window;
    target.addEventListener('scroll', onScroll, {passive: true});
    return () => {
      target.removeEventListener('scroll', onScroll);
      delete root.dataset.billboard;
      delete root.dataset.scrolled;
    };
  }, [isActive]);
}
