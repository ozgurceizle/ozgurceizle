/** @jsxImportSource solid-js */
import {render} from 'solid-js/web';
import {createSignal, lazy, onCleanup, onMount, Show, For, Suspense, ErrorBoundary} from 'solid-js';
import {onBackButtonPress, exit} from '@tauri-apps/api/app';
import {installErrorLog} from '../errorLog';
import {hideSplash} from '../splash';
import {installPhoneRemoteKeys} from '../remoteControl';
import {activeProfile, getProfiles, hashPin, selectProfile, type Profile} from '../profiles';
import {isAndroid} from '../tv';
import {installRemote, pushScreen, popScreen, focused, setFocus} from './core/focus';
import './tv.css';

installErrorLog();
document.documentElement.dataset.tv = '';
if (import.meta.env.DEV && !('__TAURI_INTERNALS__' in window)) {
  (await import('../devMock')).installDevMock();
}
installPhoneRemoteKeys();
installRemote();
if (isAndroid && '__TAURI_INTERNALS__' in window) {
  void onBackButtonPress(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', cancelable: true}));
  }).catch(console.error);
}

const Shell = lazy(() => import('./App'));
const [profile, setProfile] = createSignal(activeProfile());

function Picker() {
  const profiles = getProfiles();
  const [locked, lock] = createSignal<Profile>();
  const [pin, type] = createSignal('');
  const [error, report] = createSignal('');
  const keys = ['1','2','3','4','5','6','7','8','9','0','Sil','Devam'];
  const labels = () => locked() ? keys : profiles.map(p => p.name);
  function enter(p: Profile) {
    selectProfile(p.id);
    setProfile(p);
  }
  async function choose(i: number) {
    report('');
    const p = locked();
    if (!p) {
      if (profiles[i].pin) lock(profiles[i]);
      else enter(profiles[i]);
    } else if (i === 10) type(pin().slice(0, -1));
    else if (i === 11) {
      try {
        const hash = await hashPin(pin());
        if (locked() !== p) return;
        if (hash === p.pin) enter(p);
        else { type(''); report('PIN yanlış'); }
      } catch { report('PIN denetlenemedi'); }
    } else type((pin() + keys[i]).slice(0, 8));
  }
  onMount(() => pushScreen({
    id: 'picker', rows: () => [{id: 'profiles', size: () => labels().length, wrap: true}],
    onSelect: (_, i) => void choose(i),
    onBack() {
      if (!locked()) {
        if (isAndroid) void exit(0).catch(console.error);
        return true;
      }
      lock(undefined);
      setFocus('profiles', 0);
      type('');
      report('');
      return true;
    },
  }));
  onCleanup(popScreen);
  return <main class="picker">
    <h1>{locked() ? locked()!.name + ' · PIN ' + '•'.repeat(pin().length) : 'Kim izliyor?'}</h1>
    <For each={labels()}>{(name, i) =>
      <button data-focused={focused().index === i()} onClick={() => void choose(i())}>{name}</button>}
    </For>
    <p role="alert">{error()}</p>
  </main>;
}

render(() => <ErrorBoundary fallback={<p>Uygulama açılamadı. <button onClick={() => location.reload()}>Tekrar dene</button></p>}>
  <Suspense fallback={<p>Açılıyor…</p>}>
    <Show when={profile()} fallback={<Picker/>}><Shell/></Show>
  </Suspense>
</ErrorBoundary>, document.getElementById('root')!);
hideSplash();
