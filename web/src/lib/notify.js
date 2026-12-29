import { displayName } from './util.js';
import { isMine } from './workitems.js';

// Each open Sprint Desk tab records when it was last alive and last focused, so tabs can agree on which
// one shows a system notification without talking to each other first.
export const TAB_ID = Math.random().toString(36).slice(2, 10);
const TABS_KEY = 'sd-tabs';
const ALIVE_MS = 3 * 60 * 1000;
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('sprint-desk-feed') : null;
const listeners = new Set();

function readTabs() {
  try {
    return JSON.parse(localStorage.getItem(TABS_KEY)) || {};
  } catch {
    return {};
  }
}

function writeTabs(tabs) {
  try {
    localStorage.setItem(TABS_KEY, JSON.stringify(tabs));
  } catch {}
}

function touch(focused) {
  const tabs = readTabs();
  const now = Date.now();
  for (const [id, t] of Object.entries(tabs)) if (now - t.alive > ALIVE_MS) delete tabs[id];
  tabs[TAB_ID] = { alive: now, focus: focused ? now : tabs[TAB_ID]?.focus || 0 };
  writeTabs(tabs);
}

let tracking = false;
export function trackTab() {
  if (tracking) return;
  tracking = true;
  touch(document.hasFocus());
  window.addEventListener('focus', () => touch(true));
  window.addEventListener('pageshow', () => touch(document.hasFocus()));
  document.addEventListener('visibilitychange', () => !document.hidden && touch(true));
  window.addEventListener('pagehide', () => {
    const tabs = readTabs();
    delete tabs[TAB_ID];
    writeTabs(tabs);
  });
  // Background tabs' timers can be slowed to once a minute, well inside ALIVE_MS.
  setInterval(() => touch(false), 30000);
}

/**
 * The tab that shows the notification: the most recently used one. For "Check now" it skips the tab that asked,
 * so checking from Settings in one tab notifies the tab you're demoing in.
 */
function notifierTab(sender, manual) {
  const tabs = readTabs();
  const now = Date.now();
  let ids = Object.keys(tabs).filter((id) => now - tabs[id].alive < ALIVE_MS);
  if (!ids.includes(sender)) ids.push(sender);
  if (manual && ids.length > 1) ids = ids.filter((id) => id !== sender);
  ids.sort((a, b) => (tabs[b]?.focus || 0) - (tabs[a]?.focus || 0) || a.localeCompare(b));
  return ids[0];
}

function deliver(msg) {
  for (const fn of listeners) fn(msg, msg.type === 'new' && notifierTab(msg.from, msg.manual) === TAB_ID);
}
if (channel) channel.onmessage = (e) => deliver(e.data);

/** fn(message, shouldNotify) runs for messages from every tab, this one included. */
export function onFeedMessage(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function announceNew(events, manual) {
  const msg = { type: 'new', events, from: TAB_ID, manual: !!manual };
  channel?.postMessage(msg);
  deliver(msg);
}

export function announceChange() {
  const msg = { type: 'changed', from: TAB_ID };
  channel?.postMessage(msg);
  deliver(msg);
}

export const canNotify = () => typeof Notification === 'function';
// Browsers only allow notifications in a secure context: https, or localhost and *.localhost even over plain http
// (Chrome still labels those "not secure"). On other http addresses (a name from the hosts file, a LAN IP) they refuse
// without asking, and the permission reads as denied; 'insecure' says why.
export const permission = () => (!canNotify() ? 'unsupported' : !window.isSecureContext ? 'insecure' : Notification.permission);

/** What to tell someone on an address where notifications can't work. */
export const insecureHint = () =>
  `Browsers only allow notifications over https or on a localhost address (even though Chrome still labels plain http localhost "not secure"). ${location.origin} is neither, so no setting here or in the browser will turn them on. Open Sprint Desk at a localhost address on the computer that runs it, like http://sprint.localhost, or over https, and allow them there.`;

/** Browsers only show the permission prompt reliably in response to a click, so ask on the first one. */
export function askOnFirstClick() {
  if (permission() !== 'default') return () => {};
  const ask = () => {
    window.removeEventListener('click', ask, true);
    Notification.requestPermission().catch(() => {});
  };
  window.addEventListener('click', ask, true);
  return () => window.removeEventListener('click', ask, true);
}

/** A feed entry's raw update ids, comments and files, whether it's one update or several squashed into one (lib/feed.js). */
export const idsOf = (e) => e.ids || [e.id];
export const commentsOf = (e) => e.comments || (e.kind === 'comment' || e.kind === 'mention' ? [e] : []);
export const filesOf = (e) => e.files || (e.kind === 'attachment' ? [e.attachment] : []);
const files = (n) => (n === 1 ? 'a file' : `${n} files`);

/** What an entry says someone did besides its lead update: "commented", "attached 2 files". */
export function extrasOf(e) {
  const kind = e.kind || 'added';
  const comments = commentsOf(e);
  const out = [];
  if (comments.length && kind !== 'comment' && kind !== 'mention') out.push(comments.some((c) => c.kind === 'mention') ? 'mentioned you' : comments.length === 1 ? 'commented' : `left ${comments.length} comments`);
  if (filesOf(e).length && kind !== 'attachment') out.push(`attached ${files(filesOf(e).length)}`);
  return out;
}

/** "a", "a and b", "a, b and c". */
export const joinAnd = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);

const article = (word) => (/^[aeiou]/i.test(word) ? 'an' : 'a');
const featureOf = (item) => [...(item.path || [])].reverse().find((p) => p.type === 'Feature') || item.path?.[item.path.length - 1];

const snippet = (text, n = 140) => {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** What one entry says, as a notification title and body. A squashed entry's lead update makes the title. */
function describe(e, me) {
  const [title, body] = describeLead(e, me);
  const comment = commentsOf(e).at(-1);
  const extra = [
    comment && e.kind !== 'comment' && e.kind !== 'mention' && snippet(comment.text),
    filesOf(e).length && e.kind !== 'attachment' && (filesOf(e).length === 1 ? `Attached ${filesOf(e)[0].name}` : `Attached ${filesOf(e).length} files`),
  ].filter(Boolean);
  return [title, [body, ...extra].join('\n')];
}

function describeLead(e, me) {
  if (e.kind === 'prCreated') return [`Pull request opened into ${e.pr.target}`, `${e.pr.title}\nPR ${e.pr.id} in ${e.pr.repo}${e.draft ? ' (draft)' : ''}`];
  if (e.kind === 'prMerged') return [`Merged into ${e.pr.target}`, `${e.pr.title}\nPR ${e.pr.id} in ${e.pr.repo}`];
  if (e.kind === 'prDeployed') return [`Deployed to ${e.env}`, `${e.pr.title}\nPR ${e.pr.id} in ${e.pr.repo}`];
  const who = e.mine || isMine(me, e.by) ? 'You' : displayName(e.by.displayName);
  const { item } = e;
  const comments = commentsOf(e);
  const attached = filesOf(e);
  const you = who === 'You' ? 'yourself' : 'you';
  if (e.assignedYou) {
    const did = e.how === 'created' ? `created ${article(item.type)} ${item.type}${e.backlog ? ' on the backlog' : ''}` : `added ${article(item.type)} ${item.type} to ${e.iteration.name}`;
    return [`${who} ${did} and assigned it to ${you}`, `#${item.id} ${item.title}${featureOf(item) ? `\n${featureOf(item).title}` : ''}`];
  }
  if (e.kind === 'assigned')
    return [e.how === 'created' ? `${who} created #${item.id} for ${you}` : `${who} assigned ${you} #${item.id}`, `${item.title}${featureOf(item) ? `\n${featureOf(item).title}` : ''}`];
  if (e.kind === 'mention') return [`${who} mentioned you on #${item.id}`, `${item.title}\n${snippet(comments.at(-1).text)}`];
  if (e.kind === 'comment')
    return [comments.length === 1 ? `${who} commented on #${item.id}` : `${who} left ${comments.length} comments on #${item.id}`, `${item.title}\n${snippet(comments.at(-1).text)}`];
  if (e.kind === 'reminder') return [`Reminder: ${item.title}`, `#${item.id}${e.text ? `\n${snippet(e.text, 200)}` : ''}`];
  if (e.kind === 'attachment') return [`${who} attached ${attached.length === 1 ? attached[0].name : `${attached.length} files`}`, `#${item.id} ${item.title}`];
  if (e.kind === 'removed') return [`${who} took ${article(item.type)} ${item.type} out of ${e.iteration.name}`, `#${item.id} ${item.title}${e.to ? `\nNow in ${e.to}` : ''}`];
  const meta = [featureOf(item)?.title, isMine(me, item.assignedTo) ? 'assigned to you' : item.assignedTo ? `for ${displayName(item.assignedTo.displayName)}` : 'unassigned'];
  const did = e.backlog && e.how === 'created' ? `created ${article(item.type)} ${item.type} on the backlog` : `added ${article(item.type)} ${item.type} to ${e.iteration.name}`;
  return [`${who} ${did}`, `#${item.id} ${item.title}\n${meta.filter(Boolean).join(' · ')}`];
}

/** The first two titles of a notification's events (a work item's, or a pull request's), and how many more. */
function titlesOf(events) {
  const titles = [...new Set(events.map((e) => e.pr?.title || e.item?.title).filter(Boolean))];
  return `${titles.slice(0, 2).join(', ')}${titles.length > 2 ? `, +${titles.length - 2} more` : ''}`;
}

/** One notification for a check's new events. It stays up until dismissed; clicking brings this tab forward. */
export function notifyEvents(events, me, onClick) {
  if (permission() !== 'granted' || !events.length) return;
  let title;
  let body;
  if (events.length === 1) {
    [title, body] = describe(events[0], me);
  } else if (events.every((e) => e.kind === 'prDeployed' && e.env === events[0].env)) {
    // One release carrying several of your pull requests.
    title = `${events.length} pull requests deployed to ${events[0].env}`;
    body = titlesOf(events);
  } else if (events.every((e) => e.kind === 'prMerged' || e.kind === 'prCreated') && new Set(events.map((e) => e.kind)).size === 1) {
    title = `${events.length} pull requests ${events[0].kind === 'prMerged' ? 'merged' : 'opened'}`;
    body = titlesOf(events);
  } else {
    const count = (k) => events.filter((e) => (e.assignedYou ? 'assigned' : e.kind || 'added') === k).length;
    const parts = [
      [count('reminder'), 'reminder', 'reminders'],
      [count('assigned'), 'assigned to you', 'assigned to you'],
      [count('mention'), 'mention', 'mentions'],
      [count('comment'), 'comment', 'comments'],
      [count('attachment'), 'attachment', 'attachments'],
      [count('added'), 'item added', 'items added'],
      [count('removed'), 'item taken out', 'items taken out'],
      [count('prCreated'), 'pull request opened', 'pull requests opened'],
      [count('prMerged'), 'pull request merged', 'pull requests merged'],
      [count('prDeployed'), 'deployment', 'deployments'],
    ].filter(([n]) => n);
    title =
      parts.length === 1 && count('added') && events.every((x) => !!x.backlog === !!events[0].backlog)
        ? `${events.length} items added to ${events[0].iteration.name}`
        : `${events.length} updates: ${parts.map(([n, one, many]) => `${n} ${n === 1 ? one : many}`).join(', ')}`;
    // Deployments have no one behind them.
    const people = [...new Set(events.filter((e) => e.by).map((e) => (e.mine || isMine(me, e.by) ? 'You' : displayName(e.by.displayName))))];
    body = `${people.length ? `From ${people.slice(0, 3).join(', ')}${people.length > 3 ? ` and ${people.length - 3} more` : ''}\n` : ''}${titlesOf(events)}`;
  }
  const n = new Notification(title, { body, tag: 'sprint-desk-feed', renotify: true, requireInteraction: true });
  n.onclick = () => {
    window.focus();
    n.close();
    onClick(events.length === 1 ? events[0].itemId : null);
  };
}
