import {expect, it} from 'vitest';
import {BEIN_TR, channelLogo, isMatchChannel, turkishBein} from './liveMatches';

it('matches Turkish names and playlist IDs without changing source groups', () => {
  for (const name of ['TR | BEIN SPORTS 1 HD', 'beİN Sport Max 2', 'TRT Spor Yıldız', 'A Spor', 'beIN SPORTS XTRA']) {
    expect(isMatchChannel({name, group: 'TV', tvgId: ''})).toBe(true);
  }
  expect(isMatchChannel({name: 'TR', group: 'TV', tvgId: 'beINSports1Turk.tr@SD'})).toBe(true);
  for (const name of ['Arena Sport', 'Haber', 'A Sporcu', 'TRT 1']) {
    expect(isMatchChannel({name, group: 'TV', tvgId: ''})).toBe(false);
  }
});

it('keeps the four Turkish feeds separate and prefers a Turkish listing', () => {
  const channels = ['beIN SPORTS 1', 'TR | BEİN SPORTS 1 HD', 'beinsports2', 'beIN Sports 3 FHD', 'beIN SPORTS 4 Turkey']
    .map(name => ({name, group: 'Spor', tvgId: ''}));
  expect([...turkishBein(channels).values()]).toEqual(channels.slice(1));
  expect(BEIN_TR[0].schedule.endsWith('/beinsports')).toBe(true);
  expect(new Set(BEIN_TR.map(c => c.schedule)).size).toBe(4);
});

it('does not substitute French, MAX, XTRA or double-digit channels', () => {
  const names = ['beIN SPORTS 1 FR', 'beIN SPORTS MAX 2', 'beIN SPORTS XTRA', 'beIN SPORTS 14'];
  expect(turkishBein(names.map(name => ({name, group: '', tvgId: ''}))).size).toBe(0);
});

it('uses bundled beIN logos and preserves unrelated channel logos', () => {
  for (const {number} of BEIN_TR) {
    expect(channelLogo({tvgId: `beINSports${number}Turk.tr@SD`, logo: ''})).toContain(`/channels/bein-${number}.png`);
  }
  expect(channelLogo({tvgId: 'beINSPORTSXTRA.us', logo: ''})).toContain('bein-xtra.png');
  expect(channelLogo({tvgId: 'beINSPORTSXTRAenEspanol.us', logo: ''})).toContain('bein-es.png');
  expect(channelLogo({tvgId: 'other', logo: 'custom'})).toBe('custom');
});
