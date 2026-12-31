// Pictures in a work item's description, acceptance criteria, repro steps and comments, for the MCP. Text never carries
// them (a pasted screenshot is a data: URI that would be thousands of tokens, and can't be seen as text): work_item
// shows [image N], numbered in the order it shows the fields, and get_image returns picture N as an image.
import { decodeEntities } from './links.js';

const IMG = /<img\b[^>]*src=["']([^"']+)["'][^>]*>/gi;
// Images up to this size go back as an image; bigger ones as a saved file to read (the API takes 5 MB, base64 included).
export const MAX_IMAGE_BYTES = 3.5 * 1024 * 1024;

/** { list: [{ n, src, where }], numberOf(src) }: each picture once, by its source as htmlToText passes it. */
export function itemImages(d) {
  const list = [];
  const seen = new Map();
  const scan = (html, where) => {
    for (const m of String(html || '').matchAll(IMG)) {
      const src = decodeEntities(m[1]);
      if (seen.has(src)) continue;
      seen.set(src, list.length + 1);
      list.push({ n: list.length + 1, src, where });
    }
  };
  scan(d.description, 'Description');
  scan(d.acceptanceCriteria, 'Acceptance Criteria');
  scan(d.reproSteps, 'Repro Steps');
  for (const c of d.comments || []) scan(c.html, `Comment by ${c.author}, ${c.date?.slice(0, 10) || ''}`.trim());
  return { list, numberOf: (src) => seen.get(src) };
}

const size = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const dataUri = (src) => /^data:([\w/+.-]+)?(;base64)?,(.*)$/is.exec(src);

/** "pasted PNG, 240 KB" or "image.png": what a picture is, without fetching it. */
export function describeImage(src) {
  const d = dataUri(src);
  if (d) return `pasted ${(d[1] || 'image').replace(/^image\//, '').toUpperCase()}, ${size(d[2] ? (d[3].length * 3) / 4 : d[3].length)}`;
  try {
    const u = new URL(src);
    return u.searchParams.get('fileName') || decodeURIComponent(u.pathname.split('/').pop() || 'image');
  } catch {
    return 'image';
  }
}

const EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/svg+xml': '.svg', 'image/bmp': '.bmp' };
const MIME = Object.fromEntries(Object.entries(EXT).map(([m, e]) => [e, m]));

/** The picture's bytes, type and a file name: a data: URI decoded, or an Azure DevOps attachment downloaded. */
export async function loadImage(ado, src, n) {
  const d = dataUri(src);
  if (d) {
    const mime = (d[1] || 'image/png').toLowerCase();
    const buffer = d[2] ? Buffer.from(d[3], 'base64') : Buffer.from(decodeURIComponent(d[3]));
    return { buffer, mime, name: `image-${n}${EXT[mime] || '.png'}` };
  }
  if (!ado.isAttachmentUrl(src)) throw new Error(`Image ${n} is on another site (${src}); it can't be fetched from here.`);
  const { buffer, contentType } = await ado.downloadAttachment(src);
  const base = (describeImage(src) || `image-${n}`).replace(/[<>:"/\\|?*]/g, '_');
  const ext = (base.match(/\.\w+$/) || [''])[0].toLowerCase();
  const mime = (contentType || '').split(';')[0].trim().toLowerCase();
  return { buffer, mime: mime.startsWith('image/') ? mime : MIME[ext] || 'image/png', name: `${n}-${base}${ext ? '' : EXT[mime] || '.png'}` };
}
