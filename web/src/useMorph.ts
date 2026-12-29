import {useCallback, useLayoutEffect, useRef, useState} from 'react';

import {Morph} from './morph';
import type {MorphOptions} from './morph';

/** Bu oturumda açılmış sayfalar: oynatıcıdan dönünce yeniden büyümezler. */
const seen = new Set<number>();

interface PageMorph extends Pick<MorphOptions, 'mediaUrl' | 'hero' | 'scroller'> {
  /** Sayfanın yığındaki kimliği. */
  pageKey?: number;
  /** Telefonda aşağı çekip bırakınca. */
  onPull?: () => void;
  isPullWhole?: boolean;
}

/** Tam ekran sayfa (Dialog) için karttan büyüyen açılış ve karta dönen kapanış. */
export function useMorph(options: PageMorph) {
  const ref = useRef<HTMLDialogElement>(null);
  const morph = useRef<Morph | null>(null);
  const latest = useRef(options);
  latest.current = options;
  /** Açılış bitti: sayfanın ağır kısımları (raflar, fragman) bundan sonra çizilir. */
  const [isSettled, setIsSettled] = useState(false);
  useLayoutEffect(() => {
    if (!ref.current) return undefined;
    const {pageKey, mediaUrl, hero, scroller, onPull} = latest.current;
    const current = new Morph(ref.current, {
      mediaUrl,
      hero,
      scroller,
      isInstant: pageKey !== undefined && seen.has(pageKey),
      onPull: onPull && (() => latest.current.onPull?.()),
      isPullWhole: () => latest.current.isPullWhole ?? false,
      onSettled: () => {
        if (pageKey !== undefined) seen.add(pageKey);
        setIsSettled(true);
      },
    });
    morph.current = current;
    return () => {
      current.dispose();
      morph.current = null;
    };
    // Yalnız açılışta kurulur; değişen işlevler `latest` üzerinden okunur.
  }, []);
  const close = useCallback((done: () => void, isWhole = false) => {
    if (morph.current) morph.current.close(done, isWhole);
    else done();
  }, []);
  return {ref, isSettled, close};
}
