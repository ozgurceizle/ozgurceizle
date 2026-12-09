// Özgürce İzle marka paketi üreticisi.
//
// Tek kaynaktan (brand/source) bütün logo, ikon, TV, sosyal medya ve açılış
// (splash) dosyalarını üretir ve uygulamadaki yerlerine kopyalar.
//
//   node scripts/brand/build.mjs
//
// Kaynaklar:
//   brand/source/mark-path.txt  Logo işaretinin SVG path'i (çizim alanı 1254×1254)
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
// v2: kırmızı-siyah marka. Anahtar adları üreticinin geri kalanı için korunur.
export const COLORS = {
  violet: '#7A0008', // Koyu kırmızı (Bordo): gradyanın başı
  blue: '#E50914', // Kırmızı: ana marka rengi
  cyan: '#FF3B44', // Açık kırmızı (Kor): kanat ucu
  night: '#000000', // Siyah: koyu zemin
  snow: '#F5F5F5', // Kar: koyu zeminde yazı
  mist: '#9A9A9A', // Sis: ikincil yazı
};
const C = COLORS;

// İşaretin kendi koordinatlarındaki sınır kutusu ve merkezi.
const MB = {x: 266, y: 208, w: 838, h: 884};
const MC = {x: MB.x + MB.w / 2, y: MB.y + MB.h / 2};

const n = v => +v.toFixed(2);

function gradient(id) {
  return `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="290" y1="1090" x2="1100" y2="210">` +
    `<stop offset="0" stop-color="${C.violet}"/><stop offset="0.36" stop-color="${C.blue}"/>` +
    `<stop offset="1" stop-color="${C.cyan}"/></linearGradient>`;
}

/** İşaretin kendisi, işaret koordinatlarında. fill: 'grad' ya da renk. */
function markPath(fill, gid = 'oi-g', attrs = '') {
  const f = fill === 'grad' ? `url(#${gid})` : fill;
  return `<path${attrs} fill="${f}" fill-rule="evenodd" d="${MARK_D}"/>`;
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
  const baseline = 877;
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

// ------------------------------------------------------------ açılış (splash)
// Zaman çizelgesi (ms). index.html'deki CSS ve GIF aynı değerleri kullanır.
const T = {popAt: 200, popDur: 550, moveAt: 1050, moveDur: 700, lettersAt: 1480, letterStep: 45, letterDur: 450, barAt: 2700};
const SPLASH_GLYPHS = TEXT.wordmark.glyphs.length;
export const SPLASH_DONE_MS = T.lettersAt + (SPLASH_GLYPHS - 1) * T.letterStep + T.letterDur; // ≈2.4 sn
const RISE = 1000; // harflerin alttan yükselme mesafesi (yazı birimi)
const START_SCALE = 1.45;
// Splash görünümü: yatay kilidin etrafında boşluk; işaret önce kilidin ortasında büyük durur.
const SV = {x: H.box.x - 220, y: H.box.y - 340, w: H.box.w + 440, h: H.box.h + 680};
const LCX = H.box.x + H.box.w / 2;
const START_DX = LCX - MC.x;
const BAR = {w: 640, h: 12, y: MB.y + MB.h + 190};

function splashSvgInner({markTransform = '', markStyle = '', letter, barStyle = '', isCss}) {
  const t = TEXT.wordmark;
  const textGlyphs = textGroup('wordmark', {
    x: H.x, y: H.baseline, cap: H.cap, fill: C.snow,
    perGlyph: (g, i) => letter(g, i),
  }).svg;
  const clip = `<clipPath id="bs-clip"><rect x="${n(H.x - 40)}" y="${n(H.baseline - 1100 * H.k)}" width="${n(t.width * H.k + 80)}" height="${n((1100 - t.descender) * H.k)}"/></clipPath>`;
  const bar = `<g class="bs-bar"${barStyle}><rect x="${n(LCX - BAR.w / 2)}" y="${BAR.y}" width="${BAR.w}" height="${BAR.h}" rx="${BAR.h / 2}" fill="${C.snow}" fill-opacity="0.08"/>` +
    `<g clip-path="url(#bs-bar-clip)"><rect class="bs-bar-run" x="${n(LCX - BAR.w / 2)}" y="${BAR.y}" width="${BAR.w * 0.35}" height="${BAR.h}" rx="${BAR.h / 2}" fill="url(#bs-bar-g)"/></g></g>`;
  const barDefs = `<clipPath id="bs-bar-clip"><rect x="${n(LCX - BAR.w / 2)}" y="${BAR.y}" width="${BAR.w}" height="${BAR.h}" rx="${BAR.h / 2}"/></clipPath>` +
    `<linearGradient id="bs-bar-g"><stop offset="0" stop-color="${C.violet}"/><stop offset="0.5" stop-color="${C.blue}"/><stop offset="1" stop-color="${C.cyan}"/></linearGradient>`;
  return {
    defs: gradient('bs-g') + clip + (isCss ? barDefs : ''),
    body: `<g class="bs-mark"${markTransform ? ` transform="${markTransform}"` : ''}${markStyle}>${markPath('grad', 'bs-g')}</g>` +
      `<g clip-path="url(#bs-clip)">${textGlyphs}</g>` + (isCss ? bar : ''),
  };
}

// -- uygulama içi (index.html): CSS animasyonlu satır içi SVG
function splashHtml() {
  const {defs, body} = splashSvgInner({
    isCss: true,
    letter: (g, i) => `<path class="bs-l" style="--i:${i}" d="${g.d}"/>`,
  });
  const svg = `<svg viewBox="${n(SV.x)} ${n(SV.y)} ${n(SV.w)} ${n(SV.h)}" aria-hidden="true"><defs>${defs}</defs>${body}</svg>`;
  const ms = v => `${v}ms`;
  const css = `
      #boot-splash{position:fixed;inset:0;z-index:2147483000;margin:0;display:grid;place-items:center;background:${C.night};transition:opacity .45s ease,visibility .45s}
      #boot-splash.is-done{opacity:0;visibility:hidden;pointer-events:none}
      /* Arkadaki uygulama açılış bitene kadar gizli: Astryx'in top layer'da (popover) çizdiği
         kaydırma okları gibi öğeler hiçbir z-index ile örtülemez. */
      #boot-splash:not(.is-done)~#root{visibility:hidden}
      #boot-splash svg{width:min(78vw,150vh,780px);height:auto;overflow:visible}
      #boot-splash .bs-mark{transform-box:view-box;transform-origin:${MC.x}px ${MC.y}px;animation:bs-fade 250ms linear ${ms(T.popAt)} both,bs-pop ${ms(T.popDur)} cubic-bezier(.34,1.56,.64,1) ${ms(T.popAt)} both,bs-move ${ms(T.moveDur)} cubic-bezier(.65,0,.35,1) ${ms(T.moveAt)} forwards}
      #boot-splash .bs-l{animation:bs-rise ${ms(T.letterDur)} cubic-bezier(.22,1,.36,1) calc(${ms(T.lettersAt)} + var(--i) * ${ms(T.letterStep)}) both}
      #boot-splash .bs-bar{opacity:0;animation:bs-fade 400ms ease ${ms(T.barAt)} forwards}
      #boot-splash .bs-bar-run{animation:bs-run 1.4s cubic-bezier(.45,0,.55,1) ${ms(T.barAt)} infinite}
      @keyframes bs-fade{from{opacity:0}to{opacity:1}}
      @keyframes bs-pop{from{transform:translate(${n(START_DX)}px,0) scale(.35)}to{transform:translate(${n(START_DX)}px,0) scale(${START_SCALE})}}
      @keyframes bs-move{from{transform:translate(${n(START_DX)}px,0) scale(${START_SCALE})}to{transform:none}}
      @keyframes bs-rise{from{transform:translateY(${RISE}px);opacity:0}to{transform:none;opacity:1}}
      @keyframes bs-run{from{transform:translateX(-${BAR.w * 0.35}px)}to{transform:translateX(${BAR.w}px)}}
      @media (prefers-reduced-motion:reduce){#boot-splash .bs-mark,#boot-splash .bs-l{animation:none}#boot-splash .bs-bar{opacity:1;animation:none}#boot-splash .bs-bar-run{animation:none}}`;
  return `<!-- splash:start (scripts/brand/build.mjs üretir, elle düzenleme) -->
    <style>${css}
    </style>
  <!-- splash:end -->` + `\n@@BODY@@<figure id="boot-splash" role="status" aria-label="Özgürce İzle açılıyor">${svg}</figure>`;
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

// -- GIF / MP4: aynı zaman çizelgesi, kare kare
const clamp = v => Math.min(1, Math.max(0, v));
const lerp = (a, b, t) => a + (b - a) * t;
const outBack = t => {
  const c1 = 1.70158, c3 = c1 + 1;
  return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
};
const inOutCubic = t => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const outQuint = t => 1 - (1 - t) ** 5;

function splashFrame(ms, W, Hh) {
  let s = 0, dx = START_DX, op = 0;
  if (ms >= T.popAt) {
    const p = clamp((ms - T.popAt) / T.popDur);
    s = lerp(0.35, START_SCALE, outBack(p));
    op = clamp((ms - T.popAt) / 250);
  }
  if (ms >= T.moveAt) {
    const q = inOutCubic(clamp((ms - T.moveAt) / T.moveDur));
    s = lerp(START_SCALE, 1, q);
    dx = lerp(START_DX, 0, q);
  }
  const markTransform = `translate(${n(dx + MC.x)} ${MC.y}) scale(${n(s * 1e4) / 1e4}) translate(${-MC.x} ${-MC.y})`;
  const {defs, body} = splashSvgInner({
    markTransform,
    markStyle: ` opacity="${n(op)}"`,
    letter: (g, i) => {
      const r = clamp((ms - (T.lettersAt + i * T.letterStep)) / T.letterDur);
      if (r <= 0) return '';
      const e = outQuint(r);
      return `<path transform="translate(0 ${n((1 - e) * RISE)})" opacity="${n(Math.min(1, e * 1.4))}" d="${g.d}"/>`;
    },
  });
  // Kadraj: splash görünümünü W×H içine ortala.
  const view = {x: SV.x, y: SV.y + 120, w: SV.w, h: SV.h - 240};
  const scale = Math.min(W / view.w, Hh / view.h) * 0.92;
  const tx = (W - view.w * scale) / 2 - view.x * scale;
  const ty = (Hh - view.h * scale) / 2 - view.y * scale;
  return svgDoc(W, Hh, `<rect width="${W}" height="${Hh}" fill="${C.night}"/><g transform="translate(${n(tx)} ${n(ty)}) scale(${n(scale * 1e5) / 1e5})">${body}</g>`, defs);
}

function renderSplashVideo() {
  const ff = spawnSync('ffmpeg', ['-version'], {stdio: 'ignore'});
  if (ff.status !== 0) {
    console.warn('ffmpeg bulunamadı: splash GIF/MP4 atlandı.');
    return;
  }
  const FPS = 30;
  const HOLD = 1500;
  const total = SPLASH_DONE_MS + HOLD;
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
    run(['-framerate', String(FPS), '-i', path.join(tmp, 'gif-%04d.png'),
      '-vf', 'fps=25,split[a][b];[a]palettegen=max_colors=128:stats_mode=full[p];[b][p]paletteuse=dither=sierra2_4a', '-loop', '0', gif]);
    run(['-framerate', String(FPS), '-i', path.join(tmp, 'mp4-%04d.png'),
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-movflags', '+faststart', mp4]);
    written.push('brand/splash/splash-800x400.gif', 'brand/splash/splash-1920x1080.mp4');
    // Son kare (afiş / önizleme için)
    write('brand/splash/splash-final-1920x1080.png', png(splashFrame(total, 1920, 1080), 1920));
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
}
renderSplashVideo();

console.log(`${written.length} dosya yazıldı:`);
for (const f of written) console.log('  ' + f);
