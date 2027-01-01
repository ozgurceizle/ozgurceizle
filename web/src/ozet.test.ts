// @ts-expect-error node türleri yok (bkz. esitle/cekirdek.test.ts)
import {createHash, createHmac, randomBytes} from 'node:crypto';
import {expect, it} from 'vitest';
import {ascii, hmac, onalti, sha256} from './ozet';

it('SHA-256 ve HMAC, Node ile aynı sonucu verir', () => {
  for (let boy = 0; boy < 200; boy++) {
    const veri = new Uint8Array(randomBytes(boy));
    const anahtar = new Uint8Array(randomBytes(32));
    expect(onalti(sha256(veri)), String(boy)).toBe(createHash('sha256').update(veri).digest('hex'));
    expect(onalti(hmac(anahtar, veri)), String(boy)).toBe(createHmac('sha256', anahtar).update(veri).digest('hex'));
  }
  expect(onalti(ascii('az'))).toBe('617a');
});
