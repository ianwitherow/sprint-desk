import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DATA_DIR, getPat, loadConfig } from './config.js';

// What the saved token can do (Ado.tokenScopes), kept so the app can hide what won't work (no Code scope, no pushes
// panel) without probing Azure DevOps on every load. Kept per token and place: a new token, organization or project
// starts fresh. Rechecked in the background once it's old, and whenever Settings checks the scopes.
const FILE = path.join(DATA_DIR, 'capabilities.json');
const FRESH_MS = 12 * 3600000;
let saved;
let running = null;

const keyOf = (cfg, pat) => createHash('sha256').update(`${cfg.org}\n${cfg.project}\n${pat}`).digest('hex').slice(0, 16);

function load() {
  if (saved === undefined) {
    try {
      saved = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    } catch {
      saved = null;
    }
  }
  return saved;
}

/** The scope check's answer as flags: read, write, code, project, release, build, environment, wiki. */
const flags = (scopes) => {
  const ok = (id) => !!scopes.find((s) => s.id === id)?.ok;
  return { read: ok('work-read'), write: ok('work-write'), code: ok('code'), project: ok('project'), release: ok('release'), build: ok('build'), environment: ok('environment'), wiki: ok('wiki') };
};

/** Keeps a scope check's result (from Settings, or the connect form's check of a token about to be saved). */
export function rememberScopes(cfg, pat, result) {
  saved = { key: keyOf(cfg, pat), checkedAt: result.checkedAt || new Date().toISOString(), can: flags(result.scopes || []) };
  try {
    fs.writeFileSync(FILE, JSON.stringify(saved, null, 2) + '\n');
  } catch {}
  return saved;
}

/** True when the last check of the saved token found it can read work items but not change them. */
export function cannotWrite() {
  const have = load();
  if (!have?.can || have.can.write) return false;
  try {
    return have.key === keyOf(loadConfig(), getPat());
  } catch {
    return false;
  }
}

/**
 * { can, checkedAt } for the saved token. can is null when it couldn't be checked (no token, Azure DevOps unreachable),
 * which the app reads as "assume it works", as it did before.
 */
export async function capabilities(ado) {
  let pat;
  try {
    pat = ado.pat || getPat();
  } catch {
    return { can: null, checkedAt: null };
  }
  const key = keyOf(ado.cfg, pat);
  const check = () =>
    (running ??= ado
      .tokenScopes()
      .then((r) => rememberScopes(ado.cfg, pat, r))
      .finally(() => (running = null)));
  const have = load();
  if (have?.key === key) {
    // A token missing something is checked hourly, so a scope added in Azure DevOps turns its features on soon after.
    // One from before Build was checked is checked again now.
    const fresh = !('build' in (have.can || {})) ? 0 : Object.values(have.can || {}).every(Boolean) ? FRESH_MS : 3600000;
    if (Date.now() - new Date(have.checkedAt).getTime() > fresh) check().catch(() => {});
    return { can: have.can, checkedAt: have.checkedAt };
  }
  try {
    const fresh = await check();
    return { can: fresh.can, checkedAt: fresh.checkedAt };
  } catch {
    return { can: null, checkedAt: null };
  }
}
