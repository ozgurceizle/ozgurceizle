import {describe, expect, it} from 'vitest';
import {sourceDisplayName, splitSourceLabel, visibleSite} from './sourceLabel';

describe('sourceLabel', () => {
  it('splits the site from the name', () => {
    expect(splitSourceLabel('[HDFilm VIP] Türkçe Dublaj')).toEqual({site: 'HDFilm VIP', name: 'Türkçe Dublaj'});
    expect(splitSourceLabel('1080p HLS')).toEqual({site: null, name: '1080p HLS'});
  });

  it('shows the platform name instead of the site by default', () => {
    expect(sourceDisplayName('[HDFilm VIP] Türkçe Dublaj', 0, false)).toBe('Vega · Türkçe Dublaj');
    expect(sourceDisplayName('[JetFilm] Kaynak', 2, false)).toBe('Altair · Kaynak 3');
    expect(sourceDisplayName('[DiziGOM] Türkçe Altyazı', 0, false)).toBe('Polaris · Türkçe Altyazı');
    expect(sourceDisplayName('1080p HLS', 1, false)).toBe('Kaynak 2 · 1080p HLS');
    expect(visibleSite('[JetFilm] Kaynak', false)).toBeNull();
  });

  it('keeps official broadcasters and names unknown sites consistently', () => {
    expect(sourceDisplayName('[Kanal D] 1080p', 0, false)).toBe('Kanal D · 1080p');
    const unknown = sourceDisplayName('[YeniSite] Altyazı', 0, false);
    expect(unknown).not.toContain('YeniSite');
    expect(sourceDisplayName('[YeniSite] Altyazı', 0, false)).toBe(unknown);
  });

  it('shows the real site when asked', () => {
    expect(sourceDisplayName('[HDFilm VIP] Türkçe Dublaj', 0, true)).toBe('Vega · Türkçe Dublaj (HDFilm VIP)');
    expect(sourceDisplayName('[JetFilm] JetFilm', 1, true)).toBe('Altair · Kaynak 2 (JetFilm)');
    expect(visibleSite('[JetFilm] Kaynak', true)).toBe('JetFilm');
  });
});
