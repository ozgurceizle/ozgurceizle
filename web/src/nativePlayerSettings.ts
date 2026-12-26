/**
 * Android'in yerel oynatıcısıyla ayar köprüsü. Ayrı bir kayıt yoktur: oynatıcı açılırken
 * masaüstü oynatıcısının kayıtlı ayarları gönderilir, oynatıcıda değişen alanlar
 * `__ozNativeSettings` ile geri gelir ve aynı anahtarlara yazılır.
 */
import {clamp} from './player/playerUtils';
import {savedPlaybackRate, savePlaybackRate, validRate} from './player/playbackRate';
import type {RateScope} from './player/playbackRate';
import {savedSubtitleStyle, saveSubtitleStyle} from './player/subtitleStyle';
import type {SubtitleStyle} from './player/subtitleStyle';
import {maxVideoHeight, QUALITY_OPTIONS, setMaxVideoHeight} from './quality';
import {getSettings, updateSettings} from './settings';
import type {Language, Settings} from './settings';

/** Yerel oynatıcı bir ayarı değiştirince pencerede yayılır (TV arayüzü değerlerini tazeler). */
export const NATIVE_SETTINGS_EVENT = 'ozgurceizle:native-settings';

export interface NativePlayerSettings {
  language: Language;
  videoFit: Settings['videoFit'];
  rateScope: RateScope;
  rate: number;
  subtitle: SubtitleStyle;
  audio: {normalize: boolean; night: boolean; mono: boolean; delayMs: number; balance: number};
}

export function nativePlayerSettings(rateScope: RateScope): NativePlayerSettings {
  const s = getSettings();
  return {
    language: s.language,
    videoFit: s.videoFit,
    rateScope,
    rate: savedPlaybackRate(rateScope),
    subtitle: savedSubtitleStyle(),
    audio: {normalize: s.normalizeVolume, night: s.nightMode, mono: s.monoAudio, delayMs: s.audioDelayMs, balance: s.audioBalance},
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Yerel oynatıcıdan gelen değişiklik; yalnızca gönderilen ve geçerli alanlar yazılır. */
export function applyNativeSettings(patch: unknown): void {
  if (!isRecord(patch)) return;
  if (isRecord(patch.subtitle)) saveSubtitleStyle(patch.subtitle);

  const rate = validRate(patch.rate);
  if (rate !== undefined && (patch.rateScope === 'movie' || patch.rateScope === 'series' || patch.rateScope === 'other')) {
    savePlaybackRate(patch.rateScope, rate);
  }
  if (isNumber(patch.maxHeight) && QUALITY_OPTIONS.some(o => o.value === patch.maxHeight)) setMaxVideoHeight(patch.maxHeight);

  const next: Partial<Settings> = {};
  if (patch.videoFit === 'smart' || patch.videoFit === 'fit' || patch.videoFit === 'fill') next.videoFit = patch.videoFit;
  if (isRecord(patch.audio)) {
    const {normalize, night, mono, delayMs, balance} = patch.audio;
    if (typeof normalize === 'boolean') next.normalizeVolume = normalize;
    if (typeof night === 'boolean') next.nightMode = night;
    if (typeof mono === 'boolean') next.monoAudio = mono;
    if (isNumber(delayMs)) next.audioDelayMs = clamp(Math.round(delayMs), 0, 500);
    if (isNumber(balance)) next.audioBalance = clamp(balance, -1, 1);
  }
  if (Object.keys(next).length > 0) updateSettings(next);
  window.dispatchEvent(new Event(NATIVE_SETTINGS_EVENT));
}

if (typeof window !== 'undefined') {
  (window as unknown as {__ozNativeSettings?: (patch: unknown) => void}).__ozNativeSettings = applyNativeSettings;
}
