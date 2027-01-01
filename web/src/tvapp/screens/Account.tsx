/** @jsxImportSource solid-js */
import {createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, untrack} from 'solid-js';
import {blockPhoneInput, listenRemoteSearch} from '../../remoteControl';
import {sayiMetni} from '../../esitle/kod';
import {yerelVeriVar} from '../../esitle/kopru';
import type {baglantiKodu, CihazBilgisi} from '../../esitle/esitleme';
import {account, loadAccount, sync} from '../data/account';
import {isFocused, setFocus, useScreen} from '../core/focus';
import './account.css';

/** Ayarlardaki satırın başlattığı iş; `code`: yazıldığı onaylanmamış kurtarma kodu, `welcome`: ilk açılıştaki soru. */
export type AccountTask = 'welcome' | 'code' | 'create' | 'join' | 'recover' | 'add' | 'renew' | 'leave' | 'delete' | CihazBilgisi;
type Action = [label: string, run: () => void];
interface Step {
  title: string;
  text?: string;
  /** Büyük puntoyla: karşılaştırılacak sayı ya da yazılacak kod. */
  code?: string;
  /** Kodun yazılacağı uzunluk; verilirse tuşlar açılır. */
  typing?: number;
  /** Ağ beklenirken kendiliğinden geldi: önceki ekrana basılan OK buna sayılmaz. */
  sudden?: boolean;
  /** Geri tuşu; verilmezse ekran kapanır. */
  back?: () => void;
  actions: Action[];
  /** Düğmelerin altında, geri planda duran ikinci yol. */
  more?: Action;
  /** Sağda eşleme bulutu: okunmayı bekliyor, okundu, bağlandı. */
  cloud?: 'live' | 'used' | 'won';
}
type Room = Awaited<ReturnType<typeof baglantiKodu>>;
type Match = Awaited<ReturnType<Room['katilim']>>;

// Karıştırılan I, L, O, U harfleri kodlarda yoktur.
const keys = ['01234567', '89ABCDEF', 'GHJKMNPQ', 'RSTVWXYZ'].map(line => [...line]).concat([['Sil', 'Temizle']]);
const RECOVERY_LENGTH = 28;
const SETTLE_MS = 1000;
/** Kod alınamayınca ilk bekleme; her seferinde ikiye katlanır. */
const RETRY_MS = 5_000;
const RETRY_MAX_MS = 60_000;
/** Bundan uzun yaşayan odanın süresi dolmuştur: yenisi beklemeden alınır. */
const ROOM_MIN_MS = 60_000;
const WON_MS = 2_000;
const SYNC_MAX_MS = 15_000;
const grouped = (text: string) => text.replace(/(.{4})(?=.)/g, '$1-');

/** Süre dolunca, internet ya da ekran geri gelince veya vazgeçilince döner. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(done => {
    const end = () => {
      clearTimeout(timer);
      window.removeEventListener('online', end);
      document.removeEventListener('visibilitychange', end);
      signal.removeEventListener('abort', end);
      done();
    };
    const timer = setTimeout(end, ms);
    window.addEventListener('online', end);
    document.addEventListener('visibilitychange', end);
    signal.addEventListener('abort', end);
    if (signal.aborted) end();
  });
}

/** Her kod kendi tuvalini alır: durdurulan tuval yeniden çizilmez. */
function Cloud(props: {data: Uint8Array; won: boolean}) {
  let canvas!: HTMLCanvasElement;
  let gone = false;
  const [drawing, draw] = createSignal<import('../../bulut').Cizim>();
  onMount(() => void import('../../bulut').then(({bulutCiz, kodla}) => {
    if (gone) return;
    canvas.width = canvas.height = Math.min(800, Math.round(canvas.clientWidth * devicePixelRatio) || 800);
    const still = !!canvas.closest('[data-reduced=true]') || matchMedia('(prefers-reduced-motion: reduce)').matches;
    draw(bulutCiz(canvas, kodla(props.data), {azHareket: still}));
  }).catch(error => console.warn('bulut:', error)));
  createEffect(() => { if (props.won) void drawing()?.tamam(); });
  onCleanup(() => {
    gone = true;
    untrack(drawing)?.dur();
  });
  return <canvas ref={canvas} aria-hidden="true"/>;
}

export function Account(props: {task: AccountTask; close: () => void}) {
  const api = () => untrack(sync)!;
  const welcoming = untrack(() => props.task) === 'welcome';
  const [typed, type] = createSignal('');
  /** Süren işi başlatan düğme. */
  const [busy, setBusy] = createSignal<() => void>();
  const [error, report] = createSignal('');
  const abort = new AbortController();
  const [room, offer] = createSignal<Room>();
  const [trouble, setTrouble] = createSignal(false);
  /** Ekrandaki kodun ve ondan doğan bağlantının ömrü. */
  let pairing = new AbortController();
  onCleanup(() => {
    abort.abort();
    pairing.abort();
  });

  /** İlk açılışta alt adımlardan uygulamaya değil soruya dönülür. */
  const home = () => welcoming ? welcome() : props.close();
  const cancel: Action = ['Vazgeç', home];
  const [step, setStep] = createSignal<Step>({title: '', actions: []});
  let settled = 0;
  let pressed: (() => void) | undefined;
  function show(next: Step) {
    if (abort.signal.aborted) return;
    report('');
    type('');
    if (!next.cloud) pairing.abort();
    setStep(next);
    settled = next.sudden ? performance.now() + SETTLE_MS : 0;
    setFocus(next.typing ? 'key0' : 'actions', 0);
  }
  /** Kendiliğinden gelen ekranda, basışlar bir saniye durulana dek OK sayılmaz. */
  function press(act?: () => void) {
    const now = performance.now();
    if (now < settled) settled = now + SETTLE_MS;
    else {
      pressed = act;
      act?.();
    }
  }
  async function run(task: () => Promise<unknown>) {
    if (busy()) return;
    setBusy(() => pressed ?? (() => undefined));
    report('');
    try { await task(); }
    catch (reason) { if (!abort.signal.aborted) report(sync()?.hataMetni(reason) ?? 'Hesap açılamadı. Uygulamayı yeniden başlat.'); }
    finally { setBusy(); }
  }

  /** Kod yanlışlıkla kapanmaz: OK de Geri de önce yazıldığını sorar. Uygulama kapansa da ayarlarda durur. */
  function recoveryCode(code: string) {
    const again = () => recoveryCode(code);
    const ask = () => show({
      title: 'Kodu yazdın mı?', back: again,
      text: 'Bir daha gösterilmez. Yazmadıysan, bütün cihazlarını kaybettiğinde hesabına giremezsin.',
      actions: [['Koda dön', again], ['Evet, yazdım', () => void run(async () => { await api().koduYazdim(); props.close(); })]],
    });
    show({
      title: 'Kurtarma kodunu yaz ve sakla', code, sudden: true, back: ask,
      text: 'Bütün cihazlarını kaybedersen hesaba yalnız bu kodla girebilirsin. Kodu gören herkes hesabına girebilir; kimseye gönderme.'
        + (welcoming ? '\n\nŞimdi yazamıyorsan kod Ayarlar > Hesap’ta seni bekler.' : ''),
      actions: [['Yazdım, devam et', ask], ...(welcoming ? [['Sonra', props.close] as Action] : [])],
    });
  }
  const renew: Action = ['Yeni kod al', () => void run(async () => recoveryCode(await api().yeniKurtarmaKodu()))];

  /** Bu cihazda kayıt varsa hesaba girmeden önce ne olacağı sorulur. */
  function withLocal(next: (separate: boolean) => void, cloud?: 'used') {
    if (!yerelVeriVar()) return next(false);
    show({
      title: 'Bu TV’de izlediklerin ne\u00a0olsun?', cloud,
      text: 'TV’yi sen kullanıyorsan birleştir. Başkası kullanıyorsa kayıtları ayrı bir profile taşınır, seninkilerle karışmaz.',
      actions: [['Birleştir', () => next(false)], ['Ayrı profil yap', () => next(true)], cancel],
    });
  }

  /** Kod gösterir, süresi dolunca yeniler; öteki cihaz katılınca sayıyı sorar. */
  async function pair() {
    pairing.abort();
    const {signal} = pairing = new AbortController();
    offer(undefined);
    setTrouble(false);
    for (let pause = RETRY_MS; !signal.aborted;) {
      const since = Date.now();
      try {
        await loadAccount();
        if (signal.aborted) return;
        // Hesap zaten varmış; yalnız açık olduğu işareti silinmiş.
        if (welcoming && account()?.durum === 'acik') return props.close();
        const next = await api().baglantiKodu(signal);
        if (signal.aborted) return;
        offer(next);
        setTrouble(false);
        const match = await next.katilim();
        if (signal.aborted) return;
        // O sırada yeni hesap açılıyorsa bu cihaz başka hesaba bağlanmaz.
        if (!busy()) return compare(match.sayi, () => withLocal(separate => void connect(match, separate), 'used'), 'used');
      } catch { /* aşağıda yenilenir */ }
      if (signal.aborted) return;
      const expired = Date.now() - since > ROOM_MIN_MS;
      if (expired) pause = RETRY_MS;
      else {
        offer(undefined);
        setTrouble(true);
        await wait(pause, signal);
        pause = Math.min(RETRY_MAX_MS, pause * 2);
      }
      // Ekran kapalıyken sunucudan boşuna kod istenmez.
      while (document.hidden && !signal.aborted) await wait(RETRY_MAX_MS, signal);
    }
  }

  function compare(number: string, confirm: () => unknown, cloud?: 'used') {
    show({
      title: 'Sayılar aynı mı?', code: sayiMetni(number), sudden: true, cloud,
      text: 'Öteki ekranla aynıysa iki yerde de onayla. Farklıysa vazgeç: araya başka bir cihaz girmiş olabilir.',
      actions: [cancel, ['Sayılar aynı', () => void confirm()]],
    });
  }

  /** Bu TV'yi hesaba ekler: öteki ekranda da onaylanınca biter. */
  async function connect({sayi, onayla}: Match, separate: boolean) {
    const {signal} = pairing;
    show({
      title: 'Öteki cihazda da onayla', code: sayiMetni(sayi), sudden: true, cloud: 'used',
      text: 'Orada da “Sayılar aynı” denince bu TV hesabına bağlanır.', actions: [cancel],
    });
    try {
      await onayla(separate);
    } catch (reason) {
      if (!signal.aborted) show({
        title: 'Bağlanamadı', text: api().hataMetni(reason), sudden: true,
        actions: [['Yeniden dene', welcoming ? welcome : join], cancel],
      });
      return;
    }
    show({
      title: 'Hesabın bu TV’de', text: 'Kaldığın yerler ve listelerin getiriliyor.', cloud: 'won', back: props.close,
      actions: [['Devam', props.close]],
    });
    await Promise.all([arrival(), wait(WON_MS, abort.signal)]);
    if (!abort.signal.aborted) props.close();
  }
  /** Hesaptaki kayıtlar gelene dek, ama uzun sürerse beklemeden. */
  const arrival = () => Promise.race([api().esitle(), wait(SYNC_MAX_MS, abort.signal)]);

  function join() {
    show({
      title: 'Hesabına bağlan', cloud: 'live',
      text: 'Hesabının açık olduğu telefonda Ayarlar > Hesap > Cihaz\u00a0ekle’yi aç, kamerayı buluta tut.\n\nBilgisayarda ya da kamera açılmazsa bulutun altındaki kodu yaz.',
      actions: [cancel],
    });
    void pair();
  }

  function welcome() {
    show({
      // Açılışı beklerken ya da bir önceki ekranda basılan OK hesap açmasın.
      title: 'Kaldığın yer her cihazında', cloud: 'live', sudden: true,
      text: 'Yeni hesap tek tuşla açılır. E-posta ve şifre yok.\n\nHesabın varsa telefonunda Ayarlar > Hesap > Cihaz\u00a0ekle’yi aç, kamerayı buluta tut ya da kodu yaz.',
      // Geri, soruyu kazara kapatmasın: önce “Şimdi değil”e gider.
      back: () => isFocused('actions', 1)() ? props.close() : setFocus('actions', 1),
      actions: [['Yeni hesap aç', create], ['Şimdi değil', props.close]],
      more: ['Kurtarma kodum var', () => start('recover')],
    });
    void pair();
  }
  const create = () => void run(async () => {
    await loadAccount();
    if (abort.signal.aborted) return;
    // Beklerken ekran kapatılırsa hesap açılmaz.
    recoveryCode(await api().hesapAc(abort.signal));
  });

  function enter(title: string, text: string, length: number, submit: (code: string) => Promise<unknown>) {
    show({title, text, typing: length, actions: [['Devam', () => void run(() => submit(typed()))], cancel]});
  }

  function ask(title: string, text: string, label: string, task: () => Promise<unknown>) {
    show({title, text, actions: [cancel, [label, () => void run(async () => { await task(); })]]});
  }
  const then = (task: () => Promise<unknown>) => async () => { await task(); props.close(); };

  function start(task: AccountTask) {
    if (typeof task === 'object') return ask(`${task.isim} çıkarılsın mı?`,
      'Bu cihaz artık yeni kayıtları göremez. Üzerinde daha önce eşitlenmiş olanlar kalır.', 'Çıkar', async () => {
        await api().cihazCikar(task.ad);
        show({
          title: 'Cihaz çıkarıldı', sudden: true,
          text: 'Çıkardığın cihaz kurtarma kodunu biliyor olabilir. Kod o cihazda gösterildiyse ya da cihaz başkasının elindeyse yeni kod al; eskisi geçersiz olur.',
          actions: [['Şimdi değil', props.close], renew],
        });
      });
    switch (task) {
      case 'welcome': return welcome();
      case 'create': return show({
        title: 'Yeni hesap aç',
        text: 'Kaldığın yer, listelerin, takip ettiklerin ve profillerin cihazların arasında eşitlenir. E-posta ya da şifre istenmez. Kayıtların bu TV’den çıkmadan şifrelenir, sunucu içeriğini göremez.',
        actions: [['Hesap aç', create], cancel],
      });
      case 'join': return join();
      case 'recover': return withLocal(separate => enter('Kurtarma kodunu yaz', 'Hesabı açarken not aldığın 28 karakterlik kod. Kodu TV’nin kendi kumandasıyla yaz.', RECOVERY_LENGTH, async code => {
        if (await api().kurtar(code, separate, abort.signal)) show({
          title: 'Hesabına girdin', sudden: true, back: props.close,
          text: (welcoming ? 'Uygun olunca Ayarlar > Hesap’ta' : 'Şimdi') + ' cihaz listene bak. Orada tanımadığın ya da artık kullanmadığın bir cihaz varsa çıkar, ardından yeni kurtarma kodu al.',
          actions: [welcoming ? ['Devam', () => void run(async () => { await arrival(); props.close(); })] : ['Cihazlara bak', props.close]],
        });
        else report('Bu kodla bir hesap bulunamadı. Harfleri tek tek karşılaştır.');
      }));
      case 'add': return enter('Cihaz ekle', 'Eklenecek cihazda Ayarlar > Hesap > Hesabıma bağlan’ı seç, oradaki kodu buraya yaz. Yalnız yanındaki cihazı ekle: bütün kayıtlarını görür.', 8, async code => {
        const {sayi, onayla} = await api().cihazEkle(code, abort.signal);
        if (!abort.signal.aborted) compare(sayi, () => run(async () => { await onayla(); props.close(); }));
      });
      case 'code': return recoveryCode(account()?.bekleyenKod ?? '');
      case 'renew': return show({title: 'Yeni kurtarma kodu alınsın mı?', text: 'Eski kod hemen geçersiz olur.', actions: [cancel, renew]});
      case 'leave': return ask('Hesap bu TV’de kapatılsın mı?', (account()?.cihazlar.length ?? 0) > 1
        ? 'İzlediklerin ve listelerin burada kalır ama artık eşitlenmez. Öteki cihazların etkilenmez.'
        : 'Hesaptaki tek cihaz bu. Kapatınca hesaba yalnız kurtarma koduyla dönebilirsin. İzlediklerin burada kalır.', 'Kapat', then(() => api().kapat()));
      case 'delete': return ask('Hesap tamamen silinsin mi?', 'Sunucudaki bütün kayıtların silinir ve geri getirilemez. İzlediklerin her cihazın kendisinde kalır ama artık eşitlenmez.', 'Hesabı sil', then(() => api().hesabiSil()));
    }
  }

  function write(text: string) {
    const length = step().typing;
    if (!length) return;
    report('');
    type((typed() + text.toLocaleUpperCase('en').replace(/[^0-9A-Z]/g, '')).slice(0, length));
    if (typed().length === length) setFocus('actions', 0);
  }

  const rows = createMemo(() => [
    ...(step().typing ? keys.map((line, i) => ({id: 'key' + i, size: () => line.length, sameColumn: true})) : []),
    {id: 'actions', size: () => step().actions.length},
    {id: 'more', size: () => step().more ? 1 : 0},
  ]);
  useScreen({
    id: 'account', rows,
    onBack: () => { (step().back ?? home)(); return true; },
    onSelect(row, i) {
      if (row === 'actions') return press(step().actions[i]?.[1]);
      if (row === 'more') return press(step().more?.[1]);
      const key = keys[Number(row.slice(3))]![i]!;
      if (key === 'Sil') type(typed().slice(0, -1));
      else if (key === 'Temizle') type('');
      else write(key);
    },
  });
  onMount(() => {
    start(props.task);
    onCleanup(listenRemoteSearch(text => { type(''); write(text); }));
  });
  createEffect(() => {
    if (step().typing === RECOVERY_LENGTH) onCleanup(blockPhoneInput(() =>
      report('Kurtarma kodu telefondan yazılamaz: telefon kumandası şifresiz bağlanır. TV’nin kendi kumandasını kullan.')));
  });

  return <section class="tv-account" data-welcome={step().more ? '' : undefined} role="dialog" aria-label={step().title}>
    <section>
      <Show when={step().more}><img src="/logo.svg" alt=""/></Show>
      <h1>{step().title}</h1>
      <Show when={step().code}><p class="account-code" data-long={step().code!.length > 12 ? '' : undefined}>{step().code}</p></Show>
      <Show when={step().typing}>{length => <p class="account-code" data-long={length() > 12 ? '' : undefined}>
        {grouped(typed().padEnd(length(), '·'))}</p>}</Show>
      <p>{step().text}</p>
      <Show when={error()}><p class="account-error" role="alert">{error()}</p></Show>
      <footer><For each={step().actions}>{([label, act], i) =>
        <button data-focused={isFocused('actions', i())()} onClick={() => press(act)}>{busy() === act ? 'Bekleniyor…' : label}</button>}
      </For></footer>
      <Show when={step().more}>{more => <button class="account-more" data-focused={isFocused('more', 0)()} onClick={() => press(more()[1])}>{more()[0]}</button>}</Show>
    </section>
    <Show when={step().cloud}>{state => <aside class="account-cloud" data-state={state()}>
      <Show when={room()} keyed fallback={trouble()
        ? <p role="status">Kod şimdi alınamıyor. Kendiliğinden yeniden denenecek.</p> : <p class="account-late">Kod hazırlanıyor…</p>}>
        {now => <><Cloud data={now.bulut} won={state() === 'won'}/><strong>{now.kod}</strong></>}
      </Show>
    </aside>}</Show>
    <Show when={step().typing}><aside class="account-keys"><For each={keys}>{(line, n) => <For each={line}>{(key, i) =>
      <button data-focused={isFocused('key' + n(), i())()} onClick={() => key.length === 1 ? write(key) : type(key === 'Sil' ? typed().slice(0, -1) : '')}>{key}</button>}
    </For>}</For></aside></Show>
  </section>;
}
