import { Fragment, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Command } from 'cmdk';
import { CalendarClock, Check, ChevronRight, Copy, Grid3x3, History, Plus, Search, Tag, Timer, Trash2, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { record } from '../lib/undo.js';
import { DAY_LABELS, DAYS, addWeeks, dayDate, fmtHM, fmtHours, itemKey, labelKey, recordLogged, slotOf, useAdjust, useCopyRows, useEntries, useEntryActions, useWeek, useWeeks, weekOf } from '../lib/time.js';
import { useDebounced, useFind } from '../lib/api.js';
import { cx, plural } from '../lib/util.js';
import { opensItem } from '../lib/newTab.js';
import { ItemContextMenu } from './ItemContextMenu.jsx';
import { Button, CopyId, Empty, IconButton, ItemLink, Skeleton, Tip, Truncate, TypeIcon, useApp, CloseX } from './ui.jsx';
import { TimeField } from './DateTime.jsx';
import { MathInput } from './MathInput.jsx';
import { evalMath } from '../lib/math.js';

export const SOURCES = {
  timer: { label: 'Timer', icon: Timer },
  checkin: { label: 'Check-in', icon: CalendarClock },
  quick: { label: 'Quick log', icon: Zap },
  grid: { label: 'Grid edit', icon: Grid3x3 },
  earlier: { label: 'Earlier', icon: History, tip: 'Logged before individual entries were kept' },
};
const QUICK = [0.25, 0.5, 1, 2, 4];
const ENTRY_DRAG = 'application/x-sprintdesk-entries';
const clock = (d) => new Date(d).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
/** "9:30-10:44 AM", or "8:00 AM-12:00 PM" when the range crosses noon. */
export function range(a, b) {
  const [x, y] = [clock(a), clock(b)];
  const [xt, xm] = x.split(' ');
  const [yt, ym] = y.split(' ');
  return xm && xm === ym ? `${xt}–${yt} ${ym}` : `${x}–${y}`;
}

/** Back-to-back entries for the same row, in order: runs of one or more. */
function runs(list) {
  const out = [];
  for (const e of list) {
    const last = out[out.length - 1];
    if (last && last[0].key === e.key) last.push(e);
    else out.push([e]);
  }
  return out;
}

/** A deleted entry can be restored; deleting it again only works for one the log still lists by id. */
function recordDelete(entry, remove, restore) {
  record(
    `Deleted ${fmtHours(entry.hours)}h`,
    { undo: () => restore.mutate(entry), redo: entry.source === 'earlier' ? null : () => remove.mutate(entry.id) },
    {},
  );
}

function InlineInput({ initial, onDone, placeholder, className, mono }) {
  const [value, setValue] = useState(initial);
  const Field = mono ? MathInput : 'input';
  const valueProps = mono ? { onValue: setValue } : { onChange: (e) => setValue(e.target.value), onFocus: (e) => e.target.select() };
  return (
    <Field
      autoFocus
      value={value}
      {...valueProps}
      onBlur={() => onDone(value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onDone(value);
        if (e.key === 'Escape') onDone(null);
      }}
      placeholder={placeholder}
      className={cx('rounded-md border border-line-strong bg-raised px-2 text-ink outline-none focus:border-accent-text', mono && 'font-mono', className)}
    />
  );
}

const pad = (n) => String(n).padStart(2, '0');
const hhmm = (iso) => (iso ? `${pad(new Date(iso).getHours())}:${pad(new Date(iso).getMinutes())}` : '');

/** Edits how, when and how long an entry is, or deletes it; opens from the entry's left column. */
export function EntryEditor({ entry, week, children, align = 'start', side }) {
  const { update, remove, restore } = useEntryActions();
  const [open, setOpen] = useState(false);
  const firstSlot = entry.changes.find((c) => c.week === week)?.slot || 'any';
  const [source, setSource] = useState(entry.source);
  const [day, setDay] = useState(firstSlot);
  const [start, setStart] = useState(hhmm(entry.start));
  const [end, setEnd] = useState(hhmm(entry.end));
  const [hours, setHours] = useState(String(entry.hours));
  const reset = () => {
    setSource(entry.source);
    setDay(firstSlot);
    setStart(hhmm(entry.start));
    setEnd(hhmm(entry.end));
    setHours(String(entry.hours));
  };
  const at = (t) => {
    const [h, m] = t.split(':').map(Number);
    const base = dayDate(week, day === 'any' ? 'mon' : day);
    base.setHours(h, m, 0, 0);
    return base;
  };
  const ranged = !!(start && end);
  const unchanged = ranged && entry.start && start === hhmm(entry.start) && end === hhmm(entry.end) && day === firstSlot;
  const rangeStart = unchanged ? new Date(entry.start) : ranged ? at(start) : null;
  const rangeEnd = unchanged ? new Date(entry.end) : ranged ? at(end) : null;
  const rangeHours = ranged ? Math.round(((rangeEnd - rangeStart) / 3600000) * 100) / 100 : null;
  const before = { source: entry.source, ...(entry.start ? { start: entry.start, end: entry.end } : { start: null, slot: firstSlot, hours: entry.hours }) };

  const save = (e) => {
    e.preventDefault();
    if (ranged && !(rangeHours > 0)) return toast.error('The end time must be after the start.');
    const body = ranged ? { source, start: rangeStart.toISOString(), end: rangeEnd.toISOString() } : { source, start: null, slot: day, hours: Math.max(0, evalMath(hours) || 0) };
    update.mutate(
      { id: entry.id, ...body },
      {
        onSuccess: () => {
          setOpen(false);
          record('Edited an entry', { undo: () => update.mutate({ id: entry.id, ...before }), redo: () => update.mutate({ id: entry.id, ...body }) }, { title: 'Entry updated' });
        },
        onError: (err) => toast.error("Couldn't update the entry", { description: err.message }),
      },
    );
  };
  const field = 'h-8 rounded-lg border border-line-strong bg-panel px-2 text-[12.5px] text-ink outline-none focus:border-accent-text';
  return (
    <Popover.Root open={open} onOpenChange={(o) => (setOpen(o), o && reset())}>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align={align} side={side} sideOffset={6} className="z-[80] w-[340px] rounded-xl border border-line-strong bg-raised p-3 shadow-2xl shadow-black/25 data-[state=open]:animate-rise">
          <form onSubmit={save} className="space-y-2.5 text-[12.5px]">
            <div className="flex items-center text-[10.5px] font-semibold tracking-[0.12em] text-ink-3 uppercase">
              Time entry
              <Popover.Close asChild>
                <CloseX small className="-my-1 -mr-1 ml-auto" />
              </Popover.Close>
            </div>
            <label className="flex items-center gap-2">
              <span className="w-12 shrink-0 text-ink-3">How</span>
              <select value={source} onChange={(e) => setSource(e.target.value)} className={cx(field, 'flex-1')}>
                {['timer', 'checkin', 'quick', 'grid'].map((k) => (
                  <option key={k} value={k}>
                    {SOURCES[k].label}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex items-center gap-2">
              <span className="w-12 shrink-0 text-ink-3">Day</span>
              <div role="radiogroup" aria-label="Day" className="flex flex-1 rounded-lg border border-line bg-sunken p-0.5">
                {[...DAYS.slice(0, 5), ...(['sat', 'sun', 'any'].includes(firstSlot) ? [firstSlot] : [])].map((k) => (
                  <Tip key={k} content={k === 'any' ? 'Any day this week' : dayDate(week, k).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={day === k}
                      disabled={ranged && k === 'any'}
                      onClick={() => setDay(k)}
                      className={cx(
                        'h-7 flex-1 rounded-md text-[12px] font-medium transition-colors disabled:opacity-35',
                        day === k ? 'bg-raised text-ink shadow-sm' : 'text-ink-3 hover:text-ink',
                      )}
                    >
                      {k === 'any' ? 'Any' : DAY_LABELS[k].slice(0, 2)}
                    </button>
                  </Tip>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-12 shrink-0 text-ink-3">Time</span>
              <TimeField value={start} onChange={setStart} step={5} aria-label="Start time" className="w-[112px] shrink-0" />
              <span className="flex-1 text-center text-ink-3">–</span>
              <TimeField value={end} onChange={setEnd} step={5} aria-label="End time" className="w-[112px] shrink-0" />
            </div>
            <div className="flex items-center gap-2">
              <span className="w-12 shrink-0 text-ink-3">Hours</span>
              {ranged ? (
                <span className="font-mono text-ink">{rangeHours > 0 ? `${fmtHours(rangeHours)}h` : '–'}</span>
              ) : (
                <MathInput value={hours} onValue={setHours} aria-label="Hours" className={cx(field, 'w-20 font-mono')} />
              )}
              {(start || end) && (
                <button type="button" onClick={() => (setStart(''), setEnd(''))} className="ml-auto text-[12px] text-ink-3 hover:text-ink">
                  Clear times
                </button>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-line pt-2.5">
              <Button
                  size="sm"
                  variant="ghost"
                  className="mr-auto text-danger hover:text-danger"
                  onClick={() =>
                    remove.mutate(entry.id, {
                      onSuccess: (gone) => {
                        setOpen(false);
                        recordDelete(gone, remove, restore);
                      },
                      onError: (err) => toast.error("Couldn't delete the entry", { description: err.message }),
                    })
                  }
                >
                  <Trash2 size={13} /> Delete
                </Button>
              <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button size="sm" variant="primary" type="submit" disabled={update.isPending}>
                Save
              </Button>
            </div>
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * Logging time to a day: pick what you worked on from one list (filter it, type a #number, or a new label), how long,
 * and an optional note. Suggestions come first: Now, what's logged this week, Next, then labels you've used.
 */
function LogForm({ day, week, candidates, lookupItem, onCancel }) {
  const { team, focusLane } = useApp();
  const adjust = useAdjust();
  const { note: saveNote } = useEntryActions();
  const rows = useWeek(week).data?.rows || [];
  const weeks = useWeeks().data || [];
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState(null);
  // Once something is picked the list folds away to one row; Change brings it back.
  const [choosing, setChoosing] = useState(true);
  const [showRest, setShowRest] = useState(false);
  const noteRef = useRef(null);
  const [amount, setAmount] = useState(0.5);
  const [custom, setCustom] = useState('');
  const [note, setNote] = useState('');
  const text = query.trim();
  const lower = text.toLowerCase().replace(/^#/, '');
  const q = useDebounced(text, 250);
  const idMatch = text.match(/^#?(\d{3,7})$/);
  const remote = useFind(q.length >= 3 && !idMatch ? q : '', team);
  const hours = custom ? evalMath(custom) : amount;

  // Suggestions, each once: Now, logged this week (most first), Next.
  const total = new Map(rows.map((r) => [r.key, r.total]));
  const loggedText = (key) => (total.get(key) ? `${fmtHM(total.get(key))} this week` : null);
  const asItem = (i, why) => ({ key: itemKey(i.id), id: i.id, title: i.title || `#${i.id}`, type: i.type, why });
  const find = (id) => lookupItem(id) || candidates.find((c) => c.id === id) || null;
  const lane = (want) => [...(focusLane || [])].filter(([, l]) => l === want).map(([id]) => id);
  const suggested = [];
  const seen = new Set();
  const push = (t) => t && !seen.has(t.key) && (seen.add(t.key), suggested.push(t));
  for (const id of lane('now')) find(id) && push(asItem(find(id), ['Now', loggedText(itemKey(id))].filter(Boolean).join(' · ')));
  for (const r of rows.filter((r) => r.total > 0 && r.key.startsWith('wi:')).sort((a, b) => b.total - a.total)) {
    const id = Number(r.key.slice(3));
    push(asItem(find(id) || { id, title: r.meta?.title, type: r.meta?.type }, loggedText(r.key)));
  }
  for (const id of lane('next')) find(id) && push(asItem(find(id), ['Next', loggedText(itemKey(id))].filter(Boolean).join(' · ')));
  // Rows on the week with nothing logged yet (added in the grid, or copied from an earlier week).
  for (const r of rows.filter((r) => !r.total && r.key.startsWith('wi:'))) {
    const id = Number(r.key.slice(3));
    push(asItem(find(id) || { id, title: r.meta?.title, type: r.meta?.type }, 'On this week'));
  }
  // Labels: this week's, then ones used before.
  const labels = new Map();
  const asLabel = (key, label, why) => ({ key, label: true, title: label, why });
  for (const r of rows) if (r.key.startsWith('label:')) labels.set(r.key, asLabel(r.key, r.meta?.label || r.key.slice(6), loggedText(r.key) || 'label'));
  for (const w of weeks) for (const i of w.items) if (i.key.startsWith('label:') && !labels.has(i.key)) labels.set(i.key, asLabel(i.key, i.title, 'label'));

  const matches = (t) => !lower || `${t.id || ''} ${t.title}`.toLowerCase().includes(lower);
  const top = suggested.filter(matches);
  const labelRows = [...labels.values()].filter(matches).slice(0, text ? 8 : 3);
  const sprintIds = new Set(candidates.map((c) => c.id));
  const rest = candidates.filter((i) => !seen.has(itemKey(i.id))).map((i) => asItem(i, i.state)).filter(matches);
  const restRows = text || showRest || !top.length ? rest.slice(0, 40) : [];
  const far = q.length >= 3 && !idMatch ? (remote.data?.matches || []).filter((m) => !seen.has(itemKey(m.id)) && !sprintIds.has(m.id)).slice(0, 8).map((m) => asItem(m, 'not in the sprint')) : [];
  const shown = [...top, ...labelRows, ...restRows, ...far];
  const byNumber = idMatch && !shown.some((t) => t.id === Number(idMatch[1])) ? asItem({ id: Number(idMatch[1]) }, 'by number') : null;
  // A new label, unless one is already called that (its key, or its name since a rename).
  const sameLabel = text && (labels.get(labelKey(text)) || [...labels.values()].find((l) => l.title.toLowerCase() === text.toLowerCase()));
  const newLabel = text && !idMatch && !sameLabel ? { ...asLabel(labelKey(text), text, 'new label'), fresh: true } : null;
  if (sameLabel && !labelRows.includes(sameLabel)) labelRows.unshift(sameLabel);

  // Nothing picked yet: the first suggestion. A pick stays on top while you filter for something else.
  const target = picked || suggested[0] || null;
  const pinnedPick = target && ![...shown, byNumber, newLabel].some((t) => t?.key === target.key) ? target : null;

  const log = (t = target) => {
    if (!t || !(hours > 0)) return;
    const meta = t.label ? (t.fresh ? { kind: 'label', label: t.title } : undefined) : { kind: 'item', id: t.id, title: t.title, type: t.type };
    adjust.mutate(
      { key: t.key, meta, changes: [{ week, slot: day, delta: hours }] },
      {
        onSuccess: (r) => {
          if (note.trim() && r?.entryId) saveNote.mutate({ id: r.entryId, note: note.trim() });
          recordLogged(adjust, { key: t.key, meta, changes: [{ week, slot: day, delta: hours }], entryId: r?.entryId }, `Logged ${fmtHours(hours)}h on ${DAY_LABELS[day]} on ${t.title}`, {
            title: `Logged ${fmtHours(hours)}h on ${DAY_LABELS[day]}`,
            description: t.title,
          });
          onCancel();
        },
        onError: (err) => toast.error("Couldn't log time", { description: err.message }),
      },
    );
  };
  const pick = (t) => {
    setPicked(t);
    setQuery('');
    setChoosing(false);
    // On to the note; Enter there logs it.
    setTimeout(() => noteRef.current?.focus());
  };
  // The check, icon, number, title and reason. The text is different sizes: it shares a baseline.
  const targetBody = (t, on, end) => (
    <>
      <span className="flex w-3.5 shrink-0 justify-center text-accent-text">{on && <Check size={14} strokeWidth={2.5} />}</span>
      {t.label ? <Tag size={13} className="shrink-0 text-ink-3" /> : <TypeIcon type={t.type} size={10} tip={false} />}
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        {t.id && <span className="wi-id shrink-0 font-mono text-[11px] text-ink-3 tabular-nums">{t.id}</span>}
        <span className={cx('min-w-0 flex-1 truncate text-ink', on && 'font-medium')}>{t.title}</span>
        {t.why && <span className="shrink-0 text-[11.5px] text-ink-3">{t.why}</span>}
        {end}
      </span>
    </>
  );
  const row = (t) => {
    const on = target?.key === t.key;
    return (
      <Command.Item
        key={t.key}
        value={t.key}
        onSelect={() => pick(t)}
        className={cx('flex h-8 cursor-pointer items-center gap-2 rounded-lg px-2 text-[13px]', on ? 'bg-accent-soft' : 'data-[selected=true]:bg-hover')}
      >
        {targetBody(t, on)}
      </Command.Item>
    );
  };

  return (
    <form
      onSubmit={(e) => (e.preventDefault(), log())}
      onKeyDown={(e) => !e.defaultPrevented && e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (e.preventDefault(), log())}
      className="shadow-card mt-2 space-y-3 rounded-xl border border-line border-l-[3px] border-l-accent bg-raised p-3"
    >
      <div className="text-[12px] font-medium text-ink-2">Log time to {DAY_LABELS[day]}</div>
      {picked && !choosing ? (
        <button
          type="button"
          onClick={() => setChoosing(true)}
          aria-label={`Logging to ${picked.title}. Change`}
          className="group flex h-10 w-full items-center gap-2 rounded-lg border border-line-strong bg-panel px-2.5 text-left text-[13px] transition-colors hover:border-accent-text/60 focus-visible:border-accent-text/60 focus-visible:outline-none"
        >
          {targetBody(picked, true, <span className="shrink-0 text-[12px] font-medium text-accent-text group-hover:underline">Change</span>)}
        </button>
      ) : (
        <Command
          shouldFilter={false}
          loop
          // Ctrl/Cmd+Enter in the list logs to what's picked; cmdk would otherwise pick the highlighted row first.
          onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (e.preventDefault(), log())}
          className="overflow-hidden rounded-lg border border-line-strong bg-panel focus-within:border-accent-text/60">
          <div className="flex items-center gap-2 border-b border-line px-2.5">
            <Search size={13} className="shrink-0 text-ink-3" />
            <Command.Input
              autoFocus
              value={query}
              onValueChange={setQuery}
              // Escape clears the filter, then goes back to what was picked.
              onKeyDown={(e) => e.key === 'Escape' && (query || picked) && (e.preventDefault(), e.stopPropagation(), query ? setQuery('') : setChoosing(false))}
              placeholder="What did you work on? Filter, type a #number, or a new label"
              className="h-9 min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-3"
            />
          </div>
          <Command.List className="max-h-[264px] overflow-y-auto p-1">
            <Command.Empty className="px-3 py-3 text-center text-[12.5px] text-ink-3">{remote.isFetching ? 'Searching...' : 'Nothing matches.'}</Command.Empty>
            {(pinnedPick || byNumber || newLabel) && (
              <Command.Group>
                {pinnedPick && row(pinnedPick)}
                {byNumber && row(byNumber)}
                {newLabel && row(newLabel)}
              </Command.Group>
            )}
            {top.length > 0 && <Command.Group heading="Suggested">{top.map(row)}</Command.Group>}
            {labelRows.length > 0 && <Command.Group heading="Labels">{labelRows.map(row)}</Command.Group>}
            {restRows.length > 0 && <Command.Group heading="Rest of the sprint">{restRows.map(row)}</Command.Group>}
            {!restRows.length && rest.length > 0 && (
              <Command.Item value="show-rest" onSelect={() => setShowRest(true)} className="flex h-8 cursor-pointer items-center gap-2 rounded-lg px-2 text-[12.5px] text-ink-3 data-[selected=true]:bg-hover">
                <span className="w-3.5 shrink-0" />
                <ChevronRight size={13} /> {rest.length} more from the sprint
              </Command.Item>
            )}
            {far.length > 0 && <Command.Group heading="Elsewhere in the project">{far.map(row)}</Command.Group>}
          </Command.List>
        </Command>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <div role="radiogroup" aria-label="Hours" className="inline-flex rounded-lg border border-line bg-sunken p-0.5">
          {QUICK.map((h) => (
            <button
              key={h}
              type="button"
              role="radio"
              aria-checked={!custom && amount === h}
              onClick={() => (setAmount(h), setCustom(''))}
              className={cx('h-7 rounded-md px-2.5 font-mono text-[12.5px] transition-colors', !custom && amount === h ? 'bg-raised text-ink shadow-sm' : 'text-ink-3 hover:text-ink')}
            >
              {fmtHours(h)}h
            </button>
          ))}
        </div>
        <MathInput
          value={custom}
          onValue={setCustom}
          placeholder="other"
          aria-label="Other amount in hours"
          className={cx('h-8 w-16 rounded-lg border bg-panel px-2 text-center font-mono text-[12.5px] text-ink outline-none placeholder:text-ink-3', custom ? 'border-accent-text' : 'border-line-strong')}
        />
        <input
          ref={noteRef}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="What did you do? (optional)"
          className="h-8 min-w-[180px] flex-1 rounded-lg border border-line-strong bg-panel px-2.5 text-[12.5px] text-ink outline-none placeholder:text-ink-3 focus:border-accent-text"
        />
        <Tip content="Ctrl+Enter from anywhere in the form">
          <Button size="sm" variant="primary" type="submit" disabled={!target || !(hours > 0)}>
            Add {hours > 0 ? `${fmtHours(hours)}h` : ''}
          </Button>
        </Tip>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** On a week with no rows yet: start it with the items the last week with hours had, without the hours. */
/**
 * Offers to copy the rows of the last week with any onto an empty week. `inline`: as the empty grid's own message,
 * with `children` shown instead when there's nothing to copy.
 */
/** inline: a link-style line for the empty grid; iconSize matches the icon of the field above it. */
export function CopyLastWeek({ week, className, inline = false, iconSize = 13, children = null }) {
  const rows = useWeek(week).data?.rows;
  const weeks = useWeeks().data || [];
  const { copy, undo } = useCopyRows();
  const from = weeks.filter((w) => w.week < week && w.items.length).sort((a, b) => b.week.localeCompare(a.week))[0];
  if (!rows || rows.length || !from) return children;
  const n = from.items.length;
  const name = from.week === addWeeks(week, -1) ? 'last week' : `the week of ${dayDate(from.week, 'mon').toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
  const run = () =>
    copy.mutate(
      { week, from: from.week },
      {
        onSuccess: (r) =>
          record(
            `Copied ${plural(r.added.length, 'item')}`,
            { undo: () => undo.mutate({ week, keys: r.added }), redo: () => copy.mutate({ week, from: from.week }) },
            { title: `Added ${r.added.length === 1 ? 'an item' : `${r.added.length} items`} from ${name}`, description: 'No hours yet' },
          ),
        onError: (err) => toast.error("Couldn't copy the items", { description: err.message }),
      },
    );
  const list = <CopyList items={from.items} />;
  if (inline)
    return (
      <div className={cx('flex items-center', className)}>
        <Tip content={list}>
          <button
            type="button"
            onClick={run}
            disabled={copy.isPending}
            className="group/copy flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium text-accent-text disabled:opacity-60"
          >
            <History size={iconSize} className="shrink-0 -translate-y-px" />
            <span className="truncate underline-offset-2 group-hover/copy:underline">
              Copy {n === 1 ? '1 item' : `${n} items`} from {name}
            </span>
          </button>
        </Tip>
      </div>
    );
  return (
    <div className={cx('flex flex-wrap items-center gap-3 rounded-xl border border-accent-text/40 bg-accent-soft/60 px-4 py-3', className)}>
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-text">
        <Copy size={16} />
      </span>
      <span className="min-w-0 flex-1 max-md:basis-[calc(100%-48px)]">
        <span className="block text-[13.5px] font-medium text-ink">Nothing on this week yet</span>
        <span className="mt-0.5 block text-[12px] text-ink-3">{n === 1 ? '1 row' : `${n} rows`}</span>
      </span>
      <Tip content={list}>
        <Button variant="primary" onClick={run} disabled={copy.isPending} className="max-md:w-full max-md:justify-center">
          <Copy size={14} /> Copy items from {name}
        </Button>
      </Tip>
    </div>
  );
}

/** The rows a copy would add, with last week's hours on each; click an item to open it. */
function CopyList({ items }) {
  const app = useApp();
  const line = 'flex w-full min-w-0 items-baseline gap-1.5 rounded-md px-1.5 py-0.5 text-left text-ink-2';
  return (
    <div className="-mx-1.5 w-[340px] max-w-full py-0.5">
      {items.map((i) => {
        const body = (
          <>
            <span className="flex h-[1lh] w-[11px] shrink-0 items-center justify-center self-start">
              {i.id ? i.type && <TypeIcon type={i.type} size={9} tip={false} /> : <Tag size={11} className="text-ink-3" />}
            </span>
            {i.id && <span className="shrink-0 font-mono text-[10.5px] tabular-nums">{i.id}</span>}
            <span className="min-w-0 flex-1 truncate">{i.title}</span>
            {i.hours > 0 && <span className="shrink-0 font-mono text-[10.5px] text-ink-3 tabular-nums">{fmtHours(i.hours)}h</span>}
          </>
        );
        return i.id ? (
          // The tooltip is portaled, but React still bubbles its clicks to the button underneath; stop here.
          <button key={i.key} type="button" {...opensItem(i.id)} onClick={(e) => (e.stopPropagation(), app?.openItem?.(i.id))} className={cx(line, 'hover:bg-hover hover:text-ink')}>
            {body}
          </button>
        ) : (
          <div key={i.key} className={line}>
            {body}
          </div>
        );
      })}
    </div>
  );
}

/** Every logged entry in a week, by day: when, how, how much, a note, and a way to log more to each day. */
export function EntryLog({ week, lookupItem, dayTarget = 8, candidates = [] }) {
  const q = useEntries(week);
  const { note, hours: setHours, remove, restore, update } = useEntryActions();
  const [editing, setEditing] = useState(null);
  // Dragging entries to another day: { ids, from }, and the day it's over.
  const [drag, setDrag] = useState(null);
  const [over, setOver] = useState(null);
  const [logDay, setLogDay] = useState(null);
  // Runs of entries for the same item, expanded ("slot:first entry id"); they start folded.
  const [expanded, setExpanded] = useState(() => new Set());
  const entries = q.data?.entries || [];
  const isThisWeek = week === weekOf();
  const todayIdx = isThisWeek ? DAYS.indexOf(slotOf()) : week < weekOf() ? 99 : -1;
  const slotOfEntry = (e) => e.changes.find((c) => c.week === week)?.slot || 'any';
  // The weekend shows while dragging, so an entry can go there too.
  const showWeekend = !!drag || entries.some((e) => ['sat', 'sun'].includes(slotOfEntry(e)));
  const days = [...DAYS.slice(0, 5), ...(showWeekend ? ['sat', 'sun'] : []), ...(entries.some((e) => slotOfEntry(e) === 'any') ? ['any'] : [])];

  const del = (e) =>
    remove.mutate(e.id, {
      onSuccess: (entry) => recordDelete(entry, remove, restore),
      onError: (err) => toast.error("Couldn't delete the entry", { description: err.message }),
    });
  const edit = (e, field, value) => {
    setEditing(null);
    if (value == null) return;
    if (field === 'note' && value !== (e.note || '')) {
      note.mutate({ id: e.id, note: value });
      record(value ? 'Edited a note' : 'Cleared a note', { undo: () => note.mutate({ id: e.id, note: e.note || '' }), redo: () => note.mutate({ id: e.id, note: value }) });
    }
    const n = field === 'hours' ? evalMath(value) : null;
    if (field === 'hours' && value !== '' && n >= 0 && n !== e.hours)
      setHours.mutate(
        { id: e.id, hours: n },
        {
          onSuccess: () =>
            record(`Changed an entry from ${fmtHours(e.hours)}h to ${fmtHours(n)}h`, { undo: () => setHours.mutate({ id: e.id, hours: e.hours }), redo: () => setHours.mutate({ id: e.id, hours: n }) }),
          onError: (err) => toast.error("Couldn't change the hours", { description: err.message }),
        },
      );
  };

  // Drag an entry (or a folded run of them) onto another day, for time logged on the wrong one.
  const movable = (list) => list.filter((e) => e.source !== 'earlier');
  const dragProps = (list, from) =>
    movable(list).length
      ? {
          draggable: true,
          onDragStart: (ev) => {
            const ids = movable(list).map((e) => e.id);
            ev.dataTransfer.effectAllowed = 'move';
            ev.dataTransfer.setData(ENTRY_DRAG, JSON.stringify(ids));
            ev.dataTransfer.setDragImage(ev.currentTarget, 24, 16);
            setDrag({ ids, from });
          },
          onDragEnd: () => (setDrag(null), setOver(null)),
        }
      : {};
  const moveTo = (to) => {
    const d = drag;
    setDrag(null);
    setOver(null);
    if (!d || to === d.from) return;
    const list = entries.filter((e) => d.ids.includes(e.id));
    const go = (day) => Promise.all(list.map((e) => update.mutateAsync({ id: e.id, day })));
    const hours = fmtHours(list.reduce((a, e) => a + e.hours, 0));
    go(to).then(
      () => record(`Moved ${hours}h to ${DAY_LABELS[to]}`, { undo: () => go(d.from), redo: () => go(to) }, { title: `Moved ${hours}h from ${DAY_LABELS[d.from]} to ${DAY_LABELS[to]}` }),
      (err) => toast.error("Couldn't move it", { description: err.message }),
    );
  };
  // Days take a drop from another day; Any day only shows entries that already have no day.
  const dropProps = (slot) =>
    drag && slot !== 'any' && slot !== drag.from
      ? {
          onDragOver: (ev) => {
            if (!ev.dataTransfer.types.includes(ENTRY_DRAG)) return;
            ev.preventDefault();
            ev.dataTransfer.dropEffect = 'move';
            if (over !== slot) setOver(slot);
          },
          onDragLeave: (ev) => !ev.currentTarget.contains(ev.relatedTarget) && setOver((o) => (o === slot ? null : o)),
          onDrop: (ev) => (ev.preventDefault(), moveTo(slot)),
        }
      : {};

  // One entry's row; nested: inside an expanded run of entries for the same item.
  const entryRow = (e, nested) => {
    const src = SOURCES[e.source] || SOURCES.quick;
    const id = e.key.startsWith('wi:') ? Number(e.key.slice(3)) : null;
    const item = id ? lookupItem(id) || { id, title: e.meta?.title || `#${id}`, type: e.meta?.type } : null;
    // A timer's range is when you worked; for other entries the logging time is only in the tooltip.
    const when = e.start ? range(e.start, e.end) : null;
    const row = (
      <li
        {...dragProps([e], slotOfEntry(e))}
        className={cx(
          'group relative flex items-start gap-3 rounded-lg px-2 py-2 hover:bg-hover',
          nested && 'before:absolute before:top-0 before:bottom-0 before:left-[13px] before:w-px before:bg-line',
          drag?.ids.includes(e.id) && 'opacity-40',
        )}
      >
        {e.source === 'earlier' ? (
          <Tip content={src.tip}>
            <div className={cx('flex w-[150px] shrink-0 items-center gap-1 pt-0.5 text-[11.5px] text-ink-3', nested && 'pl-5')}>
              <src.icon size={12} /> {src.label}
            </div>
          </Tip>
        ) : (
        <EntryEditor entry={e} week={week}>
        <button type="button" className={cx('group/edit w-[150px] shrink-0 pt-0.5 text-left', nested && 'pl-5')}>
            <div className={cx('flex items-center gap-1 text-[11.5px] text-ink-3', !when && 'decoration-line-strong underline-offset-2 group-hover/edit:underline')}>
              <src.icon size={12} /> {src.label}
            </div>
            {when && (
              <div className="mt-0.5 whitespace-nowrap text-[12px] text-ink-2 tabular-nums decoration-line-strong underline-offset-2 group-hover/edit:text-ink group-hover/edit:underline">
                {when}
              </div>
            )}
        </button>
        </EntryEditor>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2 text-[13.5px] font-medium text-ink">
            {item ? (
              <>
                <ItemLink item={item} iconSize={9} />
                <CopyId id={id} className="shrink-0 text-[11px] font-normal text-ink-3" />
              </>
            ) : (
              <span className="flex min-w-0 items-center gap-1.5">
                <Tag size={12} className="shrink-0 text-ink-3" />
                <Truncate>{e.meta?.label || e.key.slice(6)}</Truncate>
              </span>
            )}
          </div>
          {e.source !== 'earlier' &&
            (editing === `${e.id}:note` ? (
              <InlineInput initial={e.note || ''} onDone={(v) => edit(e, 'note', v)} placeholder="What did you do?" className="mt-1 h-7 w-full text-[12.5px]" />
            ) : e.note ? (
              <button type="button" onClick={() => setEditing(`${e.id}:note`)} className="mt-0.5 block max-w-full truncate text-left font-display text-[13px] text-ink-2 italic hover:text-ink">
                “{e.note}”
              </button>
            ) : (
              <button type="button" onClick={() => setEditing(`${e.id}:note`)} className="mt-0.5 text-[12px] text-ink-3 hover:text-ink">
                + Add a note
              </button>
            ))}
        </div>
        {editing === `${e.id}:hours` ? (
          <InlineInput mono initial={fmtHours(e.hours)} onDone={(v) => edit(e, 'hours', v)} className="h-7 w-16 text-right text-[13px]" />
        ) : (
          <Tip content={e.changes.length > 1 ? 'Spans more than one day; edit it in the grid' : 'Click to change'}>
            <button
              type="button"
              disabled={e.changes.length > 1}
              onClick={() => setEditing(`${e.id}:hours`)}
              className={cx('w-16 shrink-0 rounded-md px-1 text-right font-mono text-[13px] font-semibold tabular-nums hover:bg-raised disabled:hover:bg-transparent', e.hours < 0 ? 'text-danger' : 'text-ink')}
            >
              {e.hours < 0 ? '−' : ''}
              {fmtHours(Math.abs(e.hours))}h
            </button>
          </Tip>
        )}
        <IconButton label="Delete entry" className="-my-0.5 size-7 opacity-0 group-hover:opacity-100" onClick={() => del(e)}>
          <Trash2 size={13} />
        </IconButton>
      </li>
    );
    return item ? (
      <ItemContextMenu key={e.id} item={item}>
        {row}
      </ItemContextMenu>
    ) : (
      <div key={e.id}>{row}</div>
    );
  };

  if (q.isError && !q.data) return <Empty title="Couldn't load the log">{q.error.message}</Empty>;
  if (q.isLoading) {
    return (
      <div className="space-y-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-12 w-full" />
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {days.map((slot, di) => {
        const list = entries.filter((e) => slotOfEntry(e) === slot).sort((a, b) => (a.start || a.at || '').localeCompare(b.start || b.at || ''));
        const total = list.reduce((a, e) => a + e.hours, 0);
        const isToday = isThisWeek && slot === slotOf();
        const future = slot !== 'any' && di > todayIdx;
        return (
          <section
            key={slot}
            {...dropProps(slot)}
            className={cx('rounded-xl transition-colors', over === slot && 'bg-accent-soft/50 outline-2 outline-offset-4 outline-accent-text/50 outline-dashed')}
          >
            <div className={cx('flex items-center gap-3 border-b pb-2', isToday ? 'border-accent-text/50' : 'border-line')}>
              <div className="flex items-baseline gap-2">
                <h3 className={cx('font-display text-[22px] leading-none font-medium', future ? 'text-ink-3' : 'text-ink')}>{slot === 'any' ? 'Any day' : DAY_LABELS[slot]}</h3>
                {slot !== 'any' && <span className="text-[12px] text-ink-3">{dayDate(week, slot).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>}
                {over === slot && <span className="text-[12px] font-medium text-accent-text">Drop to move it here</span>}
              </div>
              {isToday && <span className="rounded-md bg-accent-soft px-1.5 py-0.5 text-[10px] font-semibold tracking-[0.1em] text-accent-text uppercase">Today</span>}
              {total > 0 && (
                <>
                  <span className="ml-auto h-1 w-20 overflow-hidden rounded-full bg-line">
                    <span className={cx('block h-full rounded-full', isToday ? 'bg-accent' : 'bg-ink')} style={{ width: `${Math.min(100, (total / dayTarget) * 100)}%` }} />
                  </span>
                  <span className="w-14 text-right font-mono text-[13px] font-semibold text-ink tabular-nums">{fmtHours(total)}h</span>
                </>
              )}
            </div>
            {future && !list.length && logDay !== slot && <div className="px-2 pt-2.5 text-[12.5px] text-ink-3">Upcoming</div>}
            {(
              <ul className="mt-1">
                {runs(list).map((run) => {
                  if (run.length === 1) return entryRow(run[0]);
                  const first = run[0];
                  const gid = `${slot}:${first.id}`;
                  const open = expanded.has(gid);
                  const toggle = () => setExpanded((x) => (x.has(gid) ? x.delete(gid) : x.add(gid), new Set(x)));
                  const id = first.key.startsWith('wi:') ? Number(first.key.slice(3)) : null;
                  const item = id ? lookupItem(id) || { id, title: first.meta?.title || `#${id}`, type: first.meta?.type } : null;
                  const sources = new Set(run.map((e) => e.source));
                  const src = sources.size === 1 ? SOURCES[first.source] || SOURCES.quick : null;
                  const label = src && first.source !== 'earlier' ? `${run.length} ${src.label.toLowerCase()}s` : `${run.length} entries`;
                  const last = run[run.length - 1];
                  const span = first.start && last.end ? range(first.start, last.end) : null;
                  const sum = run.reduce((a, e) => a + e.hours, 0);
                  const notes = run.map((e) => e.note).filter(Boolean);
                  const summary = (
                    <li
                      {...dragProps(run, slot)}
                      className={cx('group flex cursor-pointer items-start gap-3 rounded-lg px-2 py-2 hover:bg-hover', run.some((e) => drag?.ids.includes(e.id)) && 'opacity-40')}
                      onClick={(ev) => !ev.target.closest('button, a, input') && toggle()}
                    >
                      <button type="button" aria-expanded={open} onClick={toggle} className="w-[150px] shrink-0 pt-0.5 text-left">
                        <div className="flex items-center gap-1 text-[11.5px] text-ink-3">
                          {src && <src.icon size={12} />}
                          {label}
                        </div>
                        {span && <div className="mt-0.5 whitespace-nowrap text-[12px] text-ink-2 tabular-nums">{span}</div>}
                      </button>
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-2 text-[13.5px] font-medium text-ink">
                          {item ? (
                            <>
                              <ItemLink item={item} iconSize={9} />
                              <CopyId id={id} className="shrink-0 text-[11px] font-normal text-ink-3" />
                            </>
                          ) : (
                            <span className="flex min-w-0 items-center gap-1.5">
                              <Tag size={12} className="shrink-0 text-ink-3" />
                              <Truncate>{first.meta?.label || first.key.slice(6)}</Truncate>
                            </span>
                          )}
                        </div>
                        {notes.length > 0 && !open && (
                          <div className="mt-0.5 truncate font-display text-[13px] text-ink-2 italic">{notes.map((n) => `“${n}”`).join(' · ')}</div>
                        )}
                      </div>
                      <Tip content={open ? 'The total of the entries below' : `The total of ${run.length} entries; expand to change one`}>
                        <span className={cx('w-16 shrink-0 px-1 text-right font-mono text-[13px] font-semibold tabular-nums', sum < 0 ? 'text-danger' : 'text-ink')}>
                          {sum < 0 ? '−' : ''}
                          {fmtHours(Math.abs(sum))}h
                        </span>
                      </Tip>
                      {/* In the slot entry rows use for Delete, so the columns on the left stay lined up. */}
                      <IconButton label={open ? 'Collapse' : `Show the ${run.length} entries`} className="-my-0.5 size-7" onClick={toggle}>
                        <ChevronRight size={14} className={cx('transition-transform', open && 'rotate-90')} />
                      </IconButton>
                    </li>
                  );
                  return (
                    <Fragment key={gid}>
                      {item ? <ItemContextMenu item={item}>{summary}</ItemContextMenu> : summary}
                      {open && run.map((e) => entryRow(e, true))}
                    </Fragment>
                  );
                })}
                {slot !== 'any' &&
                  (logDay === slot ? (
                    <li className="list-none">
                      <LogForm day={slot} week={week} candidates={candidates} lookupItem={lookupItem} onCancel={() => setLogDay(null)} />
                    </li>
                  ) : (
                    <li className="px-2 pt-1.5">
                      <button
                        type="button"
                        onClick={() => setLogDay(slot)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-dashed border-line-strong px-3 text-[12.5px] font-medium text-ink-2 hover:border-ink hover:text-ink"
                      >
                        <Plus size={13} /> Log time to {DAY_LABELS[slot]}
                      </button>
                    </li>
                  ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
