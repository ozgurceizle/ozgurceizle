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
// v2 "sinematik ışık": siyah zeminde işaretin arkasında kırmızı bir ışık parlar,
// işaret ortada belirip hafifçe yaklaşır, üstünden çapraz bir parıltı geçer;
// altında yazı harfleri dışarıdan merkeze toplanarak belirir, en altta ince
// kırmızı çizgi ortadan açılıp nabız gibi atar (yükleniyor).
// Zaman çizelgesi (ms). index.html'deki CSS ve GIF aynı değerleri kullanır.
const T = {
  markAt: 150, markDur: 750,
  glowAt: 100, glowDur: 1300,
  shineAt: 700, shineDur: 700,
  wordAt: 950, wordStep: 28, wordDur: 650,
  lineAt: 1650, lineDur: 450,
};
const SPLASH_GLYPHS = TEXT.wordmark.glyphs.length;
const WORD_CENTER = (SPLASH_GLYPHS - 1) / 2;
/** Harfin gecikme sırası: ortadakiler önce, kenarlar sonra. */
const glyphOrder = i => Math.round(Math.abs(i - WORD_CENTER));
const MAX_ORDER = glyphOrder(0);
export const SPLASH_DONE_MS = T.wordAt + MAX_ORDER * T.wordStep + T.wordDur; // ≈1.75 sn
const SPREAD = 0.55; // harflerin başlangıçta merkezden uzaklığı (son konuma oranla)
const MARK_FROM = 0.84; // işaretin başlangıç ölçeği
const MARK_TO = 1;
const GLOW_R = MB.w * 0.95;
const LINE = {w: 520, h: 8};
LINE.y = V.baseline - TEXT.wordmark.descender * V.k + 150;
// Splash görünümü: dikey kilidin (işaret üstte, yazı altta) etrafında boşluk.
const SV = (() => {
  const padX = 260, padTop = 300, bottom = LINE.y + LINE.h + 260;
  return {x: V.box.x - padX, y: V.box.y - padTop, w: V.box.w + 2 * padX, h: bottom - (V.box.y - padTop)};
})();
const WORD_MID = TEXT.wordmark.width / 2;
/** Bir harfin başlangıçtaki yatay kayması (yazı birimi). */
const glyphShift = g => (g.x + g.adv / 2 - WORD_MID) * SPREAD;
/** Parıltının çapraz geçiş mesafesi (işaretin solundan sağına). */
const SHINE_TRAVEL = MB.w + 1040;

function splashSvgInner({mark, glow, shine, letter, line, isCss}) {
  const textGlyphs = textGroup('wordmark', {
    x: V.x, y: V.baseline, cap: V.cap, fill: C.snow,
    perGlyph: (g, i) => letter(g, i),
  }).svg;
  const defs = gradient('bs-g') +
    `<radialGradient id="bs-glow"><stop offset="0" stop-color="${C.blue}" stop-opacity="0.75"/>` +
    `<stop offset="0.45" stop-color="${C.violet}" stop-opacity="0.35"/><stop offset="1" stop-color="${C.violet}" stop-opacity="0"/></radialGradient>` +
    `<linearGradient id="bs-shine" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/>` +
    `<stop offset="0.5" stop-color="#fff" stop-opacity="0.7"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>` +
    `<clipPath id="bs-mclip"><path clip-rule="evenodd" d="${MARK_D}"/></clipPath>`;
  const shineBand = `<g transform="rotate(20 ${MC.x} ${MC.y})"><rect class="bs-shine" x="${MB.x - 520}" y="${MB.y - 400}" width="260" height="${MB.h + 800}" fill="url(#bs-shine)"${shine ? ` transform="translate(${n(shine * SHINE_TRAVEL)} 0)"` : ''}/></g>`;
  const body =
    `<circle class="bs-glow" cx="${MC.x}" cy="${MC.y}" r="${n(GLOW_R)}" fill="url(#bs-glow)"${glow}/>` +
    `<g class="bs-mark"${mark}>${markPath('grad', 'bs-g')}` +
    `<g clip-path="url(#bs-mclip)">${shineBand}</g></g>` +
    textGlyphs +
    `<rect class="bs-line" x="${n(MC.x - LINE.w / 2)}" y="${n(LINE.y)}" width="${LINE.w}" height="${LINE.h}" rx="${LINE.h / 2}" fill="${C.blue}"${line}/>`;
  return {defs, body, isCss};
}


// -- uygulama içi (index.html): CSS animasyonlu satır içi SVG
function splashHtml() {
  const {defs, body} = splashSvgInner({
    isCss: true,
    mark: '',
    glow: '',
    shine: 0,
    line: '',
    letter: (g, i) => `<path class="bs-l" style="--o:${glyphOrder(i)};--dx:${n(glyphShift(g))}px" d="${g.d}"/>`,
  });
  const svg = `<svg viewBox="${n(SV.x)} ${n(SV.y)} ${n(SV.w)} ${n(SV.h)}" aria-hidden="true"><defs>${defs}</defs>${body}</svg>`;
  const ms = v => `${v}ms`;
  const css = `
      #boot-splash{position:fixed;inset:0;z-index:2147483000;margin:0;display:grid;place-items:center;background:${C.night};transition:opacity .45s ease,visibility .45s}
      #boot-splash.is-done{opacity:0;visibility:hidden;pointer-events:none}
      /* Arkadaki uygulama açılış bitene kadar gizli: Astryx'in top layer'da (popover) çizdiği
         kaydırma okları gibi öğeler hiçbir z-index ile örtülemez. */
      #boot-splash:not(.is-done)~#root{visibility:hidden}
      #boot-splash svg{width:min(70vw,90vh,560px);height:auto;overflow:visible}
      #boot-splash .bs-glow,#boot-splash .bs-mark,#boot-splash .bs-line{transform-box:view-box}
      #boot-splash .bs-glow{transform-origin:${MC.x}px ${MC.y}px;animation:bs-glow ${ms(T.glowDur)} cubic-bezier(.22,1,.36,1) ${ms(T.glowAt)} both,bs-breathe 2.4s ease-in-out ${ms(T.glowAt + T.glowDur)} infinite}
      #boot-splash .bs-mark{transform-origin:${MC.x}px ${MC.y}px;animation:bs-mark ${ms(T.markDur)} cubic-bezier(.22,1,.36,1) ${ms(T.markAt)} both}
      #boot-splash .bs-shine{animation:bs-shine ${ms(T.shineDur)} cubic-bezier(.45,0,.55,1) ${ms(T.shineAt)} both}
      #boot-splash .bs-l{animation:bs-track ${ms(T.wordDur)} cubic-bezier(.22,1,.36,1) calc(${ms(T.wordAt)} + var(--o) * ${ms(T.wordStep)}) both}
      #boot-splash .bs-line{transform-origin:${MC.x}px ${n(LINE.y + LINE.h / 2)}px;animation:bs-line ${ms(T.lineDur)} cubic-bezier(.22,1,.36,1) ${ms(T.lineAt)} both,bs-pulse 1.2s ease-in-out ${ms(T.lineAt + T.lineDur)} infinite}
      @keyframes bs-glow{0%{opacity:0;transform:scale(.3)}55%{opacity:1}100%{opacity:.55;transform:scale(1)}}
      @keyframes bs-breathe{50%{opacity:.8}}
      @keyframes bs-mark{from{opacity:0;transform:scale(${MARK_FROM})}to{opacity:1;transform:scale(${MARK_TO})}}
      @keyframes bs-shine{from{transform:translateX(0)}to{transform:translateX(${SHINE_TRAVEL}px)}}
      @keyframes bs-track{from{opacity:0;transform:translateX(var(--dx))}to{opacity:1;transform:none}}
      @keyframes bs-line{from{opacity:0;transform:scaleX(0)}to{opacity:1;transform:scaleX(1)}}
      @keyframes bs-pulse{50%{opacity:.35}}
      @media (prefers-reduced-motion:reduce){#boot-splash .bs-glow,#boot-splash .bs-mark,#boot-splash .bs-shine,#boot-splash .bs-l,#boot-splash .bs-line{animation:none}#boot-splash .bs-glow{opacity:.55}}`;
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
const outQuint = t => 1 - (1 - t) ** 5;
const inOutSine = t => -(Math.cos(Math.PI * t) - 1) / 2;
const progress = (ms, at, dur) => clamp((ms - at) / dur);

function splashFrame(ms, W, Hh) {
  // Işık: büyüyerek gelir, sonra yavaşça nefes alır.
  const gp = progress(ms, T.glowAt, T.glowDur);
  const ge = outQuint(gp);
  let glowOp = gp < 0.55 ? lerp(0, 1, gp / 0.55) : lerp(1, 0.55, (gp - 0.55) / 0.45);
  const after = ms - (T.glowAt + T.glowDur);
  if (after > 0) glowOp = lerp(0.55, 0.8, (1 - Math.cos((2 * Math.PI * after) / 2400)) / 2);
  const gs = lerp(0.3, 1, ge);
  const glow = ` opacity="${n(glowOp)}" transform="translate(${MC.x} ${MC.y}) scale(${n(gs * 1e4) / 1e4}) translate(${-MC.x} ${-MC.y})"`;
  // İşaret
  const me = outQuint(progress(ms, T.markAt, T.markDur));
  const ms_ = lerp(MARK_FROM, MARK_TO, me);
  const mark = ` opacity="${n(me)}" transform="translate(${MC.x} ${MC.y}) scale(${n(ms_ * 1e4) / 1e4}) translate(${-MC.x} ${-MC.y})"`;
  // Parıltı
  const sp = inOutSine(progress(ms, T.shineAt, T.shineDur));
  // Çizgi
  const lp = outQuint(progress(ms, T.lineAt, T.lineDur));
  const lAfter = ms - (T.lineAt + T.lineDur);
  const lOp = lAfter > 0 ? lerp(1, 0.35, (1 - Math.cos((2 * Math.PI * lAfter) / 1200)) / 2) : lp;
  const lcy = LINE.y + LINE.h / 2;
  const line = ` opacity="${n(lOp)}" transform="translate(${MC.x} ${n(lcy)}) scale(${n(Math.max(lp, 0.0001) * 1e4) / 1e4} 1) translate(${-MC.x} ${n(-lcy)})"`;
  const {defs, body} = splashSvgInner({
    mark, glow, line,
    shine: sp,
    letter: (g, i) => {
      const r = progress(ms, T.wordAt + glyphOrder(i) * T.wordStep, T.wordDur);
      if (r <= 0) return '';
      const e = outQuint(r);
      return `<path transform="translate(${n((1 - e) * glyphShift(g))} 0)" opacity="${n(e)}" d="${g.d}"/>`;
    },
  });
  // Kadraj: splash görünümünü W×H içine ortala.
  const scale = Math.min(W / SV.w, Hh / SV.h) * 0.94;
  const tx = (W - SV.w * scale) / 2 - SV.x * scale;
  const ty = (Hh - SV.h * scale) / 2 - SV.y * scale;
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
