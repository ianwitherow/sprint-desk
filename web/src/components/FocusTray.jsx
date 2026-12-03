import { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowDownToLine, ArrowUpToLine, ChevronDown, ChevronRight, CircleSlash, Crosshair, ExternalLink, GitBranch, Hourglass, Paperclip, Timer, X } from 'lucide-react';
import { useWorkItem } from '../lib/api.js';
import { fmtHours, itemKey } from '../lib/time.js';
import { cx, load, save } from '../lib/util.js';
import { isMine, stateInfo } from '../lib/workitems.js';
import { Avatar, IconButton, ItemLink, Tip, Truncate, TypeIcon, useApp } from './ui.jsx';
import { ItemContextMenu } from './ItemContextMenu.jsx';
import { StateMenu } from './StateMenu.jsx';
import { LogHours, TimerButton } from './Time.jsx';
import { SessionBadge } from './Sessions.jsx';
import { AddToDesk } from './AddToDesk.jsx';

export const DRAG_TYPE = 'application/x-sprint-desk-item';

/** Starts a drag of a work item. `from` is 'tree', 'now' or 'next'. */
/** `ids` (optional) is every item travelling together when several checked rows are dragged; `id` is the row grabbed. */
export function dragItem(e, id, from, ids) {
  e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ id, from, ...(ids?.length > 1 ? { ids } : {}) }));
  // Drop targets can only read type names during dragover, so the source travels in one too.
  e.dataTransfer.setData(`${DRAG_TYPE}-from-${from}`, '');
  e.dataTransfer.effectAllowed = 'move';
}
export const isItemDrag = (e) => e.dataTransfer.types.includes(DRAG_TYPE);
export const isDragFrom = (e, from) => e.dataTransfer.types.includes(`${DRAG_TYPE}-from-${from}`);
export function readDrag(e) {
  try {
    return JSON.parse(e.dataTransfer.getData(DRAG_TYPE));
  } catch {
    return null;
  }
}

function sinceLabel(iso) {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return `since ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  if ((now - d) / 86400000 < 6) return `since ${d.toLocaleDateString(undefined, { weekday: 'short' })}`;
  return `since ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
}

const ORDER = { doing: 0, todo: 1, done: 2 };

/** Drop target that reports which pinned item the pointer is over, so drops can insert before it. */
function useDropZone(lane, onPin) {
  const [over, setOver] = useState(false);
  const [before, setBefore] = useState(null);
  const handlers = {
    onDragOver: (e) => {
      if (!isItemDrag(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setOver(true);
      const el = e.target.closest?.('[data-focus-id]');
      setBefore(el ? Number(el.dataset.focusId) : null);
    },
    onDragLeave: (e) => {
      if (e.currentTarget.contains(e.relatedTarget)) return;
      setOver(false);
      setBefore(null);
    },
    onDrop: (e) => {
      e.preventDefault();
      const d = readDrag(e);
      const b = before;
      setOver(false);
      setBefore(null);
      if (d) onPin(d.id, lane, b);
    },
  };
  return { over, before, handlers };
}

function NowRow({ entry, item, parent, parentTitle, expanded, onExpand, selected, dropLine, weekTotals, onOpen, onPin, onUnpin, onCopyBranch }) {
  const { types, me, sessionsIdx, sprintIds } = useApp();
  const offSprint = item && !sprintIds?.has(item.id);
  const children = (useWorkItem(entry.id).data?.children || []).filter((c) => stateInfo(types, c).category !== 'removed');
  const cat = (c) => stateInfo(types, c).category;
  const done = children.filter((c) => cat(c) === 'done').length;
  const doing = children.filter((c) => cat(c) === 'doing').length;
  const sorted = [...children].sort((a, b) => ORDER[cat(a)] - ORDER[cat(b)] || isMine(me, b.assignedTo) - isMine(me, a.assignedTo) || a.id - b.id);

  // Hours on a pinned parent count everything logged to it or any child this week.
  const familyKeys = [itemKey(entry.id), ...children.map((c) => itemKey(c.id))];
  const hours = familyKeys.reduce((a, k) => a + (weekTotals.get(k) || 0), 0);
  const targets = item
    ? [
        { key: itemKey(item.id), label: `${item.title} (#${item.id})`, title: item.title, meta: { kind: 'item', id: item.id, title: item.title, type: item.type } },
        ...sorted
          .filter((c) => cat(c) !== 'done')
          .map((c) => ({ key: itemKey(c.id), label: `  ${c.title} (#${c.id})`, title: c.title, meta: { kind: 'item', id: c.id, title: c.title, type: c.type } })),
      ]
    : [];

  return (
    <ItemContextMenu item={item}>
    <div data-focus-id={entry.id} className="relative">
      {dropLine && <span className="absolute -top-px right-2 left-2 z-[1] h-0.5 rounded-full bg-accent" />}
      <div
        draggable
        onDragStart={(e) => dragItem(e, entry.id, 'now')}
        onClick={(e) => !e.target.closest('a,button,input,select') && onExpand()}
        className={cx(
          'group grid cursor-pointer grid-cols-[3px_minmax(0,1fr)_auto] items-center gap-x-3 rounded-lg pr-1.5 transition-colors',
          expanded ? 'bg-raised' : 'hover:bg-raised/70',
          selected && !expanded && 'bg-select',
        )}
      >
        <span className="h-6 rounded-full bg-accent" />
        <div className="flex h-9 min-w-0 items-center gap-2">
          {item ? <TypeIcon type={item.type} size={10} /> : <span className="size-[18px] rounded-md bg-sunken" />}
          <span className="wi-id shrink-0 font-mono text-[11px] text-ink-2">{entry.id}</span>
          <Truncate className="min-w-0 text-[13px] font-medium text-ink">{item?.title || 'Loading...'}</Truncate>
          <SessionBadge entries={sessionsIdx?.get(entry.id)} />
          {offSprint && <OffSprint item={item} />}
          {!expanded && children.length > 0 && (
            <span className="hidden shrink-0 text-[12px] text-ink-3 2xl:inline">
              · {children.length} {children.length === 1 ? 'subitem' : 'subitems'}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {children.length > 0 && (
            <Tip content={`${done} of ${children.length} child items done`}>
              <span className="flex items-center gap-1.5">
                <span className="flex h-1.5 w-10 overflow-hidden rounded-full bg-line">
                  <span className="bg-ok" style={{ width: `${(done / children.length) * 100}%` }} />
                  <span className="bg-info/70" style={{ width: `${(doing / children.length) * 100}%` }} />
                </span>
                <span className="font-mono text-[11px] text-ink-3 tabular-nums">
                  {done}/{children.length}
                </span>
              </span>
            </Tip>
          )}
          {item?.driveLinks?.some((l) => !l.attachments.length) && (
            <Tip content="Has Drive files to attach">
              <Paperclip size={12} className="text-warn" />
            </Tip>
          )}
          {item && (
            <LogHours targets={targets} weekHours={hours}>
              <button
                type="button"
                aria-label="Log hours"
                className={cx(
                  'inline-flex h-6 min-w-[44px] items-center justify-center gap-1 rounded-md px-1.5 font-mono text-[11.5px] tabular-nums transition-colors',
                  hours ? 'bg-sunken text-ink hover:bg-line' : 'text-ink-3 hover:bg-line hover:text-ink',
                )}
              >
                {hours ? `${fmtHours(hours)}h` : <><Timer size={11} /> log</>}
              </button>
            </LogHours>
          )}
          {item && <TimerButton rowKey={itemKey(item.id)} meta={targets[0].meta} compact />}
          {item && <StateMenu item={item} className="w-[118px] text-[12px]" align="end" />}
          <ChevronRight size={14} className={cx('text-ink-3 transition-transform', expanded && 'rotate-90')} />
        </div>
      </div>

      <AnimatePresence initial={false}>
        {expanded && item && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="overflow-hidden"
          >
            <div className="mb-1 ml-[15px] border-l border-accent/50 pt-1 pb-2 pl-4">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-3">
                {parent?.id ? (
                  <span className="flex min-w-0 items-center gap-1.5">
                    in <ItemLink item={parent} className="hover:text-ink" />
                  </span>
                ) : (
                  parentTitle && <Truncate className="">in {parentTitle}</Truncate>
                )}
                <span>{sinceLabel(entry.since)}</span>
                <span className="ml-auto flex items-center gap-0.5">
                  <IconButton label="Open details" className="size-7" onClick={() => onOpen(entry.id)}>
                    <ExternalLink size={13} />
                  </IconButton>
                  <IconButton label="Copy branch name" className="size-7" onClick={() => onCopyBranch(item)}>
                    <GitBranch size={13} />
                  </IconButton>
                  <IconButton label="Move to Next" className="size-7" onClick={() => onPin(entry.id, 'next')}>
                    <ArrowDownToLine size={13} />
                  </IconButton>
                  <IconButton label="Unpin" className="size-7" onClick={() => onUnpin(entry.id)}>
                    <X size={14} />
                  </IconButton>
                </span>
              </div>
              {sorted.length > 0 && (
                <ul className="mt-1 space-y-px">
                  {sorted.map((c) => {
                    const h = weekTotals.get(itemKey(c.id)) || 0;
                    const isDone = cat(c) === 'done';
                    return (
                      <li
                        key={c.id}
                        onClick={(e) => !e.target.closest('a,button') && onOpen(c.id)}
                        className="grid cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-md px-1.5 py-0.5 hover:bg-hover"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <TypeIcon type={c.type} size={9} />
                          <span className="wi-id shrink-0 font-mono text-[10.5px] text-ink-2">{c.id}</span>
                          <Truncate className={cx('min-w-0 text-[12.5px]', isDone ? 'text-ink-3 line-through decoration-line-strong' : 'text-ink')}>{c.title}</Truncate>
                        </span>
                        <span className="flex items-center gap-1.5">
                          <LogHours
                            targets={[{ key: itemKey(c.id), label: c.title, title: c.title, meta: { kind: 'item', id: c.id, title: c.title, type: c.type } }]}
                            weekHours={h}
                          >
                            <button
                              type="button"
                              aria-label={`Log hours on #${c.id}`}
                              className={cx(
                                'inline-flex h-6 min-w-[44px] items-center justify-center gap-1 rounded-md px-1.5 font-mono text-[11px] tabular-nums transition-colors',
                                h ? 'text-ink-2 hover:bg-line hover:text-ink' : 'text-ink-3 hover:bg-line hover:text-ink',
                              )}
                            >
                              {h ? `${fmtHours(h)}h` : <><Timer size={10} /> log</>}
                            </button>
                          </LogHours>
                          {!isDone && <TimerButton rowKey={itemKey(c.id)} meta={{ kind: 'item', id: c.id, title: c.title, type: c.type }} compact />}
                          <StateMenu item={c} className="w-[118px] text-[12px]" align="end" />
                          <Avatar person={c.assignedTo} size={18} />
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
    </ItemContextMenu>
  );
}

/** Marks Desk items that are not in the sprint being viewed. */
function OffSprint({ item }) {
  return (
    <Tip content={`Not in this sprint · ${(item.iterationPath || '').split('\\').pop()}`}>
      <CircleSlash size={12} className="shrink-0 text-ink-3" />
    </Tip>
  );
}

/** A pinned item as a chip: always for Next, and for Now when the tray is compact (lane="now"). */
function NextChip({ entry, item, onOpen, onPin, onUnpin, dropLine, lane = 'next', primary = false }) {
  const { sprintIds } = useApp();
  return (
    <ItemContextMenu item={item}>
    <div data-focus-id={entry.id} className="relative">
      {dropLine && <span className="absolute inset-y-1 -left-1 w-0.5 rounded-full bg-accent" />}
      <div
        draggable
        onDragStart={(e) => dragItem(e, entry.id, lane)}
        onClick={(e) => !e.target.closest('button') && onOpen(entry.id)}
        className={cx(
          'group flex h-7 max-w-[260px] cursor-pointer items-center gap-1.5 rounded-full border bg-raised pr-1 pl-1.5 text-[12px]',
          lane === 'now' ? 'border-accent-text/50 hover:border-accent-text' : 'border-line hover:border-line-strong',
          primary && 'bg-accent-soft font-medium',
        )}
      >
        {item ? <TypeIcon type={item.type} size={9} /> : null}
        <span className="wi-id font-mono text-[10.5px] text-ink-2">{entry.id}</span>
        <Truncate className="min-w-0 text-ink">{item?.title || '...'}</Truncate>
        {item && !sprintIds?.has(item.id) && <OffSprint item={item} />}
        <span className="flex items-center">
          {lane === 'now' && item && <TimerButton rowKey={itemKey(item.id)} meta={{ kind: 'item', id: item.id, title: item.title, type: item.type }} compact />}
          {lane === 'next' && (
            <IconButton label="Move to Now" className="size-5 opacity-0 group-hover:opacity-100" onClick={() => onPin(entry.id, 'now')}>
              <ArrowUpToLine size={11} />
            </IconButton>
          )}
          <IconButton label="Unpin" className="size-5 opacity-0 group-hover:opacity-100" onClick={() => onUnpin(entry.id)}>
            <X size={12} />
          </IconButton>
        </span>
      </div>
    </div>
    </ItemContextMenu>
  );
}

export function FocusTray({ focus, lookupItem, selectedId, weekTotals, weekTotal, onOpen, onPin, onUnpin, onCopyBranch, sprintItems, compact = false }) {
  const [collapsed, setCollapsed] = useState(() => load('trayCollapsed', false));
  const [expandedId, setExpandedId] = useState(null);
  const now = useDropZone('now', onPin);
  const next = useDropZone('next', onPin);
  const toggle = () => {
    setCollapsed(!collapsed);
    save('trayCollapsed', !collapsed);
  };

  const chips = (lane, zone) =>
    focus[lane].map((entry, i) => (
      <NextChip
        key={entry.id}
        lane={lane}
        primary={lane === 'now' && i === 0 && focus.now.length > 1}
        entry={entry}
        item={lookupItem(entry.id).item}
        dropLine={zone.over && zone.before === entry.id}
        onOpen={onOpen}
        onPin={onPin}
        onUnpin={onUnpin}
      />
    ));

  // Compact: Now and Next as chips beside their labels. Each lane wraps as a unit, so a label never sits on one
  // line with its chips on the next.
  if (compact) {
    const lane = (key, zone, icon, label) => (
      <div className="flex min-w-0 max-w-full items-center gap-2">
        <span className="flex shrink-0 items-center gap-1.5 text-[10.5px] font-semibold tracking-[0.12em] text-ink-3 uppercase">
          {icon} {label}
        </span>
        <div
          {...zone.handlers}
          className={cx('flex min-h-8 min-w-0 flex-wrap items-center gap-1.5 rounded-full border border-dashed px-1 transition-colors', zone.over ? 'border-accent-text bg-accent-soft/40' : 'border-transparent')}
        >
          {focus[key].length ? chips(key, zone) : <span className="px-1 text-[12px] text-ink-3">Drop here</span>}
        </div>
      </div>
    );
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5">
        {lane('now', now, <Crosshair size={12} />, 'Now')}
        {lane('next', next, <Hourglass size={11} />, 'Next')}
        <AddToDesk sprintItems={sprintItems} pinnedIds={[...focus.now, ...focus.next].map((e) => e.id)} onPin={onPin} label="Pin an item" />
        {weekTotal ? <span className="ml-auto text-[12px] text-ink-3">{fmtHours(weekTotal)}h logged this week</span> : null}
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center gap-3 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-3">
        <button type="button" onClick={toggle} className="flex items-center gap-2 hover:text-ink">
          <Crosshair size={12} />
          Working on
          <ChevronDown size={13} className={cx('transition-transform', collapsed && '-rotate-90')} />
        </button>
        <span className="font-normal normal-case tracking-normal">
          {focus.now.length} now · {focus.next.length} next{weekTotal ? ` · ${fmtHours(weekTotal)}h logged this week` : ''}
        </span>
        <AddToDesk sprintItems={sprintItems} pinnedIds={[...focus.now, ...focus.next].map((e) => e.id)} onPin={onPin} />
      </div>
      <AnimatePresence initial={false}>
        {!collapsed && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <div
              {...now.handlers}
              className={cx(
                'mt-2 max-h-[300px] overflow-y-auto rounded-xl border border-dashed p-1 transition-colors',
                now.over ? 'border-accent-text bg-accent-soft/40' : focus.now.length ? 'border-transparent bg-sunken/60' : 'border-line-strong',
              )}
            >
              {focus.now.length === 0 ? (
                <div className="px-3 py-2.5 text-center text-[12px] text-ink-3">
                  Drag items here, or select a row and press <kbd>n</kbd>. Pinning a parent covers everything under it.
                </div>
              ) : (
                focus.now.map((entry) => {
                  const { item, parent, parentTitle } = lookupItem(entry.id);
                  return (
                    <NowRow
                      key={entry.id}
                      entry={entry}
                      item={item}
                      parent={parent}
                      parentTitle={parentTitle}
                      expanded={expandedId === entry.id}
                      onExpand={() => setExpandedId(expandedId === entry.id ? null : entry.id)}
                      selected={selectedId === entry.id}
                      dropLine={now.over && now.before === entry.id}
                      weekTotals={weekTotals}
                      onOpen={onOpen}
                      onPin={onPin}
                      onUnpin={onUnpin}
                      onCopyBranch={onCopyBranch}
                    />
                  );
                })
              )}
            </div>
            <div
              {...next.handlers}
              className={cx(
                'mt-1.5 flex min-h-9 flex-wrap items-center gap-1.5 rounded-xl border border-dashed px-2 py-1 transition-colors',
                next.over ? 'border-accent-text bg-accent-soft/40' : 'border-transparent',
              )}
            >
              <span className="mr-1 flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-3">
                <Hourglass size={11} /> Next
              </span>
              {focus.next.length === 0 ? (
                <span className="text-[12px] text-ink-3">
                  Drop here, or <kbd>Shift</kbd>+<kbd>N</kbd>
                </span>
              ) : (
                focus.next.map((entry) => (
                  <NextChip
                    key={entry.id}
                    entry={entry}
                    item={lookupItem(entry.id).item}
                    dropLine={next.over && next.before === entry.id}
                    onOpen={onOpen}
                    onPin={onPin}
                    onUnpin={onUnpin}
                  />
                ))
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
