/** Testlerde gerçek sunucu (sunucu/esitleme) ayrı bir süreçte çalışır. */
// @ts-expect-error Node türleri projede yok
import {spawn} from 'node:child_process';
// @ts-expect-error yukarıdaki gibi
import {createServer} from 'node:net';
import type {Depo, Konum, Satir} from './defter';

export async function sunucuBaslat(): Promise<{adres: string; kapat(): void}> {
  const kapi = await new Promise<number>(tamam => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const {port} = s.address();
      s.close(() => tamam(port));
    });
  });
  const adres = `http://127.0.0.1:${kapi}`;
  const {env, execPath} = (globalThis as any).process;
  const kod = `import('./sunucu/esitleme/sunucu.mjs').then(s => s.baslat({veri: ':memory:', alan: '127.0.0.1:${kapi}', port: ${kapi},
    sinirlar: {ip: 100000, hesap: 100000, ac: 1000, acGun: 1000, oda: 1000}}))`;
  const surec = spawn(execPath, ['--no-warnings', '-e', kod], {env, stdio: 'inherit'});
  for (let i = 0; i < 100; i++) {
    if (await fetch(adres + '/v1/saat').then(y => y.ok, () => false)) return {adres, kapat: () => surec.kill()};
    await new Promise(tamam => setTimeout(tamam, 50));
  }
  surec.kill();
  throw new Error('sunucu açılmadı');
}

export class Bellek implements Depo {
  satirlar = new Map<string, Satir>();
  konum?: Konum;
  async oku() {
    return {satirlar: [...this.satirlar.values()], konum: this.konum};
  }
  async yaz(satirlar: Satir[], konum: Konum) {
    for (const s of satirlar) this.satirlar.set(JSON.stringify([s.tur, s.profil, s.anahtar]), structuredClone(s));
    this.konum = konum;
  }
}
