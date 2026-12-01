import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DATA_DIR } from './config.js';

// Production-publish blurbs the user has written, newest first, so a later publish can be added to one.
const FILE = path.join(DATA_DIR, 'notes.json');
const LIMIT = 200;

function read() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    return [];
  }
}

export const listNotes = () => read();

const str = (v, max = 2000) => (typeof v === 'string' ? v.slice(0, max) : '');

export function saveNote(n) {
  const notes = read();
  const now = new Date().toISOString();
  const clean = {
    id: typeof n.id === 'string' && n.id ? n.id : randomUUID(),
    date: /^\d{4}-\d{2}-\d{2}$/.test(n.date || '') ? n.date : now.slice(0, 10),
    completed: n.completed !== false,
    project: str(n.project, 300),
    summary: str(n.summary, 4000),
    change: str(n.change, 100),
    status: str(n.status, 200),
    releases: (Array.isArray(n.releases) ? n.releases : [])
      .filter((r) => r && (typeof r.number === 'string' || typeof r.number === 'number'))
      .map((r) => ({ number: String(r.number).slice(0, 20), id: Number.isInteger(r.id) ? r.id : null }))
      .slice(0, 20),
  };
  const existing = notes.find((x) => x.id === clean.id);
  const saved = { ...clean, createdAt: existing?.createdAt || now, updatedAt: now };
  const next = [saved, ...notes.filter((x) => x.id !== clean.id)].slice(0, LIMIT);
  fs.writeFileSync(FILE, JSON.stringify(next, null, 2) + '\n');
  return saved;
}

export function deleteNote(id) {
  fs.writeFileSync(FILE, JSON.stringify(read().filter((x) => x.id !== id), null, 2) + '\n');
  return { ok: true };
}
