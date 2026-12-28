import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

// The user's private "what I'm working on" lanes. Never written to Azure DevOps.
const FOCUS_PATH = path.join(DATA_DIR, 'focus.json');
const LANES = ['now', 'next'];
const LOG_LIMIT = 200;
const NOW_LIMIT = 3;

export function loadFocus() {
  try {
    const f = JSON.parse(fs.readFileSync(FOCUS_PATH, 'utf8'));
    return { now: f.now || [], next: f.next || [], log: f.log || [] };
  } catch {
    return { now: [], next: [], log: [] };
  }
}

/**
 * Saves the lanes as ordered id lists. An item keeps its "since" time while it stays in the same lane.
 * Leaving Now appends a { id, start, end } entry to the log, which standup summaries read.
 * `patch.moved` ({ [id]: { from, to } }) records a state change an automation made as the item went into its lane,
 * so taking it out of Up Next can put it back. It stays with the item while it stays in the lane.
 */
export function saveFocus(patch) {
  const prev = loadFocus();
  const at = new Date().toISOString();
  const next = { log: prev.log };
  const seen = new Set();
  for (const lane of LANES) {
    const ids = Array.isArray(patch[lane]) ? patch[lane] : prev[lane].map((e) => e.id);
    next[lane] = [];
    for (const raw of ids) {
      const id = Number(raw);
      if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
      seen.add(id);
      const was = prev[lane].find((e) => e.id === id);
      const m = patch.moved?.[id] ?? patch.moved?.[raw];
      const moved = m && typeof m.from === 'string' && typeof m.to === 'string' ? { from: m.from.slice(0, 100), to: m.to.slice(0, 100) } : was?.moved;
      // `since` (Undo) puts back when an item was pinned, as if it had never left.
      const back = patch.since?.[id] ?? patch.since?.[raw];
      const since = was?.since || (typeof back === 'string' && !Number.isNaN(Date.parse(back)) ? back : at);
      next[lane].push({ id, since, ...(moved ? { moved } : {}) });
    }
  }
  for (const e of prev.now) {
    if (!next.now.some((n) => n.id === e.id)) next.log.push({ id: e.id, start: e.since, end: at });
  }
  // An item back in Now from its old start wasn't away: drop the stretch logged when it left.
  for (const e of next.now) {
    if (e.since !== at && !prev.now.some((p) => p.id === e.id)) next.log = next.log.filter((l) => !(l.id === e.id && l.start === e.since));
  }
  next.log = next.log.slice(-LOG_LIMIT);
  fs.writeFileSync(FOCUS_PATH, JSON.stringify(next, null, 2) + '\n');
  return next;
}

/** Pins id to a lane (moving it if already pinned). Used by the MCP; the dashboard sends whole lanes. */
export function pinItem(id, lane = 'now', moved = null) {
  const f = loadFocus();
  const lanes = { now: f.now.map((e) => e.id).filter((x) => x !== id), next: f.next.map((e) => e.id).filter((x) => x !== id) };
  lanes[lane === 'next' ? 'next' : 'now'].push(id);
  // Now holds up to three items, like the dashboard; older extras move to the top of Next.
  if (lanes.now.length > NOW_LIMIT) lanes.next.unshift(...lanes.now.splice(NOW_LIMIT - 1, lanes.now.length - NOW_LIMIT));
  return saveFocus(moved ? { ...lanes, moved: { [id]: moved } } : lanes);
}

export function unpinItem(id) {
  const f = loadFocus();
  return saveFocus({ now: f.now.map((e) => e.id).filter((x) => x !== id), next: f.next.map((e) => e.id).filter((x) => x !== id) });
}
