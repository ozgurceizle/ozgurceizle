#!/usr/bin/env node
/**
 * İki bench sonucunu karşılaştırır ve markdown fark tablosu basar.
 *   node scripts/bench/compare.mjs docs/perf/baseline.json docs/perf/after.json [--out docs/perf/diff.md]
 *
 * Her metrik için "küçük daha iyi" mi "büyük daha iyi" mi bilinir; ±%5'ten küçük farklar
 * gürültü sayılır (≈). Ölçülemeyen değerler (null) "—" olarak gösterilir.
 */
import {readFileSync, writeFileSync} from 'node:fs';

const [, , aPath, bPath] = process.argv;
if (!aPath || !bPath) {
  console.error('Kullanım: node scripts/bench/compare.mjs <önce.json> <sonra.json> [--out dosya.md]');
  process.exit(2);
}
const outIdx = process.argv.indexOf('--out');
const outPath = outIdx > 0 ? process.argv[outIdx + 1] : null;
const A = JSON.parse(readFileSync(aPath, 'utf8'));
const B = JSON.parse(readFileSync(bPath, 'utf8'));

// [anahtar, başlık, daha iyi yön: -1 küçük / +1 büyük / 0 yön yok]
const METRICS = [
  ['ttffMs', 'TTFF (ms)', -1],
  ['liveTtffMs', 'Canlı TTFF (ms)', -1],
  ['channelSwitchMs', 'Kanal değiştirme (ms)', -1],
  ['channelSwitchP95', 'Kanal değiştirme p95 (ms)', -1],
  ['inputP50', 'Girdi→çizim p50 (ms)', -1],
  ['inputP95', 'Girdi→çizim p95 (ms)', -1],
  ['droppedPct', 'Düşen kare (%)', -1],
  ['stalls', 'Takılma (adet)', -1],
  ['stallMs', 'Takılma (ms)', -1],
  ['longTasks', 'Uzun görev (adet)', -1],
  ['longTaskMs', 'Uzun görev (ms)', -1],
  ['heapMB', 'JS heap (MB)', -1],
  ['forwardBufferS', 'İleri tampon (sn)', 0],
  ['backBufferS', 'Geri tampon (sn)', 0],
  ['reactCommits30s', 'React commit / 30 sn', -1],
];
const NOISE = 0.05;

function cell(a, b, dir) {
  if (a == null && b == null) return '—';
  if (a == null || b == null) return `${a ?? '—'} → ${b ?? '—'}`;
  const diff = b - a;
  const rel = a === 0 ? (b === 0 ? 0 : Infinity) : diff / Math.abs(a);
  const pct = Number.isFinite(rel) ? `${rel >= 0 ? '+' : ''}${Math.round(rel * 100)}%` : 'yeni';
  let mark = '';
  if (dir !== 0) {
    if (Math.abs(rel) < NOISE || (a === 0 && b === 0)) mark = ' ≈';
    else mark = Math.sign(diff) === dir ? ' ✅' : ' ❌';
  }
  return `${a} → ${b} (${pct})${mark}`;
}

const profiles = Object.keys(A.profiles).filter(p => B.profiles[p]);
const lines = [
  `# Karşılaştırma: \`${A.label}\` → \`${B.label}\``,
  '',
  `- Önce: ${A.date} · commit \`${A.commit}\`${A.dirty ? ' (kirli)' : ''} · ${A.runs} koşu`,
  `- Sonra: ${B.date} · commit \`${B.commit}\`${B.dirty ? ' (kirli)' : ''} · ${B.runs} koşu`,
  `- ✅ iyileşme, ❌ kötüleşme, ≈ ±%${NOISE * 100} içinde (gürültü). Değerler medyan.`,
  '',
  `| Metrik | ${profiles.join(' | ')} |`,
  `| --- | ${profiles.map(() => '---').join(' | ')} |`,
];
for (const [k, title, dir] of METRICS) {
  lines.push(`| ${title} | ${profiles.map(p => cell(A.profiles[p].summary[k], B.profiles[p].summary[k], dir)).join(' | ')} |`);
}
const missing = [...Object.keys(A.profiles), ...Object.keys(B.profiles)].filter(p => !profiles.includes(p));
if (missing.length) lines.push('', `Yalnızca bir tarafta olan profiller: ${[...new Set(missing)].join(', ')}`);
if (A.machine !== B.machine) lines.push('', `⚠️ Farklı makinelerde ölçülmüş: "${A.machine}" / "${B.machine}"`);
const changed = Object.keys({...A.sources, ...B.sources}).filter(f => A.sources?.[f] !== B.sources?.[f]);
if (A.sources && B.sources) lines.push('', changed.length ? `Değişen oynatıcı kaynakları: ${changed.join(', ')}` : 'ℹ️ Oynatıcı kaynakları iki ölçümde aynı (fark yalnızca gürültü/ortam).');
const md = lines.join('\n') + '\n';
if (outPath) writeFileSync(outPath, md);
process.stdout.write(md);
