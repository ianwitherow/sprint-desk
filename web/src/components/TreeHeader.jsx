import { Fragment, useEffect, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Check, ChevronDown, Columns3, ListFilter, Plus, Search, X } from 'lucide-react';
import { cx, load, save } from '../lib/util.js';
import { TREE_TOPS } from '../lib/workitems.js';
import { IconButton, Tip, useApp } from './ui.jsx';

const MENU = 'glass-panel z-[80] rounded-xl border border-line-strong p-1.5 text-[13px] text-ink shadow-2xl shadow-black/20 data-[state=open]:animate-rise';
const SECTION = 'px-2 pt-1.5 pb-1 text-[10.5px] font-semibold tracking-[0.12em] text-ink-3 uppercase';

/** One row of a filter menu: a check when it's on, the label, and anything on the right (a count, a hint). */
function MenuRow({ on, onClick, children, right, title, dot }) {
  return (
    <button
      type="button"
      aria-pressed={!!on}
      title={title}
      onClick={onClick}
      className={cx('flex w-full items-center gap-2 rounded-lg px-2 text-left hover:bg-hover focus-visible:bg-hover', dot ? 'h-7 text-[12.5px] text-ink-2' : 'h-8')}
    >
      <span className="flex w-3.5 shrink-0 justify-center text-accent-text">{on && <Check size={14} strokeWidth={2.5} />}</span>
      {/* A state under its column: indented, with its color. */}
      {dot && <span className="ml-2 size-1.5 shrink-0 rounded-full" style={{ background: dot }} />}
      {/* The label and the smaller count share a baseline. */}
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate">{children}</span>
        {right != null && <span className="shrink-0 text-[11.5px] text-ink-3 tabular-nums">{right}</span>}
      </span>
    </button>
  );
}

/**
 * The Tree's filter field: the text filter, and beside it one button that says which filters are on (Your work · Hide
 * done +2) and opens the menu to change them. readyCount: open parents with everything under them done
 * (readyToClose), for the Ready to close filter.
 */
export function TreeFilterBar({ filters, setFilter, scope, scopeKey, onScope, columns, stats, tagCounts = [], readyCount = 0, usePriority, groupLabel, searchRef, className }) {
  const [open, setOpen] = useState(false);
  const statuses = filters.column || [];
  const setStatuses = (list) => setFilter('column', list.length ? [...list].sort((a, b) => a - b) : null);
  const toggleStatus = (i) => setStatuses(statuses.includes(i) ? statuses.filter((x) => x !== i) : [...statuses, i]);
  const { types } = useApp();
  const picked = filters.states || [];
  const setStates = (list) => setFilter('states', list.length ? list : null);
  const toggleState = (st) => setStates(picked.includes(st) ? picked.filter((x) => x !== st) : [...picked, st]);
  // Each column's states that have work here (or are picked), in Azure DevOps' order, then states no column holds.
  const order = new Map();
  for (const t of Object.values(types || {})) Object.keys(t.states || {}).forEach((st, i) => !order.has(st) && order.set(st, i));
  const colorOf = (st) => Object.values(types || {}).find((t) => t.states?.[st])?.states[st].color || '#8a8f98';
  const statesIn = (counts, i) => {
    const names = Object.keys(counts || {});
    if (i != null) for (const st of picked) if (!names.includes(st) && columns[i]?.states.includes(st)) names.push(st);
    return names.sort((a, b) => (order.get(a) ?? 99) - (order.get(b) ?? 99)).map((st) => ({ st, n: counts?.[st] || 0 }));
  };
  const loose = statesIn(stats.other);
  const tagsOn = filters.tags || [];
  const setTags = (list) => setFilter('tags', list.length ? list : null);
  // The tags on work in view, plus any picked that no longer are.
  const tagRows = [...tagCounts, ...tagsOn.filter((t) => !tagCounts.some(([n]) => n === t)).map((t) => [t, 0])];
  const anyParked = Object.values(types || {}).some((t) => Object.values(t.states || {}).some((v) => v.parked));
  const tokens = [
    scope.kind !== 'all' && {
      key: 'scope',
      label: scope.label,
      remove: () => onScope('all'),
    },
    filters.hideDone && { key: 'hideDone', label: 'Hide done', remove: () => setFilter('hideDone', false) },
    filters.hideParked && { key: 'hideParked', label: 'Hide parked', remove: () => setFilter('hideParked', false) },
    usePriority && filters.hideNice && { key: 'hideNice', label: 'Hide nice-to-haves', remove: () => setFilter('hideNice', false) },
    // One token per status picked, each taken off on its own.
    ...(filters.column || []).map((i) => ({ key: `column-${i}`, label: columns[i]?.name || 'A status', remove: () => setStatuses(statuses.filter((x) => x !== i)) })),
    ...picked.map((st) => ({ key: `state-${st}`, label: st, remove: () => setStates(picked.filter((x) => x !== st)) })),
    ...tagsOn.map((t) => ({ key: `tag-${t}`, label: t, remove: () => setTags(tagsOn.filter((x) => x !== t)) })),
    filters.needsDrive && { key: 'needsDrive', label: 'Drive files to attach', remove: () => setFilter('needsDrive', false) },
    filters.readyClose && { key: 'readyClose', label: 'Ready to close', remove: () => setFilter('readyClose', false) },
    filters.group && { key: 'group', label: groupLabel || 'One feature', remove: () => setFilter('group', null) },
  ].filter(Boolean);
  const mine = scopeKey === 'me';
  const other = scope.kind === 'person' && !mine;

  return (
    <div
      className={cx(
        'flex h-8 min-w-0 cursor-text items-center gap-1.5 rounded-lg border border-line bg-raised/70 pr-1 pl-2.5 transition-colors hover:border-line-strong focus-within:border-accent-text/60 max-md:h-10',
        className,
      )}
      onMouseDown={(e) => e.target === e.currentTarget && (e.preventDefault(), searchRef.current?.focus())}
    >
      <Search size={14} className="pointer-events-none shrink-0 text-ink-3" />
      <input
        ref={searchRef}
        value={filters.text}
        onChange={(e) => setFilter('text', e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') (setFilter('text', ''), e.currentTarget.blur());
        }}
        placeholder="Filter this sprint"
        aria-label="Filter this sprint"
        className="h-7 w-0 min-w-[48px] flex-1 bg-transparent px-1 text-[13px] text-ink outline-none placeholder:text-ink-3"
      />
      {filters.text ? (
        <button type="button" aria-label="Clear filter" onClick={() => setFilter('text', '')} className="shrink-0 px-1 text-ink-3 hover:text-ink">
          <X size={14} />
        </button>
      ) : (
        <kbd className="pointer-events-none shrink-0 max-md:hidden">/</kbd>
      )}
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Tip content={tokens.length > 2 ? tokens.map((t) => t.label).join(', ') : null}>
          <Popover.Trigger asChild>
            <button
              type="button"
              aria-label={tokens.length ? `Filters: ${tokens.map((t) => t.label).join(', ')}` : 'Add a filter'}
              className={cx(
                'flex h-6 max-w-[260px] min-w-0 shrink-0 items-center gap-1 rounded-md pr-2 pl-1.5 text-[12px] font-medium transition-colors max-md:h-8 max-md:max-w-[150px]',
                tokens.length ? 'bg-accent-soft text-accent-text hover:brightness-95' : 'bg-sunken text-ink-2 hover:text-ink data-[state=open]:text-ink',
              )}
            >
              {tokens.length ? (
                <>
                  <ListFilter size={12} strokeWidth={2.5} className="shrink-0" />
                  <span className="truncate">{tokens.slice(0, 2).map((t) => t.label).join(' · ')}</span>
                  {tokens.length > 2 && <span className="shrink-0">+{tokens.length - 2}</span>}
                  <ChevronDown size={12} className="shrink-0" />
                </>
              ) : (
                <>
                  <Plus size={12} strokeWidth={2.5} />
                  Filter
                </>
              )}
            </button>
          </Popover.Trigger>
        </Tip>
        <Popover.Portal>
          <Popover.Content
            align="end"
            sideOffset={8}
            className={cx(MENU, 'max-h-[var(--radix-popover-content-available-height)] w-[260px] overflow-y-auto')}
            onOpenAutoFocus={(e) => e.preventDefault()}
          >
            {tokens.length > 0 && (
              <div className="flex items-baseline justify-between px-2 pt-1 pb-1.5 text-[12px] text-ink-3">
                {tokens.length === 1 ? '1 filter on' : `${tokens.length} filters on`}
                <button type="button" onClick={() => tokens.forEach((t) => t.remove())} className="font-medium text-accent-text hover:underline">
                  Clear all
                </button>
              </div>
            )}
            <div className={SECTION}>Whose work</div>
            <MenuRow on={mine} onClick={() => onScope('me')}>
              Your work
            </MenuRow>
            {other && <MenuRow on>{scope.label}</MenuRow>}
            <MenuRow on={scopeKey === 'unassigned'} onClick={() => onScope('unassigned')}>
              Unassigned
            </MenuRow>
            <MenuRow on={scopeKey === 'all'} onClick={() => onScope('all')}>
              Everyone
            </MenuRow>
            <div className="px-2 pt-0.5 pb-1 pl-[30px] text-[11.5px] text-ink-3">Someone else's: the people picker at the top</div>
            <div className="mx-1 my-1.5 h-px bg-line" />
            <div className={SECTION}>Show</div>
            {filters.group && (
              <MenuRow on onClick={() => setFilter('group', null)} title="Click to show every feature">
                {groupLabel || 'One feature'}
              </MenuRow>
            )}
            <MenuRow on={filters.hideDone} onClick={() => setFilter('hideDone', !filters.hideDone)}>
              Hide done
            </MenuRow>
            {(anyParked || filters.hideParked) && (
              <MenuRow on={filters.hideParked} onClick={() => setFilter('hideParked', !filters.hideParked)}>
                Hide parked
              </MenuRow>
            )}
            {usePriority && (
              <MenuRow on={filters.hideNice} onClick={() => setFilter('hideNice', !filters.hideNice)} title="Hides priority 4 items and the work under them">
                Hide nice-to-haves
              </MenuRow>
            )}
            {(readyCount > 0 || filters.readyClose) && (
              <MenuRow on={!!filters.readyClose} onClick={() => setFilter('readyClose', !filters.readyClose)} right={readyCount || null} title="Open items with everything under them done">
                Ready to close
              </MenuRow>
            )}
            {(stats.unattached > 0 || filters.needsDrive) && (
              <MenuRow on={filters.needsDrive} onClick={() => setFilter('needsDrive', !filters.needsDrive)} right={stats.unattached || null}>
                Drive files to attach
              </MenuRow>
            )}
            {tagRows.length > 0 && (
              <>
                <div className="mx-1 my-1.5 h-px bg-line" />
                <div className={SECTION}>Tags</div>
                {tagRows.map(([t, n]) => (
                  <MenuRow key={t} on={tagsOn.includes(t)} onClick={() => setTags(tagsOn.includes(t) ? tagsOn.filter((x) => x !== t) : [...tagsOn, t])} right={n}>
                    {t}
                  </MenuRow>
                ))}
              </>
            )}
            {columns.length > 0 && (
              <>
                <div className="mx-1 my-1.5 h-px bg-line" />
                <div className={cx(SECTION, 'flex items-baseline justify-between')}>
                  Status
                  {statuses.length + picked.length > 0 && (
                    <button
                      type="button"
                      onClick={() => (setStatuses([]), setStates([]))}
                      className="text-[11.5px] font-medium tracking-normal text-accent-text normal-case hover:underline"
                    >
                      Clear
                    </button>
                  )}
                </div>
                {columns.map((c, i) => (
                  <Fragment key={c.name + i}>
                    <MenuRow on={statuses.includes(i)} onClick={() => toggleStatus(i)} right={stats.byColumn?.[i] || 0}>
                      {c.name}
                    </MenuRow>
                    {statesIn(stats.columnStates?.[i], i).map(({ st, n }) => (
                      <MenuRow key={st} dot={colorOf(st)} on={picked.includes(st)} onClick={() => toggleState(st)} right={n}>
                        {st}
                      </MenuRow>
                    ))}
                  </Fragment>
                ))}
                {loose.length > 0 && (
                  <>
                    <div className="px-2 pt-1.5 pb-0.5 pl-[30px] text-[11.5px] text-ink-3">In no column</div>
                    {loose.map(({ st, n }) => (
                      <MenuRow key={st} dot={colorOf(st)} on={picked.includes(st)} onClick={() => toggleState(st)} right={n}>
                        {st}
                      </MenuRow>
                    ))}
                  </>
                )}
              </>
            )}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}

const TOP_LABEL = { epic: 'by Epic', feature: 'by Feature', story: 'by Story' };
const TOP_OPTIONS = TREE_TOPS.map((t) => ({ id: t.id, label: TOP_LABEL[t.id], hint: t.tip }));

/** A small "by ..." menu: the choice as a chip, and each option with a line on what it does. options: [{ id, label, hint }]. */
export function ByMenu({ value, onChange, options, tip }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tip content={tip}>
        <Popover.Trigger asChild>
          <button
            type="button"
            className="flex h-[22px] items-center gap-0.5 rounded-md bg-sunken pr-1 pl-1.5 text-[12px] font-medium tracking-normal text-ink-2 normal-case transition-colors hover:text-ink data-[state=open]:text-ink"
          >
            {(options.find((o) => o.id === value) || options[0]).label}
            <ChevronDown size={12} />
          </button>
        </Popover.Trigger>
      </Tip>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} className={cx(MENU, 'w-[300px]')}>
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              aria-pressed={value === o.id}
              onClick={() => (onChange(o.id), setOpen(false))}
              className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-hover focus-visible:bg-hover"
            >
              <span className="flex w-3.5 shrink-0 justify-center pt-0.5 text-accent-text">{value === o.id && <Check size={14} strokeWidth={2.5} />}</span>
              <span className="min-w-0">
                <span className="block">{o.label}</span>
                {o.hint && <span className="block text-[11.5px] leading-snug text-ink-3">{o.hint}</span>}
              </span>
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Where the tree starts (Epics, Features or stories), as a small menu in the WORK ITEM column header. */
export function TreeTopMenu({ value, onChange }) {
  return <ByMenu value={value} onChange={onChange} options={TOP_OPTIONS} tip="Where the tree starts" />;
}

/** The columns the Tree can show beside the work items, and which are on until changed. */
export const TREE_COLUMNS = [
  { id: 'order', label: 'Order', on: false },
  { id: 'drive', label: 'Drive files', on: true },
  // Only in the Backlog and Everything, where items come from more than one iteration.
  { id: 'iteration', label: 'Iteration', on: true },
  { id: 'state', label: 'State', on: true },
  { id: 'assigned', label: 'Assigned to', on: true },
];

const COLUMNS_EVENT = 'sprintdesk:tree-columns';
const readColumns = () => ({ ...Object.fromEntries(TREE_COLUMNS.map((c) => [c.id, c.on])), ...load('treeColumns', {}) });

/** The Tree's chosen columns, remembered: [picked, pick]. Shared, so the sprint pane numbers its items while Order is on. */
export function useTreeColumns() {
  const [picked, setPicked] = useState(readColumns);
  useEffect(() => {
    const on = () => setPicked(readColumns());
    window.addEventListener(COLUMNS_EVENT, on);
    return () => window.removeEventListener(COLUMNS_EVENT, on);
  }, []);
  const pick = (v) => (save('treeColumns', v), window.dispatchEvent(new Event(COLUMNS_EVENT)));
  return [picked, pick];
}

/**
 * The Tree header's Columns button: a check per column. `hints` add a note on the right of a row ("None here");
 * columns in `hidden` don't apply to this view and aren't offered.
 */
export function TreeColumnsMenu({ value, onChange, open, onOpenChange, hints = {}, hidden = [] }) {
  const { dev, showSessions, setShowSessions } = useApp();
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <IconButton label="Columns" className="size-[22px]" active={open}>
          <Columns3 size={14} />
        </IconButton>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className={cx(MENU, 'w-[230px]')} onOpenAutoFocus={(e) => e.preventDefault()}>
          <div className={SECTION}>Columns</div>
          {TREE_COLUMNS.filter((c) => !hidden.includes(c.id)).map((c) => (
            <MenuRow key={c.id} on={value[c.id]} right={hints[c.id]} onClick={() => onChange({ ...value, [c.id]: !value[c.id] })}>
              {c.label}
            </MenuRow>
          ))}
          {dev && (
            <>
              <div className={cx(SECTION, 'mt-1 border-t border-line pt-2')}>Show</div>
              {/* On rows and on cards. Off for sharing your screen, say. */}
              <MenuRow on={showSessions} onClick={() => setShowSessions(!showSessions)}>
                Claude sessions
              </MenuRow>
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
