#!/usr/bin/env node
// Sürüm notları: bir önceki `v*` etiketinden bu yana main'e girenler.
// Birleştirilen PR'lar başlıklarıyla, doğrudan gönderilen commit'ler ilk
// satırlarıyla listelenir; sürüm yükseltme ve birleştirme gürültüsü atlanır.
//
//   node .github/scripts/release-notes.mjs v1.5.0   → Markdown, stdout'a
//
// Hem GitHub sürüm sayfasında hem uygulamanın güncelleme penceresinde
// (latest.json → notes) bu metin görünür.

import {execFileSync} from 'node:child_process';

const git = (...args) => execFileSync('git', args, {encoding: 'utf8'}).trim();

const current = process.argv[2];
if (!current) {
  console.error('kullanım: release-notes.mjs <etiket>');
  process.exit(1);
}

// The newest v* tag before this one that is part of HEAD's history.
const previous = git('tag', '--merged', 'HEAD', '--sort=-v:refname', '--list', 'v*')
  .split('\n')
  .map(t => t.trim())
  .find(t => t && t !== current);

const range = previous ? `${previous}..HEAD` : 'HEAD';
const SEP = '\u001e';
const FIELD = '\u001f';
const log = git('log', '--first-parent', `--pretty=%H${FIELD}%s${FIELD}%b${SEP}`, range);

// Commits that only touch docs, the website or CI mean nothing to someone updating the app.
const NOT_APP = /^(.*\.md|docs\/.*|site\/.*|\.github\/.*|LICENSE)$/i;
const touchesApp = hash =>
  git('diff-tree', '--no-commit-id', '--name-only', '-r', hash)
    .split('\n')
    .some(f => f && !NOT_APP.test(f));

// Noise: version bumps, merges of main into a branch, CI-only chores.
const SKIP = [
  /^sürüm \d+\.\d+\.\d+$/i,
  /^bump version/i,
  /^update version/i,
  /^chore: package\.json sürümünü/i,
  /^merge (remote-tracking )?branch /i,
  /^v\d+\.\d+\.\d+$/i,
];

const items = [];
for (const raw of log.split(SEP)) {
  const [hash = '', subject = '', body = ''] = raw.trim().split(FIELD);
  if (!subject) continue;
  const pr = /^Merge pull request #(\d+) from /.exec(subject);
  if (pr) {
    // GitHub puts the PR title on the first non-empty line of the merge commit body.
    const title = body.split('\n').map(l => l.trim()).find(Boolean);
    if (title) items.push(`- ${title} (#${pr[1]})`);
    continue;
  }
  if (SKIP.some(re => re.test(subject.trim())) || !touchesApp(hash)) continue;
  items.push(`- ${subject.trim()}`);
}

const lines = [];
lines.push(items.length ? 'Bu sürümde:' : 'Hata düzeltmeleri ve küçük iyileştirmeler.');
lines.push(...items.slice(0, 25));
if (items.length > 25) lines.push(`- …ve ${items.length - 25} değişiklik daha`);
if (previous) {
  lines.push('');
  lines.push(`Tüm değişiklikler: https://github.com/${process.env.GITHUB_REPOSITORY ?? 'zersjs/ozgurceizle'}/compare/${previous}...${current}`);
}
process.stdout.write(lines.join('\n') + '\n');
