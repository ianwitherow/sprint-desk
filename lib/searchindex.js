import fs from 'node:fs';
import path from 'node:path';
import { CACHE_DIR } from './config.js';

// Every work item this server has seen (sprints, backlogs, Everything, searches), by title, kept on disk. A search
// answers from it at once, even right after a restart, while Azure DevOps is asked for the full answer, which then
// replaces it here too. Descriptions aren't kept, so description-only matches wait for Azure DevOps.

const FILE = path.join(CACHE_DIR, 'search-index.json');
const MAX = 20000;
const KEEP = ['id', 'type', 'title', 'state', 'assignedTo', 'parentId', 'iterationPath', 'areaPath', 'tags', 'prIds', 'changedDate', 'url'];

let index = null; // { key: "org|project", items: Map<id, item>, synced: when the last sweep of recent changes began }
let saveTimer = null;

function load(key) {
  if (index?.key === key) return index;
  let items = new Map();
  let synced = null;
  try {
    const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (d.key === key && Array.isArray(d.items)) {
      items = new Map(d.items.map((i) => [i.id, i]));
      synced = d.synced || null;
    }
  } catch {
    // None yet, or unreadable: it fills again as work loads.
  }
  index = { key, items, synced };
  return index;
}

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      const tmp = `${FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ key: index.key, synced: index.synced, items: [...index.items.values()] }));
      fs.renameSync(tmp, FILE);
    } catch {
      // A cache: the next change tries again.
    }
  }, 3000);
}

const slim = (i) => ({ id: i.id, type: i.type, title: i.title });
const time = (iso) => Date.parse(iso || '') || 0;

/**
 * Adds or refreshes items. Each keeps its parent path: the one it came with (search results), else one walked from
 * the parents in the same list (a sprint answer carries them), else the one it had.
 */
export function remember(key, list) {
  if (!key || !list?.length) return;
  const ix = load(key);
  const byId = new Map(list.map((i) => [i.id, i]));
  const seen = Date.now();
  let changed = false;
  for (const i of list) {
    if (!i?.id || typeof i.title !== 'string') continue;
    const prev = ix.items.get(i.id);
    if (prev && time(prev.changedDate) > time(i.changedDate)) continue;
    let trail = Array.isArray(i.path) ? i.path.map(slim) : null;
    if (!trail) {
      trail = [];
      for (let p = byId.get(i.parentId); p && trail.length < 8; p = byId.get(p.parentId)) trail.unshift(slim(p));
      if (!trail.length && prev?.path?.length && (!i.parentId || i.parentId === prev.parentId)) trail = prev.path;
    }
    const entry = { ...Object.fromEntries(KEEP.filter((k) => i[k] !== undefined).map((k) => [k, i[k]])), path: trail };
    // Saved only when something in it changed: sprints reload every minute, mostly with nothing new.
    if (!prev || JSON.stringify({ ...prev, seen: 0 }) !== JSON.stringify({ ...entry, seen: 0 })) changed = true;
    ix.items.set(i.id, { ...entry, seen });
  }
  if (ix.items.size > MAX) {
    const oldest = [...ix.items.values()].sort((a, b) => a.seen - b.seen).slice(0, ix.items.size - MAX);
    for (const o of oldest) ix.items.delete(o.id);
  }
  if (changed) save();
}

/** When the last sweep of the project's recent changes began (ISO), or null before the first. */
export const lastSynced = (key) => load(key).synced;
export function markSynced(key, iso) {
  load(key).synced = iso;
  save();
}

/** Drops an item that's gone from Azure DevOps. */
export function forget(key, id) {
  if (load(key).items.delete(Number(id))) save();
}

const underArea = (areaPath, areas) => {
  const a = (areaPath || '').toLowerCase();
  return areas.some((v) => {
    const p = v.value.toLowerCase();
    return a === p || (v.includeChildren && a.startsWith(`${p}\\`));
  });
};

/**
 * Matches as Azure DevOps' title search makes them: every word somewhere in the title (Removed left out), newest
 * changed first. A 5+ digit number is that item. `areas`: the team's area paths, when the search is for one team.
 */
export function searchIndex(key, text, { areas = [], top = 30 } = {}) {
  const q = String(text || '').trim();
  const ix = load(key);
  if (/^\d{5,}$/.test(q)) {
    const hit = ix.items.get(Number(q));
    return hit ? [hit] : [];
  }
  const words = [...new Set(q.toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 8);
  if (!words.length) return [];
  const out = [];
  for (const i of ix.items.values()) {
    if (i.state === 'Removed') continue;
    const t = i.title.toLowerCase();
    if (!words.every((w) => t.includes(w))) continue;
    if (areas.length && !underArea(i.areaPath, areas)) continue;
    out.push(i);
  }
  return out.sort((a, b) => time(b.changedDate) - time(a.changedDate) || b.id - a.id).slice(0, top);
}
