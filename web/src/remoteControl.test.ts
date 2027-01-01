import {afterEach, expect, it, vi} from 'vitest';

const dinleyenler: ((olay: unknown) => void)[] = [];
vi.mock('./webApi', () => ({isTauriRuntime: () => true}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (_ad: string, fn: (olay: unknown) => void) => (dinleyenler.push(fn), () => undefined),
}));
import {blockPhoneInput, installPhoneRemoteKeys, listenRemoteSearch} from './remoteControl';

const telefon = (action: string, query: string) => dinleyenler.forEach(fn => fn({payload: {action, query}}));
afterEach(() => void (document.body.innerHTML = ''));

it('kurtarma kodu alanına telefondan hiçbir yolla yazılamaz; Geri çalışır', () => {
  const arama = vi.fn();
  const uyar = vi.fn();
  const tuslar: string[] = [];
  installPhoneRemoteKeys();
  listenRemoteSearch(arama);
  const alan = document.body.appendChild(document.createElement('input'));
  alan.addEventListener('keydown', e => tuslar.push(e.key));
  alan.focus();

  const birak = blockPhoneInput(uyar);
  telefon('search', 'GIZLI');
  telefon('text', 'GIZLI');
  telefon('key', 'ok');
  telefon('key', 'right');
  expect(arama).not.toHaveBeenCalled();
  expect(alan.value).toBe('');
  expect(tuslar).toEqual([]);
  expect(uyar).toHaveBeenCalled();
  telefon('key', 'back');
  expect(tuslar).toEqual(['Escape']);

  birak();
  telefon('search', 'film');
  telefon('text', 'film');
  expect(arama).toHaveBeenCalledWith('film');
  expect(alan.value).toBe('film');
});
