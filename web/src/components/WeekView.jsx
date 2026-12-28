import { useEffect, useMemo, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Command, defaultFilter } from 'cmdk';
import { Check, ChevronLeft, ChevronRight, Copy, GripVertical, Maximize2, Minimize2, Pencil, Pin, Plus, Tag, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  DAY_LABELS, DAYS, addWeeks, dayDate, fmtHours, hoursWord, itemKey, labelKey, quarter, addRowUndoable, removeRowUndoable, reorderUndoable, rowTitle, setCellUndoable, slotOf, useAddRow, useCopyRows, useDismissSuggestion, useHideLabel, useLabels, useRemoveRow, useReorderRows, useRestoreRow, useRenameLabel, useSetCell,
  useWeek, useWeeks, weekLabel, weekOf,
} from '../lib/time.js';
import { cx, load, plural, save } from '../lib/util.js';
import { opensItem } from '../lib/newTab.js';
import { record } from '../lib/undo.js';
import { useDebounced, useFind } from '../lib/api.js';
import { isMine, stateInfo } from '../lib/workitems.js';
import { Empty, IconButton, ItemLink, SectionLabel, Skeleton, Tip, Truncate, TypeIcon, useApp } from './ui.jsx';
import { ItemContextMenu } from './ItemContextMenu.jsx';
import { TimerButton } from './Time.jsx';
import { CopyLastWeek, EntryLog } from './EntryLog.jsx';
import { MathInput } from './MathInput.jsx';
import { evalMath } from '../lib/math.js';

const WEEKDAYS = DAYS.slice(0, 5);

/** The sprint covering most of the week's workdays, for the summary heading. */
export function sprintForWeek(iterations, week) {
  let best = null;
  let bestDays = 0;
  for (const it of iterations || []) {
    if (!it.startDate) continue;
    const s = new Date(it.startDate.slice(0, 10) + 'T00:00:00');
    const e = new Date(it.finishDate.slice(0, 10) + 'T23:59:59');
    const days = WEEKDAYS.filter((d) => {
      const t = dayDate(week, d);
      return t >= s && t <= e;
    }).length;
    if (days > bestDays) {
      best = it;
      bestDays = days;
    }
  }
  return best;
}

export function relativeWeeks(week) {
  const n = Math.round((new Date(`${weekOf()}T00:00:00`) - new Date(`${week}T00:00:00`)) / 604800000);
  if (n === 1) return 'Last week';
  if (n === -1) return 'Next week';
  return n > 0 ? `${n} weeks ago` : `In ${-n} weeks`;
}

export function buildSummary(rows, { groupBy, sprintName }) {
  const totals = new Map();
  for (const r of rows) {
    if (!r.total) continue;
    const m = r.meta || {};
    let key;
    let label;
    if (m.kind === 'label' || r.key.startsWith('label:')) {
      key = r.key;
      label = m.label || r.key.slice(6);
    } else if (groupBy === 'feature' && m.group) {
      key = `g:${m.group.id}`;
      label = m.group.title;
    } else {
      key = r.key;
      label = `#${m.id || r.key.slice(3)} ${m.title || ''}`.trim();
    }
    const t = totals.get(key) || { label, hours: 0 };
    t.hours += r.total;
    totals.set(key, t);
  }
  const lines = [...totals.values()]
    .map((t) => ({ ...t, hours: quarter(t.hours) }))
    .filter((t) => t.hours > 0)
    .sort((a, b) => b.hours - a.hours || a.label.localeCompare(b.label))
    .map((t) => `${hoursWord(t.hours)}: ${t.label}`);
  return [sprintName, ...lines].filter(Boolean).join('\n');
}

// Hours dragged out of a cell (the selected part of its text), so a drop on another cell can take them from it. Null
// when no such drag is under way.
let cellDrag = null;
const round2 = (h) => Math.round(h * 100) / 100;
const copying = (e) => e.ctrlKey || e.altKey;

/** Where dragged hours went, for Undo. */
function movedLabel(hours, from, to) {
  const h = `${fmtHours(hours)}h`;
  if (!from) return `Copied ${h} to ${to.day} on ${to.title}`;
  return from.title === to.title ? `Moved ${h} from ${from.day} to ${to.day} on ${to.title}` : `Moved ${h} from ${from.day} on ${from.title} to ${to.day} on ${to.title}`;
}

/**
 * One hours box. Dragging selected hours onto another box moves them there, added to what it has (Ctrl or Alt copies
 * instead); a number dragged in from elsewhere is added too. A move is one Undo step.
 */
const ROW_DRAG = 'application/x-sprintdesk-week-row';

/**
 * Reordering a week's rows by dragging their grip. `onMove(keys)` gets the new order. Only a drag that starts on the
 * grip moves a row, so an item link in it still drags onto Now or Next, and hours still drag between boxes.
 * Spread `grip(key)` on the handle and `row(key)` on the row; `rowClass(key)` marks the dragged row and the drop line.
 */
export function useRowDrag(keys, onMove) {
  const [dragging, setDragging] = useState(null);
  const [over, setOver] = useState(null);
  const armed = useRef(null);
  const end = (el) => {
    if (el) el.draggable = false;
    armed.current = null;
    setDragging(null);
    setOver(null);
  };
  const grip = (key) => ({
    onPointerDown: (e) => {
      armed.current = key;
      // Set on the element itself: it has to be draggable before the drag starts, sooner than a re-render.
      const el = e.currentTarget.closest('[data-row-key]');
      if (el) el.draggable = true;
    },
    onPointerUp: (e) => end(e.currentTarget.closest('[data-row-key]')),
  });
  const row = (key) => ({
    onDragStart: (e) => {
      if (armed.current !== key || e.target !== e.currentTarget) return;
      e.dataTransfer.setData(ROW_DRAG, key);
      e.dataTransfer.effectAllowed = 'move';
      setDragging(key);
    },
    onDragOver: (e) => {
      if (!e.dataTransfer.types.includes(ROW_DRAG)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const r = e.currentTarget.getBoundingClientRect();
      const after = e.clientY > r.top + r.height / 2;
      if (over?.key !== key || over.after !== after) setOver({ key, after });
    },
    onDrop: (e) => {
      if (!e.dataTransfer.types.includes(ROW_DRAG)) return;
      e.preventDefault();
      const from = e.dataTransfer.getData(ROW_DRAG);
      const after = over?.key === key ? over.after : false;
      const rest = keys.filter((k) => k !== from);
      const at = rest.indexOf(key) + (after ? 1 : 0);
      const next = [...rest.slice(0, at), from, ...rest.slice(at)];
      if (from && from !== key && next.join() !== keys.join()) onMove(next);
      end(null);
    },
    onDragEnd: (e) => end(e.currentTarget),
  });
  // A table row draws the line on its cells: a <tr>'s own shadow doesn't paint.
  const rowClass = (key, { cells = false } = {}) =>
    cx(
      dragging === key && 'opacity-40',
      over?.key === key &&
        dragging !== key &&
        (cells
          ? over.after
            ? '[&>td]:shadow-[inset_0_-2px_0_var(--accent)]'
            : '[&>td]:shadow-[inset_0_2px_0_var(--accent)]'
          : over.after
            ? 'shadow-[inset_0_-2px_0_var(--accent)]'
            : 'shadow-[inset_0_2px_0_var(--accent)]'),
    );
  return { grip, row, rowClass };
}

/** The row's drag handle, shown on hover. */
export function RowGrip({ className, ...props }) {
  return (
    <span
      {...props}
      aria-hidden
      className={cx('flex cursor-grab items-center text-ink-3 opacity-0 transition-opacity group-hover:opacity-100 hover:text-ink active:cursor-grabbing max-md:hidden', className)}
    >
      <GripVertical size={12} />
    </span>
  );
}

export function Cell({ value, onCommit, row, col, today, boxed = false }) {
  const [draft, setDraft] = useState(null);
  const shown = draft ?? (value ? fmtHours(value) : '');
  const commit = () => {
    if (draft == null) return;
    const n = evalMath(draft);
    setDraft(null);
    if (Number.isFinite(n) && n !== (value || 0)) onCommit(Math.max(0, n));
  };
  // The box's hours as shown, a sum being typed included. Returns the Undo step, or null when nothing changed.
  const total = () => (Number.isFinite(evalMath(shown)) ? evalMath(shown) : value || 0);
  const setQuietly = (h) => {
    setDraft(null);
    const n = Math.max(0, round2(h));
    return n === (value || 0) ? null : onCommit(n, { quiet: true });
  };
  const ownDrag = (e) => cellDrag?.el === e.currentTarget;
  const drag = {
    onDragStart: (e) => {
      const el = e.currentTarget;
      const hours = evalMath(el.value.slice(el.selectionStart, el.selectionEnd));
      if (!(hours > 0)) return;
      cellDrag = { el, hours, take: () => setQuietly(total() - hours) };
      e.dataTransfer.effectAllowed = 'copyMove';
    },
    onDragEnd: () => (cellDrag = null),
    onDragOver: (e) => {
      if (ownDrag(e) || !(cellDrag || e.dataTransfer.types.includes('text/plain'))) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = cellDrag && !copying(e) ? 'move' : 'copy';
    },
    onDrop: (e) => {
      // Never the browser's own drop, which would splice the text into this box's digits.
      e.preventDefault();
      const from = cellDrag;
      cellDrag = null;
      if (from?.el === e.currentTarget) return;
      const hours = from ? from.hours : evalMath(e.dataTransfer.getData('text/plain'));
      if (!(hours > 0)) return;
      const to = setQuietly(total() + hours);
      const taken = from && !copying(e) ? from.take() : null;
      const steps = [taken, to].filter(Boolean);
      if (to) record(movedLabel(hours, taken, to), { undo: () => steps.forEach((s) => s.undo()), redo: () => steps.forEach((s) => s.redo()) });
    },
  };
  const move = (e, dr, dc) => {
    e.preventDefault();
    commit();
    const next = (e.currentTarget.closest('table') || document).querySelector(`[data-cell="${row + dr}:${col + dc}"]`);
    next?.focus();
  };
  return (
    <td className={cx(boxed ? 'px-1 py-1.5' : 'border-t border-line p-0.5', !boxed && today && 'bg-accent-soft/40')}>
      <MathInput
        data-cell={`${row}:${col}`}
        {...drag}
        value={shown}
        onValue={setDraft}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === 'ArrowDown') move(e, 1, 0);
          else if (e.key === 'ArrowUp') move(e, -1, 0);
          // Only from a caret at the edge: with the value selected, the arrow just drops the caret in.
          else if (e.key === 'ArrowRight' && e.target.selectionStart === e.target.value.length) move(e, 0, 1);
          else if (e.key === 'ArrowLeft' && e.target.selectionEnd === 0) move(e, 0, -1);
          else if (e.key === 'Escape') {
            setDraft(null);
            e.target.blur();
          }
        }}
        placeholder={boxed ? '' : '·'}
        aria-label="Hours"
        className={cx(
          boxed
            ? 'h-10 w-full rounded-lg border text-center font-mono text-[13px] tabular-nums text-ink outline-none transition-colors placeholder:text-ink-3/60 focus:border-accent-text focus:bg-raised'
            : 'h-8 w-full rounded-md border border-transparent bg-transparent text-center font-mono text-[13px] tabular-nums text-ink outline-none transition-colors placeholder:text-line-strong hover:border-line focus:border-accent-text focus:bg-raised',
          boxed && (today ? (value > 0 ? 'border-accent-text bg-accent-soft' : 'border-accent-text/40 bg-raised') : value > 0 ? 'border-line-strong bg-sunken/60' : 'border-line bg-raised hover:border-line-strong'),
          value > 0 && 'font-semibold',
        )}
      />
    </td>
  );
}

/**
 * A label row's name, renamed in place: the pencil on hover, or a double-click. The new name shows in every week, since
 * the row's hours and entries stay with it.
 */
export function LabelName({ rowKey, label, className }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(label);
  const rename = useRenameLabel();
  const start = () => (setText(label), setEditing(true));
  const commit = () => {
    setEditing(false);
    const name = text.trim();
    if (!name || name === label) return;
    const fail = (e) => toast.error("Couldn't rename the label", { description: e.message });
    const was = label;
    rename.mutate(
      { key: rowKey, label: name },
      {
        onSuccess: () =>
          record(`Renamed "${was}" to "${name}"`, { undo: () => rename.mutateAsync({ key: rowKey, label: was }).catch(fail), redo: () => rename.mutateAsync({ key: rowKey, label: name }).catch(fail) }, { title: `Renamed to "${name}"`, description: 'In every week' }),
        onError: fail,
      },
    );
  };
  if (editing)
    return (
      <input
        autoFocus
        value={text}
        maxLength={80}
        aria-label="Label name"
        onChange={(e) => setText(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          else if (e.key === 'Escape') (setText(label), setEditing(false));
        }}
        className={cx('h-6 min-w-0 flex-1 rounded-md border border-accent-text/60 bg-raised px-1.5 text-ink outline-none', className)}
      />
    );
  // While the rename saves, show the new name.
  const shown = rename.isPending ? rename.variables?.label : label;
  return (
    <span className="group/label flex min-w-0 flex-1 items-center gap-1" onDoubleClick={start}>
      <Truncate className={cx('min-w-0', className)}>{shown}</Truncate>
      <Tip content="Rename">
        <button
          type="button"
          aria-label={`Rename ${label}`}
          onClick={start}
          className="flex size-5 shrink-0 items-center justify-center rounded text-ink-3 opacity-0 group-hover/label:opacity-100 hover:text-ink focus-visible:opacity-100"
        >
          <Pencil size={11} />
        </button>
      </Tip>
    </span>
  );
}

const RANK = { doing: 0, todo: 1, done: 2, removed: 3 };
// Recent labels the picker lists before you type.
const LABELS_SHOWN = 8;

/**
 * The row you just added flashes once it shows up, and scrolls into view, so it stands out among the suggested rows.
 * Returns the key that is flashing and a setter to call with the added row's key.
 */
export function useRowFlash(keys) {
  const [flash, setFlash] = useState(null);
  const shown = !!flash && keys.includes(flash);
  useEffect(() => {
    if (!shown) return;
    document.querySelector(`[data-row-key="${CSS.escape(flash)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    const t = setTimeout(() => setFlash(null), 2400);
    return () => clearTimeout(t);
  }, [shown, flash]);
  return [shown ? flash : null, setFlash];
}

/**
 * Picker for adding a row to the week: suggestions first (`suggestions`: [{ id, item, why: [{ short }] }], plus anything
 * pinned to Now or Next whose key isn't in `dismissed`, each with an x that calls `onDismiss`), then your sprint items (pinned, then in progress, then to do), labels you've used (any
 * you've made a row for, until you stop suggesting one), the rest of the sprint, and project-wide matches once you
 * type. Rows already on the week are left out.
 */
export function AddRow({ candidates, onAdd, trigger, existingKeys = [], lookupItem, suggestions = [], dismissed = [], onDismiss }) {
  const { me, team, types, focusLane } = useApp();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [showRest, setShowRest] = useState(false);
  const allLabels = useLabels().data || [];
  const hideLabel = useHideLabel();
  const q = useDebounced(search.trim(), 250);
  const remote = useFind(open && q.length >= 3 && !/^#?\d+$/.test(q) ? q : '', team);
  const label = search.trim();
  const idMatch = label.match(/^#?(\d{3,7})$/);
  const taken = new Set(existingKeys);
  const pick = (row) => {
    onAdd(row);
    setOpen(false);
    setSearch('');
  };
  const given = suggestions.filter((s) => s.item && !taken.has(itemKey(s.id)));
  const givenIds = new Set(given.map((s) => s.id));
  // Now, then Next: wherever they are, in this sprint or not, and whoever they're assigned to. A dismissed one drops to
  // its usual group.
  const byId = new Map(candidates.map((i) => [i.id, i]));
  const dismissedKeys = new Set(dismissed);
  const pinnedLeft = [...(focusLane || [])]
    .filter(([id]) => !givenIds.has(id) && !taken.has(itemKey(id)) && !dismissedKeys.has(itemKey(id)))
    .sort(([, a], [, b]) => (a === 'now' ? 0 : 1) - (b === 'now' ? 0 : 1))
    .map(([id, lane]) => ({ id, item: byId.get(id) || lookupItem?.(id) || { id, title: `#${id}` }, why: [{ short: lane === 'now' ? 'pinned to Now' : 'pinned to Next' }] }));
  const suggested = [...given, ...pinnedLeft];
  const pinnedIds = new Set(suggested.map((s) => s.id));
  const fresh = candidates.filter((i) => !taken.has(itemKey(i.id)) && !pinnedIds.has(i.id));
  const lanePos = (id) => (focusLane?.get(id) === 'now' ? 0 : focusLane?.get(id) === 'next' ? 1 : 2);
  const mine = fresh
    .filter((i) => isMine(me, i.assignedTo))
    .sort((a, b) => lanePos(a.id) - lanePos(b.id) || RANK[stateInfo(types, a).category] - RANK[stateInfo(types, b).category] || a.id - b.id);
  const rest = fresh.filter((i) => !isMine(me, i.assignedTo));
  const sprintIds = new Set(candidates.map((i) => i.id));
  const outside = (remote.data?.matches || []).filter((m) => !sprintIds.has(m.id) && !pinnedIds.has(m.id) && !taken.has(itemKey(m.id))).slice(0, 10);
  const searching = label.length > 0;
  // The most recent few until you type, then any of them.
  const labels = allLabels.filter((l) => !l.hidden && !taken.has(l.key)).slice(0, searching ? undefined : LABELS_SHOWN);
  // Typing a label you've used (any case, or its name since a rename, hidden or not) adds that row again rather than a new one.
  const knownLabel = new Map(allLabels.map((l) => [l.label.trim().toLowerCase(), l.key]));
  const typedKey = knownLabel.get(label.toLowerCase());

  const itemRow = (i, prefix) => (
    <Command.Item
      key={i.id}
      value={`${prefix}-${i.id}`}
      keywords={[String(i.id), i.title]}
      onSelect={() => pick({ key: itemKey(i.id), meta: { kind: 'item', id: i.id, title: i.title, type: i.type } })}
      className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px]"
    >
      <TypeIcon type={i.type} size={10} />
      <span className="wi-id w-14 shrink-0 font-mono text-[11.5px] text-ink-2">{i.id}</span>
      <Truncate className="min-w-0 flex-1">{i.title}</Truncate>
      {focusLane?.get(i.id) && <Pin size={11} className="shrink-0 -rotate-45 text-accent-text" />}
      {i.state && <span className="shrink-0 text-[11.5px] text-ink-3">{i.state}</span>}
    </Command.Item>
  );

  return (
    <Popover.Root open={open} onOpenChange={(o) => (setOpen(o), o || (setSearch(''), setShowRest(false)))}>
      <Popover.Trigger asChild>
        {trigger || (
          <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12.5px] text-ink-3 hover:bg-hover hover:text-ink">
            <Plus size={14} /> Add item or label
          </button>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={4} className="z-[80] w-[460px] overflow-hidden rounded-xl border border-line-strong bg-raised shadow-2xl shadow-black/25 data-[state=open]:animate-rise">
          <Command loop filter={(value, s, keywords) => (value.startsWith('other-') ? 1 : defaultFilter(value, s, keywords))}>
            <Command.Input
              autoFocus
              value={search}
              onValueChange={setSearch}
              placeholder="Search your work, type #id, or a label like Meetings"
              className="h-11 w-full border-b border-line bg-transparent px-3 text-[13px] text-ink outline-none placeholder:text-ink-3"
            />
            <Command.List className="max-h-[360px] overflow-y-auto p-1.5">
              <Command.Empty className="px-3 py-4 text-center text-[12.5px] text-ink-3">{remote.isFetching ? 'Searching...' : 'Nothing found.'}</Command.Empty>
              {/* cmdk moves ungrouped items below the groups when it re-sorts, so these sit in a group to stay on top. */}
              {label && (
                <Command.Group>
                  {label && !idMatch && (
                    <Command.Item value={`label-new-${label}`} keywords={[label]} onSelect={() => pick(typedKey ? { key: typedKey } : { key: labelKey(label), meta: { kind: 'label', label } })} className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px]">
                      <Tag size={14} className="text-ink-3" /> Add label <span className="font-medium">"{label}"</span>
                    </Command.Item>
                  )}
                  {idMatch && (
                    <Command.Item value={`id-${idMatch[1]}`} keywords={[label]} onSelect={() => pick({ key: itemKey(Number(idMatch[1])), meta: { kind: 'item', id: Number(idMatch[1]) } })} className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px]">
                      <Plus size={14} className="text-ink-3" /> Add work item <span className="wi-id font-mono">#{idMatch[1]}</span>
                    </Command.Item>
                  )}
                </Command.Group>
              )}
              {suggested.length > 0 && (
                <Command.Group heading="Suggested">
                  {suggested.map(({ id, item: i, why }) => (
                    <Command.Item
                      key={id}
                      value={`suggested-${id}`}
                      keywords={[String(id), i.title]}
                      onSelect={() => pick({ key: itemKey(id), meta: { kind: 'item', id, title: i.title, type: i.type } })}
                      className="group/sug flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px]"
                    >
                      <TypeIcon type={i.type} size={10} />
                      <span className="wi-id w-14 shrink-0 font-mono text-[11.5px] text-ink-2">{id}</span>
                      <Truncate className="min-w-0 flex-1">{i.title}</Truncate>
                      <span className="shrink-0 text-[11.5px] text-ink-3">{[...new Set(why.map((w) => w.short))].join(' · ')}</span>
                      {onDismiss && (
                        <IconButton
                          label="Not this week"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            onDismiss({ id, item: i });
                          }}
                          className="-my-1 -mr-1.5 size-6 rounded-md opacity-0 group-hover/sug:opacity-100 group-data-[selected=true]/sug:opacity-100 focus-visible:opacity-100"
                        >
                          <X size={13} />
                        </IconButton>
                      )}
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {mine.length > 0 && <Command.Group heading="Yours in this sprint">{mine.map((i) => itemRow(i, 'mine'))}</Command.Group>}
              {labels.length > 0 && (
                <Command.Group heading="Labels you've used">
                  {labels.map((l) => (
                    <Command.Item
                      key={l.key}
                      value={`label-${l.key}`}
                      keywords={[l.label]}
                      onSelect={() => pick({ key: l.key, meta: { kind: 'label', label: l.label } })}
                      className="group/label flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px]"
                    >
                      <Tag size={13} className="shrink-0 text-ink-3" />
                      <Truncate className="min-w-0 flex-1">{l.label}</Truncate>
                      <IconButton
                        label="Stop suggesting"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          hideLabel(l);
                        }}
                        className="-my-1 -mr-1.5 size-6 rounded-md opacity-0 group-hover/label:opacity-100 group-data-[selected=true]/label:opacity-100 focus-visible:opacity-100"
                      >
                        <X size={13} />
                      </IconButton>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {rest.length > 0 &&
                (showRest || searching ? (
                  <Command.Group heading="Rest of the sprint">{rest.map((i) => itemRow(i, 'rest'))}</Command.Group>
                ) : (
                  <Command.Item value="show-rest" onSelect={() => setShowRest(true)} className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[12.5px] text-ink-3">
                    <ChevronRight size={13} /> Show {rest.length} more from the rest of the sprint
                  </Command.Item>
                ))}
              {outside.length > 0 && <Command.Group heading="Outside this sprint">{outside.map((i) => itemRow(i, 'other'))}</Command.Group>}
            </Command.List>
          </Command>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Summary({ rows, iterations, week, loading }) {
  const [groupBy, setGroupBy] = useState(() => load('summaryGroup', 'item'));
  const [copied, setCopied] = useState(false);
  const sprint = sprintForWeek(iterations, week);
  const text = useMemo(() => buildSummary(rows, { groupBy, sprintName: sprint?.name }), [rows, groupBy, sprint?.name]);
  const hasLines = text.split('\n').length > (sprint ? 1 : 0);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
      toast.success('Weekly summary copied');
    } catch {
      toast.error('Clipboard unavailable');
    }
  };
  return (
    <div className="rounded-xl border border-line bg-raised/60">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <SectionLabel>Summary</SectionLabel>
        <div className="ml-auto inline-flex rounded-md border border-line bg-sunken p-0.5" role="radiogroup" aria-label="Group by">
          {[
            ['item', 'Item'],
            ['feature', 'Feature'],
          ].map(([v, l]) => (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={groupBy === v}
              onClick={() => {
                setGroupBy(v);
                save('summaryGroup', v);
              }}
              className={cx('h-6 rounded px-2 text-[11.5px] font-medium', groupBy === v ? 'bg-raised text-ink shadow-sm' : 'text-ink-3 hover:text-ink')}
            >
              {l}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={copy}
          disabled={!hasLines}
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line-strong bg-raised px-2.5 text-[12px] font-medium text-ink transition-colors hover:border-ink-3 disabled:opacity-40"
        >
          {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="max-h-[220px] overflow-auto px-3.5 py-3 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap text-ink">
        {loading ? null : hasLines ? text : <span className="text-ink-3">Log some hours and the summary writes itself.</span>}
      </pre>
    </div>
  );
}

export function PastWeeks({ current, onPick, vertical, limit, lookupItem }) {
  const all = useWeeks().data || [];
  const [more, setMore] = useState(false);
  // Weeks whose item list is expanded past the first few.
  const [open, setOpen] = useState(() => new Set());
  const toggle = (week) => setOpen((s) => (s.has(week) ? s.delete(week) : s.add(week), new Set(s)));
  const weeks = limit && !more ? all.slice(0, limit) : all;
  const thisWeek = weekOf();
  const max = Math.max(1, ...all.map((w) => w.total));
  if (!weeks.length) return null;
  const shown = vertical ? 5 : 2;
  return (
    <div>
      <SectionLabel className="mb-2">History</SectionLabel>
      <div className={cx(vertical ? 'space-y-1.5' : 'flex gap-2 overflow-x-auto pb-1')}>
        {weeks.map((w) => (
          // The heading opens its week; the work items in it are links of their own (open, right-click, drag).
          <div
            key={w.week}
            className={cx(
              'shrink-0 rounded-xl border px-3 py-2 text-left transition-colors',
              vertical ? 'block w-full' : 'w-[200px]',
              w.week === current ? 'border-accent-text/60 bg-accent-soft/40' : 'border-line bg-raised/60 has-[.week-head:hover]:border-line-strong',
            )}
          >
            <button type="button" onClick={() => onPick(w.week)} className="week-head group/head block w-full text-left">
              <span className="flex items-baseline gap-2">
                <span className="text-[12.5px] font-medium text-ink underline-offset-2 group-hover/head:underline">{w.week === thisWeek ? 'This week' : w.week === addWeeks(thisWeek, -1) ? 'Last week' : weekLabel(w.week)}</span>
                <span className="ml-auto font-mono text-[12px] text-ink-2">{fmtHours(w.total)}h</span>
              </span>
              <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-line">
                <span className="block h-full rounded-full bg-ink-3" style={{ width: `${(w.total / max) * 100}%` }} />
              </span>
            </button>
            <div className="mt-1.5 space-y-0.5">
              {w.items.slice(0, open.has(w.week) ? undefined : shown).map((i) => (
                <div key={i.key} className="flex items-baseline gap-1.5 text-[11.5px] text-ink-3">
                  {i.id ? (
                    <ItemLink item={lookupItem?.(i.id) || { id: i.id, title: i.title, type: i.type }} icon={false} className="min-w-0 flex-1">
                      {i.title}
                    </ItemLink>
                  ) : (
                    <Truncate className="min-w-0 flex-1">{i.title}</Truncate>
                  )}
                  <span className="shrink-0 font-mono">{fmtHours(i.hours)}</span>
                </div>
              ))}
              {w.items.length > shown && (
                <button type="button" onClick={() => toggle(w.week)} className="text-[11px] text-ink-3 hover:text-ink">
                  {open.has(w.week) ? 'Show fewer' : `+${w.items.length - shown} more`}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      {limit && all.length > limit && (
        <button type="button" onClick={() => setMore((m) => !m)} className="mt-2 text-[12px] text-ink-3 hover:text-ink">
          {more ? 'Show fewer weeks' : plural(all.length - limit, 'older week')}
        </button>
      )}
    </div>
  );
}

/**
 * The weekly timesheet: grid, summary and history. `layout` is 'panel' (inside the sprint panel)
 * or 'full' (full screen, summary and history beside the grid).
 */
export function WeekView({ layout, onToggleFull, onOpen, pinnedIds, lookupItem, sprintItems, iterations }) {
  const [week, setWeek] = useState(weekOf());
  const q = useWeek(week);
  const setCell = useSetCell();
  const addRow = useAddRow();
  const removeRow = useRemoveRow();
  const restoreRow = useRestoreRow();
  const { undo: removeEmpty } = useCopyRows();
  const dismiss = useDismissSuggestion();
  const [flashKey, flashRow] = useRowFlash((q.data?.rows || []).map((r) => r.key));
  const [weekend, setWeekend] = useState(() => load('showWeekend', false));
  const [mode, setMode] = useState(() => load('weekMode', 'grid'));
  const rows = q.data?.rows || [];
  const isThisWeek = week === weekOf();
  const todaySlot = isThisWeek ? slotOf() : null;
  const hasWeekendHours = rows.some((r) => r.hours.sat || r.hours.sun);
  const slots = [...WEEKDAYS, ...(weekend || hasWeekendHours ? ['sat', 'sun'] : []), 'any'];
  const total = rows.reduce((a, r) => a + r.total, 0);

  const dayTotal = (s) => rows.reduce((a, r) => a + (r.hours[s] || 0), 0);
  const empty = !!q.data && !rows.length;
  const addRowProps = {
    candidates: sprintItems,
    lookupItem,
    existingKeys: rows.map((r) => r.key),
    dismissed: q.data?.dismissed,
    onDismiss: ({ id, item }) => dismiss({ week, key: itemKey(id), name: item.title }),
    onAdd: (row) => (flashRow(row.key), addRowUndoable(addRow, removeEmpty, { week, row })),
  };

  const commit = (row, slot, hours, opts) => setCellUndoable(setCell, { week, row, slot, hours }, opts);
  const reorder = useReorderRows();
  const rowKeys = rows.map((r) => r.key);
  const rowDrag = useRowDrag(rowKeys, (keys) => reorderUndoable(reorder, { week, before: rowKeys, after: keys }));

  const full = layout === 'full';
  const grid = (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] border-separate border-spacing-0">
        <thead>
          <tr className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-3">
            <th className="paper sticky left-0 bg-panel py-2 pr-2 pl-4 text-left font-semibold">Item</th>
            {slots.map((s) => (
              <th key={s} className={cx('w-[58px] py-2 text-center font-semibold', s === todaySlot && 'text-accent-text')}>
                {s === 'any' ? (
                  <Tip content="Hours for the week, not tied to a day">
                    <span>Week</span>
                  </Tip>
                ) : (
                  <span>
                    {DAY_LABELS[s]} <span className="font-mono tracking-normal opacity-70">{dayDate(week, s).getDate()}</span>
                  </span>
                )}
              </th>
            ))}
            <th className="w-[64px] py-2 pr-3 text-right font-semibold">Total</th>
            <th className="w-[104px]" />
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => {
            const m = r.meta || {};
            const isLabel = r.key.startsWith('label:');
            const id = m.id || (isLabel ? null : Number(r.key.slice(3)));
            const live = id ? lookupItem(id) : null;
            const type = m.type || live?.type;
            const title = live?.title || rowTitle(r);
            return (
              <ItemContextMenu key={r.key} item={id ? live || { id, title, type } : null}>
              <tr data-row-key={r.key} {...rowDrag.row(r.key)} className={cx('group', r.key === flashKey && 'row-flash', rowDrag.rowClass(r.key, { cells: true }))}>
                <td className="paper sticky left-0 max-w-[340px] border-t border-line bg-panel py-1 pr-2 pl-4">
                  <RowGrip {...rowDrag.grip(r.key)} className="absolute inset-y-0 left-0 w-4 justify-center" />
                  <div className="flex min-w-0 items-center gap-2">
                    {isLabel ? <Tag size={13} className="ml-1 shrink-0 text-ink-3" /> : <TypeIcon type={type} size={10} />}
                    {id && <span className="shrink-0 font-mono text-[11px] text-ink-2">{id}</span>}
                    {isLabel ? (
                      <LabelName rowKey={r.key} label={title} className="text-[13px] text-ink" />
                    ) : (
                      <Truncate
                        as="button"
                        type="button"
                        {...opensItem(id)}
                        onClick={() => id && onOpen(id)}
                        className={cx('min-w-0 text-left text-[13px] text-ink', id && 'hover:underline')}
                      >
                        {title}
                      </Truncate>
                    )}
                    {pinnedIds.includes(id) && <Pin size={11} className="shrink-0 -rotate-45 text-ink-3" />}
                  </div>
                </td>
                {slots.map((s, ci) => (
                  <Cell key={s} value={r.hours[s]} row={ri} col={ci} today={s === todaySlot} onCommit={(h, o) => commit(r, s, h, o)} />
                ))}
                <td className="border-t border-line py-1 pr-3 text-right font-mono text-[13px] font-semibold tabular-nums text-ink">{r.total ? fmtHours(r.total) : ''}</td>
                <td className="border-t border-line py-1">
                  <div className="flex items-center justify-end gap-0.5">
                    {isThisWeek && <TimerButton rowKey={r.key} meta={r.meta} compact />}
                    <IconButton
                      label="Remove row from this week"
                      className="size-7 opacity-0 group-hover:opacity-100"
                      onClick={() =>
                        r.total === 0 || window.confirm(`Remove ${fmtHours(r.total)}h logged on "${title}" this week?`)
                          ? removeRowUndoable(removeRow, restoreRow, { week, row: r })
                          : null
                      }
                    >
                      <Trash2 size={13} />
                    </IconButton>
                  </div>
                </td>
              </tr>
              </ItemContextMenu>
            );
          })}
          {!q.data && q.isError && (
            <tr>
              <td colSpan={slots.length + 3} className="border-t border-line">
                <Empty title="Couldn't load the timesheet">{q.error.message}</Empty>
              </td>
            </tr>
          )}
          {!q.data && !q.isError && (
            <tr>
              <td colSpan={slots.length + 3} className="space-y-2 border-t border-line py-3">
                {[0, 1, 2].map((k) => (
                  <Skeleton key={k} className="h-6 w-full" />
                ))}
              </td>
            </tr>
          )}
          {empty && (
            <>
              {/* An empty week keeps the grid's shape: a blank row whose day boxes are where the hours will go. */}
              <tr>
                <td className="paper sticky left-0 max-w-[340px] border-t border-line bg-panel py-1 pr-2 pl-4">
                  <AddRow
                    {...addRowProps}
                    trigger={
                      <button type="button" className="flex h-8 w-full min-w-0 items-center gap-1.5 rounded-md border border-dashed border-line-strong px-2 text-[12.5px] text-ink-3 transition-colors hover:border-ink-3 hover:text-ink">
                        <Plus size={13} className="shrink-0" />
                        <Truncate>Add an item or label to log time</Truncate>
                      </button>
                    }
                  />
                </td>
                {slots.map((s) => (
                  <td key={s} className={cx('border-t border-line p-0.5', s === todaySlot && 'bg-accent-soft/40')}>
                    <span className={cx('block h-8 rounded-md border border-dashed', s === todaySlot ? 'border-accent-text/30' : 'border-line')} />
                  </td>
                ))}
                <td className="border-t border-line py-1 pr-3 text-right font-mono text-[13px] text-ink-3">–</td>
                <td className="border-t border-line" />
              </tr>
              <tr>
                <td colSpan={slots.length + 3} className="p-0">
                  <CopyLastWeek week={week} inline className="border-t border-line py-2 pl-[25px]" />
                </td>
              </tr>
            </>
          )}
        </tbody>
        <tfoot>
          <tr>
            <td className="paper sticky left-0 border-t border-line-strong bg-panel py-2 pr-2 pl-4 text-[10.5px] font-semibold tracking-[0.12em] text-ink-3 uppercase">Total</td>
            {slots.map((s) => (
              <td key={s} className={cx('border-t border-line-strong py-2 text-center font-mono text-[12px] tabular-nums text-ink-3', s === todaySlot && 'text-accent-text')}>
                {dayTotal(s) ? fmtHours(dayTotal(s)) : ''}
              </td>
            ))}
            <td className="border-t border-line-strong py-2 pr-3 text-right font-mono text-[13px] font-semibold tabular-nums text-ink">{fmtHours(total)}</td>
            <td className="border-t border-line-strong" />
          </tr>
        </tfoot>
      </table>
      {!empty && (
        <div className="mt-1 pl-3">
          <AddRow {...addRowProps} />
        </div>
      )}
    </div>
  );

  const header = (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex items-center">
        <IconButton label="Previous week" onClick={() => setWeek(addWeeks(week, -1))}>
          <ChevronLeft size={16} />
        </IconButton>
        <IconButton label="Next week" onClick={() => setWeek(addWeeks(week, 1))}>
          <ChevronRight size={16} />
        </IconButton>
      </div>
      <div>
        <div className="font-display text-[22px] leading-tight font-medium">{isThisWeek ? 'This week' : weekLabel(week, { year: true })}</div>
        <div className="text-[12px] text-ink-3">{isThisWeek ? weekLabel(week, { year: true }) : relativeWeeks(week)}</div>
      </div>
      {!isThisWeek && (
        <button type="button" onClick={() => setWeek(weekOf())} className="ml-2 h-7 rounded-md border border-line px-2.5 text-[12px] text-ink-2 hover:border-line-strong hover:text-ink">
          Back to this week
        </button>
      )}
      <div className="ml-auto flex items-center gap-3">
        <div role="radiogroup" aria-label="Show" className="inline-flex rounded-lg border border-line bg-sunken p-0.5">
          {[
            ['grid', 'Grid'],
            ['log', 'Log'],
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={mode === id}
              onClick={() => (setMode(id), save('weekMode', id))}
              className={cx('h-7 rounded-md px-3 text-[12.5px] font-medium transition-colors', mode === id ? 'bg-raised text-ink shadow-sm' : 'text-ink-3 hover:text-ink')}
            >
              {label}
            </button>
          ))}
        </div>
        <label className={cx('flex cursor-pointer items-center gap-1.5 text-[12px] text-ink-3 hover:text-ink', mode === 'log' && 'hidden')}>
          <input
            type="checkbox"
            checked={weekend}
            onChange={(e) => {
              setWeekend(e.target.checked);
              save('showWeekend', e.target.checked);
            }}
            className="accent-[var(--accent)]"
          />
          Weekend
        </label>
        <div className="text-right">
          {q.data ? (
            <div className="font-display text-[26px] leading-none font-medium tabular-nums">{fmtHours(total)}h</div>
          ) : q.isError ? (
            <div className="font-display text-[26px] leading-none font-medium text-ink-3">-</div>
          ) : (
            <Skeleton className="ml-auto h-[26px] w-14" />
          )}
          <div className="text-[11px] text-ink-3">logged</div>
        </div>
        <IconButton label={full ? 'Exit full screen' : 'Full screen'} onClick={onToggleFull}>
          {full ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </IconButton>
      </div>
    </div>
  );

  if (full) {
    return (
      <div className="flex h-full min-h-0 flex-col gap-4">
        {header}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
          <div className="min-h-0 overflow-y-auto">
            {mode === 'log' && <CopyLastWeek week={week} className="mb-4" />}
            {mode === 'log' ? <EntryLog week={week} lookupItem={lookupItem} candidates={sprintItems} /> : grid}
          </div>
          <div className="min-h-0 space-y-5 overflow-y-auto">
            <Summary rows={rows} iterations={iterations} week={week} loading={!q.data} />
            <PastWeeks current={week} onPick={setWeek} vertical lookupItem={lookupItem} />
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-6 pt-4 pb-6">
      {header}
      {mode === 'log' && <CopyLastWeek week={week} />}
      {mode === 'log' ? <EntryLog week={week} lookupItem={lookupItem} candidates={sprintItems} /> : grid}
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_280px]">
        <Summary rows={rows} iterations={iterations} week={week} loading={!q.data} />
        <PastWeeks current={week} onPick={setWeek} vertical limit={4} lookupItem={lookupItem} />
      </div>
    </div>
  );
}
