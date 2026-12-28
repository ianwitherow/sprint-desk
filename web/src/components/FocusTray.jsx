import { useState } from 'react';
import { ArrowUpToLine, CircleSlash, Crosshair, Hourglass, X } from 'lucide-react';
import { fmtHM, fmtHours, itemKey } from '../lib/time.js';
import { cx } from '../lib/util.js';
import { opensItem } from '../lib/newTab.js';
import { IconButton, Skeleton, Tip, Truncate, TypeIcon, useApp } from './ui.jsx';
import { ItemContextMenu } from './ItemContextMenu.jsx';
import { TimerButton } from './Time.jsx';
import { AddToDesk } from './AddToDesk.jsx';
import { dragItem, isItemDrag, readDrag } from '../lib/drag.js';

export { DRAG_TYPE, dragItem, isDragFrom, isItemDrag, readDrag } from '../lib/drag.js';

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

/** Marks Desk items that are not in the sprint being viewed. */
function OffSprint({ item }) {
  return (
    <Tip content={`Not in this sprint · ${(item.iterationPath || '').split('\\').pop()}`}>
      <CircleSlash size={12} className="shrink-0 text-ink-3" />
    </Tip>
  );
}

/** A pinned item as a chip in the Now or Next lane. */
function NextChip({ entry, item, onOpen, onPin, onUnpin, dropLine, lane = 'next', primary = false }) {
  const { sprintIds } = useApp();
  return (
    <ItemContextMenu item={item}>
    <div data-focus-id={entry.id} className="relative">
      {dropLine && <span className="absolute inset-y-1 -left-1 w-0.5 rounded-full bg-accent" />}
      <div
        draggable
        onDragStart={(e) => dragItem(e, entry.id, lane)}
        {...opensItem(entry.id)}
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
            <IconButton label="Pin to Now" className="size-5 opacity-0 group-hover:opacity-100" onClick={() => onPin(entry.id, 'now')}>
              <ArrowUpToLine size={11} />
            </IconButton>
          )}
          <IconButton label={`Unpin from ${lane === 'now' ? 'Now' : 'Next'}`} className="size-5 opacity-0 group-hover:opacity-100" onClick={() => onUnpin(entry.id)}>
            <X size={12} />
          </IconButton>
        </span>
      </div>
    </div>
    </ItemContextMenu>
  );
}

/** loading: the Desk hasn't come back yet, so empty lanes would be wrong; error: loading it failed. */
export function FocusTray({ focus, loading, error, lookupItem, weekTotal, onOpen, onPin, onUnpin, sprintItems }) {
  const now = useDropZone('now', onPin);
  const next = useDropZone('next', onPin);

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

  // Now and Next as chips beside their labels. Each lane wraps as a unit, so a label never sits on one line with its
  // chips on the next.
  const lane = (key, zone, icon, label) => (
    <div className="flex min-w-0 max-w-full items-center gap-2">
      <span className="flex shrink-0 items-center gap-1.5 text-[10.5px] font-semibold tracking-[0.12em] text-ink-3 uppercase">
        {icon} {label}
      </span>
      <div
        {...zone.handlers}
        className={cx('flex min-h-8 min-w-0 flex-wrap items-center gap-1.5 rounded-full border border-dashed px-1 transition-colors', zone.over ? 'border-accent-text bg-accent-soft/40' : 'border-transparent')}
      >
        {focus[key].length ? (
          chips(key, zone)
        ) : error && loading ? (
          <Tip content={error.message}>
            <span className="px-1 text-[12px] text-danger">Couldn't load</span>
          </Tip>
        ) : loading ? <Skeleton className="h-6 w-28 rounded-full" /> : <span className="px-1 text-[12px] text-ink-3">Drop here</span>}
      </div>
    </div>
  );
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5">
      {lane('now', now, <Crosshair size={12} />, 'Now')}
      {lane('next', next, <Hourglass size={11} />, 'Next')}
      <AddToDesk sprintItems={sprintItems} pinnedIds={[...focus.now, ...focus.next].map((e) => e.id)} onPin={onPin} label="Pin an item" />
      {weekTotal ? <span className="ml-auto text-[12px] text-ink-3">{fmtHM(weekTotal)} logged this week</span> : null}
    </div>
  );
}
