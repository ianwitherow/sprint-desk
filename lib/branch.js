// Shared by the server, the MCP and the web app (imported by relative path from web/src).

export const DEFAULT_BRANCH = { branchFormat: '{type}/{id}-{slug}', branchSeparator: '-', branchCase: 'lower', branchFolder: '' };

// "Form 12A", "Form 3", "form #2", "Form 12-S" -> number 12A / 3 / 2 / 12S
const FORM_RE = /\be?form\s*#?\s*(\d+)(?:\s*-?\s*([a-z])\b)?/i;

function formOf(text) {
  const m = FORM_RE.exec(text || '');
  return m ? `Form${m[1]}${(m[2] || '').toUpperCase()}` : '';
}

const pascal = (text) =>
  (text || '')
    .replace(/\([^)]*\)/g, ' ')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join('');

/** Item plus its parent chain, nearest first. Accepts `ancestors` (root first) or `path` (root first). */
function lineage(item) {
  const up = item.ancestors || item.path || [];
  return [item, ...[...up].reverse()];
}

/** Form number from the item or any parent, else the nearest Feature's name, else the fallback setting. */
export function branchFolder(item, fallback = '') {
  const chain = lineage(item);
  for (const n of chain) {
    const f = formOf(n.title);
    if (f) return f;
  }
  const feature = chain.find((n) => n.type === 'Feature');
  return pascal(feature?.title) || fallback;
}

export function branchName(cfg, item) {
  const c = { ...DEFAULT_BRANCH, ...(typeof cfg === 'string' ? { branchFormat: cfg } : cfg || {}) };
  const sep = c.branchSeparator === '_' ? '_' : '-';
  const words = item.title
    .replace(FORM_RE, (m) => ` ${formOf(m)} `)
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => (c.branchCase === 'keep' || /^Form\d/.test(w) ? w : w.toLowerCase()));
  let slug = '';
  for (const w of words) {
    if ((slug + sep + w).length > 50 && slug) break;
    slug = slug ? slug + sep + w : w;
  }
  const type = (item.type || '').toLowerCase().includes('bug') ? 'bugfix' : 'feature';
  return (c.branchFormat || DEFAULT_BRANCH.branchFormat)
    .replaceAll('{id}', item.id)
    .replaceAll('{slug}', slug)
    .replaceAll('{type}', type)
    .replaceAll('{Type}', type[0].toUpperCase() + type.slice(1))
    .replaceAll('{folder}', branchFolder(item, c.branchFolder))
    .replace(/\/{2,}/g, '/')
    .replace(/^\/|\/$/g, '');
}
