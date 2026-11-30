/**
 * Canlı TV oynatıcısında kumanda / klavye: rakamlarla kanal numarası
 * (yazılan numara 2 sn sonra açılır) ve "son kanala dön" (Backspace ya da
 * kumandadaki "Last" tuşu). Oynatıcı dosyalarına dokunmadan, pencereye
 * yakalama aşamasında dinler; rakamlar canlı yayında ileri sarmaya gitmez.
 */
import {useEffect} from 'react';

import type {LiveChannel} from './api';
import {channelByNumber, previousLive, recordLivePlay} from './liveChannels';

const NUMBER_DELAY_MS = 2000;

interface LivePlayer {
  isLive?: boolean;
  liveList?: LiveChannel[];
  liveIndex?: number;
}

type Toast = (options: {body: string; uniqueID?: string}) => void;

function isTextField(target: EventTarget | null): boolean {
  const el = target as Element | null;
  return Boolean(el?.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""]'));
}

export function useLiveKeys(
  player: LivePlayer | null,
  playLive: (channel: LiveChannel, list: LiveChannel[]) => void,
  showToast: Toast,
) {
  const list = player?.isLive ? player.liveList : undefined;
  const index = player?.liveIndex ?? 0;

  // Remember what is playing, for "son kanala dön".
  useEffect(() => {
    const current = list?.[index];
    if (list && current) recordLivePlay(current, list);
  }, [list, index]);

  useEffect(() => {
    if (!list || list.length === 0) return undefined;
    let typed = '';
    let timer = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isTextField(e.target)) return;
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        typed = (typed + e.key).slice(-4);
        showToast({body: `Kanal ${typed}`, uniqueID: 'live-number'});
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          const n = Number(typed);
          typed = '';
          const target = channelByNumber(list, n);
          if (target) playLive(target, list);
          else showToast({body: `${n} numaralı kanal yok`, uniqueID: 'live-number'});
        }, NUMBER_DELAY_MS);
      } else if (e.key === 'Backspace' || e.key === 'MediaLast') {
        const prev = previousLive();
        if (!prev) return;
        e.preventDefault();
        e.stopPropagation();
        playLive(prev.channel, prev.list);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.clearTimeout(timer);
    };
  }, [list, playLive, showToast]);
}
