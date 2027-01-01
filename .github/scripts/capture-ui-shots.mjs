#!/usr/bin/env node
// UI değişikliği/özelliği geldiğinde uygulamanın gerçek arayüzünü headless Chrome
// (DevTools Protocol) ile açar, özelliğin bulunduğu gerçek ekranı ve kontrolü
// vurgulu çerçeve + açıklama balonuyla işaretleyip PNG ekran görüntüsü alır.
//
// UI değişikliği yoksa hiçbir tarayıcı açmaz ve boş manifest (`[]`) yazar.
//
// Kullanım:
//   node .github/scripts/capture-ui-shots.mjs --out-dir ./shots --manifest ./shots/manifest.json [--tag v1.14.0] [--range v1.13.0..v1.13.1]

import {spawn} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import net from 'node:net';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {generateReleaseData} from './release-notes.mjs';

function parseArgs(argv) {
  const opts = {
    outDir: 'ui-shots',
    manifest: 'ui-shots/manifest.json',
    tag: null,
    range: '',
    repo: process.env.GITHUB_REPOSITORY ?? 'ozgurceizle/ozgurceizle',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out-dir' && argv[i + 1]) opts.outDir = argv[++i];
    else if (a === '--manifest' && argv[i + 1]) opts.manifest = argv[++i];
    else if (a === '--tag' && argv[i + 1]) opts.tag = argv[++i];
    else if (a === '--range' && argv[i + 1]) opts.range = argv[++i];
    else if (a === '--repo' && argv[i + 1]) opts.repo = argv[++i];
  }
  return opts;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

function findFreePort() {
  return new Promise((res, rej) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => res(addr.port));
    });
  });
}

function findChromeBinary() {
  const candidates =
    process.platform === 'win32'
      ? [
          process.env.CHROME_PATH,
          `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
          `${process.env['ProgramFiles(x86)']}\\Google\\Chrome\\Application\\chrome.exe`,
          `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
          `${process.env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
          `${process.env['ProgramFiles(x86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
        ]
      : process.platform === 'darwin'
        ? [
            process.env.CHROME_PATH,
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
          ]
        : [
            process.env.CHROME_PATH,
            '/usr/bin/google-chrome',
            '/usr/bin/google-chrome-stable',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/snap/bin/chromium',
          ];

  return candidates.find(p => p && existsSync(p)) ?? null;
}

async function waitForHttp(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch {
      // retry
    }
    await sleep(300);
  }
  throw new Error(`Zaman aşımı: ${url} açılmadı.`);
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
  }

  connect() {
    return new Promise((res, rej) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => res());
      ws.addEventListener('error', err => rej(err));
      ws.addEventListener('message', ev => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && this.pending.has(msg.id)) {
          const {resolve: ok, reject: fail} = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) fail(new Error(msg.error.message || JSON.stringify(msg.error)));
          else ok(msg.result);
        }
      });
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((res, rej) => {
      this.pending.set(id, {resolve: res, reject: rej});
      this.ws.send(JSON.stringify({id, method, params}));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression: `(async () => { ${expression} })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || 'Runtime evaluation error');
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

async function clickByTextOrAria(cdp, patterns) {
  const list = JSON.stringify(patterns);
  return cdp.eval(`
    const patterns = ${list}.map(p => p.toLocaleLowerCase('tr-TR'));
    const nodes = [...document.querySelectorAll('button, [role="tab"], [role="menuitem"], [role="button"], a')];
    for (const p of patterns) {
      const hit = nodes.find(el => {
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) return false;
        const txt = ((el.innerText || '') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '')).toLocaleLowerCase('tr-TR').trim();
        return txt === p || txt.includes(p);
      });
      if (hit) {
        hit.click();
        return true;
      }
    }
    return false;
  `);
}

// Sayfada şu an ne var: açılış animasyonu ('splash'), "Kim izliyor?" ekranı ('gate'),
// uygulamanın kendisi ('app') ya da henüz hiçbir şey ('empty').
async function pageState(cdp) {
  try {
    return await cdp.eval(`
      if (window.__shotLeaving) return 'empty'; // önceki sahnenin sayfası, yenisi henüz gelmedi
      const text = (document.body && document.body.innerText) || '';
      if (text.includes('Kim izliyor')) return 'gate';
      if (document.getElementById('boot-splash')) return 'splash';
      return text.trim() ? 'app' : 'empty';
    `);
  } catch {
    return 'empty'; // sayfa hâlâ yükleniyor
  }
}

async function waitForPageState(cdp, wanted, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let state = 'empty';
  while (Date.now() < deadline) {
    state = await pageState(cdp);
    if (wanted.includes(state)) return state;
    await sleep(150);
  }
  return state;
}

// Sabit süre beklemek yerine uygulama gerçekten çizilene kadar beklenir: ilk sahnede
// Vite modülleri soğuk derlediği için sayfa 2-3 saniyede hazır olmayabiliyor, açılış
// animasyonu da en az 2,1 sn sürüyor. "Kim izliyor?" çıkarsa ilk profil seçilir;
// uygulamaya ulaşılamazsa hata verilir (yanlış ekranın görüntüsü sürüm notuna girmesin).
async function waitForApp(cdp) {
  const state = await waitForPageState(cdp, ['gate', 'app'], 30000);
  if (state === 'app') return;
  if (state !== 'gate') throw new Error(`Uygulama açılmadı (durum: ${state}).`);
  await cdp.eval(`
    const cards = [...document.querySelectorAll('button, [data-pressable-container]')];
    if (cards.length > 0) cards[0].click();
  `);
  const after = await waitForPageState(cdp, ['app'], 10000);
  if (after !== 'app') throw new Error('"Kim izliyor?" ekranı geçilemedi.');
}

async function navigateScene(cdp, baseUrl, spot) {
  const url = spot.scene === 'tv' ? `${baseUrl}/?tv=1` : `${baseUrl}/`;
  await cdp.eval('window.__shotLeaving = true;').catch(() => {});
  await cdp.send('Page.navigate', {url});
  await waitForApp(cdp);
  await sleep(900);

  if (spot.scene === 'settings-appearance' || spot.scene === 'settings-sites' || spot.scene === 'settings-playback') {
    await clickByTextOrAria(cdp, ['ayarlar', 'settings']);
    await sleep(700);
    if (spot.scene === 'settings-appearance') {
      await clickByTextOrAria(cdp, ['görünüm', 'appearance']);
    } else if (spot.scene === 'settings-sites') {
      await clickByTextOrAria(cdp, ['siteler', 'kaynaklar', 'sites']);
    } else if (spot.scene === 'settings-playback') {
      await clickByTextOrAria(cdp, ['oynatma', 'playback']);
    }
    await sleep(600);
  } else if (spot.scene === 'settings-party') {
    await clickByTextOrAria(cdp, ['ayarlar', 'settings']);
    await sleep(700);
    await clickByTextOrAria(cdp, ['birlikte izle']);
    await sleep(600);
  } else if (spot.scene === 'transfer') {
    await clickByTextOrAria(cdp, ['ayarlar', 'settings']);
    await sleep(600);
    await clickByTextOrAria(cdp, ['araçlar', 'tools']);
    await sleep(500);
    await clickByTextOrAria(cdp, ['taşı', 'yedek', 'transfer']);
    await sleep(700);
  } else if (spot.scene === 'stats') {
    await clickByTextOrAria(cdp, ['ayarlar', 'settings']);
    await sleep(600);
    await clickByTextOrAria(cdp, ['araçlar', 'tools']);
    await sleep(500);
    await clickByTextOrAria(cdp, ['istatistik', 'stats']);
    await sleep(700);
  } else if (spot.scene === 'live') {
    await clickByTextOrAria(cdp, ['canlı tv', 'canlı']);
    await sleep(900);
  } else if (spot.scene === 'discover') {
    await clickByTextOrAria(cdp, ['keşfet', 'discover']);
    await sleep(900);
  } else if (spot.scene === 'detail' || spot.scene === 'player') {
    // İlk film kartını aç
    await cdp.eval(`
      const card = document.querySelector('[data-pressable-container] button, [data-pressable-container]');
      if (card) card.click();
    `);
    await sleep(1100);
    if (spot.scene === 'player') {
      await clickByTextOrAria(cdp, ['izle', 'oynat', 'watch', 'play']);
      await sleep(1400);
    }
  }
}

async function highlightFeatureSpot(cdp, spot, tag) {
  const payload = JSON.stringify({
    targetTexts: spot.targetTexts ?? [],
    scene: spot.scene,
    caption: spot.caption ?? '',
    badge: spot.badge ?? '',
    tag,
  });

  const found = await cdp.eval(`
    const {targetTexts, scene, caption, badge, tag} = ${payload};
    document.getElementById('__ozgurce_release_overlay')?.remove();

    // Birden fazla açık dialog varsa en üstteki (en dar) eşleşen dialog'u seç.
    const openDialogs = [...document.querySelectorAll('dialog[open], [role="dialog"]')].filter(d => {
      const r = d.getBoundingClientRect();
      return r.width > 100 && r.height > 100;
    });
    const patternsLower = targetTexts.map(t => t.toLocaleLowerCase('tr-TR'));
    const matchingDialog = openDialogs
      .filter(d => patternsLower.some(p => (d.innerText || '').toLocaleLowerCase('tr-TR').includes(p)))
      .sort((a, b) => a.getBoundingClientRect().width - b.getBoundingClientRect().width)[0];
    const dialog = matchingDialog || openDialogs.at(-1) || null;
    const root = dialog || document.body;

    function findTargetRect() {
      // Taşıma penceresinde doğrudan QR kod bloğunu çerçevele
      if (scene === 'transfer' && dialog) {
        const qr = dialog.querySelector('svg[viewBox], canvas, img');
        if (qr) {
          const r = qr.getBoundingClientRect();
          if (r.width >= 80 && r.height >= 80) return r;
        }
      }

      const candidates = [...root.querySelectorAll('label, button, [role="tab"], [role="switch"], [role="combobox"], p, span')];
      let best = null;
      let bestScore = -1;

      for (const p of patternsLower) {
        for (const el of candidates) {
          const text = (el.innerText || el.getAttribute('aria-label') || '').trim();
          if (!text || text.length > 90) continue;
          const lower = text.toLocaleLowerCase('tr-TR');
          if (!lower.includes(p)) continue;

          const r = el.getBoundingClientRect();
          if (r.width < 12 || r.height < 10) continue;
          if (r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) continue;

          // Ayarlar sol menüsündeki sekme başlığı yerine sağdaki gerçek ayarı seç
          const inSidebar = Boolean(dialog && dialog.getBoundingClientRect().width > 800 && r.left < 270 && r.width < 240);

          let boxEl = el;
          let cur = el.parentElement;
          for (let depth = 0; depth < 3 && cur && cur !== root; depth++) {
            const cr = cur.getBoundingClientRect();
            if (cr.width <= 760 && cr.height <= 140 && cr.width >= r.width && cr.height >= r.height) {
              boxEl = cur;
            }
            cur = cur.parentElement;
          }
          const br = boxEl.getBoundingClientRect();
          const exactBonus = lower === p ? 50 : 0;
          const sidebarPenalty = inSidebar ? -100 : 0;
          const sizePenalty = br.width > 800 || br.height > 200 ? -60 : 0;
          const score = exactBonus + sidebarPenalty + sizePenalty + (100 - Math.min(90, text.length));
          if (score > bestScore) {
            bestScore = score;
            best = {el: boxEl, rect: br};
          }
        }
      }
      if (!best) return null;
      best.el.scrollIntoView({block: 'center', behavior: 'instant'});
      return best.el.getBoundingClientRect();
    }

    const rect = findTargetRect();
    if (!rect) return false;

    const pad = 8;
    const x = Math.max(8, rect.left - pad);
    const y = Math.max(8, rect.top - pad);
    const w = Math.min(window.innerWidth - x - 8, rect.width + pad * 2);
    const h = Math.min(window.innerHeight - y - 8, rect.height + pad * 2);

    const overlay = document.createElement('div');
    overlay.id = '__ozgurce_release_overlay';
    overlay.setAttribute('popover', 'manual');
    overlay.style.cssText = [
      'position:fixed',
      'inset:0',
      'width:100vw',
      'height:100vh',
      'margin:0',
      'padding:0',
      'border:0',
      'background:transparent',
      'overflow:visible',
      'pointer-events:none',
    ].join(';');

    // Minimalist, sade, monokrom ince çerçeve (mor/neon yok, karartma yok)
    const frame = document.createElement('div');
    frame.style.cssText = [
      'position:fixed',
      'left:' + x + 'px',
      'top:' + y + 'px',
      'width:' + w + 'px',
      'height:' + h + 'px',
      'border-radius:10px',
      'border:1.5px solid rgba(255, 255, 255, 0.85)',
      'box-shadow:0 0 0 3px rgba(255, 255, 255, 0.12)',
      'background:rgba(255, 255, 255, 0.03)',
    ].join(';');
    overlay.appendChild(frame);

    // İçeriği kapatmayan, sade minimalist alt metin şeridi
    if (caption) {
      const bar = document.createElement('div');
      bar.style.cssText = [
        'position:fixed',
        'left:24px',
        // Hedef ekranın altındaysa (ör. alt menü) şerit üstte dursun, üstüne binmesin.
        rect.top > window.innerHeight / 2 ? 'top:20px' : 'bottom:20px',
        'max-width:720px',
        'display:inline-flex',
        'align-items:center',
        'gap:10px',
        'padding:9px 14px',
        'border-radius:10px',
        'background:rgba(20, 20, 22, 0.92)',
        'border:1px solid rgba(255, 255, 255, 0.14)',
        'box-shadow:0 8px 24px rgba(0, 0, 0, 0.45)',
        'font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif',
      ].join(';');

      if (badge) {
        const tagEl = document.createElement('span');
        tagEl.textContent = badge;
        tagEl.style.cssText = [
          'font-size:11px',
          'font-weight:600',
          'letter-spacing:0.4px',
          'color:rgba(255, 255, 255, 0.65)',
          'white-space:nowrap',
          'padding-right:10px',
          'border-right:1px solid rgba(255, 255, 255, 0.14)',
        ].join(';');
        bar.appendChild(tagEl);
      }

      const textEl = document.createElement('span');
      textEl.textContent = caption;
      textEl.style.cssText = 'font-size:13.5px;font-weight:500;color:#f4f4f5;line-height:1.35;';
      bar.appendChild(textEl);

      if (tag) {
        const verEl = document.createElement('span');
        verEl.textContent = tag;
        verEl.style.cssText = 'font-size:11.5px;font-weight:500;color:rgba(255, 255, 255, 0.48);white-space:nowrap;margin-left:4px;';
        bar.appendChild(verEl);
      }

      overlay.appendChild(bar);
    }

    document.body.appendChild(overlay);
    try {
      overlay.showPopover();
    } catch {
      // popover desteklenmiyorsa normal fixed katman olarak kalır
    }
    return true;
  `);
  await sleep(250);
  return found === true;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const data = generateReleaseData({tag: opts.tag, range: opts.range, repo: opts.repo});
  const outDir = resolve(opts.outDir);
  mkdirSync(outDir, {recursive: true});

  if (!data.uiSpots.length) {
    writeFileSync(resolve(opts.manifest), '[]\n');
    process.stdout.write('No UI changes detected; skipping screenshots.\n');
    return;
  }

  const chromeBin = findChromeBinary();
  if (!chromeBin) {
    console.warn('Chrome/Chromium binary not found; skipping UI screenshots.');
    writeFileSync(resolve(opts.manifest), '[]\n');
    return;
  }

  const vitePort = await findFreePort();
  const cdpPort = await findFreePort();
  const baseUrl = `http://127.0.0.1:${vitePort}`;
  const userDataDir = mkdtempSync(join(tmpdir(), 'ozgurce-chrome-'));

  const viteCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const viteProc = spawn(viteCmd, ['vite', '--port', String(vitePort), '--strictPort', '--host', '127.0.0.1'], {
    stdio: 'ignore',
    shell: process.platform === 'win32',
  });

  const chromeProc = spawn(
    chromeBin,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--hide-scrollbars',
      '--window-size=1280,720',
      `--user-data-dir=${userDataDir}`,
      `--remote-debugging-port=${cdpPort}`,
      'about:blank',
    ],
    {stdio: 'ignore'},
  );

  const results = [];
  let cdp = null;

  try {
    await waitForHttp(`${baseUrl}/`, 30000);
    // Headless Chrome CI'da bazen 15 sn'den geç açılıyor (v2.0.2 sürümü bu yüzden düştü).
    await waitForHttp(`http://127.0.0.1:${cdpPort}/json/list`, 60000);

    const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    const pageTarget = targets.find(t => t.type === 'page') ?? targets[0];
    if (!pageTarget?.webSocketDebuggerUrl) throw new Error('CDP page target bulunamadı.');

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    // "Kim izliyor?" her açılışta sorulur; görüntülerde o ekran değil asıl
    // özellik görünsün diye tek (PIN'siz) varsayılan profil kendiliğinden açılsın.
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try { localStorage.setItem('ozgurceizle.profilePicker', 'false'); localStorage.setItem('ozgurceizle.hesapSoruldu', '1'); } catch (e) {}`,
    });
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 720,
      deviceScaleFactor: 1.5,
      mobile: false,
    });

    for (const spot of data.uiSpots) {
      await navigateScene(cdp, baseUrl, spot);
      const onGate = await cdp.eval(`return (document.body.innerText || '').includes('Kim izliyor');`);
      const found = !onGate && (await highlightFeatureSpot(cdp, spot, data.targetTag));
      // Özelliğin yeri bulunamadıysa yanlış ekranı göstermektense görselsiz geç.
      if (!found) {
        process.stdout.write(`Skipped UI shot: ${spot.id} (hedef bulunamadı)\n`);
        continue;
      }
      const {data: b64} = await cdp.send('Page.captureScreenshot', {format: 'png'});
      const fileName = `${spot.id}.png`;
      const fullPath = join(outDir, fileName);
      writeFileSync(fullPath, Buffer.from(b64, 'base64'));
      results.push({
        id: spot.id,
        scene: spot.scene,
        caption: spot.caption,
        badge: spot.badge,
        file: fullPath,
        fileName,
      });
      process.stdout.write(`Captured UI shot: ${fileName} (${spot.caption})\n`);
    }
  } catch (err) {
    // Ekran görüntüleri sürüm notlarının süsü: alınamazsa sürüm yine de çıksın.
    console.error(err);
    process.stdout.write(
      `::warning::Arayüz ekran görüntüleri alınamadı (${results.length} tanesi alındı); sürüm notları görselsiz devam ediyor.\n`,
    );
  } finally {
    cdp?.close();
    try {
      chromeProc.kill();
    } catch {
      // ignore
    }
    try {
      viteProc.kill();
    } catch {
      // ignore
    }
    try {
      rmSync(userDataDir, {recursive: true, force: true});
    } catch {
      // Windows'ta geçici profil klasörü bir anlığına kilitli kalabilir
    }
  }

  writeFileSync(resolve(opts.manifest), JSON.stringify(results, null, 2) + '\n');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
