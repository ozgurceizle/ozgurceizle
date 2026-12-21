/** @jsxImportSource solid-js */
import {createSignal, For, Show} from 'solid-js';
import {exit} from '@tauri-apps/api/app';
import {focused, popScreen, pushScreen} from './core/focus';
import {Catalog} from './screens/Catalog';
import {Settings} from './screens/Settings';
import {preferences} from './data/settings';
import {switchProfile} from '../profiles';

const pages = ['Ana sayfa', 'Filmler', 'Diziler', 'Canlı TV', 'Arama', 'Listem', 'Ayarlar'];

export default function App() {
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
      <For each={pages}>{(name,i) => <button aria-label={name}
        aria-current={name === page() ? 'page' : undefined}
        data-focused={focused().screen === 'nav' && focused().row === name}
        onClick={() => overlay() === 'nav' ? choose(i()) : openNav()}>
        {['⌂','▶','▤','◉','⚲','♥','⚙'][i()]} {overlay() === 'nav' && name}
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
