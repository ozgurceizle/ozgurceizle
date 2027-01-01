/** @jsxImportSource solid-js */
import {avatarFor} from './data/avatar';
import {createEffect, createSignal, For, ErrorBoundary, onCleanup, onMount, Show, untrack} from 'solid-js';
import {createResource} from './core/resource';
import {exit} from '@tauri-apps/api/app';
import {focused, popScreen, pushScreen} from './core/focus';
import {Catalog} from './screens/Catalog';
import {Browse, Categories} from './screens/Library';
import {Settings} from './screens/Settings';
import {Update} from './screens/Update';
import {Icon, type IconName} from './core/Icon';
import {ScreenError} from './core/ScreenError';
import {due, update, watchUpdates} from './data/update';
import {hasCategories} from './data/categories';
import {preferences} from './data/settings';
import {onHomeLink} from './data/homeLink';
import {watchHomeScreen} from './data/homeScreen';
import {activeProfile, switchProfile} from '../profiles';
import {kopruyleCalisir} from '../kopruModu';
import {kapat, sayfaVarken} from './paket/istemci';
import {ESITLENDI, esitlemeyiBaslat} from '../esitle/baslat';

const icons: IconName[] = ['home', 'film', 'series', 'grid', 'live', 'search', 'saved', 'settings'];
const pages = ['Ana sayfa', 'Filmler', 'Diziler', 'Kategoriler', 'Canlı TV', 'Arama', 'Listem', 'Ayarlar'];
if (!hasCategories()) {
  icons.splice(3, 1);
  pages.splice(3, 1);
}

export default function App() {
  const [profile, setProfile] = createSignal(activeProfile());
  const [avatar] = createResource(profile, p => avatarFor(p));
  const refreshProfile = () => setProfile(activeProfile());
  window.addEventListener(ESITLENDI, refreshProfile);
  onCleanup(() => window.removeEventListener(ESITLENDI, refreshProfile));
  onMount(() => onCleanup(esitlemeyiBaslat()));
  const [page, go] = createSignal(pages[0]);
  const [overlay, show] = createSignal('');
  function close() {
    popScreen();
    show('');
    return true;
  }
  function choose(i: number) {
    close();
    go(pages[i]);
  }
  function openNav() {
    if (overlay()) return true;
    show('nav');
    pushScreen({
      id:'nav', rows: () => ['profile', ...pages, ...(update() ? ['update'] : [])].map(id => ({id, size: () => 1,
        onEdge: dir => dir === 'right' && close()})),
      onSelect: pick, onBack: close,
    }, {row: page()});
    return true;
  }
  function pick(id: string) {
    if (id === 'profile') { close(); sayfaVarken(switchProfile); }
    else if (id === 'update') openUpdate();
    else choose(pages.indexOf(id));
  }
  function openUpdate() {
    if (overlay()) close();
    show('update');
  }
  // Güncelleme penceresi film ya da menü üstüne açılmaz; kullanıcı bir sayfaya dönünce sorulur.
  createEffect(() => {
    const screen = focused().screen;
    if (due() && !overlay() && (pages.includes(screen) || screen === 'settings')) untrack(openUpdate);
  });
  // Samsung ve LG paketi kendini güncelleyemez; köprünün sayfası uygulamayla birlikte yenilenir.
  if (!kopruyleCalisir()) onMount(() => onCleanup(watchUpdates()));
  onMount(() => onCleanup(watchHomeScreen()));
  /** TV'nin ana ekranından seçilen içeriğin geçmiş anahtarı; sayfasını ana sayfa açar. */
  const [linked, link] = createSignal('');
  onMount(() => onCleanup(onHomeLink(({profile: owner, key}) => {
    if (owner !== activeProfile()?.id) return true;
    if (overlay() === 'update') show('');
    else if (overlay()) close();
    // Üstte açık sayfa ya da oynatıcı varsa ana sayfa baştan kurulur, onlar da kapanır.
    if (focused().screen !== pages[0]) { go(''); go(pages[0]); }
    link(key);
    return true;
  })));
  const [now, tick] = createSignal(new Date());
  const clock = setInterval(() => tick(new Date()), 10_000);
  onCleanup(() => clearInterval(clock));
  const navFocused = (id: string) => focused().screen === 'nav' && focused().row === id;
  function leave(i: number) {
    close();
    if (!i) return;
    if (kopruyleCalisir()) kapat(stay);
    else if ('__TAURI_INTERNALS__' in window && !import.meta.env.DEV) void exit(0).catch(switchProfile);
    else switchProfile();
  }
  /** Tarayıcı sekmesi kendini kapatamaz. */
  function stay() {
    if (overlay()) return;
    show('stay');
    pushScreen({id:'exit', rows: () => [{id:'exit',size: () => 1}], onBack:close, onSelect:close});
  }
  function confirmExit() {
    show('exit');
    pushScreen({id:'exit', rows: () => [{id:'exit',size: () => 2}],
      onBack:close, onSelect:(_,i) => leave(i)});
    return true;
  }
  return <main class="shell" data-reduced={preferences().reduced}>
    <Show when={page()} keyed>{name => <ErrorBoundary fallback={(error, reset) => <ScreenError error={error} retry={reset} openNav={openNav}/>}>
      {name === 'Ayarlar'
      ? <Settings openNav={openNav} exit={confirmExit} openUpdate={openUpdate}/>
      : name === 'Filmler' || name === 'Diziler'
      ? <Browse page={name} openNav={openNav} exit={confirmExit}/>
      : name === 'Kategoriler'
      ? <Categories openNav={openNav} exit={confirmExit}/>
      : <Catalog page={name} openNav={openNav} exit={confirmExit} linked={linked()} onLinked={() => link('')}/>}
    </ErrorBoundary>}</Show>
    <time class="clock">{now().toLocaleTimeString('tr-TR', {hour:'2-digit', minute:'2-digit'})}</time>
    <nav class="drawer" data-open={overlay() === 'nav'}>
      <img src="/logo.svg" alt="Özgürce İzle" decoding="async"/>
      <button class="nav-user" aria-label="Profil değiştir" data-focused={navFocused('profile')}
        onClick={() => overlay() === 'nav' ? pick('profile') : openNav()}>
        <figure><Show when={!avatar.error && avatar()} fallback={profile()?.name.slice(0,1).toLocaleUpperCase('tr') || 'Ö'}>
          {uri=><img decoding="async" src={uri()} alt=""/>}
        </Show></figure>
        <strong>{profile()?.name}<small>Profil değiştir</small></strong>
      </button>
      <For each={pages}>{(name,i) => <button aria-label={name}
        aria-current={name === page() ? 'page' : undefined}
        data-focused={navFocused(name)}
        onClick={() => overlay() === 'nav' ? choose(i()) : openNav()}>
        <Icon name={icons[i()]!} filled={name === page()}/><span>{name}</span>
      </button>}</For>
      <Show when={update()}>{state => <button class="nav-update" aria-label="Güncelleme" data-focused={navFocused('update')}
        onClick={() => overlay() === 'nav' ? pick('update') : openNav()}>
        <Icon name="download"/>
        <span>{state().phase === 'downloading' ? 'İndiriliyor %' + state().progress : 'Güncelle'}</span>
      </button>}</Show>
    </nav>
    <Show when={overlay() === 'update'}><Update close={() => show('')}/></Show>
    <Show when={overlay() === 'stay'}>
      <section class="confirm" role="dialog">
        <h2>Çıkmak için tarayıcıyı kapat</h2>
        <button data-focused="true" onClick={close}>Tamam</button>
      </section>
    </Show>
    <Show when={overlay() === 'exit'}>
      <section class="confirm" role="dialog">
        <h2>Çıkmak istiyor musun?</h2>
        <For each={['Vazgeç','Çık']}>{(name,i) =>
          <button data-focused={focused().index === i()} onClick={() => leave(i())}>{name}</button>}
        </For>
      </section>
    </Show>
  </main>;
}
