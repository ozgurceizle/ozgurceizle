/** @jsxImportSource solid-js */
import {avatarFor} from './data/avatar';
import {createResource, createSignal, For, Show} from 'solid-js';
import {exit} from '@tauri-apps/api/app';
import {focused, popScreen, pushScreen} from './core/focus';
import {Catalog} from './screens/Catalog';
import {Settings} from './screens/Settings';
import {preferences} from './data/settings';
import {activeProfile, switchProfile} from '../profiles';

const icons = [
  'M3 10 12 3l9 7v11h-6v-7H9v7H3Z',
  'M3 4h18v16H3zM7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4',
  'M3 8h18v13H3zM6 4h12M10 12l5 2.5-5 2.5z',
  'M2 6h20v13H2zM7 22h10M9 2l3 4 3-4',
  'M17 17l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  'M5 3h14v18l-7-5-7 5z',
  'M12 2l2 3 4-.3 1 3.6 3 2.2-1 3.5-2 2 .1 3.3-4 .3-3.1 2.4-3-2.4-4-.3V16l-2-2-1-3.5 3-2.2 1-3.6 4 .3zM16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
];
const pages = ['Ana sayfa', 'Filmler', 'Diziler', 'Canlı TV', 'Arama', 'Listem', 'Ayarlar'];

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
      id:'nav', rows: () => pages.map(id => ({id, size: () => 1,
        onEdge: dir => dir === 'right' && close()})),
      onSelect: id => choose(pages.indexOf(id)), onBack: close,
    }, {row: page()});
    return true;
  }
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
      ? <Settings openNav={openNav} exit={confirmExit}/>
      : <Catalog page={name} openNav={openNav} exit={confirmExit}/>}</Show>
    <nav class="drawer" data-open={overlay() === 'nav'}>
      <img src="/logo.svg" alt="Özgürce İzle" decoding="async"/>
      <strong class="nav-user">
        <Show when={!avatar.error && avatar()} fallback={profile?.name.slice(0,1).toLocaleUpperCase('tr') || 'Ö'}>
          {uri=><img decoding="async" src={uri()} alt={profile?.name}/>}
        </Show>
      </strong>
      <For each={pages}>{(name,i) => <button aria-label={name}
        aria-current={name === page() ? 'page' : undefined}
        data-focused={focused().screen === 'nav' && focused().row === name}
        onClick={() => overlay() === 'nav' ? choose(i()) : openNav()}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d={icons[i()]}/></svg> {overlay() === 'nav' && name}
      </button>}</For>
    </nav>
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
