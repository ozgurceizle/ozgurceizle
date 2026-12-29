/** @jsxImportSource solid-js */
import {avatarFor} from './data/avatar';
import {createEffect, createSignal, For, onCleanup, onMount, Show, untrack} from 'solid-js';
import {createResource} from './core/resource';
import {exit} from '@tauri-apps/api/app';
import {focused, popScreen, pushScreen} from './core/focus';
import {Catalog} from './screens/Catalog';
import {Browse, Categories} from './screens/Library';
import {Settings} from './screens/Settings';
import {Update} from './screens/Update';
import {due, update, watchUpdates} from './data/update';
import {preferences} from './data/settings';
import {activeProfile, switchProfile} from '../profiles';

const icons = [
  'M3 10 12 3l9 7v11h-6v-7H9v7H3Z',
  'M3 4h18v16H3zM7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4',
  'M3 8h18v13H3zM6 4h12M10 12l5 2.5-5 2.5z',
  'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  'M2 6h20v13H2zM7 22h10M9 2l3 4 3-4',
  'M17 17l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  'M5 3h14v18l-7-5-7 5z',
  'M12 2l2 3 4-.3 1 3.6 3 2.2-1 3.5-2 2 .1 3.3-4 .3-3.1 2.4-3-2.4-4-.3V16l-2-2-1-3.5 3-2.2 1-3.6 4 .3zM16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
];
const updateIcon = 'M12 3v12M7 10l5 5 5-5M4 20h16';
const pages = ['Ana sayfa', 'Filmler', 'Diziler', 'Kategoriler', 'Canlı TV', 'Arama', 'Listem', 'Ayarlar'];

export default function App() {
  const profile = activeProfile();
  const [avatar] = createResource(async()=>{
    if (!profile) return;
    return avatarFor(profile);
  });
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
    if (id === 'profile') { close(); switchProfile(); }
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
  onMount(() => onCleanup(watchUpdates()));
  const [now, tick] = createSignal(new Date());
  const clock = setInterval(() => tick(new Date()), 10_000);
  onCleanup(() => clearInterval(clock));
  const navFocused = (id: string) => focused().screen === 'nav' && focused().row === id;
  function leave(i: number) {
    close();
    if (!i) return;
    if ('__TAURI_INTERNALS__' in window && !import.meta.env.DEV) void exit(0).catch(switchProfile);
    else switchProfile();
  }
  function confirmExit() {
    show('exit');
    pushScreen({id:'exit', rows: () => [{id:'exit',size: () => 2}],
      onBack:close, onSelect:(_,i) => leave(i)});
    return true;
  }
  return <main class="shell" data-reduced={preferences().reduced}>
    <Show when={page()} keyed>{name => name === 'Ayarlar'
      ? <Settings openNav={openNav} exit={confirmExit} openUpdate={openUpdate}/>
      : name === 'Filmler' || name === 'Diziler'
      ? <Browse page={name} openNav={openNav} exit={confirmExit}/>
      : name === 'Kategoriler'
      ? <Categories openNav={openNav} exit={confirmExit}/>
      : <Catalog page={name} openNav={openNav} exit={confirmExit}/>}</Show>
    <time class="clock">{now().toLocaleTimeString('tr-TR', {hour:'2-digit', minute:'2-digit'})}</time>
    <nav class="drawer" data-open={overlay() === 'nav'}>
      <img src="/logo.svg" alt="Özgürce İzle" decoding="async"/>
      <button class="nav-user" aria-label="Profil değiştir" data-focused={navFocused('profile')}
        onClick={() => overlay() === 'nav' ? pick('profile') : openNav()}>
        <figure><Show when={!avatar.error && avatar()} fallback={profile?.name.slice(0,1).toLocaleUpperCase('tr') || 'Ö'}>
          {uri=><img decoding="async" src={uri()} alt=""/>}
        </Show></figure>
        {overlay() === 'nav' && <strong>{profile?.name}<small>Profil değiştir</small></strong>}
      </button>
      <For each={pages}>{(name,i) => <button aria-label={name}
        aria-current={name === page() ? 'page' : undefined}
        data-focused={navFocused(name)}
        onClick={() => overlay() === 'nav' ? choose(i()) : openNav()}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d={icons[i()]}/></svg> {overlay() === 'nav' && name}
      </button>}</For>
      <Show when={update()}>{state => <button class="nav-update" aria-label="Güncelleme" data-focused={navFocused('update')}
        onClick={() => overlay() === 'nav' ? pick('update') : openNav()}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d={updateIcon}/></svg>
        {overlay() === 'nav' && (state().phase === 'downloading' ? 'İndiriliyor %' + state().progress : 'Güncelle')}
      </button>}</Show>
    </nav>
    <Show when={overlay() === 'update'}><Update close={() => show('')}/></Show>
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
