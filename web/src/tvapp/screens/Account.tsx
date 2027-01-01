/** @jsxImportSource solid-js */
import {createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, untrack} from 'solid-js';
import {blockPhoneInput, listenRemoteSearch} from '../../remoteControl';
import {qrPath} from '../../qr';
import {yerelVeriVar} from '../../esitle/kopru';
import type {CihazBilgisi} from '../../esitle/esitleme';
import {account, sync} from '../data/account';
import {isFocused, setFocus, useScreen} from '../core/focus';
import './account.css';

/** Ayarlardaki satırın başlattığı iş; `code`: yazıldığı onaylanmamış kurtarma kodu. */
export type AccountTask = 'code' | 'create' | 'join' | 'recover' | 'add' | 'renew' | 'leave' | 'delete' | CihazBilgisi;
type Action = [label: string, run: () => void];
interface Step {
  title: string;
  text?: string;
  /** Büyük puntoyla: karşılaştırılacak sayı ya da yazılacak kod. */
  code?: string;
  qr?: string;
  /** Kodun yazılacağı uzunluk; verilirse tuşlar açılır. */
  typing?: number;
  /** Ağ beklenirken kendiliğinden geldi: önceki ekrana basılan OK buna sayılmaz. */
  sudden?: boolean;
  /** Geri tuşu; verilmezse ekran kapanır. */
  back?: () => void;
  actions: Action[];
}

// Karıştırılan I, L, O, U harfleri kodlarda yoktur.
const keys = ['01234567', '89ABCDEF', 'GHJKMNPQ', 'RSTVWXYZ'].map(line => [...line]).concat([['Sil', 'Temizle']]);
const RECOVERY_LENGTH = 28;
const SETTLE_MS = 1000;
const grouped = (text: string) => text.replace(/(.{4})(?=.)/g, '$1-');

export function Account(props: {task: AccountTask; close: () => void}) {
  const api = untrack(sync)!;
  const [typed, type] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [error, report] = createSignal('');
  const abort = new AbortController();
  onCleanup(() => abort.abort());

  const cancel: Action = ['Vazgeç', props.close];
  const [step, setStep] = createSignal<Step>({title: '', actions: []});
  let settled = 0;
  function show(next: Step) {
    if (abort.signal.aborted) return;
    report('');
    type('');
    setStep(next);
    settled = next.sudden ? performance.now() + SETTLE_MS : 0;
    setFocus(next.typing ? 'key0' : 'actions', 0);
  }
  /** Kendiliğinden gelen ekranda, basışlar bir saniye durulana dek OK sayılmaz. */
  function press(act?: () => void) {
    const now = performance.now();
    if (now < settled) settled = now + SETTLE_MS;
    else act?.();
  }
  async function run(task: () => Promise<unknown>) {
    if (busy()) return;
    setBusy(true);
    report('');
    try { await task(); }
    catch (reason) { if (!abort.signal.aborted) report(api.hataMetni(reason)); }
    finally { setBusy(false); }
  }

  /** Kod yanlışlıkla kapanmaz: OK de Geri de önce yazıldığını sorar. Uygulama kapansa da ayarlarda durur. */
  function recoveryCode(code: string) {
    const again = () => recoveryCode(code);
    const ask = () => show({
      title: 'Kodu yazdın mı?', back: again,
      text: 'Bir daha gösterilmez. Yazmadıysan, bütün cihazlarını kaybettiğinde hesabına giremezsin.',
      actions: [['Koda dön', again], ['Evet, yazdım', () => void run(async () => { await api.koduYazdim(); props.close(); })]],
    });
    show({
      title: 'Kurtarma kodunu yaz ve sakla', code, sudden: true, back: ask,
      text: 'Bütün cihazlarını kaybedersen hesaba yalnız bu kodla girebilirsin. Kodu gören herkes hesabına girebilir; kimseye gönderme.',
      actions: [['Yazdım, devam et', ask]],
    });
  }
  const renew: Action = ['Yeni kod al', () => void run(async () => recoveryCode(await api.yeniKurtarmaKodu()))];

  /** Bu cihazda kayıt varsa hesaba girmeden önce ne olacağı sorulur. */
  function withLocal(next: (separate: boolean) => void) {
    if (!yerelVeriVar()) return next(false);
    show({
      title: 'Bu TV’de izlediklerin ne olsun?',
      text: 'TV’yi sen kullanıyorsan birleştir. Başkası kullanıyorsa kayıtları ayrı bir profile taşınır, seninkilerle karışmaz.',
      actions: [['Hesapla birleştir', () => next(false)], ['Ayrı profil olarak ekle', () => next(true)], cancel],
    });
  }

  function compare(number: string, confirm: () => Promise<unknown>) {
    show({
      title: 'İki ekranda da aynı sayı mı?', code: number, sudden: true,
      text: 'Farklıysa vazgeç: araya başka bir cihaz girmiş olabilir. Aynıysa iki cihazda da onayla.',
      actions: [cancel, ['Sayılar aynı', () => void run(async () => { await confirm(); props.close(); })]],
    });
  }

  async function join(separate: boolean) {
    show({title: 'Kod hazırlanıyor…', actions: [cancel]});
    try {
      const room = await api.baglantiKodu(abort.signal);
      if (abort.signal.aborted) return;
      show({
        title: 'Telefonundan ya da bilgisayarından bağla', code: room.kod, qr: room.karekod,
        text: 'Hesabının olduğu cihazda Ayarlar > Hesap > Cihaz ekle’yi aç ve bu kodu yaz. Telefonun kamerasıyla karekodu da okutabilirsin. Kod 5 dakika geçerli.',
        actions: [cancel],
      });
      const {sayi, onayla} = await room.katilim();
      if (!abort.signal.aborted) compare(sayi, () => onayla(separate));
    } catch (reason) {
      if (!abort.signal.aborted) show({
        title: 'Bağlanamadı', text: api.hataMetni(reason),
        actions: [['Yeni kod al', () => void join(separate)], cancel],
      });
    }
  }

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
        await api.cihazCikar(task.ad);
        show({
          title: 'Cihaz çıkarıldı', sudden: true,
          text: 'Çıkardığın cihaz kurtarma kodunu biliyor olabilir. Kod o cihazda gösterildiyse ya da cihaz başkasının elindeyse yeni kod al; eskisi geçersiz olur.',
          actions: [['Şimdi değil', props.close], renew],
        });
      });
    switch (task) {
      case 'create': return show({
        title: 'Yeni hesap aç',
        text: 'Kaldığın yer, listelerin, takip ettiklerin ve profillerin cihazların arasında eşitlenir. E-posta ya da şifre istenmez. Kayıtların bu TV’den çıkmadan şifrelenir, sunucu içeriğini göremez.',
        actions: [['Hesap aç', () => void run(async () => recoveryCode(await api.hesapAc()))], cancel],
      });
      case 'join': return withLocal(separate => void join(separate));
      case 'recover': return withLocal(separate => enter('Kurtarma kodunu yaz', 'Hesabı açarken not aldığın 28 karakterlik kod. Kodu TV’nin kendi kumandasıyla yaz.', RECOVERY_LENGTH, async code => {
        if (await api.kurtar(code, separate, abort.signal)) show({
          title: 'Hesabına girdin', sudden: true,
          text: 'Şimdi cihaz listene bak. Orada tanımadığın ya da artık kullanmadığın bir cihaz varsa çıkar, ardından yeni kurtarma kodu al.',
          actions: [['Cihazlara bak', props.close]],
        });
        else report('Bu kodla bir hesap bulunamadı. Harfleri tek tek karşılaştır.');
      }));
      case 'add': return enter('Cihaz ekle', 'Eklenecek cihazda Ayarlar > Hesap > Hesabıma bağlan’ı seç, oradaki kodu buraya yaz. Yalnız yanındaki cihazı ekle: bütün kayıtlarını görür.', 8, async code => {
        const {sayi, onayla} = await api.cihazEkle(code, abort.signal);
        if (!abort.signal.aborted) compare(sayi, onayla);
      });
      case 'code': return recoveryCode(account()?.bekleyenKod ?? '');
      case 'renew': return show({title: 'Yeni kurtarma kodu alınsın mı?', text: 'Eski kod hemen geçersiz olur.', actions: [cancel, renew]});
      case 'leave': return ask('Hesap bu TV’de kapatılsın mı?', (account()?.cihazlar.length ?? 0) > 1
        ? 'İzlediklerin ve listelerin burada kalır ama artık eşitlenmez. Öteki cihazların etkilenmez.'
        : 'Hesaptaki tek cihaz bu. Kapatınca hesaba yalnız kurtarma koduyla dönebilirsin. İzlediklerin burada kalır.', 'Kapat', then(api.kapat));
      case 'delete': return ask('Hesap tamamen silinsin mi?', 'Sunucudaki bütün kayıtların silinir ve geri getirilemez. İzlediklerin her cihazın kendisinde kalır ama artık eşitlenmez.', 'Hesabı sil', then(api.hesabiSil));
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
  ]);
  useScreen({
    id: 'account', rows,
    onBack: () => { (step().back ?? props.close)(); return true; },
    onSelect(row, i) {
      if (row === 'actions') return press(step().actions[i]?.[1]);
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
  const qr = createMemo(() => step().qr ? qrPath(step().qr!) : undefined);

  return <section class="tv-account" role="dialog" aria-label={step().title}>
    <section>
      <h1>{step().title}</h1>
      <Show when={step().code}><p class="account-code" data-long={step().code!.length > 12 ? '' : undefined}>{step().code}</p></Show>
      <Show when={step().typing}>{length => <p class="account-code" data-long={length() > 12 ? '' : undefined}>
        {grouped(typed().padEnd(length(), '·'))}</p>}</Show>
      <p>{step().text}</p>
      <Show when={error()}><p class="account-error" role="alert">{error()}</p></Show>
      <footer><For each={step().actions}>{([label, act], i) =>
        <button data-focused={isFocused('actions', i())()} onClick={() => press(act)}>{busy() && act !== cancel[1] ? 'Bekleniyor…' : label}</button>}
      </For></footer>
    </section>
    <Show when={step().typing}><aside class="account-keys"><For each={keys}>{(line, n) => <For each={line}>{(key, i) =>
      <button data-focused={isFocused('key' + n(), i())()} onClick={() => key.length === 1 ? write(key) : type(key === 'Sil' ? typed().slice(0, -1) : '')}>{key}</button>}
    </For>}</For></aside></Show>
    <Show when={qr()?.size}><aside class="account-qr">
      <svg viewBox={`0 0 ${qr()!.size} ${qr()!.size}`} role="img" aria-label="Bağlantı karekodu" shape-rendering="crispEdges"><path d={qr()!.path}/></svg>
    </aside></Show>
  </section>;
}
