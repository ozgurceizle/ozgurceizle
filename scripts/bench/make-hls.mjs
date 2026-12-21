#!/usr/bin/env node
/**
 * Oynatıcı ölçümü (bench) için YEREL test yayınları üretir — ağa çıkmaz, ffmpeg PATH'te olmalı.
 *
 *   scripts/bench/.media/vod/master.m3u8        6 dk, 1080p ~5 Mbps / 720p ~2.8 Mbps / 480p ~1.2 Mbps, 4 sn parça
 *   scripts/bench/.media/live/<1..3>/seg<k>.ts  3 "kanal" (farklı renk/etiket), 720p ~2.5 Mbps, 60 sn döngü
 *
 * Çıktı belirlenimcidir (aynı girdi, aynı ayarlar); zaten varsa atlanır, `--force` yeniden üretir.
 * Kullanım: node scripts/bench/make-hls.mjs [--force] [--vod-seconds 360]
 */
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const MEDIA_DIR = join(HERE, '.media');
export const SEGMENT_SECONDS = 4;
export const LIVE_LOOP_SEGMENTS = 15; // 60 sn
export const CHANNEL_COUNT = 3;
const FPS = 30;
const GOP = FPS * SEGMENT_SECONDS;

const args = process.argv.slice(2);
const force = args.includes('--force');
const vodSecondsArg = args.indexOf('--vod-seconds');
const VOD_SECONDS = vodSecondsArg >= 0 ? Number(args[vodSecondsArg + 1]) : 360;

function ffmpeg(argv, label) {
  console.log(`[make-hls] ${label} …`);
  const started = Date.now();
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...argv], {stdio: 'inherit'});
  if (r.error) throw new Error(`ffmpeg çalıştırılamadı (PATH'te mi?): ${r.error.message}`);
  if (r.status !== 0) throw new Error(`ffmpeg başarısız (${label}), çıkış kodu ${r.status}`);
  console.log(`[make-hls] ${label} tamam (${((Date.now() - started) / 1000).toFixed(1)} sn)`);
}

/** drawtext için yazı tipi (Windows'ta Arial); bulunamazsa etiketsiz devam edilir. */
function fontArg() {
  const candidates = ['C:/Windows/Fonts/arial.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/System/Library/Fonts/Helvetica.ttc'];
  const found = candidates.find(p => existsSync(p));
  // ffmpeg filtre sözdiziminde ":" kaçırılmalı (C\:/Windows/…).
  return found ? `fontfile='${found.replace(/:/g, '\\:')}'` : null;
}

const X264_COMMON = [
  '-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
  '-g', String(GOP), '-keyint_min', String(GOP), '-sc_threshold', '0',
  '-force_key_frames', `expr:gte(t,n_forced*${SEGMENT_SECONDS})`,
];
const rate = (k, spec = '') => [`-b:v${spec}`, `${k}k`, `-maxrate:v${spec}`, `${Math.round(k * 1.1)}k`, `-bufsize:v${spec}`, `${k * 2}k`];

function makeVod() {
  const out = join(MEDIA_DIR, 'vod');
  if (!force && existsSync(join(out, 'master.m3u8'))) {
    console.log('[make-hls] VOD zaten var (yeniden üretmek için --force)');
    return;
  }
  rmSync(out, {recursive: true, force: true});
  mkdirSync(out, {recursive: true});
  const font = fontArg();
  // testsrc2 kendi içinde hareketli; üstüne yatay kayan beyaz kutu + zaman sayacı.
  const mark = [
    `drawbox=x='mod(t*480\\,1800)':y=860:w=120:h=120:color=white@0.9:t=fill`,
    font ? `drawtext=${font}:text='BENCH VOD %{pts\\:hms}':x=40:y=40:fontsize=56:fontcolor=white:box=1:boxcolor=black@0.6` : null,
  ].filter(Boolean).join(',');
  const filter =
    `[0:v]${mark},split=3[a][b][c];` +
    `[a]scale=1920:1080[v0];[b]scale=1280:720[v1];[c]scale=854:480[v2]`;
  ffmpeg([
    '-f', 'lavfi', '-i', `testsrc2=size=1920x1080:rate=${FPS}:duration=${VOD_SECONDS}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${VOD_SECONDS}`,
    '-filter_complex', filter,
    '-map', '[v0]', '-map', '1:a', '-map', '[v1]', '-map', '1:a', '-map', '[v2]', '-map', '1:a',
    ...X264_COMMON,
    ...rate(5000, ':0'), ...rate(2800, ':1'), ...rate(1200, ':2'),
    '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
    '-f', 'hls', '-hls_time', String(SEGMENT_SECONDS), '-hls_playlist_type', 'vod',
    '-hls_segment_filename', join(out, '%v', 'seg%03d.ts').replace(/\\/g, '/'),
    '-master_pl_name', 'master.m3u8',
    '-var_stream_map', 'v:0,a:0,name:1080p v:1,a:1,name:720p v:2,a:2,name:480p',
    join(out, '%v', 'index.m3u8').replace(/\\/g, '/'),
  ], `VOD ${VOD_SECONDS} sn × 3 kalite`);
}

const CHANNEL_LOOKS = [
  {hue: 0, label: 'KANAL 1', box: 'red'},
  {hue: 120, label: 'KANAL 2', box: 'lime'},
  {hue: 240, label: 'KANAL 3', box: 'blue'},
];

function makeChannel(n) {
  const out = join(MEDIA_DIR, 'live', String(n));
  if (!force && existsSync(join(out, 'loop.m3u8'))) {
    console.log(`[make-hls] kanal ${n} zaten var`);
    return;
  }
  rmSync(out, {recursive: true, force: true});
  mkdirSync(out, {recursive: true});
  const look = CHANNEL_LOOKS[n - 1];
  const seconds = LIVE_LOOP_SEGMENTS * SEGMENT_SECONDS;
  const font = fontArg();
  const vf = [
    `hue=h=${look.hue}`,
    `drawbox=x='mod(t*480\\,1100)':y=560:w=100:h=100:color=${look.box}@1:t=fill`,
    font ? `drawtext=${font}:text='${look.label} %{pts\\:hms}':x=30:y=30:fontsize=48:fontcolor=white:box=1:boxcolor=black@0.6` : null,
  ].filter(Boolean).join(',');
  ffmpeg([
    '-f', 'lavfi', '-i', `testsrc2=size=1280x720:rate=${FPS}:duration=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=${300 + n * 110}:sample_rate=48000:duration=${seconds}`,
    '-vf', vf,
    ...X264_COMMON, ...rate(2500),
    '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
    // hls muxer parçaları anahtar karelerden tam 4 sn'de keser; loop.m3u8 süreleri serve.mjs'e verir.
    '-f', 'hls', '-hls_time', String(SEGMENT_SECONDS), '-hls_playlist_type', 'vod',
    '-hls_segment_filename', join(out, 'seg%03d.ts').replace(/\\/g, '/'),
    join(out, 'loop.m3u8').replace(/\\/g, '/'),
  ], `canlı kanal ${n} (${seconds} sn döngü)`);
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/bench/make-hls.mjs')) {
  mkdirSync(MEDIA_DIR, {recursive: true});
  makeVod();
  for (let n = 1; n <= CHANNEL_COUNT; n++) makeChannel(n);
  writeFileSync(join(MEDIA_DIR, 'info.json'), JSON.stringify({
    vodSeconds: VOD_SECONDS, segmentSeconds: SEGMENT_SECONDS, liveLoopSegments: LIVE_LOOP_SEGMENTS, channels: CHANNEL_COUNT,
    variants: {'1080p': 5000, '720p': 2800, '480p': 1200}, liveKbps: 2500,
  }, null, 2));
  console.log(`[make-hls] hazır: ${MEDIA_DIR}`);
}
