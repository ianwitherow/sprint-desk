import { useMemo, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Command } from 'cmdk';
import { Check, ChevronLeft, ChevronRight, Copy, Maximize2, Minimize2, Pin, Plus, Tag, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  DAY_LABELS, DAYS, addWeeks, dayDate, fmtHours, hoursWord, itemKey, labelKey, quarter, rowTitle, slotOf, useAddRow, useRemoveRow, useSetCell,
  useWeek, useWeeks, weekLabel, weekOf,
} from '../lib/time.js';
import { cx, load, save } from '../lib/util.js';
import { IconButton, SectionLabel, Tip, Truncate, TypeIcon } from './ui.jsx';
import { ItemContextMenu } from './ItemContextMenu.jsx';
import { TimerButton } from './Time.jsx';

const WEEKDAYS = DAYS.slice(0, 5);

/** The sprint covering most of the week's workdays, for the summary heading. */
function sprintForWeek(iterations, week) {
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

function relativeWeeks(week) {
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

function Cell({ value, onCommit, row, col, today, ghost }) {
  const [draft, setDraft] = useState(null);
  const shown = draft ?? (value ? fmtHours(value) : '');
  const commit = () => {
    if (draft == null) return;
    const n = Number(draft);
    setDraft(null);
    if (Number.isFinite(n) && n !== (value || 0)) onCommit(Math.max(0, n));
  };
  const move = (e, dr, dc) => {
    e.preventDefault();
    commit();
    const next = e.currentTarget.closest('table').querySelector(`[data-cell="${row + dr}:${col + dc}"]`);
    next?.focus();
  };
  return (
    <td className={cx('border-t border-line p-0.5', today && 'bg-accent-soft/40')}>
      <input
        data-cell={`${row}:${col}`}
        inputMode="decimal"
        value={shown}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setDraft(e.target.value.replace(/[^\d.]/g, ''))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === 'ArrowDown') move(e, 1, 0);
          else if (e.key === 'ArrowUp') move(e, -1, 0);
          else if (e.key === 'ArrowRight' && e.target.selectionStart === e.target.value.length) move(e, 0, 1);
          else if (e.key === 'ArrowLeft' && e.target.selectionStart === 0) move(e, 0, -1);
          else if (e.key === 'Escape') {
            setDraft(null);
            e.target.blur();
          }
        }}
        placeholder={ghost ? '' : '·'}
        aria-label="Hours"
        className={cx(
          'h-8 w-full rounded-md border border-transparent bg-transparent text-center font-mono text-[13px] tabular-nums text-ink outline-none transition-colors placeholder:text-line-strong hover:border-line focus:border-accent-text focus:bg-raised',
          value > 0 && 'font-semibold',
        )}
      />
    </td>
  );
}

function AddRow({ candidates, onAdd }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const label = search.trim();
  const idMatch = label.match(/^#?(\d{3,7})$/);
  const pick = (row) => {
    onAdd(row);
    setOpen(false);
    setSearch('');
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12.5px] text-ink-3 hover:bg-hover hover:text-ink">
          <Plus size={14} /> Add item or label
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={4} className="z-[80] w-[380px] overflow-hidden rounded-xl border border-line-strong bg-raised shadow-2xl shadow-black/25 data-[state=open]:animate-rise">
          <Command loop>
            <Command.Input
              autoFocus
              value={search}
              onValueChange={setSearch}
              placeholder="Search sprint items, type #id, or a label like Meetings"
              className="h-11 w-full border-b border-line bg-transparent px-3 text-[13px] text-ink outline-none placeholder:text-ink-3"
            />
            <Command.List className="max-h-[300px] overflow-y-auto p-1.5">
              {label && !idMatch && (
                <Command.Item value={`label-${label}`} keywords={[label]} onSelect={() => pick({ key: labelKey(label), meta: { kind: 'label', label } })} className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px]">
                  <Tag size={14} className="text-ink-3" /> Add label <span className="font-medium">"{label}"</span>
                </Command.Item>
              )}
              {idMatch && (
                <Command.Item value={`id-${idMatch[1]}`} keywords={[label]} onSelect={() => pick({ key: itemKey(Number(idMatch[1])), meta: { kind: 'item', id: Number(idMatch[1]) } })} className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px]">
                  <Plus size={14} className="text-ink-3" /> Add work item <span className="font-mono">#{idMatch[1]}</span>
                </Command.Item>
              )}
              <Command.Group heading="Sprint items">
                {candidates.map((i) => (
                  <Command.Item
                    key={i.id}
                    value={`item-${i.id}`}
                    keywords={[String(i.id), i.title]}
                    onSelect={() => pick({ key: itemKey(i.id), meta: { kind: 'item', id: i.id, title: i.title, type: i.type } })}
                    className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px]"
                  >
                    <TypeIcon type={i.type} size={10} />
                    <span className="w-14 shrink-0 font-mono text-[11.5px] text-ink-2">{i.id}</span>
                    <Truncate className="">{i.title}</Truncate>
                  </Command.Item>
                ))}
              </Command.Group>
            </Command.List>
          </Command>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Summary({ rows, iterations, week }) {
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
          className="inline-flex h-7 items-center gap-1.5 rounded-md bg-ink px-2.5 text-[12px] font-medium text-bg hover:opacity-90 disabled:opacity-40"
        >
          {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="max-h-[220px] overflow-auto px-3.5 py-3 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap text-ink">
        {hasLines ? text : <span className="text-ink-3">Log some hours and the summary writes itself.</span>}
      </pre>
    </div>
  );
}

function PastWeeks({ current, onPick, vertical, limit }) {
  const all = useWeeks().data || [];
  const [more, setMore] = useState(false);
  const weeks = limit && !more ? all.slice(0, limit) : all;
  const thisWeek = weekOf();
  const max = Math.max(1, ...all.map((w) => w.total));
  if (!weeks.length) return null;
  return (
    <div>
      <SectionLabel className="mb-2">History</SectionLabel>
      <div className={cx(vertical ? 'space-y-1.5' : 'flex gap-2 overflow-x-auto pb-1')}>
        {weeks.map((w) => (
          <button
            key={w.week}
            type="button"
            onClick={() => onPick(w.week)}
            className={cx(
              'shrink-0 rounded-xl border px-3 py-2 text-left transition-colors',
              vertical ? 'block w-full' : 'w-[200px]',
              w.week === current ? 'border-accent-text/60 bg-accent-soft/40' : 'border-line bg-raised/60 hover:border-line-strong',
            )}
          >
            <div className="flex items-baseline gap-2">
              <span className="text-[12.5px] font-medium text-ink">{w.week === thisWeek ? 'This week' : weekLabel(w.week)}</span>
              <span className="ml-auto font-mono text-[12px] text-ink-2">{fmtHours(w.total)}h</span>
            </div>
            <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-line">
              <div className="h-full rounded-full bg-ink-3" style={{ width: `${(w.total / max) * 100}%` }} />
            </div>
            <div className="mt-1.5 space-y-0.5">
              {w.items.slice(0, vertical ? 5 : 2).map((i) => (
                <div key={i.key} className="flex gap-1.5 text-[11.5px] text-ink-3">
                  <Truncate className="min-w-0 flex-1">{i.title}</Truncate>
                  <span className="shrink-0 font-mono">{fmtHours(i.hours)}</span>
                </div>
              ))}
              {w.items.length > (vertical ? 5 : 2) && <div className="text-[11px] text-ink-3">+{w.items.length - (vertical ? 5 : 2)} more</div>}
            </div>
          </button>
        ))}
      </div>
      {limit && all.length > limit && (
        <button type="button" onClick={() => setMore((m) => !m)} className="mt-2 text-[12px] text-ink-3 hover:text-ink">
          {more ? 'Show fewer weeks' : `${all.length - limit} older weeks`}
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
  const [weekend, setWeekend] = useState(() => load('showWeekend', false));
  const rows = q.data?.rows || [];
  const isThisWeek = week === weekOf();
  const todaySlot = isThisWeek ? slotOf() : null;
  const hasWeekendHours = rows.some((r) => r.hours.sat || r.hours.sun);
  const slots = [...WEEKDAYS, ...(weekend || hasWeekendHours ? ['sat', 'sun'] : []), 'any'];
  const total = rows.reduce((a, r) => a + r.total, 0);

  // Pinned items appear as empty rows this week so time can be entered without adding them first.
  const ghosts = isThisWeek ? pinnedIds.filter((id) => !rows.some((r) => r.key === itemKey(id))) : [];
  const allRows = [
    ...rows.map((r) => ({ ...r, ghost: false })),
    ...ghosts.map((id) => {
      const i = lookupItem(id);
      return { key: itemKey(id), meta: i ? { kind: 'item', id, title: i.title, type: i.type } : { kind: 'item', id }, hours: {}, total: 0, ghost: true };
    }),
  ];
  const dayTotal = (s) => rows.reduce((a, r) => a + (r.hours[s] || 0), 0);

  const commit = (row, slot, hours) =>
    setCell.mutate(
      { week, key: row.key, slot, hours, meta: row.ghost ? row.meta : undefined },
      { onError: (e) => toast.error("Couldn't save hours", { description: e.message }) },
    );

  const full = layout === 'full';
  const grid = (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] border-separate border-spacing-0">
        <thead>
          <tr className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-3">
            <th className="sticky left-0 bg-panel py-2 pr-2 text-left font-semibold">Item</th>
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
          {allRows.map((r, ri) => {
            const m = r.meta || {};
            const isLabel = r.key.startsWith('label:');
            const id = m.id || (isLabel ? null : Number(r.key.slice(3)));
            const live = id ? lookupItem(id) : null;
            const type = m.type || live?.type;
            const title = live?.title || rowTitle(r);
            return (
              <ItemContextMenu key={r.key} item={id ? live || { id, title, type } : null}>
              <tr className={cx('group', r.ghost && 'opacity-60 focus-within:opacity-100 hover:opacity-100')}>
                <td className="sticky left-0 max-w-[340px] border-t border-line bg-panel py-1 pr-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {isLabel ? <Tag size={13} className="ml-1 shrink-0 text-ink-3" /> : <TypeIcon type={type} size={10} />}
                    {id && <span className="shrink-0 font-mono text-[11px] text-ink-2">{id}</span>}
                    <Truncate
                      as="button"
                      type="button"
                      onClick={() => id && onOpen(id)}
                      className={cx('min-w-0 text-left text-[13px] text-ink', id && 'hover:underline')}
                    >
                      {title}
                    </Truncate>
                    {pinnedIds.includes(id) && <Pin size={11} className="shrink-0 -rotate-45 text-ink-3" />}
                  </div>
                </td>
                {slots.map((s, ci) => (
                  <Cell key={s} value={r.hours[s]} row={ri} col={ci} today={s === todaySlot} ghost={r.ghost} onCommit={(h) => commit(r, s, h)} />
                ))}
                <td className="border-t border-line py-1 pr-3 text-right font-mono text-[13px] font-semibold tabular-nums text-ink">{r.total ? fmtHours(r.total) : ''}</td>
                <td className="border-t border-line py-1">
                  <div className="flex items-center justify-end gap-0.5">
                    {isThisWeek && <TimerButton rowKey={r.key} meta={r.meta} compact />}
                    {!r.ghost && (
                      <IconButton
                        label="Remove row from this week"
                        className="size-7 opacity-0 group-hover:opacity-100"
                        onClick={() =>
                          r.total === 0 || window.confirm(`Remove ${fmtHours(r.total)}h logged on "${title}" this week?`)
                            ? removeRow.mutate({ week, key: r.key })
                            : null
                        }
                      >
                        <Trash2 size={13} />
                      </IconButton>
                    )}
                  </div>
                </td>
              </tr>
              </ItemContextMenu>
            );
          })}
          {!allRows.length && (
            <tr>
              <td colSpan={slots.length + 3} className="border-t border-line py-8 text-center text-[13px] text-ink-3">
                Nothing logged {isThisWeek ? 'yet this week' : 'this week'}. Pin items to Now, start a timer, or add a row below.
              </td>
            </tr>
          )}
        </tbody>
        <tfoot>
          <tr>
            <td className="sticky left-0 border-t border-line-strong bg-panel py-2 pr-2 text-[10.5px] font-semibold tracking-[0.12em] text-ink-3 uppercase">Total</td>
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
      <div className="mt-1">
        <AddRow
          candidates={sprintItems}
          onAdd={(row) => addRow.mutate({ week, ...row }, { onError: (e) => toast.error("Couldn't add row", { description: e.message }) })}
        />
      </div>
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
        <label className="flex cursor-pointer items-center gap-1.5 text-[12px] text-ink-3 hover:text-ink">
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
          <div className="font-display text-[26px] leading-none font-medium tabular-nums">{fmtHours(total)}h</div>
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
          <div className="min-h-0 overflow-y-auto">{grid}</div>
          <div className="min-h-0 space-y-5 overflow-y-auto">
            <Summary rows={rows} iterations={iterations} week={week} />
            <PastWeeks current={week} onPick={setWeek} vertical />
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-6 pt-4 pb-6">
      {header}
      {grid}
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_280px]">
        <Summary rows={rows} iterations={iterations} week={week} />
        <PastWeeks current={week} onPick={setWeek} vertical limit={4} />
      </div>
    </div>
  );
}
