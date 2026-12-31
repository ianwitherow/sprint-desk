import { isNiceToHave } from './priority.js';
import { columnIndex, startState } from './workflow.js';
import { BookOpen, Bug, ClipboardCheck, Crown, Target, Trophy, TriangleAlert } from 'lucide-react';

const FALLBACK_TYPE_COLORS = {
  'Epic': '#ff7b00', 'Feature': '#a259d9', 'Product Backlog Item': '#009ccc', 'User Story': '#009ccc',
  'Bug': '#cc293d', 'Task': '#e5b821', 'Issue': '#b4009e', 'Impediment': '#b4009e', 'Test Case': '#00a3a3',
};

const TYPE_ICONS = {
  'Epic': Crown,
  'Feature': Trophy,
  'User Story': BookOpen,
  'Product Backlog Item': BookOpen,
  'Requirement': BookOpen,
  'Bug': Bug,
  'Task': ClipboardCheck,
  'Issue': TriangleAlert,
  'Impediment': TriangleAlert,
};

const CATEGORY = { Proposed: 'todo', InProgress: 'doing', Resolved: 'done', Completed: 'done', Removed: 'removed' };
const FALLBACK_DONE = new Set(['done', 'closed', 'completed', 'resolved']);

export function typeColor(types, type) {
  const c = types?.[type]?.color || FALLBACK_TYPE_COLORS[type] || '#8a8f98';
  // Feature purple from ADO is too dark to read on a dark background.
  return c.toLowerCase() === '#773b93' ? '#a259d9' : c;
}

export function typeIcon(type) {
  return TYPE_ICONS[type] || Target;
}

export function stateInfo(types, item) {
  const s = types?.[item.type]?.states?.[item.state];
  if (s) return { color: s.color, category: CATEGORY[s.category] || 'todo' };
  const k = (item.state || '').toLowerCase();
  if (k === 'removed') return { color: '#8a8f98', category: 'removed' };
  return FALLBACK_DONE.has(k) ? { color: '#339947', category: 'done' } : { color: '#b2b2b2', category: 'todo' };
}

/** In a parked state (Settings > Workflow): paused work, open but not being done. */
export const isParked = (types, item) => !!types?.[item.type]?.states?.[item.state]?.parked;

export const REPRO_STEPS = 'Microsoft.VSTS.TCM.ReproSteps';
/**
 * Where a type keeps its main text, as its form in Azure DevOps shows it (lib/ado.js mainTextField): Repro Steps when
 * the form has that and not Description, or Repro Steps first (a Bug, usually); else Description.
 */
export function mainTextOf(types, type) {
  const texts = types?.[type]?.texts;
  if (!texts?.includes(REPRO_STEPS)) return 'System.Description';
  const d = texts.indexOf('System.Description');
  return d < 0 || texts.indexOf(REPRO_STEPS) < d ? REPRO_STEPS : 'System.Description';
}

export function isDone(types, item) {
  const c = stateInfo(types, item).category;
  return c === 'done' || c === 'removed';
}

/**
 * Open parents with everything under them finished (at least one child done, the rest done or removed) that haven't
 * moved past being started: still to do, or in the type's started state. One further along (Review, QA) is waiting on
 * its own steps, not forgotten. Children that aren't loaded count through the server's `outsideKids`; a child neither
 * covers keeps the parent off. Returns id -> { done }, the number of children done.
 */
export function readyToClose(items, types, config) {
  const out = new Map();
  if (!items?.length) return out;
  const byId = new Map(items.map((i) => [i.id, i]));
  for (const p of items) {
    if (!p.childIds?.length) continue;
    const cat = stateInfo(types, p).category;
    if (cat === 'done' || cat === 'removed' || (cat !== 'todo' && p.state !== startState(config, types, p.type))) continue;
    let done = 0;
    let open = false;
    for (const id of p.childIds) {
      const c = byId.get(id) || p.outsideKids?.find((k) => k.id === id);
      const k = c ? stateInfo(types, c).category : null;
      if (k === 'done') done++;
      else if (k !== 'removed') {
        open = true;
        break;
      }
    }
    if (!open && done) out.set(p.id, { done });
  }
  return out;
}

export function isMine(me, person) {
  if (!person || !me) return false;
  return person.id === me.id || (!!person.uniqueName && person.uniqueName.toLowerCase() === me.uniqueName?.toLowerCase());
}

export function childrenMap(items, parentOf = (i) => i.parentId) {
  const map = new Map();
  for (const i of items) {
    const k = parentOf(i) ?? 0;
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(i);
  }
  for (const list of map.values()) list.sort((a, b) => (a.order ?? 1e15) - (b.order ?? 1e15) || a.id - b.id);
  return map;
}

/** What an item is grouped under for the feature filter: its nearest Feature, else its Epic, else its topmost parent. */
export function groupNodeOf(item, byId) {
  let epic = null;
  let top = null;
  for (let p = byId.get(item.parentId); p; p = byId.get(p.parentId)) {
    if (p.type === 'Feature') return p;
    if (p.type === 'Epic' && !epic) epic = p;
    top = p;
  }
  return epic || top || null;
}

export const groupKey = (node) => (node ? String(node.id) : 'none');

/** Whose work is being viewed: { kind: 'all' | 'unassigned' | 'person', person }. */
export function inScope(scope, item) {
  if (!scope || scope.kind === 'all') return true;
  if (scope.kind === 'unassigned') return !item.assignedTo;
  return isMine(scope.person, item.assignedTo);
}

/**
 * Flattens the tree into visible rows; ancestors of matching items stay visible for context.
 *
 * Children that only the person filter hides (they'd show under Everyone) are counted on their parent: the last row
 * of that parent's subtree gets `after: [{ parentId, depth, count, revealed }]` so the tree can say "2 more not
 * assigned to you". Parents in `revealed` show those children anyway, dimmed (`row.dim`), with their own subtrees,
 * after the note.
 */
export function visibleRows(items, { types, scope, filters, collapsed, columns = [], revealed = EMPTY_SET, top = 'epic', ready = EMPTY_MAP, desk = null }) {
  const text = filters.text.trim().toLowerCase().replace(/^#(?=\d+$)/, '');
  // byId keeps every item, so the feature filter and nice-to-have checks still see ancestors the tree leaves out.
  const byId = new Map(items.map((i) => [i.id, i]));
  const above = ABOVE_TOP[top] || EMPTY_SET;
  const treeItems = above.size ? items.filter((i) => !above.has(i.type)) : items;
  const sprintParents = new Set(items.filter((i) => i.inSprint && i.parentId).map((i) => i.parentId));
  // pinned: a Desk item at the top of its group, shown wherever it lives and whoever it's assigned to.
  const selfMatches = (item, ignoreScope, pinned) => {
    if (!item.inSprint && !pinned) return false;
    // The status filter (workflow columns, and single states) matches what the counts count: the work itself, not its
    // Epics, Features or parent stories. Columns and states picked together show either.
    if (
      (filters.column?.length || filters.states?.length) &&
      (CONTAINER_TYPES.has(item.type) || sprintParents.has(item.id) || !(filters.column?.includes(columnIndex(columns, item, types)) || filters.states?.includes(item.state)))
    )
      return false;
    if (filters.hideParked && isParked(types, item)) return false;
    if (filters.tags?.length && !item.tags?.some((t) => filters.tags.some((f) => f.toLowerCase() === t.toLowerCase()))) return false;
    if (filters.group && groupKey(groupNodeOf(item, byId)) !== filters.group) return false;
    if (!ignoreScope && !inScope(scope, item)) return false;
    if (filters.hideDone && isDone(types, item)) return false;
    if (filters.hideNice && isNiceToHave(item, byId)) return false;
    if (filters.needsDrive && !item.driveLinks.some((l) => !l.attachments.length)) return false;
    if (filters.readyClose && !ready.has(item.id)) return false;
    if (text && !`${item.id} ${item.title} ${item.tags.join(' ')} ${item.assignedTo?.displayName || ''}`.toLowerCase().includes(text)) return false;
    return true;
  };
  // Under a higher top level, work whose parent is left out (a story under a Feature, a task straight under a
  // Feature) becomes a root.
  const kids = childrenMap(treeItems, above.size ? (i) => treeParentId(i, byId, top) : undefined);
  // The Desk (Tree, Desk on): Now and Next lead the tree, each item with what's under it, and leave the tree below,
  // which then also drops parents left with nothing in them. A pinned item under another pinned item stays under it.
  const deskIds = new Set(desk ? [...desk.now, ...desk.next].map((i) => i.id) : []);
  const childrenOf = (id, main) => {
    const all = kids.get(id) || [];
    return main && deskIds.size ? all.filter((c) => !deskIds.has(c.id)) : all;
  };
  // Visible with the person filter, and visible if it were off (every other filter still applies); in the tree below
  // the Desk (main) or in it.
  const memo = [new Map(), new Map(), new Map(), new Map()];
  const visibleBy = (item, ignoreScope, main = true) => {
    const m = memo[(ignoreScope ? 1 : 0) + (main ? 0 : 2)];
    if (m.has(item.id)) return m.get(item.id);
    let v = selfMatches(item, ignoreScope);
    for (const c of childrenOf(item.id, main)) if (visibleBy(c, ignoreScope, main)) v = true;
    m.set(item.id, v);
    return v;
  };
  const rows = [];
  // A backlog item whose children sit in sprints or are closed (the server's `away`) gets a placeholder child row
  // saying so, when none of its children are here or some are in sprints. It makes the parent expandable.
  const awayNote = (item, shown, depth) =>
    item.away && item.inSprint && (!shown || item.away.sprints.length) ? { kind: 'away', parentId: item.id, depth, away: item.away, more: shown, item } : null;
  // loose: inside a revealed child, where the person filter no longer applies. main: the tree below the Desk.
  const walk = (pid, depth, guides, loose, main = true) => {
    const all = childrenOf(pid, main);
    const isVisible = (item) => visibleBy(item, false, main);
    const isVisibleAll = (item) => visibleBy(item, true, main);
    const hidden = loose || !pid ? [] : all.filter((c) => !isVisible(c) && isVisibleAll(c));
    const reveal = hidden.length > 0 && revealed.has(pid);
    // Revealed children follow the note, so its Show/Hide toggle stays where it was clicked.
    const own = all.filter((c) => (loose ? isVisibleAll(c) : isVisible(c)));
    const list = reveal ? [...own, ...hidden] : own;
    const addNote = () => {
      const end = rows.at(-1);
      if (end) end.after = [...(end.after || []), { parentId: pid, depth, count: hidden.length, revealed: reveal }];
    };
    list.forEach((item, idx) => {
      if (reveal && idx === own.length) addNote();
      const last = idx === list.length - 1 && (reveal || !hidden.length);
      const dim = loose || (reveal && idx >= own.length);
      const shown = childrenOf(item.id, main).some(isVisibleAll);
      const note = awayNote(item, shown, depth + 1);
      const hasKids = shown || !!note;
      const open = !collapsed.has(item.id);
      rows.push({ item, depth, hasKids, open, guides, last, dim });
      if (hasKids && open) {
        if (shown) walk(item.id, depth + 1, [...guides, !last], dim, main);
        const end = rows.at(-1);
        if (note) end.after = [...(end.after || []), note];
      }
    });
    // Hidden: the note goes after the parent's whole subtree (or right after the parent when nothing else shows).
    if (hidden.length && !reveal) addNote();
  };
  if (desk) {
    // Each lane's items in its order, but not one under another pinned item, which shows under that one instead.
    const underPin = (item) => {
      for (let p = byId.get(item.parentId); p; p = byId.get(p.parentId)) if (deskIds.has(p.id)) return true;
      return false;
    };
    for (const lane of ['now', 'next']) {
      const roots = desk[lane].filter((i) => !underPin(i) && (selfMatches(i, true, true) || childrenOf(i.id, false).some((c) => visibleBy(c, true, false))));
      roots.forEach((item, idx) => {
        const from = rows.length;
        const shown = childrenOf(item.id, false).some((c) => visibleBy(c, true, false));
        const open = !collapsed.has(item.id);
        // Its parent, named on the row, since the item is away from it here.
        const parent = byId.get(item.parentId) || item.path?.at(-1) || null;
        rows.push({ item, depth: 0, hasKids: shown, open, guides: [], last: true, dim: false, pinned: true, parent });
        if (shown && open) walk(item.id, 1, [false], false, false);
        for (let r = from; r < rows.length; r++) rows[r].desk = lane;
        if (idx === 0) rows[from].laneStart = { lane, count: roots.length };
      });
    }
  }
  walk(0, 0, [], false);
  return rows;
}

const EMPTY_SET = new Set();
const EMPTY_MAP = new Map();

/** Where the tree starts: the types above that level are left out and what was under them moves up to the top. */
export const TREE_TOPS = [
  { id: 'epic', label: 'Epics', tip: 'Start the tree at Epics, with Features and stories under them' },
  { id: 'feature', label: 'Features', tip: 'Start the tree at Features; Epics are left out' },
  { id: 'story', label: 'Stories', tip: 'Start the tree at stories and bugs, in backlog order, as in a standup; Epics and Features are left out' },
];
const ABOVE_TOP = { feature: new Set(['Epic']), story: new Set(['Epic', 'Feature']) };

/** The id of the row an item shows under in the tree starting at `top`, or 0 when it's a root there. */
export function treeParentId(item, byId, top) {
  return ABOVE_TOP[top]?.has(byId.get(item.parentId)?.type) ? 0 : item.parentId || 0;
}

export function isFiltering(filters) {
  return filters.hideDone || filters.hideParked || !!filters.states?.length || !!filters.tags?.length || filters.hideNice || filters.needsDrive || filters.readyClose || !!filters.group || !!filters.column?.length || !!filters.text.trim();
}

const CONTAINER_TYPES = new Set(['Epic', 'Feature']);
const sumPoints = (list) => Math.round(list.reduce((s, i) => s + i.effort, 0) * 100) / 100;

/**
 * Counts are over the work you actually do: sprint items that aren't Epics/Features and don't have their own
 * sprint children (a story's tasks count, not the story as well), matching the Board and Focus.
 */
export function sprintStats(items, types, scope, columns = []) {
  const parents = new Set(items.filter((i) => i.inSprint && i.parentId).map((i) => i.parentId));
  const all = items.filter((i) => i.inSprint && inScope(scope, i));
  const scoped = all.filter((i) => !CONTAINER_TYPES.has(i.type) && !parents.has(i.id));
  const inSprint = scoped.filter((i) => stateInfo(types, i).category !== 'removed');
  const cats = { todo: 0, doing: 0, done: 0 };
  const byState = {};
  for (const i of inSprint) {
    cats[stateInfo(types, i).category]++;
    byState[i.state] = (byState[i.state] || 0) + 1;
  }
  // Per Board column (Settings > Board), the same buckets as the Board and the Focus tiles.
  const byColumn = columns.map(() => 0);
  const columnStates = columns.map(() => ({}));
  // Items in a state no column covers, so the column counts still add up to the total.
  const other = {};
  for (const i of inSprint) {
    const c = columnIndex(columns, i, types);
    if (c >= 0) {
      byColumn[c]++;
      columnStates[c][i.state] = (columnStates[c][i.state] || 0) + 1;
    }
    else other[i.state] = (other[i.state] || 0) + 1;
  }
  // Story points sit on stories and bugs (parents of tasks included), so they're summed over those, not the counts above.
  const pointed = all.filter((i) => i.effort != null && !CONTAINER_TYPES.has(i.type) && stateInfo(types, i).category !== 'removed');
  const points = { total: sumPoints(pointed), done: sumPoints(pointed.filter((i) => stateInfo(types, i).category === 'done')) };
  return {
    points,
    byColumn,
    columnStates,
    other,
    total: inSprint.length,
    cats,
    byState,
    remaining: inSprint.reduce((s, i) => s + (i.remainingWork || 0), 0),
    // Drive links often sit on stories and Features, so this counts every sprint item.
    unattached: all.reduce((s, i) => s + i.driveLinks.filter((l) => !l.attachments.length).length, 0),
  };
}
