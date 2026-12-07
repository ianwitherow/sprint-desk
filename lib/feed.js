import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, loadConfig } from './config.js';

// Sprint changes, comments and attachments for the bell, kept until the user dismisses them.
const FEED_PATH = path.join(DATA_DIR, 'feed.json');
const KEEP_DISMISSED_DAYS = 30;
const MAX_EVENTS = 300;

export function loadFeed() {
  try {
    const f = JSON.parse(fs.readFileSync(FEED_PATH, 'utf8'));
    return { teams: f.teams || {}, events: f.events || [] };
  } catch {
    return { teams: {}, events: [] };
  }
}

function saveFeed(f) {
  const cutoff = new Date(Date.now() - KEEP_DISMISSED_DAYS * 86400000).toISOString();
  f.events = f.events.filter((e) => !e.dismissed || e.dismissed > cutoff).slice(-MAX_EVENTS);
  fs.writeFileSync(FEED_PATH, JSON.stringify(f, null, 2) + '\n');
  return f;
}

/**
 * The Settings rows an event falls under. A sprint move of an item assigned to you, made by someone else,
 * counts both as a sprint change and as work assigned to you. Feed.jsx keeps a copy for deciding notifications.
 */
export function settingKeys(e) {
  if (!e.kind || e.kind === 'added' || e.kind === 'removed') return e.forMe ? ['added', 'assigned'] : ['added'];
  if (e.kind === 'assigned' || e.kind === 'mention' || e.kind === 'attachment') return [e.kind];
  return [e.reason === 'assigned' ? 'commentMine' : 'commentSprint'];
}

/** Whether Settings currently wants this event in the feed (turning a kind off also hides ones already collected). */
function wanted(e, kinds) {
  if (e.kind === 'attachment' && e.reason !== 'assigned') return false;
  return settingKeys(e).some((k) => (k === 'commentSprint' ? kinds[k] === true : kinds[k] !== false));
}

/**
 * What the dashboard shows: events newest first, plus when each team was last checked. Dismissed events stay in (with
 * `dismissed` set): dismissing takes an update off the bell, while Focus's "On the team" stream keeps showing it.
 */
export function feedView() {
  const f = loadFeed();
  const kinds = loadConfig().notifyKinds || {};
  const events = f.events.filter((e) => wanted(e, kinds)).sort((a, b) => b.at.localeCompare(a.at));
  return {
    events,
    unseen: events.filter((e) => !e.seen && !e.dismissed).length,
    checked: Object.fromEntries(Object.entries(f.teams).map(([t, s]) => [t, { at: s.checkedAt, iteration: s.iterationName }])),
  };
}

export function markSeen() {
  const f = loadFeed();
  for (const e of f.events) e.seen = true;
  saveFeed(f);
  return feedView();
}

export function setDismissed(ids, dismissed) {
  const f = loadFeed();
  const set = new Set(ids);
  const at = new Date().toISOString();
  for (const e of f.events) if (set.has(e.id)) e.dismissed = dismissed ? at : null;
  saveFeed(f);
  return feedView();
}

/**
 * Saves a check: the sprint's current items (the next check compares against them), when activity was last read,
 * and the new events. The first check of a sprint (or a new sprint starting) only records what's there.
 */
export function recordCheck(team, iteration, items, events, { activityAt } = {}) {
  const f = loadFeed();
  const prev = f.teams[team];
  f.teams[team] = {
    iterationId: iteration.id,
    iterationName: iteration.name,
    ids: items.map((i) => i.id),
    checkedAt: new Date().toISOString(),
    activityAt: activityAt || prev?.activityAt || null,
  };
  const fresh = [];
  for (const e of events) {
    if (f.events.some((x) => x.id === e.id)) continue;
    f.events.push(e);
    fresh.push(e);
  }
  saveFeed(f);
  return { baseline: !prev || prev.iterationId !== iteration.id, events: fresh };
}

/** When comments and attachments were last read for a team, or null before the first time. */
export function activitySince(team) {
  return loadFeed().teams[team]?.activityAt || null;
}

/** The ids recorded at the last check, or null when this sprint hasn't been checked yet. */
export function knownIds(team, iterationId) {
  const s = loadFeed().teams[team];
  return s && s.iterationId === iterationId ? new Set(s.ids) : null;
}

export function lastChecked(team) {
  return loadFeed().teams[team]?.checkedAt || null;
}
