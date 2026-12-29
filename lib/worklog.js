import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { DATA_DIR } from './config.js';

// What Sprint Desk keeps about work on an item, never written to Azure DevOps: the git branches it lives on (one per
// label, e.g. Backend and Frontend), a log of when it was worked on and what was done, and the user's own notes (each
// dated, checked off when done, each with an optional reminder). Written by the dashboard and
// by every Claude session's MCP, so each write reads the file fresh and replaces it in one rename.
const FILE = path.join(DATA_DIR, 'worklog.json');
const MAX_BRANCHES = 20;
const MAX_ENTRIES = 300;
const MAX_NOTE = 4000;
const MAX_NOTES = 20000;
const MAX_NOTE_COUNT = 200;
// Logging again within this long of an entry's end, the same day, continues it rather than starting another.
export const CONTINUE_MS = 2 * 3600000;

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const BY = new Set(['claude', 'you']);

/**
 * An item's notes as a list, oldest first: [{ id, text, at, updated?, done?, remindAt? }] (`updated` when the text was
 * edited, `done` when it was checked off, `remindAt` when to be reminded of it). Records from before notes were a list
 * kept one text (notes, notesAt, notesDone), which becomes the first note.
 */
function notesOf(v) {
  if (Array.isArray(v?.notes)) return v.notes.filter((n) => n && typeof n.id === 'string' && typeof n.text === 'string' && n.text);
  if (typeof v?.notes !== 'string' || !v.notes) return [];
  return [{ id: '00000000', text: v.notes.slice(0, MAX_NOTES), at: typeof v.notesAt === 'string' ? v.notesAt : null, ...(typeof v.notesDone === 'string' ? { done: v.notesDone } : {}) }];
}

function upgrade(rec) {
  const notes = notesOf(rec);
  delete rec.notesAt, delete rec.notesAdded, delete rec.notesDone;
  // Reminders used to be the item's: one set then goes on its newest open note.
  if (rec.remindAt) {
    const open = notes.filter((n) => !n.done && !n.remindAt).at(-1);
    if (open && !Number.isNaN(Date.parse(rec.remindAt))) open.remindAt = rec.remindAt;
    delete rec.remindAt;
  }
  if (notes.length) rec.notes = notes;
  else delete rec.notes;
  return rec;
}

export function loadWorklog() {
  try {
    const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    const items = d && typeof d.items === 'object' && !Array.isArray(d.items) ? d.items : {};
    for (const rec of Object.values(items)) if (rec && typeof rec === 'object') upgrade(rec);
    return { items };
  } catch {
    return { items: {} };
  }
}

function write(data) {
  // Items with nothing left are dropped.
  for (const [k, v] of Object.entries(data.items)) if (!v.branches?.length && !v.log?.length && !v.notes?.length) delete data.items[k];
  const tmp = `${FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, FILE);
}

const itemId = (id) => {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) throw bad('Bad work item id');
  return n;
};

/** Reads, changes one item's record, writes. Returns the item's record as itemWork gives it. `meta`: { title, type }. */
function change(id, fn, meta = {}) {
  const n = itemId(id);
  const data = loadWorklog();
  const rec = data.items[n] || { title: null, branches: [], log: [] };
  rec.branches ||= [];
  rec.log ||= [];
  const { title, type } = meta || {};
  if (typeof title === 'string' && title.trim()) rec.title = title.trim().slice(0, 300);
  if (typeof type === 'string' && type.trim()) rec.type = type.trim().slice(0, 60);
  const out = fn(rec);
  data.items[n] = rec;
  write(data);
  return { ...view(n, rec), ...(out && typeof out === 'object' ? out : {}) };
}

/** Log newest first. */
const view = (id, rec) => ({
  id,
  title: rec?.title || null,
  type: rec?.type || null,
  branches: rec?.branches || [],
  log: [...(rec?.log || [])].sort((a, b) => b.start.localeCompare(a.start)),
  notes: rec?.notes || [],
});

export const itemWork = (id) => view(itemId(id), loadWorklog().items[itemId(id)]);

// ---- Notes

const cleanText = (v) => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim().slice(0, MAX_NOTES) : '');
const noNote = (id, noteId) => Object.assign(new Error(`No note "${noteId}" on #${id}.`), { status: 404 });
/** A reminder time: an ISO time still to come, or null for none. */
function reminderTime(at) {
  if (at == null || at === '') return null;
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) throw bad(`Couldn't read the reminder time "${at}".`);
  if (d.getTime() < Date.now() - 60000) throw bad('Pick a time that is still to come.');
  return d.toISOString();
}

/** Adds a note, dated now, with a reminder if `remindAt` is given. */
export function addNote(id, text, meta, { remindAt } = {}) {
  const t = cleanText(text);
  if (!t) throw bad('Write something for the note.');
  const at = reminderTime(remindAt);
  return change(
    id,
    (rec) => {
      rec.notes ||= [];
      if (rec.notes.length >= MAX_NOTE_COUNT) throw bad(`#${id} has ${MAX_NOTE_COUNT} notes already. Delete some first.`);
      const note = { id: newId(), text: t, at: new Date().toISOString(), ...(at ? { remindAt: at } : {}) };
      rec.notes.push(note);
      return { note: { ...note } };
    },
    meta,
  );
}

/**
 * Changes what's given: text (dated as updated when it changes), done (true checks it off, false opens it again),
 * remindAt (a time to come, or null to clear it). Checking a note off clears its reminder.
 */
export function editNote(id, noteId, { text, done, remindAt } = {}) {
  const remind = remindAt === undefined ? undefined : reminderTime(remindAt);
  return change(id, (rec) => {
    const n = (rec.notes || []).find((x) => x.id === noteId);
    if (!n) throw noNote(id, noteId);
    const now = new Date().toISOString();
    if (text !== undefined) {
      const t = cleanText(text);
      if (!t) throw bad('A note needs some text. To get rid of it, delete it.');
      if (t !== n.text) (n.text = t), (n.updated = now);
    }
    if (done === true && !n.done) n.done = now;
    if (done === false) delete n.done;
    if (remind) n.remindAt = remind;
    if (remind === null || n.done) delete n.remindAt;
    return { note: { ...n } };
  });
}

export function removeNote(id, noteId) {
  return change(id, (rec) => {
    const n = (rec.notes || []).find((x) => x.id === noteId);
    if (!n) throw noNote(id, noteId);
    rec.notes = rec.notes.filter((x) => x !== n);
    return { removed: n };
  });
}

/** Puts back a note exactly as it was (undoing a removal), in date order. */
export function restoreNote(id, note, meta) {
  const t = cleanText(note?.text);
  const iso = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
  if (!note || typeof note.id !== 'string' || !/^[0-9a-f]{8}$/.test(note.id) || !t) throw bad('Not a note.');
  return change(
    id,
    (rec) => {
      rec.notes ||= [];
      if (rec.notes.some((x) => x.id === note.id)) return { note };
      const later = iso(note.remindAt) && Date.parse(note.remindAt) > Date.now() ? { remindAt: iso(note.remindAt) } : {};
      const n = { id: note.id, text: t, at: iso(note.at), ...(iso(note.updated) ? { updated: iso(note.updated) } : {}), ...(iso(note.done) ? { done: iso(note.done) } : later) };
      rec.notes.push(n);
      rec.notes.sort((a, b) => (a.at || '').localeCompare(b.at || ''));
      return { note: n };
    },
    meta,
  );
}

/**
 * Takes the note reminders that are due off their notes and returns them: [{ itemId, noteId, title, type, at, text }].
 * Each is handed out once, so of several tabs asking together only one gets it.
 */
export function takeDueReminders(now = new Date()) {
  const data = loadWorklog();
  const due = [];
  for (const [id, rec] of Object.entries(data.items)) {
    for (const n of rec.notes || []) {
      if (!n.remindAt || Date.parse(n.remindAt) > now.getTime()) continue;
      if (!n.done) due.push({ itemId: Number(id), noteId: n.id, title: rec.title || null, type: rec.type || null, at: n.remindAt, text: n.text });
      delete n.remindAt;
    }
  }
  if (due.length) write(data);
  return due;
}

// ---- Branches

function cleanBranch(b) {
  const name = str(b?.name, 250).replace(/^refs\/heads\//, '');
  if (!name) throw bad('A branch needs a name.');
  if (/\s/.test(name)) throw bad(`"${name}" isn't a branch name: branch names have no spaces.`);
  return { label: str(b?.label, 40), name };
}

const sameLabel = (a, b) => a.toLowerCase() === b.toLowerCase();

/** The dashboard sends the item's whole list. */
export function setBranches(id, list, meta) {
  if (!Array.isArray(list)) throw bad('Send a list of branches.');
  const at = new Date().toISOString();
  return change(
    id,
    (rec) => {
      const next = [];
      for (const raw of list.slice(0, MAX_BRANCHES)) {
        const b = cleanBranch(raw);
        if (next.some((x) => sameLabel(x.label, b.label) && x.name === b.name)) continue;
        const was = rec.branches.find((x) => sameLabel(x.label, b.label) && x.name === b.name);
        next.push(was ? { ...was, label: b.label } : { ...b, at, by: 'you' });
      }
      rec.branches = next;
    },
    meta,
  );
}

/**
 * Saves one branch under its label: a label the item already has gets the new name, otherwise it's added.
 * Returns `previous` when it replaced a different name.
 */
export function saveBranch(id, { name, label, by = 'you', session = null, created = false, title, type } = {}) {
  const b = cleanBranch({ name, label });
  return change(
    id,
    (rec) => {
      const i = rec.branches.findIndex((x) => sameLabel(x.label, b.label));
      const entry = { ...b, at: new Date().toISOString(), by: BY.has(by) ? by : 'you', ...(session ? { session } : {}), ...(created ? { created: true } : {}) };
      if (i < 0) {
        if (rec.branches.length >= MAX_BRANCHES) throw bad(`An item holds at most ${MAX_BRANCHES} branches.`);
        rec.branches.push(entry);
        return { added: true };
      }
      const previous = rec.branches[i].name;
      // Saving the same branch again keeps its original time, so the feed doesn't show it twice. The label keeps its casing.
      rec.branches[i] = previous === b.name ? rec.branches[i] : { ...entry, label: rec.branches[i].label };
      return previous === b.name ? { unchanged: true } : { previous };
    },
    { title, type },
  );
}

/** Removes the branch with this label (and name, when given), or with this name when there's no label. */
export function removeBranch(id, { name, label } = {}) {
  const n = str(name, 250);
  const l = typeof label === 'string' ? label.trim() : null;
  return change(id, (rec) => {
    const before = rec.branches.length;
    rec.branches = rec.branches.filter((b) => !((l == null || sameLabel(b.label, l)) && (!n || b.name === n)));
    return { removed: before - rec.branches.length };
  });
}

/** Items whose saved branches match the text (a whole name, or part of one). */
export function findBranch(text) {
  const q = str(text, 250).replace(/^refs\/heads\//, '').toLowerCase();
  if (!q) return [];
  const out = [];
  for (const [id, rec] of Object.entries(loadWorklog().items)) {
    for (const b of rec.branches || []) {
      if (b.name.toLowerCase().includes(q)) out.push({ id: Number(id), title: rec.title, branch: b, exact: b.name.toLowerCase() === q });
    }
  }
  return out.sort((a, b) => b.exact - a.exact || b.branch.at.localeCompare(a.branch.at));
}

// ---- Log

const dayKey = (d) => {
  const x = new Date(d);
  return `${x.getFullYear()}-${x.getMonth() + 1}-${x.getDate()}`;
};

/**
 * A time from "14:30", "2:30pm" or "2pm" (on `base`'s day, local time) or an ISO date-time. Null when it can't be read.
 */
export function parseWhen(v, base = new Date()) {
  if (v == null || v === '') return null;
  const s = String(v).trim().toLowerCase();
  const m = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (m) {
    let h = Number(m[1]);
    const min = Number(m[2] || 0);
    if (m[3] === 'pm' && h < 12) h += 12;
    if (m[3] === 'am' && h === 12) h = 0;
    if (h > 23 || min > 59 || (!m[2] && !m[3])) return null;
    const d = new Date(base);
    d.setHours(h, min, 0, 0);
    return d;
  }
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
}

const when = (v, base, what) => {
  if (v == null || v === '') return null;
  const d = parseWhen(v, base);
  if (!d) throw bad(`Couldn't read the ${what} time "${v}". Use HH:MM or an ISO date and time.`);
  return d;
};

const newId = () => randomBytes(4).toString('hex');

function cleanNote(note) {
  return typeof note === 'string' ? note.replace(/\r\n/g, '\n').trim().slice(0, MAX_NOTE) : '';
}

/** Start before end, neither in the future (a minute's slack). */
function fixTimes(e) {
  const now = Date.now() + 60000;
  if (Date.parse(e.end) > now) e.end = new Date().toISOString();
  if (Date.parse(e.start) > Date.parse(e.end)) [e.start, e.end] = [e.end, e.start];
}

function trim(rec) {
  if (rec.log.length > MAX_ENTRIES) rec.log = [...rec.log].sort((a, b) => a.start.localeCompare(b.start)).slice(-MAX_ENTRIES);
}

/** The entry a new note would continue: the item's latest one from today, by this session or ended a little while ago. */
export function continuable(rec, { session, now = new Date() } = {}) {
  const latest = [...(rec?.log || [])].sort((a, b) => b.end.localeCompare(a.end))[0];
  if (!latest || dayKey(latest.end) !== dayKey(now)) return null;
  if ((session && latest.session === session) || now - Date.parse(latest.end) <= CONTINUE_MS) return latest;
  return null;
}

/**
 * Adds to the item's log. Unless `separate`, a note continues the entry continuable() finds: its end moves to now (or
 * `end`) and the note is added as a line. Returns the item plus `entry` and `continued`.
 */
export function logWork(id, { note, start, end, separate = false, by = 'you', session = null, began = null, title, type } = {}) {
  const text = cleanNote(note);
  const now = new Date();
  return change(
    id,
    (rec) => {
      const cont = separate ? null : continuable(rec, { session, now });
      if (cont) {
        cont.end = (when(end, new Date(cont.start), 'end') || now).toISOString();
        const s = when(start, new Date(cont.start), 'start');
        if (s && s.toISOString() < cont.start) cont.start = s.toISOString();
        if (text && !cont.note.split('\n').some((l) => l.trim() === text)) cont.note = cont.note ? `${cont.note}\n${text}` : text;
        if (session && !cont.session) cont.session = session;
        if (by === 'claude' && cont.by !== 'claude') cont.by = 'claude';
        cont.updated = now.toISOString();
        fixTimes(cont);
        return { entry: { ...cont }, continued: true };
      }
      if (!text) throw bad('Write a note for the new entry.');
      const e = when(end, now, 'end') || now;
      const b = began && dayKey(began) === dayKey(e) && new Date(began) < e ? new Date(began) : e;
      const entry = {
        id: newId(),
        start: (when(start, e, 'start') || b).toISOString(),
        end: e.toISOString(),
        note: text,
        by: BY.has(by) ? by : 'you',
        ...(session ? { session } : {}),
      };
      fixTimes(entry);
      rec.log.push(entry);
      trim(rec);
      return { entry: { ...entry }, continued: false };
    },
    { title, type },
  );
}

/** Changes what's given: note (replaced whole), start, end. Times like "14:30" are on the entry's own day. */
export function editEntry(id, entryId, { note, start, end } = {}) {
  return change(id, (rec) => {
    const e = rec.log.find((x) => x.id === entryId);
    if (!e) throw Object.assign(new Error(`No log entry "${entryId}" on #${id}.`), { status: 404 });
    if (note !== undefined) {
      const text = cleanNote(note);
      if (!text) throw bad('A log entry needs a note. To delete it, remove it.');
      e.note = text;
    }
    const s = when(start, new Date(e.start), 'start');
    const f = when(end, new Date(e.start), 'end');
    if (s) e.start = s.toISOString();
    if (f) e.end = f.toISOString();
    e.updated = new Date().toISOString();
    fixTimes(e);
    return { entry: { ...e } };
  });
}

export function removeEntry(id, entryId) {
  return change(id, (rec) => {
    const e = rec.log.find((x) => x.id === entryId);
    if (!e) throw Object.assign(new Error(`No log entry "${entryId}" on #${id}.`), { status: 404 });
    rec.log = rec.log.filter((x) => x !== e);
    return { removed: e };
  });
}

/** Puts back an entry exactly as it was (undoing a removal). */
export function restoreEntry(id, entry, meta) {
  if (!entry || typeof entry.id !== 'string' || !/^[0-9a-f]{8}$/.test(entry.id)) throw bad('Not a log entry.');
  const start = new Date(entry.start);
  const end = new Date(entry.end);
  const note = cleanNote(entry.note);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || !note) throw bad('Not a log entry.');
  return change(
    id,
    (rec) => {
      if (rec.log.some((x) => x.id === entry.id)) return { entry };
      const e = { id: entry.id, start: start.toISOString(), end: end.toISOString(), note, by: BY.has(entry.by) ? entry.by : 'you' };
      if (typeof entry.session === 'string') e.session = entry.session.slice(0, 64);
      rec.log.push(e);
      trim(rec);
      return { entry: e };
    },
    meta,
  );
}

/** Log entries across items that touch the last `days` days (or since `from`), newest end first. */
export function recentEntries({ days = 7, from = null, to = null } = {}) {
  const since = from ? new Date(from).toISOString() : new Date(Date.now() - days * 86400000).toISOString();
  const until = to ? new Date(to).toISOString() : null;
  const out = [];
  for (const [id, rec] of Object.entries(loadWorklog().items)) {
    for (const e of rec.log || []) {
      if (e.end < since || (until && e.start >= until)) continue;
      out.push({ id: Number(id), title: rec.title, entry: e });
    }
  }
  return out.sort((a, b) => b.entry.end.localeCompare(a.entry.end));
}

/** For backups. */
export function checkWorklog(w) {
  if (!w || typeof w !== 'object' || Array.isArray(w) || (w.items && (typeof w.items !== 'object' || Array.isArray(w.items)))) throw bad('Work log is not in the expected shape.');
  const items = {};
  for (const [k, v] of Object.entries(w.items || {})) {
    if (!/^\d+$/.test(k) || !v || typeof v !== 'object') continue;
    items[k] = {
      title: typeof v.title === 'string' ? v.title : null,
      ...(typeof v.type === 'string' ? { type: v.type } : {}),
      branches: Array.isArray(v.branches) ? v.branches.filter((b) => b && typeof b.name === 'string') : [],
      log: Array.isArray(v.log) ? v.log.filter((e) => e && typeof e.id === 'string' && typeof e.start === 'string' && typeof e.end === 'string') : [],
      ...(notesOf(v).length ? { notes: notesOf(v).slice(0, MAX_NOTE_COUNT).map((n) => ({ ...n, text: n.text.slice(0, MAX_NOTES) })) } : {}),
      // An old backup's item reminder goes on a note (upgrade).
      ...(typeof v.remindAt === 'string' && !Number.isNaN(Date.parse(v.remindAt)) ? { remindAt: v.remindAt } : {}),
    };
    upgrade(items[k]);
  }
  return { items };
}

export const WORKLOG_FILE = 'worklog.json';
