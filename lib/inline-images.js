// Screenshots inside a description or comment. In the HTML Claude writes, <img src="/absolute/path.png"> (or a
// C:\ path, or file://) names a local picture. When the change is applied, the file is uploaded as an Azure DevOps
// attachment and the src points at the upload, the way pasting an image into a description in Azure DevOps works.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_IMAGE_BYTES = 60 * 1024 * 1024;
const IMG_SRC = /(<img\b[^>]*?\bsrc\s*=\s*)(["'])(.*?)\2/gi;
const PICTURE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;

/** The local file an <img> src names, or null for a web address, data: URI or attachment URL. */
function localPath(src) {
  const s = src.trim();
  if (/^file:\/\//i.test(s)) return fileURLToPath(s);
  if (s.startsWith('/')) return s;
  // A Windows path, when this runs under WSL: C:\x\y.png is /mnt/c/x/y.png.
  const win = /^([a-z]):[\\/](.*)$/i.exec(s);
  if (win) return process.platform === 'win32' ? s : `/mnt/${win[1].toLowerCase()}/${win[2].replace(/\\/g, '/')}`;
  return null;
}

/** The local pictures an HTML string shows, checked now so the preview can say what will be uploaded. */
export function findLocalImages(html) {
  const out = [];
  for (const m of String(html || '').matchAll(IMG_SRC)) {
    const file = localPath(m[3]);
    if (!file || out.some((i) => i.src === m[3])) continue;
    const st = fs.statSync(file, { throwIfNoEntry: false });
    if (!st?.isFile()) throw new Error(`Inline image not found: ${file}`);
    if (!PICTURE.test(file)) throw new Error(`An inline image must be a picture (png, jpg, gif, webp): ${file}`);
    if (st.size > MAX_IMAGE_BYTES) throw new Error(`${path.basename(file)} is ${(st.size / 1048576).toFixed(1)} MB; the limit is 60 MB`);
    out.push({ src: m[3], file, name: path.basename(file), size: st.size });
  }
  return out;
}

/** "a.png (54 KB), b.png (1.2 MB)" for a preview. */
export const describeImages = (images) =>
  images.map((i) => `${i.name} (${i.size > 1048576 ? `${(i.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(i.size / 1024))} KB`})`).join(', ');

/** Uploads each local picture and points its src at the upload. Returns the HTML to save. */
export async function uploadLocalImages(ado, html, images) {
  if (!images?.length) return html;
  const urls = new Map();
  for (const img of images) urls.set(img.src, (await ado.uploadFile(img.name, fs.readFileSync(img.file))).url);
  return html.replace(IMG_SRC, (all, before, q, src) => (urls.has(src) ? `${before}${q}${urls.get(src)}${q}` : all));
}
