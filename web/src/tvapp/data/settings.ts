import {createSignal} from 'solid-js';
import {getSettings, updateSettings, type Settings} from '../../settings';
import {maxVideoHeight, setMaxVideoHeight} from '../../quality';
import {readStorage} from '../../player/playerUtils';
import {scopedKey} from '../../profiles';
export * from '../../settings';

const [settings, refresh] = createSignal(getSettings());
export {settings};
export function saveSettings(patch: Partial<Settings>) {
  updateSettings(patch);
  refresh(getSettings());
}

const styleKey = 'ozgurceizle:subtitle-style';
const tvKey = 'ozgurceizle.tvPreferences.v1';
function read(key: string) {
  return readStorage<Record<string, unknown>>(key, raw => JSON.parse(raw) ?? {}, {});
}
const saved = read(tvKey);
const size = read(styleKey).size;
const [preferences, setPreferences] = createSignal({
  quality: maxVideoHeight(),
  size: typeof size === 'number' ? size : 100,
  subtitle: saved.subtitle === 'off' || saved.subtitle === 'en' ? saved.subtitle : 'tr' as string,
  autoNext: saved.autoNext !== false,
  reduced: saved.reduced === true,
});
export {preferences};

export function change(patch: Partial<ReturnType<typeof preferences>>) {
  const next = {...preferences(), ...patch};
  const {quality, size, ...tv} = next;
  if (patch.quality !== undefined) setMaxVideoHeight(quality);
  else if (patch.size !== undefined)
    localStorage.setItem(scopedKey(styleKey), JSON.stringify({...read(styleKey), size}));
  else localStorage.setItem(tvKey, JSON.stringify(tv));
  setPreferences(next);
}
