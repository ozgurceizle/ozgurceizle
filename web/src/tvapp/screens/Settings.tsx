/** @jsxImportSource solid-js */
import {createMemo, createSignal, lazy, Show, For, onCleanup, Suspense} from 'solid-js';
import {createResource} from '../core/resource';
import {checkForUpdate, currentVersion, update} from '../data/update';
import {api} from '../../api';
import {qualityLabel, QUALITY_OPTIONS} from '../../quality';
import {manageProfiles, switchProfile} from '../../profiles';
import {SUBTITLE_BACKGROUNDS, SUBTITLE_COLORS, SUBTITLE_POSITIONS, SUBTITLE_SIZES, withCurrent, type SubtitleStyle} from '../../player/subtitleStyle';
import {settings, saveSettings, preferences, change} from '../data/settings';
import {esitlemeVar} from '../../esitle/baslat';
import {kopruModu, kopruyleCalisir} from '../../kopruModu';
import {sifrelemeVar} from '../paket/cihaz';
import {dokunmatigeGec, kopru, sayfaVarken} from '../paket/istemci';
import {YASAL_ADRES} from '../../yasal';
import {YOUTUBE_PROVIDER} from '../../youtube';
import {account, loadAccount, sync} from '../data/account';
import type {AccountTask} from './Account';
import {Icon, type IconName} from '../core/Icon';
import {focused, setFocus, pushScreen, popScreen, useScreen} from '../core/focus';

const Account = lazy(() => import('./Account').then(m => ({default: m.Account})));

export function Settings(props: {openNav: () => boolean; exit: () => boolean; openUpdate: () => void}) {
  const [providers, {refetch}] = createResource(api.providers);
  const [message, report] = createSignal('');
  const [position, scroll] = createSignal(0);
  let gone = false;
  onCleanup(() => { gone = true; });
  async function check() {
    report('Güncellemeler denetleniyor…');
    const result = await checkForUpdate();
    if (gone) return;
    report(result === 'failed' ? 'Güncelleme bilgisine ulaşılamadı. Bağlantını kontrol et.' : result === 'current' ? 'En güncel sürümü kullanıyorsun.' : '');
    if (result === 'found' && focused().screen === 'settings') props.openUpdate();
  }
  function clearCache() {
    for (const name of ['catalogCache.v1','meta.v2','avatarCache.v1'])
      localStorage.removeItem('ozgurceizle.' + name);
    report('Kayıtlı katalog, içerik bilgisi ve avatar önbelleği temizlendi');
  }
  function classic() {
    localStorage.setItem('ozgurceizle.tvClassic.v2','1');
    location.reload();
  }
  function toggle(id:string) {
    const hidden = new Set(settings().hiddenProviders);
    if (!hidden.delete(id)) hidden.add(id);
    saveSettings({hiddenProviders:[...hidden]});
  }

  const groupIcons: IconName[] = ['playback','subtitles','sources','app','account'];
  const groups = ['Oynatma','Altyazılar','Kaynaklar','Uygulama', ...(esitlemeVar && (!kopruyleCalisir() || sifrelemeVar()) ? ['Hesap'] : [])];
  const [group, section] = createSignal(0);
  const [inside, enter] = createSignal(false);
  const [task, open] = createSignal<AccountTask>();
  const openAccount = () => void loadAccount().catch(() => report('Hesap açılamadı. Uygulamayı yeniden başlat.'));
  type Choice = {label:string; run:()=>void; checked:boolean};
  const [sheet, show] = createSignal<{title:string; options:Choice[]}>();
  function dismiss() {
    popScreen();
    show(undefined);
    return true;
  }
  function choices(title:string, options:Choice[]) {
    show({title,options});
    pushScreen({
      id:'settings-choice', rows:()=>options.map((_,i)=>({id:String(i),size:()=>1})),
      onSelect:id=>{ dismiss(); options[Number(id)].run(); },
      onBack:dismiss,
    }, {row:String(options.findIndex(o=>o.checked))});
  }

  const rows = createMemo(() => {
    const p = preferences();
    const item = (label:string, hint:string, run:()=>void, value:string|boolean='') => ({label,hint,value,run});
    function pick<T>(label:string,hint:string,values:readonly T[],current:T,format:(v:T)=>string,save:(v:T)=>void) {
      return item(label,hint,()=>choices(label,values.map(v=>({
        label:format(v),checked:v===current,run:()=>save(v),
      }))),format(current));
    }
    const restyle = (patch:Partial<SubtitleStyle>) => change({style:{...p.style,...patch}});
    function look(label:string,hint:string,presets:typeof SUBTITLE_SIZES,key:'size'|'background'|'position') {
      const options = withCurrent(presets,p.style[key]);
      return pick(label,hint,options.map(o=>o[0]),p.style[key],v=>options.find(o=>o[0]===v)![1],v=>restyle({[key]:v}));
    }
    switch (group()) {
      case 0: return [
        pick('Varsayılan kalite','Bağlantına uygun en yüksek çözünürlüğü seç.',QUALITY_OPTIONS.map(o=>Number(o.value)),p.quality,qualityLabel,quality=>change({quality})),
        item('Otomatik sonraki bölüm','Bölüm bittiğinde sıradakini başlat.',()=>change({autoNext:!p.autoNext}),p.autoNext),
        item('Animasyonları azalt','Kart büyütme ve geçiş efektlerini kapat.',()=>change({reduced:!p.reduced}),p.reduced),
      ];
      case 1: return [
        pick('Altyazı dili','Varsa bu dildeki altyazıyı aç.',['tr','en','off'],p.subtitle,v=>v==='tr'?'Türkçe':v==='en'?'İngilizce':'Kapalı',subtitle=>change({subtitle})),
        look('Yazı boyutu','Oynatıcıdaki altyazının boyutu.',SUBTITLE_SIZES,'size'),
        look('Arka plan saydamlığı','Altyazının arkasındaki zeminin koyuluğu.',SUBTITLE_BACKGROUNDS,'background'),
        look('Altyazı konumu','Altyazının ekrandaki yüksekliği.',SUBTITLE_POSITIONS,'position'),
        pick('Altyazı rengi','Yazının rengi.',Object.keys(SUBTITLE_COLORS),p.style.color,v=>SUBTITLE_COLORS[v]!.label,color=>restyle({color})),
        item('Kalın yazı','Altyazıyı kalın harflerle göster.',()=>restyle({bold:!p.style.bold}),p.style.bold),
      ];
      case 2: {
        const list = (providers.error ? [] : providers() ?? []).filter(o => !import.meta.env.VITE_TV_PAKET || o.id !== YOUTUBE_PROVIDER);
        return list.length ? list.map(o=>item(o.name,'Bu kaynağı katalogda göster.',()=>toggle(o.id),!settings().hiddenProviders.includes(o.id)))
          : [item(providers.loading?'Yükleniyor…':'Tekrar dene','Kaynak listesini yenile.',()=>void refetch())];
      }
      case 4: {
        const now = account();
        const api = sync();
        if (!now || !api || now.durum === 'yukleniyor') return [item('Hesap açılıyor…','',openAccount)];
        switch (now.durum) {
          case 'mesgul': return [item('Uygulama başka bir pencerede de açık','Hesap için öteki pencereyi kapat.',openAccount)];
          case 'cikarildi': return [item('Bu cihaz artık hesapta değil','İzlediklerin burada duruyor.',()=>void api.kapat().catch(e=>report(api.hataMetni(e))),'Tamam')];
          case 'kapali': return now.hata != null ? [item('Tekrar dene','Hesap bilgisi bu cihazdan okunamadı.',()=>void api.basla())] : [
            item('Yeni hesap aç','İlk cihazın buysa. Kaldığın yer ve listelerin cihazların arasında eşitlenir.',()=>open('create')),
            item('Hesabıma bağlan','Hesabın telefonunda ya da bilgisayarındaysa.',()=>open('join')),
            item('Kurtarma koduyla gir','Öteki cihazlara ulaşamıyorsan.',()=>open('recover')),
          ];
          case 'acik': return now.bekleyenKod ? [item('Kurtarma kodunu yaz ve sakla','Kodu yazdığını henüz onaylamadın. Hesap ayarları ondan sonra açılır.',()=>open('code'),'Göster')] : [
            item('Şimdi eşitle',now.hata != null ? api.hataMetni(now.hata) : now.son ? 'Eşitlendi: '+api.neZaman(now.son) : 'Eşitleniyor…',()=>void api.esitle(),now.calisiyor ? 'Eşitleniyor' : ''),
            ...now.cihazlar.map(c=>c.buCihaz ? item(c.isim,'Bu cihaz',()=>open('leave'),'Kapat') : item(c.isim,api.gunMetni(c.gun),()=>open(c),'Çıkar')),
            item('Cihaz ekle','Telefonunu, bilgisayarını ya da başka bir TV’yi bağla.',()=>open('add')),
            item('Yeni kurtarma kodu al','Eskisini kaybettiysen ya da biri gördüyse.',()=>open('renew')),
            item('Hesabı sil','Sunucudaki bütün kayıtlar silinir.',()=>open('delete')),
          ];
        }
      }
      default: return [
        ...(kopruyleCalisir() ? [item('Bağlı cihaz','Filmler ve yayınlar bu cihazdan gelir. Yüklü sürüm '+currentVersion+'.',()=>choices('Bağlı cihaz',[
          {label:'Bağlı kalsın',checked:true,run:()=>undefined},
          {label:'Bağlantıyı kaldır',checked:false,run:()=>void kopru()?.ayril()},
        ]),kopru()?.kopruKaydi()?.ad)] : [item('Güncelleme','Yüklü sürüm '+currentVersion,check,update() ? update()!.version+' hazır' : 'Denetle')]),
        item('Önbelleği temizle','Kayıtlı katalog, içerik bilgisi ve avatarları sil.',clearCache),
        item('Profil değiştir','Profil seçimine dön.',()=>sayfaVarken(switchProfile)),
        item('Profilleri düzenle','Ad, resim, yaş sınırı ve PIN. Profil ekle ya da sil.',()=>sayfaVarken(manageProfiles)),
        item('Yasal metinler','Kullanım koşulları, gizlilik ve telif bildirimi: '+YASAL_ADRES.replace('https://',''),()=>report('Metinlerin tamamı bu adreste ve telefon uygulamasında Ayarlar > Hakkında bölümünde.')),
        ...(kopruModu() ? [item('Dokunmatik görünüm','Telefon, tablet ve bilgisayar için. Bu tarayıcı hep o görünümle açılır.',dokunmatigeGec)] : []),
        ...(kopruyleCalisir() ? [] : [item('Klasik TV arayüzü','Uygulamayı klasik görünümde yeniden başlat.',classic)]),
      ];
    }
  });
  function pane(right:boolean) {
    enter(right);
    setFocus(String(right ? 0 : group()),0);
    return true;
  }
  function select(i:number) {
    report('');
    try { rows()[i]?.run(); }
    catch { report('İşlem yapılamadı. Depolama alanını kontrol edin.'); }
  }
  useScreen({
    id:'settings', rows:() => (inside()?rows():groups).map((_,i) => ({id:String(i),size:()=>1,
      onEdge:d => d==='left' ? (inside()?pane(false):props.openNav()) : d==='right' && !inside() && pane(true)})),
    onSelect:id => inside()?select(Number(id)):pane(true),
    onBack:()=>inside()?pane(false):props.openNav(),
    onFocus:id => { if (inside()) scroll(Number(id)); else { section(Number(id)); scroll(0); report(''); if (Number(id) === 4) openAccount(); } },
  });
  const active = (i:number,right:boolean) => focused().screen==='settings' && inside()===right && focused().row===String(i);
  return <><section class="settings">
    <h1>Ayarlar</h1>
    <aside>
      <For each={groups}>{(name,i)=>
        <button data-focused={active(i(),false)} aria-current={group()===i()?'true':undefined}
          onClick={()=>{section(i());pane(true);}}><Icon name={groupIcons[i()]!} filled={group()===i()}/>{name}</button>}
      </For>
    </aside>
    <section class="options">
      <article style={{transform:'translate3d(0,-'+Math.max(0,position()-4)*7.5+'rem,0)'}}>
        <For each={rows()}>{(row,i) => <button data-focused={active(i(),true)}
          onClick={() => {enter(true);setFocus(String(i()),0);select(i());}}>
          <strong>{row.label}<small>{row.hint}</small></strong>
          {typeof row.value==='boolean'
            ? <i role="switch" aria-checked={row.value} aria-label={row.label}/>
            : <b>{row.value}<Icon name="next"/></b>}
        </button>}</For>
      </article>
    </section>
    <p role="status">{message()}</p>
    <Show when={sheet()}>{data=><section class="choice" role="dialog">
      <h2>{data().title}</h2>
      <For each={data().options}>{(o,i)=><button data-focused={focused().row===String(i())}
        onClick={()=>{dismiss();o.run();}}>{o.label}<Show when={o.checked}><Icon name="check"/></Show></button>}</For>
    </section>}</Show>
  </section>
  <Show when={task()} keyed>{next=><Suspense><Account task={next} close={()=>open()}/></Suspense>}</Show></>;
}
