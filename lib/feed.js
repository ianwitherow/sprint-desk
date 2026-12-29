import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, loadConfig } from './config.js';

// Sprint changes, comments, attachments and the user's own reminders for the bell, kept until the user dismisses them.
const FEED_PATH = path.join(DATA_DIR, 'feed.json');
const KEEP_DISMISSED_DAYS = 30;
// State changes add up: enough for a few weeks of a team's.
const MAX_EVENTS = 1000;

export function loadFeed() {
  try {
    const f = JSON.parse(fs.readFileSync(FEED_PATH, 'utf8'));
    return { teams: f.teams || {}, events: f.events || [], stages: f.stages || {} };
  } catch {
    return { teams: {}, events: [], stages: {} };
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
  if (e.parts) return [...new Set(e.parts.flatMap(settingKeys))];
  if (!e.kind || e.kind === 'added' || e.kind === 'removed') {
    // Something you made outside the team's sprint and backlog: only Your own changes covers it.
    if (e.elsewhere) return ['own'];
    return e.forMe ? [e.backlog ? 'backlog' : 'added', 'assigned'] : [e.backlog ? 'backlog' : 'added'];
  }
  if (['assigned', 'mention', 'attachment', 'reminder', 'prCreated', 'prMerged', 'prDeployed', 'prReview', 'state', 'reassigned', 'stage'].includes(e.kind)) return [e.kind];
  return [e.reason === 'assigned' ? 'commentMine' : 'commentSprint'];
}

const OWN_KINDS = new Set(['added', 'removed', 'assigned', 'state', 'reassigned', 'prReview']);
/**
 * A change you made to work (or Claude did, with your token): Settings' "Your own changes" row decides whether it
 * shows. Reminders and your pull requests are yours too, but have rows of their own. Feed.jsx keeps a copy.
 */
export const ownChange = (e) => !!e.mine && OWN_KINDS.has(e.kind || 'added');

/** Whether Settings currently wants this event in the feed (turning a kind off also hides ones already collected). */
function wanted(e, kinds) {
  if (e.kind === 'attachment' && e.reason !== 'assigned') return false;
  if (ownChange(e) && kinds.own === false) return false;
  return settingKeys(e).some((k) => (k === 'commentSprint' ? kinds[k] === true : kinds[k] !== false));
}

// One person's updates to one item this close together read as one entry.
const SQUASH_MS = 2 * 3600000;
// Which update leads a squashed entry; removals always stand alone. A state change or a hand-off folds into the rest
// (the entry keeps the state it ended in, and who it went to).
const LEAD = ['added', 'assigned', 'mention', 'comment', 'attachment', 'state', 'reassigned'];
const kindOf = (e) => e.kind || 'added';

/**
 * Folds one person's updates to one item within a couple of hours into one entry: creating a task and assigning it to
 * you, assigning it with a comment, a comment with its files. The most telling update leads; the entry keeps every
 * part's id in `ids`, its comments and files in `comments` and `files`, and `assignedYou` when an assignment folded
 * into a sprint add. Dismissed and undismissed updates don't mix.
 */
export function squash(events) {
  const open = new Map();
  const clusters = [];
  for (const e of [...events].sort((a, b) => a.at.localeCompare(b.at))) {
    const key = LEAD.includes(kindOf(e)) && `${e.itemId}|${e.by?.id}|${!!e.dismissed}`;
    const c = key && open.get(key);
    if (c && Date.parse(e.at) - Date.parse(c[0].at) <= SQUASH_MS) {
      c.push(e);
      continue;
    }
    clusters.push([e]);
    if (key) open.set(key, clusters.at(-1));
  }
  return clusters.map(combine).sort((a, b) => b.at.localeCompare(a.at));
}

function combine(parts) {
  if (parts.length === 1) return parts[0];
  const lead = parts.reduce((a, b) => (LEAD.indexOf(kindOf(b)) < LEAD.indexOf(kindOf(a)) ? b : a));
  const states = parts.filter((e) => e.kind === 'state');
  const hands = parts.filter((e) => e.kind === 'reassigned');
  return {
    ...lead,
    // Several moves read as one, from where it started to where it ended; likewise hand-offs.
    ...(lead.kind === 'state' ? { from: states[0].from, to: states.at(-1).to } : {}),
    ...(lead.kind === 'reassigned' ? { from: hands[0].from, to: hands.at(-1).to, fromYou: hands.some((e) => e.fromYou) } : {}),
    ...(states.length && lead.kind !== 'state' ? { stateTo: states.at(-1).to } : {}),
    ...(hands.length && lead.kind !== 'reassigned' ? { handedTo: hands.at(-1).to } : {}),
    ids: parts.map((e) => e.id),
    parts: parts.map((e) => ({ id: e.id, kind: kindOf(e), reason: e.reason, forMe: e.forMe, backlog: e.backlog, elsewhere: e.elsewhere })),
    at: parts.at(-1).at,
    seen: parts.every((e) => e.seen),
    dismissed: parts.reduce((d, e) => (e.dismissed > d ? e.dismissed : d), lead.dismissed),
    assignedYou: kindOf(lead) === 'added' && parts.some((e) => e.kind === 'assigned'),
    comments: parts.filter((e) => e.kind === 'comment' || e.kind === 'mention').map(({ id, kind, text, at }) => ({ id, kind, text, at })),
    files: parts.filter((e) => e.kind === 'attachment').map((e) => e.attachment),
  };
}

/**
 * What the dashboard shows: entries newest first (see squash), plus when each team was last checked. Dismissed ones
 * stay in (with `dismissed` set): dismissing takes an update off the bell, while Focus's "On the team" stream keeps
 * showing it.
 */
export function feedView() {
  const f = loadFeed();
  const kinds = loadConfig().notifyKinds || {};
  const events = squash(f.events.filter((e) => wanted(e, kinds)));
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

/**
 * Adds reminders that came due (worklog.js takeDueReminders) as feed events, at the time they were set for. They're
 * yours, so they have no author: `mine` stands in for one. Returns the new events.
 */
export function addReminders(due) {
  if (!due.length) return [];
  const f = loadFeed();
  const fresh = [];
  for (const r of due) {
    const e = {
      id: `reminder-${r.itemId}-${r.noteId}-${Date.parse(r.at)}`,
      kind: 'reminder',
      itemId: r.itemId,
      item: { id: r.itemId, title: r.title || `#${r.itemId}`, type: r.type || null },
      at: r.at,
      noteId: r.noteId,
      text: r.text,
      mine: true,
      by: null,
    };
    if (f.events.some((x) => x.id === e.id)) continue;
    f.events.push(e);
    fresh.push(e);
  }
  saveFeed(f);
  return fresh;
}

/** Adds events found elsewhere (your pull requests, lib/prwatch.js), skipping ones already there. Returns the new ones. */
export function addEvents(events) {
  if (!events.length) return [];
  const f = loadFeed();
  const fresh = events.filter((e) => !f.events.some((x) => x.id === e.id));
  f.events.push(...fresh);
  saveFeed(f);
  return fresh;
}

/**
 * Which tracked-branch stages each item had reached at a team's last look ({ [id]: ['base', 'production'] }), or null
 * before the first look. The sprint check announces what's new since (server.js stageChanges).
 */
export function stagesSeen(team) {
  return loadFeed().stages[team] || null;
}
export function saveStagesSeen(team, seen) {
  const f = loadFeed();
  // The most recently looked-at items, so it doesn't grow without end.
  f.stages[team] = Object.fromEntries(Object.entries(seen).slice(-3000));
  saveFeed(f);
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
