import { useMemo, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Copy, Plus, Tag, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { usePushes } from '../lib/api.js';
import { DAY_LABELS, DAYS, addWeeks, dayDate, fmtHours, hoursWord, itemKey, quarter, recordLogged, rowTitle, setCellUndoable, slotOf, useAddRow, useAdjust, useDismissSuggestion, useEntries, useRemoveRow, useSetCell, useWeek, weekLabel, weekOf } from '../lib/time.js';
import { cx, load, save, timeAgo } from '../lib/util.js';
import { groupNodeOf } from '../lib/workitems.js';
import { hashColor } from './SprintBoard.jsx';
import { CopyLastWeek, EntryLog } from './EntryLog.jsx';
import { ItemContextMenu } from './ItemContextMenu.jsx';
import { TimerButton } from './Time.jsx';
import { Button, CopyId, IconButton, ItemLink, Tip, Truncate, useApp } from './ui.jsx';
import { AddRow, Cell, LabelName, PastWeeks, relativeWeeks, sprintForWeek, useRowFlash } from './WeekView.jsx';
import { SprintLink } from './SprintHeader.jsx';
import { MathInput } from './MathInput.jsx';
import { evalMath } from '../lib/math.js';
import { useIsMobile } from '../lib/media.js';

const WEEKDAYS = DAYS.slice(0, 5);
const fmtDay = (d) => d.toLocaleDateString([], { month: 'short', day: 'numeric' });

function Segmented({ value, onChange, options, small }) {
  return (
    <div role="radiogroup" className="inline-flex rounded-lg border border-line bg-sunken p-0.5">
      {options.map(([id, label]) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={value === id}
          onClick={() => onChange(id)}
          className={cx('rounded-md px-2.5 font-medium transition-colors', small ? 'h-6 text-[11.5px]' : 'h-7 text-[12.5px]', value === id ? 'bg-raised text-ink shadow-sm' : 'text-ink-3 hover:text-ink')}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** Which of the sprint's workdays this week covers, e.g. "days 8-12". */
function sprintDays(sprint, week) {
  if (!sprint?.startDate) return '';
  const start = new Date(sprint.startDate.slice(0, 10) + 'T00:00:00');
  const end = new Date(sprint.finishDate.slice(0, 10) + 'T23:59:59');
  const workdays = [];
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) if (d.getDay() % 6 !== 0) workdays.push(d.getTime());
  const idx = WEEKDAYS.map((s) => workdays.indexOf(dayDate(week, s).getTime())).filter((i) => i >= 0);
  if (!idx.length) return '';
  const a = idx[0] + 1;
  const b = idx[idx.length - 1] + 1;
  return a === b ? `day ${a}` : `days ${a}-${b}`;
}

/**
 * A phone's day strip: each day's hours, and which day the grid shows (a phone has room for one column). `slots` are
 * the grid's columns, weekend and Week included when they have hours.
 */
function DayPicker({ week, rows, dayTarget, slots, picked, onPick }) {
  const todaySlot = week === weekOf() ? slotOf() : null;
  return (
    <div role="radiogroup" aria-label="Day" className="grid auto-cols-fr grid-flow-col gap-1.5">
      {slots.map((slot) => {
        const hours = rows.reduce((a, r) => a + (r.hours[slot] || 0), 0);
        const on = slot === picked;
        return (
          <button
            key={slot}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onPick(slot)}
            className={cx(
              'flex min-w-0 flex-col items-center rounded-xl border px-1 pt-1.5 pb-2 transition-colors',
              on ? 'border-ink bg-raised shadow-card' : 'border-line bg-raised/50 active:bg-hover',
            )}
          >
            <span className={cx('text-[10.5px] font-semibold tracking-[0.1em] uppercase', slot === todaySlot ? 'text-accent-text' : 'text-ink-3')}>
              {slot === 'any' ? 'Week' : DAY_LABELS[slot]}
            </span>
            <span className="text-[11px] text-ink-3 tabular-nums">{slot === 'any' ? 'any day' : dayDate(week, slot).getDate()}</span>
            <span className={cx('mt-0.5 font-display text-[18px] leading-tight font-medium tabular-nums', hours ? 'text-ink' : 'text-ink-3')}>{hours ? `${fmtHours(hours)}h` : '–'}</span>
            {slot !== 'any' && (
              <span className="mt-1 h-1 w-4/5 overflow-hidden rounded-full bg-line">
                <span className={cx('block h-full rounded-full', slot === todaySlot ? 'bg-accent' : 'bg-ink')} style={{ width: `${Math.min(100, (hours / dayTarget) * 100)}%` }} />
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function DayCards({ week, rows, dayTarget }) {
  const todaySlot = week === weekOf() ? slotOf() : null;
  const todayIdx = todaySlot ? DAYS.indexOf(todaySlot) : week < weekOf() ? 99 : -1;
  return (
    <div className="grid grid-cols-5 gap-2">
      {WEEKDAYS.map((slot, i) => {
        const hours = rows.reduce((a, r) => a + (r.hours[slot] || 0), 0);
        const isToday = slot === todaySlot;
        const future = i > todayIdx;
        const caption = isToday
          ? hours
            ? `${fmtHours(hours)}h so far`
            : 'Nothing yet'
          : future
            ? 'Upcoming'
            : hours >= dayTarget
              ? 'Full day'
              : hours
                ? `${fmtHours(Math.round((dayTarget - hours) * 100) / 100)}h short`
                : 'Nothing logged';
        return (
          <div
            key={slot}
            className={cx(
              'rounded-xl border px-3 py-2.5',
              isToday ? 'border-ink bg-raised shadow-card' : future ? 'border-line bg-sunken/50' : 'border-line bg-raised',
            )}
          >
            <div className="flex items-baseline gap-1.5 text-[12px]">
              <span className="font-semibold text-ink">{DAY_LABELS[slot]}</span>
              <span className="text-ink-3">{fmtDay(dayDate(week, slot))}</span>
              {isToday && <span className="ml-auto text-[10px] font-semibold tracking-[0.1em] text-accent-text uppercase">Today</span>}
            </div>
            <div className={cx('mt-1 font-display text-[26px] leading-tight font-medium', future && !hours ? 'text-ink-3' : 'text-ink')}>
              {hours ? `${fmtHours(hours)}h` : '–'}
            </div>
            <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-line">
              <div className={cx('h-full rounded-full', isToday ? 'bg-accent' : 'bg-ink')} style={{ width: `${Math.min(100, (hours / dayTarget) * 100)}%` }} />
            </div>
            <div className="mt-1.5 text-[11.5px] text-ink-3">{caption}</div>
          </div>
        );
      })}
    </div>
  );
}

/** Items you touched today (pinned, or pushed a branch for) with no hours logged on them today. */
function useSuggestions({ focus, rows, week, lookupItem, repo }) {
  const { me } = useApp();
  const pushes = usePushes(repo).data?.pushes || [];
  const today = slotOf();
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  return useMemo(() => {
    if (week !== weekOf()) return [];
    const reasons = new Map();
    const add = (id, why) => {
      if (!reasons.has(id)) reasons.set(id, []);
      reasons.get(id).push(why);
    };
    focus.now.forEach((e) => add(e.id, { short: 'pinned to Now', text: 'Pinned to Now' }));
    focus.next.forEach((e) => add(e.id, { short: 'pinned to Next', text: 'Pinned to Next' }));
    for (const p of pushes) {
      if (p.pushedBy?.id !== me?.id || new Date(p.date) < dayStart) continue;
      for (const r of p.refs) {
        const m = /(?:^|\/)(\d{5,7})(?:_|-|$)/.exec(r.name);
        if (m && !reasons.get(Number(m[1]))?.some((w) => w.branch === r.name))
          add(Number(m[1]), {
            short: r.created ? 'branch created today' : 'pushed today',
            text: `${r.created ? 'Created' : 'Pushed to'} a branch ${timeAgo(p.date)}`,
            branch: r.name,
            url: p.repo?.webUrl ? `${p.repo.webUrl}?version=GB${encodeURIComponent(r.name)}` : null,
          });
      }
    }
    return [...reasons]
      .map(([id, why]) => {
        const row = rows.find((r) => r.key === itemKey(id));
        return { id, why, item: lookupItem(id), week: row?.total || 0, today: row?.hours[today] || 0 };
      })
      .filter((s) => s.item && !s.today);
  }, [focus, pushes, rows, week, me?.id, lookupItem]);
}

/** +1h / +2h, or "Other" which turns into an hours field (the same "other" field the log's quick add uses). */
function LogActions({ onLog, onDismiss }) {
  const [other, setOther] = useState(null);
  const hours = evalMath(other);
  const valid = hours > 0 && hours <= 24;
  const submit = (e) => {
    e.preventDefault();
    if (valid) onLog(Math.round(hours * 100) / 100);
  };
  return (
    <form onSubmit={submit} className="mt-3 flex items-center gap-2">
      <Button size="sm" variant="primary" onClick={() => onLog(1)}>
        +1h today
      </Button>
      <Button size="sm" onClick={() => onLog(2)}>
        +2h
      </Button>
      {other == null ? (
        <Button size="sm" onClick={() => setOther('')}>
          Other
        </Button>
      ) : (
        <>
          <MathInput
            autoFocus
            value={other}
            onValue={setOther}
            onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setOther(null))}
            onBlur={() => !other && setOther(null)}
            placeholder="hours"
            aria-label="Hours to log today"
            className="h-7 w-16 rounded-lg border border-accent-text bg-panel px-2 text-center font-mono text-[12.5px] text-ink outline-none placeholder:text-ink-3"
          />
          <Button size="sm" type="submit" disabled={!valid}>
            Log
          </Button>
        </>
      )}
      <Button size="sm" variant="ghost" className="ml-auto" onClick={onDismiss}>
        Not now
      </Button>
    </form>
  );
}

function WorthLogging({ suggestions, onLog }) {
  const dismissKey = `worthDismissed:${new Date().toDateString()}`;
  const [dismissed, setDismissed] = useState(() => load(dismissKey, []));
  const s = suggestions.find((x) => !dismissed.includes(x.id));
  const dismiss = (id) => {
    const next = [...dismissed, id];
    setDismissed(next);
    save(dismissKey, next);
  };
  return (
    <section className="shadow-card rounded-2xl border border-line bg-raised p-4">
      <div className="flex items-baseline gap-2">
        <h2 className="font-display text-[19px] font-medium text-ink">Worth logging?</h2>
        <span className="ml-auto text-[11.5px] text-ink-3">from your pins and pushes</span>
      </div>
      {s ? (
        <div className="mt-3 rounded-xl border border-line bg-panel p-3">
          <div className="text-[13.5px] font-medium text-ink">
            <ItemLink item={s.item} iconSize={9} />
          </div>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[12px] text-ink-2">
            {s.why.map((w) => (
              <li key={w.text + (w.branch || '')}>
                {w.text}
                {w.branch &&
                  (w.url ? (
                    <Truncate as="a" href={w.url} target="_blank" rel="noopener noreferrer" className="block font-mono text-[11px] text-ink-3 hover:text-accent-text hover:underline">
                      {w.branch}
                    </Truncate>
                  ) : (
                    <Truncate as="div" className="font-mono text-[11px] text-ink-3">
                      {w.branch}
                    </Truncate>
                  ))}
              </li>
            ))}
            <li>{s.week ? `${fmtHours(s.week)}h` : 'Nothing'} logged on it this week</li>
          </ul>
          <LogActions key={s.id} onLog={(h) => onLog(s.item, h)} onDismiss={() => dismiss(s.id)} />
        </div>
      ) : (
        <p className="mt-2 text-[12.5px] text-ink-3">Nothing waiting. Everything you've touched today has time logged.</p>
      )}
    </section>
  );
}

function summaryText(rows, { groupBy, exact, sprint, week, notes }) {
  const round = (h) => (exact ? Math.round(h * 100) / 100 : quarter(h));
  const lines = new Map();
  const add = (key, label, h) => {
    const t = lines.get(key) || { label, hours: 0 };
    t.hours += h;
    lines.set(key, t);
  };
  for (const r of rows) {
    if (!r.total) continue;
    const m = r.meta || {};
    const isLabel = r.key.startsWith('label:');
    if (groupBy === 'day') {
      for (const [slot, h] of Object.entries(r.hours)) add(slot, slot === 'any' ? 'Any day' : `${DAY_LABELS[slot]} ${fmtDay(dayDate(week, slot))}`, h);
    } else if (groupBy === 'feature' && m.group && !isLabel) add(`g:${m.group.id}`, m.group.title, r.total);
    else add(r.key, isLabel ? m.label || r.key.slice(6) : `#${m.id || r.key.slice(3)} ${m.title || ''}`.trim(), r.total);
  }
  const order = groupBy === 'day' ? (a, b) => [...DAYS, 'any'].indexOf(a[0]) - [...DAYS, 'any'].indexOf(b[0]) : (a, b) => b[1].hours - a[1].hours;
  const out = [...lines].sort(order).map(([key, t]) => ({ ...t, key, hours: round(t.hours) })).filter((t) => t.hours > 0);
  const head = [sprint?.name, `${fmtDay(dayDate(week, 'mon'))} - ${fmtDay(dayDate(week, 'fri'))}`].filter(Boolean).join(' · ');
  const noteLines = (t) => (groupBy === 'item' && notes?.get(t.key) ? notes.get(t.key).map((n) => `  - ${n}`) : []);
  return [head, ...out.flatMap((t) => [`${hoursWord(t.hours)}: ${t.label}`, ...noteLines(t)])].filter(Boolean).join('\n');
}

function SummaryCard({ rows, sprint, week }) {
  const [groupBy, setGroupBy] = useState(() => load('summaryGroup', 'item'));
  const [exact, setExact] = useState(() => load('summaryExact', false));
  const [withNotes, setWithNotes] = useState(() => load('summaryNotes', false));
  const [withLinks, setWithLinks] = useState(() => load('summaryLinks', true));
  const { config } = useApp();
  const [copied, setCopied] = useState(false);
  const entries = useEntries(week).data?.entries || [];
  const notes = new Map();
  if (withNotes) for (const e of entries) if (e.note?.trim()) notes.set(e.key, [...(notes.get(e.key) || []), e.note.trim()]);
  const text = summaryText(rows, { groupBy, exact, sprint, week, notes });
  const empty = !rows.some((r) => r.total);
  const linked = withLinks && groupBy !== 'day' && !!config?.org;
  const base = config?.org ? `https://dev.azure.com/${encodeURIComponent(config.org)}/${encodeURIComponent(config.project)}/_workitems/edit/` : '';
  const copy = async () => {
    try {
      if (linked && 'ClipboardItem' in window) {
        // Rich text for Google Docs: each #id links to its work item; plain text goes along for other apps.
        const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const html = text
          .split('\n')
          .map((line) => esc(line).replace(/#(\d{3,7})\b/g, (m, id) => `<a href="${base}${id}">${m}</a>`).replace(/^ {2}/, '&nbsp;&nbsp;'))
          .join('<br>');
        await navigator.clipboard.write([
          new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) }),
        ]);
      } else await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
      toast.success('Summary copied');
    } catch {
      toast.error('Clipboard unavailable');
    }
  };
  return (
    <section className="shadow-card rounded-2xl border border-line bg-raised p-4">
      <div className="flex items-center gap-2">
        <h2 className="font-display text-[19px] font-medium text-ink">Timesheet summary</h2>
        <Button size="sm" variant="primary" className="ml-auto" onClick={copy} disabled={empty}>
          {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Segmented
          value={groupBy}
          onChange={(v) => (setGroupBy(v), save('summaryGroup', v))}
          options={[
            ['item', 'By item'],
            ['feature', 'By feature'],
            ['day', 'By day'],
          ]}
        />
        <Segmented
          small
          value={exact ? 'exact' : 'quarter'}
          onChange={(v) => (setExact(v === 'exact'), save('summaryExact', v === 'exact'))}
          options={[
            ['quarter', '¼ hour'],
            ['exact', 'Exact'],
          ]}
        />
      </div>
      <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1.5">
        {groupBy === 'item' && (
          <label className="flex cursor-pointer items-center gap-2 text-[12.5px] text-ink-2">
            <input type="checkbox" checked={withNotes} onChange={(e) => (setWithNotes(e.target.checked), save('summaryNotes', e.target.checked))} className="accent-[var(--accent)]" />
            Include notes
          </label>
        )}
        {groupBy !== 'day' && (
          <label className="flex cursor-pointer items-center gap-2 text-[12.5px] text-ink-2">
            <input type="checkbox" checked={withLinks} onChange={(e) => (setWithLinks(e.target.checked), save('summaryLinks', e.target.checked))} className="accent-[var(--accent)]" />
            Link work item numbers
          </label>
        )}
      </div>
      <pre className="mt-3 max-h-[260px] overflow-auto rounded-xl bg-panel px-3 py-2.5 font-mono text-[12px] leading-relaxed whitespace-pre-wrap text-ink">
        {empty ? (
          <span className="text-ink-3">Log some hours and the summary writes itself.</span>
        ) : linked ? (
          // Shows the links the copy will carry.
          text.split(/(#\d{3,7}\b)/).map((part, i) =>
            i % 2 ? (
              <a key={i} href={`${base}${part.slice(1)}`} target="_blank" rel="noopener noreferrer" className="text-accent-text underline decoration-accent-text/40 underline-offset-2 hover:decoration-accent-text">
                {part}
              </a>
            ) : (
              part
            ),
          )
        ) : (
          text
        )}
      </pre>
    </section>
  );
}

/** The Week page: day cards and the grid (or the log of entries), with suggestions, the summary and history beside it. */
export function WeekPage({ items, focus, lookupItem, sprintItems, iterations, repo }) {
  const { config, team } = useApp();
  const mobile = useIsMobile();
  const [week, setWeek] = useState(weekOf());
  const [pickedDay, setPickedDay] = useState(null);
  const [mode, setMode] = useState(() => load('weekMode', 'grid'));
  const q = useWeek(week);
  const setCell = useSetCell();
  const adjust = useAdjust();
  const addRow = useAddRow();
  const removeRow = useRemoveRow();
  const dismiss = useDismissSuggestion();
  const rows = q.data?.rows || [];
  const [flashKey, flashRow] = useRowFlash(rows.map((r) => r.key));
  const isThisWeek = week === weekOf();
  const todaySlot = isThisWeek ? slotOf() : null;
  const sprint = sprintForWeek(iterations, week);
  const target = config.weekTargetHours || 40;
  const total = rows.reduce((a, r) => a + r.total, 0);
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const suggestions = useSuggestions({ focus, rows, week, lookupItem, repo });

  const hasWeekend = rows.some((r) => r.hours.sat || r.hours.sun);
  const hasAny = rows.some((r) => r.hours.any);
  const slots = [...WEEKDAYS, ...(hasWeekend ? ['sat', 'sun'] : []), ...(hasAny ? ['any'] : [])];
  // A phone's grid shows one day: the one picked above it, else today (or Monday in another week).
  const day = slots.includes(pickedDay) ? pickedDay : slots.includes(todaySlot) ? todaySlot : 'mon';
  const shown = mobile ? [day] : slots;

  // Suggested items with nothing logged this week show as empty rows, ready to type into.
  // One entry per short reason; branch reasons keep their link.
  const reasonsOf = (id) => {
    const seen = new Map();
    for (const w of suggestions.find((s) => s.id === id)?.why || []) if (!seen.has(w.short)) seen.set(w.short, w);
    return [...seen.values()];
  };
  const dismissed = new Set(q.data?.dismissed || []);
  const ghostIds = isThisWeek ? [...new Set(suggestions.map((s) => s.id))].filter((id) => !rows.some((r) => r.key === itemKey(id)) && !dismissed.has(itemKey(id))) : [];
  const allRows = [
    ...rows.map((r) => ({ ...r, ghost: false })),
    ...ghostIds.map((id) => {
      const i = lookupItem(id);
      return { key: itemKey(id), meta: { kind: 'item', id, title: i?.title, type: i?.type }, hours: {}, total: 0, ghost: true };
    }),
  ];
  const dayTotal = (s) => rows.reduce((a, r) => a + (r.hours[s] || 0), 0);

  // Items offered when logging from the Log view: pinned first, then anything with hours this week.
  const commit = (row, slot, hours, opts) => setCellUndoable(setCell, { week, row, slot, hours }, opts);
  const logToday = (item, hours) => {
    const change = { week: weekOf(), slot: slotOf(), delta: hours };
    const meta = { kind: 'item', id: item.id, title: item.title, type: item.type };
    adjust.mutate(
      { key: itemKey(item.id), meta, changes: [change] },
      {
        onSuccess: (r) =>
          recordLogged(adjust, { key: itemKey(item.id), meta, changes: [change], entryId: r?.entryId }, `Logged ${fmtHours(hours)}h today on ${item.title}`, {
            title: `Logged ${fmtHours(hours)}h today`,
            description: item.title,
          }),
        onError: (e) => toast.error("Couldn't log time", { description: e.message }),
      },
    );
  };

  const cols = mobile ? 'minmax(0,1fr) 76px 52px 36px' : `minmax(260px,1fr) repeat(${slots.length}, minmax(64px,104px)) 84px 116px`;

  return (
    <div className="grid gap-5 px-6 py-6 max-md:grid-cols-[minmax(0,1fr)] max-md:gap-4 max-md:px-3 max-md:py-4 xl:grid-cols-[minmax(0,1fr)_360px]">
      <section className="paper-soft shadow-card min-w-0 rounded-2xl border border-line bg-panel p-5 max-md:p-3.5">
        <header className="flex flex-wrap items-start gap-3">
          <div className="flex gap-1.5 pt-1.5">
            <IconButton label="Previous week" className="border border-line bg-raised" onClick={() => setWeek(addWeeks(week, -1))}>
              <ChevronLeft size={16} />
            </IconButton>
            <IconButton label="Next week" className="border border-line bg-raised" onClick={() => setWeek(addWeeks(week, 1))}>
              <ChevronRight size={16} />
            </IconButton>
          </div>
          <div className="min-w-0">
            <h1 className="font-display text-[30px] leading-tight font-medium text-ink max-md:text-[24px]">{isThisWeek ? 'This week' : weekLabel(week, { year: true })}</h1>
            <div className="text-[12.5px] text-ink-3">
              {isThisWeek ? weekLabel(week, { year: true }) : relativeWeeks(week)}
              {sprint && (
                <>
                  <span className="mx-1.5">·</span>
                  <SprintLink team={team} iteration={sprint} className="text-accent-text" />
                  {sprintDays(sprint, week) && `, ${sprintDays(sprint, week)}`}
                </>
              )}
            </div>
            {!isThisWeek && (
              <button type="button" onClick={() => setWeek(weekOf())} className="mt-1 text-[12px] text-ink-3 hover:text-ink hover:underline">
                Back to this week
              </button>
            )}
          </div>
          <div className="ml-auto flex items-center gap-4 max-md:ml-0 max-md:w-full max-md:justify-between">
            <Segmented
              value={mode}
              onChange={(v) => (setMode(v), save('weekMode', v))}
              options={[
                ['grid', 'Grid'],
                ['log', 'Log'],
              ]}
            />
            <div className="text-right">
              <div className="font-display text-[34px] leading-none font-medium text-ink tabular-nums">{fmtHours(total)}h</div>
              <div className="mt-1 text-[11.5px] text-ink-3">
                logged of {target}h · {Math.round((total / target) * 100)}%
              </div>
            </div>
          </div>
        </header>

        {mode === 'grid' && (
          <div className="mt-5 max-md:mt-4">
            {mobile ? (
              <DayPicker week={week} rows={rows} dayTarget={target / 5} slots={slots} picked={day} onPick={setPickedDay} />
            ) : (
              <DayCards week={week} rows={rows} dayTarget={target / 5} />
            )}
          </div>
        )}

        <CopyLastWeek week={week} className="mt-5" />
        {mode === 'log' ? (
          <div className="mt-5">
            <EntryLog week={week} lookupItem={lookupItem} dayTarget={target / 5} candidates={sprintItems} />
          </div>
        ) : (
          <div className="mt-5 overflow-x-auto rounded-xl border border-line bg-raised max-md:mt-4">
            <div className="min-w-fit max-md:min-w-0">
              <div className="grid items-center border-b border-line px-3 py-2.5 text-[10.5px] font-semibold tracking-[0.12em] text-ink-3 uppercase max-md:px-2.5" style={{ gridTemplateColumns: cols }}>
                <span>Work item</span>
                {shown.map((s) =>
                  s === 'any' ? (
                    <span key={s} className="text-center">Week</span>
                  ) : (
                    <span key={s} className="flex flex-col items-center gap-0.5">
                      <span className={cx(s === todaySlot && 'text-accent-text')}>{DAY_LABELS[s]}</span>
                      <span
                        className={cx(
                          'flex size-8 items-center justify-center rounded-full font-display text-[19px] font-medium tracking-normal normal-case tabular-nums',
                          s === todaySlot ? 'bg-accent text-accent-ink' : 'text-ink',
                        )}
                      >
                        {dayDate(week, s).getDate()}
                      </span>
                      <span className="text-[9.5px]">{dayDate(week, s).toLocaleDateString([], { month: 'short' })}</span>
                    </span>
                  ),
                )}
                <span className="text-right">{mobile ? 'Week' : 'Total'}</span>
                <span />
              </div>
              {allRows.map((r, ri) => {
                const m = r.meta || {};
                const isLabel = r.key.startsWith('label:');
                const id = isLabel ? null : m.id || Number(r.key.slice(3));
                const live = id ? lookupItem(id) : null;
                const item = id ? live || { id, title: m.title || rowTitle(r), type: m.type } : null;
                const group = m.group || (live ? groupNodeOf(live, byId) : null);
                const row = (
                  <div data-row-key={r.key} className={cx('group grid items-center border-b border-line px-3 last:border-b-0 max-md:px-2.5', r.ghost ? 'bg-panel/60' : '', r.key === flashKey && 'reveal-flash')} style={{ gridTemplateColumns: cols }}>
                    <div className="min-w-0 py-2 pr-3">
                      {isLabel ? (
                        <div className="flex items-center gap-1.5 text-[13.5px] font-medium text-ink">
                          <Tag size={13} className="shrink-0 text-ink-3" />
                          <LabelName rowKey={r.key} label={m.label || r.key.slice(6)} />
                        </div>
                      ) : (
                        <>
                          <div className="flex min-w-0 items-baseline gap-1.5 text-[11.5px] text-ink-3">
                            {group && (
                              <>
                                <span className="size-1.5 shrink-0 self-center rounded-full" style={{ background: hashColor(group.title) }} />
                                <Truncate>{group.title}</Truncate>
                              </>
                            )}
                            <CopyId id={id} className="!top-0 text-[11px]" />
                          </div>
                          <div className="text-[13.5px] font-medium text-ink">
                            <ItemLink item={item} iconSize={9} lines={mobile ? 2 : undefined} />
                          </div>
                          {r.ghost && (
                            <Truncate as="div" className="text-[11.5px] text-ink-3">
                              <span className="font-medium text-accent-text">Suggested</span>
                              {reasonsOf(id).map((w) => (
                                <span key={w.short}>
                                  {' · '}
                                  {w.url ? (
                                    <Tip content={w.branch}>
                                      <a href={w.url} target="_blank" rel="noopener noreferrer" className="underline decoration-line-strong underline-offset-2 hover:text-accent-text">
                                        {w.short}
                                      </a>
                                    </Tip>
                                  ) : (
                                    w.short
                                  )}
                                </span>
                              ))}
                            </Truncate>
                          )}
                        </>
                      )}
                    </div>
                    {shown.map((s, ci) => (
                      <div key={s}>
                        <Cell boxed value={r.hours[s]} row={ri} col={ci} today={s === todaySlot} ghost={r.ghost} onCommit={(h, o) => commit(r, s, h, o)} />
                      </div>
                    ))}
                    <span className="text-right font-mono text-[13px] font-semibold text-ink tabular-nums">{r.total ? `${fmtHours(r.total)}h` : '–'}</span>
                    <span className="flex items-center justify-end gap-0.5 pl-2 max-md:pl-1">
                      {isThisWeek && !r.ghost && <TimerButton rowKey={r.key} meta={r.meta} compact />}
                      {r.ghost && (
                        <IconButton label="Not this week" className="size-7 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-md:opacity-100" onClick={() => dismiss({ week, key: r.key, name: item?.title })}>
                          <X size={13} />
                        </IconButton>
                      )}
                      {!r.ghost && (
                        <IconButton
                          label="Remove row from this week"
                          className="size-7 opacity-0 group-hover:opacity-100 max-md:hidden"
                          onClick={() => (r.total === 0 || window.confirm(`Remove ${fmtHours(r.total)}h logged on "${item?.title || m.label}" this week?`) ? removeRow.mutate({ week, key: r.key }) : null)}
                        >
                          <Trash2 size={13} />
                        </IconButton>
                      )}
                    </span>
                  </div>
                );
                return item ? (
                  <ItemContextMenu key={r.key} item={item}>
                    {row}
                  </ItemContextMenu>
                ) : (
                  <div key={r.key}>{row}</div>
                );
              })}
              {!allRows.length && <div className="px-3 py-8 text-center text-[13px] text-ink-3">Nothing logged {isThisWeek ? 'yet this week' : 'this week'}.</div>}
              <div className="grid items-center border-t border-line-strong bg-panel/60 px-3 py-2.5 text-[13px] max-md:px-2.5" style={{ gridTemplateColumns: cols }}>
                <span className="font-semibold text-ink">Day total</span>
                {shown.map((s) => (
                  <span key={s} className={cx('text-center font-mono font-semibold tabular-nums', s === todaySlot ? 'text-accent-text' : 'text-ink')}>
                    {dayTotal(s) ? `${fmtHours(dayTotal(s))}h` : '–'}
                  </span>
                ))}
                <span className="text-right font-mono font-semibold text-ink tabular-nums">{fmtHours(total)}h</span>
                <span />
              </div>
            </div>
          </div>
        )}

        {mode === 'grid' && (
          <div className="mt-3 flex items-center gap-3">
            <AddRow
              candidates={sprintItems}
              lookupItem={lookupItem}
              existingKeys={allRows.map((r) => r.key)}
              onAdd={(row) => (flashRow(row.key), addRow.mutate({ week, ...row }, { onError: (e) => toast.error("Couldn't add row", { description: e.message }) }))}
              trigger={
                <button type="button" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-dashed border-line-strong px-3 text-[12.5px] font-medium text-ink-2 hover:border-ink hover:text-ink">
                  <Plus size={14} /> Add a row
                </button>
              }
            />

          </div>
        )}
      </section>

      <aside className="space-y-4">
        {isThisWeek && <WorthLogging suggestions={suggestions} onLog={logToday} />}
        <SummaryCard rows={rows} sprint={sprint} week={week} />
        <section className="shadow-card rounded-2xl border border-line bg-raised p-4">
          <PastWeeks current={week} onPick={(w) => (setWeek(w), setMode('log'), save('weekMode', 'log'))} vertical limit={4} lookupItem={lookupItem} />
        </section>
      </aside>
    </div>
  );
}
