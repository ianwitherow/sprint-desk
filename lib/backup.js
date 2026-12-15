import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, loadConfig, saveConfig } from './config.js';
import { checkWorklog } from './worklog.js';

// Export and import of what the user keeps in Sprint Desk: hours, release notes, Desk lanes, work log and settings.
// The browser adds its own preferences (theme, view choices) to the same file.

export const FORMAT = 'sprint-desk-backup';
const VERSION = 1;
const FILES = { timesheet: 'timesheet.json', focus: 'focus.json', notes: 'notes.json', worklog: 'worklog.json' };
// Settings that belong to this install rather than to the person.
const LOCAL_SETTINGS = ['port', 'dashboardUrl'];
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const KEEP = 10;

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const readJson = (name, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8'));
  } catch {
    return fallback;
  }
};
const writeJson = (name, data) => fs.writeFileSync(path.join(DATA_DIR, name), JSON.stringify(data, null, 2) + '\n');
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

export function exportData() {
  const settings = loadConfig();
  for (const k of LOCAL_SETTINGS) delete settings[k];
  return {
    format: FORMAT,
    version: VERSION,
    exportedAt: new Date().toISOString(),
    timesheet: readJson(FILES.timesheet, {}),
    focus: readJson(FILES.focus, {}),
    notes: readJson(FILES.notes, []),
    worklog: readJson(FILES.worklog, { items: {} }),
    settings,
  };
}

const KEY = /^(wi:\d+|label:.{1,80})$/;
function checkTimesheet(t) {
  if (!isObj(t)) throw bad('Hours are not in the expected shape.');
  const out = { rows: isObj(t.rows) ? t.rows : {}, weeks: isObj(t.weeks) ? t.weeks : {}, timers: Array.isArray(t.timers) ? t.timers : [], entries: Array.isArray(t.entries) ? t.entries : [] };
  for (const [week, rows] of Object.entries(out.weeks)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(week) || !isObj(rows)) throw bad(`Week "${week}" is not in the expected shape.`);
    for (const [key, hours] of Object.entries(rows)) {
      if (!KEY.test(key) || !isObj(hours) || Object.values(hours).some((h) => typeof h !== 'number' || !(h >= 0))) throw bad(`Hours for ${key} in week ${week} are not valid.`);
    }
  }
  if (out.entries.some((e) => !isObj(e) || typeof e.id !== 'string' || !KEY.test(e.key || '') || !Array.isArray(e.changes))) throw bad('A time entry is not in the expected shape.');
  return out;
}
function checkFocus(f) {
  if (!isObj(f)) throw bad('Desk lanes are not in the expected shape.');
  const lane = (l) => (Array.isArray(l) ? l.filter((e) => isObj(e) && Number.isInteger(e.id)) : []);
  return { now: lane(f.now), next: lane(f.next), log: Array.isArray(f.log) ? f.log.filter(isObj) : [] };
}
function checkNotes(n) {
  if (!Array.isArray(n) || n.some((x) => !isObj(x) || typeof x.id !== 'string')) throw bad('Release notes are not in the expected shape.');
  return n;
}

function worklogCounts(items) {
  const recs = Object.values(items).filter(isObj);
  const n = (k) => recs.reduce((a, r) => a + (Array.isArray(r[k]) ? r[k].length : 0), 0);
  return { entries: n('log'), branches: n('branches') };
}

/** What a backup holds, for the confirm step. */
export function summarize(b) {
  if (!isObj(b) || b.format !== FORMAT) throw bad("This isn't a Sprint Desk backup file.");
  const t = isObj(b.timesheet) ? b.timesheet : null;
  return {
    exportedAt: b.exportedAt || null,
    timesheet: t ? { weeks: Object.keys(t.weeks || {}).length, entries: (t.entries || []).length } : null,
    focus: isObj(b.focus) ? { pinned: (b.focus.now || []).length + (b.focus.next || []).length } : null,
    notes: Array.isArray(b.notes) ? { count: b.notes.length } : null,
    worklog: isObj(b.worklog) && isObj(b.worklog.items) ? worklogCounts(b.worklog.items) : null,
    settings: isObj(b.settings) ? { keys: Object.keys(b.settings).length } : null,
  };
}

/** Saves the current data under backups/ so an import can be reversed by importing that file. */
function snapshot() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const file = path.join(BACKUP_DIR, `before-import-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify(exportData(), null, 2) + '\n');
  const old = fs.readdirSync(BACKUP_DIR).filter((n) => n.startsWith('before-import-')).sort().slice(0, -KEEP);
  for (const n of old) fs.rmSync(path.join(BACKUP_DIR, n), { force: true });
  return file;
}

/**
 * Replaces the chosen parts ('timesheet', 'focus', 'notes', 'worklog', 'settings') with the backup's. Every part is
 * checked before anything is written. A timer running here keeps running.
 */
export function importData(b, parts) {
  summarize(b);
  const want = new Set(parts);
  const next = {};
  if (want.has('timesheet')) next.timesheet = checkTimesheet(b.timesheet);
  if (want.has('focus')) next.focus = checkFocus(b.focus);
  if (want.has('notes')) next.notes = checkNotes(b.notes);
  if (want.has('worklog')) next.worklog = checkWorklog(b.worklog);
  if (want.has('settings') && !isObj(b.settings)) throw bad('Settings are not in the expected shape.');
  if (!Object.keys(next).length && !want.has('settings')) throw bad('Choose something to import.');
  const savedTo = snapshot();
  if (next.timesheet) writeJson(FILES.timesheet, { ...next.timesheet, timer: readJson(FILES.timesheet, {}).timer || null });
  if (next.focus) writeJson(FILES.focus, next.focus);
  if (next.notes) writeJson(FILES.notes, next.notes);
  if (next.worklog) writeJson(FILES.worklog, next.worklog);
  if (want.has('settings')) {
    const s = { ...b.settings };
    for (const k of LOCAL_SETTINGS) delete s[k];
    saveConfig(s);
  }
  return { imported: [...want], savedTo };
}
