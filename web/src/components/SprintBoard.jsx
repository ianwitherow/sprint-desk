import { useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, ChevronsLeft, ChevronsRight, Paperclip } from 'lucide-react';
import { toast } from 'sonner';
import { record } from '../lib/undo.js';
import { useSetState } from '../lib/api.js';
import { cx, load, save } from '../lib/util.js';
import { opensItem } from '../lib/newTab.js';
import { childrenMap, groupKey, groupNodeOf, inScope, isDone, isParked, readyToClose, typeColor } from '../lib/workitems.js';
import { columnColor, columnIndex, targetState, workflowColumns } from '../lib/workflow.js';
import { dragItem, isDragFrom, isItemDrag, readDrag } from './FocusTray.jsx';
import { PriorityMark } from './Priority.jsx';
import { PointsMark } from './Points.jsx';
import { ReadyMark } from './ReadyMark.jsx';
import { isNiceToHave } from '../lib/priority.js';
import { NewMark } from './Feed.jsx';
import { Avatar, CopyId, IconButton, Skeleton, StateLabel, Tip, Truncate, TypeIcon, useApp } from './ui.jsx';
import { NotesMark } from './WorkLog.jsx';
import { PrBadge } from './PullRequests.jsx';
import { ItemContextMenu } from './ItemContextMenu.jsx';
import { Lineage } from './SprintPane.jsx';

const CONTAINERS = new Set(['Epic', 'Feature']);
const GROUP_COLORS = ['#e8590c', '#0ca678', '#7048e8', '#d6336c', '#1c7ed6', '#868e96', '#f59f00', '#15aabf'];

export function hashColor(name) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return GROUP_COLORS[Math.abs(h) % GROUP_COLORS.length];
}

function matchesText(item, text) {
  if (!text) return true;
  return `${item.id} ${item.title} ${item.tags.join(' ')} ${item.assignedTo?.displayName || ''}`.toLowerCase().includes(text);
}

/**
 * Board cards. "tasks": the leaves of the sprint, so a story whose tasks are in the sprint shows as its tasks.
 * "stories": stories (and tasks with no story in the sprint), with their tasks rolled up as progress.
 */
export function buildCards(items, { mode, types, scope, filters }) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const kids = childrenMap(items.filter((i) => i.inSprint));
  const text = filters.text.trim().toLowerCase().replace(/^#(?=\d+$)/, '');
  const cards = [];
  for (const item of items) {
    if (!item.inSprint || CONTAINERS.has(item.type)) continue;
    const children = kids.get(item.id) || [];
    const parent = byId.get(item.parentId);
    const parentIsWork = parent && parent.inSprint && !CONTAINERS.has(parent.type);
    if (mode === 'tasks' ? children.length : parentIsWork) continue;
    const people = mode === 'stories' ? [item, ...children] : [item];
    if (!people.some((p) => inScope(scope, p))) continue;
    if (!matchesText(item, text) && !(mode === 'stories' && children.some((c) => matchesText(c, text)))) continue;
    if (filters.hideDone && isDone(types, item)) continue;
    if (filters.hideParked && isParked(types, item)) continue;
    if (filters.hideNice && isNiceToHave(item, byId)) continue;
    if (filters.needsDrive && !item.driveLinks.some((l) => !l.attachments.length)) continue;
    cards.push({
      item,
      group: groupNodeOf(item, byId)?.title || 'No parent',
      groupKey: groupKey(groupNodeOf(item, byId)),
      groupNode: groupNodeOf(item, byId),
      parent: mode === 'tasks' && parent && !CONTAINERS.has(parent.type) ? parent : null,
      progress: mode === 'stories' && children.length ? { done: children.filter((c) => isDone(types, c)).length, total: children.length } : null,
    });
  }
  return cards;
}

// The card's small move buttons, both the same 24px.
const MOVE = 'inline-flex h-6 min-w-6 items-center justify-center gap-1 rounded-md text-[11.5px] font-medium text-ink-3 transition-colors hover:bg-hover hover:text-ink';

function Card({ card, byId, columns, col, onOpen, onMove, showOwner, ready }) {
  const { item } = card;
  const { focusLane, focusInherited, types, readOnly } = useApp();
  const lane = focusLane.get(item.id);
  const covered = !lane && focusInherited.get(item.id);
  const inNow = lane === 'now' || covered?.lane === 'now';
  const prev = columns[col - 1];
  const next = columns[col + 1];
  const drive = item.driveLinks?.length ? { done: item.driveLinks.filter((l) => l.attachments.length).length, total: item.driveLinks.length } : null;
  const stop = (fn) => (e) => {
    e.stopPropagation();
    fn();
  };

  return (
    <ItemContextMenu item={item}>
    <div
      draggable
      onDragStart={(e) => dragItem(e, item.id, 'board')}
      {...opensItem(item.id)}
      onClick={() => onOpen(item.id)}
      // A very faint wash of the type's color, so stories, tasks and bugs read apart at a glance.
      style={{ '--card-bg': `color-mix(in srgb, ${typeColor(types, item.type)} 4%, var(--raised))`, background: 'var(--card-bg)' }}
      className={cx(
        'group/card shadow-card @container cursor-pointer rounded-xl border bg-raised px-3 py-2.5 transition-[border-color,box-shadow] hover:border-line-strong hover:shadow-lg',
        inNow ? 'border-accent-text/70 ring-1 ring-accent-text/40' : 'border-line',
      )}
    >
      {/* The type icon leads the title, as on tree rows and item links, centred on its first line. Hovering the title
          shows where the item sits (its parents, top first), as the Sprint pane's list does. */}
      <div className="flex gap-1.5 text-[13.5px] leading-snug">
        <span className="flex h-[1lh] shrink-0 items-center">
          <TypeIcon type={item.type} size={10} />
        </span>
        {byId.has(item.parentId) ? (
          <Tip content={<Lineage item={item} byId={byId} onOpen={onOpen} />} side="right">
            <div className="line-clamp-3 min-w-0 font-medium text-ink">{item.title}</div>
          </Tip>
        ) : (
          <Truncate as="div" lines={3} className="min-w-0 font-medium text-ink">
            {item.title}
          </Truncate>
        )}
      </div>
      {/* One line under the title: the id, the state when the column doesn't say it, the marks, then on the right the
          moves to the next and previous columns (on hover, always on touch) and whose it is. */}
      <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
        {/* The id and state share a text baseline (the state's dot centred on its line, not sitting on it). */}
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
          <CopyId id={item.id} className="top-0! text-[11.5px] text-ink-3" />
          {item.state !== columns[col].states[0] && <StateLabel item={item} className="items-baseline text-[11.5px] [&>span:first-child]:self-center" />}
        </span>
        <NewMark id={item.id} />
        <PriorityMark item={item} />
        <PointsMark item={item} />
        <NotesMark id={item.id} />
        <PrBadge item={item} />
        {ready ? (
          <ReadyMark item={item} ready={ready} />
        ) : (
          card.progress && (
            <span className="font-mono text-[11px] text-ink-3">
              {card.progress.done}/{card.progress.total} {card.progress.total === 1 ? 'task' : 'tasks'}
            </span>
          )
        )}
        {drive && (
          <span
            className={cx(
              'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[11px]',
              drive.done < drive.total ? 'bg-warn-soft text-warn' : 'bg-ok-soft text-ok',
            )}
          >
            <Paperclip size={11} /> {drive.done}/{drive.total}
          </span>
        )}
        <span className="relative ml-auto flex shrink-0 items-center gap-1">
          {/* Moving changes the state, which a read-only token can't. With a mouse the buttons float over the row beside
              the avatar on hover, taking no room of their own, so nothing moves or wraps; on touch they sit in the row.
              A wide card names the next column. */}
          {!readOnly && (prev || next) && (
            <span className="pointer-events-none absolute top-1/2 right-full mr-1 flex -translate-y-1/2 items-center rounded-md bg-(--card-bg) opacity-0 shadow-[-10px_0_8px_-2px_var(--card-bg)] transition-opacity group-focus-within/card:pointer-events-auto group-focus-within/card:opacity-100 group-hover/card:pointer-events-auto group-hover/card:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:static [@media(hover:none)]:translate-y-0 [@media(hover:none)]:opacity-100 [@media(hover:none)]:shadow-none">
              {prev && (
                <Tip content={`Back to ${prev.name}`} icon>
                  <button type="button" aria-label={`Back to ${prev.name}`} onClick={stop(() => onMove(item, col - 1))} className={MOVE}>
                    <ArrowLeft size={13} />
                  </button>
                </Tip>
              )}
              {next && (
                <Tip content={`Move to ${next.name}`} icon>
                  <button
                    type="button"
                    aria-label={`Move to ${next.name}`}
                    onClick={stop(() => onMove(item, col + 1))}
                    className={cx(MOVE, 'max-w-[140px] @min-[400px]:px-1.5')}
                  >
                    <span className="hidden min-w-0 truncate @min-[400px]:block">{next.name}</span>
                    <ArrowRight size={13} className="shrink-0" />
                  </button>
                </Tip>
              )}
            </span>
          )}
          {showOwner && (item.assignedTo ? <Avatar person={item.assignedTo} size={20} /> : <span className="text-[11px] text-ink-3">Unassigned</span>)}
        </span>
      </div>
    </div>
    </ItemContextMenu>
  );
}

/** Feature filter chips, shared by the Board and the Tree. `cards` come from buildCards; `value` is a group key. */
export function GroupChips({ cards, value, onChange, className }) {
  const groups = useMemo(() => {
    const m = new Map();
    for (const c of cards) {
      const g = m.get(c.groupKey) || { key: c.groupKey, title: c.group, node: c.groupNode, count: 0 };
      g.count++;
      m.set(c.groupKey, g);
    }
    return [...m.values()].sort((a, b) => (a.key === 'none') - (b.key === 'none') || a.title.localeCompare(b.title));
  }, [cards]);
  const active = groups.some((g) => g.key === value) ? value : null;
  // Each feature chip leads with its type icon (feature, epic...), as on the cards; All work and No feature have none.
  const chip = (key, label, count, node) => (
    <ItemContextMenu key={key ?? 'all'} item={node}>
    <button
      key={key ?? 'all'}
      type="button"
      aria-pressed={active === key}
      onClick={() => onChange(key)}
      className={cx(
        'inline-flex h-7 max-w-[220px] shrink-0 items-center gap-1.5 rounded-full border px-3 text-[12.5px] transition-colors',
        active === key ? 'border-accent-text/40 bg-accent-soft font-medium text-accent-text' : 'border-line bg-raised text-ink-2 hover:border-line-strong hover:text-ink',
      )}
    >
      {node?.type && <TypeIcon type={node.type} size={9} className="-ml-1" />}
      <Truncate>{label}</Truncate>
      <span className={cx('font-mono text-[11px]', active === key ? 'opacity-70' : 'text-ink-3')}>{count}</span>
    </button>
    </ItemContextMenu>
  );
  return (
    <div
      className={cx('flex min-w-0 flex-nowrap gap-1.5 overflow-x-auto pb-1 [scrollbar-width:thin]', className)}
      onWheel={(e) => {
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && e.currentTarget.scrollWidth > e.currentTarget.clientWidth) e.currentTarget.scrollLeft += e.deltaY;
      }}
    >
      {chip(null, 'All work', cards.length)}
      {groups.map((g) => chip(g.key, g.title, g.count, g.node))}
    </div>
  );
}

/** A column's real Azure DevOps states: what its cards are in, then the states it holds. */
function columnTip(column, cards) {
  const counts = {};
  for (const c of cards) counts[c.item.state] = (counts[c.item.state] || 0) + 1;
  const now = Object.entries(counts).map(([st, n]) => `${st}: ${n}`);
  return [...now, `${now.length ? '\n' : ''}Holds: ${column.states.join(', ')}`].join('\n');
}

/** loading: the sprint's items haven't come back yet, so the counts and empty columns would be wrong. */
export function SprintBoard({ items, loading, scope, filters, onGroup, onOpen }) {
  const { types, config, readOnly } = useApp();
  const columns = workflowColumns(config, types);
  const [mode, setMode] = useState(() => load('boardMode', 'tasks'));
  const [over, setOver] = useState(null);
  const setState = useSetState();
  // Columns folded to a narrow strip, by name, remembered between visits.
  const [folded, setFolded] = useState(() => new Set(load('boardFolded', [])));
  const fold = (name, on) =>
    setFolded((cur) => {
      const next = new Set(cur);
      on ? next.add(name) : next.delete(name);
      save('boardFolded', [...next]);
      return next;
    });

  const cards = useMemo(() => buildCards(items, { mode, types, scope, filters }), [items, mode, types, scope, filters]);
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const ready = useMemo(() => readyToClose(items, types, config), [items, types, config]);
  const group = filters.group && cards.some((c) => c.groupKey === filters.group) ? filters.group : null;
  // The Tree's status filter (one workflow column) doesn't apply here: the Board's columns already separate them.
  const shown = cards.filter((c) => !group || c.groupKey === group);
  const byColumn = columns.map(() => []);
  for (const c of shown) {
    const i = columnIndex(columns, c.item, types);
    if (i >= 0) byColumn[i].push(c);
  }

  const move = (item, col, quiet = false) => {
    if (readOnly) return;
    const column = columns[col];
    const state = targetState(column, item, types);
    if (!state) {
      toast.error(`"${column.name}" has no state for a ${item.type}`, { description: 'Add one in Settings → Board.' });
      return;
    }
    if (state === item.state) return;
    const from = item.state;
    setState.mutate(
      { id: item.id, state },
      {
        onSuccess: () =>
          record(
            `Moved #${item.id} to ${state}`,
            { undo: () => setState.mutate({ id: item.id, state: from }), redo: () => setState.mutate({ id: item.id, state }) },
            quiet ? null : { title: `#${item.id} moved to ${state}`, description: `was ${from}` },
          ),
        onError: (e) => toast.error(`Couldn't move #${item.id} to ${state}`, { description: e.message }),
      },
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col pt-4 pb-4 max-md:h-auto">
      <div className="mb-3 flex items-start gap-3 px-2 max-md:px-3">
        {loading ? (
          <div className="flex flex-1 gap-1.5">
            {[0, 1, 2].map((k) => (
              <Skeleton key={k} className="h-7 w-24 rounded-lg" />
            ))}
          </div>
        ) : (
          <GroupChips cards={cards} value={filters.group} onChange={onGroup} className="flex-1" />
        )}
        <div role="radiogroup" aria-label="Cards" className="inline-flex shrink-0 rounded-lg border border-line bg-sunken p-0.5">
          {[
            ['tasks', 'Tasks'],
            ['stories', 'Stories'],
          ].map(([id, label]) => (
            <Tip key={id} content={id === 'tasks' ? 'The work you move: tasks, and stories without tasks' : 'Stories, with their tasks as progress'}>
              <button
                type="button"
                role="radio"
                aria-checked={mode === id}
                onClick={() => (setMode(id), save('boardMode', id))}
                className={cx('h-7 rounded-md px-3 text-[12.5px] font-medium transition-colors', mode === id ? 'bg-raised text-ink shadow-sm' : 'text-ink-3 hover:text-ink')}
              >
                {label}
              </button>
            </Tip>
          ))}
        </div>
      </div>
      {/* A phone shows one column at a time, a sliver of the next in view, and snaps to each as you swipe. */}
      <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto px-2 pb-1 max-md:snap-x max-md:snap-mandatory max-md:scroll-px-3 max-md:gap-2.5 max-md:px-3">
        {columns.map((c, i) => {
          const isFolded = folded.has(c.name);
          return (
          <section
            key={c.name + i}
            aria-label={c.name}
            onDragOver={(e) => {
              // Moving a card changes its state, which a read-only token can't; cards still drag onto Now and Next.
              if (readOnly || !isItemDrag(e) || !isDragFrom(e, 'board')) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              setOver(i);
            }}
            onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget) && setOver(null)}
            onDrop={(e) => {
              setOver(null);
              if (readOnly) return;
              const d = readDrag(e);
              const card = d && cards.find((x) => x.item.id === d.id);
              if (card) {
                e.preventDefault();
                move(card.item, i);
              }
            }}
            className={cx(
              'flex shrink-0 flex-col rounded-2xl border bg-sunken/70 transition-colors',
              isFolded ? 'w-11' : 'w-[260px] min-w-[220px] max-md:w-[84vw] max-md:snap-start xl:w-auto xl:flex-1',
              over === i ? 'border-accent-text/60 bg-accent-soft/40' : 'border-transparent',
            )}
          >
            {isFolded ? (
              <Tip content={`Expand ${c.name}`} side="right">
                <button type="button" onClick={() => fold(c.name, false)} aria-label={`Expand ${c.name}`} className="group/fold flex h-full flex-col items-center gap-2 rounded-2xl pt-3 pb-3 hover:bg-hover">
                  <ChevronsRight size={14} className="text-ink-3 group-hover/fold:text-ink" />
                  <span className="size-2 shrink-0 rounded-full" style={{ background: columnColor(c, types) }} />
                  {!loading && <span className="rounded-full bg-raised px-1.5 font-mono text-[11px] text-ink-3">{byColumn[i].length}</span>}
                  <span className="text-[13px] font-semibold whitespace-nowrap text-ink [writing-mode:vertical-rl]">{c.name}</span>
                </button>
              </Tip>
            ) : (
            <>
            <header className="group/col flex items-center gap-2 px-3 pt-3 pb-2">
              <Tip content={columnTip(c, byColumn[i])}>
                <span className="flex w-fit items-center gap-2">
                  <span className="size-2 rounded-full" style={{ background: columnColor(c, types) }} />
                  <span className="text-[13px] font-semibold text-ink">{c.name}</span>
                  {!loading && <span className="rounded-full bg-raised px-1.5 font-mono text-[11px] text-ink-3">{byColumn[i].length}</span>}
                </span>
              </Tip>
              <IconButton label={`Collapse ${c.name}`} onClick={() => fold(c.name, true)} className="-my-2 -mr-2 ml-auto size-9 opacity-0 group-hover/col:opacity-100 focus-visible:opacity-100">
                <ChevronsLeft size={16} />
              </IconButton>
            </header>
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-2 pb-2">
              {byColumn[i].map((card) => (
                <Card key={card.item.id} card={card} byId={byId} columns={columns} col={i} onOpen={onOpen} onMove={move} showOwner={scope.kind !== 'person'} ready={ready.get(card.item.id)} />
              ))}
              {loading && [0, 1].map((k) => <Skeleton key={k} className="h-20 w-full rounded-xl" />)}
              {!loading && !byColumn[i].length && <div className="rounded-xl border border-dashed border-line-strong/70 px-3 py-6 text-center text-[12px] text-ink-3">Drop work here</div>}
            </div>
            </>
            )}
          </section>
          );
        })}
      </div>
    </div>
  );
}
