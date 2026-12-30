/** @jsxImportSource solid-js */
import logo from '../../../brand/logo/lockup-horizontal-on-dark.svg';
import {avatarFor} from './data/avatar';
import {createResource} from './core/resource';
import {render} from 'solid-js/web';
import {createSignal, lazy, Show, For, Suspense, ErrorBoundary} from 'solid-js';
import {onBackButtonPress, exit} from '@tauri-apps/api/app';
import {installErrorLog} from '../errorLog';
import {hideSplash} from '../splash';
import {installPhoneRemoteKeys} from '../remoteControl';
import {deferBackgroundWork} from '../background';
import {activeProfile, getProfiles, hashPin, selectProfile, startupPinProfile, type Profile} from '../profiles';
import {isAndroid} from '../tv';
import {installRemote, focused, setFocus, useScreen} from './core/focus';
import {Skeleton} from './core/Skeleton';
import './tv.css';

installErrorLog();
document.documentElement.dataset.tv = '';
if (import.meta.env.DEV && !('__TAURI_INTERNALS__' in window)) {
  (await import('../devMock')).installDevMock();
}
installPhoneRemoteKeys();
installRemote();
// Kumandaya basılırken katalog taraması ve raf yenilemeleri bekler.
window.addEventListener('keydown', deferBackgroundWork, true);
if (isAndroid && '__TAURI_INTERNALS__' in window) {
  void onBackButtonPress(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', cancelable: true}));
  }).catch(console.error);
}

const Shell = lazy(() => import('./App'));
const [profile, setProfile] = createSignal(activeProfile());

function Picker() {
  const profiles = getProfiles();
  let reduced = false;
  try { reduced = JSON.parse(localStorage.getItem('ozgurceizle.tvPreferences.v1') || '{}').reduced === true; }
  catch { /* Invalid preferences use the system default. */ }
  const [avatars] = createResource(async () => {
    return Promise.all(profiles.map(profile => avatarFor(profile)));
  });
  // Tek profil PIN'liyse "Kim izliyor?" atlanır, doğrudan PIN tuşları açılır; Geri seçim ekranına döner.
  const [locked, lock] = createSignal<Profile | undefined>(startupPinProfile() ?? undefined);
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
      if (profiles[i].pin) { lock(profiles[i]); setFocus('profiles',0); }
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
  useScreen({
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
  });
  return <main class="picker" data-reduced={reduced}>
    <img class="signature" src={logo} alt="Özgürce İzle"/>
    <h1>{locked() ? locked()!.name + ' · PIN ' + '•'.repeat(pin().length) : 'Kim izliyor?'}</h1>
    <For each={labels()}>{(name, i) =>
      <button classList={{person:!locked()}} data-focused={focused().index === i()} onClick={() => void choose(i())}>
        <Show when={!locked()}>
          <figure><Show when={!avatars.error && avatars()?.[i()]} fallback={name[0]}>
            {uri => <img decoding="async" src={uri()} alt=""/>}
          </Show></figure>
        </Show>
        {name}
      </button>}
    </For>
    <p role="alert">{error()}</p>
  </main>;
}

function StartupError() {
  useScreen({id:'startup',rows:()=>[{id:'reload',size:()=>1}],onSelect:()=>location.reload()});
  return <section class="confirm"><h2>Uygulama açılamadı.</h2>
    <button data-focused="true" onClick={()=>location.reload()}>Tekrar dene</button>
  </section>;
}

const [offline, setOffline] = createSignal(!navigator.onLine);
window.addEventListener('offline', () => setOffline(true));
window.addEventListener('online', () => setOffline(false));
render(() => <>
  <Show when={offline()}><aside class="offline" role="status">İnternet bağlantısı yok</aside></Show>
  <ErrorBoundary fallback={<StartupError/>}>
  <Suspense fallback={<Skeleton menu/>}>
    <Show when={profile()} fallback={<Picker/>}><Shell/></Show>
  </Suspense>
</ErrorBoundary></>, document.getElementById('root')!);
hideSplash();
