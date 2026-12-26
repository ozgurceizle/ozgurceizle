import {beforeEach, describe, expect, it, vi} from 'vitest';

import {renderAvatar} from './avatarRender';
import {avatarImageUrl, decodeTitleAvatar, encodeTitleAvatar, fallbackAvatar} from './titleAvatar';

const PROFILES_KEY = 'ozgurceizle.profiles.v1';
const PICTURE = {path: '/abc-1_2.jpg', title: 'Şahsiyet', character: 'Agâh "Bey"', person: 'Haluk Bilginer'};
const SEED = encodeTitleAvatar(PICTURE);

async function freshTransfer() {
  vi.resetModules();
  return {profiles: await import('./profiles'), transfer: await import('./transfer')};
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe('film / dizi avatarı kaydı', () => {
  it('yazılıp okununca aynı kalır', () => {
    expect(decodeTitleAvatar(SEED)).toEqual(PICTURE);
  });

  it.each([
    {path: 'tvm:602/1506062.jpg', title: 'Stranger Things', character: 'Joyce Byers', person: 'Winona Ryder'},
    {path: 'tvm:1/2.png', title: 'Simpsonlar', character: 'Homer', person: '', crop: [120, 40, 480] as const},
    {path: 'al:b40-MNypXsxSRb1R.png', title: 'ONE PIECE', character: 'Luffy', person: ''},
  ])('yeni kaynaklar da aynı kalır: $path', picture => {
    expect(decodeTitleAvatar(encodeTitleAvatar(picture))).toEqual(picture);
  });

  it('ilk sürümün kaydı (afiş dahil) okunur; bozuk kırpma yok sayılır', () => {
    expect(decodeTitleAvatar('["/p1.jpg","Polisiye","",""]')).toEqual({path: '/p1.jpg', title: 'Polisiye', character: '', person: ''});
    expect(decodeTitleAvatar('["tvm:1/2.png","a","b","",[900,0,400]]')).not.toHaveProperty('crop');
  });

  it.each(['["tvm:../a.jpg"]', '["al:../a.png"]', '["tvm:1/2.jpg?x"]', '["xx:a.jpg"]', '', 'ozgurce-1', '{"path":"/a.jpg"}', '[]', '[1]', '["https://kotu.test/a.jpg"]', '["/../a.jpg"]', '["/a.svg"]'])('tanınmayan kayıt null: %s', seed => {
    expect(decodeTitleAvatar(seed)).toBeNull();
  });

  it('ekrandaki piksele yeten boyutu ister', () => {
    expect(avatarImageUrl('/a.jpg', 32, 2)).toBe('https://image.tmdb.org/t/p/w185/a.jpg');
    expect(avatarImageUrl('/a.jpg', 136, 2)).toContain('/w300/');
    expect(avatarImageUrl('/a.jpg', 168, 2)).toContain('/h632/');
    expect(avatarImageUrl('/a.jpg', 168, 3)).toContain('/w500/');
    expect(avatarImageUrl('tvm:1/2.jpg', 136, 1)).toBe('https://static.tvmaze.com/uploads/images/medium_portrait/1/2.jpg');
    expect(avatarImageUrl('tvm:1/2.jpg', 168, 1)).toBe('https://static.tvmaze.com/uploads/images/original_untouched/1/2.jpg');
    expect(avatarImageUrl('al:b1-x.png', 168, 1)).toBe('https://s4.anilist.co/file/anilistcdn/character/large/b1-x.png');
  });

  it('çizim karşılığı hep aynıdır; bozuk kayıt ve bilinmeyen tür de çizilir', () => {
    expect(renderAvatar('title', SEED)).toBe(renderAvatar('adventurer', PICTURE.path));
    expect(fallbackAvatar('bozuk')).toEqual({style: 'adventurer', seed: 'bozuk'});
    expect(renderAvatar('title', 'bozuk')).toMatch(/^data:image\/svg/);
    expect(renderAvatar('gelecek' as 'title', 's')).toMatch(/^data:image\/svg/);
    expect(renderAvatar(undefined as unknown as 'title', undefined as unknown as string)).toMatch(/^data:image\/svg/);
  });
});

describe('profil kaydı ve aktarım', () => {
  it('eski profil olduğu gibi yüklenir, yeni resim yeniden açılışta korunur', async () => {
    const old = {id: 'main', name: 'Ben', avatarStyle: 'lorelei', avatarSeed: 'x', createdAt: 0};
    window.localStorage.setItem(PROFILES_KEY, JSON.stringify([old]));
    const {profiles} = await freshTransfer();
    expect(profiles.getProfiles()).toEqual([old]);
    profiles.updateProfile('main', {avatarStyle: 'title', avatarSeed: SEED});
    expect((await freshTransfer()).profiles.getProfiles()[0]).toMatchObject({avatarStyle: 'title', avatarSeed: SEED});
  });

  it('değişen resim son kullanılanlara girer; çocuk sınırında daha gevşek seçilmiş olan çıkmaz', async () => {
    const {profiles} = await freshTransfer();
    const me = () => profiles.getProfiles()[0]!;
    profiles.updateProfile('main', {avatarStyle: 'title', avatarSeed: SEED});
    // Hiç seçilmemiş ilk resim geçmişe girmez.
    expect(profiles.recentAvatarsFor(me(), 0)).toEqual([]);
    profiles.updateProfile('main', {avatarStyle: 'bottts', avatarSeed: 'r'});
    profiles.updateProfile('main', {avatarStyle: 'lorelei', avatarSeed: 'l'});
    profiles.updateProfile('main', {name: 'Ad'});
    expect(profiles.recentAvatarsFor(me(), 0).map(r => r.style)).toEqual(['bottts', 'title']);
    expect(profiles.recentAvatarsFor(me(), 7).map(r => r.style)).toEqual(['bottts']);
    profiles.updateProfile('main', {avatarStyle: 'title', avatarSeed: SEED});
    expect(profiles.recentAvatarsFor(me(), 0).map(r => r.style)).toEqual(['lorelei', 'bottts']);
  });

  async function packetFrom(style: string, seed: string) {
    window.localStorage.setItem(PROFILES_KEY, JSON.stringify([{id: 'main', name: 'Ben', avatarStyle: style, avatarSeed: seed}]));
    const packet = (await freshTransfer()).transfer.buildPacket();
    window.localStorage.clear();
    window.sessionStorage.clear();
    return packet;
  }

  it('resim yeni cihaza taşınır', async () => {
    const packet = await packetFrom('title', SEED);
    const {profiles, transfer} = await freshTransfer();
    transfer.applyPacket(packet);
    expect(profiles.activeProfile()).toMatchObject({avatarStyle: 'title', avatarSeed: SEED});
  });

  it('seçilmiş resmin üstüne yazmaz, çocuk profiline ve bozuk kayda uygulanmaz', async () => {
    const packet = await packetFrom('title', SEED);
    const mine = {id: 'main', name: 'Ben', avatarStyle: 'bottts', avatarSeed: 'benim'};
    window.localStorage.setItem(PROFILES_KEY, JSON.stringify([mine]));
    let device = await freshTransfer();
    device.transfer.applyPacket(packet);
    expect(device.profiles.activeProfile()).toMatchObject(mine);

    window.localStorage.setItem(PROFILES_KEY, JSON.stringify([{...mine, avatarStyle: 'adventurer', avatarSeed: 'ozgurce-1', maxAge: 7}]));
    device = await freshTransfer();
    device.transfer.applyPacket(packet);
    expect(device.profiles.activeProfile()?.avatarStyle).toBe('adventurer');

    window.localStorage.clear();
    device = await freshTransfer();
    device.transfer.applyPacket(JSON.stringify({...JSON.parse(packet), avatar: {style: 'title', seed: 'bozuk'}}));
    device.transfer.applyPacket(JSON.stringify({...JSON.parse(packet), avatar: undefined}));
    expect(device.profiles.activeProfile()?.avatarSeed).toBe('ozgurce-1');
  });
});
