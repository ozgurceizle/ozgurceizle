import {describe, expect, it} from 'vitest';
import {providerDisplayName, sourceAlias} from './sourceNames';

const RESERVE = ['Zenit', 'Kuasar', 'Pulsar', 'Nebula', 'Kuyrukluyıldız', 'Meteor', 'Galaksi', 'Ufuk'];

describe('sourceAlias', () => {
  it('kimlik ve site adı aynı platform adını verir', () => {
    expect(sourceAlias('hdfilmvip')).toBe('Vega');
    expect(sourceAlias('HDFilm VIP')).toBe('Vega');
    expect(sourceAlias('  hdfilm   vip ')).toBe('Vega');
  });

  it('Türkçe karakterli adları tanır', () => {
    expect(sourceAlias('İzle.movie')).toBe('Aldebaran');
    expect(sourceAlias('KÜLTFİLMLER')).toBe('Arcturus');
    expect(sourceAlias('Çizgimax')).toBe('Piksel');
    expect(sourceAlias('Film Kovası')).toBe('Spica');
  });

  it('resmî yayıncılar kendi adıyla kalır', () => {
    expect(sourceAlias('Kanal D')).toBe('Kanal D');
    expect(sourceAlias(' YouTube ')).toBe('YouTube');
    expect(sourceAlias('puhutv')).toBe('puhutv');
  });

  it('bilinmeyen siteye sabit bir yedek ad verir', () => {
    const alias = sourceAlias('YeniSite');
    expect(RESERVE).toContain(alias);
    expect(sourceAlias('yenisite')).toBe(alias);
  });

  it('boş girdiyi olduğu gibi döndürür', () => {
    expect(sourceAlias('')).toBe('');
    expect(sourceAlias('   ')).toBe('   ');
  });
});

describe('providerDisplayName', () => {
  it('gerçek adı yalnızca istenince parantez içinde gösterir', () => {
    const p = {id: 'dizilla', name: 'DiziGOM'};
    expect(providerDisplayName(p, false)).toBe('Polaris');
    expect(providerDisplayName(p, true)).toBe('Polaris (DiziGOM)');
  });

  it('kendi adıyla görünen kaynakta adı tekrar etmez', () => {
    expect(providerDisplayName({id: 'iptv', name: 'IPTV'}, true)).toBe('IPTV');
    expect(providerDisplayName({id: 'trt', name: 'NASA'}, true)).toBe('NASA');
  });

  it('kimlik tanınmazsa site adından türetir', () => {
    expect(providerDisplayName({id: 'x1', name: 'JetFilm'}, false)).toBe('Altair');
  });
});
