#!/usr/bin/env node
// Haftalık kaynak testinin (massprobe) sonucunu okunur bir rapora çevirir.
//
//   node .github/scripts/probe-report.mjs probe.json report.md
//
// report.md: Issue gövdesi. Çıkış satırı (stdout): bozuk kaynak sayısı.
// Bir kaynak iki durumda bozuk sayılır: hiç içerik listeleyemiyorsa ya da
// denenen içeriklerin hiçbiri oynamıyorsa.

import {existsSync, readFileSync, writeFileSync} from 'node:fs';

const [input = 'probe.json', output = 'report.md'] = process.argv.slice(2);
const data = JSON.parse(readFileSync(input, 'utf8'));

/**
 * Türkiye dışından gelen isteklere içerik vermeyen siteler (Türkiye'den
 * doğrulandı: 2026-12-01, #17). Test ABD'de koştuğu için bunlar boş liste
 * döndürür; bu durumda "bozuk" sayılmaz, ayrı gösterilir. Liste alınıp da
 * içerik oynamıyorsa yine bozuk sayılır.
 */
const GEO_BLOCKED = new Set(['kultfilmler', 'diziyou', 'dizipub', 'dizipal', 'dizifilmizle', 'dizirella', 'cizgimax', 'dizilla']);

/**
 * Yurt dışından listeyi verip içeriği vermeyen siteler. Ana sayfa ve bazı film
 * sayfaları Cloudflare önbelleğinden gelir, bu yüzden liste dolu görünür; ama
 * önbellekte olmayan her istek (film sayfası, oynatıcı isteği) sitenin kendi
 * sunucusunda yurt dışı IP'ye nginx 404 ya da boş yanıtla geri çevrilir.
 * JetFilm: 2026-12-10'da GitHub sunucusundan doğrulandı (#39). Bunlar oynamıyorsa
 * bozuk değil, yurt dışı engelli sayılır.
 */
const ORIGIN_BLOCKED = new Set(['jetfilm']);

const STAGES = {
  details: 'bölüm / ayrıntı sayfası okunamadı',
  extract: 'yayın adresi bulunamadı',
  play: 'yayın bulundu ama video açılmadı',
  timeout: 'zaman aşımı',
};

const rows = data.map(p => {
  const results = p.results ?? [];
  const ok = results.filter(r => r.stage === 'ok').length;
  let problem = null;
  let geo = false;
  if (!p.popular && GEO_BLOCKED.has(p.provider)) geo = true;
  else if (!p.popular) problem = 'içerik listesi alınamadı (site değişmiş ya da kapanmış olabilir)';
  else if (results.length > 0 && ok === 0 && ORIGIN_BLOCKED.has(p.provider)) geo = true;
  else if (results.length > 0 && ok === 0) {
    const reasons = [...new Set(results.map(r => STAGES[r.stage] ?? r.stage))];
    problem = `denenen ${results.length} içeriğin hiçbiri oynamadı: ${reasons.join(', ')}`;
  }
  return {provider: p.provider, popular: p.popular ?? 0, tested: results.length, ok, problem, geo, results};
});

const broken = rows.filter(r => r.problem);
const geoBlocked = rows.filter(r => r.geo);
const date = new Date().toISOString().slice(0, 10);
const lines = [];
lines.push(`Haftalık kaynak testi, ${date}.`);
lines.push('');
if (broken.length) {
  lines.push(`**${broken.length} kaynak çalışmıyor:**`);
  lines.push('');
  for (const b of broken) lines.push(`- **${b.provider}**: ${b.problem}`);
} else {
  lines.push('Bütün kaynaklar çalışıyor.');
}
if (geoBlocked.length) {
  lines.push('');
  lines.push(
    `🌐 **Yurt dışından erişilemedi (${geoBlocked.length}):** ${geoBlocked.map(g => (g.popular ? `${g.provider} (liste geldi, içerik yurt dışına kapalı)` : g.provider)).join(', ')}. ` +
      "Bu siteler Türkiye dışına içerik vermiyor; bozuk sayılmadı. Emin olmak için Türkiye'den " +
      '`cargo run --release --example massprobe -- 2 1 out.json` çalıştırın.',
  );
}
lines.push('');
lines.push('| Kaynak | Listelenen | Denenen | Oynayan |');
lines.push('| --- | ---: | ---: | ---: |');
for (const r of rows) lines.push(`| ${r.problem ? '❌' : r.geo ? '🌐' : '✅'} ${r.provider} | ${r.popular} | ${r.tested} | ${r.ok} |`);
if (broken.some(b => b.results.length)) {
  lines.push('');
  lines.push('<details><summary>Oynamayan içerikler</summary>');
  lines.push('');
  for (const b of broken) {
    for (const r of b.results) lines.push(`- ${b.provider} · ${r.title ?? '?'} → ${STAGES[r.stage] ?? r.stage} (${r.url ?? ''})`);
  }
  lines.push('');
  lines.push('</details>');
}
// Embed hosts no resolver opened (massprobe writes `<probe>.embeds.json`):
// the next resolver to write is the one at the top.
const embedsFile = `${input}.embeds.json`;
const unresolved = existsSync(embedsFile) ? JSON.parse(readFileSync(embedsFile, 'utf8')) : [];
if (unresolved.length) {
  lines.push('');
  lines.push('<details><summary>Çözülemeyen oynatıcılar</summary>');
  lines.push('');
  for (const u of unresolved.slice(0, 15)) lines.push(`- ${u.host}: ${u.count}`);
  lines.push('');
  lines.push('</details>');
}
lines.push('');
lines.push(
  'Test GitHub sunucularında (ABD) çalışır; bazı siteler Türkiye dışına farklı davranabilir. ' +
    'Ayrıntılı sonuç iş akışının çıktılarında (`probe.json`).',
);
writeFileSync(output, lines.join('\n') + '\n');
process.stdout.write(`${broken.length}\n`);
