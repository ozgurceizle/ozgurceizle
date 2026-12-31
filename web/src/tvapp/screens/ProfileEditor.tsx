/** @jsxImportSource solid-js */
import {createMemo, createSignal, For, onCleanup, onMount, Show, untrack} from 'solid-js';
import {avatarChoices} from '../../avatars';
import {AGE_LIMITS, BEDTIMES, DAILY_LIMITS} from '../../profileOptions';
import {
  createProfile, deleteProfile, getProfiles, hashPin, MAIN_PROFILE_ID, recentAvatarsFor, updateProfile,
  type AvatarStyle, type Profile,
} from '../../profiles';
import {listenRemoteSearch} from '../../remoteControl';
import {Icon} from '../core/Icon';
import {createResource} from '../core/resource';
import {focused, isFocused, popScreen, pushScreen, setFocus, useScreen, type RowSpec} from '../core/focus';
import {avatarFor} from '../data/avatar';
import './account.css';
import './profile.css';

type Draft = Partial<Profile> & Pick<Profile, 'name' | 'avatarStyle' | 'avatarSeed'>;
type Face = {style: AvatarStyle; seed: string};
type View = 'main' | 'name' | 'picture' | 'pin' | 'delete';
interface Option { label: string; checked?: boolean; run: () => void }

const letters = ['ABCÇDEFG', 'ĞHIİJKLM', 'NOÖPRSŞT', 'UÜVYZQWX', '12345678'].map(line => [...line]).concat([['9', '0', 'Boşluk', 'Sil', 'Temizle']]);
const digits = ['123', '456', '789'].map(line => [...line]).concat([['Sil', '0', 'Temizle']]);
const NAME_LENGTH = 24;
const PIN_LENGTH = 8;
/** Çizimler cihazda üretilir; zayıf kutu beklemesin diye sayfa sayfa gelir. */
const COLUMNS = 6;
const DRAWINGS = COLUMNS * 2;

/** Ad TV'de büyük harfle yazılır; her sözcüğün ilki büyük, kalanı küçük saklanır. */
const nameCase = (text: string) => text.toLocaleLowerCase('tr').replace(/(^|\s)(\S)/g, (_, space: string, letter: string) => space + letter.toLocaleUpperCase('tr'));

function FaceImage(props: {face: Face; name?: string}) {
  const [uri] = createResource(() => props.face, face => avatarFor({avatarStyle: face.style, avatarSeed: face.seed} as Profile));
  return <figure><Show when={!uri.error && uri()} fallback={props.name?.slice(0, 1)}>{src => <img decoding="async" src={src()} alt=""/>}</Show></figure>;
}

/** `profile` yoksa yeni profil. Var olan profilde her değişiklik hemen kaydedilir. */
export function ProfileEditor(props: {profile?: Profile; close: () => void}) {
  const original = untrack(() => props.profile);
  const first = avatarChoices(Date.now() % 997, 1)[0]!;
  const [draft, setDraft] = createSignal<Draft>(original ?? {name: '', avatarStyle: first.style, avatarSeed: first.seed});
  const [view, setView] = createSignal<View>('main');
  const [message, report] = createSignal('');
  // Resim hangi yaş sınırıyla seçildi: sınır sıkılaşırsa film / dizi resmi çizime döner.
  let pictureAge = original?.maxAge ?? 0;

  function save(patch: Partial<Profile>) {
    if (!original) return void setDraft(d => ({...d, ...patch}));
    updateProfile(original.id, patch);
    setDraft(getProfiles().find(p => p.id === original.id)!);
  }
  function go(next: View, row: string, index = 0) {
    report('');
    setView(next);
    setFocus(row, index);
  }
  const home = (row: string) => go('main', row);

  /* ---------------------------------------------------------- ana liste */

  const [sheet, setSheet] = createSignal<{title: string; options: Option[]}>();
  function dismiss() {
    popScreen();
    setSheet(undefined);
    return true;
  }
  function choose(title: string, options: Option[]) {
    setSheet({title, options});
    pushScreen({
      id: 'profile-choice', rows: () => options.map((_, i) => ({id: String(i), size: () => 1})),
      onSelect: id => { dismiss(); options[Number(id)]!.run(); },
      onBack: dismiss,
    }, {row: String(Math.max(0, options.findIndex(o => o.checked)))});
  }
  function pick<T>(title: string, list: {value: T; label: string}[], current: T, run: (value: T) => void) {
    choose(title, list.map(o => ({label: o.label, checked: o.value === current, run: () => run(o.value)})));
  }
  const labelOf = <T,>(list: {value: T; label: string}[], value: T) => list.find(o => o.value === value)?.label ?? String(value);

  function setAge(limit: number) {
    const tighter = draft().avatarStyle === 'title' && limit > 0 && !(pictureAge && limit >= pictureAge);
    const drawing = avatarChoices(Date.now() % 997, 1)[0]!;
    save({maxAge: limit || undefined, ...(tighter && {avatarStyle: drawing.style, avatarSeed: drawing.seed})});
    if (tighter) report('Profil resmi yeni yaş sınırına uygun bir çizimle değiştirildi.');
  }
  function editPin() {
    if (!draft().pin) return startPin();
    choose('Profil PIN’i', [
      {label: 'PIN’i değiştir', run: startPin},
      {label: 'PIN’i kaldır', run: () => { save({pin: undefined}); report('PIN kaldırıldı.'); }},
    ]);
  }
  function create() {
    const {name, avatarStyle, avatarSeed, maxAge, dailyMinutes, bedtime, pin} = draft();
    createProfile(name, avatarStyle, avatarSeed, {maxAge, dailyMinutes, bedtime, pin});
    props.close();
  }

  const items = createMemo(() => {
    const d = draft();
    const item = (id: string, label: string, hint: string, value: string, run: () => void) => ({id, label, hint, value, run});
    return [
      item('name', 'Ad', '“Kim izliyor?” ekranında görünür.', d.name || 'Yaz', () => { type(d.name); go('name', 'key0'); }),
      item('picture', 'Resim', 'Çizimlerden ya da daha önce kullandıklarından seç.', 'Değiştir', () => go('picture', recent().length ? 'recent' : 'face0')),
      item('age', 'Yaş sınırı', 'Sınırı aşan içerik bu profilde gizlenir.', labelOf(AGE_LIMITS, d.maxAge ?? 0),
        () => pick('Yaş sınırı', AGE_LIMITS, d.maxAge ?? 0, setAge)),
      item('daily', 'Günlük süre', 'Dolunca oynatma durur.', labelOf(DAILY_LIMITS, d.dailyMinutes ?? 0),
        () => pick('Günlük süre', DAILY_LIMITS, d.dailyMinutes ?? 0, v => save({dailyMinutes: v || undefined}))),
      item('bedtime', 'Yatma saati', 'Bu saatten sabah 06.00’ya kadar izlenemez.', labelOf(BEDTIMES, d.bedtime ?? ''),
        () => pick('Yatma saati', BEDTIMES, d.bedtime ?? '', v => save({bedtime: v || undefined}))),
      item('pin', 'PIN', 'Bu profile girerken ve profilleri yönetirken sorulur.', d.pin ? 'Açık' : 'Yok', editPin),
      original ? item('done', 'Bitti', 'Değişiklikler kaydedildi.', '', props.close) : item('done', 'Profili oluştur', 'Diğerlerini sonra da değiştirebilirsin.', '', create),
      ...(original && original.id !== MAIN_PROFILE_ID
        ? [item('delete', 'Profili sil', 'Geçmişi, listeleri ve favorileri de silinir.', '', () => go('delete', 'actions'))] : []),
    ];
  });
  const position = () => Math.max(0, items().findIndex(i => i.id === focused().row));

  /* --------------------------------------------------------------- ad */

  const [typed, type] = createSignal('');
  function press(key: string, limit: number) {
    report('');
    type(old => key === 'Sil' ? old.slice(0, -1) : key === 'Temizle' ? '' : (old + (key === 'Boşluk' ? ' ' : key)).slice(0, limit));
  }
  function saveName() {
    const name = typed().trim();
    if (!name) return report('Bir ad yaz.');
    save({name});
    home('name');
  }

  /* -------------------------------------------------------------- resim */

  const [round, setRound] = createSignal(Date.now() % 997);
  const recent = createMemo(() => recentAvatarsFor(draft() as Profile, draft().maxAge ?? 0).slice(0, COLUMNS));
  const drawings = createMemo<Face[]>(() => avatarChoices(round(), DRAWINGS));
  function setPicture({style, seed}: Face) {
    save({avatarStyle: style, avatarSeed: seed});
    pictureAge = draft().maxAge ?? 0;
    home('picture');
  }

  /* ---------------------------------------------------------------- PIN */

  /** İlk yazılan; ikinci kez aynısı istenir ki kumandada yanlış basılan tuş profili kilitlemesin. */
  const [firstPin, setFirstPin] = createSignal('');
  function startPin() {
    setFirstPin('');
    type('');
    go('pin', 'key0');
  }
  async function savePin() {
    const pin = typed();
    if (pin.length < 4) return report('PIN 4–8 rakam olmalı.');
    if (!firstPin()) {
      setFirstPin(pin);
      type('');
      return go('pin', 'key0');
    }
    if (firstPin() !== pin) {
      startPin();
      return report('İki PIN aynı değil. Baştan yaz.');
    }
    try {
      const hash = await hashPin(pin);
      if (view() !== 'pin') return;
      save({pin: hash});
      home('pin');
    } catch { report('PIN kaydedilemedi.'); }
  }

  /* --------------------------------------------------------------- odak */

  const keys = () => view() === 'pin' ? digits : letters;
  const actions = createMemo<[string, () => void][]>(() => {
    switch (view()) {
      case 'name': return [['Kaydet', saveName], ['Vazgeç', () => home('name')]];
      case 'picture': return [['Başka çizimler', () => setRound(r => r + 1)], ['Vazgeç', () => home('picture')]];
      case 'pin': return [[firstPin() ? 'Kaydet' : 'Devam', () => void savePin()], ['Vazgeç', () => home('pin')]];
      default: return [['Vazgeç', () => home('delete')], ['Profili sil', () => { deleteProfile(original!.id); props.close(); }]];
    }
  });
  const rows = createMemo<RowSpec[]>(() => {
    const last = {id: 'actions', size: () => actions().length};
    switch (view()) {
      case 'main': return items().map(({id}) => ({id, size: () => 1}));
      case 'picture': return [
        {id: 'recent', size: () => recent().length},
        ...Array.from({length: DRAWINGS / COLUMNS}, (_, i) => ({id: 'face' + i, size: () => COLUMNS, sameColumn: true})), last,
      ];
      case 'delete': return [last];
      default: return [...keys().map((line, i) => ({id: 'key' + i, size: () => line.length, sameColumn: true})), last];
    }
  });
  function select(row: string, i: number) {
    if (row === 'actions') return actions()[i]?.[1]();
    if (row === 'recent') return setPicture(recent()[i]!);
    if (row.startsWith('face')) return setPicture(drawings()[Number(row.slice(4)) * COLUMNS + i]!);
    if (row.startsWith('key')) {
      const key = keys()[Number(row.slice(3))]![i]!;
      if (view() === 'pin') press(key, PIN_LENGTH);
      else { press(key, NAME_LENGTH); if (key.length === 1) type(nameCase); }
      return;
    }
    report('');
    items().find(o => o.id === row)?.run();
  }
  useScreen({
    id: 'profile-editor', rows, onSelect: select,
    onBack() {
      const now = view();
      if (now === 'main') props.close();
      else home(now);
      return true;
    },
  });
  // Telefondaki kumandadan yazılan ad; PIN o bağlantıdan alınmaz.
  onMount(() => onCleanup(listenRemoteSearch(text => { if (view() === 'name') type(text.slice(0, NAME_LENGTH)); })));

  const click = (row: string, i = 0) => { setFocus(row, i); select(row, i); };
  const face = (item: Face, row: string, i: number) =>
    <button class="person" aria-label={`Resim ${i + 1}`} data-focused={isFocused(row, i)()} onClick={() => click(row, i)}><FaceImage face={item}/></button>;
  const buttons = () => <footer><For each={actions()}>{([label], i) =>
    <button data-focused={isFocused('actions', i())()} onClick={() => click('actions', i())}>{label}</button>}</For></footer>;
  const title = () => original ? 'Profili düzenle' : 'Profil ekle';

  return <section class="profile-editor" role="dialog" aria-label={title()}>
    <Show when={view() === 'main'}><section class="settings">
      <h1>{title()}</h1>
      <aside>
        <FaceImage face={{style: draft().avatarStyle, seed: draft().avatarSeed}} name={draft().name}/>
        <h2>{draft().name || 'Yeni profil'}</h2>
      </aside>
      <section class="options">
        <article style={{transform: `translate3d(0,-${Math.max(0, position() - 4) * 7.5}rem,0)`}}>
          <For each={items()}>{row => <button data-focused={isFocused(row.id, 0)()} onClick={() => click(row.id)}>
            <strong>{row.label}<small>{row.hint}</small></strong><b>{row.value}<Icon name="next"/></b>
          </button>}</For>
        </article>
      </section>
      <p role="status">{message()}</p>
      <Show when={sheet()}>{data => <section class="choice" role="dialog">
        <h2>{data().title}</h2>
        <For each={data().options}>{(o, i) => <button data-focused={focused().screen === 'profile-choice' && focused().row === String(i())}
          onClick={() => { dismiss(); o.run(); }}>{o.label}<Show when={o.checked}><Icon name="check"/></Show></button>}</For>
      </section>}</Show>
    </section></Show>

    <Show when={view() === 'name' || view() === 'pin'}><section class="tv-account">
      <section>
        <h1>{view() === 'name' ? 'Profilin adı' : firstPin() ? 'PIN’i bir kez daha yaz' : 'Yeni PIN'}</h1>
        <p class="account-code" data-long="">{view() === 'name' ? typed() || '…' : '•'.repeat(typed().length) || '…'}</p>
        <p>{view() === 'name' ? 'En çok 24 harf. Telefonunu kumanda olarak bağladıysan oradan da yazabilirsin.'
          : '4–8 rakam. Bir yere not al: unutursan sıfırlanamaz.'}</p>
        <Show when={message()}><p class="account-error" role="alert">{message()}</p></Show>
        {buttons()}
      </section>
      <aside class={view() === 'pin' ? 'account-keys profile-pad' : 'account-keys profile-letters'}>
        <For each={keys()}>{(line, n) => <For each={line}>{(key, i) =>
          <button data-focused={isFocused('key' + n(), i())()} onClick={() => click('key' + n(), i())}>{key}</button>}</For>}</For>
      </aside>
    </section></Show>

    <Show when={view() === 'picture'}><section class="tv-account profile-pictures"><section>
      <h1>Profil resmi</h1>
      <Show when={recent().length}><h2>Son kullanılanlar</h2>
        <section class="profile-faces"><For each={recent()}>{(item, i) => face(item, 'recent', i())}</For></section></Show>
      <h2>Çizimler</h2>
      <section class="profile-faces"><For each={drawings()}>{(item, i) => face(item, 'face' + Math.floor(i() / COLUMNS), i() % COLUMNS)}</For></section>
      {buttons()}
    </section></section></Show>

    <Show when={view() === 'delete'}><section class="tv-account"><section>
      <h1>{draft().name} silinsin mi?</h1>
      <p>Bu profilin izleme geçmişi, listeleri ve favorileri silinir. Geri alınamaz.</p>
      {buttons()}
    </section></section></Show>
  </section>;
}
