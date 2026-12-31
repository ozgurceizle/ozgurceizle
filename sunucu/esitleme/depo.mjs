import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { denetle, ozet } from './bicim.mjs';

export const gun = an => Math.floor(an / 86400000);

const sema = `
  CREATE TABLE hesap (
    id TEXT PRIMARY KEY, son INTEGER NOT NULL, bas INTEGER NOT NULL DEFAULT 0,
    donem INTEGER NOT NULL DEFAULT 1, yer TEXT UNIQUE NOT NULL, kutu TEXT NOT NULL,
    kurtarma TEXT NOT NULL, toplam INTEGER NOT NULL DEFAULT 0, adet INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX kullanim ON hesap(son);
  CREATE TABLE zincir (
    hesap TEXT REFERENCES hesap(id) ON DELETE CASCADE, sira INTEGER,
    govde TEXT NOT NULL, imza TEXT NOT NULL, PRIMARY KEY(hesap,sira)
  ) STRICT;
  CREATE TABLE cihaz (
    hesap TEXT REFERENCES hesap(id) ON DELETE CASCADE, id TEXT,
    imza TEXT NOT NULL, etkin INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(hesap,id)
  ) STRICT;
  CREATE TABLE sarma (
    hesap TEXT REFERENCES hesap(id) ON DELETE CASCADE, ad TEXT, veri TEXT NOT NULL,
    PRIMARY KEY(hesap,ad)
  ) STRICT;
  CREATE TABLE eski (
    hesap TEXT REFERENCES hesap(id) ON DELETE CASCADE, donem INTEGER, veri TEXT NOT NULL,
    PRIMARY KEY(hesap,donem)
  ) STRICT;
  CREATE TABLE tek (
    hesap TEXT REFERENCES hesap(id) ON DELETE CASCADE, cihaz TEXT, deger TEXT,
    bitis INTEGER NOT NULL, PRIMARY KEY(hesap,cihaz,deger)
  ) STRICT;
  CREATE INDEX sure ON tek(bitis);
  CREATE TABLE kayit (
    hesap TEXT REFERENCES hesap(id) ON DELETE CASCADE, id TEXT, surum INTEGER NOT NULL,
    donem INTEGER NOT NULL, cihaz TEXT NOT NULL, kutu TEXT NOT NULL, imza TEXT NOT NULL,
    sira INTEGER NOT NULL, PRIMARY KEY(hesap,id), UNIQUE(hesap,sira)
  ) STRICT;
  CREATE TABLE oda (
    kod TEXT PRIMARY KEY, ilk TEXT NOT NULL, acan TEXT NOT NULL, katilan TEXT,
    bitis INTEGER NOT NULL, mesajlar TEXT NOT NULL DEFAULT '[]'
  ) STRICT;
  CREATE INDEX omur ON oda(bitis);
  PRAGMA user_version=1;
`;

/** @param {string} veri @param {number} an */
export function depoAc(veri, an) {
  const bellek = veri === ':memory:';
  const yol = bellek ? veri : veri + '.silinen';
  const db = new DatabaseSync(veri);
  /** @type {DatabaseSync|undefined} */
  let iz;
  const kapat = () => { db.close(); iz?.close(); };
  // Yalnız sabit SQL metinleri önbelleğe girer.
  const sorgular = new Map();
  function sql(metin) {
    if (!sorgular.has(metin)) {
      if (sorgular.size >= 100) sorgular.clear();
      sorgular.set(metin, db.prepare(metin));
    }
    return sorgular.get(metin);
  }
  function islem(yap) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const sonuc = yap();
      db.exec('COMMIT');
      return sonuc;
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch {}
      throw e;
    }
  }
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA synchronous=FULL');
    const v = sql('PRAGMA user_version').get().user_version;
    denetle(v === 0 || v === 1);
    const yeni = bellek || !existsSync(yol);
    denetle(!v || !yeni || bellek);
    iz = new DatabaseSync(yol);
    iz.exec('PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; PRAGMA busy_timeout=5000');
    if (yeni) iz.exec('BEGIN IMMEDIATE; CREATE TABLE silinen (ozet TEXT PRIMARY KEY) WITHOUT ROWID; COMMIT');
    const varMi = iz.prepare('SELECT 1 FROM silinen WHERE ozet=?');
    const ekle = iz.prepare('INSERT OR IGNORE INTO silinen VALUES (?)');
    const silindi = id => !!varMi.get(ozet(id));
    function sil(id) {
      // Çökme iki dosyanın arasına denk gelse de açılışta silme tamamlanır.
      iz.exec('BEGIN IMMEDIATE');
      try {
        ekle.run(ozet(id));
        iz.exec('COMMIT');
      } catch (e) {
        try { iz.exec('ROLLBACK'); } catch {}
        throw e;
      }
      sql('DELETE FROM hesap WHERE id=?').run(id);
    }
    function temizle(t) {
      islem(() => {
        sql('DELETE FROM tek WHERE bitis<?').run(t);
        sql('DELETE FROM oda WHERE bitis<=?').run(t);
        for (const { id } of sql('SELECT id FROM hesap WHERE son<=? LIMIT 100').all(gun(t) - 365))
          sil(id);
      });
    }
    islem(() => {
      if (!v) db.exec(sema);
      let son = '';
      for (;;) {
        const ids = sql('SELECT id FROM hesap WHERE id>? ORDER BY id LIMIT 256').all(son);
        if (!ids.length) break;
        for (const { id } of ids) {
          if (silindi(id)) sql('DELETE FROM hesap WHERE id=?').run(id);
          son = id;
        }
      }
    });
    temizle(an);
    return { sql, islem, sil, silindi, temizle, kapat };
  } catch (e) {
    kapat();
    throw e;
  }
}
