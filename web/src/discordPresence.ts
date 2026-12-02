/**
 * Desktop Discord Rich Presence bridge.
 * Silently no-ops on Android, iOS, and hosted Web builds.
 */
import {invoke} from '@tauri-apps/api/core';
import {isTauriRuntime} from './webApi';
import {isAndroid} from './tv';

export interface DiscordPresenceInput {
  details: string;
  state?: string;
  imageUrl?: string;
  imageText?: string;
  /** Current playback time in seconds (omit when paused/live). */
  positionSec?: number;
  /** Total duration in seconds (omit when paused/live). */
  durationSec?: number;
  playing: boolean;
  enabled: boolean;
  clientId?: string;
}

function canUseDiscord(): boolean {
  return isTauriRuntime() && !isAndroid;
}

export function updateDiscordPresence(input: DiscordPresenceInput): void {
  if (!canUseDiscord()) return;
  if (!input.enabled) {
    clearDiscordPresence();
    return;
  }
  const now = Math.floor(Date.now() / 1000);
  let startTs: number | undefined;
  let endTs: number | undefined;
  if (input.playing && typeof input.positionSec === 'number' && Number.isFinite(input.positionSec)) {
    startTs = Math.max(0, now - Math.floor(input.positionSec));
    if (typeof input.durationSec === 'number' && Number.isFinite(input.durationSec) && input.durationSec > input.positionSec) {
      endTs = startTs + Math.floor(input.durationSec);
    }
  }
  const safeImage = input.imageUrl && input.imageUrl.startsWith('https://') ? input.imageUrl : undefined;
  void invoke('set_discord_presence', {
    payload: {
      clientId: input.clientId?.trim() || undefined,
      details: input.details,
      state: input.state,
      imageUrl: safeImage,
      imageText: input.imageText ?? 'Özgürce İzle',
      startTs,
      endTs,
    },
  }).catch(() => {});
}

export function clearDiscordPresence(): void {
  if (!canUseDiscord()) return;
  void invoke('clear_discord_presence').catch(() => {});
}
