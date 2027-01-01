import {expect, it} from 'vitest';
import {kodla} from '../bulut';
import {bulutOku, bulutYaz, kodOku} from './esle';
import {b64, rastgele, sabitEsit} from './kod';

it('bulutun 16 baytı: sürüm, oda kodu, taahhüdün başı', () => {
  const taahhut = rastgele(32);
  const veri = bulutYaz('0123ABCZ', b64(taahhut));
  expect(veri).toHaveLength(16);
  // Her hane 5 bit: 00000 00001 00010 00011 01010 01011 01100 11111
  expect([...veri.slice(0, 6)]).toEqual([1, 0x00, 0x44, 0x35, 0x2d, 0x9f]);
  expect(veri.slice(6)).toEqual(taahhut.slice(0, 10));
  expect(bulutOku(veri)).toEqual({kod: '0123ABCZ', taahhut: taahhut.slice(0, 10)});
  // Çizici tam bu boyu ister.
  expect(() => kodla(veri)).not.toThrow();
});

it('başka boy ya da sürüm okunmaz', () => {
  const veri = bulutYaz('ABCD2345', b64(rastgele(32)));
  expect(bulutOku(veri.slice(0, 15))).toBeNull();
  expect(bulutOku(new Uint8Array(17).fill(1))).toBeNull();
  expect(bulutOku(veri.map((b, i) => (i ? b : 2)))).toBeNull();
});

it('elle yazılan kod; eski karekod bağlantısı artık kod sayılmaz', () => {
  expect(kodOku('abcd-2345')).toEqual({kod: 'ABCD2345'});
  expect(kodOku(' oılL 0000 ')).toEqual({kod: '01110000'});
  expect(kodOku('ABCD234')).toBeNull();
  expect(kodOku('ozgurceizle://esle?k=ABCD2345&t=x')).toBeNull();
});

it('sabit karşılaştırma boyu da sayar', () => {
  const a = Uint8Array.of(1, 2, 3);
  expect(sabitEsit(a, Uint8Array.of(1, 2, 3))).toBe(true);
  expect(sabitEsit(a, Uint8Array.of(1, 2, 4))).toBe(false);
  expect(sabitEsit(a, Uint8Array.of(1, 2))).toBe(false);
});
