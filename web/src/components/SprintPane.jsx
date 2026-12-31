import { useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import * as Popover from '@radix-ui/react-popover';
import { ArrowUpDown, CalendarDays, Check, ChevronRight, List, ListTree, PanelRightClose, PanelRightOpen, RefreshCw } from 'lucide-react';
import { useSprint, useWorkItem } from '../lib/api.js';
import { cx, displayName, fmtDate, load, save } from '../lib/util.js';
import { opensItem } from '../lib/newTab.js';
import { isDone, readyToClose, sprintStats, stateInfo, visibleRows } from '../lib/workitems.js';
import { columnColor, columnIndex, workflowColumns } from '../lib/workflow.js';
import { isDragFrom, readDrag } from './FocusTray.jsx';
import { PriorityMark } from './Priority.jsx';
import { PointsMark } from './Points.jsx';
import { ReadyMark } from './ReadyMark.jsx';
import { ItemContextMenu } from './ItemContextMenu.jsx';
import { useWarm, zoneMotion } from './Bulk.jsx';
import { Avatar, Chip, Empty, IconButton, ParentWhere, SectionLabel, Skeleton, StateDot, Tip, Truncate, TypeIcon, useApp } from './ui.jsx';
import { NotesMark } from './WorkLog.jsx';
import { altClick } from '../lib/keys.js';
import { useTreeColumns } from './TreeHeader.jsx';
import { SprintLink } from './SprintHeader.jsx';

const CONTAINERS = new Set(['Epic', 'Feature']);

// Ways to order the List view. Anything but the default groups the items under small headings, keeping the
// default (tree) order inside each group.
const SORTS = [
  { id: 'default', label: 'Default', hint: 'Tree order' },
  { id: 'person', label: 'Person' },
  { id: 'epic', label: 'Epic' },
  { id: 'feature', label: 'Feature' },
  { id: 'state', label: 'State', hint: 'By workflow column' },
];

/** The nearest ancestor of `type`, or null. */
function ancestorOf(item, type, byId) {
  for (let p = byId.get(item.parentId), n = 0; p && n < 10; p = byId.get(p.parentId), n++) if (p.type === type) return p;
  return null;
}

/**
 * Rows grouped for a sort, as [{ key, label, ...heading info, rows }]. Groups without a value (unassigned,
 * no epic) go last; the rest are alphabetical, or in workflow order for State.
 */
function groupRows(rows, sort, { byId, columns, types }) {
  const groups = new Map();
  for (const r of rows) {
    const i = r.item;
    let g;
    if (sort === 'person') g = i.assignedTo ? { key: i.assignedTo.uniqueName || i.assignedTo.displayName, label: displayName(i.assignedTo.displayName), person: i.assignedTo } : { key: '', label: 'Unassigned', person: null, none: true };
    else if (sort === 'state') {
      const c = columnIndex(columns, i, types);
      g = c >= 0 ? { key: `c${c}`, label: columns[c].name, order: c, color: columnColor(columns[c], types) } : { key: `s:${i.state}`, label: i.state, order: 99, color: stateInfo(types, i).color };
    } else {
      const a = ancestorOf(i, sort === 'epic' ? 'Epic' : 'Feature', byId);
      g = a ? { key: a.id, label: a.title, item: a } : { key: '', label: sort === 'epic' ? 'No epic' : 'No feature', none: true };
    }
    if (!groups.has(g.key)) groups.set(g.key, { ...g, rows: [] });
    groups.get(g.key).rows.push(r);
  }
  return [...groups.values()].sort((a, b) => !!a.none - !!b.none || (a.order ?? 0) - (b.order ?? 0) || a.label.localeCompare(b.label));
}

function SortMenu({ value, onChange }) {
  const [open, setOpen] = useState(false);
  const current = SORTS.find((s) => s.id === value) || SORTS[0];
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tip content="Sort the items">
        <Popover.Trigger asChild>
          <button
            type="button"
            className={cx(
              'flex h-7 items-center gap-1 rounded-lg px-1.5 text-[11.5px] font-medium transition-colors data-[state=open]:bg-sunken',
              value === 'default' ? 'text-ink-3 hover:text-ink' : 'bg-accent-soft text-accent-text',
            )}
          >
            <ArrowUpDown size={12} />
            {value === 'default' ? 'Sort' : current.label}
          </button>
        </Popover.Trigger>
      </Tip>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={4} className="z-[80] w-[200px] rounded-xl border border-line-strong bg-raised p-1 shadow-2xl shadow-black/20 data-[state=open]:animate-rise">
          <div role="radiogroup" aria-label="Sort items by">
            {SORTS.map((s) => (
              <button
                key={s.id}
                type="button"
                role="radio"
                aria-checked={value === s.id}
                onClick={() => (onChange(s.id), setOpen(false))}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] text-ink hover:bg-hover"
              >
                <span className="min-w-0 flex-1">
                  {s.label}
                  {s.hint && <span className="ml-1.5 text-[11.5px] text-ink-3">{s.hint}</span>}
                </span>
                {value === s.id && <Check size={13} className="shrink-0 text-accent-text" />}
              </button>
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

// The Items heading sticks 16px up (over the scroller's padding) and is 40px tall; group headings stick below it.
const GROUP_TOP = 24;

/** A group's heading in a sorted list: the chevron (or the heading itself) folds the group; Epic and Feature titles open the item. */
function GroupHeading({ group, sort, folded, onFold, onOpen }) {
  const label = (
    <>
      {sort === 'person' && <Avatar person={group.person} size={16} />}
      {sort === 'state' && <span className="size-1.5 shrink-0 rounded-full" style={{ background: group.color }} />}
      {group.item && <TypeIcon type={group.item.type} size={9} />}
      <Truncate className="min-w-0">{group.label}</Truncate>
    </>
  );
  return (
    // Sticks under the Items heading while its group scrolls past (GROUP_TOP is that heading's height).
    // Anywhere on the row folds the group; its buttons (the chevron, a title that opens its item) do their own thing.
    <div
      onClick={(e) => !e.target.closest('button') && onFold(e)}
      className="paper sticky z-[5] -mx-1 mt-2 mb-0.5 flex h-7 min-w-0 cursor-pointer items-center gap-1 bg-panel px-1 text-[12px] font-semibold text-ink"
      style={{ top: GROUP_TOP }}
    >
      <button
        type="button"
        aria-expanded={!folded}
        aria-label={folded ? `Show ${group.label}` : `Fold ${group.label}`}
        title={`${altClick} to fold or unfold every group`}
        onClick={onFold}
        className="flex size-5 shrink-0 items-center justify-center rounded text-ink-3 hover:bg-sunken hover:text-ink"
      >
        <ChevronRight size={13} className={cx('transition-transform', !folded && 'rotate-90')} />
      </button>
      {group.item ? (
        <ItemContextMenu item={group.item}>
          <button type="button" {...opensItem(group.item.id)} onClick={() => onOpen(group.item.id)} className="flex min-w-0 items-center gap-1.5 rounded-md hover:text-ink hover:underline">
            {label}
          </button>
        </ItemContextMenu>
      ) : (
        <button type="button" onClick={onFold} className="flex min-w-0 items-center gap-1.5 hover:text-ink">
          {label}
        </button>
      )}
      <span className="shrink-0 rounded-full bg-sunken px-1.5 text-[10.5px] leading-[16px] font-medium text-ink-3 tabular-nums">{group.rows.length}</span>
    </div>
  );
}

/**
 * The tree row the pointer has settled on, for the pane to light up what's under it. Settling takes a moment, and
 * leaving keeps the old row a beat, so sweeping across rows doesn't flicker. Goes straight to the pane (an event)
 * rather than through App state, so hovering doesn't re-render the page.
 */
let hoverTimer = null;
const HOVER_EVENT = 'sprintdesk:tree-hover';
const announce = (id) => window.dispatchEvent(new CustomEvent(HOVER_EVENT, { detail: id }));
export const treeHover = {
  enter(id) {
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => announce(id), 350);
  },
  leave() {
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => announce(null), 200);
  },
};
function useTreeHover() {
  const [id, setId] = useState(null);
  useEffect(() => {
    const on = (e) => setId(e.detail);
    window.addEventListener(HOVER_EVENT, on);
    return () => window.removeEventListener(HOVER_EVENT, on);
  }, []);
  return id;
}
export const PANE_PICKS = [
  { id: 'previous', label: 'Previous' },
  { id: 'current', label: 'Current' },
  { id: 'next', label: 'Next' },
];

/** The sprint pane folded to a thin rail at the right edge; a click opens it again. */
export function SprintRail({ onExpand }) {
  return (
    <Tip content="Show the sprint" icon side="left">
      <button
        type="button"
        onClick={onExpand}
        className="paper shadow-card hidden min-h-0 flex-col items-center gap-3 rounded-2xl border border-line bg-panel py-4 text-ink-3 transition-colors hover:text-ink md:flex"
      >
        <PanelRightOpen size={17} />
        <CalendarDays size={17} />
        <span className="text-[12px] font-medium tracking-wide [writing-mode:vertical-rl]">Sprint</span>
      </button>
    </Tip>
  );
}

const daysLeft = (finish) => {
  const end = Date.parse(finish.slice(0, 10));
  const now = new Date();
  let n = 0;
  for (let t = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()); t <= end; t += 86400000) {
    const d = new Date(t).getUTCDay();
    if (d !== 0 && d !== 6) n++;
  }
  return n;
};

/** Open work and remaining hours per person, for the leaf items (not Epics, Features or parents of sprint items). */
function loadByPerson(items, types) {
  const parents = new Set(items.filter((i) => i.inSprint && i.parentId).map((i) => i.parentId));
  const people = new Map();
  for (const i of items) {
    if (!i.inSprint || CONTAINERS.has(i.type) || parents.has(i.id) || stateInfo(types, i).category === 'removed') continue;
    const key = i.assignedTo?.uniqueName || '';
    if (!people.has(key)) people.set(key, { person: i.assignedTo || null, open: 0, done: 0, hours: 0 });
    const p = people.get(key);
    if (isDone(types, i)) p.done++;
    else {
      p.open++;
      p.hours += i.remainingWork || 0;
    }
  }
  return [...people.values()].sort((a, b) => b.hours - a.hours || b.open - a.open);
}

/** The item's parents, top first, drawn as a small indented tree ending at the item itself; click a line to open it. */
export function Lineage({ item, byId, onOpen }) {
  const chain = [];
  for (let p = byId.get(item.parentId); p && chain.length < 10; p = byId.get(p.parentId)) chain.unshift(p);
  return (
    <div className="-mx-1.5 max-w-[360px] py-0.5">
      {[...chain, item].map((i, k) => (
        <button
          key={i.id}
          type="button"
          // The tooltip is portaled, but React still bubbles its clicks to the row underneath; stop here.
          {...opensItem(i.id)}
          onClick={(e) => (e.stopPropagation(), onOpen(i.id))}
          // On the baseline, with the icon centred on the first line: the item's own title wraps (its full title, for a
          // row or card that cuts it off); the parents above it truncate.
          className={cx('flex w-full min-w-0 items-baseline gap-1.5 rounded-md py-0.5 pr-1.5 text-left hover:bg-hover', i === item ? 'font-medium' : 'text-ink-2 hover:text-ink')}
          style={{ paddingLeft: 6 + k * 12 }}
        >
          <span className="flex h-[1lh] shrink-0 items-center self-start">
            <TypeIcon type={i.type} size={9} tip={false} />
          </span>
          <span className="shrink-0 font-mono text-[10.5px] tabular-nums">{i.id}</span>
          <span className={i === item ? 'min-w-0' : 'truncate'}>{i.title}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * Lineage for any item, such as one in a feed: from the loaded sprint when its parents are there, otherwise fetched.
 * A top-level item, or one still loading, shows its full title.
 */
export function ItemHierarchy({ item }) {
  const app = useApp();
  const look = app?.lookupItem;
  const local = look?.(item.id);
  const chain = [];
  for (let p = local && look(local.parentId); p && chain.length < 10; p = look(p.parentId)) chain.unshift(p);
  const known = chain.length > 0 || (local && !local.parentId);
  const q = useWorkItem(known ? null : item.id);
  const rows = chain.length ? [...chain, local] : q.data?.ancestors?.length ? [...q.data.ancestors, item] : null;
  if (!rows) return <span>{item.title}</span>;
  // Linked in order, so Lineage can walk up from the item whatever the fetched summaries carry.
  const byId = new Map(rows.map((r, k) => [r.id, { ...r, parentId: rows[k - 1]?.id }]));
  return <Lineage item={byId.get(item.id)} byId={byId} onOpen={(id) => app?.openItem?.(id)} />;
}

/**
 * The sprint as a plan, for the List: each story and bug once, in tree order. Epics and Features are left out, and so
 * are tasks whose story or bug is in the sprint too (tree mode shows them); a task whose story sits elsewhere stands in
 * for it.
 */
export function planRows(items, { types, scope, filters, columns }) {
  const all = new Map(items.map((i) => [i.id, i]));
  const planned = (i) => {
    if (!i.inSprint || CONTAINERS.has(i.type)) return false;
    const parent = all.get(i.parentId);
    return !(parent?.inSprint && !CONTAINERS.has(parent.type));
  };
  return visibleRows(items, { types, scope, filters, collapsed: new Set(), columns })
    .filter((r) => planned(r.item))
    .map((r) => ({ ...r, depth: 0, hasKids: false, open: true }));
}

/** tipSide: where the List's parents tip opens, away from the rows (left in the pane, right on the Focus page). */
/** ready: the item's readyToClose entry, when everything under it is done. */
/** groupedBy: the list's grouping, whose avatar ('person') or state dot ('state') the group heading already shows. */
/** rank: its place in the backlog order ({ n, of, where }), with the Tree's Order column on; null for an item without one. */
export function PaneRow({ row, types, flat, byId, lit, iteration, onOpen, onToggle, onDragRow, tipSide = 'left', ready, groupedBy, rank }) {
  const { item, depth, hasKids, open } = row;
  const done = isDone(types, item);
  // In the flat list the parents aren't on screen, so hovering the item shows where it sits.
  const lineage = flat && byId.has(item.parentId);
  const titleClass = cx('min-w-0 flex-1 text-[12.5px]', !item.inSprint ? 'text-ink-3' : done ? 'text-ink-3 line-through decoration-ink-3/40' : 'text-ink', lit && 'font-semibold');
  return (
    <ItemContextMenu item={item}>
      <div
        role="treeitem"
        aria-level={depth + 1}
        aria-expanded={hasKids ? open : undefined}
        draggable={item.inSprint}
        onDragStart={(e) => onDragRow(e, item)}
        {...opensItem(item.id)}
        onClick={() => onOpen(item.id)}
        data-lit={lit || undefined}
        className={cx('flex h-8 cursor-pointer items-center gap-1.5 rounded-md pr-2 transition-colors duration-300', lit ? 'bg-accent-soft/60' : 'hover:bg-sunken')}
        style={{ paddingLeft: rank === undefined ? 4 + depth * 14 : 0 }}
      >
        {rank !== undefined && (
          // Ahead of the indent, so the numbers line up whatever the depth.
          <span className="flex w-6 shrink-0 justify-end" style={{ marginRight: depth * 14 }}>
            {rank && (
              <Tip content={`${rank.n} of ${rank.of} in ${rank.where}`}>
                <span className="font-mono text-[10.5px] text-ink-3/80 tabular-nums">{rank.n}</span>
              </Tip>
            )}
          </span>
        )}
        {hasKids ? (
          <button
            type="button"
            aria-label={open ? 'Collapse' : 'Expand'}
            onClick={(e) => (e.stopPropagation(), onToggle(item.id))}
            className="flex size-4 shrink-0 items-center justify-center text-ink-3 hover:text-ink"
          >
            <ChevronRight size={13} className={cx('transition-transform', open && 'rotate-90')} />
          </button>
        ) : (
          // The chevron's slot shows the state instead: the pane has no State column.
          <span className="flex size-4 shrink-0 items-center justify-center">
            {groupedBy !== 'state' && <StateDot item={item} />}
          </span>
        )}
        {lineage ? (
          <Tip content={<Lineage item={item} byId={byId} onOpen={onOpen} />} side={tipSide}>
            {/* Hugs the title (mr-auto keeps the hours and avatar on the right), so a tip on the right opens beside it. */}
            <span className="mr-auto flex min-w-0 items-center gap-1.5">
              <TypeIcon type={item.type} size={10} tip={false} />
              <span className="wi-id shrink-0 font-mono text-[11px] text-ink-3 tabular-nums">{item.id}</span>
              <span className={cx('truncate', titleClass)}>{item.title}</span>
              <PriorityMark item={item} />
              <PointsMark item={item} />
              <ReadyMark item={item} ready={ready} />
              <NotesMark id={item.id} />
            </span>
          </Tip>
        ) : (
          <>
            <TypeIcon type={item.type} size={10} />
            <span className="wi-id shrink-0 font-mono text-[11px] text-ink-3 tabular-nums">{item.id}</span>
            <Truncate className={titleClass}>{item.title}</Truncate>
            <PriorityMark item={item} />
            <PointsMark item={item} />
            <ReadyMark item={item} ready={ready} />
            <NotesMark id={item.id} />
            <ParentWhere item={item} iteration={iteration} />
          </>
        )}
        {item.inSprint && !done && item.remainingWork > 0 && <span className="shrink-0 font-mono text-[11px] text-ink-3 tabular-nums">{item.remainingWork}h</span>}
        {item.inSprint && groupedBy !== 'person' && <Avatar person={item.assignedTo} size={16} />}
      </div>
    </ItemContextMenu>
  );
}

/**
 * The right column's Sprint side: a sprint of your choice (previous, current or next, independent of the tree) with its
 * progress, each person's load and its items, while the tree shows something else. Tree rows dropped here move into
 * it; its rows drag out to the sprint list under the picker.
 *
 * iteration: the sprint picked (App resolves `pick`); loading: the team's sprints haven't come back yet, so a missing
 * iteration isn't known to be missing; error: loading them failed; landed / caught: a card just flew in, or rows were
 * just dropped.
 */
export function SprintPane({ team, iteration, loading, error, pick, onPick, picks, viewingId, dragIn, onOpen, onCollapse, onDragRow, onDropRows, onMove, aim, landed, caught, released }) {
  const { types, config, readOnly } = useApp();
  const reduce = useReducedMotion();
  const q = useSprint(team, iteration?.id);
  const items = q.data?.items;
  const columns = useMemo(() => workflowColumns(config, types), [config, types]);
  const stats = useMemo(() => (items ? sprintStats(items, types, null, columns) : null), [items, types, columns]);
  const people = useMemo(() => (items ? loadByPerson(items, types) : []), [items, types]);
  const ready = useMemo(() => readyToClose(items, types, config), [items, types, config]);
  // With the Tree's Order column on, stories and bugs are numbered in the sprint's backlog order, as the Tree does.
  const [treeCols] = useTreeColumns();
  const ordered = q.data?.ordered;
  const ranks = useMemo(() => {
    if (!treeCols.order) return null;
    const ids = ordered?.ids || [];
    const where = ordered?.name ? `the ${ordered.name} backlog` : 'this sprint';
    return new Map(ids.map((id, i) => [id, { n: i + 1, of: ids.length, where }]));
  }, [treeCols.order, ordered]);
  // A person clicked under People narrows the items to their work ('' is Unassigned). Ignored when that person has
  // nothing in the sprint on show, so switching sprints doesn't leave an empty list behind.
  const [who, setWho] = useState(null);
  const picked = who == null ? null : people.find((p) => (p.person?.uniqueName || '') === who) || null;
  const scope = picked ? (picked.person ? { kind: 'person', person: picked.person } : { kind: 'unassigned' }) : null;
  const [hideDone, setHideDone] = useState(() => load('paneHideDone', false));
  const [peopleOpen, setPeopleOpen] = useState(() => load('panePeopleOpen', true));
  const [collapsed, setCollapsed] = useState(() => new Set());
  // List: only what's actually in the sprint, without the parents shown for context, in tree order.
  const [flat, setFlat] = useState(() => load('paneFlat', false));
  const [sort, setSort] = useState(() => load('paneSort', 'default'));
  const sorted = flat && sort !== 'default';
  // Folded group headings, as "sort:key", so each sort keeps its own.
  const [folded, setFolded] = useState(() => new Set(load('paneFolded', [])));
  const changeFolded = (fn) =>
    setFolded((f) => {
      const n = fn(new Set(f));
      save('paneFolded', [...n]);
      return n;
    });
  const toggleGroup = (id) => changeFolded((n) => (n.has(id) ? n.delete(id) : n.add(id), n));
  const changeSort = (s) => {
    setSort(s);
    save('paneSort', s);
    if (s !== 'default' && !flat) (setFlat(true), save('paneFlat', true));
  };
  const rows = useMemo(() => {
    if (!items) return [];
    const filters = { text: '', column: null, group: null, hideDone, needsDrive: false };
    return flat ? planRows(items, { types, scope, filters, columns }) : visibleRows(items, { types, scope, filters, collapsed, columns });
  }, [items, types, hideDone, collapsed, columns, flat, picked]);
  const byId = useMemo(() => new Map((items || []).map((i) => [i.id, i])), [items]);
  // Hovering a row in the tree lights up the sprint's items under it here, and the parents leading to them.
  const hoverId = useTreeHover();
  const lit = useMemo(() => {
    const on = new Set();
    if (!hoverId || !items) return on;
    for (const i of items) {
      if (!i.inSprint) continue;
      const path = [];
      for (let p = byId.get(i.parentId); p && path.length < 10; p = byId.get(p.parentId)) {
        if (p.id === hoverId) {
          on.add(i.id);
          for (const q of path) on.add(q);
          on.add(p.id);
          break;
        }
        path.push(p.id);
      }
    }
    if (byId.get(hoverId)?.inSprint) on.add(hoverId);
    return on;
  }, [hoverId, items, byId]);
  // When none of them is in view, bring the first one into view.
  const scroller = useRef(null);
  useEffect(() => {
    const box = scroller.current;
    if (!box || !lit.size) return;
    const marked = [...box.querySelectorAll('[data-lit]')];
    if (!marked.length) return;
    const view = box.getBoundingClientRect();
    const seen = marked.some((el) => {
      const r = el.getBoundingClientRect();
      return r.bottom > view.top && r.top < view.bottom;
    });
    if (!seen) marked[0].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [lit]);
  const [over, setOver] = useState(false);
  // The other two sprint buttons take drops too: tree rows (unless the tree is showing that sprint) and this pane's rows.
  const [pickOver, setPickOver] = useState(null);
  const [pickCaught, setPickCaught] = useState(null);
  const pickAccepts = (e, p) => {
    const it = picks[p.id];
    if (readOnly || !it || p.id === pick) return false;
    return isDragFrom(e, 'pane') || (isDragFrom(e, 'tree') && (it.id !== viewingId || dragIn));
  };
  // The tree shows this sprint too, so its rows are already here; dragIn: a greyed parent from it, which isn't.
  const here = iteration?.id === viewingId && !dragIn;
  // A card is flying in: fill in a beat before it arrives, as the sprint rows under the picker do.
  const warm = useWarm(aim);

  const bc = stats?.byColumn || [];
  const doneN = stats ? (bc.length ? bc[bc.length - 1] : stats.cats.done) : 0;
  const total = stats?.total || 0;
  const pct = total ? (doneN / total) * 100 : 0;
  // Days left only means something for the sprint under way.
  const left = iteration?.finishDate && pick === 'current' ? daysLeft(iteration.finishDate) : null;

  const buttons = (
    <>
      <IconButton label="Refresh sprint" className="ml-auto" onClick={() => q.refetch()}>
        <RefreshCw size={15} className={q.isFetching ? 'animate-spin' : ''} />
      </IconButton>
      {onCollapse && (
        <IconButton label="Collapse" className="-ml-1 hidden md:inline-flex" onClick={onCollapse}>
          <PanelRightClose size={16} />
        </IconButton>
      )}
    </>
  );

  const groups = sorted ? groupRows(rows, sort, { byId, columns, types }) : [{ key: 'all', rows }];
  const groupIds = sorted ? groups.map((g) => `${sort}:${g.key}`) : [];
  const allFolded = groupIds.length > 0 && groupIds.every((id) => folded.has(id));
  const foldAll = () => changeFolded((n) => (groupIds.forEach((id) => (allFolded ? n.delete(id) : n.add(id))), n));

  return (
    <section
      className="paper shadow-card flex min-h-0 flex-col rounded-2xl border border-line bg-panel"
      onDragOver={(e) => {
        if (readOnly || !iteration || here || !isDragFrom(e, 'tree')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setOver(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget) && setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const d = readDrag(e);
        if (readOnly || !d || !iteration || here || d.from !== 'tree') return;
        e.preventDefault();
        onDropRows(d.ids || [d.id], { key: iteration.id, to: iteration.path, label: iteration.name });
      }}
    >
      <div className="flex flex-col gap-3 border-b border-line p-4">
        {/* The sprint it shows heads the pane, as the sprint heads the tree: its name, dates and progress. It's also
            where cards dropped or added here land. */}
        {iteration ? (
          <motion.div
            data-sprint-pane-card
            style={{ transformOrigin: 'center' }}
            {...zoneMotion({ over, aim: false, landed, caught, source: released, reduce })}
            className={cx(
              '-m-2 rounded-xl border p-2 transition-colors duration-300',
              landed || caught || warm || released ? 'border-accent-text bg-accent-soft' : over ? 'border-dashed border-accent-text bg-accent-soft/60' : 'border-transparent',
            )}
          >
            <div className="flex items-center gap-2">
              {/* Baseline-aligned, like the tree's sprint line: the dates sit on the name's baseline. */}
              <h2 className="flex min-w-0 items-baseline gap-2.5">
                {pick === 'current' && <span className="live-dot size-1.5 shrink-0 self-center rounded-full bg-accent" />}
                <span className="min-w-0 truncate font-display text-[22px] leading-tight font-medium tracking-[-0.01em] text-ink">
                  <SprintLink team={team} iteration={iteration} />
                </span>
                {iteration.startDate && (
                  <span className="shrink-0 font-mono text-[11.5px] text-ink-3">
                    {fmtDate(iteration.startDate)} - {fmtDate(iteration.finishDate)}
                  </span>
                )}
              </h2>
              {buttons}
            </div>
            <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-sunken">
              <motion.div className="h-full rounded-full bg-accent" initial={false} animate={{ width: `${pct}%` }} transition={{ duration: 0.4 }} />
            </div>
            <div className="mt-1.5 flex items-baseline gap-1.5 text-[11.5px] text-ink-3">
              {stats ? (
                <>
                  <span>
                    {doneN} of {total} done
                  </span>
                  {left != null && (
                    <>
                      <span aria-hidden>·</span>
                      <span>{left === 1 ? '1 day left' : `${left} days left`}</span>
                    </>
                  )}
                  <span className="ml-auto font-mono tabular-nums">{Math.round(stats.remaining * 10) / 10}h left</span>
                </>
              ) : (
                <Skeleton className="h-3 w-24" />
              )}
            </div>
            {over && <div className="mt-2 text-center text-[11.5px] font-medium text-accent-text">Drop to move into {iteration.name}</div>}
          </motion.div>
        ) : (
          <div>
            <div className="flex items-center gap-2">
              {loading && !error ? (
                <Skeleton className="h-[26px] w-40" />
              ) : (
                <h2 className="font-display text-[22px] leading-tight font-medium tracking-[-0.01em] text-ink-3">{error ? 'Sprint' : `No ${pick} sprint`}</h2>
              )}
              {buttons}
            </div>
            {error ? (
              <p className="mt-1.5 text-[12px] text-danger">Couldn't load sprints: {error.message}</p>
            ) : loading ? (
              <>
                <Skeleton className="mt-2.5 h-1.5 w-full rounded-full" />
                <Skeleton className="mt-1.5 h-3 w-24" />
              </>
            ) : (
              <p className="mt-1 text-[12.5px] text-ink-3">None is scheduled for this team.</p>
            )}
          </div>
        )}
        {/* Which sprint it shows; each of the others takes drops, to move work there. */}
        <div role="radiogroup" aria-label="Sprint" className="flex gap-1 rounded-lg bg-sunken p-1">
          {PANE_PICKS.map((p) => (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={pick === p.id}
              disabled={!picks[p.id]}
              onClick={() => onPick(p.id)}
              onDragOver={(e) => {
                if (!pickAccepts(e, p)) return;
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = 'move';
                setOver(false);
                setPickOver(p.id);
              }}
              onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget) && setPickOver(null)}
              onDrop={(e) => {
                setPickOver(null);
                const d = readDrag(e);
                const it = picks[p.id];
                if (!d || !pickAccepts(e, p)) return;
                e.preventDefault();
                e.stopPropagation();
                onMove(d.ids || [d.id], { key: it.id, to: it.path, label: it.name });
                setPickCaught(p.id);
                setTimeout(() => setPickCaught((c) => (c === p.id ? null : c)), 880);
              }}
              title={pickOver === p.id ? `Drop to move into ${picks[p.id]?.name}` : undefined}
              className={cx(
                'flex flex-1 items-center justify-center rounded-md border py-1 text-[12.5px] transition-colors disabled:opacity-40',
                pickOver === p.id
                  ? 'border-dashed border-accent-text bg-accent-soft font-medium text-accent-text'
                  : pickCaught === p.id
                    ? 'border-accent-text bg-accent-soft text-accent-text'
                    : pick === p.id
                      ? 'border-transparent bg-raised text-ink shadow-sm'
                      : 'border-transparent text-ink-3 enabled:hover:text-ink',
              )}
            >
              {pickOver === p.id ? `Move to ${p.label}` : p.label}
            </button>
          ))}
        </div>
      </div>
      {!iteration && loading && !error && (
        <div className="space-y-2 p-4">
          {[0, 1, 2, 3].map((k) => (
            <Skeleton key={k} className="h-6 w-full" />
          ))}
        </div>
      )}
      {iteration && (
        <div ref={scroller} className="paper-scroll min-h-0 flex-1 space-y-4 overflow-y-auto rounded-b-[15px] p-4">
          {people.length > 0 && (
            <div>
              <SectionLabel
                className="mb-1.5"
                right={
                  picked && (
                    <button type="button" onClick={() => setWho(null)} className="text-[11.5px] font-normal text-ink-3 hover:text-ink">
                      Show everyone
                    </button>
                  )
                }
              >
                <button
                  type="button"
                  aria-expanded={peopleOpen}
                  onClick={() => setPeopleOpen((v) => (save('panePeopleOpen', !v), !v))}
                  className="-my-1 -ml-1 flex items-center gap-1 rounded pr-1 uppercase hover:text-ink"
                >
                  <span className="flex size-5 items-center justify-center">
                    <ChevronRight size={13} className={cx('transition-transform', peopleOpen && 'rotate-90')} />
                  </span>
                  People
                  {!peopleOpen && <span className="font-mono font-normal tracking-normal normal-case">{people.length}</span>}
                </button>
              </SectionLabel>
              {/* Folded, the person being filtered on stays visible so the filter isn't hidden. */}
              {(peopleOpen ? people : people.filter((p) => p === picked)).map((p) => {
                const key = p.person?.uniqueName || '';
                const on = picked === p;
                return (
                  <button
                    key={key || 'none'}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setWho(on ? null : key)}
                    className={cx(
                      '-mx-1.5 flex h-7 w-[calc(100%+12px)] items-center gap-2 rounded-md px-1.5 text-left text-[12.5px] transition-colors',
                      on ? 'bg-accent-soft' : 'hover:bg-sunken',
                      picked && !on && 'opacity-55',
                    )}
                  >
                    <Avatar person={p.person} size={18} />
                    <Truncate className={cx('min-w-0 flex-1', !p.person && 'text-ink-3', on && 'font-medium')}>{p.person ? displayName(p.person.displayName) : 'Unassigned'}</Truncate>
                    <span className="text-ink-3">{p.open} open</span>
                    <span className="w-12 text-right font-mono text-[11.5px] text-ink-2 tabular-nums">{Math.round(p.hours * 10) / 10}h</span>
                  </button>
                );
              })}
            </div>
          )}
          <div>
            <SectionLabel
              className="paper sticky -top-4 z-10 -mx-4 -mt-1.5 mb-1 bg-panel px-4 py-1.5"
              right={
                <span className="flex items-center gap-1.5">
                  <span role="radiogroup" aria-label="Show items as" className="flex rounded-lg bg-sunken p-0.5">
                    {[
                      { id: false, label: 'Tree, with parents', icon: ListTree },
                      { id: true, label: 'List, stories and bugs', icon: List },
                    ].map((o) => (
                      <Tip key={o.label} content={o.label}>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={flat === o.id}
                          aria-label={o.label}
                          onClick={() => (save('paneFlat', o.id), setFlat(o.id), !o.id && changeSort('default'))}
                          className={cx('flex size-6 items-center justify-center rounded-md', flat === o.id ? 'bg-raised text-ink shadow-sm' : 'text-ink-3 hover:text-ink')}
                        >
                          <o.icon size={13} />
                        </button>
                      </Tip>
                    ))}
                  </span>
                  <SortMenu value={flat ? sort : 'default'} onChange={changeSort} />
                  <Chip on={hideDone} onClick={() => setHideDone((v) => (save('paneHideDone', !v), !v))}>
                    Hide done
                  </Chip>
                </span>
              }
            >
              {sorted && groups.length > 1 && (
                <Tip content={allFolded ? 'Expand all groups' : 'Collapse all groups'}>
                  <button
                    type="button"
                    aria-label={allFolded ? 'Expand all groups' : 'Collapse all groups'}
                    aria-expanded={!allFolded}
                    onClick={foldAll}
                    className="-my-1 -mr-1 flex size-5 shrink-0 items-center justify-center rounded text-ink-3 hover:bg-sunken hover:text-ink"
                  >
                    <ChevronRight size={13} className={cx('transition-transform', !allFolded && 'rotate-90')} />
                  </button>
                </Tip>
              )}
              Items
            </SectionLabel>
            {q.isError && !q.data ? (
              <Empty title="Couldn't load the sprint">{q.error.message}</Empty>
            ) : !q.data ? (
              <div className="space-y-2 pt-1">
                {[0, 1, 2, 3].map((k) => (
                  <Skeleton key={k} className="h-6 w-full" />
                ))}
              </div>
            ) : rows.length ? (
              <div role="tree" aria-label={`${iteration.name} items`}>
                {groups.map((g) => (
                  <div key={g.key} role="group" aria-label={sorted ? g.label : undefined}>
                    {sorted && <GroupHeading group={g} sort={sort} folded={folded.has(`${sort}:${g.key}`)} onFold={(e) => (e?.altKey ? foldAll() : toggleGroup(`${sort}:${g.key}`))} onOpen={onOpen} />}
                    {/* Indented under the heading, with a guide line down from its chevron. */}
                    <div className={cx(sorted && 'relative pl-4')}>
                    {sorted && !folded.has(`${sort}:${g.key}`) && <span aria-hidden className="absolute top-0 bottom-1 left-[9.5px] w-px bg-line" />}
                    {(sorted && folded.has(`${sort}:${g.key}`) ? [] : g.rows).map((r) => (
                    <PaneRow
                      groupedBy={sorted ? sort : undefined}
                      rank={ranks ? ranks.get(r.item.id) || null : undefined}
                      key={r.item.id}
                      row={r}
                      types={types}
                      flat={flat}
                      byId={byId}
                      lit={lit.has(r.item.id)}
                      ready={ready.get(r.item.id)}
                      iteration={iteration}
                      onOpen={onOpen}
                      onDragRow={onDragRow}
                      onToggle={(id) =>
                        setCollapsed((c) => {
                          const n = new Set(c);
                          n.has(id) ? n.delete(id) : n.add(id);
                          return n;
                        })
                      }
                    />
                    ))}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <Empty
                title={
                  picked
                    ? `Nothing ${hideDone ? 'open ' : ''}for ${picked.person ? displayName(picked.person.displayName) : 'Unassigned'}`
                    : total
                      ? 'Everything here is done'
                      : `Nothing in ${iteration.name} yet`
                }
              >
                {picked ? null : here ? 'The tree is showing this sprint too.' : 'Drag rows from the tree onto this pane, or right-click one and pick Move to.'}
              </Empty>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
