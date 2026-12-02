/**
 * Oynatıcı ↔ Birlikte İzle senkronu.
 *
 * - Yerelde oynat / durdur / sar → karşı tarafa gider.
 * - Karşıdan gelen olay uygulanır; uygulanırken oluşan yerel olaylar geri
 *   gönderilmez (yankı koruması), yoksa iki cihaz birbirini sonsuz tetikler.
 * - Oda kuran taraf 4 sn'de bir konumunu gönderir; sapma 1,5 sn'yi geçerse
 *   misafir o saniyeye çekilir. Ağ gecikmesinin yarısı hesaba katılır.
 */
import {useCallback, useEffect, useRef} from 'react';
import type {RefObject} from 'react';

import type {PlayerHandle} from '../player/player.types';
import {onPartyMessage, sendParty, usePartyState} from './party';

const ECHO_GUARD_MS = 900;
const SYNC_EVERY_MS = 4000;
const MAX_DRIFT_S = 1.5;

export function usePartySync(playerRef: RefObject<PlayerHandle | null>, allowed: boolean) {
  const party = usePartyState();
  const enabled = allowed && party.status === 'connected';
  const remoteUntil = useRef(0);
  const rtt = useRef(0);
  rtt.current = party.rttMs ?? 0;
  const guard = () => {
    remoteUntil.current = Date.now() + ECHO_GUARD_MS;
  };

  useEffect(() => {
    if (!enabled) return undefined;
    return onPartyMessage(msg => {
      const p = playerRef.current;
      if (!p) return;
      const now = p.getCurrentTime();
      const lead = rtt.current / 2000; // tek yön gecikme (sn)
      switch (msg.t) {
        case 'play':
          guard();
          if (Math.abs(now - (msg.time + lead)) > 0.75) p.seekTo(msg.time + lead);
          p.play();
          break;
        case 'pause':
          guard();
          p.pause();
          if (msg.time >= 0 && Math.abs(now - msg.time) > 0.5) p.seekTo(msg.time);
          break;
        case 'seek':
          guard();
          p.seekTo(msg.time);
          break;
        case 'sync': {
          const target = msg.time + (msg.playing ? lead : 0);
          if (Math.abs(now - target) > MAX_DRIFT_S) {
            guard();
            p.seekTo(target);
          }
          const playing = p.isPlaying?.() ?? false;
          if (msg.playing !== playing) {
            guard();
            if (msg.playing) p.play();
            else p.pause();
          }
          break;
        }
        default:
          break;
      }
    });
  }, [enabled, playerRef]);

  // Oda kuran taraf saat kaynağıdır.
  useEffect(() => {
    if (!enabled || party.role !== 'host') return undefined;
    const timer = setInterval(() => {
      const p = playerRef.current;
      if (p) sendParty({t: 'sync', time: p.getCurrentTime(), playing: p.isPlaying?.() ?? false});
    }, SYNC_EVERY_MS);
    return () => clearInterval(timer);
  }, [enabled, party.role, playerRef]);

  // Oynatıcı kapanınca karşı taraf da dursun (video öğesi kaldırılırken
  // "pause" olayı gelmeyebilir).
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  useEffect(
    () => () => {
      if (!enabledRef.current) return;
      const p = playerRef.current;
      // Konum bilinmiyorsa -1: karşı taraf yalnızca durur, sarmaz.
      sendParty({t: 'pause', time: p?.getCurrentTime() ?? -1});
    },
    [playerRef],
  );

  const onLocalState = useCallback(
    (playing: boolean, time: number) => {
      if (!enabled || Date.now() < remoteUntil.current) return;
      sendParty(playing ? {t: 'play', time} : {t: 'pause', time});
    },
    [enabled],
  );

  const onLocalSeek = useCallback(
    (time: number) => {
      if (!enabled || Date.now() < remoteUntil.current) return;
      sendParty({t: 'seek', time});
    },
    [enabled],
  );

  return {enabled, onLocalState, onLocalSeek};
}
