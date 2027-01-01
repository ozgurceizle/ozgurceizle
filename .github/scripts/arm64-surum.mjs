#!/usr/bin/env node
// Windows ve Linux ARM64 paketlerini yükleme klasörüne toplar ve güncelleme dosyasını yazar.
//
// ARM paketleri kendi dosyasından güncellenir (latest-windows-aarch64.json, latest-linux-aarch64.json;
// adresi .github/arm64.conf.json verir). Ortak latest.json'a hiç dokunulmaz: ARM derlemesi
// bozulursa ya da yarıda kalırsa öbür kurulumların güncellemesi etkilenmez.
//
// Kullanım: TAG=v3.2.0 NOTES="..." node .github/scripts/arm64-surum.mjs <windows|linux> <bundle klasörü> <çıktı klasörü>

import {copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

// İlk tür, kurulum türü bilinmeyen uygulamanın da aldığı dosyadır.
const TURLER = {
  windows: [['nsis', '_arm64-setup.exe']],
  linux: [
    ['appimage', '_aarch64.AppImage'],
    ['deb', '_arm64.deb'],
    ['rpm', '.aarch64.rpm'],
  ],
};

const [os, kaynak, cikti] = process.argv.slice(2);
const {TAG: etiket = '', NOTES: notlar = '', GITHUB_REPOSITORY: depo = 'ozgurceizle/ozgurceizle'} = process.env;
if (!TURLER[os] || !kaynak || !cikti || !/^v\d+\.\d+\.\d+$/.test(etiket)) {
  console.error('kullanım: TAG=vX.Y.Z arm64-surum.mjs <windows|linux> <bundle klasörü> <çıktı klasörü>');
  process.exit(1);
}

const surum = etiket.slice(1);
const platforms = {};
mkdirSync(cikti, {recursive: true});
for (const [tur, son] of TURLER[os]) {
  const klasor = join(kaynak, tur);
  const adlar = readdirSync(klasor).filter(ad => ad.includes(surum) && ad.endsWith(son));
  if (adlar.length !== 1) throw new Error(`${klasor}: "*${surum}*${son}" için tek dosya bekleniyordu, ${adlar.length} bulundu`);
  const [ad] = adlar;
  const signature = readFileSync(join(klasor, `${ad}.sig`), 'utf8').trim();
  if (!signature) throw new Error(`${ad}: imza boş`);
  for (const dosya of [ad, `${ad}.sig`]) copyFileSync(join(klasor, dosya), join(cikti, dosya));
  const giris = {signature, url: `https://github.com/${depo}/releases/download/${etiket}/${ad}`};
  platforms[`${os}-aarch64`] ??= giris;
  platforms[`${os}-aarch64-${tur}`] = giris;
}

const json = {version: surum, notes: notlar, pub_date: new Date().toISOString(), platforms};
writeFileSync(join(cikti, `latest-${os}-aarch64.json`), `${JSON.stringify(json, null, 2)}\n`);
console.log(readdirSync(cikti).join('\n'));
