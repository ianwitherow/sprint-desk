import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isSessionId, pingFile, readSession, writeSession } from './sessions.js';

// Runs inside the MCP process of one Claude Code session. Claude Code passes the session id, project dir
// and (in Windows Terminal) the tab's WT_SESSION in the environment; the parent process is `claude`.
const env = process.env;
const id = env.CLAUDE_CODE_SESSION_ID;
const dir = env.CLAUDE_PROJECT_DIR || process.cwd();
const claudePid = Number(env.CLAUDE_PID) || process.ppid;
const HEARTBEAT_MS = 30 * 1000;
const PING_POLL_MS = 2 * 1000;
const RING_MS = 8 * 1000;

let rec = null;

export const sessionAvailable = () => isSessionId(id);

const transcriptPath = () => path.join(os.homedir(), '.claude', 'projects', dir.replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`);

function readSlice(file, size, fromEnd) {
  const fd = fs.openSync(file, 'r');
  try {
    const len = Math.min(size, fs.fstatSync(fd).size);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, fromEnd ? fs.fstatSync(fd).size - len : 0);
    return buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

/** Last activity from the transcript's mtime; title from the first real prompt; branch from the latest record. */
function transcriptInfo() {
  const file = transcriptPath();
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return {};
  }
  const info = { lastActivity: st.mtime.toISOString() };
  try {
    if (!rec?.title) {
      for (const line of readSlice(file, 512 * 1024, false).split('\n')) {
        let d;
        try {
          d = JSON.parse(line);
        } catch {
          continue;
        }
        const text = d.type === 'user' && !d.isMeta && typeof d.message?.content === 'string' ? d.message.content.trim() : '';
        if (text && !text.startsWith('<')) {
          info.title = text.replace(/\s+/g, ' ').slice(0, 160);
          break;
        }
      }
    }
    const tail = readSlice(file, 64 * 1024, true).split('\n').reverse();
    for (const line of tail) {
      const m = line.match(/"gitBranch":"([^"]+)"/);
      if (m) {
        info.branch = m[1];
        break;
      }
    }
  } catch {}
  return info;
}

function beat() {
  if (!rec) return;
  Object.assign(rec, transcriptInfo(), { lastSeen: new Date().toISOString() });
  delete rec.endedAt;
  try {
    writeSession(rec);
  } catch {}
}

/** Bell plus Windows Terminal's progress ring (OSC 9;4) on this session's tab, cleared after a few seconds. */
function ring() {
  let fd;
  try {
    fd = fs.openSync(`/proc/${claudePid}/fd/0`, 'w');
    fs.writeSync(fd, '\x07\x1b]9;4;3;0\x07');
  } catch {
    return;
  }
  setTimeout(() => {
    try {
      fs.writeSync(fd, '\x1b]9;4;0;0\x07');
      fs.closeSync(fd);
    } catch {}
  }, RING_MS).unref();
}

function checkPing() {
  if (!rec) return;
  const f = pingFile(id);
  if (!fs.existsSync(f)) return;
  fs.rmSync(f, { force: true });
  ring();
}

function ensure() {
  if (rec) return rec;
  rec = readSession(id) || { id, startedAt: new Date().toISOString(), items: [] };
  Object.assign(rec, { dir, wtSession: env.WT_SESSION || rec.wtSession || null, distro: env.WSL_DISTRO_NAME || rec.distro || null });
  setInterval(beat, HEARTBEAT_MS).unref();
  setInterval(checkPing, PING_POLL_MS).unref();
  return rec;
}

/** how: 'linked' (Claude said this session works on it) or 'viewed' (looked it up). 'linked' wins. */
export function linkItems(items, { how = 'linked', note } = {}) {
  if (!sessionAvailable() || !items.length) return false;
  ensure();
  const at = new Date().toISOString();
  for (const { id: wid, title } of items) {
    const ex = rec.items.find((i) => i.id === wid);
    // `since`: when this session started working on it (a lookup turning into work counts from then).
    if (ex) {
      if (how === 'linked' && ex.how !== 'linked') ex.since = at;
      if (how === 'linked') ex.how = 'linked';
      ex.at = at;
      if (title) ex.title = title;
    } else rec.items.push({ id: wid, how, at, title: title || null, ...(how === 'linked' ? { since: at } : {}) });
  }
  if (note) rec.note = String(note).slice(0, 200);
  beat();
  return true;
}

export function unlinkItems(ids) {
  if (!sessionAvailable() || (!rec && !readSession(id))) return false;
  ensure();
  rec.items = rec.items.filter((i) => !ids.includes(i.id));
  beat();
  return true;
}

export const currentLinks = () => (rec || readSession(id))?.items || [];

export const sessionId = () => (sessionAvailable() ? id : null);

/** When this session started working on the item, or null if it hasn't linked it. */
export function linkedSince(itemId) {
  const l = currentLinks().find((i) => i.id === itemId && i.how === 'linked');
  return l ? l.since || l.at : null;
}

function end() {
  if (!rec) return;
  rec.endedAt = new Date().toISOString();
  try {
    writeSession(rec);
  } catch {}
}
process.on('exit', end);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(0));
process.stdin.on('end', () => process.exit(0));

// A resumed session that was already linked keeps reporting without needing a new link.
if (sessionAvailable() && readSession(id)) {
  ensure();
  beat();
}
