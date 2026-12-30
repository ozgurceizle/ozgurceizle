import {createSignal} from 'solid-js';
import {isLight} from '../../hafif';
import {getSettings, updateSettings, type Settings} from '../../settings';
import {maxVideoHeight, setMaxVideoHeight} from '../../quality';
import {readStorage} from '../../player/playerUtils';
import {savedSubtitleStyle, saveSubtitleStyle} from '../../player/subtitleStyle';
import {NATIVE_SETTINGS_EVENT} from '../../nativePlayerSettings';
export * from '../../settings';

const [settings, refresh] = createSignal(getSettings());
export {settings};
export function saveSettings(patch: Partial<Settings>) {
  updateSettings(patch);
  refresh(getSettings());
}

const tvKey = 'ozgurceizle.tvPreferences.v1';
function read(key: string) {
  return readStorage<Record<string, unknown>>(key, raw => JSON.parse(raw) ?? {}, {});
}
const saved = read(tvKey);
const [preferences, setPreferences] = createSignal({
  quality: maxVideoHeight(),
  style: savedSubtitleStyle(),
  subtitle: saved.subtitle === 'off' || saved.subtitle === 'en' ? saved.subtitle : 'tr' as string,
  autoNext: saved.autoNext !== false,
  reduced: typeof saved.reduced === 'boolean' ? saved.reduced : isLight(),
});
export {preferences};

export function change(patch: Partial<ReturnType<typeof preferences>>) {
  const next = {...preferences(), ...patch};
  const {quality, style, ...tv} = next;
  if (patch.quality !== undefined) setMaxVideoHeight(quality);
  else if (patch.style !== undefined) saveSubtitleStyle(style);
  else localStorage.setItem(tvKey, JSON.stringify(tv));
  setPreferences(next);
}

// Yerel oynatıcının menüsünde değişen ayarlar burada da güncel görünsün.
window.addEventListener(NATIVE_SETTINGS_EVENT, () => {
  refresh(getSettings());
  setPreferences({...preferences(), quality: maxVideoHeight(), style: savedSubtitleStyle()});
});
