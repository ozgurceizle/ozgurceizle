/** @jsxImportSource solid-js */
import {createMemo, createResource, createSignal, For, onCleanup, onMount} from 'solid-js';
import {invoke} from '@tauri-apps/api/core';
import {api} from '../../api';
import {qualityLabel, QUALITY_OPTIONS} from '../../quality';
import {switchProfile} from '../../profiles';
import {settings, saveSettings, preferences, change} from '../data/settings';
import {focused, pushScreen, popScreen} from '../core/focus';

declare const __TV_VERSION__: string;
function next<T>(items: readonly T[], current: T) {
  return items[(items.indexOf(current)+1) % items.length];
}

export function Settings(props: {openNav: () => boolean; exit: () => boolean}) {
  const [providers, {refetch}] = createResource(api.providers);
  const [message, report] = createSignal('');
  const [position, scroll] = createSignal(0);
  const state = (on: boolean) => on ? 'Açık' : 'Kapalı';

  async function check() {
    report('Güncellemeler denetleniyor…');
    try {
      const release = await invoke<{version:string}>('latest_release');
      const version = release.version.replace(/^v/, '');
      report(version.localeCompare(__TV_VERSION__, 'en', {numeric:true}) > 0
        ? 'Yeni sürüm mevcut · ' + version : 'Sürüm güncel');
    } catch { report('Güncelleme bilgisine ulaşılamadı'); }
  }
  function clearCache() {
    for (const name of ['catalogCache.v1','meta.v2','avatarCache.v1'])
      localStorage.removeItem('ozgurceizle.' + name);
    report('Kayıtlı katalog, içerik bilgisi ve avatar önbelleği temizlendi');
  }
  function classic() {
    localStorage.setItem('ozgurceizle.tvClassic','1');
    location.reload();
  }
  function toggle(id:string) {
    const hidden = new Set(settings().hiddenProviders);
    if (!hidden.delete(id)) hidden.add(id);
    saveSettings({hiddenProviders:[...hidden]});
  }

  const rows = createMemo(() => {
    const p = preferences();
    const item = (label:string, value:string, run:()=>void) => ({label,value,run});
    const list = providers.error ? [] : providers() ?? [];
    return [
      item('Oynatma · Varsayılan kalite',qualityLabel(p.quality),
        () => change({quality:next(QUALITY_OPTIONS.map(o => o.value as number),p.quality)})),
      item('Otomatik sonraki bölüm',state(p.autoNext),() => change({autoNext:!p.autoNext})),
      item('Altyazı · Dil',p.subtitle === 'tr' ? 'Türkçe' : p.subtitle === 'en' ? 'İngilizce' : 'Kapalı',
        () => change({subtitle:next(['tr','en','off'],p.subtitle)})),
      item('Altyazı boyutu','%'+p.size,() => change({size:next([80,100,120,150],p.size)})),
      item('Görünüm · Animasyonları azalt',state(p.reduced),() => change({reduced:!p.reduced})),
      item('Depolama · Önbelleği temizle','',clearCache),
      item('Profil değiştir','',switchProfile),
      item('Klasik TV arayüzü','Yeniden başlat',classic),
      item('Hakkında · v'+__TV_VERSION__,'Güncellemeleri denetle',check),
      ...list.map(o => item('Kaynaklar · '+o.name,state(!settings().hiddenProviders.includes(o.id)),()=>toggle(o.id))),
      ...(!list.length ? [item('Kaynaklar',providers.loading ? 'Yükleniyor…' : 'Kaynak bulunamadı · Tekrar dene',()=>void refetch())] : []),
    ];
  });
  function select(i:number) {
    report('');
    try { rows()[i]?.run(); }
    catch { report('İşlem yapılamadı. Depolama alanını kontrol edin.'); }
  }
  onMount(() => pushScreen({
    id:'settings', rows:() => rows().map((_,i) => ({id:String(i),size:()=>1,
      onEdge:d => d === 'left' && props.openNav()})),
    onSelect:id => select(Number(id)), onBack:props.exit, onFocus:id => scroll(Number(id)),
  }));
  onCleanup(popScreen);
  return <section class="settings">
    <h1>Ayarlar</h1>
    <p role="status">{message()}</p>
    <section class="options">
      <article style={{transform:'translate3d(0,-'+Math.max(0,position()-3)*8+'vh,0)'}}>
        <For each={rows()}>{(row,i) => <button
          data-focused={focused().screen === 'settings' && focused().row === String(i())}
          onClick={() => select(i())}>{row.label}<strong>{row.value}</strong></button>}</For>
      </article>
    </section>
  </section>;
}
