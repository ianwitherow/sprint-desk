import { attachmentUrl } from './api.js';

export function timeAgo(iso) {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  if (s < 86400 * 365) return `${Math.floor(s / 86400 / 30)}mo ago`;
  return `${Math.floor(s / 86400 / 365)}y ago`;
}

/**
 * The moment `n` workdays after `iso`, at the same time of day, skipping Saturdays and Sundays. Something from a
 * weekend counts from the start of Monday.
 */
export function workdaysAfter(iso, n) {
  const d = new Date(iso);
  const weekend = () => d.getDay() === 0 || d.getDay() === 6;
  if (weekend()) {
    while (weekend()) d.setDate(d.getDate() + 1);
    d.setHours(0, 0, 0, 0);
  }
  for (let left = n; left > 0; ) {
    d.setDate(d.getDate() + 1);
    if (!weekend()) left--;
  }
  return d;
}

export function dayLabel(iso) {
  const d = new Date(iso);
  const today = new Date();
  const startOf = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((startOf(today) - startOf(d)) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  if (diff < 7) return d.toLocaleDateString(undefined, { weekday: 'long' });
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

/**
 * The team's iterations with future sprints cut to the next `upcoming` (Settings > My team; 0 or missing keeps them
 * all). keepId (the sprint being viewed) always stays.
 */
/**
 * Where each dated sprint sits relative to today, by id: 'current', 'previous' (the last one to finish), 'next' (the
 * first one coming), or 'past' / 'future' for the rest.
 */
export function sprintRels(iterations) {
  const dated = iterations.filter((i) => i.startDate).sort((a, b) => a.startDate.localeCompare(b.startDate));
  const past = dated.filter((i) => i.timeFrame === 'past');
  const prev = past[past.length - 1];
  const next = dated.find((i) => i.timeFrame === 'future');
  return new Map(dated.map((i) => [i.id, i.timeFrame === 'current' ? 'current' : i === prev ? 'previous' : i === next ? 'next' : i.timeFrame === 'past' ? 'past' : 'future']));
}

export function limitUpcoming(iterations, upcoming, keepId) {
  if (!upcoming) return iterations;
  const future = iterations.filter((i) => i.startDate && i.timeFrame === 'future').sort((a, b) => a.startDate.localeCompare(b.startDate));
  const hide = new Set(future.slice(upcoming).map((i) => i.id));
  hide.delete(keepId);
  return hide.size ? iterations.filter((i) => !hide.has(i.id)) : iterations;
}

// Building a date format is slow (toLocaleDateString builds one each call) and the tree formats dates on every row.
const DATE_FORMATS = new Map();
export function fmtDate(iso, opts = { month: 'short', day: 'numeric' }) {
  const key = JSON.stringify(opts);
  let f = DATE_FORMATS.get(key);
  if (!f) DATE_FORMATS.set(key, (f = new Intl.DateTimeFormat(undefined, { ...opts, timeZone: 'UTC' })));
  const d = new Date(iso);
  // format() throws on an invalid date, where toLocaleDateString said so.
  return Number.isNaN(d.getTime()) ? 'Invalid Date' : f.format(d);
}

export function fmtSize(n) {
  if (n == null) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** First name and the name after it: "Josue Perez Ortega" (or "Perez Ortega, Josue") is JP. */
export function initials(name) {
  if (!name) return '?';
  const parts = displayName(name).replace(/\(.*?\)|<.*?>/g, ' ').trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || '?') + (parts[1]?.[0] || '')).toUpperCase();
}

export function hue(name) {
  let h = 0;
  for (const c of name || '') h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 360;
}

/** "Last, First" -> "First Last" for friendlier display. */
export function displayName(name) {
  if (!name) return '';
  const m = name.match(/^([^,]+),\s*(.+)$/);
  return m ? `${m[2]} ${m[1]}` : name;
}

export function firstName(name) {
  return displayName(name).split(' ')[0];
}

/** How names show in the Tree (Settings > Appearance). */
export const NAME_STYLES = [
  { id: 'initials', label: 'Initials' },
  { id: 'first', label: 'First name' },
  { id: 'full', label: 'Full name' },
];

/**
 * Labels names in a style. 'first' gives the first name, with the last initial when two of `people` share that first
 * name ("Chris B."), and the full name when they share the initial too. 'full' and 'initials' give the full name.
 */
export function nameFormatter(people, style) {
  const clean = (name) => displayName(name).replace(/\(.*?\)|<.*?>/g, ' ').replace(/\s+/g, ' ').trim();
  const split = (name) => {
    const p = clean(name).split(' ');
    return { full: p.join(' '), first: p[0] || '', initial: p.length > 1 ? p[1][0].toUpperCase() : '' };
  };
  // Who shares a first name, and a first name and initial. People count by full name: the same person can come from the
  // team list and from an assignment with different ids.
  const who = new Map();
  const add = (k, name) => (who.get(k) || who.set(k, new Set()).get(k)).add(name);
  for (const p of people) {
    if (!p?.displayName) continue;
    const { full, first, initial } = split(p.displayName);
    add(first.toLowerCase(), full.toLowerCase());
    add(`${first} ${initial}`.toLowerCase(), full.toLowerCase());
  }
  const shared = (k) => (who.get(k.toLowerCase())?.size || 0) > 1;
  return (name) => {
    if (!name) return '';
    if (style !== 'first') return displayName(name);
    const { full, first, initial } = split(name);
    if (!first) return displayName(name);
    if (!shared(first)) return first;
    if (initial && !shared(`${first} ${initial}`)) return `${first} ${initial}.`;
    return full;
  };
}

export { branchName } from '../../../lib/branch.js';

/**
 * Cleans work item HTML for display. With refs, work item references (#1234, AB#1234, and Azure DevOps links to
 * _workitems/edit/1234) become in-app links: <a data-wi="1234" href="#item=1234">, which the page opens itself.
 */
export function sanitize(html, { refs = false } = {}) {
  const doc = new DOMParser().parseFromString(`<div>${html || ''}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  root.querySelectorAll('script,style,iframe,object,embed,form,link,meta,base').forEach((n) => n.remove());
  root.querySelectorAll('*').forEach((el) => {
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || name === 'srcset' || name === 'style') el.removeAttribute(attr.name);
      if ((name === 'href' || name === 'src') && /^\s*(javascript|data|vbscript):/i.test(attr.value) && !(el.tagName === 'IMG' && /^\s*data:image\//i.test(attr.value))) {
        el.removeAttribute(attr.name);
      }
    }
    // ADO @mentions are links that only work inside ADO; show them as plain mention text.
    if (el.tagName === 'A' && el.hasAttribute('data-vss-mention')) {
      const span = doc.createElement('span');
      span.className = 'mention';
      span.textContent = '@' + displayName(el.textContent.replace(/^@/, ''));
      el.replaceWith(span);
      return;
    }
    const wi = refs && el.tagName === 'A' && (el.getAttribute('href') || '').match(/\/_workitems\/edit\/(\d+)/i);
    if (wi) {
      el.setAttribute('href', `#item=${wi[1]}`);
      el.setAttribute('data-wi', wi[1]);
    } else if (el.tagName === 'A') {
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer');
    }
    if (el.tagName === 'IMG' && /dev\.azure\.com\/.*\/_apis\/wit\/attachments\//i.test(el.getAttribute('src') || '')) {
      el.setAttribute('src', attachmentUrl(el.getAttribute('src')));
    }
  });
  for (const el of root.querySelectorAll('div, p')) {
    if (!el.textContent.trim() && !el.querySelector('img, table, hr') && el.querySelector('br')) el.className = 'rich-gap';
  }
  if (refs) linkRefs(doc, root);
  return root.innerHTML;
}

// #1234 or AB#1234 standing on its own (not part of a URL or a longer word); 3+ digits so "step #2" stays text.
const REF = /(?<![\w/#&])(?:AB)?#(\d{3,7})\b/g;
const HAS_REF = new RegExp(REF.source); // not global: .test() on a global regex resumes from its last match

/** Turns work item references in text nodes into in-app links, leaving existing links and code alone. */
function linkRefs(doc, root) {
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement.closest('a, code, pre') || !HAS_REF.test(n.nodeValue) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
  for (const n of nodes) {
    const frag = doc.createDocumentFragment();
    let last = 0;
    for (const m of n.nodeValue.matchAll(REF)) {
      if (m.index > last) frag.append(n.nodeValue.slice(last, m.index));
      const a = doc.createElement('a');
      a.setAttribute('href', `#item=${m[1]}`);
      a.setAttribute('data-wi', m[1]);
      a.textContent = m[0];
      frag.append(a);
      last = m.index + m[0].length;
    }
    if (last < n.nodeValue.length) frag.append(n.nodeValue.slice(last));
    n.replaceWith(frag);
  }
}

/** Splits a commit message into text and work item references (#123, AB#123). */
export function splitRefs(msg) {
  const parts = [];
  let last = 0;
  for (const m of msg.matchAll(/(?:AB)?#(\d{2,7})\b/g)) {
    if (m.index > last) parts.push({ text: msg.slice(last, m.index) });
    parts.push({ text: m[0], id: Number(m[1]) });
    last = m.index + m[0].length;
  }
  if (last < msg.length) parts.push({ text: msg.slice(last) });
  return parts;
}

// Azure DevOps addresses for repositories and branches. A pull request's own address gives its repository's (in
// whatever project it's in); a repository named on its own is taken to be in the configured project.
const projectBase = (config) => (config?.org && config?.project ? `https://dev.azure.com/${encodeURIComponent(config.org)}/${encodeURIComponent(config.project)}` : null);
export const repoUrlOf = (config, repo) => (projectBase(config) && repo ? `${projectBase(config)}/_git/${encodeURIComponent(repo)}` : null);
export const branchUrlOf = (config, repo, branch) => (repoUrlOf(config, repo) && branch ? `${repoUrlOf(config, repo)}?version=GB${encodeURIComponent(branch)}` : null);
export const prRepoUrl = (pr) => (pr?.url?.includes('/pullrequest/') ? pr.url.replace(/\/pullrequest\/.*$/, '') : null);
/** A branch of a pull request's repository: its target unless another is named (its source, say). */
export const prBranchUrl = (pr, branch = pr?.target) => (prRepoUrl(pr) && branch ? `${prRepoUrl(pr)}?version=GB${encodeURIComponent(branch)}` : null);
/** Props for a link out: a new tab, without the click reaching the row or card under it. Nothing without an address. */
export const outLink = (href) => (href ? { href, target: '_blank', rel: 'noopener noreferrer', onClick: (e) => e.stopPropagation() } : {});

/** The team's backlog in Azure DevOps. */
export function backlogUrl(config, team) {
  if (!config?.org || !config?.project || !team) return null;
  return `https://dev.azure.com/${encodeURIComponent(config.org)}/${encodeURIComponent(config.project)}/_backlogs/backlog/${encodeURIComponent(team)}`;
}

/** A sprint's taskboard in Azure DevOps, e.g. .../YourProject/_sprints/taskboard/YourTeam/YourProject/YourTeam/Sprints/2026/Sprint 2026-24 */
export function sprintUrl(config, team, iterationPath) {
  if (!config?.org || !config?.project || !team || !iterationPath) return null;
  const path = iterationPath.split('\\').map(encodeURIComponent).join('/');
  return `https://dev.azure.com/${encodeURIComponent(config.org)}/${encodeURIComponent(config.project)}/_sprints/taskboard/${encodeURIComponent(team)}/${path}`;
}

/**
 * Puts text on the clipboard, with html alongside for apps that paste rich text. The Clipboard API is only there on
 * https and localhost, so on a plain http address (sprintdesk.local, a LAN IP) this falls back to the browser's older
 * copy command, which works anywhere as long as it runs from a click or key press.
 */
/**
 * The files a paste carries: a screenshot, or files copied in Explorer or Finder. None when it carries text too: Excel
 * and Word put a picture of what was copied beside the text, and the text is what was meant. A screenshot is always
 * "image.png", so it gets a dated name, which tells attachments apart.
 */
export function pastedFiles(e, only) {
  const data = e.clipboardData;
  if (!data || data.getData('text/plain')) return [];
  const files = [...data.files].filter((f) => !only || only.test(f.type));
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return files.map((f, i) =>
    f.name && !/^image\.\w+$/i.test(f.name)
      ? f
      : new File([f], `screenshot-${stamp}${files.length > 1 ? `-${i + 1}` : ''}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: f.type }),
  );
}

export async function copyText(text, html) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      if (html && 'ClipboardItem' in window) {
        const blob = (s, type) => new Blob([s], { type });
        await navigator.clipboard.write([new ClipboardItem({ 'text/html': blob(html, 'text/html'), 'text/plain': blob(text, 'text/plain') })]);
      } else await navigator.clipboard.writeText(text);
      return;
    } catch {}
  }
  const put = (e) => {
    e.preventDefault();
    e.clipboardData.setData('text/plain', text);
    if (html) e.clipboardData.setData('text/html', html);
  };
  document.addEventListener('copy', put, true);
  try {
    if (!document.execCommand('copy')) throw new Error('The browser blocked copying');
  } finally {
    document.removeEventListener('copy', put, true);
  }
}

export function cx(...args) {
  return args.filter(Boolean).join(' ');
}

export function load(key, fallback) {
  try {
    const v = localStorage.getItem('sd:' + key);
    return v == null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
}

export function save(key, value) {
  try {
    localStorage.setItem('sd:' + key, JSON.stringify(value));
  } catch {}
}

/** "1 week", "3 weeks": the count and the word, singular for exactly one. */
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
