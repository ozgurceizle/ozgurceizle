/** @jsxImportSource solid-js */
import {createEffect, For, onCleanup, onMount, Show, on} from 'solid-js';
import {isFocused, popScreen, pushScreen, setFocus} from '../core/focus';
import {acknowledge, currentVersion, installUpdate, openPermission, snooze, startUpdate, update, type UpdatePhase} from '../data/update';
import './update.css';

const titles: Record<UpdatePhase, string> = {
  available: 'Yeni sürüm hazır', permission: 'Bir izin gerekiyor', downloading: 'Güncelleme iniyor',
  ready: 'Kuruluma hazır', installing: 'Kurulum açıldı', error: 'Güncellenemedi',
};
type Action = [label: string, run: () => void];

export function Update(props: {close: () => void}) {
  const phase = () => update()?.phase ?? 'available';
  function later() {
    if (phase() === 'available' || phase() === 'permission') snooze();
    props.close();
  }
  const actions = (): Action[] => {
    switch (phase()) {
      case 'available': return [['Şimdi güncelle', startUpdate], ['Sonra', later]];
      case 'permission': return [['İzin ver', openPermission], ['Devam et', startUpdate], ['Sonra', later]];
      case 'downloading': return [['Arka planda indir', later]];
      case 'ready': return [['Kur', () => void installUpdate()], ['Sonra', later]];
      case 'installing': return [['Kurulumu yeniden aç', () => void installUpdate()], ['Kapat', later]];
      case 'error': return [['Yeniden dene', startUpdate], ['Kapat', later]];
    }
  };
  const status = (): Record<UpdatePhase, string> => ({
    available: 'İzlediklerin, listelerin ve ayarların korunur.',
    permission: 'Açılan ekranda Özgürce İzle için “bilinmeyen uygulamaları yükleme” iznini aç, sonra geri dön. İndirme kendiliğinden başlar.',
    downloading: 'İndiriliyor. Bu ekranı kapatıp izlemeye devam edebilirsin.',
    ready: 'İndirme bitti, kuruluma hazır.',
    installing: 'Kurulum ekranında “Güncelle”yi seç. Uygulama kendini yenileyip kapanabilir.',
    error: update()?.error ?? 'Güncelleme tamamlanamadı.',
  });
  onMount(() => {
    acknowledge();
    pushScreen({
      id: 'update', rows: () => [{id: 'update', size: () => actions().length}],
      onSelect: (_, i) => actions()[i]?.[1](),
      onBack: () => { later(); return true; },
    });
  });
  onCleanup(popScreen);
  createEffect(on(phase, (now, before) => {
    if (before === undefined || now === before) return;
    setFocus('update', 0);
    // Ekran açıkken biten indirme beklemeden kuruluma geçer.
    if (now === 'ready') { acknowledge(); void installUpdate(); }
  }));
  return <section class="tv-update" role="dialog" aria-label="Güncelleme">
    <section>
      <h1>{titles[phase()]}</h1>
      <p class="versions">{currentVersion}<svg viewBox="0 0 24 24" aria-label="yeni sürüm" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h16M14 6l6 6-6 6"/></svg><b>{update()?.version}</b></p>
      <p role="status">{status()[phase()]}</p>
      <Show when={phase() === 'downloading'}>
        <section class="update-progress"><progress max="100" value={update()?.progress}/><b>%{update()?.progress}</b></section>
      </Show>
      <footer><For each={actions()}>{([label, run], i) =>
        <button data-focused={isFocused('update', i())()} onClick={run}>{label}</button>}
      </For></footer>
    </section>
    <Show when={update()?.notes.length}>
      <aside><h2>Neler değişti</h2><ul><For each={update()!.notes}>{note => <li>{note}</li>}</For></ul></aside>
    </Show>
  </section>;
}
