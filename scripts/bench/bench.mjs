#!/usr/bin/env node
/**
 * Oynatıcı performans ölçümü (önce/sonra karşılaştırması için aynı düzenek).
 *
 *   node scripts/bench/bench.mjs --label baseline [--profiles desktop,mistick] [--runs 3]
 *        [--window 60] [--soak <dakika>] [--headed] [--app http://127.0.0.1:1420] [--port 8787]
 *
 * Yerel HLS sunucusunu (serve.mjs) başlatır, Vite dev sunucusu açık değilse başlatır, her profil
 * için gerçek arayüzü (drive.mjs) sürer ve docs/perf/<label>.json + .md yazar.
 * Uygulama arayüzüyle ilgili her şey drive.mjs'tedir; burada yalnızca ölçüm vardır.
 */
import {spawn} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import os from 'node:os';
import {chromium} from 'playwright-core';

import * as drive from './drive.mjs';
import {startServer} from './serve.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const OUT_DIR = join(ROOT, 'docs', 'perf');
const INSTRUMENT = readFileSync(join(HERE, 'instrument.js'), 'utf8');

/* ------------------------------------------------------------------ argümanlar */

const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const flag = name => argv.includes(`--${name}`);
const LABEL = opt('label', 'run');
const RUNS = Math.max(1, Number(opt('runs', 3)));
const WINDOW_S = Number(opt('window', 60));
const COMMIT_WINDOW_S = Math.min(30, WINDOW_S);
const COMMIT_DELAY_S = Math.min(10, Math.max(0, WINDOW_S - COMMIT_WINDOW_S));
const SOAK_MIN = Number(opt('soak', 0));
const SWITCHES = Number(opt('switches', 3));
const APP = opt('app', 'http://127.0.0.1:1420').replace(/\/+$/, '');
const PORT = Number(opt('port', 8787));
const HEADED = flag('headed');

/* ------------------------------------------------------------------ profiller */

const TV_UA =
  'Mozilla/5.0 (Linux; Android 11; MiTV-AESP0 Build/RTT2.211108.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.230 Safari/537.36 OzgurceizleTV';
const PHONE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.230 Mobile Safari/537.36 OzgurceizleMobile';

export const PROFILES = {
  desktop: {
    input: 'mouse',
    context: {viewport: {width: 1920, height: 1080}, deviceScaleFactor: 1},
    cpu: 1,
    network: null,
  },
  androidtv: {
    input: 'remote',
    context: {viewport: {width: 1280, height: 720}, deviceScaleFactor: 1.5, userAgent: TV_UA},
    cpu: 4,
    network: null,
  },
  mistick: {
    input: 'remote',
    context: {viewport: {width: 1280, height: 720}, deviceScaleFactor: 1.5, userAgent: TV_UA},
    cpu: 8,
    network: {kbps: 12_000, latency: 40},
  },
  mobile: {
    input: 'touch',
    context: {viewport: {width: 390, height: 844}, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: PHONE_UA},
    cpu: 4,
    network: null,
  },
};

const PROFILE_NAMES = opt('profiles', Object.keys(PROFILES).join(','))
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);
for (const p of PROFILE_NAMES) if (!PROFILES[p]) throw new Error(`Bilinmeyen profil: ${p} (${Object.keys(PROFILES).join(', ')})`);

/* ------------------------------------------------------------------ yardımcılar */

const log = (...a) => console.log(`[bench ${new Date().toISOString().slice(11, 19)}]`, ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const round = (n, d = 1) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 10 ** d) / 10 ** d);

function quantile(values, q) {
  const v = values.filter(x => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const pos = (v.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return v[lo] + (v[hi] - v[lo]) * (pos - lo);
}
const median = v => quantile(v, 0.5);

function chromiumPath() {
  if (process.env.BENCH_CHROME) return process.env.BENCH_CHROME;
  const base = join(process.env.LOCALAPPDATA ?? join(os.homedir(), 'AppData', 'Local'), 'ms-playwright');
  for (const dir of ['chromium-1243']) {
    const exe = join(base, dir, 'chrome-win64', 'chrome.exe');
    if (existsSync(exe)) return exe;
  }
  throw new Error(`Chromium bulunamadı (${base}\\chromium-1243). BENCH_CHROME ortam değişkeniyle yol verilebilir.`);
}

async function isUp(url) {
  try {
    const r = await fetch(url, {signal: AbortSignal.timeout(2000)});
    return r.ok;
  } catch {
    return false;
  }
}

/** Vite açık değilse başlatır; kendimiz başlattıysak kapatma işlevi döner. */
async function ensureVite() {
  if (await isUp(APP)) {
    log(`Vite zaten açık: ${APP}`);
    return null;
  }
  log('Vite dev sunucusu başlatılıyor…');
  const child = spawn(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js')], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let output = '';
  child.stdout.on('data', d => (output += d));
  child.stderr.on('data', d => (output += d));
  for (let i = 0; i < 120; i++) {
    if (await isUp(APP)) return () => killTree(child);
    if (child.exitCode != null) throw new Error(`Vite kapandı:\n${output}`);
    await sleep(500);
  }
  killTree(child);
  throw new Error(`Vite ${APP} adresinde açılmadı:\n${output}`);
}

function killTree(child) {
  if (child.exitCode != null) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {stdio: 'ignore'});
  else child.kill('SIGTERM');
}

/* ------------------------------------------------------------------ ölçüm adımları */

async function heapUsed(cdp, gc = false) {
  if (gc) await cdp.send('HeapProfiler.collectGarbage').catch(() => undefined);
  const r = await cdp.send('Runtime.getHeapUsage').catch(() => null);
  return r ? r.usedSize : null;
}

/** Eylem → yeni kaynağın ilk sunulan karesi (requestVideoFrameCallback). */
async function waitFirstFrame(page, label, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await page.evaluate(l => window.__bench.firstFrameAfter(l), label);
    if (r) return r;
    await sleep(100);
  }
  return null;
}

async function newPage(browser, profile, server) {
  const context = await browser.newContext({...profile.context, locale: 'tr-TR', timezoneId: 'Europe/Istanbul'});
  await drive.seedStorage(context);
  await context.addInitScript({content: INSTRUMENT});
  // Belirlenimcilik: yerel uygulama ve yerel yayın dışında ağ yok (afiş/TMDB/YouTube istekleri kesilir).
  await context.route(
    url => !(url.protocol === 'blob:' || url.protocol === 'data:' || url.hostname === '127.0.0.1' || url.hostname === 'localhost'),
    route => route.abort(),
  );
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable').catch(() => undefined);
  const liveRequests = [];
  page.on('request', r => {
    const m = /\/live\/(\d+)\/index\.m3u8/.exec(r.url());
    if (m) liveRequests.push({at: Date.now(), channel: Number(m[1])});
  });
  await page.goto(`${APP}/?bench=${encodeURIComponent(server.url)}`, {waitUntil: 'domcontentloaded', timeout: 120_000});
  return {context, page, cdp, liveRequests};
}

async function throttle(cdp, server, profile) {
  await cdp.send('Emulation.setCPUThrottlingRate', {rate: profile.cpu});
  server.setLimits(profile.network ?? {kbps: 0, latency: 0});
}

/** VOD: TTFF, 60 sn pencere (düşen kare, takılma, uzun görev, React commit), bellek, tampon, girdi gecikmesi. */
async function runVod(page, cdp, profile, soakMin) {
  const out = {};
  const {play, startedEarly} = await drive.openVod(page, profile);
  await page.evaluate(() => window.__bench.arm('vod'));
  await play();
  const ff = await waitFirstFrame(page, 'vod', 60_000);
  if (!ff || startedEarly) {
    out.ttffMs = null;
    out.ttffReason = ff ? 'oynatma kaynak seçicisiz başladı; eylem zamanı belirsiz' : '60 sn içinde ilk kare gelmedi';
    if (!ff) return out;
  } else {
    out.ttffMs = round(ff.ms);
    out.ttffPlayingMs = round(ff.playingMs);
    out.firstFrameSize = `${ff.width}x${ff.height}`;
  }

  const windowStart = await page.evaluate(() => performance.now());
  const startSnap = await page.evaluate(() => window.__bench.snapshot());
  const heapStart = await heapUsed(cdp);
  const windowMs = (soakMin ? soakMin * 60 : WINDOW_S) * 1000;

  // Girdisiz bekle; React commit'leri [10 sn, 40 sn] aralığında sayılır.
  await sleep(windowMs);
  const endSnap = await page.evaluate(() => window.__bench.snapshot());
  const heapEnd = await heapUsed(cdp);
  const heapEndGc = await heapUsed(cdp, true);
  const metrics = await page.evaluate(
    ({start, end, video, cStart, cEnd}) => {
      const B = window.__bench;
      const v = B.videos.find(x => x.id === video);
      const waits = (v?.waits ?? []).filter(w => w.start >= start && w.start <= end);
      const lt = B.longtasks.filter(t => t.start >= start && t.start <= end);
      return {
        stalls: waits.length,
        stallMs: waits.reduce((a, w) => a + ((w.end ?? end) - w.start), 0),
        longTasks: lt.length,
        longTaskMs: lt.reduce((a, t) => a + t.duration, 0),
        commits: B.commitLog.filter(t => t >= cStart && t <= cEnd).length,
      };
    },
    {
      start: windowStart,
      end: endSnap.at,
      video: endSnap.video,
      cStart: windowStart + COMMIT_DELAY_S * 1000,
      cEnd: windowStart + (COMMIT_DELAY_S + COMMIT_WINDOW_S) * 1000,
    },
  );
  const frames = startSnap.video === endSnap.video && endSnap.total != null ? endSnap.total - startSnap.total : null;
  const dropped = frames != null ? endSnap.dropped - startSnap.dropped : null;
  Object.assign(out, {
    windowSeconds: round((endSnap.at - windowStart) / 1000),
    playedSeconds: round(endSnap.currentTime - startSnap.currentTime),
    framesTotal: frames,
    framesDropped: dropped,
    droppedPct: frames ? round((dropped / frames) * 100, 2) : null,
    stalls: metrics.stalls,
    stallMs: round(metrics.stallMs),
    longTasks: metrics.longTasks,
    longTaskMs: round(metrics.longTaskMs),
    reactCommits30s: soakMin ? null : metrics.commits,
    heapMB: round(heapEnd / 2 ** 20, 2),
    heapGcMB: round(heapEndGc / 2 ** 20, 2),
    heapGrowthMB: round((heapEnd - heapStart) / 2 ** 20, 2),
    forwardBufferS: round(endSnap.forward, 2),
    backBufferS: round(endSnap.back, 2),
    resolution: endSnap.height ? `${endSnap.width}x${endSnap.height}` : null,
  });
  if (soakMin) return out;

  // Girdi gecikmesi: her eylem → sonraki çizim.
  await page.evaluate(() => {
    window.__bench.trackInputs = true;
    window.__bench.inputs.length = 0;
  });
  const evStart = await page.evaluate(() => performance.now());
  for (const action of drive.inputActions(profile)) {
    await action.run(page);
    await sleep(600);
  }
  const inputs = await page.evaluate(
    since => {
      const B = window.__bench;
      B.trackInputs = false;
      return {
        rafs: B.inputs.filter(i => i.latency != null && (i.type === 'keydown' || i.type === 'click')),
        events: B.events.filter(e => e.start >= since && (e.name === 'keydown' || e.name === 'click' || e.name === 'pointerup')),
      };
    },
    evStart,
  );
  out.inputKind = profile.input === 'touch' ? 'tap' : 'key';
  out.inputSamples = inputs.rafs.map(i => ({key: i.key ?? i.type, ms: round(i.latency)}));
  out.inputEventTimingMs = inputs.events.map(e => ({name: e.name, ms: e.duration}));
  return out;
}

/** Canlı: ilk kanal TTFF + kanal değiştirme süresi (CH tuşu → yeni kanalın ilk karesi). */
async function runLive(page, profile, liveRequests) {
  const out = {liveTtffMs: null, channelSwitchMs: []};
  const {play} = await drive.openLive(page, profile);
  await page.evaluate(() => window.__bench.arm('live'));
  await play();
  const ff = await waitFirstFrame(page, 'live', 60_000);
  if (!ff) {
    out.reason = 'canlı kanal 60 sn içinde başlamadı';
    return out;
  }
  out.liveTtffMs = round(ff.ms);
  for (let i = 0; i < SWITCHES; i++) {
    await sleep(5000); // kanal otursun
    const before = liveRequests.length ? liveRequests[liveRequests.length - 1].channel : null;
    const label = `switch${i}`;
    await page.evaluate(l => window.__bench.arm(l), label);
    const sentAt = Date.now();
    await drive.channelNext(page, profile);
    const sw = await waitFirstFrame(page, label, 30_000);
    const after = liveRequests.filter(r => r.at >= sentAt).map(r => r.channel);
    const changed = after.length > 0 && after.some(c => c !== before);
    out.channelSwitchMs.push(sw && changed ? round(sw.ms) : null);
    if (!sw || !changed) out.reason = !sw ? 'kanal değişti ama ilk kare gelmedi' : 'kanal isteği değişmedi';
  }
  return out;
}

/** Bir koşu: VOD ve canlı ayrı, temiz bağlamlarda (önceki izlemenin geçmişi/ayarı karışmasın). */
async function runOnce(browser, name, server, run) {
  const profile = PROFILES[name];
  const result = {run};
  const errors = [];
  for (const part of ['vod', 'live']) {
    server.setLimits({kbps: 0, latency: 0});
    const {context, page, cdp, liveRequests} = await newPage(browser, profile, server);
    page.on('pageerror', e => errors.push(`${part}: ${String(e.message).slice(0, 200)}`));
    try {
      await drive.enterApp(page, profile);
      // Uygulama açıldıktan sonra kısıtla (dev modunun yüzlerce modülü 8× CPU'da dakikalar sürer; açılış ölçülmüyor).
      await throttle(cdp, server, profile);
      Object.assign(result, part === 'vod' ? await runVod(page, cdp, profile, 0) : await runLive(page, profile, liveRequests));
    } catch (e) {
      result[`${part}Error`] = String(e.message).split('\n')[0];
      await page.screenshot({path: join(HERE, '.media', `error-${LABEL}-${name}-${run}-${part}.png`)}).catch(() => undefined);
    }
    await cdp.send('Emulation.setCPUThrottlingRate', {rate: 1}).catch(() => undefined);
    await context.close();
  }
  server.setLimits({kbps: 0, latency: 0});
  if (errors.length) result.pageErrors = errors.slice(0, 5);
  return result;
}

async function runSoak(browser, name, server) {
  const profile = PROFILES[name];
  const {context, page, cdp} = await newPage(browser, profile, server);
  try {
    await drive.enterApp(page, profile);
    await throttle(cdp, server, profile);
    const heapStartGc = await heapUsed(cdp, true);
    const r = await runVod(page, cdp, profile, SOAK_MIN);
    const heapEndGc = await heapUsed(cdp, true);
    return {
      minutes: SOAK_MIN,
      stalls: r.stalls,
      stallMs: r.stallMs,
      droppedPct: r.droppedPct,
      longTasks: r.longTasks,
      heapGcStartMB: round(heapStartGc / 2 ** 20, 2),
      heapGcEndMB: round(heapEndGc / 2 ** 20, 2),
      heapGrowthGcMB: round((heapEndGc - heapStartGc) / 2 ** 20, 2),
      playedSeconds: r.playedSeconds,
      error: r.ttffReason ?? null,
    };
  } catch (e) {
    return {minutes: SOAK_MIN, error: String(e.message).split('\n')[0]};
  } finally {
    await context.close();
  }
}

/**
 * Ölçülmeyen ısınma: Vite dev sunucusu modülleri ilk istekte dönüştürür (oynatıcı tembel yüklenir);
 * ilk koşunun TTFF'si bu yüzden şişmesin diye VOD ve canlı oynatıcı bir kez açılır.
 */
async function warmup(browser, server) {
  log('ısınma (ölçülmez)…');
  const profile = PROFILES.desktop;
  for (const part of ['vod', 'live']) {
    const {context, page} = await newPage(browser, profile, server);
    try {
      await drive.enterApp(page, profile);
      const {play} = part === 'vod' ? await drive.openVod(page, profile) : await drive.openLive(page, profile);
      await page.evaluate(() => window.__bench.arm('warm'));
      await play();
      await waitFirstFrame(page, 'warm', 60_000);
    } catch (e) {
      log(`ısınma hatası (${part}): ${String(e.message).split('\n')[0]}`);
    } finally {
      await context.close();
    }
  }
}

/* ------------------------------------------------------------------ özet */

const METRICS = [
  ['ttffMs', 'TTFF (ms)'],
  ['liveTtffMs', 'Canlı TTFF (ms)'],
  ['channelSwitchMs', 'Kanal değiştirme (ms)'],
  ['inputP50', 'Girdi→çizim p50 (ms)'],
  ['inputP95', 'Girdi→çizim p95 (ms)'],
  ['droppedPct', 'Düşen kare (%)'],
  ['stalls', 'Takılma (adet)'],
  ['stallMs', 'Takılma (ms)'],
  ['longTasks', 'Uzun görev (adet)'],
  ['longTaskMs', 'Uzun görev (ms)'],
  ['heapMB', 'JS heap (MB)'],
  ['forwardBufferS', 'İleri tampon (sn)'],
  ['backBufferS', 'Geri tampon (sn)'],
  ['reactCommits30s', 'React commit / 30 sn'],
];

function summarize(runs) {
  const s = {};
  const pick = k => runs.map(r => r[k]);
  for (const k of ['ttffMs', 'liveTtffMs', 'droppedPct', 'stalls', 'stallMs', 'longTasks', 'longTaskMs', 'heapMB', 'heapGcMB', 'forwardBufferS', 'backBufferS', 'reactCommits30s']) {
    const vals = pick(k).filter(v => v != null);
    s[k] = vals.length ? round(median(vals), k === 'droppedPct' ? 2 : 1) : null;
  }
  // Kanal değiştirme: her koşunun medyanı → koşuların medyanı.
  const perRun = runs.map(r => median(r.channelSwitchMs ?? [])).filter(v => v != null);
  s.channelSwitchMs = perRun.length ? round(median(perRun)) : null;
  const allSwitch = runs.flatMap(r => r.channelSwitchMs ?? []).filter(v => v != null);
  s.channelSwitchP95 = allSwitch.length ? round(quantile(allSwitch, 0.95)) : null;
  const samples = runs.flatMap(r => (r.inputSamples ?? []).map(x => x.ms)).filter(v => v != null);
  s.inputKind = runs.find(r => r.inputKind)?.inputKind ?? null;
  s.inputSamples = samples.length;
  s.inputP50 = samples.length ? round(quantile(samples, 0.5)) : null;
  s.inputP95 = samples.length ? round(quantile(samples, 0.95)) : null;
  const byKey = {};
  for (const r of runs) for (const x of r.inputSamples ?? []) (byKey[x.key] ??= []).push(x.ms);
  s.inputByKey = Object.fromEntries(Object.entries(byKey).map(([k, v]) => [k, {p50: round(quantile(v, 0.5)), p95: round(quantile(v, 0.95)), n: v.length}]));
  const et = runs.flatMap(r => (r.inputEventTimingMs ?? []).map(x => x.ms));
  s.eventTimingOver16ms = et.length;
  s.eventTimingP95 = et.length ? round(quantile(et, 0.95)) : null;
  s.resolution = runs.find(r => r.resolution)?.resolution ?? null;
  const reasons = new Set();
  for (const r of runs) for (const k of ['ttffReason', 'reason', 'vodError', 'liveError']) if (r[k]) reasons.add(`${k}: ${r[k]}`);
  s.notes = [...reasons];
  return s;
}

function markdown(report) {
  const names = Object.keys(report.profiles);
  const fmt = v => (v == null ? '—' : String(v));
  const lines = [
    `# Oynatıcı ölçümü: \`${report.label}\``,
    '',
    `- Tarih: ${report.date}`,
    `- Commit: \`${report.commit}\`${report.dirty ? ' (çalışma kopyasında değişiklik var)' : ''}`,
    `- Koşu: ${report.runs} × profil, değerler **medyan**; pencere ${report.windowSeconds} sn; tarayıcı ${report.browser}${report.headed ? ' (görünür)' : ' (headless)'}`,
    `- Makine: ${report.machine}`,
    `- Oynatıcı kaynakları (git blob): ${Object.entries(report.sources ?? {}).map(([f, h]) => `${f.split('/').pop()}@${h}`).join(', ')}`,
    '',
    `| Metrik | ${names.join(' | ')} |`,
    `| --- | ${names.map(() => '---:').join(' | ')} |`,
  ];
  for (const [k, title] of METRICS) lines.push(`| ${title} | ${names.map(n => fmt(report.profiles[n].summary[k])).join(' | ')} |`);
  lines.push(`| Kanal değiştirme p95 (ms) | ${names.map(n => fmt(report.profiles[n].summary.channelSwitchP95)).join(' | ')} |`);
  lines.push(`| Girdi türü (örnek) | ${names.map(n => `${fmt(report.profiles[n].summary.inputKind)} (${report.profiles[n].summary.inputSamples})`).join(' | ')} |`);
  lines.push(`| Pencere sonu çözünürlük | ${names.map(n => fmt(report.profiles[n].summary.resolution)).join(' | ')} |`);
  if (names.some(n => report.profiles[n].soak)) {
    lines.push('', '## Uzun izleme (soak)', '', '| Profil | Dakika | Takılma | Takılma ms | Düşen % | Heap (GC) başı→sonu MB | Büyüme MB |', '| --- | ---: | ---: | ---: | ---: | --- | ---: |');
    for (const n of names) {
      const s = report.profiles[n].soak;
      if (s) lines.push(`| ${n} | ${s.minutes} | ${fmt(s.stalls)} | ${fmt(s.stallMs)} | ${fmt(s.droppedPct)} | ${fmt(s.heapGcStartMB)} → ${fmt(s.heapGcEndMB)} | ${fmt(s.heapGrowthGcMB)} |`);
    }
  }
  lines.push('', '## Profiller', '');
  for (const n of names) {
    const p = PROFILES[n];
    lines.push(`- **${n}**: ${p.context.viewport.width}×${p.context.viewport.height} @${p.context.deviceScaleFactor}x, giriş ${p.input}, CPU ${p.cpu}×${p.network ? `, medya ağı ${p.network.kbps / 1000} Mbps / ${p.network.latency} ms` : ''}`);
  }
  const notes = names.flatMap(n => report.profiles[n].summary.notes.map(x => `- ${n}: ${x}`));
  if (notes.length) lines.push('', '## Ölçülemeyenler / notlar', '', ...notes);
  lines.push(
    '',
    '## Tanımlar',
    '',
    '- **TTFF**: oynatmayı başlatan son kullanıcı eylemi (TV: Oynat düğmesinde OK; masaüstü/telefon: kaynak seçicide "Önerilen kaynakla hemen izle") → yeni kaynağın ilk sunulan karesi (`requestVideoFrameCallback`, `expectedDisplayTime`).',
    '- **Kanal değiştirme**: canlı oynatıcıda PageDown (kumandada CH) → yeni kanalın ilk karesi; kanal isteğinin gerçekten değiştiği doğrulanır.',
    '- **Girdi→çizim**: tuş (TV/masaüstü: ArrowRight, ArrowLeft, Enter) ya da dokunma (telefon) olayının zaman damgası → sonraki çizimden sonraki ilk görev (rAF + MessageChannel). Event Timing (≥16 ms) ayrıca JSON\'da.',
    `- **Pencere**: ilk kareden itibaren ${report.windowSeconds} sn, girdisiz. Düşen kare = Δdropped/Δtotal (getVideoPlaybackQuality). Takılma = pencere içinde başlayan \`waiting\`. Uzun görev = Long Tasks API. React commit = [${COMMIT_DELAY_S}, ${COMMIT_DELAY_S + COMMIT_WINDOW_S}] sn aralığı. Heap = CDP Runtime.getHeapUsage (pencere sonu, GC\'siz). Tampon = pencere sonunda video.buffered.`,
  );
  return lines.join('\n') + '\n';
}

function git(args) {
  return new Promise(resolve => {
    const c = spawn('git', args, {cwd: ROOT});
    let s = '';
    c.stdout.on('data', d => (s += d));
    c.on('close', () => resolve(s.trim()));
    c.on('error', () => resolve(''));
  });
}

const PLAYER_SOURCES = [
  'web/src/player/HlsPlayer.tsx',
  'web/src/Player.tsx',
  'web/src/LiveTv.tsx',
  'web/src/useOzgurceizle.ts',
  'web/src/devMock.ts',
];

/* ------------------------------------------------------------------ ana akış */

async function main() {
  mkdirSync(OUT_DIR, {recursive: true});
  const server = await startServer({port: PORT});
  log(`yayın sunucusu: ${server.url}`);
  let stopVite = null;
  let browser = null;
  const cleanup = async () => {
    await browser?.close().catch(() => undefined);
    await server.close().catch(() => undefined);
    stopVite?.();
  };
  process.once('SIGINT', () => void cleanup().then(() => process.exit(130)));
  try {
    stopVite = await ensureVite();
    const executablePath = chromiumPath();
    browser = await chromium.launch({
      executablePath,
      headless: !HEADED,
      // Otomatik oynatma politikası cihazdaki WebView gibi serbest; ses kapalı.
      args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
    });
    const report = {
      label: LABEL,
      date: new Date().toISOString(),
      commit: await git(['rev-parse', '--short', 'HEAD']),
      dirty: (await git(['status', '--porcelain', '--', 'web/src'])).length > 0,
      // Ölçülen web oynatıcı kodunun parmak izi (commit değişse de oynatıcı aynı mı, buradan görülür).
      sources: Object.fromEntries(
        await Promise.all(PLAYER_SOURCES.map(async f => [f, (await git(['hash-object', f])).slice(0, 10)])),
      ),
      runs: RUNS,
      windowSeconds: WINDOW_S,
      browser: `Chromium ${browser.version()}`,
      headed: HEADED,
      machine: `${os.cpus()[0]?.model?.trim()} × ${os.cpus().length}, ${Math.round(os.totalmem() / 2 ** 30)} GB, ${os.platform()} ${os.release()}`,
      profiles: {},
    };
    if (!flag('no-warmup')) await warmup(browser, server);
    for (const name of PROFILE_NAMES) {
      const runs = [];
      for (let i = 1; i <= RUNS; i++) {
        log(`${name} — koşu ${i}/${RUNS}`);
        const r = await runOnce(browser, name, server, i);
        log(
          `${name} #${i}: TTFF ${r.ttffMs ?? '—'} ms, kanal ${JSON.stringify(r.channelSwitchMs ?? [])}, düşen ${r.droppedPct ?? '—'}%, takılma ${r.stalls ?? '—'}, commit ${r.reactCommits30s ?? '—'}` +
            (r.vodError || r.liveError ? ` | HATA ${r.vodError ?? ''} ${r.liveError ?? ''}` : ''),
        );
        runs.push(r);
      }
      report.profiles[name] = {config: PROFILES[name], summary: summarize(runs), runs};
      if (SOAK_MIN > 0) {
        log(`${name} — soak ${SOAK_MIN} dk`);
        report.profiles[name].soak = await runSoak(browser, name, server);
      }
    }
    const jsonPath = join(OUT_DIR, `${LABEL}.json`);
    const mdPath = join(OUT_DIR, `${LABEL}.md`);
    writeFileSync(jsonPath, JSON.stringify(report, null, 2) + '\n');
    writeFileSync(mdPath, markdown(report));
    log(`yazıldı: ${jsonPath}\n         ${mdPath}`);
    console.log('\n' + markdown(report));
  } finally {
    await cleanup();
  }
}

main().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
