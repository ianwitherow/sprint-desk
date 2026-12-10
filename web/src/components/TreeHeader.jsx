import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Check, ChevronDown, Columns3, Paperclip, Plus, Search, X } from 'lucide-react';
import { cx } from '../lib/util.js';
import { TREE_TOPS } from '../lib/workitems.js';
import { IconButton, Tip } from './ui.jsx';

const MENU = 'glass-panel z-[80] rounded-xl border border-line-strong p-1.5 text-[13px] text-ink shadow-2xl shadow-black/20 data-[state=open]:animate-rise';
const SECTION = 'px-2 pt-1.5 pb-1 text-[10.5px] font-semibold tracking-[0.12em] text-ink-3 uppercase';

/** One row of a filter menu: a check when it's on, the label, and anything on the right (a count, a hint). */
function MenuRow({ on, onClick, children, right, title }) {
  return (
    <button
      type="button"
      aria-pressed={!!on}
      title={title}
      onClick={onClick}
      className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left hover:bg-hover focus-visible:bg-hover"
    >
      <span className="flex w-3.5 shrink-0 justify-center text-accent-text">{on && <Check size={14} strokeWidth={2.5} />}</span>
      {/* The label and the smaller count share a baseline. */}
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate">{children}</span>
        {right != null && <span className="shrink-0 text-[11.5px] text-ink-3 tabular-nums">{right}</span>}
      </span>
    </button>
  );
}

/** An active filter inside the field, with an x to take it off. */
function Token({ label, tip, warn, icon: Icon, onRemove }) {
  const token = (
    <span
      className={cx(
        'inline-flex h-[22px] min-w-0 items-center gap-1 rounded-full border pr-0.5 pl-2 text-[12px] font-medium whitespace-nowrap',
        warn ? 'border-warn/50 bg-warn-soft text-warn' : 'border-accent-text/40 bg-accent-soft text-accent-text',
      )}
    >
      {Icon && <Icon size={12} className="shrink-0" />}
      <span className="truncate">{label}</span>
      <button
        type="button"
        aria-label={`Remove ${label}`}
        onClick={(e) => (e.stopPropagation(), onRemove())}
        className="flex size-4 shrink-0 items-center justify-center rounded-full hover:bg-black/10 dark:hover:bg-white/10"
      >
        <X size={11} strokeWidth={2.5} />
      </button>
    </span>
  );
  return tip ? <Tip content={tip}>{token}</Tip> : token;
}

/**
 * The Tree's one filter field: the text filter, with each filter that's on as a token in it (Your work, Hide done, a
 * column...). + Filter adds them; Backspace in an empty field takes the last one off.
 */
export function TreeFilterBar({ filters, setFilter, scope, scopeKey, onScope, columns, stats, usePriority, groupLabel, searchRef, className }) {
  const [open, setOpen] = useState(false);
  const statuses = filters.column || [];
  const setStatuses = (list) => setFilter('column', list.length ? [...list].sort((a, b) => a - b) : null);
  const toggleStatus = (i) => setStatuses(statuses.includes(i) ? statuses.filter((x) => x !== i) : [...statuses, i]);
  const tokens = [
    scope.kind !== 'all' && {
      key: 'scope',
      label: scope.label,
      tip: `Only ${scope.kind === 'unassigned' ? 'unassigned items' : scope.label.toLowerCase()} and the items above them`,
      remove: () => onScope('all'),
    },
    filters.hideDone && { key: 'hideDone', label: 'Hide done', remove: () => setFilter('hideDone', false) },
    usePriority && filters.hideNice && { key: 'hideNice', label: 'Hide nice-to-haves', remove: () => setFilter('hideNice', false) },
    // One token per status picked, each taken off on its own.
    ...(filters.column || []).map((i) => ({ key: `column-${i}`, label: columns[i]?.name || 'A status', remove: () => setStatuses(statuses.filter((x) => x !== i)) })),
    filters.needsDrive && { key: 'needsDrive', label: 'Drive files to attach', icon: Paperclip, warn: true, remove: () => setFilter('needsDrive', false) },
    filters.group && { key: 'group', label: groupLabel || 'One feature', remove: () => setFilter('group', null) },
  ].filter(Boolean);
  const mine = scopeKey === 'me';
  const other = scope.kind === 'person' && !mine;

  return (
    <div
      className={cx(
        'flex h-8 min-w-0 cursor-text items-center gap-1.5 rounded-lg border border-line bg-raised/70 pr-1 pl-2.5 transition-colors hover:border-line-strong focus-within:border-accent-text/60',
        className,
      )}
      onMouseDown={(e) => e.target === e.currentTarget && (e.preventDefault(), searchRef.current?.focus())}
    >
      <Search size={14} className="pointer-events-none shrink-0 text-ink-3" />
      {tokens.map((t) => (
        <Token key={t.key} label={t.label} tip={t.tip} warn={t.warn} icon={t.icon} onRemove={t.remove} />
      ))}
      <input
        ref={searchRef}
        value={filters.text}
        onChange={(e) => setFilter('text', e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') (setFilter('text', ''), e.currentTarget.blur());
          else if (e.key === 'Backspace' && !filters.text && tokens.length) tokens[tokens.length - 1].remove();
        }}
        placeholder={tokens.length ? 'Filter' : 'Filter this sprint'}
        aria-label="Filter this sprint"
        className="h-7 w-0 min-w-[48px] flex-1 bg-transparent px-1 text-[13px] text-ink outline-none placeholder:text-ink-3"
      />
      {filters.text ? (
        <button type="button" aria-label="Clear filter" onClick={() => setFilter('text', '')} className="shrink-0 px-1 text-ink-3 hover:text-ink">
          <X size={14} />
        </button>
      ) : (
        <kbd className="pointer-events-none shrink-0">/</kbd>
      )}
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button
            type="button"
            className="flex h-6 shrink-0 items-center gap-1 rounded-md bg-sunken pr-2 pl-1.5 text-[12px] font-medium text-ink-2 transition-colors hover:text-ink data-[state=open]:text-ink"
          >
            <Plus size={12} strokeWidth={2.5} />
            Filter
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="end" sideOffset={8} className={cx(MENU, 'w-[260px]')} onOpenAutoFocus={(e) => e.preventDefault()}>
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
            <MenuRow on={filters.hideDone} onClick={() => setFilter('hideDone', !filters.hideDone)}>
              Hide done
            </MenuRow>
            {usePriority && (
              <MenuRow on={filters.hideNice} onClick={() => setFilter('hideNice', !filters.hideNice)} title="Hides priority 4 items and the work under them">
                Hide nice-to-haves
              </MenuRow>
            )}
            {(stats.unattached > 0 || filters.needsDrive) && (
              <MenuRow on={filters.needsDrive} onClick={() => setFilter('needsDrive', !filters.needsDrive)} right={stats.unattached || null}>
                Drive files to attach
              </MenuRow>
            )}
            {columns.length > 0 && (
              <>
                <div className="mx-1 my-1.5 h-px bg-line" />
                <div className={cx(SECTION, 'flex items-baseline justify-between')}>
                  Status
                  {statuses.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setStatuses([])}
                      className="text-[11.5px] font-medium tracking-normal text-accent-text normal-case hover:underline"
                    >
                      Clear
                    </button>
                  )}
                </div>
                {columns.map((c, i) => (
                  <MenuRow key={c.name + i} on={statuses.includes(i)} onClick={() => toggleStatus(i)} right={stats.byColumn?.[i] || 0}>
                    {c.name}
                  </MenuRow>
                ))}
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

/**
 * The Tree header's Columns button: a check per column. `hints` add a note on the right of a row ("None here");
 * columns in `hidden` don't apply to this view and aren't offered.
 */
export function TreeColumnsMenu({ value, onChange, open, onOpenChange, hints = {}, hidden = [] }) {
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
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
