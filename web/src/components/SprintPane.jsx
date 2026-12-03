import { useMemo, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { CalendarCheck, CalendarDays, ChevronRight, GitBranch, PanelRightClose, RefreshCw } from 'lucide-react';
import { useSprint } from '../lib/api.js';
import { cx, displayName, fmtDate, load, save } from '../lib/util.js';
import { isDone, sprintStats, stateInfo, visibleRows } from '../lib/workitems.js';
import { workflowColumns } from '../lib/workflow.js';
import { isDragFrom, readDrag } from './FocusTray.jsx';
import { ItemContextMenu } from './ItemContextMenu.jsx';
import { useWarm, zoneMotion } from './Bulk.jsx';
import { Avatar, Chip, Empty, IconButton, SectionLabel, Skeleton, Truncate, TypeIcon, useApp } from './ui.jsx';

const CONTAINERS = new Set(['Epic', 'Feature']);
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

function PaneRow({ row, types, onOpen, onToggle, onDragRow }) {
  const { item, depth, hasKids, open } = row;
  const done = isDone(types, item);
  return (
    <ItemContextMenu item={item}>
      <div
        role="treeitem"
        aria-level={depth + 1}
        aria-expanded={hasKids ? open : undefined}
        draggable={item.inSprint}
        onDragStart={(e) => onDragRow(e, item)}
        onClick={() => onOpen(item.id)}
        className="flex h-8 cursor-pointer items-center gap-1.5 rounded-md pr-2 hover:bg-sunken"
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
        <TypeIcon type={item.type} size={10} />
        <span className="wi-id shrink-0 font-mono text-[11px] text-ink-3 tabular-nums">{item.id}</span>
        <Truncate className={cx('min-w-0 flex-1 text-[12.5px]', !item.inSprint ? 'text-ink-3' : done ? 'text-ink-3 line-through decoration-ink-3/40' : 'text-ink')}>{item.title}</Truncate>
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
export function SprintPane({ team, iteration, pick, onPick, picks, viewingId, switcher, onOpen, onCollapse, onDragRow, onDropRows, aim, landed, caught }) {
  const { types, config } = useApp();
  const reduce = useReducedMotion();
  const q = useSprint(team, iteration?.id);
  const items = q.data?.items;
  const columns = useMemo(() => workflowColumns(config, types), [config, types]);
  const stats = useMemo(() => (items ? sprintStats(items, types, null, columns) : null), [items, types, columns]);
  const people = useMemo(() => (items ? loadByPerson(items, types) : []), [items, types]);
  const [hideDone, setHideDone] = useState(() => load('paneHideDone', false));
  const [collapsed, setCollapsed] = useState(() => new Set());
  const rows = useMemo(
    () => (items ? visibleRows(items, { types, scope: null, filters: { text: '', column: null, group: null, hideDone, needsDrive: false }, collapsed, columns }) : []),
    [items, types, hideDone, collapsed, columns],
  );
  const [over, setOver] = useState(false);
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
              className={cx(
                'flex flex-1 items-center justify-center rounded-md py-1 text-[12.5px] disabled:opacity-40',
                pick === p.id ? 'bg-raised text-ink shadow-sm' : 'text-ink-3 enabled:hover:text-ink',
              )}
            >
              {p.label}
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
        <div className="paper-scroll min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          {people.length > 0 && (
            <div>
              <SectionLabel className="mb-1.5">People</SectionLabel>
              {people.map((p) => (
                <div key={p.person?.uniqueName || 'none'} className="flex h-7 items-center gap-2 text-[12.5px]">
                  <Avatar person={p.person} size={18} />
                  <Truncate className={cx('min-w-0 flex-1', !p.person && 'text-ink-3')}>{p.person ? displayName(p.person.displayName) : 'Unassigned'}</Truncate>
                  <span className="text-ink-3">{p.open} open</span>
                  <span className="w-12 text-right font-mono text-[11.5px] text-ink-2 tabular-nums">{Math.round(p.hours * 10) / 10}h</span>
                </div>
              ))}
            </div>
          )}
          <div>
            <SectionLabel
              className="mb-1"
              right={
                <Chip on={hideDone} onClick={() => setHideDone((v) => (save('paneHideDone', !v), !v))}>
                  Hide done
                </Chip>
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
              <Empty title={total ? 'Everything here is done' : `Nothing in ${iteration.name} yet`}>
                {here ? 'The tree is showing this sprint too.' : 'Drag rows from the tree onto this pane, or right-click one and pick Move to.'}
              </Empty>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
