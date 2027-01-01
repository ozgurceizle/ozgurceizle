// Samsung (Tizen) ve LG (webOS) paketleri. Ek araç ya da npm paketi istemez.
//
//   node scripts/tv-paket.mjs tizen     release/tv/…imzasiz….wgt  (zip)
//   node scripts/tv-paket.mjs webos     release/tv/….ipk          (ar + tar.gz)
//   node scripts/tv-paket.mjs simgeler  packaging/ altındaki simgeleri brand/ logosundan yeniden üretir
//
// Paketteki sayfa file:// üzerinden açılır. Chromium orada `type="module"` dosyalarını CORS yüzünden
// yüklemez; bu yüzden Vite'ın parçaları klasik betiğe çevrilir ve aşağıdaki küçük yükleyiciyle açılır.
// Hepsini tek dosyada toplamak olmaz: profil deposu, profil seçilmeden çalışmamalı.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {pathToFileURL} from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'release', 'tv');
const {version} = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const WEBOS_ID = 'com.ozgurceizle.tv';

// ---------------------------------------------------------------- yükleyici

/** Tarayıcıda çalışır, kaynak metni olarak pakete yazılır: Chromium 68'in anladığından yenisi kullanılmaz. */
function tvLoader(window, document) {
  const defs = {};
  const mods = {};
  const loading = {};
  const url = id => new URL(id, document.baseURI).href;
  function fetchOne(id) {
    return loading[id] || (loading[id] = new Promise((done, fail) => {
      const script = document.createElement('script');
      script.src = url(id);
      script.onload = () => (defs[id] ? done() : fail(new Error('Bozuk parça: ' + id)));
      script.onerror = () => {
        // Sonraki istek yeniden denesin.
        delete loading[id];
        script.remove();
        fail(new Error('Parça yüklenemedi: ' + id));
      };
      document.head.appendChild(script);
    }));
  }
  function fetchAll(id, seen) {
    if (seen[id]) return Promise.resolve();
    seen[id] = true;
    return fetchOne(id).then(() => Promise.all(defs[id].deps.map(dep => fetchAll(dep, seen))));
  }
  function run(id) {
    let mod = mods[id];
    if (!mod) {
      mod = mods[id] = {exports: {}};
      try {
        defs[id].body(run, mod, mod.exports, load, url(id));
      } catch (error) {
        mod.failed = {error};
      }
    }
    if (mod.failed) throw mod.failed.error;
    return mod.exports;
  }
  const load = id => fetchAll(id, {}).then(() => run(id));
  window.__tvParca = (id, deps, body) => { defs[id] = {deps, body}; };
  window.__tvAc = load;
}

// ---------------------------------------------------------------- derleme

function walk(node, visit) {
  if (Array.isArray(node)) return node.forEach(child => walk(child, visit));
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const value of Object.values(node)) if (value && typeof value === 'object') walk(value, visit);
}

/** Bir ES modülü parçasını `__tvParca(...)` çağrısına çevirir. */
async function toClassic(vite, chunk, known) {
  const deps = new Set();
  const edits = [];
  const target = source => {
    const id = path.posix.join(path.posix.dirname(chunk.fileName), source);
    if (!known.has(id)) throw new Error(`${chunk.fileName}: bilinmeyen parça ${source}`);
    return id;
  };
  walk(vite.parseAst(chunk.code), node => {
    if (node.source && /^(Import|ExportNamed|ExportAll)Declaration$/.test(node.type)) {
      const id = target(node.source.value);
      deps.add(id);
      edits.push([node.source.start, node.source.end, JSON.stringify(id)]);
    } else if (node.type === 'ImportExpression') {
      if (node.source.type !== 'Literal') throw new Error(`${chunk.fileName}: hesaplanan import() çevrilemez`);
      edits.push([node.start, node.end, `__tvAl(${JSON.stringify(target(node.source.value))})`]);
    } else if (node.type === 'MemberExpression' && node.object.type === 'MetaProperty') {
      if (node.property.name !== 'url') throw new Error(`${chunk.fileName}: import.meta.${node.property.name} kaldı`);
      edits.push([node.start, node.end, '__tvAdres']);
    }
  });
  let code = chunk.code;
  for (const [start, end, text] of edits.sort((a, b) => b[0] - a[0])) code = code.slice(0, start) + text + code.slice(end);
  const out = await vite.transformWithEsbuild(code, chunk.fileName, {
    format: 'cjs', target: 'chrome64', minify: true, sourcemap: false, legalComments: 'none', charset: 'utf8',
  });
  return `__tvParca(${JSON.stringify(chunk.fileName)},${JSON.stringify([...deps])},function(require,module,exports,__tvAl,__tvAdres){"use strict";${out.code.trim()}\n});\n`;
}

/** Yazı tipi file:// üzerinde CORS'a takılmasın diye stilin içine gömülür. */
function inlineFonts(css, cssFile, assets) {
  return css.replace(/url\((["']?)([^"')]+\.woff2?)\1\)/g, (_, __, ref) => {
    const id = path.posix.join(path.posix.dirname(cssFile), ref);
    const font = assets.get(id);
    if (!font) throw new Error(`${cssFile}: yazı tipi bulunamadı: ${ref}`);
    return `url(data:font/${ref.endsWith('2') ? 'woff2' : 'woff'};base64,${Buffer.from(font).toString('base64')})`;
  });
}

const FONT = /\.woff2?$/;

/** TV arayüzünü derler; paket içi yol → içerik eşlemesi döner. */
async function buildPage(platform) {
  process.env.VITE_TV_PAKET = platform;
  const vite = await import('vite');
  let found = false;
  const result = await vite.build({
    configFile: path.join(ROOT, 'vite.config.ts'),
    base: './',
    logLevel: 'warn',
    plugins: [{
      // main.tsx masaüstü ile TV arasında seçim yapar. Pakette seçim yoktur: masaüstü arayüzü girmez,
      // eski motor denetimi de TV ölçütüyle çalışır.
      name: 'tv-paket',
      enforce: 'pre',
      load(id) {
        if (!id.split('?')[0].endsWith('/web/src/main.tsx')) return null;
        found = true;
        return `import {prepareEngine} from './eski/motor';
          async function start() {
            await prepareEngine(true);
            await import('./tvapp/boot');
          }
          void start();`;
      },
    }],
    build: {write: false, manifest: false, modulePreload: false, reportCompressedSize: false},
  });
  if (!found) throw new Error('web/src/main.tsx girişi bulunamadı.');
  const output = (Array.isArray(result) ? result[0] : result).output;
  const chunks = output.filter(item => item.type === 'chunk');
  const assets = new Map(output.filter(item => item.type === 'asset').map(item => [item.fileName, item.source]));
  const known = new Set(chunks.map(chunk => chunk.fileName));
  const entry = chunks.find(chunk => chunk.isEntry);
  const files = new Map();

  const publicDir = path.join(ROOT, 'web', 'public');
  const publicFiles = fs.readdirSync(publicDir, {recursive: true, withFileTypes: true}).filter(file => file.isFile())
    .map(file => path.relative(publicDir, path.join(file.parentPath, file.name)).replaceAll('\\', '/'));
  for (const name of publicFiles) files.set(name, fs.readFileSync(path.join(publicDir, name)));
  // `src="/logo.svg"` file:// üzerinde diskin köküne gider.
  const relative = code => publicFiles.reduce(
    (text, name) => text.replace(new RegExp(`(["'\`=(])/(?=${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'g'), '$1./'), code);

  let css = 0;
  for (const chunk of chunks) {
    // Stil bağlantısındaki crossorigin, file:// üzerinde stilin yüklenmesini engeller.
    const code = relative(chunk.code).replace(/[\w$]+\.crossOrigin\s*=\s*(""|''|``)/g, () => (css++, 'void 0'));
    files.set(chunk.fileName, await toClassic(vite, {...chunk, code}, known));
  }
  if (!css) throw new Error('Vite stil yükleyicisindeki crossOrigin bulunamadı; paket file:// üzerinde stilsiz kalır.');

  for (const [name, source] of assets) {
    if (FONT.test(name) || name.endsWith('.map') || name === 'index.html') continue;
    files.set(name, name.endsWith('.css') ? inlineFonts(source.toString(), name, assets) : source);
  }

  let html = assets.get('index.html').toString();
  const before = html;
  html = html.replace(/\s*<script type="module"[^>]*><\/script>/g, '').replace(/\s*<link rel="modulepreload"[^>]*>/g, '')
    .replace(/(<link rel="stylesheet")\s+crossorigin/g, '$1')
    .replace(/(Kapatıp yeniden aç); sürerse Play Store’dan “Android System WebView” uygulamasını güncelle\./, '$1.');
  if (html === before || /type="module"/.test(html)) throw new Error('index.html içindeki modül betiği kaldırılamadı.');
  files.set('assets/yukleyici.js', (await vite.transformWithEsbuild(
    `(${tvLoader})(window,document);__tvAc(${JSON.stringify(entry.fileName)}).catch(function(error){console.error(error)});`,
    'yukleyici.js', {target: 'chrome64', minify: true, sourcemap: false, charset: 'utf8'})).code);
  files.set('index.html', html.replace('</body>', () => '  <script src="./assets/yukleyici.js"></script>\n  </body>'));
  return files;
}

// ---------------------------------------------------------------- arşivler
// Tarihler sabittir: aynı kaynak aynı paketi üretir.

export function zip(files) {
  const body = [];
  const index = [];
  let offset = 0;
  for (const [name, content] of files) {
    const data = Buffer.from(content);
    const packed = zlib.deflateRawSync(data, {level: 9});
    const small = packed.length < data.length;
    const stored = small ? packed : data;
    const file = Buffer.from(name);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x0800, 2); // adlar UTF-8
    common.writeUInt16LE(small ? 8 : 0, 4);
    common.writeUInt16LE(0x0021, 8); // 1980-01-01
    common.writeUInt32LE(zlib.crc32(data), 10);
    common.writeUInt32LE(stored.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(file.length, 22);
    body.push(Buffer.from('PK\x03\x04', 'latin1'), common, file, stored);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    index.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, tail, file);
    offset += 30 + file.length + stored.length;
  }
  const directory = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, directory, end]);
}

function tarHeader(name, size, isDir) {
  if (Buffer.byteLength(name) > 100) throw new Error('tar için çok uzun yol: ' + name);
  const head = Buffer.alloc(512);
  const octal = (value, at, length) => head.write(value.toString(8).padStart(length - 1, '0') + '\0', at, 'latin1');
  head.write(name, 0);
  octal(isDir ? 0o755 : 0o644, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size, 124, 12);
  octal(0, 136, 12);
  head.write(' '.repeat(8), 148);
  head.write(isDir ? '5' : '0', 156);
  head.write('ustar\x0000', 257, 'latin1');
  head.write('root', 265);
  head.write('root', 297);
  head.write(head.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');
  return head;
}

export function tarGz(files) {
  const out = [];
  const dirs = new Set();
  for (const [name, content] of files) {
    const parts = name.split('/');
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/') + '/';
      if (!dirs.has(dir)) out.push(tarHeader(dir, 0, true));
      dirs.add(dir);
    }
    const data = Buffer.from(content);
    out.push(tarHeader(name, data.length, false), data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return zlib.gzipSync(Buffer.concat([...out, Buffer.alloc(1024)]), {level: 9});
}

export function ar(members) {
  const out = [Buffer.from('!<arch>\n')];
  for (const [name, content] of members) {
    const data = Buffer.from(content);
    out.push(Buffer.from(name.padEnd(16) + '0'.padEnd(12) + '0'.padEnd(6) + '0'.padEnd(6) + '100644'.padEnd(8)
      + String(data.length).padEnd(10) + '`\n'), data);
    if (data.length % 2) out.push(Buffer.from('\n'));
  }
  return Buffer.concat(out);
}

// ---------------------------------------------------------------- paketler

const packaging = (...parts) => path.join(ROOT, 'packaging', ...parts);
const template = (...parts) => fs.readFileSync(packaging(...parts), 'utf8').replaceAll('__SURUM__', version)
  .replace(/^<!--.*-->\r?\n/m, '');

function tizenPackage(page) {
  return zip(new Map([
    ['config.xml', template('tizen', 'config.xml')],
    ['icon.png', fs.readFileSync(packaging('tizen', 'icon.png'))],
    ...page,
  ]));
}

function webosPackage(page) {
  const app = `usr/palm/applications/${WEBOS_ID}/`;
  const files = new Map([
    ['appinfo.json', template('webos', 'appinfo.json')],
    ['icon.png', fs.readFileSync(packaging('webos', 'icon.png'))],
    ['largeIcon.png', fs.readFileSync(packaging('webos', 'largeIcon.png'))],
    ['splash.png', fs.readFileSync(path.join(ROOT, 'brand', 'splash', 'splash-final-1920x1080.png'))],
    ...page,
  ]);
  const size = [...files.values()].reduce((sum, content) => sum + Buffer.byteLength(content), 0);
  const data = new Map([...files].map(([name, content]) => [app + name, content]));
  data.set(`usr/palm/packages/${WEBOS_ID}/packageinfo.json`,
    JSON.stringify({id: WEBOS_ID, version, app: WEBOS_ID}, null, 2) + '\n');
  // LG'nin ares-package aracının yazdığı alanlar.
  const control = [
    `Package: ${WEBOS_ID}`, `Version: ${version}`, 'Section: misc', 'Priority: optional', 'Architecture: all',
    `Installed-Size: ${size}`, 'Maintainer: N/A <nobody@example.com>', 'Description: This is a webOS application.',
    'webOS-Package-Format-Version: 2', 'webOS-Packager-Version: x.y.x', '',
  ].join('\n');
  return ar([
    ['debian-binary', '2.0\n'],
    ['control.tar.gz', tarGz(new Map([['control', control]]))],
    ['data.tar.gz', tarGz(data)],
  ]);
}

async function icons() {
  const {Resvg} = await import('@resvg/resvg-js');
  const mark = fs.readFileSync(path.join(ROOT, 'brand', 'logo', 'mark-512.png')).toString('base64');
  const draw = (file, width, height, size) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#000000"/>`
      + `<image href="data:image/png;base64,${mark}" x="${(width - size) / 2}" y="${(height - size) / 2}" width="${size}" height="${size}"/></svg>`;
    fs.writeFileSync(packaging(...file), new Resvg(svg).render().asPng());
  };
  draw(['tizen', 'icon.png'], 512, 423, 330);
  draw(['webos', 'icon.png'], 80, 80, 70);
  draw(['webos', 'largeIcon.png'], 130, 130, 112);
}

async function main(target) {
  if (target === 'simgeler') return icons();
  if (target !== 'tizen' && target !== 'webos') throw new Error('Kullanım: node scripts/tv-paket.mjs tizen|webos|simgeler');
  if (!/^\d{1,3}\.\d{1,3}\.\d{1,5}$/.test(version)) throw new Error('TV paketleri x.y.z sürüm ister: ' + version);
  const page = await buildPage(target);
  const file = path.join(OUT, target === 'tizen'
    ? `Ozgurceizle-Samsung-Tizen-imzasiz-v${version}.wgt` : `Ozgurceizle-LG-webOS-v${version}.ipk`);
  const data = target === 'tizen' ? tizenPackage(page) : webosPackage(page);
  fs.mkdirSync(OUT, {recursive: true});
  fs.writeFileSync(file, data);
  console.log(`${path.relative(ROOT, file)} (${(data.length / 1024).toFixed(0)} KB, ${page.size} sayfa dosyası)`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main(process.argv[2]);
