/** Ebeveyn PIN'li cihaz: başka cihazdan profil silinerek ya da eklenerek koruma aşılamaz (V1, V2). */
import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import {sunucuBaslat} from './testSunucu';
import {bekle, Cihaz, esitlensin, film, Oteki} from './testUygulama';

let adres = '';
let kapat: () => void;
beforeAll(async () => {
  ({adres, kapat} = await sunucuBaslat());
});
afterAll(() => kapat?.());
afterEach(() => vi.restoreAllMocks());

const COCUK = {ad: 'Çocuk', r: ['thumbs', 'x'], t: 1, y: 7};
const BABA = {ad: 'Baba', r: ['thumbs', 'b'], t: 2};
const GECMIS = 'ozgurceizle.history.v1';
const adlar = (m: {profiller: {getProfiles(): {name: string}[]}}) => m.profiller.getProfiles().map(p => p.name);

async function ac(c: Cihaz) {
  const m = await c.ac();
  await m.esitleme.basla();
  await esitlensin(m);
  return m;
}
async function yenidenAc(c: Cihaz) {
  c.oldur();
  return ac(c);
}

/** TV: Ben, 7 yaş sınırlı Çocuk ve PIN'i TV'de konmuş Baba. */
async function tv(pin = '1234') {
  const o = await Oteki.ac(adres);
  await o.koy('profil', '', 'c1', COCUK);
  await o.koy('profil', '', 'b1', BABA);
  await o.koy('gecmis', 'b1', 'movie|f', {o: film('F') as never, s: [100, 1000, 0, 3, null, null]});
  const c = new Cihaz(adres);
  const m = await c.ac();
  await m.esitleme.basla();
  expect(await m.esitleme.kurtar(o.kod, false)).toBe(true);
  await esitlensin(m);
  const ozet = pin && await m.profiller.hashPin(pin);
  if (ozet) m.profiller.updateProfile('b1', {pin: ozet});
  await esitlensin(m);
  return {o, c, m, ozet};
}
const babaSil = async (o: Oteki) => {
  await o.sil('profil', '', 'b1');
  await o.sil('gecmis', 'b1', 'movie|f');
};

describe("PIN'li profil başka cihazdan silinince (V1)", () => {
  it('onaylanana dek verisiyle durur, çocuğun sınırı kalkmaz', async () => {
    const {o, c, m, ozet} = await tv();
    await o.koy('profil', '', 'c1', {y: null});
    await babaSil(o);
    await esitlensin(m);
    const n = await yenidenAc(c);
    expect(n.profiller.getProfiles()).toMatchObject([{id: 'main'}, {id: 'c1', maxAge: 7}, {id: 'b1', pin: ozet, deletedElsewhere: true}]);
    expect(localStorage.getItem(`${GECMIS}@b1`)).toContain('movie|f');
    expect(n.profiller.entryPin(n.profiller.getProfiles()[2]!)).toBe(ozet);
    // Öteki cihazlara kendiliğinden geri dönmez.
    expect(await o.al('profil', '', 'b1')).toBeUndefined();

    // Onaylanıp silindi: cihaz korumalı kalır.
    n.profiller.deleteProfile('b1');
    await esitlensin(n);
    const son = await yenidenAc(c);
    expect(adlar(son)).toEqual(['Ben', 'Çocuk']);
    expect(localStorage.getItem(`${GECMIS}@b1`)).toBeNull();
    expect(son.profiller.getProfiles()[1]).toMatchObject({maxAge: 7});
    expect(son.profiller.guardian()).toEqual({pin: ozet});
  });

  it('tutulursa kayıtlarıyla öteki cihazlara döner', async () => {
    const {o, c, m, ozet} = await tv();
    await babaSil(o);
    await esitlensin(m);
    const n = await yenidenAc(c);
    await bekle();
    n.profiller.keepProfile('b1');
    await esitlensin(n);
    expect(await o.al('profil', '', 'b1')).toMatchObject({ad: 'Baba'});
    expect(await o.al('gecmis', 'b1', 'movie|f')).toMatchObject({o: {title: 'F'}});
    expect(n.profiller.getProfiles()[2]).toMatchObject({id: 'b1', pin: ozet});
    expect(n.profiller.getProfiles()[2]!.deletedElsewhere).toBeUndefined();
  });

  it("PIN'i bilerek kaldırılan cihazda koruma biter", async () => {
    const {o, m} = await tv();
    m.profiller.updateProfile('b1', {pin: undefined});
    expect(m.profiller.guardian()).toBeNull();
    await o.koy('profil', '', 'c1', {y: null});
    await babaSil(o);
    await esitlensin(m);
    expect(adlar(m)).toEqual(['Ben', 'Çocuk']);
    expect(m.profiller.getProfiles()[1]!.maxAge).toBeUndefined();
  });

  it('bozulan profil deposu korumayı kaldırmaz', async () => {
    const {c, ozet} = await tv();
    c.oldur();
    c.kayit['ozgurceizle.profiles.v1'] = '{bozuk';
    for (const [k, v] of Object.entries(c.kayit)) localStorage.setItem(k, v);
    sessionStorage.clear();
    vi.resetModules();
    const p = await import('../profiles');
    expect([p.activeProfile(), p.startupPinProfile()?.id, p.guardian()]).toEqual([null, 'main', {pin: ozet}]);
  });
});

describe('başka cihazdan gelen profil (V2)', () => {
  it("korumalı cihazda ebeveyn PIN'i bir kez girilmeden açılmaz", async () => {
    const {o, c, m, ozet} = await tv();
    await o.koy('profil', '', 'y1', {ad: 'Yeni', r: ['thumbs', 'y'], t: 3});
    await esitlensin(m);
    const n = await yenidenAc(c);
    const yeni = () => n.profiller.getProfiles().find(p => p.id === 'y1')!;
    expect(yeni()).toMatchObject({name: 'Yeni', arrived: true});
    expect(n.profiller.entryPin(yeni())).toBe(ozet);
    // Burada zaten olan profiller sorulmaz.
    expect(n.profiller.entryPin(n.profiller.getProfiles()[1]!)).toBeUndefined();
    // Başka cihazdan değiştirilmesi onay yerine geçmez.
    await o.koy('profil', '', 'y1', {ad: 'Yeni 2'});
    await esitlensin(n);
    expect(n.profiller.entryPin(yeni())).toBe(ozet);
    n.profiller.selectProfile('y1');
    await esitlensin(n);
    const son = await yenidenAc(c);
    const p = son.profiller.getProfiles().find(x => x.id === 'y1')!;
    expect([p.name, p.arrived, son.profiller.entryPin(p)]).toEqual(['Yeni 2', undefined, undefined]);
  });

  it("korumalı cihaz hesaba 'ayrı' bağlanınca hesabın ilk profili de sorulur", async () => {
    const o = await Oteki.ac(adres);
    const c = new Cihaz(adres);
    const m = await c.ac();
    m.profiller.updateProfile('main', {pin: await m.profiller.hashPin('1234')});
    await m.esitleme.basla();
    await m.esitleme.kurtar(o.kod, true);
    await esitlensin(m);
    const ilk = m.profiller.getProfiles().find(p => p.id === 'main')!;
    expect(ilk.pin).toBeUndefined();
    expect(m.profiller.entryPin(ilk)).toBe(m.profiller.guardian()!.pin);
  });

  it("PIN'siz cihazda hiçbir şey değişmez", async () => {
    const {o, c, m} = await tv('');
    await o.koy('profil', '', 'y1', {ad: 'Yeni', r: ['thumbs', 'y'], t: 3});
    await babaSil(o);
    await esitlensin(m);
    const n = await yenidenAc(c);
    expect(adlar(n)).toEqual(['Ben', 'Çocuk', 'Yeni']);
    for (const p of n.profiller.getProfiles()) expect([p.arrived, p.deletedElsewhere, n.profiller.entryPin(p)]).toEqual([undefined, undefined, undefined]);
  });
});
