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

const DEFAULT_DISCORD_IMAGE = 'https://raw.githubusercontent.com/ozgurceizle/ozgurceizle/main/src-tauri/icons/128x128.png';

function canUseDiscord(): boolean {
  return isTauriRuntime() && !isAndroid;
}

/**
 * Resolves a public HTTPS image URL for Discord Rich Presence.
 * Unwraps local proxy URLs (`http://127.0.0.1:<port>/img?url=...`) and falls
 * back to the app icon so Discord never displays a broken `?` placeholder.
 */
function resolveDiscordImage(raw?: string): string {
  if (!raw) return DEFAULT_DISCORD_IMAGE;
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_DISCORD_IMAGE;
  try {
    const parsed = new URL(trimmed);
    if ((parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') && parsed.pathname.includes('/img')) {
      const inner = parsed.searchParams.get('url')?.trim();
      if (inner && inner.startsWith('https://')) return inner;
    }
    if (parsed.protocol === 'https:') return trimmed;
  } catch {
    if (trimmed.startsWith('https://')) return trimmed;
  }
  return DEFAULT_DISCORD_IMAGE;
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
  const safeImage = resolveDiscordImage(input.imageUrl);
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
