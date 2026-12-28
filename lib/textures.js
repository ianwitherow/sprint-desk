import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

// Background textures the user added (e.g. from transparenttextures.com), downloaded once and served locally.
export const TEXTURES_DIR = path.join(DATA_DIR, 'textures');
const TYPES = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' };
const EXTS = new Set(Object.values(TYPES));
const MAX_BYTES = 2 * 1024 * 1024;

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });

const NAMES = path.join(TEXTURES_DIR, 'names.json');

/** "ag-square" -> "Ag square", the name suggested from an image's file name. */
export const nameFromFile = (slug) => {
  const words = slug.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

function readNames() {
  try {
    return JSON.parse(fs.readFileSync(NAMES, 'utf8'));
  } catch {
    return {};
  }
}

export function listTextures() {
  let files = [];
  try {
    files = fs.readdirSync(TEXTURES_DIR);
  } catch {
    return [];
  }
  const names = readNames();
  return files
    .filter((f) => EXTS.has(path.extname(f).toLowerCase()))
    .map((f) => {
      const slug = path.basename(f, path.extname(f));
      return { id: slug, name: names[slug] || nameFromFile(slug), url: `/textures-custom/${encodeURIComponent(f)}` };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Pulls the image URL out of pasted CSS (`background-image: url("...")`) or takes a bare link. */
export function extractUrl(input) {
  const text = String(input || '').trim();
  const fromCss = /url\(\s*["']?([^"')\s]+)["']?\s*\)/i.exec(text)?.[1];
  const raw = fromCss || /https?:\/\/\S+/i.exec(text)?.[0];
  if (!raw) throw bad('Paste the CSS from the site, or a link to the image.');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw bad(`"${raw}" isn't a valid link.`);
  }
  if (!/^https?:$/.test(url.protocol)) throw bad('Only http(s) links are supported.');
  return url;
}

/** Downloads the image and saves a local copy under `name` (defaults to one from the file name); returns the texture. */
export async function addTexture(input, name) {
  const url = extractUrl(input);
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw bad(`Couldn't download the image (HTTP ${res.status}).`);
  const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const ext = TYPES[type];
  if (!ext) throw bad(`That link isn't a PNG, JPEG, GIF or WebP image (got ${type || 'unknown type'}).`);
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > MAX_BYTES) throw bad('That image is over 2 MB.');
  const slug =
    path
      .basename(url.pathname, path.extname(url.pathname))
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-+|-+$/g, '') || `texture-${Date.now()}`;
  fs.mkdirSync(TEXTURES_DIR, { recursive: true });
  for (const e of EXTS) fs.rmSync(path.join(TEXTURES_DIR, slug + e), { force: true });
  fs.writeFileSync(path.join(TEXTURES_DIR, slug + ext), data);
  const names = readNames();
  if (name?.trim()) names[slug] = name.trim().slice(0, 60);
  else delete names[slug];
  fs.writeFileSync(NAMES, JSON.stringify(names, null, 2));
  return listTextures().find((t) => t.id === slug);
}

// Removed textures wait here so Undo can bring them back; removing one again replaces its copy.
const TRASH = path.join(TEXTURES_DIR, '.removed');

export function removeTexture(id) {
  if (!/^[a-z0-9-_]+$/.test(id || '')) throw bad('Bad texture id');
  fs.mkdirSync(TRASH, { recursive: true });
  for (const e of EXTS) {
    fs.rmSync(path.join(TRASH, id + e), { force: true });
    const file = path.join(TEXTURES_DIR, id + e);
    if (fs.existsSync(file)) fs.renameSync(file, path.join(TRASH, id + e));
  }
  const names = readNames();
  const name = names[id] || null;
  if (name) {
    delete names[id];
    fs.writeFileSync(NAMES, JSON.stringify(names, null, 2));
  }
  return { ok: true, id, name };
}

/** Brings back a texture removeTexture took away (Undo), with its name. */
export function restoreTexture(id, name) {
  if (!/^[a-z0-9-_]+$/.test(id || '')) throw bad('Bad texture id');
  let found = false;
  for (const e of EXTS) {
    const kept = path.join(TRASH, id + e);
    if (fs.existsSync(kept)) {
      fs.renameSync(kept, path.join(TEXTURES_DIR, id + e));
      found = true;
    }
  }
  if (!found) throw bad("That texture can't be brought back anymore.");
  if (name) {
    const names = readNames();
    names[id] = String(name).slice(0, 60);
    fs.writeFileSync(NAMES, JSON.stringify(names, null, 2));
  }
  return listTextures().find((t) => t.id === id);
}
