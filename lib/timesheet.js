import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { DATA_DIR } from './config.js';

// The user's private hours log. Never written to Azure DevOps.
//   rows:  { [key]: meta }   key is "wi:<id>" for work items or "label:<lowercase>" for free-text rows. Label rows stay
//     after their hours go, so adding a row can suggest them; `hidden: true` takes one off those suggestions.
//   weeks: { [mondayYmd]: { [key]: { mon..sun|any: hours } } }   "any" = hours not tied to a day
//   timer: { key, start, checkInAt } | null   (checkInAt: when to ask whether it's still running)
//   timers: [{ key, at }]   items recently timed, newest first; one runs (`timer`), the rest wait to be resumed
//   paused: { key, at, carryMs } | null   the timer last paused rather than stopped, so the top bar keeps it ready to
//     resume. Pausing logs the stretch like stopping; each resume starts a new stretch (and a new entry in the log).
//     Hours are kept to 0.01h, so carryMs is what rounding left out (a stretch of a few seconds, say): resuming hands
//     it to the timer (timer.carryMs), and the next stretch logs it, so time adds up exactly across pauses.
//   entries: [{ id, key, at, source, hours, changes: [{ week, slot, delta }], start?, end?, note }]
//     one per logging action, so the Log view can show what was logged when and how; `changes` is exactly what
//     the action did to `weeks`, so deleting an entry can reverse it. source: timer | checkin | quick | grid
const FILE = path.join(DATA_DIR, 'timesheet.json');
export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const SLOTS = new Set([...DAYS, 'any']);

const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const round2 = (h) => Math.round(h * 100) / 100;

export function weekOf(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return ymd(d);
}
export const slotOf = (date) => DAYS[(date.getDay() + 6) % 7];

/** A work item row's meta from an Ado summary: grouped under its nearest Feature, else its Epic, else itself. */
export function itemMeta(s) {
  const chain = [...s.path, { id: s.id, type: s.type, title: s.title }];
  const group = [...chain].reverse().find((a) => a.type === 'Feature') || chain.find((a) => a.type === 'Epic') || { id: s.id, title: s.title };
  return { kind: 'item', id: s.id, title: s.title, type: s.type, group: { id: group.id, title: group.title } };
}

/**
 * When to next ask whether a timer is still running: the check-in interval from `from`, or the next end of day
 * if that comes first. Null when both are turned off. `c` is the config.
 */
export function checkInFrom(from, c) {
  const times = [];
  if (c.timerCheckInHours > 0) times.push(from.getTime() + c.timerCheckInHours * 3600000);
  if (c.timerEndOfDay) {
    const [h, m] = c.timerEndOfDay.split(':').map(Number);
    const eod = new Date(from.getFullYear(), from.getMonth(), from.getDate(), h, m);
    if (eod <= from) eod.setDate(eod.getDate() + 1);
    times.push(eod.getTime());
  }
  return times.length ? new Date(Math.min(...times)).toISOString() : null;
}

function badRequest(msg) {
  return Object.assign(new Error(msg), { status: 400 });
}
function checkWeek(week) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week || '') || new Date(`${week}T00:00:00`).getDay() !== 1) throw badRequest('week must be a Monday (YYYY-MM-DD)');
}
function checkKey(key) {
  if (!/^(wi:\d+|label:.{1,80})$/.test(key || '')) throw badRequest('key must be wi:<id> or label:<text>');
}
function checkSlot(slot) {
  if (!SLOTS.has(slot)) throw badRequest('slot must be mon..sun or any');
}

function read() {
  try {
    const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return { rows: d.rows || {}, weeks: d.weeks || {}, timer: d.timer || null, timers: d.timers || [], paused: d.paused || null, entries: d.entries || [], dismissed: d.dismissed || {} };
  } catch {
    return { rows: {}, weeks: {}, timer: null, timers: [], paused: null, entries: [], dismissed: {} };
  }
}
function write(d) {
  for (const [w, rows] of Object.entries(d.weeks)) if (!Object.keys(rows).length) delete d.weeks[w];
  fs.writeFileSync(FILE, JSON.stringify(d, null, 2) + '\n');
}
function setMeta(d, key, meta) {
  if (meta && typeof meta === 'object') d.rows[key] = { ...(d.rows[key] || {}), ...meta };
}

const SOURCES = new Set(['timer', 'checkin', 'quick', 'grid']);

function addEntry(d, { key, source, changes, start, end }) {
  const hours = round2(changes.reduce((a, c) => a + c.delta, 0));
  if (!hours) return null;
  const entry = { id: randomUUID(), key, at: new Date().toISOString(), source: SOURCES.has(source) ? source : 'quick', hours, changes, note: '' };
  if (start) entry.start = start;
  if (end) entry.end = end;
  d.entries.push(entry);
  return entry.id;
}

function applyChanges(d, key, changes) {
  for (const { week, slot, delta } of changes) {
    const row = ((d.weeks[week] ||= {})[key] ||= {});
    const h = round2(Math.max(0, (row[slot] || 0) + Number(delta || 0)));
    if (h) row[slot] = h;
    else delete row[slot];
  }
}

function weekRows(d, week) {
  return Object.entries(d.weeks[week] || {}).map(([key, hours]) => ({
    key,
    meta: d.rows[key] || null,
    hours,
    total: round2(Object.values(hours).reduce((a, b) => a + b, 0)),
  }));
}

// The week as the grids get it: its rows, the running timer, and the suggestions dismissed for it (keys).
function weekView(d, week) {
  return { week, rows: weekRows(d, week), timer: d.timer, dismissed: d.dismissed[week] || [] };
}

const DISMISS_KEEP_WEEKS = 4;

/**
 * Hides a suggested row (a pinned item with nothing logged) for the rest of that week, or brings it back (on: false).
 * The list is per week, so it comes back the next week if it's still pinned. Older weeks' lists are dropped.
 */
export function dismissSuggestion({ week, key, on = true }) {
  checkWeek(week);
  checkKey(key);
  const d = read();
  const list = new Set(d.dismissed[week] || []);
  on ? list.add(key) : list.delete(key);
  if (list.size) d.dismissed[week] = [...list];
  else delete d.dismissed[week];
  const cutoff = ymd(new Date(Date.now() - DISMISS_KEEP_WEEKS * 7 * 86400000));
  for (const w of Object.keys(d.dismissed)) if (w < cutoff) delete d.dismissed[w];
  write(d);
  return weekView(d, week);
}

export function getWeek(week) {
  checkWeek(week);
  const d = read();
  return weekView(d, week);
}

export function getMeta(key) {
  return read().rows[key] || null;
}

export function getTimer() {
  return read().timer;
}

export function getPaused() {
  return read().paused;
}

const TIMER_LIST_MAX = 10;
const TIMER_LIST_DAYS = 7;

/** Moves key to the top of the timer list, dropping ones unused for a week. */
function useInList(d, key) {
  const cutoff = new Date(Date.now() - TIMER_LIST_DAYS * 86400000).toISOString();
  d.timers = [{ key, at: new Date().toISOString() }, ...d.timers.filter((t) => t.key !== key && t.at > cutoff)].slice(0, TIMER_LIST_MAX);
}

/** The timer list with each row's title, for the top bar. The running timer is always on it. */
export function getTimers() {
  const d = read();
  const list = d.timer && !d.timers.some((t) => t.key === d.timer.key) ? [{ key: d.timer.key, at: d.timer.start }, ...d.timers] : d.timers;
  return list.map((t) => ({ ...t, meta: d.rows[t.key] || null }));
}

/** Takes key off the timer list. A running timer on it is stopped and logged first. */
export function removeFromTimers(key) {
  const d = read();
  const stopped = d.timer?.key === key ? stopInternal(d) : null;
  // What restoreToTimers needs to put it back (Undo): its place on the list and a pause it held.
  const entry = d.timers.find((t) => t.key === key) || (stopped ? { key, at: stopped.start } : null);
  const paused = d.paused?.key === key ? d.paused : null;
  d.timers = d.timers.filter((t) => t.key !== key);
  if (paused) d.paused = null;
  write(d);
  return { timer: d.timer, stopped, removed: { entry, paused } };
}

/** Puts back a timer list entry (and its pause) that removeFromTimers took off. A timer it stopped stays stopped. */
export function restoreToTimers({ entry, paused }) {
  checkKey(entry?.key);
  const d = read();
  if (!d.timers.some((t) => t.key === entry.key)) d.timers = [...d.timers, entry].sort((a, b) => b.at.localeCompare(a.at)).slice(0, TIMER_LIST_MAX);
  if (paused && !d.paused) d.paused = paused;
  write(d);
  return { timer: d.timer, paused: d.paused };
}

export function listWeeks() {
  const d = read();
  return Object.keys(d.weeks)
    .sort()
    .reverse()
    .map((week) => {
      const rows = weekRows(d, week).filter((r) => r.total > 0).sort((a, b) => b.total - a.total);
      return {
        week,
        total: round2(rows.reduce((a, r) => a + r.total, 0)),
        items: rows.map((r) => ({ key: r.key, id: r.meta?.id || null, type: r.meta?.type || null, title: r.meta?.title || r.meta?.label || r.key, hours: r.total })),
      };
    })
    .filter((w) => w.total > 0);
}

// Grid edits to the same cell this close together are one change of mind (typing 1, then clearing it), so they
// share one log entry, and an entry that nets to nothing is dropped.
const GRID_MERGE_MS = 10 * 60 * 1000;

function addGridEdit(d, { key, week, slot, delta }) {
  const last = d.entries.at(-1);
  const same = last && last.source === 'grid' && last.key === key && !last.note && last.changes.length === 1 && last.changes[0].week === week && last.changes[0].slot === slot;
  if (!same || Date.now() - new Date(last.at).getTime() > GRID_MERGE_MS) return addEntry(d, { key, source: 'grid', changes: [{ week, slot, delta }] });
  const total = round2(last.changes[0].delta + delta);
  if (!total) {
    d.entries.pop();
    return null;
  }
  last.changes[0].delta = total;
  last.hours = total;
  last.at = new Date().toISOString();
  return last.id;
}

/** Sets one cell to an absolute value (0 clears it). */
export function setCell({ week, key, slot, hours, meta }) {
  checkWeek(week);
  checkKey(key);
  checkSlot(slot);
  const d = read();
  setMeta(d, key, meta);
  const row = ((d.weeks[week] ||= {})[key] ||= {});
  const h = round2(Math.max(0, Math.min(24 * 7, Number(hours) || 0)));
  const delta = round2(h - (row[slot] || 0));
  if (h) row[slot] = h;
  else delete row[slot];
  if (delta) addGridEdit(d, { key, week, slot, delta });
  write(d);
  return weekView(d, week);
}

/**
 * Adds (or with negative deltas, removes) hours. Used by quick logging and undo. Undoing a logged entry passes
 * `undoOf` so the entry is removed instead of a negative one being added.
 */
export function adjust({ key, meta, changes, source = 'quick', undoOf }) {
  checkKey(key);
  if (!Array.isArray(changes) || !changes.length) throw badRequest('changes are required');
  for (const { week, slot } of changes) {
    checkWeek(week);
    checkSlot(slot);
  }
  const d = read();
  setMeta(d, key, meta);
  const clean = changes.map(({ week, slot, delta }) => ({ week, slot, delta: round2(Number(delta) || 0) }));
  applyChanges(d, key, clean);
  let entryId = null;
  if (undoOf) d.entries = d.entries.filter((e) => e.id !== undoOf);
  else entryId = addEntry(d, { key, source, changes: clean });
  write(d);
  return { key, changes: clean, entryId };
}

/** A week's log entries, oldest first. Hours from before entries were kept show as one "earlier" line per cell. */
export function listEntries(week) {
  checkWeek(week);
  const d = read();
  const inWeek = d.entries.filter((e) => e.changes.some((c) => c.week === week));
  const tracked = {};
  for (const e of inWeek) for (const c of e.changes) if (c.week === week) tracked[`${e.key}|${c.slot}`] = round2((tracked[`${e.key}|${c.slot}`] || 0) + c.delta);
  const earlier = [];
  for (const [key, slots] of Object.entries(d.weeks[week] || {})) {
    for (const [slot, hours] of Object.entries(slots)) {
      const rest = round2(hours - (tracked[`${key}|${slot}`] || 0));
      if (rest > 0) earlier.push({ id: `earlier:${week}:${key}:${slot}`, key, source: 'earlier', hours: rest, changes: [{ week, slot, delta: rest }], note: '' });
    }
  }
  const withMeta = (e) => ({ ...e, meta: d.rows[e.key] || null, hours: round2(e.changes.filter((c) => c.week === week).reduce((a, c) => a + c.delta, 0)) });
  return { week, entries: [...earlier.map(withMeta), ...inWeek.map(withMeta)] };
}

export function setEntryNote(id, note) {
  const d = read();
  const e = d.entries.find((x) => x.id === id);
  if (!e) throw Object.assign(new Error('Entry not found'), { status: 404 });
  e.note = String(note || '').slice(0, 1000);
  write(d);
  return e;
}

// "earlier:<week>:<key>:<slot>" stands for hours logged before entries were kept (see listEntries).
function parseEarlier(id) {
  const m = /^earlier:(\d{4}-\d{2}-\d{2}):(.+):(mon|tue|wed|thu|fri|sat|sun|any)$/.exec(id || '');
  return m ? { week: m[1], key: m[2], slot: m[3] } : null;
}
function earlierHours(d, { week, key, slot }) {
  const tracked = d.entries.filter((e) => e.key === key).flatMap((e) => e.changes).filter((c) => c.week === week && c.slot === slot).reduce((a, c) => a + c.delta, 0);
  return round2((d.weeks[week]?.[key]?.[slot] || 0) - tracked);
}

/**
 * Edits an entry: note, how it was logged (source), its day (slot), its hours, or a start/end time range (which
 * sets the hours and day from the range). The timesheet cells move with it. Pass start: null to drop a range.
 */
/**
 * Changes an entry: its note, source, hours or day (`slot`, one-day entries without times), its time range, or `day`:
 * moves it to another day of its week, every day it touches and its times shifting together.
 */
export function updateEntry(id, { hours, note, source, slot, start, end, day } = {}) {
  const d = read();
  const early = parseEarlier(id);
  if (early) {
    if (hours != null) {
      const diff = round2(Math.max(0, Number(hours) || 0) - earlierHours(d, early));
      applyChanges(d, early.key, [{ week: early.week, slot: early.slot, delta: diff }]);
    }
    write(d);
    return { id };
  }
  const e = d.entries.find((x) => x.id === id);
  if (!e) throw Object.assign(new Error('Entry not found'), { status: 404 });
  if (note != null) e.note = String(note).slice(0, 1000);
  if (source != null && SOURCES.has(source)) e.source = source;

  let changes = e.changes;
  if (day != null) {
    checkSlot(day);
    const at = e.changes[0];
    if (e.changes.length === 1 && !e.start) changes = day === at.slot ? changes : [{ ...at, slot: day }];
    else {
      if (e.changes.some((c) => c.week !== at.week || !DAYS.includes(c.slot)) || !DAYS.includes(day)) throw badRequest('This entry spans more than one week, so change its time range instead.');
      const n = DAYS.indexOf(day) - DAYS.indexOf(at.slot);
      if (n) {
        const moved = e.changes.map((c) => ({ ...c, slot: DAYS[DAYS.indexOf(c.slot) + n] }));
        if (moved.some((c) => !c.slot)) throw badRequest('That would move part of it out of the week.');
        changes = moved;
        // The same clock times on the new day (setDate keeps them through a daylight saving change).
        const shift = (iso) => {
          const t = new Date(iso);
          t.setDate(t.getDate() + n);
          return t.toISOString();
        };
        if (e.start) e.start = shift(e.start);
        if (e.end) e.end = shift(e.end);
      }
    }
  } else if (start && end) {
    const s0 = new Date(start);
    const e0 = new Date(end);
    if (!(e0 > s0) || e0 - s0 > 24 * 3600000) throw badRequest('The end time must be after the start, within a day.');
    changes = timerChanges(s0, e0);
    e.start = s0.toISOString();
    e.end = e0.toISOString();
  } else {
    if (start === null) {
      delete e.start;
      delete e.end;
    }
    if (slot != null || hours != null) {
      if (changes.length !== 1) throw badRequest("This entry spans more than one day, so set a time range for it instead.");
      if (slot != null) checkSlot(slot);
      changes = [{ ...changes[0], slot: slot ?? changes[0].slot, delta: hours != null ? round2(Math.max(0, Number(hours) || 0)) : changes[0].delta }];
    }
  }
  if (changes !== e.changes) {
    applyChanges(d, e.key, e.changes.map((c) => ({ ...c, delta: -c.delta })));
    applyChanges(d, e.key, changes);
    e.changes = changes;
    e.hours = round2(changes.reduce((a, c) => a + c.delta, 0));
    if (!e.hours) d.entries = d.entries.filter((x) => x.id !== id);
  }
  write(d);
  return e;
}

/** Deletes an entry and takes its hours back off the timesheet. Returns it so it can be restored. */
export function deleteEntry(id) {
  const d = read();
  const early = parseEarlier(id);
  if (early) {
    const hours = earlierHours(d, early);
    const changes = [{ week: early.week, slot: early.slot, delta: hours }];
    applyChanges(d, early.key, changes.map((c) => ({ ...c, delta: -c.delta })));
    write(d);
    return { id, key: early.key, source: 'earlier', hours, changes };
  }
  const e = d.entries.find((x) => x.id === id);
  if (!e) throw Object.assign(new Error('Entry not found'), { status: 404 });
  applyChanges(d, e.key, e.changes.map((c) => ({ ...c, delta: -c.delta })));
  d.entries = d.entries.filter((x) => x.id !== id);
  write(d);
  return e;
}

/** Puts back a deleted entry (Undo). */
export function restoreEntry(entry) {
  checkKey(entry?.key);
  const d = read();
  if (entry.source === 'earlier') {
    applyChanges(d, entry.key, entry.changes);
    write(d);
    return entry;
  }
  if (d.entries.some((x) => x.id === entry.id)) return entry;
  applyChanges(d, entry.key, entry.changes);
  d.entries.push(entry);
  d.entries.sort((a, b) => a.at.localeCompare(b.at));
  write(d);
  return entry;
}

/** Keeps a row visible in a week even before it has hours. */
const labelName = (key, meta) => (meta?.label || key.slice(6)).trim().toLowerCase();

/** The row for a free-text label: the one already called that (any case, also after a rename), else a new key. */
export function labelKeyFor(label) {
  const want = label.trim().toLowerCase();
  const hit = Object.entries(read().rows).find(([k, m]) => k.startsWith('label:') && labelName(k, m) === want);
  return hit ? hit[0] : `label:${want}`;
}

/** Renames a label row. Its weeks, entries and timers go by the key, which stays, so the new name shows everywhere. */
export function renameLabel({ key, label }) {
  checkKey(key);
  if (!key.startsWith('label:')) throw badRequest('Only label rows can be renamed');
  const name = String(label || '').trim().slice(0, 80);
  if (!name) throw badRequest('The label needs a name');
  const d = read();
  const want = name.toLowerCase();
  const clash = Object.entries(d.rows).find(([k, m]) => k !== key && k.startsWith('label:') && labelName(k, m) === want);
  if (clash) throw badRequest(`There's already a label called "${clash[1]?.label || clash[0].slice(6)}"`);
  d.rows[key] = { ...(d.rows[key] || {}), kind: 'label', label: name };
  write(d);
  return { key, label: name };
}

/**
 * Every label you've made a row for, most recently used first, so adding a row can suggest them. `hidden` marks the
 * ones taken off the suggestions (still listed, so typing one's name finds its row rather than making another).
 */
export function listLabels() {
  const d = read();
  const used = {};
  const touch = (key, at) => {
    if (key.startsWith('label:') && !(used[key] >= at)) used[key] = at;
  };
  for (const [week, rows] of Object.entries(d.weeks)) for (const key of Object.keys(rows)) touch(key, week);
  for (const e of d.entries) touch(e.key, e.at);
  for (const key of Object.keys(d.rows)) touch(key, '');
  return Object.keys(used)
    .map((key) => ({ key, label: d.rows[key]?.label || key.slice(6), hidden: !!d.rows[key]?.hidden, usedAt: used[key] || null }))
    .sort((a, b) => (b.usedAt || '').localeCompare(a.usedAt || ''));
}

/** Stops suggesting a label when adding a row, or suggests it again (on: false). Its rows and hours stay. */
export function hideLabel({ key, on = true }) {
  checkKey(key);
  if (!key.startsWith('label:')) throw badRequest('Only labels can be hidden');
  const d = read();
  const { hidden, ...meta } = d.rows[key] || { kind: 'label', label: key.slice(6) };
  d.rows[key] = on ? { ...meta, hidden: true } : meta;
  write(d);
  return listLabels();
}

export function addRow({ week, key, meta }) {
  checkWeek(week);
  checkKey(key);
  const d = read();
  setMeta(d, key, meta);
  // Adding a hidden label again brings back its suggestion.
  if (d.rows[key]?.hidden) delete d.rows[key].hidden;
  (d.weeks[week] ||= {})[key] ||= {};
  write(d);
  return weekView(d, week);
}

/**
 * Starts `week` with the rows that had hours in `from` (an earlier week), without the hours. Rows it already has are
 * left as they are. Returns the week and the keys it added, so Undo can take them off again.
 */
export function copyRows({ week, from }) {
  checkWeek(week);
  checkWeek(from);
  const d = read();
  const target = (d.weeks[week] ||= {});
  const added = weekRows(d, from)
    .filter((r) => r.total > 0 && !target[r.key])
    .map((r) => r.key);
  for (const key of added) target[key] = {};
  write(d);
  return { ...weekView(d, week), added };
}

/** Undoes copyRows: takes off the rows it added that are still empty, so nothing logged since is lost. */
export function uncopyRows({ week, keys = [] }) {
  checkWeek(week);
  const d = read();
  const rows = d.weeks[week] || {};
  for (const key of keys) {
    const empty = rows[key] && !Object.values(rows[key]).some(Boolean) && !d.entries.some((e) => e.key === key && e.changes.some((c) => c.week === week));
    if (empty) delete rows[key];
  }
  write(d);
  return weekView(d, week);
}

/** Takes a row off a week, hours and entries too. `removed` is what restoreRow needs to put it all back (Undo). */
export function removeRow({ week, key }) {
  checkWeek(week);
  const d = read();
  const removed = {
    week,
    key,
    hours: d.weeks[week]?.[key] || {},
    entries: d.entries.filter((e) => e.key === key && e.changes.some((c) => c.week === week)),
    index: Object.keys(d.weeks[week] || {}).indexOf(key),
  };
  if (d.weeks[week]) delete d.weeks[week][key];
  // The row's entries for that week go with it.
  d.entries = d.entries
    .map((e) => (e.key === key ? { ...e, changes: e.changes.filter((c) => c.week !== week) } : e))
    .filter((e) => e.changes.length);
  write(d);
  return { ...weekView(d, week), removed };
}

/** Puts the week's rows in the order of `keys` (the grid's order is the rows' order in the file); any left out keep theirs, after. */
export function reorderRows({ week, keys }) {
  checkWeek(week);
  if (!Array.isArray(keys)) throw Object.assign(new Error('keys must be a list'), { status: 400 });
  const d = read();
  const cur = d.weeks[week] || {};
  const want = keys.filter((k) => typeof k === 'string' && Object.hasOwn(cur, k));
  const order = [...new Set([...want, ...Object.keys(cur)])];
  d.weeks[week] = Object.fromEntries(order.map((k) => [k, cur[k]]));
  write(d);
  return weekView(d, week);
}

/** Puts back a row removeRow took off, with its hours and its entries as they were. */
export function restoreRow({ removed }) {
  const { week, key, hours, entries = [], index = -1 } = removed || {};
  checkWeek(week);
  checkKey(key);
  const d = read();
  // Back in its old place in the week's order.
  const rows = Object.entries(d.weeks[week] || {}).filter(([k]) => k !== key);
  rows.splice(index >= 0 ? Math.min(index, rows.length) : rows.length, 0, [key, { ...hours }]);
  d.weeks[week] = Object.fromEntries(rows);
  for (const e of entries) {
    const i = d.entries.findIndex((x) => x.id === e.id);
    if (i >= 0) d.entries[i] = e;
    else d.entries.push(e);
  }
  d.entries.sort((a, b) => a.at.localeCompare(b.at));
  write(d);
  return weekView(d, week);
}

/** Splits [start, end) at local midnights so each day gets its own share. `carryMs` (left over from a pause) goes to the first day. */
function timerChanges(start, end, overrideHours, carryMs = 0) {
  if (overrideHours != null) return [{ week: weekOf(start), slot: slotOf(start), delta: round2(Math.max(0, Number(overrideHours) || 0)) }];
  const changes = [];
  for (let cur = start; cur < end; ) {
    const midnight = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + 1);
    const segEnd = midnight < end ? midnight : end;
    const delta = round2((segEnd - cur + (cur === start ? carryMs : 0)) / 3600000);
    if (delta > 0) changes.push({ week: weekOf(cur), slot: slotOf(cur), delta });
    cur = segEnd;
  }
  return changes;
}

function stopInternal(d, overrideHours, end, source = 'timer') {
  const { key, start, carryMs = 0 } = d.timer;
  // An explicit end ("I stopped at 3:15") is clamped between the start and now.
  const stopAt = end ? new Date(Math.min(Date.now(), Math.max(new Date(start).getTime(), new Date(end).getTime()))) : new Date();
  const changes = timerChanges(new Date(start), stopAt, overrideHours, carryMs);
  // What rounding to 0.01h left out, for a pause to carry into the next stretch.
  const leftMs = overrideHours != null ? 0 : stopAt - new Date(start) + carryMs - changes.reduce((a, c) => a + c.delta, 0) * 3600000;
  for (const { week, slot, delta } of changes) {
    const row = ((d.weeks[week] ||= {})[key] ||= {});
    row[slot] = round2((row[slot] || 0) + delta);
  }
  d.timer = null;
  const entryId = addEntry(d, { key, source, changes, start, end: stopAt.toISOString() });
  return { key, start, hours: round2(changes.reduce((a, c) => a + c.delta, 0)), changes, entryId, leftMs: Math.round(leftMs) };
}

/** A start time from the client: not in the future, and no more than a day back. */
function pastMoment(value) {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) throw badRequest('Not a valid time.');
  const now = Date.now();
  if (now - at.getTime() > 24 * 3600000) throw badRequest('That is more than a day ago.');
  return at.getTime() > now ? new Date(now) : at;
}

const TIMED = new Set(['timer', 'checkin']);
const negate = (changes) => changes.map((c) => ({ ...c, delta: -c.delta }));

/**
 * A timer that really began at `at` overlaps the latest timed run if that ended after `at`: usually the timer you
 * switched from, which kept counting until you switched. That run gives up the overlap, ending at `at` (or going, if
 * nothing is left), and `at` can't go earlier than that run's own start. A run whose hours were typed in rather than
 * measured is left alone, and `at` stops at its end instead. Returns the moment to use and what was taken off,
 * with the entry as it was so Undo can put it back.
 */
function trimBefore(d, at) {
  let prev = null;
  for (const e of d.entries) if (e.start && e.end && TIMED.has(e.source) && (!prev || e.end > prev.end)) prev = e;
  if (!prev || new Date(prev.end) <= at) return { at, trimmed: null, limit: null };
  const ps = new Date(prev.start);
  const pe = new Date(prev.end);
  const measured = Math.abs(timerChanges(ps, pe).reduce((a, c) => a + c.delta, 0) - prev.hours) < 0.05;
  if (!measured) return { at: pe, trimmed: null, limit: { key: prev.key, at: prev.end, why: 'end' } };
  const limit = at < ps ? { key: prev.key, at: prev.start, why: 'start' } : null;
  if (at < ps) at = ps;
  const before = structuredClone(prev);
  const changes = timerChanges(ps, at);
  const hours = round2(changes.reduce((a, c) => a + c.delta, 0));
  applyChanges(d, prev.key, negate(prev.changes));
  applyChanges(d, prev.key, changes);
  if (hours) Object.assign(prev, { changes, hours, end: at.toISOString() });
  else d.entries = d.entries.filter((x) => x.id !== prev.id);
  return { at, trimmed: { key: prev.key, meta: d.rows[prev.key] || null, hours: round2(before.hours - hours), before }, limit };
}

/** Puts a timed run back as it was before trimBefore changed it (Undo). */
function putBack(d, entry) {
  checkKey(entry?.key);
  if (!entry.id || !Array.isArray(entry.changes)) throw badRequest('Not an entry.');
  const cur = d.entries.find((x) => x.id === entry.id);
  if (cur) applyChanges(d, cur.key, negate(cur.changes));
  d.entries = d.entries.filter((x) => x.id !== entry.id);
  applyChanges(d, entry.key, entry.changes);
  d.entries.push(entry);
  d.entries.sort((a, b) => a.at.localeCompare(b.at));
}

/**
 * Starts timing key. A timer already running is stopped and logged first. `start` backdates it ("I started 15
 * minutes ago"): a running timer then stops at that moment instead of now, or else the last run gives up any overlap.
 */
export function startTimer({ key, meta, checkInAt = null, start }) {
  checkKey(key);
  const d = read();
  let at = start ? pastMoment(start) : new Date();
  let stopped = null;
  let trimmed = null;
  let limit = null;
  if (d.timer) {
    const running = new Date(d.timer.start);
    if (at < running) {
      limit = { key: d.timer.key, at: d.timer.start, why: 'start' };
      at = running;
    }
    stopped = stopInternal(d, undefined, at);
  } else if (start) ({ at, trimmed, limit } = trimBefore(d, at));
  setMeta(d, key, meta);
  useInList(d, key);
  // Resuming today's pause picks up the seconds it couldn't log yet.
  const carryMs = d.paused?.key === key && new Date(d.paused.at).toDateString() === new Date().toDateString() ? d.paused.carryMs || 0 : 0;
  d.paused = null;
  d.timer = { key, start: at.toISOString(), checkInAt, ...(carryMs ? { carryMs } : {}) };
  write(d);
  return { timer: d.timer, stopped, trimmed, limit };
}

/**
 * Moves the running timer's start: earlier when you began before pressing Start (the last run gives up any overlap),
 * or later. `restore` (Undo) puts a trimmed run back as it was and moves the start without trimming anything.
 */
export function setTimerStart({ start, restore } = {}) {
  const d = read();
  if (!d.timer) throw badRequest('No timer is running.');
  const from = d.timer.start;
  let at = pastMoment(start);
  let trimmed = null;
  let limit = null;
  if (restore) putBack(d, restore);
  else if (at < new Date(from)) ({ at, trimmed, limit } = trimBefore(d, at));
  d.timer.start = at.toISOString();
  write(d);
  return { timer: d.timer, from, trimmed, limit };
}

/**
 * Stops the timer and logs it. `hours` overrides the measured time; `end` stops it at an earlier moment. `pause` logs
 * it the same way but keeps the item as the paused timer, ready to resume; a plain stop clears any paused one.
 */
export function stopTimer({ hours, end, source, pause } = {}) {
  const d = read();
  if (!d.timer) {
    if (d.paused && !pause) {
      d.paused = null;
      write(d);
    }
    return { timer: null, stopped: null, paused: d.paused };
  }
  const key = d.timer.key;
  const stopped = stopInternal(d, hours, end, source === 'checkin' ? 'checkin' : 'timer');
  d.paused = pause ? { key, at: new Date().toISOString(), carryMs: stopped.leftMs } : null;
  write(d);
  return { timer: null, stopped, paused: d.paused };
}

/** Pushes the next check-in out (the user is still working, or dismissed the prompt). */
export function snoozeTimer(checkInAt) {
  const d = read();
  if (d.timer) {
    d.timer.checkInAt = checkInAt;
    write(d);
  }
  return { timer: d.timer };
}

/** Moves the start later by `ms` so a stretch (e.g. the computer asleep) isn't counted. */
export function shiftTimer(ms) {
  const d = read();
  if (d.timer && ms > 0) {
    d.timer.start = new Date(Math.min(Date.now(), new Date(d.timer.start).getTime() + ms)).toISOString();
    write(d);
  }
  return { timer: d.timer };
}

export function discardTimer() {
  const d = read();
  const discarded = d.timer;
  d.timer = null;
  write(d);
  return { timer: null, discarded };
}

/** Puts back a discarded timer (Undo), unless another one has started since. */
export function restoreTimer({ timer }) {
  checkKey(timer?.key);
  const d = read();
  if (d.timer && d.timer.key !== timer.key) throw Object.assign(new Error('Another timer is running now. Stop it first.'), { status: 409 });
  d.timer = timer;
  if (d.paused?.key === timer.key) d.paused = null;
  write(d);
  return { timer: d.timer };
}
