import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { CACHE_DIR, INSTALL, VERSION, loadConfig } from './config.js';
import { ASSETS, LATEST_PAGE, REPO_PAGE, UpdateError, compareVersions, download, ensureNode, fetchLatest, fetchRelease, releaseNode, untar } from './release.js';

// Settings > Updates. A little after the server starts and then every few hours (Check for updates, on by default),
// this asks GitHub for the latest release and remembers the answer in .cache/updates.json. On Windows, Setup installs
// updates: for an install that runs as the signed-in user (at sign-in, or in a console window) the server downloads
// it and starts it with /update, which stops this server, installs and starts the new one; a service or IIS install
// needs an administrator, so Settings links to Setup instead. An install made by install.sh (macOS, Linux) updates in
// place: the new release is downloaded and checked, unpacked beside the running one as app.next, and the server exits
// with RESTART_CODE; the `sprint-desk run` loop that started it swaps app.next in and starts the new one.

const FILE = path.join(CACHE_DIR, 'updates.json');
const FIRST_CHECK_MS = 60 * 1000;
const TICK_MS = 60 * 60 * 1000;
const EVERY_MS = 6 * 60 * 60 * 1000;
export const RESTART_CODE = 75;

let state = read();
let checking = null;
let installing = null;

function read() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    return {};
  }
}

function write(patch) {
  state = { ...state, ...patch };
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(state, null, 2));
  } catch {}
}

/** Updates from Settings: an install.sh install, or a Windows install that runs as this user (through Setup). */
const viaSetup = () => !!INSTALL && process.platform === 'win32' && INSTALL.scope === 'user';
const inPlace = () => !!INSTALL && (process.platform !== 'win32' || viaSetup());

/** Everything Settings > Updates shows. */
export function updateStatus() {
  const latest = state.release || null;
  return {
    current: VERSION,
    install: INSTALL ? { mode: INSTALL.mode, url: INSTALL.url, scope: INSTALL.scope || null } : null,
    platform: process.platform,
    checks: loadConfig().updateChecks !== false,
    checkedAt: state.checkedAt || null,
    error: state.error || null,
    latest,
    newer: !!latest && compareVersions(latest.version, VERSION) > 0,
    releasesPage: latest?.url || LATEST_PAGE,
    repoPage: REPO_PAGE,
    inPlace: inPlace(),
    installing,
  };
}

/**
 * What's new in the version running: its release's notes ({ version, notes, url, publishedAt }), or null when it has
 * no release. The latest release's when that's this one; else asked of GitHub once and kept.
 */
export async function currentNotes() {
  const pick = (r) => ({ version: VERSION, notes: r.notes || '', url: r.url, publishedAt: r.publishedAt });
  if (state.release?.version === VERSION) return pick(state.release);
  if (state.current?.version === VERSION) return state.current;
  const r = await fetchRelease(`v${VERSION}`);
  if (!r) return null;
  write({ current: pick(r) });
  return state.current;
}

/** Asks GitHub now. Errors are kept with the status rather than thrown. */
export function checkForUpdates() {
  checking ??= (async () => {
    try {
      const r = await fetchLatest(state.release ? state.etag : null);
      write({ checkedAt: new Date().toISOString(), error: null, ...(r.notModified ? {} : { release: r.release, etag: r.etag }) });
    } catch (e) {
      write({ checkedAt: new Date().toISOString(), error: e instanceof UpdateError ? e.message : `The check failed: ${e.message}` });
    } finally {
      checking = null;
    }
    return updateStatus();
  })();
  return checking;
}

/** Starts the background checks (once). */
export function startUpdateChecks() {
  const due = () => loadConfig().updateChecks !== false && !(Date.now() - Date.parse(state.checkedAt || 0) < EVERY_MS);
  setTimeout(() => {
    if (due()) checkForUpdates();
    setInterval(() => due() && checkForUpdates(), TICK_MS).unref();
  }, FIRST_CHECK_MS).unref();
}

/**
 * Downloads the latest release into app.next (and its Node.js, when it needs another), then restarts into it. Resolves
 * once the restart is under way; progress is in updateStatus().installing meanwhile.
 */
export async function installUpdate() {
  if (!inPlace()) throw new UpdateError('This copy updates through Setup.');
  if (installing && !installing.error) throw new UpdateError('An update is already on its way.');
  const latest = state.release;
  if (!latest || compareVersions(latest.version, VERSION) <= 0) throw new UpdateError('There is no newer release to install.');
  if (viaSetup()) return installWithSetup(latest);
  if (!latest.tarball) throw new UpdateError(`Release ${latest.version} has no ${ASSETS.tarball} to install from.`);
  const root = INSTALL.root;
  const staging = path.join(root, '.update');
  installing = { version: latest.version, phase: 'download', got: 0, total: latest.tarball.size };
  try {
    fs.rmSync(staging, { recursive: true, force: true });
    const { file } = await download(latest.tarball.url, path.join(staging, 'sprint-desk.tar.gz'), {
      size: latest.tarball.size,
      sha256: latest.tarball.sha256,
      onProgress: (got, total) => (installing = { ...installing, got, total }),
    });
    installing = { ...installing, phase: 'unpack' };
    untar(file, staging);
    const app = path.join(staging, 'app');
    if (!fs.existsSync(path.join(app, 'server.js'))) throw new UpdateError('The release is missing its app.');
    const node = releaseNode(app);
    if (node && node !== process.versions.node) {
      installing = { ...installing, phase: 'node' };
      await ensureNode(root, node);
    }
    const next = path.join(root, 'app.next');
    fs.rmSync(next, { recursive: true, force: true });
    fs.renameSync(app, next);
    fs.rmSync(staging, { recursive: true, force: true });
    installing = { ...installing, phase: 'restart' };
    // Let this answer reach the page, then hand over to the new release.
    setTimeout(() => process.exit(RESTART_CODE), 400);
    return updateStatus();
  } catch (e) {
    fs.rmSync(staging, { recursive: true, force: true });
    installing = { ...installing, error: e instanceof UpdateError ? e.message : `The update failed: ${e.message}` };
    throw e instanceof UpdateError ? e : new UpdateError(installing.error);
  }
}

/**
 * Windows: downloads Setup (checked like any release file; downloaded here it carries no mark of the web, so
 * SmartScreen doesn't stop it) and starts it with /update. Its window shows the update; the page waits for the new
 * version to answer.
 */
async function installWithSetup(latest) {
  if (!latest.setup) throw new UpdateError(`Release ${latest.version} has no ${ASSETS.setup}.`);
  const dir = path.join(CACHE_DIR, 'updates');
  installing = { version: latest.version, phase: 'download', got: 0, total: latest.setup.size };
  try {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
    const { file } = await download(latest.setup.url, path.join(dir, `Sprint-Desk-Setup-${latest.version}.exe`), {
      size: latest.setup.size,
      sha256: latest.setup.sha256,
      onProgress: (got, total) => (installing = { ...installing, got, total }),
    });
    installing = { ...installing, phase: 'setup' };
    spawn(file, ['/update', `/root=${INSTALL.root}`], { detached: true, stdio: 'ignore', windowsHide: false, cwd: dir }).unref();
    return updateStatus();
  } catch (e) {
    installing = { ...installing, error: e instanceof UpdateError ? e.message : `The update failed: ${e.message}` };
    throw e instanceof UpdateError ? e : new UpdateError(installing.error);
  }
}
