import {beforeEach, expect, it, vi} from 'vitest';

const baslat = vi.hoisted(() => ({esitlemeVar: true}));
vi.mock('./esitle/baslat', () => baslat);
import {ACIK_ANAHTARI} from './esitle/silinen';
import {hesapSoruldu, hesapSorulsun} from './hesapSor';

beforeEach(() => {
  localStorage.clear();
  baslat.esitlemeVar = true;
});

it('cevaplanana dek her açılışta, sonra hiç sorulmaz', () => {
  expect(hesapSorulsun()).toBe(true);
  expect(hesapSorulsun()).toBe(true);
  hesapSoruldu();
  expect(hesapSorulsun()).toBe(false);
});

it('sunucu adresi yoksa sorulmaz', () => {
  baslat.esitlemeVar = false;
  expect(hesapSorulsun()).toBe(false);
});

it('hesabı olana sorulmaz, hesabı sonradan kapatsa da', () => {
  localStorage.setItem(ACIK_ANAHTARI, '1');
  expect(hesapSorulsun()).toBe(false);
  localStorage.removeItem(ACIK_ANAHTARI);
  expect(hesapSorulsun()).toBe(false);
});
