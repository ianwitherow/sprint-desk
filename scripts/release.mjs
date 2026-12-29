#!/usr/bin/env node
// Starts a release: npm run release -- <version|patch|minor|major>
//
// Checks that main is clean and matches origin/main, sets the version in package.json (and package-lock.json),
// commits "Release v<version>", tags it v<version> and pushes both. The tag starts .github/workflows/release.yml,
// which builds Sprint-Desk-Setup.exe, sprint-desk.tar.gz and install.sh and publishes them on GitHub.
// See docs/RELEASING.md.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

const pkgFile = path.join(root, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
const current = pkg.version;
const arg = process.argv[2];
if (!arg) fail(`Usage: npm run release -- <version|patch|minor|major>   (now ${current})`);

const [major, minor, patch] = current.split('.').map(Number);
const version = arg === 'patch' ? `${major}.${minor}.${patch + 1}` : arg === 'minor' ? `${major}.${minor + 1}.0` : arg === 'major' ? `${major + 1}.0.0` : arg.replace(/^v/, '');
if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`${arg} isn't a version like 1.2.3.`);
const cmp = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};
const tag = `v${version}`;

if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main') fail('Release from main.');
if (git('status', '--porcelain')) fail('Commit or stash your changes first.');
git('fetch', '--quiet', '--tags', 'origin');
// The first release may be the version package.json already has.
const first = !git('tag', '--list', 'v*');
if (cmp(version, current) < 0 || (cmp(version, current) === 0 && !first)) fail(`${version} isn't newer than ${current}.`);
if (git('rev-parse', 'HEAD') !== git('rev-parse', 'origin/main')) fail('main and origin/main differ: pull or push first.');
if (git('tag', '--list', tag)) fail(`${tag} already exists.`);

if (version !== current) {
  pkg.version = version;
  fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n');
  const lockFile = path.join(root, 'package-lock.json');
  if (fs.existsSync(lockFile)) {
    const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    lock.version = version;
    if (lock.packages?.['']) lock.packages[''].version = version;
    fs.writeFileSync(lockFile, JSON.stringify(lock, null, 2) + '\n');
  }
  git('add', 'package.json', ...(fs.existsSync(lockFile) ? ['package-lock.json'] : []));
  git('commit', '--quiet', '-m', `Release ${tag}`);
}
git('tag', '-a', tag, '-m', `Sprint Desk ${version}`);
git('push', '--atomic', 'origin', 'main', tag);

const repo = /github:(.+)$/.exec(pkg.repository || '')?.[1];
console.log(`Released ${tag}. The build is under way${repo ? `: https://github.com/${repo}/actions` : ''}`);
