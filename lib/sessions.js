import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

// Claude Code sessions linked to work items. Each session's MCP process writes only its own file
// (sessions/<sessionId>.json), so concurrent sessions never race. The dashboard reads them all.
export const SESSIONS_DIR = path.join(DATA_DIR, 'sessions');
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** No heartbeat for this long means the session (or its MCP) is gone. */
export const CLOSED_AFTER_MS = 2 * 60 * 1000;
/** Open but no new transcript activity for this long counts as idle. */
export const IDLE_AFTER_MS = 30 * 60 * 1000;
const KEEP_MS = 120 * 86400000;

export const isSessionId = (id) => ID_RE.test(id || '');
export const sessionFile = (id) => path.join(SESSIONS_DIR, `${id}.json`);
export const pingFile = (id) => path.join(SESSIONS_DIR, `${id}.ping`);

export function readSession(id) {
  try {
    return JSON.parse(fs.readFileSync(sessionFile(id), 'utf8'));
  } catch {
    return null;
  }
}

export function writeSession(rec) {
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
  const tmp = `${sessionFile(rec.id)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(rec, null, 2) + '\n');
  fs.renameSync(tmp, sessionFile(rec.id));
}

export function statusOf(rec, now = Date.now()) {
  if (rec.endedAt || now - new Date(rec.lastSeen).getTime() > CLOSED_AFTER_MS) return 'closed';
  if (now - new Date(rec.lastActivity || rec.lastSeen).getTime() > IDLE_AFTER_MS) return 'idle';
  return 'active';
}

/** All sessions, newest activity first, with a computed status. Prunes ones older than four months. */
export function listSessions() {
  let names = [];
  try {
    names = fs.readdirSync(SESSIONS_DIR).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const now = Date.now();
  const out = [];
  for (const n of names) {
    const rec = readSession(n.slice(0, -5));
    if (!rec) continue;
    if (now - new Date(rec.lastSeen).getTime() > KEEP_MS) {
      fs.rmSync(sessionFile(rec.id), { force: true });
      continue;
    }
    out.push({ ...rec, status: statusOf(rec, now) });
  }
  return out.sort((a, b) => (b.lastActivity || b.lastSeen).localeCompare(a.lastActivity || a.lastSeen));
}

/** Asks the session's MCP to make its terminal tab ring and show progress, so it is easy to spot. */
export function pingSession(id) {
  if (!isSessionId(id)) throw Object.assign(new Error('Bad session id'), { status: 400 });
  const rec = readSession(id);
  if (!rec || statusOf(rec) === 'closed') throw Object.assign(new Error('That session is no longer open.'), { status: 409 });
  fs.writeFileSync(pingFile(id), new Date().toISOString());
  return { ok: true };
}

/** Deletes a session's record. `session` is the record as it was, for restoreSession (Undo). */
export function forgetSession(id) {
  if (!isSessionId(id)) throw Object.assign(new Error('Bad session id'), { status: 400 });
  const session = readSession(id);
  fs.rmSync(sessionFile(id), { force: true });
  fs.rmSync(pingFile(id), { force: true });
  return { ok: true, session };
}

/** Writes back a record forgetSession deleted, unless the session has written a newer one since. */
export function restoreSession(session) {
  if (!isSessionId(session?.id)) throw Object.assign(new Error('Bad session id'), { status: 400 });
  if (!readSession(session.id)) writeSession(session);
  return { ok: true };
}
