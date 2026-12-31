import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, Check, ChevronRight, CircleCheck, ChevronsDownUp, ChevronsUpDown, Crosshair, ExternalLink, GitBranch, Hourglass, ListTree, Paperclip, Pin, PinOff, RefreshCw, Search, X } from 'lucide-react';
import { dragItem } from './FocusTray.jsx';
import { PriorityMark } from './Priority.jsx';
import { PointsMark } from './Points.jsx';
import { ReadyMark } from './ReadyMark.jsx';
import { SessionBadge } from './Sessions.jsx';
import { PrBadge } from './PullRequests.jsx';
import { cx, displayName, fmtDate } from '../lib/util.js';
import { TREE_TOPS, isDone, isMine } from '../lib/workitems.js';
import { Segmented } from './BranchSettings.jsx';
import { NewMark } from './Feed.jsx';
import { Avatar, Chip, Empty, IconButton, ItemLink, ParentWhere, Skeleton, Tip, Truncate, TypeIcon, useApp } from './ui.jsx';
import { NotesMark } from './WorkLog.jsx';
import { ItemContextMenu } from './ItemContextMenu.jsx';
import { StateMenu } from './StateMenu.jsx';
import { AddChild } from './AddChild.jsx';
import { TREE_COLUMNS, TreeColumnsMenu, TreeTopMenu, useTreeColumns } from './TreeHeader.jsx';
import { treeHover } from './SprintPane.jsx';
import { useIsMobile } from '../lib/media.js';
import { useStable } from '../lib/stable.js';
import { opensItem } from '../lib/newTab.js';

const INDENT = 22;
// A phone's rows step in less per level, so deep items keep room for their titles.
const MOBILE_INDENT = 14;
const ORDER_W = 56;
// The Assigned column fits the names setting (Settings > Appearance): an avatar, or a first or full name.
const NAME_W = { initials: '36px', first: '104px', full: '150px' };
// A phone's rows carry their state and assignee themselves, so the header is just the work item column.
const MOBILE_COLUMNS = Object.fromEntries(TREE_COLUMNS.map((c) => [c.id, false]));

/** The row grid for the columns shown (Order first, as in Azure DevOps). */
const gridOf = (cols, nameStyle) =>
  [cols.order && `${ORDER_W}px`, 'minmax(0,1fr)', cols.drive && '68px', cols.iteration && '130px', cols.state && '150px', cols.assigned && (NAME_W[nameStyle] || NAME_W.initials)]
    .filter(Boolean)
    .join(' ');

/** Which sprint the item is in (the current one in the accent color), Backlog, or an undated iteration's name. */
function IterationCell({ item }) {
  const { sprintByPath } = useApp();
  const sprint = sprintByPath?.get(item.iterationPath);
  if (!sprint) {
    return <span className="truncate pr-3 text-[12.5px] text-ink-3">{item.inBacklog ? 'Backlog' : item.iterationPath?.split('\\').pop()}</span>;
  }
  return (
    <Tip content={`${fmtDate(sprint.startDate)} - ${fmtDate(sprint.finishDate)}`}>
      <span className={cx('truncate pr-3 text-[12.5px]', sprint.timeFrame === 'current' ? 'font-medium text-accent-text' : 'text-ink-2')}>{sprint.name}</span>
    </Tip>
  );
}

/** The item's number in Azure DevOps' Order column: in the sprint's backlog, or the team's in the Backlog view. */
function OrderCell({ rank }) {
  if (!rank) return <span />;
  return (
    <Tip content={`${rank.n} of ${rank.of} in ${rank.where}`}>
      <span className="wi-id justify-self-end pr-2 font-mono text-[11.5px] text-ink-3 tabular-nums">{rank.n}</span>
    </Tip>
  );
}

/** Who's assigned, as the names setting says: the avatar, or their name (yours in the accent color). */
function Assignee({ person }) {
  const { me, nameStyle, nameOf } = useApp();
  if (nameStyle !== 'first' && nameStyle !== 'full') {
    return (
      <span className="flex justify-end">
        <Avatar person={person} size={24} />
      </span>
    );
  }
  if (!person?.displayName) return <span className="truncate pl-3 text-[12.5px] text-ink-3/70">Unassigned</span>;
  const mine = isMine(me, person);
  return (
    <Tip content={`${displayName(person.displayName)}${mine ? ' (you)' : ''}`}>
      <span className={cx('truncate pl-3 text-[12.5px]', mine ? 'font-medium text-accent-text' : 'text-ink-2')}>{nameOf(person.displayName)}</span>
    </Tip>
  );
}

export function SprintToolbar({ filters, setFilter, scope, onClearScope, stats, treeTop, onTreeTop, onExpandAll, onCollapseAll, anyFolded, onRefresh, refreshing, searchRef, usePriority }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative max-md:basis-full">
        <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
        <input
          ref={searchRef}
          value={filters.text}
          onChange={(e) => setFilter('text', e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && (setFilter('text', ''), e.currentTarget.blur())}
          placeholder="Filter this sprint"
          aria-label="Filter this sprint"
          className="h-8 w-[220px] rounded-lg border border-line bg-raised/70 pr-8 pl-8 text-[13px] text-ink outline-none transition-colors placeholder:text-ink-3 hover:border-line-strong focus:border-accent-text/60 max-md:h-10 max-md:w-full"
        />
        {filters.text ? (
          <button type="button" aria-label="Clear filter" onClick={() => setFilter('text', '')} className="absolute top-1/2 right-2 -translate-y-1/2 text-ink-3 hover:text-ink">
            <X size={14} />
          </button>
        ) : (
          <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 max-md:hidden">/</kbd>
        )}
      </div>
      {scope && scope.kind !== 'all' && onClearScope && (
        <Tip content={`Only showing ${scope.kind === 'unassigned' ? 'unassigned items' : scope.label.toLowerCase()} and the items above them. Click to show everyone.`}>
          <Chip on onClick={onClearScope}>
            {scope.label} <X size={12} />
          </Chip>
        </Tip>
      )}
      <Chip on={filters.hideDone} onClick={() => setFilter('hideDone', !filters.hideDone)}>
        Hide done
      </Chip>
      {usePriority && (
        <Tip content="Hides priority 4 items and the work under them. Remembered separately for the tree, the board and the backlog.">
          <Chip on={filters.hideNice} onClick={() => setFilter('hideNice', !filters.hideNice)}>
            Hide nice-to-haves
          </Chip>
        </Tip>
      )}
      {stats.unattached > 0 && (
        <Chip tone="warn" on={filters.needsDrive} onClick={() => setFilter('needsDrive', !filters.needsDrive)} count={stats.unattached}>
          <Paperclip size={13} /> Drive files to attach
        </Chip>
      )}
      <div className="ml-auto flex items-center gap-0.5">
        {/* Where the tree starts (tree only): on this row so it's always in view, not past the feature chips. */}
        {treeTop && onTreeTop && <Segmented label="Tree starts at" value={treeTop} options={TREE_TOPS} onChange={onTreeTop} className="mr-1.5" />}
        {/* One button: Expand all while anything is folded, Collapse all once everything is open. */}
        {onExpandAll && onCollapseAll && (
          <IconButton label={anyFolded ? 'Expand all' : 'Collapse all'} onClick={anyFolded ? onExpandAll : onCollapseAll}>
            {anyFolded ? <ChevronsUpDown size={16} /> : <ChevronsDownUp size={16} />}
          </IconButton>
        )}
        <IconButton label="Refresh sprint" onClick={onRefresh}>
          <RefreshCw size={15} className={refreshing ? 'animate-spin' : ''} />
        </IconButton>
      </div>
    </div>
  );
}

function DriveCell({ item }) {
  if (!item.driveLinks?.length) return <span />;
  const attached = item.driveLinks.filter((l) => l.attachments.length).length;
  const total = item.driveLinks.length;
  const done = attached === total;
  return (
    <Tip content={`${attached} of ${total} Google Drive file${total === 1 ? '' : 's'} attached`}>
      <span
        className={cx(
          'inline-flex h-5 items-center gap-1 justify-self-start rounded-md px-1.5 font-mono text-[11px] font-semibold tabular-nums',
          done ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn',
        )}
      >
        <Paperclip size={11} strokeWidth={2.6} />
        {attached}/{total}
      </span>
    </Tip>
  );
}

/** "2 more not assigned to you · Show" under a parent whose children the person filter hides. */
function HiddenNote({ note, noun, onReveal, lead, indent = INDENT }) {
  return (
    <div className="relative flex h-[30px] items-center gap-2 text-[12px] text-ink-3" style={{ paddingLeft: lead + note.depth * indent + 6 + 22 + 8 }}>
      {Array.from({ length: note.depth }, (_, i) => (
        <span key={i} className="absolute inset-y-0 w-px bg-line" style={{ left: lead + i * indent + 17 }} />
      ))}
      <span>
        {note.count} more {noun}
      </span>
      <span aria-hidden>·</span>
      <button type="button" onClick={() => onReveal(note.parentId)} className="font-medium text-accent-text hover:underline">
        {note.revealed ? 'Hide' : 'Show'}
      </button>
    </div>
  );
}

/**
 * The placeholder child row under a backlog Epic or Feature whose children are elsewhere: "2 in Sprint 2 · 1 closed"
 * (or "Also 1 in Sprint 2" when some are here), with a way to add one. Hovering it lights those up in the sprint pane.
 */
/** The items behind one part of the placeholder ("2 closed"), one per line; click a line to open it. */
function AwayList({ items, total, where, onOpen }) {
  return (
    <div className="-mx-1.5 max-w-[380px] py-0.5">
      {items.map((i) => (
        <button
          key={i.id}
          type="button"
          {...opensItem(i.id)}
          onClick={(e) => (e.stopPropagation(), onOpen(i.id))}
          className="flex w-full min-w-0 items-baseline gap-1.5 rounded-md px-1.5 py-0.5 text-left hover:bg-hover"
        >
          <span className="flex h-[1lh] shrink-0 items-center self-start">
            <TypeIcon type={i.type} size={9} tip={false} />
          </span>
          <span className="shrink-0 font-mono text-[10.5px] text-ink-3 tabular-nums">{i.id}</span>
          <span className="min-w-0 flex-1 truncate">{i.title}</span>
          <span className="shrink-0 text-[11px] text-ink-3">{where ? `${i.inBacklog ? 'Backlog' : i.iterationPath.split('\\').pop()} · ${i.state}` : i.state}</span>
        </button>
      ))}
      {total > items.length && <div className="px-1.5 pt-0.5 text-[11px] text-ink-3">and {total - items.length} more</div>}
    </div>
  );
}

/**
 * On a backlog item whose open work is all in sprints that haven't ended (its tasks planned without it): which, so
 * looking for work to bring in can pass it by. The server's `away` says where its children went.
 */
function PlannedMark({ item }) {
  const today = new Date().toISOString().slice(0, 10);
  const sprints = item.inSprint && item.away && !item.away.here ? item.away.sprints.filter((s) => !s.finish || s.finish.slice(0, 10) >= today) : [];
  if (!sprints.length || sprints.length < item.away.sprints.length || item.away.other) return null;
  const names = sprints.map((s) => s.name);
  return (
    <Tip content={`Its open work is already in ${names.join(' and ')}`}>
      <span className="flex shrink-0 items-center gap-1 rounded-full bg-sunken px-1.5 py-px text-[10.5px] font-medium text-ink-3">
        <CalendarDays size={10} />
        {names.length === 1 ? `In ${names[0]}` : `In ${names.length} sprints`}
      </span>
    </Tip>
  );
}

/** An item's tags, quietly: the first two, and how many more (all of them on hover). Nothing when it has none. */
function TagMarks({ tags }) {
  if (!tags?.length) return null;
  return (
    <Tip content={tags.length > 2 ? tags.join(', ') : null}>
      <span className="flex shrink-0 items-center gap-1">
        {tags.slice(0, 2).map((t) => (
          <span key={t} className="rounded-md bg-sunken px-1.5 py-px text-[10.5px] text-ink-3">
            {t}
          </span>
        ))}
        {tags.length > 2 && <span className="text-[10.5px] text-ink-3">+{tags.length - 2}</span>}
      </span>
    </Tip>
  );
}

function AwayNote({ note, iteration, onOpen, lead, indent = INDENT }) {
  const { away, more, item } = note;
  const parts = [
    ...away.sprints.map((s) => ({ key: s.id, icon: CalendarDays, text: `${s.n} in ${s.name}`, items: s.items, total: s.n })),
    away.closed && { key: 'closed', icon: CircleCheck, text: `${away.closed} closed`, items: away.closedItems, total: away.closed },
    away.other && { key: 'other', icon: null, text: `${away.other} elsewhere`, items: away.otherItems, total: away.other, where: true },
  ].filter(Boolean);
  return (
    <div
      className="relative flex h-[30px] items-center gap-2 text-[12px] text-ink-3"
      style={{ paddingLeft: lead + note.depth * indent + 6 + 22 + 8 }}
      onMouseEnter={() => treeHover.enter(note.parentId)}
      onMouseLeave={treeHover.leave}
    >
      {Array.from({ length: note.depth }, (_, i) => (
        <span key={i} className="absolute inset-y-0 w-px bg-line" style={{ left: lead + i * indent + 17 }} />
      ))}
      {more && <span>Also</span>}
      {parts.map((p, i) => (
        <span key={p.key} className="flex items-center gap-1">
          {i > 0 && <span aria-hidden className="mr-1">·</span>}
          <Tip content={p.items?.length ? <AwayList items={p.items} total={p.total} where={p.where} onOpen={onOpen} /> : null}>
            <span className="flex cursor-default items-center gap-1 rounded px-0.5 underline decoration-dotted decoration-ink-3/50 underline-offset-[3px] hover:text-ink-2">
              {p.icon && <p.icon size={11} />}
              {p.text}
            </span>
          </Tip>
        </span>
      ))}
      <span aria-hidden>·</span>
      <span className="text-[12px]">
        <AddChild parent={item} iteration={iteration} text="Add item" />
      </span>
    </div>
  );
}

/** The type icon, swapped for a checkbox on hover and while the row is checked. Shift-click checks a range. */
function RowCheck({ item, checked, onCheck }) {
  return (
    // Its own hover group, with a few pixels of invisible margin (the ::before), so the checkbox appears only when
    // the pointer is near it rather than anywhere on the row.
    <span className="group/check relative flex size-5 shrink-0 items-center justify-center before:absolute before:-inset-1.5 before:content-['']">
      <span className={checked ? 'hidden' : cx('relative flex', onCheck && 'group-hover/check:hidden')}>
        <TypeIcon type={item.type} size={12} />
      </span>
      {onCheck && (
        <button
          type="button"
          role="checkbox"
          tabIndex={-1}
          aria-checked={checked}
          aria-label={`${checked ? 'Unselect' : 'Select'} #${item.id} (x)`}
          onMouseDown={(e) => e.shiftKey && e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            onCheck(item.id, { range: e.shiftKey });
          }}
          className={cx(
            'relative size-[15px] items-center justify-center rounded-[4px] border transition-colors',
            checked ? 'flex border-accent bg-accent text-accent-ink' : 'hidden border-ink-3 bg-raised hover:border-ink group-hover/check:flex',
          )}
        >
          {checked && <Check size={11} strokeWidth={3.2} />}
        </button>
      )}
    </span>
  );
}

// Rows are rebuilt on every filter or fold, so a row counts as unchanged when what it draws from is: the same item at
// the same place. index only sets the entrance animation of the first rows.
const sameRow = (a, b) => a === b || (a.item === b.item && a.depth === b.depth && a.hasKids === b.hasKids && a.open === b.open && a.dim === b.dim && a.parent === b.parent && a.pinned === b.pinned);
function rowPropsEqual(prev, next) {
  for (const k in next) {
    if (k === 'row' ? !sameRow(prev.row, next.row) : k === 'index' ? prev.index !== next.index && Math.min(prev.index, 20) !== Math.min(next.index, 20) : prev[k] !== next[k]) return false;
  }
  return true;
}

// Which half of a row the pointer is over while dragging: the top puts what's dragged above it, the bottom below.
const halfOf = (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  return e.clientY < r.top + r.height / 2 ? 'before' : 'after';
};

const Row = memo(function Row({ row, index, cols, rank, selected, flash, adoptTo, adoptMark, onAdoptOver, onAdoptLeave, onAdopt, reorderable, line, lineDepth, onReorderOver, onReorderLeave, onReorderDrop, checked, inside, onSelect, onOpen, onToggle, onCopyBranch, onCheck, onDragRow, iteration, ready }) {
  const { types, me, focusLane, focusInherited, pin, unpin, sessionsIdx, nameStyle } = useApp();
  const { item, depth, hasKids, open, dim } = row;
  const lane = focusLane?.get(item.id);
  const cover = !lane ? focusInherited?.get(item.id) : null;
  const familyLane = lane || cover?.lane;
  const done = isDone(types, item);
  const mine = isMine(me, item.assignedTo);
  return (
    <ItemContextMenu item={item}>
    <div
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={hasKids ? open : undefined}
      aria-selected={selected || checked}
      data-id={item.id}
      {...opensItem(item.id, { ctrl: !onCheck })}
      draggable
      onMouseEnter={() => treeHover.enter(item.id)}
      onMouseLeave={treeHover.leave}
      onDragStart={(e) => (onDragRow ? onDragRow(e, item.id) : dragItem(e, item.id, 'tree'))}
      // While other rows are dragged: dropping here moves them under this row when it takes them, or, on a row beside
      // them (same parent, same level), above or below it in the Order.
      onDragEnter={adoptTo ? () => onAdoptOver(item.id) : undefined}
      onDragOver={
        adoptTo
          ? (e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              onAdoptOver(item.id);
            }
          : reorderable
            ? (e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                onReorderOver(item.id, halfOf(e));
              }
            : undefined
      }
      onDragLeave={
        adoptTo
          ? (e) => !e.currentTarget.contains(e.relatedTarget) && onAdoptLeave(item.id)
          : reorderable
            ? (e) => !e.currentTarget.contains(e.relatedTarget) && onReorderLeave(item.id)
            : undefined
      }
      onDrop={
        adoptTo
          ? (e) => (e.preventDefault(), onAdoptLeave(item.id), onAdopt(adoptTo))
          : reorderable
            ? (e) => (e.preventDefault(), onReorderLeave(item.id), onReorderDrop(item, halfOf(e)))
            : undefined
      }
      /* Shift-click would otherwise select the text between the two rows. */
      onMouseDown={(e) => onCheck && e.shiftKey && e.preventDefault()}
      onClick={(e) => {
        if (e.target.closest('a,button')) return;
        if (onCheck && e.shiftKey) return onCheck(item.id, { range: true });
        if (onCheck && (e.ctrlKey || e.metaKey)) return onCheck(item.id, { withCursor: true });
        onSelect(item.id);
        onOpen(item.id);
      }}
      className={cx(
        'group relative grid h-[38px] cursor-pointer items-center rounded-lg pr-2 transition-colors',
        index < 20 && 'animate-rise',
        selected ? 'bg-select' : checked ? 'bg-accent-soft/70 hover:bg-accent-soft' : 'hover:bg-hover',
        dim && !selected && !checked && 'opacity-55 hover:opacity-100',
        adoptMark && adoptMark !== 'in' && 'bg-accent-soft outline-2 -outline-offset-2 outline-accent-text/60 outline-dashed',
        adoptMark === 'in' && 'bg-accent-soft/50',
      )}
      style={{ gridTemplateColumns: gridOf(cols, nameStyle), animationDelay: index < 20 ? `${index * 10}ms` : undefined }}
    >
      {/* On a layer of its own: on the row, it would replace the row's rise animation, which then replays when it ends. */}
      {flash && <span aria-hidden className="reveal-flash pointer-events-none absolute inset-0 rounded-lg" />}
      {/* Where a drop changes the Order: a line at the depth of the rows being reordered. */}
      {line && (
        <span
          aria-hidden
          className={cx('pointer-events-none absolute right-2 z-[2] h-[2px] rounded-full bg-accent', line === 'top' ? '-top-px' : '-bottom-px')}
          style={{ left: (cols.order ? ORDER_W : 0) + lineDepth * INDENT + 20 }}
        >
          <span className="absolute top-1/2 -left-[7px] size-[8px] -translate-y-1/2 rounded-full border-2 border-accent bg-panel" />
        </span>
      )}
      {selected && <span className="absolute inset-y-1.5 left-0 w-[3px] rounded-full bg-accent" />}
      {familyLane && (
        <Tip content={cover ? `Covered by pinned #${cover.root}` : lane === 'now' ? 'Pinned to Now' : 'Pinned to Next'} side="left">
          <span
            className={cx(
              'absolute -left-3 w-[3px]',
              lane ? 'top-2 bottom-0 rounded-t-full' : 'inset-y-0',
              familyLane === 'now' ? 'bg-accent' : 'bg-ink-3/45',
            )}
          />
        </Tip>
      )}
      {cols.order && <OrderCell rank={rank} />}
      <div className="relative flex h-full min-w-0 items-center gap-2" style={{ paddingLeft: depth * INDENT + 6 }}>
        {Array.from({ length: depth }, (_, i) => (
          <span key={i} className="absolute inset-y-0 w-px bg-line" style={{ left: i * INDENT + 17 }} />
        ))}
        {hasKids ? (
          <button
            type="button"
            tabIndex={-1}
            aria-label={open ? 'Collapse' : 'Expand'}
            onClick={() => onToggle(item.id)}
            className="flex size-[22px] shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-line hover:text-ink"
          >
            <ChevronRight size={14} className={cx('transition-transform duration-150', open && 'rotate-90')} />
          </button>
        ) : (
          <span className="w-[22px] shrink-0" />
        )}
        <RowCheck item={item} checked={checked} onCheck={onCheck} />
        <span className="wi-id shrink-0 font-mono text-[11.5px] text-ink-2 tabular-nums">{item.id}</span>
        {lane && (
          <Tip content={lane === 'now' ? 'Pinned to Now' : 'Pinned to Next'}>
            <Pin size={12} className={cx('shrink-0 -rotate-45', lane === 'now' ? 'fill-accent-text text-accent-text' : 'text-ink-3')} />
          </Tip>
        )}
        <NewMark id={item.id} />
        {/* A Desk item away from its parent names it, after the title (which keeps the room), on the title's baseline. */}
        <span className="flex min-w-0 items-baseline gap-2">
          <Truncate
            className={cx(
              'min-w-0',
              !item.inSprint && 'text-ink-3',
              item.inSprint && !done && 'text-ink',
              done && 'text-ink-3 line-through decoration-line-strong',
              mine && !done && 'font-semibold',
            )}
          >
            {item.title}
          </Truncate>
          {row.parent && <ItemLink item={row.parent} iconSize={9} className="min-w-[60px] shrink-[100] text-[12px] text-ink-3 hover:text-ink [&>span:last-child]:truncate" />}
        </span>
        <PriorityMark item={item} />
        <PointsMark item={item} />
        <ReadyMark item={item} ready={ready} />
        <PlannedMark item={item} />
        <TagMarks tags={item.tags} />
        <NotesMark id={item.id} />
        {adoptMark && adoptMark !== 'in' && <span className="shrink-0 rounded-full bg-accent px-2 text-[10.5px] leading-[18px] font-semibold text-accent-ink">{adoptMark}</span>}
        {!open && inside > 0 && (
          <Tip content="Checked items inside this folded row">
            <span className="shrink-0 rounded-full bg-accent-soft px-1.5 py-px text-[10.5px] font-semibold text-accent-text tabular-nums">{inside} checked</span>
          </Tip>
        )}
        <ParentWhere item={item} iteration={iteration} pinned={row.pinned} />
        <PrBadge item={item} />
        <SessionBadge entries={sessionsIdx?.get(item.id)} />
        <span className={cx('ml-auto hidden shrink-0 items-center gap-0.5 pr-2.5 pl-2 group-hover:flex has-[[data-state=open]]:flex has-[[data-active]]:flex', selected && 'flex')}>
          <AddChild parent={item} iteration={iteration} />
          {!cover && (
            <IconButton
              label={lane === 'now' ? 'Unpin from Now (n)' : 'Pin to Now (n)'}
              className="size-7"
              onClick={() => (lane === 'now' ? unpin(item.id) : pin(item.id, 'now'))}
            >
              {lane === 'now' ? <PinOff size={14} /> : <Pin size={14} />}
            </IconButton>
          )}
          {onCopyBranch && (
            <IconButton label="Copy branch name (b)" className="size-7" onClick={() => onCopyBranch(item)}>
              <GitBranch size={14} />
            </IconButton>
          )}
          <Tip content="Open in Azure DevOps" icon>
            <a
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex size-7 items-center justify-center rounded-lg text-ink-3 hover:bg-line hover:text-ink"
            >
              <ExternalLink size={14} />
            </a>
          </Tip>
        </span>
      </div>
      {cols.drive && <DriveCell item={item} />}
      {cols.iteration && <IterationCell item={item} />}
      {cols.state && <StateMenu item={item} className="max-w-full" />}
      {cols.assigned && <Assignee person={item.assignedTo} />}
    </div>
    </ItemContextMenu>
  );
}, rowPropsEqual);

/**
 * A phone's tree row: the title gets the width, on up to two lines, with the id, state and marks under it and the
 * assignee at the end. Tap opens the item; press and hold for the item menu; the state opens the state menu.
 */
const MobileRow = memo(function MobileRow({ row, selected, flash, onSelect, onOpen, onToggle, iteration, ready }) {
  const { types, me, focusLane, focusInherited, sessionsIdx } = useApp();
  const { item, depth, hasKids, open, dim } = row;
  const lane = focusLane?.get(item.id);
  const familyLane = lane || focusInherited?.get(item.id)?.lane;
  const done = isDone(types, item);
  const mine = isMine(me, item.assignedTo);
  return (
    <ItemContextMenu item={item}>
      <div
        role="treeitem"
        aria-level={depth + 1}
        aria-expanded={hasKids ? open : undefined}
        aria-selected={selected}
        data-id={item.id}
        {...opensItem(item.id)}
        onClick={(e) => {
          if (e.target.closest('a,button')) return;
          onSelect(item.id);
          onOpen(item.id);
        }}
        className={cx(
          'relative flex min-h-[52px] cursor-pointer items-start gap-1 rounded-lg py-2 pr-1.5 transition-colors active:bg-hover',
          selected && 'bg-select',
          dim && !selected && 'opacity-55',
        )}
        style={{ paddingLeft: depth * MOBILE_INDENT }}
      >
        {flash && <span aria-hidden className="reveal-flash pointer-events-none absolute inset-0 rounded-lg" />}
        {familyLane && <span className={cx('absolute inset-y-1 left-0 w-[3px] rounded-full', familyLane === 'now' ? 'bg-accent' : 'bg-ink-3/45')} />}
        {Array.from({ length: depth }, (_, i) => (
          <span key={i} className="absolute inset-y-0 w-px bg-line" style={{ left: i * MOBILE_INDENT + 14 }} />
        ))}
        {hasKids ? (
          <button
            type="button"
            aria-label={open ? 'Collapse' : 'Expand'}
            onClick={() => onToggle(item.id)}
            className="-my-1 flex size-7 shrink-0 items-center justify-center rounded-md text-ink-3 active:bg-line"
          >
            <ChevronRight size={15} className={cx('transition-transform duration-150', open && 'rotate-90')} />
          </button>
        ) : (
          <span className="w-7 shrink-0" />
        )}
        <span className="mt-px shrink-0">
          <TypeIcon type={item.type} size={12} tip={false} />
        </span>
        <div className="min-w-0 flex-1 pl-1">
          <div
            className={cx(
              'line-clamp-2 text-[14px] leading-[1.35]',
              !item.inSprint && 'text-ink-3',
              item.inSprint && !done && 'text-ink',
              done && 'text-ink-3 line-through decoration-line-strong',
              mine && !done && 'font-semibold',
            )}
          >
            {item.title}
          </div>
          <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11.5px] text-ink-3">
            <span className="font-mono tabular-nums">{item.id}</span>
            <StateMenu item={item} className="!text-[11.5px] [&_span]:!text-[11.5px]" />
            {lane && <Pin size={11} className={cx('-rotate-45', lane === 'now' ? 'fill-accent-text text-accent-text' : 'text-ink-3')} />}
            <NewMark id={item.id} />
            <PriorityMark item={item} />
            <PointsMark item={item} />
            <ReadyMark item={item} ready={ready} />
            <NotesMark id={item.id} />
            <ParentWhere item={item} iteration={iteration} />
            <PrBadge item={item} />
            <SessionBadge entries={sessionsIdx?.get(item.id)} />
          </div>
        </div>
        <span className="mt-0.5 shrink-0 pl-1">
          <Avatar person={item.assignedTo} size={24} />
        </span>
      </div>
    </ItemContextMenu>
  );
}, rowPropsEqual);

/** A Desk lane's label at the top of the tree: Now or Next, with how many lead it. */
function LaneLabel({ lane, count, lead }) {
  const Icon = lane === 'now' ? Crosshair : Hourglass;
  return (
    <div className="flex items-baseline gap-1.5 pt-2.5 pb-1 text-[10.5px] font-semibold tracking-[0.12em] text-ink-3 uppercase" style={{ paddingLeft: lead + 12 }}>
      <Icon size={lane === 'now' ? 12 : 11} className="self-center" />
      {lane === 'now' ? 'Now' : 'Next'}
      <span className="font-mono tracking-normal">{count}</span>
    </div>
  );
}

/**
 * The tree's sticky column header. With `treeTop`, the WORK ITEM column also holds expand/collapse all and where the
 * tree starts (the Tree's compact header leaves them out of the toolbar).
 */
function ColumnHeader({ treeTop, onTreeTop, anyFolded, onExpandAll, onCollapseAll, cols, columns }) {
  const controls = treeTop && onTreeTop;
  const { nameStyle } = useApp();
  const [menu, setMenu] = useState(false);
  return (
    <div
      // Right-clicking the header opens the Columns menu too.
      onContextMenu={columns ? (e) => (e.preventDefault(), setMenu(true)) : undefined}
      className="paper-soft sticky top-0 z-[1] grid items-baseline border-b border-line bg-panel py-2 pr-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-3 backdrop-blur"
      style={{ gridTemplateColumns: gridOf(cols, nameStyle) }}
    >
      {cols.order && <span className="justify-self-end pr-2">Order</span>}
      {controls ? (
        <span className="flex min-w-0 items-baseline gap-2 pl-1.5">
          {onExpandAll && onCollapseAll ? (
            <IconButton label={anyFolded ? 'Expand all' : 'Collapse all'} className="size-[22px] self-center" onClick={anyFolded ? onExpandAll : onCollapseAll}>
              {anyFolded ? <ChevronsUpDown size={14} /> : <ChevronsDownUp size={14} />}
            </IconButton>
          ) : (
            <span className="w-[22px] self-center" />
          )}
          <span className="ml-[28px]">Work item</span>
          <TreeTopMenu value={treeTop} onChange={onTreeTop} />
        </span>
      ) : (
        <span className="pl-[64px]">Work item</span>
      )}
      {cols.drive && <span>Drive</span>}
      {cols.iteration && <span>Iteration</span>}
      {cols.state && <span>State</span>}
      {cols.assigned && (nameStyle === 'first' || nameStyle === 'full' ? <span className="pl-3">Assigned</span> : <span />)}
      {columns && (
        // Over the end of the last column, which leaves room for it.
        <span className="absolute top-1/2 right-1 -translate-y-1/2">
          <TreeColumnsMenu value={columns.value} onChange={columns.onChange} hints={columns.hints} hidden={columns.hidden} open={menu} onOpenChange={setMenu} />
        </span>
      )}
    </div>
  );
}

/** ready: readyToClose's map, for the pill on parents with everything under them done. */
export function SprintTree({ rows, ordered, loading, selectedId, flashId, adopt, reorder, onSelect, onOpen, onToggle, onCopyBranch, hasItems, iteration, hiddenNoun, onReveal, checked, checkedInside, onCheck, onDragRow, header, ready }) {
  const ref = useRef(null);
  const mobile = useIsMobile();
  const hasRows = rows.length > 0;
  // Columns (the header's Columns menu), remembered. Drive only shows when something shown has Google Drive files.
  const [picked, pick] = useTreeColumns();
  const anyDrive = rows.some((r) => r.item.driveLinks?.length);
  // Iteration only in the Backlog and Everything: a sprint's items are all in that sprint.
  const unscheduled = iteration?.timeFrame === 'backlog' || iteration?.timeFrame === 'everything';
  const cols = useMemo(
    () => (mobile ? MOBILE_COLUMNS : { ...picked, drive: picked.drive && anyDrive, iteration: picked.iteration && unscheduled }),
    [mobile, picked, anyDrive, unscheduled],
  );
  // Stories and bugs, numbered as Azure DevOps does: in the sprint's backlog order, or the team's in the Backlog view.
  const ranks = useMemo(() => {
    const ids = ordered?.ids || [];
    const where = ordered?.name ? `the ${ordered.name} backlog` : 'this sprint';
    return new Map(ids.map((id, i) => [id, { n: i + 1, of: ids.length, where }]));
  }, [ordered]);
  const columns = {
    value: picked,
    onChange: pick,
    hints: { drive: anyDrive ? null : 'None here' },
    hidden: unscheduled ? [] : ['iteration'],
  };
  const lead = cols.order ? ORDER_W : 0;
  // The row dragged rows are over, when dropping there would move them under it.
  const [adoptOver, setAdoptOver] = useState(null);
  // Block body: a returned `false` would be taken as the cleanup and called, crashing the page.
  useEffect(() => {
    if (!adopt) setAdoptOver(null);
  }, [adopt]);
  const targets = adopt ? new Map(rows.map((r) => [r.item.id, adopt.target(r.item)])) : null;
  const goal = adoptOver != null ? targets?.get(adoptOver) : null;
  // The new parent's row and the rows under it light up, so it's clear which group they're joining.
  const group = new Set();
  const at = goal ? rows.findIndex((r) => r.item.id === goal.id) : -1;
  if (at >= 0) for (let i = at + 1; i < rows.length && rows[i].depth > rows[at].depth; i++) group.add(rows[i].item.id);
  const leave = useCallback((id) => setAdoptOver((cur) => (cur === id ? null : cur)), []);
  // The row dragged rows are over to change their Order, and which half: { id, where: 'before' | 'after' }.
  const [reorderOver, setReorderOver] = useState(null);
  useEffect(() => {
    if (!reorder) setReorderOver(null);
  }, [reorder]);
  const canReorder = reorder ? new Set(rows.filter((r) => reorder.target(r)).map((r) => r.item.id)) : null;
  // The line goes above that row, or below it, past whatever is open under it.
  let lineAt = null;
  const overAt = reorderOver && canReorder?.has(reorderOver.id) ? rows.findIndex((r) => r.item.id === reorderOver.id) : -1;
  if (overAt >= 0) {
    let end = overAt;
    if (reorderOver.where === 'after') while (end + 1 < rows.length && rows[end + 1].depth > rows[overAt].depth && !rows[end + 1].desk === !rows[overAt].desk) end++;
    lineAt = { id: rows[end].item.id, edge: reorderOver.where === 'before' ? 'top' : 'bottom', depth: rows[overAt].depth };
  }
  const overReorder = useCallback((id, where) => setReorderOver((cur) => (cur?.id === id && cur.where === where ? cur : { id, where })), []);
  const leaveReorder = useCallback((id) => setReorderOver((cur) => (cur?.id === id ? null : cur)), []);
  // The handlers keep their identity, so a row only re-renders when something it shows changes.
  onSelect = useStable(onSelect);
  onOpen = useStable(onOpen);
  onToggle = useStable(onToggle);
  onCheck = useStable(onCheck);
  onDragRow = useStable(onDragRow);
  onCopyBranch = useStable(onCopyBranch);
  const onAdopt = useStable(adopt?.drop);
  const onReorder = useStable(reorder?.drop);
  useEffect(() => {
    ref.current?.querySelector(`[data-id="${selectedId}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selectedId, hasRows, loading]);
  // A row shown by "View in tree" comes into the middle of the view.
  useEffect(() => {
    if (flashId) ref.current?.querySelector(`[data-id="${flashId}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [flashId]);

  if (loading) {
    return (
      <div className="space-y-2 pt-3">
        {Array.from({ length: 12 }, (_, i) => (
          <div key={i} className="flex items-center gap-3" style={{ paddingLeft: (i % 3) * INDENT }}>
            <Skeleton className="size-5" />
            <Skeleton className="h-4 w-14" />
            <Skeleton className="h-4" style={{ width: `${40 + ((i * 37) % 40)}%` }} />
          </div>
        ))}
      </div>
    );
  }
  if (!rows.length) {
    const empty = <Empty icon={ListTree} title={hasItems ? 'Nothing matches these filters' : 'No items in this sprint'} />;
    // The compact header's controls stay in reach (where the tree starts, say) when nothing matches.
    return header?.treeTop ? (
      <div>
        <ColumnHeader {...header} cols={cols} columns={mobile ? null : columns} />
        {empty}
      </div>
    ) : (
      empty
    );
  }
  const renderRow = (row, i) => (
      <Fragment key={row.item.id}>
        {mobile ? (
          <MobileRow
            row={row}
            ready={ready?.get(row.item.id)}
            selected={row.item.id === selectedId}
            flash={row.item.id === flashId}
            onSelect={onSelect}
            onOpen={onOpen}
            onToggle={onToggle}
            iteration={iteration}
          />
        ) : (
        <Row
          row={row}
          index={i}
          cols={cols}
          rank={cols.order ? ranks.get(row.item.id) : undefined}
          ready={ready?.get(row.item.id)}
          selected={row.item.id === selectedId}
          flash={row.item.id === flashId}
          adoptTo={targets?.get(row.item.id) || null}
          adoptMark={!goal ? null : goal.id === row.item.id ? 'Move under this' : at < 0 && adoptOver === row.item.id ? `Move under #${goal.id}` : group.has(row.item.id) ? 'in' : null}
          onAdoptOver={setAdoptOver}
          onAdoptLeave={leave}
          onAdopt={onAdopt}
          reorderable={!!canReorder?.has(row.item.id)}
          line={lineAt?.id === row.item.id ? lineAt.edge : null}
          lineDepth={lineAt?.id === row.item.id ? lineAt.depth : 0}
          onReorderOver={overReorder}
          onReorderLeave={leaveReorder}
          onReorderDrop={onReorder}
          checked={!!checked?.has(row.item.id)}
          inside={checkedInside?.get(row.item.id) || 0}
          onCheck={onCheck}
          onDragRow={onDragRow}
          onSelect={onSelect}
          onOpen={onOpen}
          onToggle={onToggle}
          onCopyBranch={onCopyBranch}
          iteration={iteration}
        />
        )}
        {row.after?.map((note) =>
          note.kind === 'away' ? (
            <AwayNote key={`away-${note.parentId}`} note={note} iteration={iteration} onOpen={onOpen} lead={lead} indent={mobile ? MOBILE_INDENT : INDENT} />
          ) : (
            hiddenNoun && onReveal && <HiddenNote key={`hidden-${note.parentId}`} note={note} noun={hiddenNoun} onReveal={onReveal} lead={lead} indent={mobile ? MOBILE_INDENT : INDENT} />
          ),
        )}
      </Fragment>
  );
  const firstMain = rows.findIndex((r) => !r.desk);
  const deskN = firstMain < 0 ? rows.length : firstMain;
  return (
    <div ref={ref} role="tree" aria-label="Sprint items" aria-multiselectable={!!onCheck} className={cx(checked?.size ? 'pb-20' : 'pb-4')}>
      <ColumnHeader {...header} cols={cols} columns={mobile ? null : columns} />
      <div className="pt-1">
        {/* The Desk (the Desk chip): Now and Next first, on a tint of their own, each lane under a label. */}
        {deskN > 0 && (
          <div role="group" aria-label="Desk" className="mb-3 rounded-xl bg-accent-soft/35 pb-1">
            {rows.slice(0, deskN).map((row, i) => (
              <Fragment key={row.item.id}>
                {row.laneStart && <LaneLabel {...row.laneStart} lead={lead} />}
                {renderRow(row, i)}
              </Fragment>
            ))}
          </div>
        )}
        {rows.slice(deskN).map((row, j) => renderRow(row, deskN + j))}
      </div>
    </div>
  );
}
