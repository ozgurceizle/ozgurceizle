import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

/** @param {string} veri @param {string} [dizin] */
export function yedekle(veri, dizin = veri + '.yedek') {
  if (!veri || veri === ':memory:') throw new Error('Veri dosyası gerekli.');
  const db = new DatabaseSync(veri, { readOnly: true });
  const gecici = join(dizin, randomUUID() + '.tmp');
  try {
    mkdirSync(dizin, { recursive: true, mode: 0o700 });
    db.exec('PRAGMA busy_timeout=5000');
    if (db.prepare('PRAGMA user_version').get().user_version !== 1) throw new Error('Şema tanınmadı.');
    db.prepare('VACUUM INTO ?').run(gecici);
    const kopya = new DatabaseSync(gecici, { readOnly: true });
    try {
      const sonuc = kopya.prepare('PRAGMA integrity_check').all();
      if (sonuc.length !== 1 || sonuc[0].integrity_check !== 'ok') throw new Error('Yedek bozuk.');
    } finally {
      kopya.close();
    }
    const tarih = new Date().toISOString().replace(/[:.]/g, '-');
    let n = 0;
    const adlar = readdirSync(dizin).filter(a => /^esitleme-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-\d{4}\.db$/.test(a));
    while (adlar.includes('esitleme-' + tarih + '-' + String(n).padStart(4, '0') + '.db')) n++;
    const ad = 'esitleme-' + tarih + '-' + String(n).padStart(4, '0') + '.db';
    const hedef = join(dizin, ad);
    renameSync(gecici, hedef);
    for (const eski of [...adlar, ad].sort().slice(0, -14)) unlinkSync(join(dizin, eski));
    return hedef;
  } finally {
    db.close();
    try { unlinkSync(gecici); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  try { yedekle(process.env.ESITLEME_VERI, process.argv[2]); }
  catch { console.error('Yedek alınamadı.'); process.exitCode = 1; }
}
