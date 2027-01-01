import {describe, expect, it, vi} from 'vitest';
import {proxySession, toSession} from './proxyUrl';

const session = {origin: 'http://127.0.0.1:60000/', key: 'beef'};

describe('proxySession', () => {
  it('kataloğdaki ilk vekil afişinden port ve anahtarı okur', () => {
    expect(
      proxySession([
        {poster: ''},
        {poster: 'https://cdn.test/a.jpg'},
        {poster: 'http://127.0.0.1:53124/img?k=abc123&u=https%3A%2F%2Fx'},
      ]),
    ).toEqual({origin: 'http://127.0.0.1:53124/', key: 'abc123'});
  });

  it('vekil afişi yoksa ya da anahtarsızsa null döner', () => {
    expect(proxySession([])).toBeNull();
    expect(proxySession([{poster: 'http://127.0.0.1:53124/img?u=x'}])).toBeNull();
    expect(proxySession([{poster: 'http://127.0.0.1:53124/img?k=XYZ&u=x'}])).toBeNull();
  });
});

describe('toSession', () => {
  it('eski port ve anahtarı bu oturumunkiyle değiştirir', () => {
    expect(toSession('http://127.0.0.1:41000/img?k=0123&u=https%3A%2F%2Fx', session)).toBe(
      'http://127.0.0.1:60000/img?k=beef&u=https%3A%2F%2Fx',
    );
  });

  it('anahtarsız eski kayda anahtar ekler', () => {
    expect(toSession('http://127.0.0.1:41000/img?u=x', session)).toBe('http://127.0.0.1:60000/img?k=beef&u=x');
  });

  it('başka adresleri ve oturum yokken adresi değiştirmez', () => {
    expect(toSession('https://cdn.test/a.jpg', session)).toBe('https://cdn.test/a.jpg');
    expect(toSession('', session)).toBe('');
    const url = 'http://127.0.0.1:41000/img?k=0123&u=x';
    expect(toSession(url, null)).toBe(url);
  });
});

it('TV paketinde hesaptan gelen afiş sitedeki adresinden açılır', () => {
  const url = 'http://127.0.0.1:0/img?u=https%3A%2F%2Fcdn.test%2Fa.jpg&r=x';
  expect(toSession(url, null)).toBe(url);
  vi.stubEnv('VITE_TV_PAKET', 'webos');
  expect(toSession(url, null)).toBe('https://cdn.test/a.jpg');
  vi.unstubAllEnvs();
});
