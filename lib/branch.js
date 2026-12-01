// Shared by the server, the MCP and the web app (imported by relative path from web/src).

export const DEFAULT_BRANCH = { branchFormat: '{type}/{id}-{slug}', branchSeparator: '-', branchCase: 'lower', branchFolder: '', branchRules: [] };

/** Item plus its parent chain, nearest first. Accepts `ancestors` or `path` (both root first). */
function lineage(item) {
  const up = item.ancestors || item.path || [];
  return [item, ...[...up].reverse()];
}

function compile(pattern) {
  try {
    return pattern ? new RegExp(pattern, 'i') : null;
  } catch {
    return null;
  }
}

/** "$1" style references to the match; the result keeps only characters that are safe in a ref name. */
function expand(template, m) {
  return template.replace(/\$(\d)/g, (x, n) => (m[Number(n)] || '').replace(/\s+/g, '')).replace(/[^A-Za-z0-9._/-]+/g, '');
}

/**
 * First folder rule whose pattern matches the item's title or a parent's (rules in order, nearest item first).
 * Returns { folder, rule } where rule is the matching RegExp, or the fallback folder with no rule.
 */
export function resolveFolder(item, rules = [], fallback = '') {
  const chain = lineage(item);
  for (const r of rules) {
    const re = compile(r?.pattern);
    if (!re) continue;
    for (const n of chain) {
      const m = re.exec(n.title || '');
      if (m) {
        const folder = expand(r.folder || '$0', m);
        if (folder) return { folder, rule: re };
      }
    }
  }
  return { folder: fallback || '', rule: null };
}

export function branchFolder(item, rules, fallback) {
  return resolveFolder(item, rules, fallback).folder;
}

export function branchName(cfg, item) {
  const c = { ...DEFAULT_BRANCH, ...(typeof cfg === 'string' ? { branchFormat: cfg } : cfg || {}) };
  const format = c.branchFormat || DEFAULT_BRANCH.branchFormat;
  const sep = c.branchSeparator === '_' ? '_' : '-';
  const usesFolder = /\{folder\}/i.test(format);
  const { folder, rule } = usesFolder ? resolveFolder(item, c.branchRules, c.branchFolder) : { folder: '', rule: null };
  // When a rule supplied the folder, its match is dropped from the title so it isn't repeated in the slug.
  const stripped = rule ? item.title.replace(new RegExp(rule.source, 'gi'), ' ') : item.title;
  const title = /[A-Za-z0-9]/.test(stripped) ? stripped : item.title;
  const words = title
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => (c.branchCase === 'keep' ? w : w.toLowerCase()));
  let slug = '';
  for (const w of words) {
    if ((slug + sep + w).length > 50 && slug) break;
    slug = slug ? slug + sep + w : w;
  }
  const type = (item.type || '').toLowerCase().includes('bug') ? 'bugfix' : 'feature';
  const values = { id: String(item.id), slug, type, folder };
  // The token's own casing sets the output: {slug} as is, {Slug} each word capitalized, {SLUG} all caps.
  return format
    .replace(/\{(id|slug|type|folder)\}/gi, (m, name) => {
      const v = values[name.toLowerCase()];
      if (name === name.toLowerCase()) return v;
      if (name === name.toUpperCase()) return v.toUpperCase();
      return v.replace(/(^|[-_/])([a-z])/g, (x, pre, ch) => pre + ch.toUpperCase());
    })
    .replace(/\/{2,}/g, '/')
    .replace(/^\/|\/$/g, '');
}
