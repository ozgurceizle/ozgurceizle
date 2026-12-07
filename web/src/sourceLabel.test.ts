import {describe, expect, it} from 'vitest';
import {sourceDisplayName, splitSourceLabel, visibleSite} from './sourceLabel';

describe('sourceLabel', () => {
  it('splits the site from the name', () => {
    expect(splitSourceLabel('[HDFilm VIP] Türkçe Dublaj')).toEqual({site: 'HDFilm VIP', name: 'Türkçe Dublaj'});
    expect(splitSourceLabel('1080p HLS')).toEqual({site: null, name: '1080p HLS'});
  });

  it('numbers sources and hides the site by default', () => {
    expect(sourceDisplayName('[HDFilm VIP] Türkçe Dublaj', 0, false)).toBe('Kaynak 1 · Türkçe Dublaj');
    expect(sourceDisplayName('[JetFilm] Kaynak', 2, false)).toBe('Kaynak 3');
    expect(sourceDisplayName('DiziYou', 1, false)).toBe('Kaynak 2 · DiziYou');
    expect(visibleSite('[JetFilm] Kaynak', false)).toBeNull();
  });

  it('shows the site when asked', () => {
    expect(sourceDisplayName('[HDFilm VIP] Türkçe Dublaj', 0, true)).toBe('Kaynak 1 · Türkçe Dublaj (HDFilm VIP)');
    expect(sourceDisplayName('[JetFilm] JetFilm', 1, true)).toBe('Kaynak 2 (JetFilm)');
    expect(visibleSite('[JetFilm] Kaynak', true)).toBe('JetFilm');
  });
});
