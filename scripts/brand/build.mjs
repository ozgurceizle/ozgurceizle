// Özgürce İzle marka paketi üreticisi.
//
// Tek kaynaktan (brand/source) bütün logo, ikon, TV, sosyal medya ve açılış
// (splash) dosyalarını üretir ve uygulamadaki yerlerine kopyalar.
//
//   node scripts/brand/build.mjs
//
// Kaynaklar:
//   brand/source/mark-path.txt  Logo işaretinin SVG path'i (çizim alanı merkezi 0,0)
//   brand/source/text.json      Host Grotesk harf path'leri (scripts/brand/extract-text.py üretir)
// GIF/MP4 için PATH'te ffmpeg olmalı; yoksa o adım atlanır.

import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {Resvg} from '@resvg/resvg-js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const BRAND = path.join(ROOT, 'brand');
const MARK_D = fs.readFileSync(path.join(BRAND, 'source/mark-path.txt'), 'utf8').trim();
const TEXT = JSON.parse(fs.readFileSync(path.join(BRAND, 'source/text.json'), 'utf8'));

// ---------------------------------------------------------------- renkler
// Bilet: yeşil-siyah marka. Anahtar adları üreticinin geri kalanı için korunur.
export const COLORS = {
  violet: '#246238', // Orman
  blue: '#A3F635', // Bilet yeşili
  cyan: '#D0FF80', // Açık yeşil
  night: '#000000', // Siyah: koyu zemin
  snow: '#F5F5F5', // Kar: koyu zeminde yazı
  mist: '#9A9A9A', // Sis: ikincil yazı
};
const C = COLORS;

// İşaretin kendi koordinatlarındaki sınır kutusu ve merkezi.
const MB = {x: 200, y: 320, w: 960, h: 660};
const MC = {x: MB.x + MB.w / 2, y: MB.y + MB.h / 2};

const n = v => +v.toFixed(2);

function gradient(id) {
  return `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="290" y1="1090" x2="1100" y2="210">` +
    `<stop offset="0" stop-color="${C.violet}"/><stop offset="0.36" stop-color="${C.blue}"/>` +
    `<stop offset="1" stop-color="${C.cyan}"/></linearGradient>`;
}

/** İşaretin kendisi, işaret koordinatlarında. fill: 'grad' ya da renk. */
function markPath(fill, gid = 'oi-g', attrs = '') {
  // Gözler arka plan renginden bağımsız, saydam kesikler.
  const f = fill === 'grad' ? C.blue : fill;
  return `<g${attrs} transform="translate(${MC.x} ${MC.y}) rotate(-10)"><path fill="${f}" fill-rule="evenodd" d="${MARK_D} ${eyePath(-104)} ${eyePath(104)}"/></g>`;
}

function eyePath(cx) {
  const dx = 38, dy = 84, r = 54;
  const x = n(r * dy / Math.hypot(dx, dy));
  const y = n(r * dx / Math.hypot(dx, dy));
  return `M${cx+dx-x} ${-dy-y}a${r} ${r} 0 0 1 ${2*x} ${2*y}l${-2*dx} ${2*dy}a${r} ${r} 0 0 1 ${-2*x} ${-2*y}Z`;
}

/** Bir yazıyı (text.json anahtarı) taban çizgisi (x, y) olacak şekilde, büyük harf yüksekliği cap birimle çizer. */
function textGroup(key, {x, y, cap, fill, perGlyph}) {
  const t = TEXT[key];
  const k = cap / t.capHeight;
  const glyphs = t.glyphs.map((g, i) => (perGlyph ? perGlyph(g, i) : `<path d="${g.d}"/>`)).join('');
  return {svg: `<g transform="translate(${n(x)} ${n(y)}) scale(${n(k * 1e4) / 1e4})" fill="${fill}">${glyphs}</g>`, width: t.width * k, k};
}

// ---------------------------------------------------------- kilitler (lockup)
// Yatay kilit, işaret koordinatlarında: işaret solda, yazı sağda.
const H = (() => {
  const cap = 0.4 * MB.h;
  const k = cap / TEXT.wordmark.capHeight;
  const gap = 170;
  const x = MB.x + MB.w + gap;
  const baseline = MC.y + cap / 2;
  const width = TEXT.wordmark.width * k;
  return {cap, k, x, baseline, box: {x: MB.x, y: MB.y, w: x + width - MB.x, h: MB.h}};
})();

// Dikey kilit: işaret üstte, yazı altta ortalı.
const V = (() => {
  const k = (MB.w * 2.0) / TEXT.wordmark.width;
  const cap = TEXT.wordmark.capHeight * k;
  const width = TEXT.wordmark.width * k;
  const baseline = MB.y + MB.h + 190 + cap;
  const bottom = baseline - TEXT.wordmark.descender * k;
  const left = Math.min(MB.x, MC.x - width / 2);
  return {cap, k, x: MC.x - width / 2, baseline, box: {x: left, y: MB.y, w: Math.max(MB.w, width), h: bottom - MB.y}};
})();

function lockupInner(kind, textFill, markFill, gid) {
  const L = kind === 'h' ? H : V;
  const t = textGroup('wordmark', {x: L.x, y: L.baseline, cap: L.cap, fill: textFill});
  return markPath(markFill, gid) + t.svg;
}

/** İçeriği (kendi kutusu src) hedef kutuya ortalayarak sığdırır. */
function fit(inner, src, dst) {
  const s = Math.min(dst.w / src.w, dst.h / src.h);
  const tx = dst.x + (dst.w - src.w * s) / 2 - src.x * s;
  const ty = dst.y + (dst.h - src.h * s) / 2 - src.y * s;
  return `<g transform="translate(${n(tx)} ${n(ty)}) scale(${n(s * 1e5) / 1e5})">${inner}</g>`;
}

function svgDoc(w, h, body, defs = '', title = 'Özgürce İzle') {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${title}">` +
    `<title>${title}</title>${defs ? `<defs>${defs}</defs>` : ''}${body}</svg>\n`;
}

/** Koyu zemin: hafif mor/camgöbeği ışıklı gece rengi. */
function nightBg(w, h, id = 'bg') {
  const defs = `<radialGradient id="${id}-a" cx="0.12" cy="1" r="0.75"><stop offset="0" stop-color="${C.violet}" stop-opacity="0.32"/><stop offset="1" stop-color="${C.violet}" stop-opacity="0"/></radialGradient>` +
    `<radialGradient id="${id}-b" cx="0.92" cy="0" r="0.6"><stop offset="0" stop-color="${C.cyan}" stop-opacity="0.16"/><stop offset="1" stop-color="${C.cyan}" stop-opacity="0"/></radialGradient>`;
  const body = `<rect width="${w}" height="${h}" fill="${C.night}"/><rect width="${w}" height="${h}" fill="url(#${id}-a)"/><rect width="${w}" height="${h}" fill="url(#${id}-b)"/>`;
  return {defs, body};
}

// ---------------------------------------------------------------- dosya yazma
const written = [];
function write(rel, data) {
  const file = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, data);
  written.push(rel);
}
function png(svg, width) {
  return new Resvg(svg, {fitTo: {mode: 'width', value: width}}).render().asPng();
}
function svgAndPng(rel, svg, widths) {
  write(`${rel}.svg`, svg);
  for (const w of widths) write(`${rel}${widths.length > 1 ? `-${w}` : ''}.png`, png(svg, w));
}

// ------------------------------------------------------------------- logolar
function markSvg(fill, pad = 0.04) {
  const S = 1024;
  const p = S * pad;
  return svgDoc(S, S, fit(markPath(fill), MB, {x: p, y: p, w: S - 2 * p, h: S - 2 * p}), fill === 'grad' ? gradient('oi-g') : '');
}

function lockupSvg(kind, textFill, markFill = 'grad') {
  const L = kind === 'h' ? H : V;
  const pad = 0.14 * L.box.h;
  const w = Math.ceil(L.box.w + 2 * pad);
  const h = Math.ceil(L.box.h + 2 * pad);
  return svgDoc(w, h, fit(lockupInner(kind, textFill, markFill, 'oi-g'), L.box, {x: pad, y: pad, w: w - 2 * pad, h: h - 2 * pad}), markFill === 'grad' ? gradient('oi-g') : '');
}

function wordmarkSvg(fill) {
  const t = TEXT.wordmark;
  const pad = 40;
  const top = 980; // Ö ve İ noktaları dahil
  const w = Math.ceil(t.width + 2 * pad);
  const h = Math.ceil(top - t.descender + 2 * pad);
  return svgDoc(w, h, textGroup('wordmark', {x: pad, y: pad + top, cap: t.capHeight, fill}).svg);
}

svgAndPng('brand/logo/mark', markSvg('grad'), [256, 512, 1024, 2048]);
svgAndPng('brand/logo/mark-white', markSvg(C.snow), [512, 1024]);
svgAndPng('brand/logo/mark-black', markSvg(C.night), [512, 1024]);
svgAndPng('brand/logo/lockup-horizontal-on-dark', lockupSvg('h', C.snow), [1200, 2400]);
svgAndPng('brand/logo/lockup-horizontal-on-light', lockupSvg('h', C.night), [1200, 2400]);
svgAndPng('brand/logo/lockup-stacked-on-dark', lockupSvg('v', C.snow), [800, 1600]);
svgAndPng('brand/logo/lockup-stacked-on-light', lockupSvg('v', C.night), [800, 1600]);
svgAndPng('brand/logo/lockup-horizontal-white', lockupSvg('h', C.snow, C.snow), [1200]);
svgAndPng('brand/logo/lockup-horizontal-black', lockupSvg('h', C.night, C.night), [1200]);
svgAndPng('brand/logo/wordmark-white', wordmarkSvg(C.snow), [1600]);
svgAndPng('brand/logo/wordmark-black', wordmarkSvg(C.night), [1600]);

// Uygulama ve sitedeki küçük logo (favicon, kenar çubuğu).
const markSmall = markSvg('grad', 0.02);
write('web/public/logo.svg', markSmall);
write('site/public/logo.svg', markSmall);

// -------------------------------------------------------------- uygulama ikonu
/** Kare ikon: zemin 'none' | 'square' | 'round' | 'circle', işaret oranı. */
function iconSvg(S, {bg = 'none', scale = 0.86}) {
  let defs = gradient('oi-g');
  let body = '';
  if (bg !== 'none') {
    const r = bg === 'circle' ? S / 2 : bg === 'round' ? S * 0.225 : 0;
    defs += `<radialGradient id="ic-glow" cx="0.5" cy="0.42" r="0.6"><stop offset="0" stop-color="${C.blue}" stop-opacity="0.22"/><stop offset="1" stop-color="${C.blue}" stop-opacity="0"/></radialGradient>`;
    body += `<rect width="${S}" height="${S}" rx="${r}" fill="${C.night}"/><rect width="${S}" height="${S}" rx="${r}" fill="url(#ic-glow)"/>`;
  }
  const m = S * scale;
  body += fit(markPath('grad'), MB, {x: (S - m) / 2, y: (S - m) / 2, w: m, h: m});
  return svgDoc(S, S, body, defs);
}

write('brand/app-icon/icon-transparent-1024.png', png(iconSvg(1024, {scale: 0.9}), 1024));
svgAndPng('brand/app-icon/icon-dark-rounded', iconSvg(1024, {bg: 'round', scale: 0.62}), [1024]);
write('brand/app-icon/play-store-512.png', png(iconSvg(512, {bg: 'square', scale: 0.62}), 512));
write('brand/app-icon/android-adaptive-foreground-432.png', png(iconSvg(432, {scale: 0.44}), 432));

// Android başlatıcı ikonları (adaptive + eski cihazlar).
const ANDROID_RES = 'src-tauri/gen/android/app/src/main/res';
const DENSITIES = {mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4};
for (const [dir, d] of Object.entries(DENSITIES)) {
  const fg = Math.round(108 * d);
  const legacy = Math.round(48 * d);
  write(`${ANDROID_RES}/mipmap-${dir}/ic_launcher_foreground.png`, png(iconSvg(fg, {scale: 0.44}), fg));
  write(`${ANDROID_RES}/mipmap-${dir}/ic_launcher.png`, png(iconSvg(legacy, {bg: 'round', scale: 0.62}), legacy));
  write(`${ANDROID_RES}/mipmap-${dir}/ic_launcher_round.png`, png(iconSvg(legacy, {bg: 'circle', scale: 0.56}), legacy));
}
write(`${ANDROID_RES}/values/ic_launcher_background.xml`,
  `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n  <color name="ic_launcher_background">${C.night}</color>\n</resources>\n`);

// ------------------------------------------------------------------ TV
function tvBannerSvg() {
  const W = 320, Hh = 180;
  const bg = nightBg(W, Hh, 'tv');
  const body = bg.body + fit(lockupInner('h', C.snow, 'grad', 'oi-g'), H.box, {x: 30, y: 60, w: W - 60, h: 60});
  return svgDoc(W, Hh, body, bg.defs + gradient('oi-g'));
}
const tvBanner = tvBannerSvg();
write('brand/tv/tv-banner.svg', tvBanner);
write('brand/tv/tv-banner-320x180.png', png(tvBanner, 320));
write('brand/tv/tv-banner-1280x720.png', png(tvBanner, 1280));
write('src-tauri/icons/tv/banner.svg', tvBanner);
write(`${ANDROID_RES}/drawable-xhdpi/tv_banner.png`, png(tvBanner, 320));

// Android TV / Google TV ana ekran arka planı (1920×1080).
function tvBackdropSvg() {
  const W = 1920, Hh = 1080;
  const bg = nightBg(W, Hh, 'bd');
  const body = bg.body + fit(lockupInner('v', C.snow, 'grad', 'oi-g'), V.box, {x: 660, y: 330, w: 600, h: 420});
  return svgDoc(W, Hh, body, bg.defs + gradient('oi-g'));
}
write('brand/tv/tv-backdrop-1920x1080.png', png(tvBackdropSvg(), 1920));

// ------------------------------------------------------------- sosyal medya
function socialSvg(W, Hh) {
  const bg = nightBg(W, Hh, 'so');
  const lw = W * 0.62;
  const lh = lw * (H.box.h / H.box.w);
  const top = Hh * 0.4 - lh / 2;
  const lock = fit(lockupInner('h', C.snow, 'grad', 'oi-g'), H.box, {x: (W - lw) / 2, y: top, w: lw, h: lh});
  const cap = Hh * 0.04;
  const tg = TEXT.tagline;
  const tw = tg.width * (cap / tg.capHeight);
  const tag = textGroup('tagline', {x: (W - tw) / 2, y: top + lh + Hh * 0.16, cap, fill: C.mist}).svg;
  return svgDoc(W, Hh, bg.body + lock + tag, bg.defs + gradient('oi-g'));
}
write('brand/social/og-1200x630.png', png(socialSvg(1200, 630), 1200));
write('brand/social/github-social-1280x640.png', png(socialSvg(1280, 640), 1280));
write('brand/social/square-1080.png', png(iconSvg(1080, {bg: 'square', scale: 0.5}), 1080));

// ------------------------------------------------------------- renk paleti
function paletteSvg() {
  const sw = [C.violet, C.blue, C.cyan, C.night, C.snow, C.mist];
  const W = 1200, Hh = 300, w = W / sw.length;
  const strip = `<rect x="0" y="0" width="${W}" height="70" fill="url(#pal-g)"/>`;
  const boxes = sw.map((c, i) => `<rect x="${i * w}" y="70" width="${w}" height="${Hh - 70}" fill="${c}"/>`).join('');
  const defs = `<linearGradient id="pal-g"><stop offset="0" stop-color="${C.violet}"/><stop offset="0.36" stop-color="${C.blue}"/><stop offset="1" stop-color="${C.cyan}"/></linearGradient>`;
  return svgDoc(W, Hh, strip + boxes, defs, 'Özgürce İzle renkleri');
}
svgAndPng('brand/palette', paletteSvg(), [1200]);

// Aynı geometriden açılış, yükleme döngüsü ve ayrı PNG katmanları.
const eyeXs = [-104, 104];
const eye = (i, fill = C.night, scale = 1, shift = 0) =>
  `<g transform="translate(${eyeXs[i]} ${shift})"><g class="eye eye-${i}" transform="scale(1 ${scale})"><path fill="${fill}" d="${eyePath(0)}"/></g></g>`;
const paper = `<path fill="${C.blue}" d="${MARK_D}"/>`;
const ticket = (parts, angle = -10) => `<g transform="rotate(${angle})">${parts}</g>`;
const square = parts => svgDoc(1024, 1024, `<g transform="translate(512 512)">${parts}</g>`);
for (const [name,part] of [['body',paper],['left',eye(0)],['right',eye(1)]]) {
  svgAndPng('brand/logo/parts/' + name, square(ticket(part)), [1024]);
}

// Bilet havada dönüp yere oturur. İki göz sırayla açılır, sonra sağ göz kırpılır.
// Aynı anahtar kareler SVG, GIF ve MP4'te kullanılır. Son çıkış yalnız döngü içindir.
export const SPLASH_DONE_MS = 1600;
const cycleMs = 2400;
// Zaman, merkez yüksekliği, dönüş, yatay ve dikey ölçek.
const bounce = [
  [0, 200, -42, .001, .001], [270, -100, 6, .94, 1.04],
  [470, 54, -6, 1.1, .82], [650, -22, -14, .97, 1.05],
  [820, 0, -10, 1, 1], [980, 0, -10, 1, 1],
  [1140, 28, -14, 1.05, .91], [1320, -62, -3, .97, 1.04],
  [1490, 17, -11, 1.02, .96], [1600, 0, -10, 1, 1],
  [2020, 0, -10, 1, 1], [2180, -36, -15, 1.03, 1.03],
  [2400, 200, -42, .001, .001],
];
const gaze = i => [
  [0, .001], [320 + i * 110, .001], [490 + i * 110, 1.12], [670 + i * 110, 1],
  [1030, 1], [1120, i ? .12 : .92], [1180, i ? .12 : .92], [1320, 1], [1600, 1],
];
function sample(keys, ms) {
  const k = keys.findIndex(([time]) => time > ms);
  if (k < 0) return keys.at(-1).slice(1);
  const [from, ...values] = keys[Math.max(k-1, 0)];
  const [to, ...end] = keys[k];
  const t = (ms-from) / (to-from || 1);
  const eased = t*t*(3-2*t);
  return values.map((v,i) => v + (end[i]-v)*eased);
}
function pose(ms) {
  const [y, angle, sx, sy] = sample(bounce,ms);
  return `<g transform="translate(0 ${y}) rotate(${angle}) scale(${sx} ${sy})">${paper}` +
    eyeXs.map((_,i) => eye(i,C.night,sample(gaze(i),ms)[0])).join('') + '</g>';
}
function splashFrame(ms, w, h) {
  const scale = Math.min(w,h) * .52 / 1024;
  return svgDoc(w,h,`<rect width="${w}" height="${h}" fill="${C.night}"/><g transform="translate(${w/2} ${h/2}) scale(${scale})">${pose(ms)}</g>`);
}

function splashHtml() {
  const frames = (keys, transform) => keys.filter(([ms]) => ms <= SPLASH_DONE_MS)
    .map(([ms,...v]) => `${100*ms/SPLASH_DONE_MS}%{transform:${transform(...v)}}`).join('');
  const body = frames(bounce, (y,r,x,h) => `translateY(${y}px) rotate(${r}deg) scale(${x},${h})`);
  const eyes = eyeXs.map((_,i) => `@keyframes ticket-eye-${i}{${frames(gaze(i), h => `scaleY(${h})`)}}`).join('\n');
  const css = `
      #boot-splash{position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483000;margin:0;display:grid;place-items:center;background:${C.night};transition:opacity .3s ease,visibility .3s}
      #boot-splash.is-done{opacity:0;visibility:hidden;pointer-events:none}
      #boot-splash:not(.is-done)~#root{visibility:hidden}
      #boot-splash svg{width:31vmin;min-width:7rem;max-width:18rem;height:auto;overflow:visible}
      #boot-splash .ticket{transform:rotate(-10deg)}
      @media (prefers-reduced-motion:no-preference){
        #boot-splash .ticket{animation:ticket-in ${SPLASH_DONE_MS}ms ease-in-out both}
        #boot-splash .eye{animation:ticket-eye-0 ${SPLASH_DONE_MS}ms ease-in-out both}
        #boot-splash .eye-1{animation-name:ticket-eye-1}
        #boot-splash .idle{animation:ticket-idle 1.8s ${SPLASH_DONE_MS}ms ease-in-out infinite}
      }
      @keyframes ticket-in{${body}}
      ${eyes}
      @keyframes ticket-idle{50%{transform:translateY(-24px) rotate(4deg)}}`;
  const svg = `<svg viewBox="0 0 1024 1024" aria-hidden="true"><g transform="translate(512 512)"><g class="idle"><g class="ticket">${paper}${eye(0)}${eye(1)}</g></g></g></svg>`;
  return `<!-- splash:start (scripts/brand/build.mjs üretir, elle düzenleme) -->
    <style>${css}
    </style>
  <!-- splash:end -->\n@@BODY@@<figure id="boot-splash" role="status" aria-label="Özgürce İzle açılıyor">${svg}</figure>`;
}

function injectSplash() {
  const file = path.join(ROOT, 'web/index.html');
  let html = fs.readFileSync(file, 'utf8');
  const [head, figure] = splashHtml().split('\n@@BODY@@');
  const headRe = /\s*<!-- splash:start[\s\S]*?<!-- splash:end -->/;
  const bodyRe = /\s*<figure id="boot-splash"[\s\S]*?<\/figure>/;
  html = headRe.test(html) ? html.replace(headRe, `\n    ${head}`) : html.replace('</head>', `    ${head}\n  </head>`);
  html = bodyRe.test(html) ? html.replace(bodyRe, `\n    ${figure}`) : html.replace('<div id="root"></div>', `${figure}\n    <div id="root"></div>`);
  fs.writeFileSync(file, html);
  written.push('web/index.html (splash)');
}
injectSplash();

// Küçük ekranlarda da aynı ritim: gözler sırayla kırpılır.
function loaderFrame(phase) {
  const blink = i => n(1 - .9 * Math.max(0, 1 - Math.abs(phase - .38 - .10 * i) / .12));
  return square(ticket(paper + eye(0,C.night,blink(0)) + eye(1,C.night,blink(1)), -10 + 5 * Math.sin(phase * 2 * Math.PI)));
}
const loadSvg = square(`<style>
@media (prefers-reduced-motion:no-preference){
 .tilt{animation:tilt 1.2s ease-in-out infinite}
 .eye{animation:blink 1.2s ease-in-out infinite}
 .eye-1{animation-delay:.12s}
 @keyframes tilt{0%,100%{transform:rotate(-10deg)}25%{transform:rotate(-5deg)}75%{transform:rotate(-15deg)}}
 @keyframes blink{0%,26%,50%,100%{transform:scaleY(1)}38%{transform:scaleY(.1)}}
}</style><g class="tilt" transform="rotate(-10)">${paper}${eye(0)}${eye(1)}</g>`);
write('web/public/ticket-loading.svg', loadSvg);
write('brand/splash/ticket-loading.svg', loadSvg);
const loaderCount = 24;
const framesXml = Array.from({length: loaderCount}, (_, i) => {
  const name = 'ticket_load_' + i;
  write(`${ANDROID_RES}/drawable-nodpi/${name}.png`, png(loaderFrame(i / loaderCount), 112));
  return `  <item android:drawable="@drawable/${name}" android:duration="50"/>`;
});
write(`${ANDROID_RES}/drawable/ticket_loading.xml`, `<animation-list xmlns:android="http://schemas.android.com/apk/res/android" android:oneshot="false">
${framesXml.join('\n')}
</animation-list>
`);

function renderSplashVideo() {
  const ff = spawnSync('ffmpeg', ['-version'], {stdio: 'ignore'});
  if (ff.status !== 0) {
    console.warn('ffmpeg bulunamadı: splash GIF/MP4 atlandı.');
    return;
  }
  const FPS = 30;
  const total = cycleMs;
  const tmp = fs.mkdtempSync(path.join(ROOT, 'brand/.frames-'));
  try {
    const frames = Math.ceil((total / 1000) * FPS);
    for (const [W, Hh, tag] of [[800, 400, 'gif'], [1920, 1080, 'mp4']]) {
      for (let f = 0; f < frames; f++) {
        fs.writeFileSync(path.join(tmp, `${tag}-${String(f).padStart(4, '0')}.png`), png(splashFrame((f * 1000) / FPS, W, Hh), W));
      }
    }
    fs.mkdirSync(path.join(BRAND, 'splash'), {recursive: true});
    const gif = path.join(BRAND, 'splash/splash-800x400.gif');
    const mp4 = path.join(BRAND, 'splash/splash-1920x1080.mp4');
    const run = args => {
      const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], {stdio: 'inherit'});
      if (r.status !== 0) throw new Error(`ffmpeg hata verdi: ${args.join(' ')}`);
    };
    for (let f=0; f<cycleMs/40; f++) {
      fs.writeFileSync(path.join(tmp, `icon-${f}.png`), png(square(pose(f*40)), 512));
    }
    run(['-framerate','25','-i',path.join(tmp,'icon-%d.png'),'-vf',
      'split[a][b];[a]palettegen=reserve_transparent=1[p];[b][p]paletteuse=alpha_threshold=128:dither=none',
      '-loop','0',path.join(BRAND,'splash/ticket.gif')]);
    for (let f=0; f<loaderCount; f++) {
      fs.writeFileSync(path.join(tmp, `load-${f}.png`), png(loaderFrame(f/loaderCount), 256));
    }
    run(['-framerate','20','-i',path.join(tmp,'load-%d.png'),'-vf',
      'split[a][b];[a]palettegen=reserve_transparent=1[p];[b][p]paletteuse=alpha_threshold=128:dither=none',
      '-loop','0',path.join(BRAND,'splash/ticket-loading.gif')]);
    run(['-framerate', String(FPS), '-i', path.join(tmp, 'gif-%04d.png'),
      '-vf', 'fps=25,split[a][b];[a]palettegen=max_colors=128:stats_mode=full[p];[b][p]paletteuse=dither=sierra2_4a', '-loop', '0', gif]);
    run(['-framerate', String(FPS), '-i', path.join(tmp, 'mp4-%04d.png'),
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-movflags', '+faststart', mp4]);
    written.push('brand/splash/splash-800x400.gif', 'brand/splash/splash-1920x1080.mp4');
    // Son kare (afiş / önizleme için)
    write('brand/splash/splash-final-1920x1080.png', png(splashFrame(SPLASH_DONE_MS, 1920, 1080), 1920));
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
}
renderSplashVideo();

console.log(`${written.length} dosya yazıldı:`);
for (const f of written) console.log('  ' + f);
