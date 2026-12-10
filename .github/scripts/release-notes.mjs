#!/usr/bin/env node
// Sürüm notları, akıllı sürüm artışı ve UI özellik konumu tespit motoru.
//
// Bir önceki `v*` etiketinden bu yana `main` dalına giren kullanıcıya dönük
// değişiklikleri analiz eder:
// - Eklenen özelliğin büyüklüğüne göre sürüm artışını (`none` | `patch` | `minor`) belirler.
// - Doğal Türkçe Markdown sürüm notları üretir.
// - Yalnızca gerçek bir arayüz (UI) özelliği/değişikliği geldiyse, o özelliğin
//   uygulamadaki yerini gösteren ekran görüntüsü hedeflerini (`uiSpots`) çıkarır.
//
// Kullanım:
//   node .github/scripts/release-notes.mjs [v1.14.0]
//   node .github/scripts/release-notes.mjs --json
//   node .github/scripts/release-notes.mjs --next-version
//   node .github/scripts/release-notes.mjs v1.14.0 --screenshots shots.json
//   node .github/scripts/release-notes.mjs v1.14.0 --plain

import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';

const git = (...args) => execFileSync('git', args, {encoding: 'utf8'}).trim();

// Uygulama kullanıcısını etkilemeyen dosyalar (sadece bunlar değiştiyse sürüm atlanabilir).
const NOT_APP = /^(.*\.md|docs\/.*|site\/.*|\.github\/.*|LICENSE|\.gitignore|\.gitattributes)$/i;

// Gürültü commit'leri (sürüm yükseltme, branch merge vb.).
const SKIP_SUBJECT = [
  /^sürüm \d+\.\d+\.\d+$/i,
  /^bump version/i,
  /^update version/i,
  /^chore:\s*package\.json sürümünü/i,
  /^merge (remote-tracking )?branch /i,
  /^v\d+\.\d+\.\d+$/i,
  /^ci[:(]/i,
  /^docs[:(]/i,
  /^road ?map[:\s]/i,
];

function parseArgs(argv) {
  const opts = {
    tag: null,
    json: false,
    nextVersion: false,
    plain: false,
    screenshots: '',
    range: '',
    repo: process.env.GITHUB_REPOSITORY ?? 'ozgurceizle/ozgurceizle',
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--next-version') opts.nextVersion = true;
    else if (arg === '--plain') opts.plain = true;
    else if (arg === '--screenshots' && argv[i + 1]) opts.screenshots = argv[++i];
    else if (arg === '--range' && argv[i + 1]) opts.range = argv[++i];
    else if (arg === '--repo' && argv[i + 1]) opts.repo = argv[++i];
    else if (!arg.startsWith('-') && !opts.tag) opts.tag = arg;
  }
  return opts;
}

function readCurrentVersion() {
  try {
    const conf = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));
    if (conf.version) return String(conf.version).replace(/^v/, '');
  } catch {
    // fallback package.json
  }
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  return String(pkg.version || '0.0.0').replace(/^v/, '');
}

function findPreviousTag(currentTag) {
  const out = git('tag', '--merged', 'HEAD', '--sort=-v:refname', '--list', 'v*');
  if (!out) return null;
  return (
    out
      .split('\n')
      .map(t => t.trim())
      .find(t => t && t !== currentTag) ?? null
  );
}

function changedFiles(hash) {
  try {
    return git('diff-tree', '--no-commit-id', '--name-only', '-r', '-m', '--first-parent', hash)
      .split('\n')
      .map(f => f.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function touchesApp(files) {
  return files.some(f => !NOT_APP.test(f));
}

// Emir kipindeki Türkçe yüklemleri doğal geçmiş zamana çevirir.
const VERB_CONVERSIONS = [
  [/\bsabitle$/i, 'sabitlendi'],
  [/\bdüzelt$/i, 'düzeltildi'],
  [/\bgider$/i, 'giderildi'],
  [/\bekle$/i, 'eklendi'],
  [/\bkaldır$/i, 'kaldırıldı'],
  [/\bgüncelle$/i, 'güncellendi'],
  [/\biyileştir$/i, 'iyileştirildi'],
  [/\byenile$/i, 'yenilendi'],
  [/\btaşı$/i, 'taşındı'],
  [/\baç$/i, 'açıldı'],
  [/\bkapat$/i, 'kapatıldı'],
  [/\bgizle$/i, 'gizlendi'],
  [/\bgöster$/i, 'gösterildi'],
  [/\bdestekle$/i, 'desteklendi'],
  [/\bhızlandır$/i, 'hızlandırıldı'],
  [/\btemizle$/i, 'temizlendi'],
  [/\bçöz$/i, 'çözüldü'],
  [/\bönle$/i, 'önlendi'],
  [/\bengelle$/i, 'engellendi'],
  [/\bayarla$/i, 'ayarlandı'],
  [/\bgetir$/i, 'getirildi'],
  [/\boptimize et$/i, 'optimize edildi'],
  [/\bentegre et$/i, 'entegre edildi'],
  [/\baktif et$/i, 'etkinleştirildi'],
];

const SCOPE_LABELS = {
  web: 'Web tarafında',
  tv: 'TV görünümünde',
  'android tv': 'Android TV’de',
  android: 'Android’de',
  desktop: 'Masaüstünde',
  player: 'Oynatıcıda',
  oynatıcı: 'Oynatıcıda',
  ui: 'Arayüzde',
  arayüz: 'Arayüzde',
  anime: 'Anime tarafında',
  altyazı: 'Altyazı tarafında',
  ayarlar: 'Ayarlarda',
  arama: 'Aramada',
};

function capitalizeTr(str) {
  if (!str) return str;
  const first = str[0];
  const upper = first === 'i' ? 'İ' : first === 'ı' ? 'I' : first.toLocaleUpperCase('tr-TR');
  return upper + str.slice(1);
}

function lowercaseFirstTr(str) {
  if (!str) return str;
  if (/^[A-ZÇĞİÖŞÜ]{2,}/.test(str)) return str;
  if (/^(Android|Windows|Linux|macOS|Show TV|Kanal D|OpenSubtitles|AniSkip|PlayerX|ContentX|VideoSeyred|TRsTX|Özgürce)/u.test(str)) {
    return str;
  }
  const first = str[0];
  const lower = first === 'İ' ? 'i' : first === 'I' ? 'ı' : first.toLocaleLowerCase('tr-TR');
  return lower + str.slice(1);
}

function extractSourceInfo(subject) {
  const m = /^yeni\s+(?:kaynak|site)\s*:\s*([^(\n]+?)(?:\s*\(([^)]+)\))?$/i.exec(subject.trim());
  if (!m) return null;
  const name = m[1].trim();
  const detail = (m[2] ?? '').trim();
  return {name, detail};
}

function humanizeSubject(rawSubject) {
  let text = rawSubject.trim();

  let scopePrefix = '';
  const conv = /^(feat|fix|perf|refactor|style|chore|build|revert)(?:\(([^)]+)\))?!?:\s*(.+)$/i.exec(text);
  if (conv) {
    const scope = (conv[2] ?? '').trim().toLowerCase();
    if (scope && SCOPE_LABELS[scope]) scopePrefix = SCOPE_LABELS[scope];
    text = conv[3].trim();
  } else {
    const colon = /^([A-Za-zÇĞİÖŞÜçğıöşü ]{2,16}):\s+(.+)$/u.exec(text);
    if (colon) {
      const key = colon[1].trim().toLowerCase();
      if (SCOPE_LABELS[key]) {
        scopePrefix = SCOPE_LABELS[key];
        text = colon[2].trim();
      }
    }
  }

  const trailingPunct = /[.!?]$/.test(text);
  text = text.replace(/[.!?]+$/, '').trim();

  for (const [pattern, replacement] of VERB_CONVERSIONS) {
    if (pattern.test(text)) {
      text = text.replace(pattern, replacement);
      // Belirtme eki + edilgen uyumunu düzelt: "kaydırmasını sabitlendi" → "kaydırması sabitlendi"
      text = text.replace(/([a-zçğıöşü]+)(s?[ıiuü])n([ıiuü])\s+(sabitlendi|düzeltildi|giderildi|eklendi|kaldırıldı|güncellendi|iyileştirildi|yenilendi|çözüldü|önlendi|ayarlandı)$/iu, '$1$2 $4');
      break;
    }
  }

  if (scopePrefix) {
    text = `${scopePrefix} ${lowercaseFirstTr(text)}`;
  } else {
    text = capitalizeTr(text);
  }

  if (
    /^Ayarlara\s+/i.test(text) &&
    !/(eklendi|getirildi|düzeltildi|sabitlendi|güncellendi|kaldırıldı|değiştirildi|iyileştirildi|açıldı|kapatıldı)$/i.test(text)
  ) {
    text += ' eklendi';
  }

  return trailingPunct ? `${text}.` : text;
}

function classifyCommit(subject, files) {
  const s = subject.trim();
  const lower = s.toLocaleLowerCase('tr-TR');

  if (/^yeni\s+(kaynak|site)\s*:/i.test(s)) {
    return {category: 'sources', weight: 'source'};
  }

  if (
    /^fix(\(|:|!)/i.test(s) ||
    /(düzelt|sabitle|hata|bug|çökme|kesilmiyor|geri geldi|çözüldü|bozuk|inceleme bulguları|sorun|yanlış|eksik)/i.test(lower)
  ) {
    return {category: 'fixes', weight: 'patch'};
  }

  const isMajorFeaturePhrase =
    /^feat(\(|:|!)/i.test(s) ||
    /(yeni özellik|gece modu|altyazı|görünüm seçici|anahtarı|jenerik zamanları|önceden çözülüyor|çözücüleri|devre kesici|sürüm çıkarmadan|tek kaynak gibi|marka kimliği|açılış animasyonu|profil|indirme|senkron|taşıma|eklendi|ekle$)/i.test(
      lower,
    );
  const addsNewProviderFile = files.some(f => /src-tauri\/src\/providers\/[^/]+\.rs$/i.test(f));

  if (isMajorFeaturePhrase || addsNewProviderFile) {
    return {category: 'features', weight: 'feature'};
  }

  return {category: 'improvements', weight: 'patch'};
}

/**
 * Bir commit'in gerçekten görünür bir UI özelliğine/değişikliğine dokunup
 * dokunmadığını tespit eder ve ekran görüntüsü hedefi (spot) döndürür.
 * Sadece backend/kaynak/build değişiklikleri için `null` döner.
 */
function detectUiSpot(entry) {
  const uiFiles = entry.files.filter(
    f =>
      /^web\/src\/.*\.(tsx|css)$/i.test(f) &&
      !/\.(test|spec)\./i.test(f) &&
      !/ReleaseNotesView\.tsx$/i.test(f) &&
      !/UpdateNotice\.tsx$/i.test(f),
  );
  if (uiFiles.length === 0) return null;

  const lower = entry.rawSubject.toLocaleLowerCase('tr-TR');
  const hasFile = re => uiFiles.some(f => re.test(f));

  // 0a. Birlikte İzle (birlikteizlee.com tanıtımı, Ayarlar sekmesi)
  if (hasFile(/party\/|watchTogether/i) || /birlikte ?izle/i.test(lower)) {
    return {
      id: 'settings-party',
      scene: 'settings-party',
      targetTexts: ['Arkadaşınla aynı anda izle', 'Birlikte İzle'],
      caption: entry.text,
      badge: 'AYARLAR → BİRLİKTE İZLE',
    };
  }

  // 0b. Alt menü (liquid glass çubuk)
  if (hasFile(/BottomNav\.tsx|bottomnav\.module\.css/i) || /alt menü/i.test(lower)) {
    return {
      id: 'bottom-nav',
      scene: 'home',
      targetTexts: ['Ana sayfa', 'Filmler', 'Diziler'],
      caption: entry.text,
      badge: 'ALT MENÜ',
    };
  }

  // 1. Ayarlar → Görünüm (görünüm seçici, tema, TV görünümü anahtarı, yoğunluk)
  if (
    hasFile(/SettingsDialog\.tsx|looks\.ts/i) &&
    /(görünüm|tema|tv görünümü|yoğunluk|dil|ayarlar|marka|font)/i.test(lower)
  ) {
    const targetTexts = [];
    if (/görünüm seçici|tema|marka/i.test(lower)) targetTexts.push('Görünüm');
    if (/tv görünüm/i.test(lower)) targetTexts.push('TV görünümü');
    if (/dil/i.test(lower)) targetTexts.push('Dil');
    if (targetTexts.length === 0) targetTexts.push('Görünüm');
    return {
      id: 'settings-appearance',
      scene: 'settings-appearance',
      targetTexts,
      caption: entry.text,
      badge: 'AYARLAR → GÖRÜNÜM',
    };
  }

  // 2. Ayarlar → Siteler / Sağlayıcı sağlığı
  if (hasFile(/SettingsDialog\.tsx/i) && /(sağlık|devre kesici|siteler|kaynak|sağlayıcı)/i.test(lower)) {
    return {
      id: 'settings-sites',
      scene: 'settings-sites',
      targetTexts: ['Siteler', 'Örnek Kaynak'],
      caption: entry.text,
      badge: 'AYARLAR → SİTELER',
    };
  }

  // 3. Ayarlar → Oynatma / Altyazı / Gece modu
  if (hasFile(/SettingsDialog\.tsx|QualitySettings\.tsx/i) && /(oynat|altyazı|kalite|ses|jenerik|gece modu)/i.test(lower)) {
    return {
      id: 'settings-playback',
      scene: 'settings-playback',
      targetTexts: ['Oynatma', 'Ses', 'Altyazı'],
      caption: entry.text,
      badge: 'AYARLAR → OYNATMA',
    };
  }

  // 4. Taşıma / Karekod penceresi
  if (hasFile(/TransferDialog\.tsx/i) || /(taşıma|karekod|qr)/i.test(lower)) {
    return {
      id: 'transfer-dialog',
      scene: 'transfer',
      targetTexts: ['QR kodu', 'Karekod', 'Cihazlar arası taşı'],
      caption: entry.text,
      badge: 'AYARLAR → TAŞIMA',
    };
  }

  // 5. TV görünümü (arama sekmesi, hero, odak)
  if (hasFile(/TvApp\.tsx|tv\.css/i) || /\btv\b|android tv/i.test(lower)) {
    const targetTexts = /arama/i.test(lower) ? ['Arama'] : ['İzle', 'Filmler', 'Diziler'];
    return {
      id: /arama/i.test(lower) ? 'tv-search' : 'tv-home',
      scene: 'tv',
      targetTexts,
      caption: entry.text,
      badge: 'TV GÖRÜNÜMÜ',
    };
  }

  // 6. Oynatıcı (altyazı, jenerik geç, gece modu, kontroller)
  if (hasFile(/Player\.tsx|player\//i) || /(oynatıcı|altyazı|opensubtitles|jenerik|aniskip|gece modu)/i.test(lower)) {
    const targetTexts = [];
    if (/altyazı|opensubtitles/i.test(lower)) targetTexts.push('Altyazı');
    if (/gece modu/i.test(lower)) targetTexts.push('Gece');
    if (/jenerik|aniskip/i.test(lower)) targetTexts.push('Atla');
    return {
      id: 'player-controls',
      scene: 'player',
      targetTexts,
      caption: entry.text,
      badge: 'OYNATICI',
    };
  }

  // 7. Canlı TV
  if (hasFile(/LiveTv\.tsx|LiveExtrasDialogs\.tsx|IptvSettingsDialog\.tsx/i)) {
    return {
      id: 'live-tv',
      scene: 'live',
      targetTexts: ['Canlı TV'],
      caption: entry.text,
      badge: 'CANLI TV',
    };
  }

  // 8. Keşfet / Ne İzlesem
  if (hasFile(/Discover\.tsx|ContentRobot\.tsx|RandomDialog\.tsx/i)) {
    return {
      id: 'discover',
      scene: 'discover',
      targetTexts: ['Keşfet'],
      caption: entry.text,
      badge: 'KEŞFET',
    };
  }

  // 9. Film / Dizi Detay sayfası
  if (hasFile(/DetailPage\.tsx|SeriesDialog\.tsx/i)) {
    return {
      id: 'detail-page',
      scene: 'detail',
      targetTexts: ['İzle', 'Kaynak', 'Bölümler'],
      caption: entry.text,
      badge: 'İÇERİK DETAYI',
    };
  }

  // 10. İstatistikler / İndirilenler
  if (hasFile(/StatsDialog\.tsx/i)) {
    return {
      id: 'stats-dialog',
      scene: 'stats',
      targetTexts: ['İstatistik'],
      caption: entry.text,
      badge: 'İSTATİSTİKLER',
    };
  }

  // 11. Ana sayfa / Hero / Kart ızgarası
  if (hasFile(/FeaturedHero\.tsx|MediaGrid\.tsx|App\.tsx/i)) {
    return {
      id: 'home-view',
      scene: 'home',
      targetTexts: ['İzle', 'Keşfet', 'Arama'],
      caption: entry.text,
      badge: 'ANA SAYFA',
    };
  }

  return null;
}

function collectEntries(previousTag, explicitRange) {
  const range = explicitRange || (previousTag ? `${previousTag}..HEAD` : 'HEAD');
  const SEP = '\u001e';
  const FIELD = '\u001f';
  const rawLog = git('log', '--first-parent', `--pretty=%H${FIELD}%s${FIELD}%b${SEP}`, range);

  const entries = [];
  for (const chunk of rawLog.split(SEP)) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    const [hash = '', rawSubject = '', body = ''] = trimmed.split(FIELD);
    if (!rawSubject) continue;

    const files = changedFiles(hash);
    let subject = rawSubject.trim();
    let prNumber = null;

    const pr = /^Merge pull request #(\d+) from /.exec(subject);
    if (pr) {
      prNumber = pr[1];
      const prTitle = body
        .split('\n')
        .map(l => l.trim())
        .find(Boolean);
      if (!prTitle) continue;
      subject = prTitle;
    }

    if (SKIP_SUBJECT.some(re => re.test(subject))) continue;
    if (!touchesApp(files)) continue;

    const inlinePr = /\s*\(#(\d+)\)\s*$/.exec(subject);
    if (inlinePr) {
      prNumber = prNumber ?? inlinePr[1];
      subject = subject.replace(/\s*\(#\d+\)\s*$/, '').trim();
    }

    const sourceInfo = extractSourceInfo(subject);
    const {category, weight} = classifyCommit(subject, files);

    const entry = {
      hash: hash.slice(0, 7),
      rawSubject: subject,
      text: sourceInfo ? null : humanizeSubject(subject),
      sourceInfo,
      prNumber,
      category,
      weight,
      files,
      fileCount: files.length,
    };
    entry.uiSpot = sourceInfo ? null : detectUiSpot(entry);
    entries.push(entry);
  }
  return entries;
}

function decideBump(entries) {
  if (entries.length === 0) return {bump: 'none', reason: 'Uygulamayı etkileyen yeni değişiklik yok.'};

  const sources = entries.filter(e => e.category === 'sources');
  const features = entries.filter(e => e.category === 'features');
  const fixes = entries.filter(e => e.category === 'fixes');
  const improvements = entries.filter(e => e.category === 'improvements');

  const significantFeatures = features.filter(
    e =>
      e.fileCount >= 4 ||
      /(gece modu|altyazı|opensubtitles|aniskip|marka kimliği|çözücü|görünüm seçici|devre kesici|tek kaynak|sites\.json|indirme|senkron)/i.test(
        e.rawSubject,
      ),
  );

  if (significantFeatures.length >= 1 || features.length >= 2 || sources.length >= 3) {
    const parts = [];
    if (sources.length) parts.push(`${sources.length} yeni kaynak`);
    if (features.length) parts.push(`${features.length} yeni özellik`);
    if (improvements.length) parts.push(`${improvements.length} iyileştirme`);
    if (fixes.length) parts.push(`${fixes.length} düzeltme`);
    return {
      bump: 'minor',
      reason: `Kayda değer yenilikler var (${parts.join(', ')}).`,
    };
  }

  return {
    bump: 'patch',
    reason: 'Küçük iyileştirmeler ve hata düzeltmeleri içeriyor.',
  };
}

function computeNextVersion(currentVersion, bump) {
  const [ma, mi, pa] = currentVersion.split('.').map(n => parseInt(n, 10) || 0);
  if (bump === 'major') return `${ma + 1}.0.0`;
  if (bump === 'minor') return `${ma}.${mi + 1}.0`;
  if (bump === 'patch') return `${ma}.${mi}.${pa + 1}`;
  return currentVersion;
}

function formatNaturalList(names) {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0]} ve ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} ve ${names[names.length - 1]}`;
}

function buildSourceBullet(sources) {
  if (sources.length === 0) return [];
  const byGroup = new Map();
  for (const s of sources) {
    const key = (s.sourceInfo?.detail || '').toLocaleLowerCase('tr-TR');
    if (!byGroup.has(key)) byGroup.set(key, {detail: s.sourceInfo?.detail || '', items: []});
    byGroup.get(key).items.push(s);
  }

  const lines = [];
  for (const {detail, items} of byGroup.values()) {
    const names = items.map(i => i.sourceInfo.name);
    const prRefs = items.filter(i => i.prNumber).map(i => `#${i.prNumber}`);
    const prSuffix = prRefs.length ? ` (${prRefs.join(', ')})` : '';
    const detailText = detail ? ` (${detail})` : '';
    if (names.length === 1) {
      lines.push(`${names[0]} kaynağı eklendi${detailText}.${prSuffix}`);
    } else {
      lines.push(`${formatNaturalList(names)} kaynakları eklendi${detailText}.${prSuffix}`);
    }
  }
  return lines;
}

function buildIntroSentence(stats) {
  const {sources, features, improvements, fixes} = stats;
  const added = [];
  if (sources > 0) added.push(sources === 1 ? 'yeni bir kaynak' : `${sources} yeni kaynak`);
  if (features > 0) added.push(features === 1 ? 'yeni bir özellik' : 'yeni özellikler');

  const clauses = [];
  if (added.length > 0) clauses.push(`${added.join(' ve ')} eklendi`);
  if (improvements > 0 && fixes > 0) clauses.push('çeşitli iyileştirmeler ve hata düzeltmeleri yapıldı');
  else if (improvements > 0) clauses.push('deneyimi akıcılaştıran iyileştirmeler yapıldı');
  else if (fixes > 0) clauses.push(fixes === 1 ? 'küçük bir sorun giderildi' : 'birkaç sorun giderildi');

  if (clauses.length === 0) {
    return 'Bu sürümde arka planda küçük düzenlemeler ve kararlılık iyileştirmeleri yapıldı.';
  }
  if (clauses.length === 1) {
    return `Bu sürümde ${clauses[0]}.`;
  }
  return `Bu sürümde ${clauses[0]}, ayrıca ${clauses.slice(1).join(' ve ')}.`;
}

function formatItemLine(entry, repo, plain) {
  const text = entry.text;
  if (!entry.prNumber) return `- ${text}`;
  if (plain) return `- ${text} (#${entry.prNumber})`;
  return `- ${text} ([#${entry.prNumber}](https://github.com/${repo}/pull/${entry.prNumber}))`;
}

function dedupeUiSpots(entries) {
  const seen = new Map();
  // Önce yeni özellikler, sonra iyileştirmeler ve düzeltmeler
  const ordered = [
    ...entries.filter(e => e.category === 'features'),
    ...entries.filter(e => e.category === 'improvements'),
    ...entries.filter(e => e.category === 'fixes'),
  ];
  for (const e of ordered) {
    if (!e.uiSpot) continue;
    if (!seen.has(e.uiSpot.id)) {
      seen.set(e.uiSpot.id, {
        ...e.uiSpot,
        commitHash: e.hash,
      });
    }
    if (seen.size >= 3) break;
  }
  return [...seen.values()];
}

function loadScreenshotsManifest(path) {
  if (!path || !existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    return Array.isArray(parsed) ? parsed.filter(s => s && s.url) : [];
  } catch {
    return [];
  }
}

export function generateReleaseData(opts = {}) {
  const currentVersion = readCurrentVersion();
  const requestedTag = opts.tag || null;
  const previousTag = findPreviousTag(requestedTag);
  const entries = collectEntries(previousTag, opts.range);
  const {bump, reason} = decideBump(entries);
  const nextVersion = computeNextVersion(currentVersion, bump);
  const targetTag = requestedTag || `v${nextVersion}`;

  const sources = entries.filter(e => e.category === 'sources');
  const features = entries.filter(e => e.category === 'features');
  const improvements = entries.filter(e => e.category === 'improvements');
  const fixes = entries.filter(e => e.category === 'fixes');

  const stats = {
    total: entries.length,
    sources: sources.length,
    features: features.length,
    improvements: improvements.length,
    fixes: fixes.length,
  };

  const intro = buildIntroSentence(stats);
  const sourceBullets = buildSourceBullet(sources);
  const repo = opts.repo ?? process.env.GITHUB_REPOSITORY ?? 'ozgurceizle/ozgurceizle';
  const uiSpots = dedupeUiSpots(entries);
  const shots = loadScreenshotsManifest(opts.screenshots);
  const shotById = new Map(shots.map(s => [s.id, s]));

  const lines = [];
  lines.push(intro);

  const pushSection = (title, list, rawEntries = null) => {
    if (!list.length) return;
    lines.push('');
    lines.push(`### ${title}`);
    for (let i = 0; i < Math.min(list.length, 12); i++) {
      lines.push(list[i]);
      if (rawEntries && !opts.plain) {
        const spot = rawEntries[i]?.uiSpot;
        const shot = spot ? shotById.get(spot.id) : null;
        if (shot && !shot._rendered) {
          shot._rendered = true;
          lines.push('');
          lines.push(`![${shot.caption || spot.caption}](${shot.url})`);
          lines.push('');
        }
      }
    }
    if (list.length > 12) {
      lines.push(`- …ve ${list.length - 12} değişiklik daha`);
    }
  };

  pushSection(
    'Yeni kaynaklar',
    sourceBullets.map(b => `- ${b}`),
  );
  pushSection(
    'Yenilikler',
    features.map(e => formatItemLine(e, repo, opts.plain)),
    features,
  );
  pushSection(
    'İyileştirmeler',
    improvements.map(e => formatItemLine(e, repo, opts.plain)),
    improvements,
  );
  pushSection(
    'Düzeltmeler',
    fixes.map(e => formatItemLine(e, repo, opts.plain)),
    fixes,
  );

  // Satır içine yerleştirilmemiş görsel kaldıysa ekle
  if (!opts.plain) {
    const remainingShots = shots.filter(s => !s._rendered);
    if (remainingShots.length > 0) {
      lines.push('');
      lines.push('### Arayüzde nerede?');
      for (const shot of remainingShots) {
        lines.push(`![${shot.caption || 'Arayüz önizlemesi'}](${shot.url})`);
      }
    }
  }

  if (previousTag) {
    lines.push('');
    const compareUrl = `https://github.com/${repo}/compare/${previousTag}...${targetTag}`;
    if (opts.plain) {
      lines.push(`Tüm değişiklikler: ${previousTag}...${targetTag}`);
    } else {
      lines.push(`**Tüm değişiklikler:** [${previousTag}...${targetTag}](${compareUrl})`);
    }
  }

  return {
    currentVersion,
    previousTag,
    targetTag,
    bump,
    bumpReason: reason,
    nextVersion,
    hasChanges: entries.length > 0,
    stats,
    intro,
    uiSpots,
    hasUiChanges: uiSpots.length > 0,
    markdown: lines.join('\n') + '\n',
  };
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  const data = generateReleaseData(opts);
  if (opts.json) {
    process.stdout.write(JSON.stringify(data, null, 2) + '\n');
  } else if (opts.nextVersion) {
    process.stdout.write(data.nextVersion + '\n');
  } else {
    process.stdout.write(data.markdown);
  }
}
