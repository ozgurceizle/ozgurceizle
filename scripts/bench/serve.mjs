#!/usr/bin/env node
/**
 * Bench yayın sunucusu (bağımlılıksız, CORS açık).
 *
 *   GET /vod/master.m3u8, /vod/<kalite>/…        make-hls.mjs çıktısı (VOD)
 *   GET /live/<n>/index.m3u8                      kayan pencereli CANLI liste (6 parça), sıra numarası
 *                                                 gerçek zamanla ilerler; kanalın 15 parçası döngüyle yayınlanır
 *   GET /live/<n>/s<k>.ts                         k. canlı parça (dosya k mod 15)
 *   GET /__config?kbps=12000&latency=40           yapay bant genişliği / gecikme (yalnızca medya); 0 = kapalı
 *   GET /__stats                                  istek sayıları ve gönderilen bayt
 *
 * Kullanım: node scripts/bench/serve.mjs [--port 8787] [--kbps 0] [--latency 0]
 * Programdan: import {startServer} from './serve.mjs' → {url, close, setLimits}
 */
import {createServer} from 'node:http';
import {createReadStream, existsSync, readFileSync, statSync} from 'node:fs';
import {dirname, extname, join, normalize, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const MEDIA = join(HERE, '.media');
const WINDOW = 6;

const TYPES = {'.m3u8': 'application/vnd.apple.mpegurl', '.ts': 'video/mp2t', '.json': 'application/json'};

/** Kanalın döngü parçaları ve süreleri (make-hls'in loop.m3u8'inden). */
function loadChannel(n) {
  const file = join(MEDIA, 'live', String(n), 'loop.m3u8');
  if (!existsSync(file)) return null;
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  const segs = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^#EXTINF:([\d.]+)/.exec(lines[i]);
    if (m) segs.push({duration: Number(m[1]), file: lines[i + 1].trim()});
  }
  return segs.length ? segs : null;
}

export function startServer({port = 8787, kbps = 0, latency = 0, host = '127.0.0.1'} = {}) {
  if (!existsSync(join(MEDIA, 'vod', 'master.m3u8'))) {
    throw new Error(`Medya yok: önce "npm run bench:media" (${MEDIA})`);
  }
  const limits = {kbps, latency};
  const stats = {requests: 0, bytes: 0, playlists: 0, segments: 0};
  const channels = new Map();
  const epoch = Date.now();

  /** Kayan pencere: başlangıçta pencere dolu olsun diye sıra WINDOW'dan başlar. */
  function livePlaylist(n) {
    let segs = channels.get(n);
    if (segs === undefined) channels.set(n, (segs = loadChannel(n)));
    if (!segs) return null;
    const target = Math.ceil(Math.max(...segs.map(s => s.duration)));
    const loop = segs.length;
    const avg = segs.reduce((a, s) => a + s.duration, 0) / loop;
    // Kanallar biraz farklı fazda olsun (aynı anda parça sınırına gelmesinler).
    const elapsed = (Date.now() - epoch) / 1000 + n * 1.3;
    const head = WINDOW + Math.floor(elapsed / avg); // en yeni parça
    const first = head - WINDOW + 1;
    const out = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      `#EXT-X-TARGETDURATION:${target}`,
      `#EXT-X-MEDIA-SEQUENCE:${first}`,
      // Döngü başı = zaman damgası sıçraması = süreksizlik; numaralar yenilemeler arasında tutarlı kalır.
      `#EXT-X-DISCONTINUITY-SEQUENCE:${Math.floor(first / loop)}`,
    ];
    for (let k = first; k <= head; k++) {
      if (k % loop === 0 && k > first) out.push('#EXT-X-DISCONTINUITY');
      out.push(`#EXTINF:${segs[k % loop].duration.toFixed(3)},`, `s${k}.ts`);
    }
    return out.join('\n') + '\n';
  }

  function resolveFile(urlPath) {
    const live = /^\/live\/(\d+)\/s(\d+)\.ts$/.exec(urlPath);
    if (live) {
      const n = Number(live[1]);
      let segs = channels.get(n);
      if (segs === undefined) channels.set(n, (segs = loadChannel(n)));
      if (!segs) return null;
      return join(MEDIA, 'live', String(n), segs[Number(live[2]) % segs.length].file);
    }
    const p = normalize(join(MEDIA, decodeURIComponent(urlPath)));
    if (!p.startsWith(MEDIA + sep)) return null;
    return existsSync(p) && statSync(p).isFile() ? p : null;
  }

  /** Yapay bant genişliği: ~50 ms'lik dilimlerle akıtır. */
  function pipeLimited(file, res) {
    const stream = createReadStream(file, {highWaterMark: 64 * 1024});
    if (!limits.kbps) {
      stream.on('data', c => (stats.bytes += c.length));
      stream.pipe(res);
      return;
    }
    const bytesPerTick = Math.max(1024, Math.round((limits.kbps * 1000) / 8 / 20));
    let queue = Buffer.alloc(0);
    let ended = false;
    const timer = setInterval(() => {
      if (queue.length) {
        const chunk = queue.subarray(0, bytesPerTick);
        queue = queue.subarray(chunk.length);
        stats.bytes += chunk.length;
        res.write(chunk);
        if (queue.length < bytesPerTick * 4) stream.resume();
      }
      if (ended && !queue.length) {
        clearInterval(timer);
        res.end();
      }
    }, 50);
    stream.on('data', c => {
      queue = Buffer.concat([queue, c]);
      if (queue.length > bytesPerTick * 8) stream.pause();
    });
    stream.on('end', () => (ended = true));
    res.on('close', () => {
      clearInterval(timer);
      stream.destroy();
    });
  }

  const server = createServer((req, res) => {
    stats.requests++;
    const url = new URL(req.url, 'http://x');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    if (url.pathname === '/__config') {
      if (url.searchParams.has('kbps')) limits.kbps = Number(url.searchParams.get('kbps')) || 0;
      if (url.searchParams.has('latency')) limits.latency = Number(url.searchParams.get('latency')) || 0;
      res.writeHead(200, {'Content-Type': 'application/json'});
      return res.end(JSON.stringify(limits));
    }
    if (url.pathname === '/__stats') {
      res.writeHead(200, {'Content-Type': 'application/json'});
      return res.end(JSON.stringify({...stats, limits}));
    }
    const respond = () => {
      const live = /^\/live\/(\d+)\/index\.m3u8$/.exec(url.pathname);
      if (live) {
        const body = livePlaylist(Number(live[1]));
        if (!body) return res.writeHead(404).end('kanal yok');
        stats.playlists++;
        res.writeHead(200, {'Content-Type': TYPES['.m3u8']});
        return res.end(body);
      }
      const file = resolveFile(url.pathname);
      if (!file) return res.writeHead(404).end('yok');
      const ext = extname(file);
      if (ext === '.ts') stats.segments++;
      else if (ext === '.m3u8') stats.playlists++;
      res.writeHead(200, {'Content-Type': TYPES[ext] ?? 'application/octet-stream', 'Content-Length': statSync(file).size});
      if (req.method === 'HEAD') return res.end();
      pipeLimited(file, res);
    };
    if (limits.latency) setTimeout(respond, limits.latency);
    else respond();
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const address = server.address();
      const base = `http://${host}:${address.port}`;
      resolve({
        url: base,
        stats: () => ({...stats}),
        setLimits(next) {
          Object.assign(limits, next);
        },
        close: () =>
          new Promise(done => {
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/bench/serve.mjs')) {
  const arg = (name, def) => {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? Number(process.argv[i + 1]) : def;
  };
  const s = await startServer({port: arg('port', 8787), kbps: arg('kbps', 0), latency: arg('latency', 0)});
  console.log(`[bench-serve] ${s.url}  (VOD: ${s.url}/vod/master.m3u8, canlı: ${s.url}/live/1/index.m3u8)`);
  console.log(`[bench-serve] uygulama: http://127.0.0.1:1420/?bench=${encodeURIComponent(s.url)}`);
  const stop = () => s.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
