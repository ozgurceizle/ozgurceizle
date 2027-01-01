/** @jsxImportSource solid-js */
import logo from '../../../brand/logo/lockup-horizontal-on-dark.svg';
import {avatarFor} from './data/avatar';
import {createResource} from './core/resource';
import {render} from 'solid-js/web';
import {createSignal, lazy, onCleanup, onMount, Show, For, Suspense, ErrorBoundary} from 'solid-js';
import {onBackButtonPress, exit} from '@tauri-apps/api/app';
import {installErrorLog} from '../errorLog';
import {hideSplash} from '../splash';
import {installPhoneRemoteKeys} from '../remoteControl';
import {deferBackgroundWork} from '../background';
import {
  activeProfile, deleteProfile, entryPin, entryReason, getProfiles, guardian, hashPin, keepProfile, MAX_PROFILES, removeGuardian, selectProfile,
  startsManaging, startupPinProfile, switchProfile, type Profile,
} from '../profiles';
import {hesapSoruldu, hesapSorulsun} from '../hesapSor';
import {isAndroid} from '../tv';
import {hideLockedProfile, onHomeLink} from './data/homeLink';
import * as paketIstemcisi from '../evKoprusu';
import {kopruIstemcisi, kopruModu, kopruyleCalisir} from '../kopruModu';
import {agAdresleri, dinleyiciSinyali, sifrelemeVar, tuslariIste} from './paket/cihaz';
import {kapat, kopru, kopruyuKoy, sayfaVarken} from './paket/istemci';
import {installRemote, focused, setFocus, useScreen} from './core/focus';
import {Skeleton} from './core/Skeleton';
import './tv.css';

installErrorLog();
if (import.meta.env.VITE_TV_PAKET) {
  dinleyiciSinyali();
  tuslariIste();
  // Kayıtlı afiş adreslerini taşır: geçmişi ve listeleri okuyan App'ten önce.
  paketIstemcisi.kopruyuBaslat(agAdresleri);
  kopruyuKoy(paketIstemcisi);
}
document.documentElement.dataset.tv = '';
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
const ProfileEditor = lazy(() => import('./screens/ProfileEditor').then(m => ({default: m.ProfileEditor})));
const Account = lazy(() => import('./screens/Account').then(m => ({default: m.Account})));
const [profile, setProfile] = createSignal(activeProfile());
let reduced = false;
try {
  const saved = JSON.parse(localStorage.getItem('ozgurceizle.tvPreferences.v1') || '{}').reduced;
  if (typeof saved === 'boolean') reduced = saved;
}
catch { /* Invalid preferences use the system default. */ }

/** Hesap, “Kim izliyor?”dan önce bir kez sorulur. */
const [asking, ask] = createSignal((!kopruyleCalisir() || sifrelemeVar()) && hesapSorulsun());
/**
 * Ebeveyn PIN'i olan TV'de soru PIN'den ve profilden sonra gelir, yaş sınırlı profile hiç gelmez: PIN'i
 * bilmeyen, TV'deki kayıtları kendi hesabına bağlayamasın.
 */
const isGuarded = !!guardian();
const questioned = () => asking() && (!isGuarded || (!!profile() && !profile()!.maxAge));
const profilesBefore = getProfiles().length;
/** Hesaptan profil ya da PIN geldiyse kendiliğinden açılmaz, kimin izlediği sorulur. */
function enterApp() {
  const now = activeProfile();
  const changed = getProfiles().length > profilesBefore;
  if (isGuarded) {
    // Seçilmiş profil oturumda yazılıdır: seçim ekranı baştan açılır.
    if (changed) return switchProfile();
  } else setProfile(changed || (now && entryPin(now)) ? null : now);
  ask(false);
}
function answered() {
  hesapSoruldu();
  enterApp();
}
/** Hesap ekranı açılamazsa uygulama ona takılmaz. */
function SkipAccount(props: {error: unknown}) {
  onMount(() => { console.error(props.error); enterApp(); });
  return null;
}

function Picker() {
  const [profiles, setProfiles] = createSignal(getProfiles());
  const [avatars] = createResource(profiles, list => Promise.all(list.map(profile => avatarFor(profile))));
  const [guard, setGuard] = createSignal(guardian());
  function refresh() {
    setProfiles(getProfiles());
    setGuard(guardian());
  }
  // Beklenen PIN özeti ve doğruysa yapılacak iş. Tek profil PIN'liyse "Kim izliyor?" atlanır, doğrudan
  // PIN tuşları açılır; Geri seçim ekranına döner.
  interface Lock { pin: string; reason: string; then: () => void }
  const entry = (profile: Profile): Lock =>
    ({pin: entryPin(profile)!, reason: profile.pin && !profile.deletedElsewhere ? profile.name + ' · PIN' : entryReason(profile), then: () => enter(profile)});
  const startup = startupPinProfile();
  const [locked, lock] = createSignal<Lock | undefined>(startup ? entry(startup) : undefined);
  const [managing, manage] = createSignal(false);
  /** Başka cihazda silinmiş, kalıp kalmayacağı sorulan profil. */
  const [deciding, decide] = createSignal<Profile>();
  /** Düzenlenen profil; yeni eklenirken null. */
  const [editing, edit] = createSignal<Profile | null>();
  const [pin, type] = createSignal('');
  const [error, report] = createSignal('');
  const keys = ['1','2','3','4','5','6','7','8','9','0','Sil','Devam'];
  const decisions = ['Profili tut', 'Bu cihazdan da sil', 'Vazgeç'];
  const labels = () => locked() ? keys : deciding() ? decisions : [...profiles().map(p => p.name), ...(profiles().length < MAX_PROFILES ? ['Profil ekle'] : [])];
  function enter(p: Profile) {
    if (p.deletedElsewhere) {
      decide(p);
      return setFocus('profiles', 0);
    }
    selectProfile(p.id);
    setProfile(activeProfile());
  }
  function decided(p: Profile, i: number) {
    decide(undefined);
    if (i === 0) {
      keepProfile(p.id);
      return enter(getProfiles().find(x => x.id === p.id)!);
    }
    if (i === 1) {
      deleteProfile(p.id);
      refresh();
      hideLockedProfile();
    }
    setFocus('profiles', 0);
  }
  function ask(next: Lock) {
    lock(next);
    type('');
    setFocus('profiles', 0);
  }
  /** Profil eklemek ve düzenlemek, varsa cihazın ebeveyn PIN'ini ister: çocuk kendi sınırını kaldıramasın. */
  function guarded(then: () => void) {
    const now = guardian();
    if (now) ask({pin: now.pin, reason: now.name ? 'Yönetmek için PIN gir (' + now.name + ')' : 'Yönetmek için ebeveyn PIN’ini gir', then});
    else then();
  }
  function unguard() {
    removeGuardian();
    refresh();
    manage(false);
    setFocus('profiles', 0);
  }
  function toggleManage() {
    if (managing()) manage(false);
    else guarded(() => { manage(true); setFocus('profiles', 0); });
  }
  function closeEditor() {
    edit(undefined);
    refresh();
    hideLockedProfile();
    setFocus('profiles', Math.min(focused().index, labels().length - 1));
  }
  function unlock() {
    const next = locked();
    lock(undefined);
    type('');
    return next;
  }
  async function choose(i: number) {
    report('');
    const now = locked();
    const removed = deciding();
    if (!now && removed) decided(removed, i);
    else if (!now) {
      const p = profiles()[i];
      if (!p) {
        if (managing()) edit(null);
        else guarded(() => edit(null));
      } else if (managing()) edit(p);
      else if (entryPin(p)) ask(entry(p));
      else enter(p);
    } else if (i === 10) type(pin().slice(0, -1));
    else if (i === 11) {
      try {
        const hash = await hashPin(pin());
        if (locked() !== now) return;
        if (hash === now.pin) unlock()!.then();
        else { type(''); report('PIN yanlış'); }
      } catch { report('PIN denetlenemedi'); }
    } else type((pin() + keys[i]).slice(0, 8));
  }
  /** PIN'in sahibi profil silinmiş: PIN başka yerden kaldırılamaz. */
  const orphaned = () => managing() && !!guard() && !guard()!.name;
  useScreen({
    id: 'picker',
    rows: () => [{id: 'profiles', size: () => labels().length, wrap: true}, {id: 'manage', size: () => locked() || deciding() ? 0 : 1}, {id: 'unguard', size: () => orphaned() ? 1 : 0}],
    onSelect: (row, i) => row === 'manage' ? toggleManage() : row === 'unguard' ? unguard() : void choose(i),
    onBack() {
      if (locked()) {
        unlock();
        setFocus('profiles', 0);
        report('');
      } else if (deciding()) decided(deciding()!, 2);
      else if (managing()) manage(false);
      else if (kopruyleCalisir()) kapat(() => report('Çıkmak için tarayıcıyı kapat.'));
      else if (isAndroid) void exit(0).catch(console.error);
      return true;
    },
  });
  hideLockedProfile();
  // TV'nin ana ekranından gelindiyse o profil sorulmadan açılır; içeriği ana sayfa açar.
  onMount(() => onCleanup(onHomeLink(link => {
    const p = getProfiles().find(p => p.id === link.profile);
    if (p && !entryPin(p) && !p.deletedElsewhere && !locked() && !deciding() && !managing() && editing() === undefined) enter(p);
    return false;
  })));
  // Ayarlar'dan "Profilleri düzenle" ile gelindiyse.
  if (startsManaging()) onMount(toggleManage);
  return <main class="picker" data-reduced={reduced}>
    <img class="signature" src={logo} alt="Özgürce İzle"/>
    <h1>{locked() ? locked()!.reason + ' ' + '•'.repeat(pin().length) : deciding() ? deciding()!.name + ' başka bir cihazda silindi' : managing() ? 'Hangi profili düzenleyeceksin?' : 'Kim izliyor?'}</h1>
    <For each={labels()}>{(name, i) =>
      <button classList={{person:!locked() && !deciding()}} data-focused={focused().row === 'profiles' && focused().index === i()} onClick={() => void choose(i())}>
        <Show when={!locked() && !deciding()}>
          <figure><Show when={!avatars.error && avatars()?.[i()]} fallback={profiles()[i()] ? name[0] : '+'}>
            {uri => <img decoding="async" src={uri()} alt=""/>}
          </Show></figure>
        </Show>
        {name}
      </button>}
    </For>
    <p role="alert">{deciding() ? 'Silersen bu cihazdaki izleme geçmişi ve listeleri de gider. Tutarsan profil öteki cihazlara geri döner.' : error()}</p>
    <Show when={!locked() && !deciding()}><button class="picker-manage" data-focused={focused().screen === 'picker' && focused().row === 'manage'} onClick={toggleManage}>
      {managing() ? 'Bitti' : 'Profilleri yönet'}</button></Show>
    <Show when={orphaned()}><button class="picker-manage" data-focused={focused().screen === 'picker' && focused().row === 'unguard'} onClick={unguard}>
      Ebeveyn PIN’ini kaldır</button></Show>
    <Show when={editing() !== undefined}><Suspense><ProfileEditor profile={editing() ?? undefined} close={closeEditor}/></Suspense></Show>
  </main>;
}

function StartupError() {
  const reload = () => sayfaVarken(() => location.reload());
  useScreen({id:'startup',rows:()=>[{id:'reload',size:()=>1}],onSelect:reload});
  // Köprü kapandığı için inmeyen parça, köprü dönünce kendiliğinden gelsin.
  onMount(() => {
    if (!kopruModu()) return;
    void kopru()?.yokla().then(ayakta => { if (!ayakta) window.addEventListener('online', reload, {once: true}); });
  });
  return <section class="confirm"><h2>Uygulama açılamadı.</h2>
    <button data-focused="true" onClick={reload}>Tekrar dene</button>
  </section>;
}

const [offline, setOffline] = createSignal(!navigator.onLine);
window.addEventListener('offline', () => setOffline(true));
window.addEventListener('online', () => setOffline(false));
const Root = () => <>
  <Show when={offline()}><aside class="offline" role="status">İnternet bağlantısı yok</aside></Show>
  <ErrorBoundary fallback={<StartupError/>}>
  <Show when={!questioned()} fallback={<ErrorBoundary fallback={error => <SkipAccount error={error}/>}>
    <Suspense><main class="shell" data-reduced={reduced}><Account task="welcome" close={answered}/></main></Suspense>
  </ErrorBoundary>}>
    <Suspense fallback={<Skeleton menu/>}>
      <Show when={profile()} fallback={<Picker/>}><Shell/></Show>
    </Suspense>
  </Show>
</ErrorBoundary></>;

/** Samsung ve LG paketi, köprünün sayfası: uygulama ilk eşlemeden sonra açılır; sonradan kopan bağlantıyı üstteki ekran anlatır. */
function openWithBridge({kopruDurumu, kopruKaydi, kopruyuDinle}: typeof paketIstemcisi) {
  const Kopru = lazy(() => import('./paket/Kopru').then(m => ({default: m.Kopru})));
  const [paired, pair] = createSignal(!!kopruKaydi());
  const kimlik = () => kopruKaydi() && kopruKaydi()!.ip + ' ' + kopruKaydi()!.tvId;
  let bagli = kimlik();
  kopruyuDinle(() => {
    if (kopruDurumu() !== 'bagli') return;
    const now = kimlik();
    // Açık sayfalardaki afişler eski adreste ya da eski eşlemenin imzasındadır.
    if (paired() && now !== bagli) return location.reload();
    bagli = now;
    pair(true);
    // Kopunca kapanan yayın kendiliğinden sürer (Player).
    window.dispatchEvent(new Event('online'));
    setOffline(!navigator.onLine);
  });
  render(() => <><Suspense><Kopru/></Suspense><Show when={paired()}><Root/></Show></>, document.getElementById('root')!);
  if (paired()) hideSplash();
}

if (import.meta.env.VITE_TV_PAKET) openWithBridge(paketIstemcisi);
else if (kopruModu()) {
  void Promise.all([kopruIstemcisi(), import('./paket/sayfa')]).then(([istemci, sayfa]) => {
    kopruyuKoy(istemci);
    sayfa.sayfayiKur();
    openWithBridge(istemci);
  }).catch(error => {
    console.error(error);
    render(StartupError, document.getElementById('root')!);
    hideSplash();
  });
} else {
  render(Root, document.getElementById('root')!);
  hideSplash();
}
