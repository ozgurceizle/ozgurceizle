#!/usr/bin/env node
// Çekilen UI ekran görüntülerini `release-assets` orphan dalına yükler ve
// manifest dosyasını canlı raw.githubusercontent.com URL'leriyle günceller.
//
// Kullanım:
//   node .github/scripts/publish-assets.mjs --manifest ui-shots/manifest.json --tag v1.14.0

import {execFileSync} from 'node:child_process';
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

function parseArgs(argv) {
  const opts = {manifest: 'ui-shots/manifest.json', tag: '', branch: 'release-assets'};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--manifest' && argv[i + 1]) opts.manifest = argv[++i];
    else if (argv[i] === '--tag' && argv[i + 1]) opts.tag = argv[++i];
    else if (argv[i] === '--branch' && argv[i + 1]) opts.branch = argv[++i];
  }
  if (!opts.tag) {
    console.error('kullanım: publish-assets.mjs --manifest <json> --tag <vX.Y.Z>');
    process.exit(1);
  }
  return opts;
}

const run = (cmd, args, cwd) => execFileSync(cmd, args, {cwd, encoding: 'utf8', stdio: 'pipe'}).trim();

const opts = parseArgs(process.argv.slice(2));
const manifestPath = resolve(opts.manifest);
if (!existsSync(manifestPath)) {
  process.stdout.write('0\n');
  process.exit(0);
}

const items = JSON.parse(readFileSync(manifestPath, 'utf8'));
if (!Array.isArray(items) || items.length === 0) {
  process.stdout.write('0\n');
  process.exit(0);
}

const originUrl = run('git', ['remote', 'get-url', 'origin'], process.cwd());
const tmp = mkdtempSync(join(tmpdir(), 'release-assets-'));

try {
  run('git', ['init'], tmp);
  run('git', ['config', 'user.name', 'github-actions[bot]'], tmp);
  run('git', ['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com'], tmp);
  run('git', ['remote', 'add', 'origin', originUrl], tmp);

  let hasExtraHeader = false;
  try {
    const lines = run('git', ['config', '--local', '--get-regexp', '^http\\..*\\.extraheader$'], process.cwd())
      .split('\n')
      .filter(Boolean);
    for (const line of lines) {
      const idx = line.indexOf(' ');
      if (idx > 0) {
        run('git', ['config', line.slice(0, idx), line.slice(idx + 1)], tmp);
        hasExtraHeader = true;
      }
    }
  } catch {
    // No repo-local extraheader; fall back to env token below.
  }
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
  if (!hasExtraHeader && token && originUrl.startsWith('https://github.com/')) {
    const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
    run('git', ['config', 'http.https://github.com/.extraheader', `AUTHORIZATION: basic ${basic}`], tmp);
  }

  try {
    run('git', ['fetch', '--depth=1', 'origin', opts.branch], tmp);
    run('git', ['checkout', '-B', opts.branch, 'FETCH_HEAD'], tmp);
  } catch {
    run('git', ['checkout', '--orphan', opts.branch], tmp);
  }

  const safeTag = opts.tag.replace(/[^a-zA-Z0-9._-]/g, '-');
  const destDir = join(tmp, 'shots', safeTag);
  mkdirSync(destDir, {recursive: true});

  for (const item of items) {
    const src = resolve(item.file);
    if (!existsSync(src)) continue;
    copyFileSync(src, join(destDir, item.fileName));
  }

  run('git', ['add', `shots/${safeTag}`], tmp);
  const status = run('git', ['status', '--porcelain'], tmp);
  if (status) {
    run('git', ['commit', '-m', `UI sürüm görselleri: ${opts.tag}`], tmp);
    run('git', ['push', 'origin', `HEAD:refs/heads/${opts.branch}`], tmp);
  }

  const repo = process.env.GITHUB_REPOSITORY ?? 'ozgurceizle/ozgurceizle';
  const sha = run('git', ['rev-parse', '--short', 'HEAD'], tmp);
  const updated = items.map(item => ({
    ...item,
    url: `https://raw.githubusercontent.com/${repo}/${opts.branch}/shots/${safeTag}/${item.fileName}?v=${sha}`,
  }));
  writeFileSync(manifestPath, JSON.stringify(updated, null, 2) + '\n');
  process.stdout.write(`${updated.length}\n`);
} finally {
  rmSync(tmp, {recursive: true, force: true});
}
