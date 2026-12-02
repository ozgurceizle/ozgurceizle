/**
 * Birlikte İzle: bir taraf film / bölüm açınca karşı tarafta da açılır.
 * Her cihaz içeriği kendi tarafında çözümler (video bir cihazdan diğerine
 * aktarılmaz; yalnızca "ne izleniyor" bilgisi gider).
 */
import {useEffect, useRef} from 'react';
import {useToast} from '@astryxdesign/core/Toast';

import type {useOzgurceizle} from '../useOzgurceizle';
import {onPartyMessage, sendParty, usePartyState} from './party';

type Zs = ReturnType<typeof useOzgurceizle>;

function keyOf(p: NonNullable<Zs['player']>): string {
  return p.episode?.url ?? p.item?.url ?? p.mediaUrl;
}

export function usePartyMedia(zs: Zs) {
  const party = usePartyState();
  const showToast = useToast();
  const connected = party.status === 'connected';
  const lastSent = useRef<string | null>(null);
  /** Karşıdan gelen içerik açılırken onu geri göndermemek için. */
  const incoming = useRef<string | null>(null);
  const zsRef = useRef(zs);
  zsRef.current = zs;

  // Yerelde açılan içerik → karşı tarafa.
  const player = zs.player;
  useEffect(() => {
    if (!connected || !player || player.isLive) return;
    const key = keyOf(player);
    if (key === lastSent.current) return;
    lastSent.current = key;
    if (incoming.current === key) return;
    sendParty({
      t: 'media',
      title: player.title,
      item: player.series ? null : player.item,
      series: player.series,
      episode: player.episode,
    });
  }, [connected, player]);

  // Bağlantı kurulduğunda açık bir içerik varsa hemen paylaş.
  useEffect(() => {
    if (connected) lastSent.current = null;
  }, [connected]);

  // Karşıdan gelen içerik → burada aç.
  useEffect(() => {
    if (!connected) return undefined;
    return onPartyMessage(msg => {
      if (msg.t !== 'media') return;
      const key = msg.episode?.url ?? msg.item?.url ?? null;
      if (!key) return;
      const current = zsRef.current.player;
      if (current && keyOf(current) === key) return;
      incoming.current = key;
      showToast({body: `${party.peerName || 'Arkadaşın'} açtı: ${msg.title}`, uniqueID: 'party-media'});
      if (msg.series && msg.episode) void zsRef.current.playEpisode(msg.series, msg.episode, true);
      else if (msg.item) void zsRef.current.playMovieDirect(msg.item);
    });
  }, [connected, party.peerName, showToast]);

  // Gelen sohbet mesajı: oynatıcı tam ekrandayken de görünsün.
  const lastChatId = useRef<string | null>(null);
  useEffect(() => {
    const last = party.chat[party.chat.length - 1];
    if (!last || last.id === lastChatId.current) return;
    lastChatId.current = last.id;
    if (last.from === 'peer') showToast({body: `${last.name}: ${last.text}`, uniqueID: `party-chat-${last.id}`});
  }, [party.chat, showToast]);
}
