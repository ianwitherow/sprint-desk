import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { CalendarClock, Grid3x3, History, Plus, Search, Tag, Timer, Trash2, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { record } from '../lib/undo.js';
import { DAY_LABELS, DAYS, dayDate, fmtHours, itemKey, slotOf, useAdjust, useEntries, useEntryActions, weekOf } from '../lib/time.js';
import { cx } from '../lib/util.js';
import { hashColor } from './SprintBoard.jsx';
import { ItemContextMenu } from './ItemContextMenu.jsx';
import { Button, CopyId, IconButton, ItemLink, Skeleton, Tip, Truncate } from './ui.jsx';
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
const clock = (d) => new Date(d).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
/** "9:30-10:44 AM", or "8:00 AM-12:00 PM" when the range crosses noon. */
export function range(a, b) {
  const [x, y] = [clock(a), clock(b)];
  const [xt, xm] = x.split(' ');
  const [yt, ym] = y.split(' ');
  return xm && xm === ym ? `${xt}–${yt} ${ym}` : `${x}–${y}`;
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
              <input type="time" value={start} onChange={(e) => setStart(e.target.value)} aria-label="Start time" className={cx(field, 'w-[112px] shrink-0 tabular-nums')} />
              <span className="flex-1 text-center text-ink-3">–</span>
              <input type="time" value={end} onChange={(e) => setEnd(e.target.value)} aria-label="End time" className={cx(field, 'w-[112px] shrink-0 tabular-nums')} />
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

/** The dark "log time to a day" card: pick an item, an amount (or type one), and an optional note. */
function LogForm({ day, week, targets, search, onCancel }) {
  const adjust = useAdjust();
  const [target, setTarget] = useState(targets[0] || null);
  const [amount, setAmount] = useState(0.5);
  const [custom, setCustom] = useState('');
  const [note, setNote] = useState('');
  const [query, setQuery] = useState('');
  const hours = custom ? evalMath(custom) : amount;
  const found = query.trim().length >= 2 ? search(query).filter((i) => !targets.some((t) => t.id === i.id)).slice(0, 6) : [];
  const { note: saveNote } = useEntryActions();

  const submit = (e) => {
    e.preventDefault();
    if (!target || !(hours > 0)) return;
    adjust.mutate(
      { key: itemKey(target.id), meta: { kind: 'item', id: target.id, title: target.title, type: target.type }, changes: [{ week, slot: day, delta: hours }] },
      {
        onSuccess: (r) => {
          if (note.trim() && r?.entryId) saveNote.mutate({ id: r.entryId, note: note.trim() });
          toast.success(`Logged ${fmtHours(hours)}h on ${DAY_LABELS[day]}`, { description: target.title });
          onCancel();
        },
        onError: (err) => toast.error("Couldn't log time", { description: err.message }),
      },
    );
  };
  const chip = (i) => (
    <button
      key={i.id}
      type="button"
      onClick={() => setTarget(i)}
      aria-pressed={target?.id === i.id}
      className={cx(
        'inline-flex h-7 max-w-[260px] items-center gap-1.5 rounded-full border px-3 text-[12.5px] transition-colors',
        target?.id === i.id ? 'border-accent-text bg-accent-soft text-ink' : 'border-line bg-raised text-ink-2 hover:border-line-strong hover:text-ink',
      )}
    >
      <span className="size-1.5 shrink-0 rounded-full" style={{ background: hashColor(i.group || i.title) }} />
      <Truncate>{i.title}</Truncate>
    </button>
  );
  return (
    <form onSubmit={submit} className="shadow-card mt-2 space-y-3 rounded-xl border border-line border-l-[3px] border-l-accent bg-raised p-3">
      <div className="text-[12px] font-medium text-ink-2">Log time to {DAY_LABELS[day]}</div>
      <div className="flex flex-wrap gap-1.5">
        {targets.map(chip)}
        {target && !targets.some((t) => t.id === target.id) && chip(target)}
      </div>
      <div className="relative">
        <Search size={13} className="absolute top-4 left-2.5 -translate-y-1/2 text-ink-3" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Something else? Search the sprint or type #id"
          className="h-8 w-full rounded-lg border border-line-strong bg-panel pr-2 pl-8 text-[12.5px] text-ink outline-none placeholder:text-ink-3 focus:border-accent-text"
        />
        {found.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {found.map((i) => (
              <button key={i.id} type="button" onClick={() => (setTarget(i), setQuery(''))} className="inline-flex h-7 max-w-[260px] items-center gap-1.5 rounded-full border border-dashed border-line-strong px-2.5 text-[12px] text-ink-2 hover:border-ink hover:text-ink">
                <span className="wi-id font-mono text-[10.5px] text-ink-3">{i.id}</span>
                <Truncate>{i.title}</Truncate>
              </button>
            ))}
          </div>
        )}
      </div>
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
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="What did you do? (optional)"
          className="h-8 min-w-[180px] flex-1 rounded-lg border border-line-strong bg-panel px-2.5 text-[12.5px] text-ink outline-none placeholder:text-ink-3 focus:border-accent-text"
        />
        <Button size="sm" variant="primary" type="submit" disabled={!target || !(hours > 0)}>
          Add {hours > 0 ? `${fmtHours(hours)}h` : ''}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Every logged entry in a week, by day: when, how, how much, a note, and a way to log more to each day. */
export function EntryLog({ week, lookupItem, dayTarget = 8, targets = [], search = () => [] }) {
  const q = useEntries(week);
  const { note, hours: setHours, remove, restore } = useEntryActions();
  const [editing, setEditing] = useState(null);
  const [logDay, setLogDay] = useState(null);
  const entries = q.data?.entries || [];
  const isThisWeek = week === weekOf();
  const todayIdx = isThisWeek ? DAYS.indexOf(slotOf()) : week < weekOf() ? 99 : -1;
  const slotOfEntry = (e) => e.changes.find((c) => c.week === week)?.slot || 'any';
  const showWeekend = entries.some((e) => ['sat', 'sun'].includes(slotOfEntry(e)));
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
          <section key={slot}>
            <div className={cx('flex items-center gap-3 border-b pb-2', isToday ? 'border-accent-text/50' : 'border-line')}>
              <div className="flex items-baseline gap-2">
                <h3 className={cx('font-display text-[22px] leading-none font-medium', future ? 'text-ink-3' : 'text-ink')}>{slot === 'any' ? 'Any day' : DAY_LABELS[slot]}</h3>
                {slot !== 'any' && <span className="text-[12px] text-ink-3">{dayDate(week, slot).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>}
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
                {list.map((e) => {
                  const src = SOURCES[e.source] || SOURCES.quick;
                  const id = e.key.startsWith('wi:') ? Number(e.key.slice(3)) : null;
                  const item = id ? lookupItem(id) || { id, title: e.meta?.title || `#${id}`, type: e.meta?.type } : null;
                  // A timer's range is when you worked; for other entries the logging time is only in the tooltip.
                  const when = e.start ? range(e.start, e.end) : null;
                  const row = (
                    <li className="group flex items-start gap-3 rounded-lg px-2 py-2 hover:bg-hover">
                      {e.source === 'earlier' ? (
                        <Tip content={src.tip}>
                          <div className="flex w-[150px] shrink-0 items-center gap-1 pt-0.5 text-[11.5px] text-ink-3">
                            <src.icon size={12} /> {src.label}
                          </div>
                        </Tip>
                      ) : (
                      <EntryEditor entry={e} week={week}>
                      <button type="button" className="group/edit w-[150px] shrink-0 pt-0.5 text-left">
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
                })}
                {slot !== 'any' &&
                  (logDay === slot ? (
                    <li className="list-none">
                      <LogForm day={slot} week={week} targets={targets} search={search} onCancel={() => setLogDay(null)} />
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
