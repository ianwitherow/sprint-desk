// Google Drive link discovery and HTML-to-text helpers shared by the server and the MCP.

const ENTITY_MAP = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

export function decodeEntities(s) {
  return s
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (_, e) => ENTITY_MAP[e])
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

const GOOGLE_URL_RE = /https?:\/\/(?:docs|drive|sheets|slides)\.google\.com\/[^\s"'<>)\]]+/gi;

export function parseDriveUrl(rawUrl) {
  const url = decodeEntities(rawUrl).replace(/[.,;]+$/, '');
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const p = u.pathname;
  let kind = 'file';
  if (p.includes('/document/')) kind = 'document';
  else if (p.includes('/spreadsheets/')) kind = 'spreadsheet';
  else if (p.includes('/presentation/')) kind = 'presentation';
  else if (p.includes('/forms/')) kind = 'form';
  else if (p.includes('/folders/')) kind = 'folder';

  const m = p.match(/\/(?:d|folders)\/([A-Za-z0-9_-]{10,})/) || [null, u.searchParams.get('id')];
  const fileId = m[1];
  if (!fileId) return null;
  return { url, fileId, kind, exports: exportLinks(kind, fileId) };
}

function exportLinks(kind, id) {
  switch (kind) {
    case 'document':
      return [
        { label: 'PDF', url: `https://docs.google.com/document/d/${id}/export?format=pdf` },
        { label: 'DOCX', url: `https://docs.google.com/document/d/${id}/export?format=docx` },
      ];
    case 'spreadsheet':
      return [
        { label: 'XLSX', url: `https://docs.google.com/spreadsheets/d/${id}/export?format=xlsx` },
        { label: 'PDF', url: `https://docs.google.com/spreadsheets/d/${id}/export?format=pdf` },
      ];
    case 'presentation':
      return [
        { label: 'PDF', url: `https://docs.google.com/presentation/d/${id}/export/pdf` },
        { label: 'PPTX', url: `https://docs.google.com/presentation/d/${id}/export/pptx` },
      ];
    case 'file':
      return [{ label: 'Download', url: `https://drive.google.com/uc?export=download&id=${id}` }];
    default:
      return [];
  }
}

/**
 * Find Google Drive links in one or more HTML strings. Anchor text is used as the label when present.
 * Returns one entry per distinct file id.
 */
export function findDriveLinks(sources) {
  const byId = new Map();
  for (const { html, source } of sources) {
    if (!html) continue;
    const anchorRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let a;
    while ((a = anchorRe.exec(html))) {
      const info = parseDriveUrl(a[1]);
      if (!info) continue;
      let label = htmlToText(a[2]).trim();
      if (!label || /^https?:\/\//i.test(label)) label = precedingLabel(html, a.index);
      add(info, label, source);
    }
    for (const m of html.matchAll(GOOGLE_URL_RE)) {
      const info = parseDriveUrl(m[0]);
      if (info) add(info, precedingLabel(html, m.index), source);
    }
  }
  return [...byId.values()];

  function add(info, label, source) {
    const existing = byId.get(info.fileId);
    if (existing) {
      if (!existing.label && label && label !== info.url) existing.label = label;
      if (!existing.sources.includes(source)) existing.sources.push(source);
      return;
    }
    byId.set(info.fileId, { ...info, label: label && label !== info.url ? label : '', sources: [source] });
  }
}

/** Bare links are usually introduced by a caption like "Design Template:" on the line before or just ahead of them. */
function precedingLabel(html, index) {
  let before = html.slice(Math.max(0, index - 600), index);
  // An href attribute or an unclosed tag at the end belongs to the link itself.
  before = before.replace(/<[^>]*$/, '');
  const lines = htmlToText(before).split('\n').map((l) => l.trim()).filter(Boolean);
  let line = lines[lines.length - 1] || '';
  if (/https?:\/\//i.test(line)) line = line.replace(/.*https?:\/\/\S+\s*/i, '');
  if (line.length > 80) line = line.split(/[.!?]\s+/).pop();
  line = line.replace(/[\s:\-–(]+$/, '').replace(/^[-*\d.)\s]+/, '').trim();
  return line.length >= 3 && line.length <= 80 ? line : '';
}

export const DRIVE_TAG = 'gdrive:';

export function driveAttachmentComment(fileId, url) {
  return `${DRIVE_TAG}${fileId} | ${url}`;
}

export function driveIdFromComment(comment) {
  const m = (comment || '').match(/gdrive:([A-Za-z0-9_-]+)/);
  return m ? m[1] : null;
}

/**
 * `image(src)` says what a picture becomes; by default its address, or [image] for one pasted in (a data: URI, never
 * worth spelling out).
 */
export function htmlToText(html, { image } = {}) {
  if (!html) return '';
  let s = html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, text) => {
      const t = text.replace(/<[^>]+>/g, '').trim();
      const h = decodeEntities(href);
      // @mentions link to "#"; work item links are clearer as #id.
      if (!/^https?:/i.test(h)) return t;
      const wi = h.match(/\/_workitems\/edit\/(\d+)/);
      if (wi) return t && t !== h && !/^\d+$/.test(t) ? `${t} (#${wi[1]})` : `#${wi[1]}`;
      return t && decodeEntities(t) !== h ? `${t} (${h})` : h;
    })
    .replace(/<img\b[^>]*src=["']([^"']+)["'][^>]*>/gi, (_, src) => (image ? image(decodeEntities(src)) : /^data:/i.test(src.trim()) ? '[image]' : `[image: ${decodeEntities(src)}]`))
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<\/(p|div|h[1-6]|tr|ul|ol|table|blockquote)>/gi, '\n')
    .replace(/<(td|th)[^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  return s
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
