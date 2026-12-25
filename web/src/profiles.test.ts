import {beforeEach, describe, expect, it, vi} from 'vitest';

const PROFILES_KEY = 'ozgurceizle.profiles.v1';
const ACTIVE_KEY = 'ozgurceizle.activeProfile';
const PICKER_KEY = 'ozgurceizle.profilePicker';

/** Profiller modül yüklenirken okunur; her test depoyu hazırlayıp modülü yeniden yükler. */
async function freshProfiles() {
  vi.resetModules();
  return import('./profiles');
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe('yükleme', () => {
  it('kayıt yoksa tek ana profil vardır ve "Kim izliyor?" sorulmadan açılır', async () => {
    const p = await freshProfiles();
    expect(p.getProfiles()).toEqual([expect.objectContaining({id: p.MAIN_PROFILE_ID, name: 'Ben'})]);
    expect(p.activeProfile()?.id).toBe(p.MAIN_PROFILE_ID);
    expect(p.alwaysAskProfile()).toBe(false);
    expect(p.startupPinProfile()).toBeNull();
  });

  it('bozuk JSON ya da ana profili olmayan kayıt varsayılana döner', async () => {
    window.localStorage.setItem(PROFILES_KEY, '{bozuk');
    expect((await freshProfiles()).getProfiles().map(x => x.id)).toEqual(['main']);
    window.localStorage.setItem(PROFILES_KEY, JSON.stringify([{id: 'p1', name: 'Ayşe'}]));
    expect((await freshProfiles()).getProfiles().map(x => x.id)).toEqual(['main']);
    window.localStorage.setItem(PROFILES_KEY, JSON.stringify({id: 'main'}));
    expect((await freshProfiles()).getProfiles().map(x => x.id)).toEqual(['main']);
  });

  it('kayıttaki null öğe uygulamayı çökertmez', async () => {
    window.localStorage.setItem(PROFILES_KEY, JSON.stringify([null, {id: 'main', name: 'Ben'}]));
    const p = await freshProfiles();
    expect(p.getProfiles().map(x => x.id)).toEqual(['main']);
  });

  it('oturumda seçili profil hatırlanır; silinmiş profil seçili sayılmaz', async () => {
    window.localStorage.setItem(PROFILES_KEY, JSON.stringify([{id: 'main', name: 'Ben'}, {id: 'p2', name: 'Çağrı'}]));
    window.sessionStorage.setItem(ACTIVE_KEY, JSON.stringify('p2'));
    expect((await freshProfiles()).activeProfile()?.name).toBe('Çağrı');
    window.sessionStorage.setItem(ACTIVE_KEY, JSON.stringify('yok'));
    expect((await freshProfiles()).activeProfile()).toBeNull();
  });

  it('tek profil doğrudan açılır; eski "kapalı" kaydı da aynı sonucu verir', async () => {
    expect((await freshProfiles()).activeProfile()?.id).toBe('main');
    window.localStorage.setItem(PICKER_KEY, 'false');
    expect((await freshProfiles()).activeProfile()?.id).toBe('main');
  });

  it('tek profil PIN\'liyse açılmaz: seçim ekranı yerine doğrudan PIN sorulur', async () => {
    window.localStorage.setItem(PROFILES_KEY, JSON.stringify([{id: 'main', name: 'Ben', pin: 'abc'}]));
    const p = await freshProfiles();
    expect(p.activeProfile()).toBeNull();
    expect(p.startupPinProfile()?.id).toBe('main');
  });

  it('iki profil varsa hiçbiri kendiliğinden açılmaz, PIN de doğrudan sorulmaz', async () => {
    window.localStorage.setItem(PROFILES_KEY, JSON.stringify([{id: 'main', name: 'Ben', pin: 'abc'}, {id: 'p2', name: 'Çağrı'}]));
    const p = await freshProfiles();
    expect(p.activeProfile()).toBeNull();
    expect(p.startupPinProfile()).toBeNull();
  });

  it('"her açılışta sor" açıksa tek profilde de seçim ekranı gelir', async () => {
    window.localStorage.setItem(PICKER_KEY, 'true');
    const p = await freshProfiles();
    expect(p.activeProfile()).toBeNull();
    expect(p.startupPinProfile()).toBeNull();
  });

  it('profil değiştirirken bir kez seçim ekranı açılır, işaret silinir', async () => {
    window.sessionStorage.setItem(`${PICKER_KEY}.now`, 'true');
    expect((await freshProfiles()).activeProfile()).toBeNull();
    expect(window.sessionStorage.getItem(`${PICKER_KEY}.now`)).toBeNull();
    expect((await freshProfiles()).activeProfile()?.id).toBe('main');
  });

  it('switchProfile seçimi bırakır, sayfayı yeniler ve tek profilde de seçim ekranını açar', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', {...window.location, reload});
    try {
      const p = await freshProfiles();
      expect(p.activeProfile()?.id).toBe('main');
      p.switchProfile();
      expect(reload).toHaveBeenCalledOnce();
      // Yeniden yüklenen sayfa: PIN'li tek profilde bile PIN değil, seçim ekranı gelir.
      p.updateProfile('main', {pin: 'abc'});
      const next = await freshProfiles();
      expect(next.activeProfile()).toBeNull();
      expect(next.startupPinProfile()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('scopedKey', () => {
  it('ana profilde ve seçim öncesinde anahtar eksiz kalır', async () => {
    window.localStorage.setItem(PICKER_KEY, 'true');
    const p = await freshProfiles();
    expect(p.activeProfile()).toBeNull();
    expect(p.scopedKey('ozgurceizle.history.v1')).toBe('ozgurceizle.history.v1');
    p.selectProfile('main');
    expect(p.scopedKey('ozgurceizle.history.v1')).toBe('ozgurceizle.history.v1');
  });

  it('ek profilde kişisel anahtarlar profil eki alır, cihaz geneli anahtarlar almaz', async () => {
    const p = await freshProfiles();
    const created = p.createProfile('Zeynep', 'bottts', 'tohum')!;
    p.selectProfile(created.id);
    expect(p.scopedKey('ozgurceizle.lists.v1')).toBe(`ozgurceizle.lists.v1@${created.id}`);
    expect(p.scopedKey('ozgurceizle.settings.v1')).toBe('ozgurceizle.settings.v1');
  });

  it('olmayan profil seçilemez', async () => {
    window.localStorage.setItem(PICKER_KEY, 'true');
    const p = await freshProfiles();
    p.selectProfile('yok');
    expect(p.activeProfile()).toBeNull();
    expect(window.sessionStorage.getItem(ACTIVE_KEY)).toBeNull();
  });
});

describe('oluşturma ve düzenleme', () => {
  it('ad kırpılır, 24 karakterle sınırlanır, boşsa "Yeni profil" olur', async () => {
    const p = await freshProfiles();
    expect(p.createProfile('  Şükrü Öztürk  ', 'thumbs', 's')!.name).toBe('Şükrü Öztürk');
    expect(p.createProfile('Ğ'.repeat(40), 'thumbs', 's')!.name).toBe('Ğ'.repeat(24));
    expect(p.createProfile('   ', 'thumbs', 's')!.name).toBe('Yeni profil');
    const saved = JSON.parse(window.localStorage.getItem(PROFILES_KEY)!) as {name: string}[];
    expect(saved.map(x => x.name)).toEqual(['Ben', 'Şükrü Öztürk', 'Ğ'.repeat(24), 'Yeni profil']);
  });

  it(`en fazla ${6} profil olur`, async () => {
    const p = await freshProfiles();
    for (let i = 1; i < p.MAX_PROFILES; i++) expect(p.createProfile(`P${i}`, 'lorelei', 's')).not.toBeNull();
    expect(p.createProfile('Fazla', 'lorelei', 's')).toBeNull();
    expect(p.getProfiles()).toHaveLength(p.MAX_PROFILES);
  });

  it('boş adla güncelleme eski adı korur; çocuk ayarları eklenir', async () => {
    const p = await freshProfiles();
    const kid = p.createProfile('Çocuk', 'funEmoji', 's')!;
    p.updateProfile(kid.id, {name: '   ', maxAge: 7, bedtime: '21:30'});
    expect(p.getProfiles().find(x => x.id === kid.id)).toMatchObject({name: 'Çocuk', maxAge: 7, bedtime: '21:30'});
  });

  it('silme profilin kişisel verilerini de siler; ana profil silinemez', async () => {
    const p = await freshProfiles();
    const other = p.createProfile('Ali', 'bigSmile', 's')!;
    window.localStorage.setItem(`ozgurceizle.history.v1@${other.id}`, '[]');
    window.localStorage.setItem('ozgurceizle.history.v1', '[1]');
    p.deleteProfile(other.id);
    p.deleteProfile('main');
    expect(p.getProfiles().map(x => x.id)).toEqual(['main']);
    expect(window.localStorage.getItem(`ozgurceizle.history.v1@${other.id}`)).toBeNull();
    expect(window.localStorage.getItem('ozgurceizle.history.v1')).toBe('[1]');
  });

  it('"her açılışta sor" ayarı kapatılınca kayıt silinir', async () => {
    const p = await freshProfiles();
    p.setAlwaysAskProfile(true);
    expect(p.alwaysAskProfile()).toBe(true);
    p.setAlwaysAskProfile(false);
    expect(window.localStorage.getItem(PICKER_KEY)).toBeNull();
    expect(p.alwaysAskProfile()).toBe(false);
  });
});

describe('hashPin', () => {
  it('aynı PIN aynı özeti verir, düz metin saklanmaz', async () => {
    const {hashPin} = await freshProfiles();
    const a = await hashPin('1234');
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashPin('1234')).toBe(a);
    expect(await hashPin('1235')).not.toBe(a);
    expect(a).not.toContain('1234');
  });
});
