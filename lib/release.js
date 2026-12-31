import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { APP_DIR, VERSION } from './config.js';

// Sprint Desk's releases on GitHub, and installing their parts: used by the update check (lib/updates.js) and by the
// macOS / Linux installer (install/setup.mjs). Nothing about the user is sent: requests name only the program and its
// version.

/** owner/repo, from package.json's repository field. */
export const REPO = (() => {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'package.json'), 'utf8')).repository;
    const m = /github\.com[/:]([^/]+\/[^/.#]+)|^(?:github:)?([\w.-]+\/[\w.-]+)$/.exec(typeof r === 'string' ? r : r?.url || '');
    return m?.[1] || m?.[2] || 'ianwitherow/sprint-desk';
  } catch {
    return 'ianwitherow/sprint-desk';
  }
})();

// Each release carries these, under these exact names (scripts/release-build.mjs makes them).
export const ASSETS = { setup: 'Sprint-Desk-Setup.exe', tarball: 'sprint-desk.tar.gz', script: 'install.sh' };
export const REPO_PAGE = `https://github.com/${REPO}`;
export const LATEST_PAGE = `${REPO_PAGE}/releases/latest`;

const AGENT = `SprintDesk/${VERSION}`;

/** -1, 0 or 1. Versions are major.minor.patch with an optional -prerelease (which sorts before the release). */
export function compareVersions(a, b) {
  const parse = (v) => {
    const [main, pre = ''] = String(v || '0').replace(/^v/, '').split('-', 2);
    return { n: main.split('.').map((x) => Number(x) || 0), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if ((x.n[i] || 0) !== (y.n[i] || 0)) return (x.n[i] || 0) < (y.n[i] || 0) ? -1 : 1;
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

function assetOf(r, name) {
  const a = (r.assets || []).find((x) => x.name === name);
  if (!a || !/^https:\/\//.test(a.browser_download_url)) return null;
  // GitHub lists a SHA-256 for assets uploaded since 2025 ("sha256:<hex>").
  const sha256 = /^sha256:([0-9a-f]{64})$/i.exec(a.digest || '')?.[1]?.toLowerCase() || null;
  return { url: a.browser_download_url, size: a.size || 0, sha256 };
}

/** What a GitHub release says about itself, in the shape the app uses. */
export function parseRelease(r) {
  return {
    version: String(r.tag_name || '').replace(/^v/, ''),
    tag: r.tag_name,
    name: r.name || r.tag_name,
    notes: r.body || '',
    url: r.html_url,
    publishedAt: r.published_at,
    setup: assetOf(r, ASSETS.setup),
    tarball: assetOf(r, ASSETS.tarball),
  };
}

export class UpdateError extends Error {
  status = 400;
}

/**
 * The latest release. With the ETag of an earlier answer, an unchanged one comes back as { notModified: true }, which
 * GitHub doesn't count against its 60-an-hour limit for unauthenticated requests.
 */
export async function fetchLatest(etag) {
  let res;
  try {
    res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': AGENT, ...(etag ? { 'If-None-Match': etag } : {}) },
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    throw new UpdateError(`Couldn't reach GitHub (${e.cause?.code || e.message}).`);
  }
  if (res.status === 304) return { notModified: true, etag };
  if (res.status === 404) throw new UpdateError('No releases of Sprint Desk are published yet.');
  if (res.status === 403 || res.status === 429) throw new UpdateError('GitHub is turning away requests from this network for now. Try again in an hour.');
  if (!res.ok) throw new UpdateError(`GitHub answered ${res.status}.`);
  return { release: parseRelease(await res.json()), etag: res.headers.get('etag') };
}

/** The release tagged `tag` (v1.2.0), or null when there's none (a version not released yet, run from source). */
export async function fetchRelease(tag) {
  let res;
  try {
    res = await fetch(`https://api.github.com/repos/${REPO}/releases/tags/${encodeURIComponent(tag)}`, {
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': AGENT },
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    throw new UpdateError(`Couldn't reach GitHub (${e.cause?.code || e.message}).`);
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new UpdateError(`GitHub answered ${res.status}.`);
  return parseRelease(await res.json());
}

/**
 * Downloads url to file, through file.part: checked against the size and SHA-256 when they're known, so a broken or cut
 * off download is never used. onProgress(got, total).
 */
export async function download(url, file, { size = 0, sha256 = null, onProgress } = {}) {
  const res = await fetch(url, { headers: { 'User-Agent': AGENT, Accept: 'application/octet-stream' }, signal: AbortSignal.timeout(10 * 60000) });
  if (!res.ok || !res.body) throw new UpdateError(`The download failed (${res.status}).`);
  const total = Number(res.headers.get('content-length')) || size;
  const part = `${file}.part`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const out = fs.createWriteStream(part);
  const hash = crypto.createHash('sha256');
  let got = 0;
  try {
    for await (const chunk of res.body) {
      hash.update(chunk);
      got += chunk.length;
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
      onProgress?.(got, total);
    }
    await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
  } catch (e) {
    out.destroy();
    fs.rmSync(part, { force: true });
    throw new UpdateError(`The download failed (${e.message}).`);
  }
  const digest = hash.digest('hex');
  const problem = size && got !== size ? `it is ${got} bytes, GitHub lists ${size}` : sha256 && digest !== sha256 ? "its SHA-256 doesn't match" : null;
  if (problem) {
    fs.rmSync(part, { force: true });
    throw new UpdateError(`The download looks wrong (${problem}), so it wasn't used. Try again.`);
  }
  fs.renameSync(part, file);
  return { file, sha256: digest, size: got };
}

/** Runs tar (on macOS, Linux and Windows 10+). */
export function untar(file, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const r = spawnSync('tar', ['-xzf', file, '-C', dir], { encoding: 'utf8' });
  if (r.status !== 0) throw new UpdateError(`Couldn't unpack ${path.basename(file)}: ${(r.stderr || r.error?.message || '').trim()}`);
}

/** The official Node.js build for this computer (macOS and Linux; Setup fetches Windows' own). */
export function nodeBuild(version, platform = process.platform, arch = process.arch) {
  const os = { darwin: 'darwin', linux: 'linux' }[platform];
  const cpu = { x64: 'x64', arm64: 'arm64' }[arch];
  if (!os || !cpu) return null;
  const name = `node-v${version}-${os}-${cpu}`;
  return { name, url: `https://nodejs.org/dist/v${version}/${name}.tar.gz`, sums: `https://nodejs.org/dist/v${version}/SHASUMS256.txt` };
}

/**
 * Makes root/node point at Node `version`, fetching it into root/runtime first when it isn't there. The link changes in
 * one step, so a server still running on the old one keeps going until it restarts. Returns false when there's no
 * official build for this computer.
 */
export async function ensureNode(root, version, log = () => {}) {
  const build = nodeBuild(version);
  if (!build) return false;
  const dir = path.join(root, 'runtime', build.name);
  if (!fs.existsSync(path.join(dir, 'bin', 'node'))) {
    log(`Getting Node.js ${version}`);
    const sumsRes = await fetch(build.sums, { headers: { 'User-Agent': AGENT }, signal: AbortSignal.timeout(20000) }).catch(() => null);
    if (!sumsRes?.ok) throw new UpdateError("Couldn't reach nodejs.org for Node.js.");
    const sha256 = new RegExp(`^([0-9a-f]{64})\\s+${build.name}\\.tar\\.gz$`, 'm').exec(await sumsRes.text())?.[1];
    if (!sha256) throw new UpdateError(`nodejs.org lists no ${build.name}.tar.gz.`);
    const tmp = path.join(root, 'runtime', '.download');
    const { file } = await download(build.url, path.join(tmp, `${build.name}.tar.gz`), { sha256 });
    fs.rmSync(path.join(tmp, build.name), { recursive: true, force: true });
    untar(file, tmp);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(path.join(tmp, build.name), dir);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const link = path.join(root, 'node');
  const next = `${link}.next`;
  fs.rmSync(next, { force: true });
  fs.symlinkSync(path.join('runtime', build.name), next);
  fs.renameSync(next, link);
  // Older runtimes nothing points at any more.
  for (const old of fs.readdirSync(path.join(root, 'runtime'))) if (old.startsWith('node-v') && old !== build.name) fs.rmSync(path.join(root, 'runtime', old), { recursive: true, force: true });
  return true;
}

/** The Node.js version a release runs on (release.json, written by scripts/release-build.mjs). */
export function releaseNode(appDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(appDir, 'release.json'), 'utf8')).node || null;
  } catch {
    return null;
  }
}
