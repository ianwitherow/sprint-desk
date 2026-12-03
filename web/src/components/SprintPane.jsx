import { useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { CalendarCheck, CalendarDays, ChevronRight, GitBranch, List, ListTree, PanelRightClose, RefreshCw } from 'lucide-react';
import { useSprint } from '../lib/api.js';
import { cx, displayName, fmtDate, load, save } from '../lib/util.js';
import { isDone, sprintStats, stateInfo, visibleRows } from '../lib/workitems.js';
import { workflowColumns } from '../lib/workflow.js';
import { isDragFrom, readDrag } from './FocusTray.jsx';
import { ItemContextMenu } from './ItemContextMenu.jsx';
import { useWarm, zoneMotion } from './Bulk.jsx';
import { Avatar, Chip, Empty, IconButton, SectionLabel, Skeleton, Tip, Truncate, TypeIcon, useApp } from './ui.jsx';

const CONTAINERS = new Set(['Epic', 'Feature']);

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

/** The right column's "Pushes | Sprint" switch, shown in place of either side's heading. */
export function SideSwitch({ value, onChange }) {
  const reduce = useReducedMotion();
  return (
    <div role="radiogroup" aria-label="Right column shows" className="flex rounded-lg bg-sunken p-0.5">
      {[
        { id: 'pushes', label: 'Pushes', icon: GitBranch },
        { id: 'sprint', label: 'Sprint', icon: CalendarDays },
      ].map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          onClick={() => onChange(o.id)}
          className={cx('relative flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[13px] font-medium transition-colors', value === o.id ? 'text-ink' : 'text-ink-3 hover:text-ink')}
        >
          {value === o.id && (
            <motion.span
              layoutId="side-switch-pill"
              transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 500, damping: 34 }}
              className="absolute inset-0 rounded-md bg-raised shadow-sm"
            />
          )}
          <o.icon size={13} className="relative" />
          <span className="relative">{o.label}</span>
        </button>
      ))}
    </div>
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
function Lineage({ item, byId, onOpen }) {
  const chain = [];
  for (let p = byId.get(item.parentId); p && chain.length < 10; p = byId.get(p.parentId)) chain.unshift(p);
  return (
    <div className="-mx-1.5 max-w-[360px] py-0.5">
      {[...chain, item].map((i, k) => (
        <button
          key={i.id}
          type="button"
          // The tooltip is portaled, but React still bubbles its clicks to the row underneath; stop here.
          onClick={(e) => (e.stopPropagation(), onOpen(i.id))}
          className={cx('flex w-full min-w-0 items-center gap-1.5 rounded-md py-0.5 pr-1.5 text-left hover:bg-hover', i === item ? 'font-medium' : 'text-ink-2 hover:text-ink')}
          style={{ paddingLeft: 6 + k * 12 }}
        >
          <TypeIcon type={i.type} size={9} tip={false} />
          <span className="shrink-0 font-mono text-[10.5px] tabular-nums">{i.id}</span>
          <span className="truncate">{i.title}</span>
        </button>
      ))}
    </div>
  );
}

function PaneRow({ row, types, flat, byId, lit, onOpen, onToggle, onDragRow }) {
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
        onClick={() => onOpen(item.id)}
        data-lit={lit || undefined}
        className={cx('flex h-8 cursor-pointer items-center gap-1.5 rounded-md pr-2 transition-colors duration-300', lit ? 'bg-accent-soft/60' : 'hover:bg-sunken')}
        style={{ paddingLeft: 4 + depth * 14 }}
      >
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
          <span className="size-4 shrink-0" />
        )}
        {lineage ? (
          <Tip content={<Lineage item={item} byId={byId} onOpen={onOpen} />} side="left">
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              <TypeIcon type={item.type} size={10} tip={false} />
              <span className="wi-id shrink-0 font-mono text-[11px] text-ink-3 tabular-nums">{item.id}</span>
              <span className={cx('truncate', titleClass)}>{item.title}</span>
            </span>
          </Tip>
        ) : (
          <>
            <TypeIcon type={item.type} size={10} />
            <span className="wi-id shrink-0 font-mono text-[11px] text-ink-3 tabular-nums">{item.id}</span>
            <Truncate className={titleClass}>{item.title}</Truncate>
          </>
        )}
        {item.inSprint && !done && item.remainingWork > 0 && <span className="shrink-0 font-mono text-[11px] text-ink-3 tabular-nums">{item.remainingWork}h</span>}
        {item.inSprint && <Avatar person={item.assignedTo} size={16} />}
      </div>
    </ItemContextMenu>
  );
}

/**
 * The right column's Sprint side: a sprint of your choice (previous, current or next, independent of the tree) with its
 * progress, each person's load and its items, while the tree shows something else. Tree rows dropped here move into
 * it; its rows drag out to the sprint list under the picker.
 *
 * iteration: the sprint picked (App resolves `pick`); landed / caught: a card just flew in, or rows were just dropped.
 */
export function SprintPane({ team, iteration, pick, onPick, picks, viewingId, switcher, onOpen, onCollapse, onDragRow, onDropRows, onMove, aim, landed, caught }) {
  const { types, config } = useApp();
  const reduce = useReducedMotion();
  const q = useSprint(team, iteration?.id);
  const items = q.data?.items;
  const columns = useMemo(() => workflowColumns(config, types), [config, types]);
  const stats = useMemo(() => (items ? sprintStats(items, types, null, columns) : null), [items, types, columns]);
  const people = useMemo(() => (items ? loadByPerson(items, types) : []), [items, types]);
  // A person clicked under People narrows the items to their work ('' is Unassigned). Ignored when that person has
  // nothing in the sprint on show, so switching sprints doesn't leave an empty list behind.
  const [who, setWho] = useState(null);
  const picked = who == null ? null : people.find((p) => (p.person?.uniqueName || '') === who) || null;
  const scope = picked ? (picked.person ? { kind: 'person', person: picked.person } : { kind: 'unassigned' }) : null;
  const [hideDone, setHideDone] = useState(() => load('paneHideDone', false));
  const [collapsed, setCollapsed] = useState(() => new Set());
  // List: only what's actually in the sprint, without the parents shown for context, in tree order.
  const [flat, setFlat] = useState(() => load('paneFlat', false));
  const rows = useMemo(() => {
    if (!items) return [];
    const filters = { text: '', column: null, group: null, hideDone, needsDrive: false };
    if (!flat) return visibleRows(items, { types, scope, filters, collapsed, columns });
    return visibleRows(items, { types, scope, filters, collapsed: new Set(), columns })
      .filter((r) => r.item.inSprint)
      .map((r) => ({ ...r, depth: 0, hasKids: false, open: true }));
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
    if (!it || p.id === pick) return false;
    return isDragFrom(e, 'pane') || (isDragFrom(e, 'tree') && it.id !== viewingId);
  };
  const here = iteration?.id === viewingId;
  // A card is flying in: fill in a beat before it arrives, as the sprint rows under the picker do.
  const warm = useWarm(aim);

  const bc = stats?.byColumn || [];
  const doneN = stats ? (bc.length ? bc[bc.length - 1] : stats.cats.done) : 0;
  const total = stats?.total || 0;
  const pct = total ? (doneN / total) * 100 : 0;
  // Days left only means something for the sprint under way.
  const left = iteration?.finishDate && pick === 'current' ? daysLeft(iteration.finishDate) : null;

  return (
    <section
      className="paper shadow-card flex min-h-0 flex-col rounded-2xl border border-line bg-panel"
      onDragOver={(e) => {
        if (!iteration || here || !isDragFrom(e, 'tree')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setOver(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget) && setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const d = readDrag(e);
        if (!d || !iteration || here || d.from !== 'tree') return;
        e.preventDefault();
        onDropRows(d.ids || [d.id], { key: iteration.id, to: iteration.path, label: iteration.name });
      }}
    >
      <div className="space-y-3 border-b border-line p-4">
        <div className="flex items-center gap-2">
          {switcher}
          <IconButton label="Refresh sprint" className="ml-auto" onClick={() => q.refetch()}>
            <RefreshCw size={15} className={q.isFetching ? 'animate-spin' : ''} />
          </IconButton>
          {onCollapse && (
            <IconButton label="Collapse" className="-ml-1 hidden xl:inline-flex" onClick={onCollapse}>
              <PanelRightClose size={16} />
            </IconButton>
          )}
        </div>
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
        {iteration ? (
          <motion.div
            data-sprint-pane-card
            style={{ transformOrigin: 'center' }}
            {...zoneMotion({ over, aim: false, landed, caught, reduce })}
            className={cx(
              'rounded-xl border px-3.5 py-3 transition-colors duration-300',
              landed || caught || warm ? 'border-accent-text bg-accent-soft' : over ? 'border-dashed border-accent-text bg-accent-soft/60' : 'border-line bg-raised/60',
            )}
          >
            <div className="flex items-center gap-2">
              {pick === 'current' ? <CalendarCheck size={15} className="text-accent-text" /> : <CalendarDays size={15} className="text-ink-3" />}
              <span className="font-display text-[17px] font-medium">{iteration.name}</span>
              <span className="text-[12px] text-ink-3">
                {fmtDate(iteration.startDate)} - {fmtDate(iteration.finishDate)}
              </span>
              {left != null && <span className="ml-auto text-[11.5px] text-ink-3">{left === 1 ? '1 day left' : `${left} days left`}</span>}
            </div>
            <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-sunken">
              <motion.div className="h-full rounded-full bg-accent" initial={false} animate={{ width: `${pct}%` }} transition={{ duration: 0.4 }} />
            </div>
            <div className="mt-1.5 flex text-[11.5px] text-ink-3">
              {stats ? (
                <>
                  <span>
                    {doneN} of {total} done
                  </span>
                  <span className="ml-auto font-mono tabular-nums">{Math.round(stats.remaining * 10) / 10}h left</span>
                </>
              ) : (
                <Skeleton className="h-3 w-24" />
              )}
            </div>
            {over && <div className="mt-2 text-center text-[11.5px] font-medium text-accent-text">Drop to move into {iteration.name}</div>}
          </motion.div>
        ) : (
          <div className="rounded-xl border border-dashed border-line px-3.5 py-3 text-[12.5px] text-ink-3">No {pick} sprint is scheduled for this team.</div>
        )}
      </div>
      {iteration && (
        <div ref={scroller} className="paper-scroll min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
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
                People
              </SectionLabel>
              {people.map((p) => {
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
              className="mb-1"
              right={
                <span className="flex items-center gap-1.5">
                  <span role="radiogroup" aria-label="Show items as" className="flex rounded-lg bg-sunken p-0.5">
                    {[
                      { id: false, label: 'Tree, with parents', icon: ListTree },
                      { id: true, label: 'List, sprint items only', icon: List },
                    ].map((o) => (
                      <Tip key={o.label} content={o.label}>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={flat === o.id}
                          aria-label={o.label}
                          onClick={() => (save('paneFlat', o.id), setFlat(o.id))}
                          className={cx('flex size-6 items-center justify-center rounded-md', flat === o.id ? 'bg-raised text-ink shadow-sm' : 'text-ink-3 hover:text-ink')}
                        >
                          <o.icon size={13} />
                        </button>
                      </Tip>
                    ))}
                  </span>
                  <Chip on={hideDone} onClick={() => setHideDone((v) => (save('paneHideDone', !v), !v))}>
                    Hide done
                  </Chip>
                </span>
              }
            >
              Items
            </SectionLabel>
            {!q.data ? (
              <div className="space-y-2 pt-1">
                {[0, 1, 2, 3].map((k) => (
                  <Skeleton key={k} className="h-6 w-full" />
                ))}
              </div>
            ) : rows.length ? (
              <div role="tree" aria-label={`${iteration.name} items`}>
                {rows.map((r) => (
                  <PaneRow
                    key={r.item.id}
                    row={r}
                    types={types}
                    flat={flat}
                    byId={byId}
                    lit={lit.has(r.item.id)}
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
