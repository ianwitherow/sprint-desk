import { useEffect, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { DayPicker } from 'react-day-picker';
import { CalendarDays, ChevronLeft, ChevronRight, Clock } from 'lucide-react';
import { cx } from '../lib/util.js';

// Date and time pickers in Sprint Desk's own style, in place of the browser's. Values are local, as the native inputs
// give them: 'YYYY-MM-DD' and 'HH:MM'.

const pad = (n) => String(n).padStart(2, '0');
const toDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromDay = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
};
const minutes = (hhmm) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const hhmm = (mins) => `${pad(Math.floor(mins / 60) % 24)}:${pad(mins % 60)}`;

/** "9:00 AM" for '09:00'. */
export function timeLabel(value) {
  const m = minutes(value);
  if (m == null) return '';
  const d = new Date();
  d.setHours(Math.floor(m / 60), m % 60, 0, 0);
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/** A typed time: "14:30", "2:30pm", "2pm", "930am". Null when it isn't one. */
function parseTime(text) {
  const t = text.trim().toLowerCase().replace(/\s+/g, '');
  const m = /^(\d{1,2})(?::?(\d{2}))?(a|am|p|pm)?$/.exec(t);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] || 0);
  if (m[3]?.startsWith('p') && h < 12) h += 12;
  if (m[3]?.startsWith('a') && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return hhmm(h * 60 + min);
}

const trigger =
  'inline-flex h-8 min-w-0 items-center gap-1.5 rounded-lg border border-line-strong bg-panel px-2 text-[12.5px] text-ink outline-none hover:border-ink-3 focus-visible:border-accent-text data-[state=open]:border-accent-text';
const panel = 'z-[90] rounded-xl border border-line-strong bg-raised p-2 shadow-2xl shadow-black/25 data-[state=open]:animate-rise';

const DAY_CLASSES = {
  root: 'text-[12.5px] text-ink',
  months: 'relative',
  month_caption: 'flex h-8 items-center px-2 font-display text-[15px] font-medium',
  nav: 'absolute top-0 right-0 flex h-8 items-center gap-0.5',
  button_previous: 'flex size-7 items-center justify-center rounded-lg text-ink-3 hover:bg-hover hover:text-ink disabled:opacity-30',
  button_next: 'flex size-7 items-center justify-center rounded-lg text-ink-3 hover:bg-hover hover:text-ink disabled:opacity-30',
  month_grid: 'mt-1 border-collapse',
  weekday: 'size-8 text-[10.5px] font-semibold tracking-[0.08em] text-ink-3 uppercase',
  day: 'p-0 text-center',
  day_button: 'size-8 rounded-lg tabular-nums transition-colors hover:bg-hover disabled:pointer-events-none',
  today: 'font-semibold text-accent-text',
  selected: '[&>button]:bg-accent [&>button]:text-accent-ink [&>button]:hover:bg-accent',
  outside: 'text-ink-3/60',
  disabled: 'text-ink-3/40',
};

function Chevron({ orientation }) {
  return orientation === 'left' ? <ChevronLeft size={15} /> : <ChevronRight size={15} />;
}

/** A day, picked from a calendar. `min` (a Date) greys out the days before it. */
export function DateField({ value, onChange, min, className, 'aria-label': label = 'Day' }) {
  const [open, setOpen] = useState(false);
  const day = fromDay(value);
  const thisYear = day && day.getFullYear() === new Date().getFullYear();
  const text = day ? day.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: thisYear ? undefined : 'numeric' }) : 'Pick a day';
  const floor = min ? new Date(min.getFullYear(), min.getMonth(), min.getDate()) : null;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" aria-label={label} className={cx(trigger, className)}>
          <CalendarDays size={13} className="shrink-0 text-ink-3" />
          <span className="truncate">{text}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} onClick={(e) => e.stopPropagation()} className={panel}>
          <DayPicker
            mode="single"
            selected={day || undefined}
            defaultMonth={day || new Date()}
            onSelect={(d) => {
              if (!d) return;
              onChange(toDay(d));
              setOpen(false);
            }}
            disabled={floor ? { before: floor } : undefined}
            showOutsideDays
            classNames={DAY_CLASSES}
            components={{ Chevron }}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** A time of day: picked from a list in `step`-minute steps, or typed ("2:30pm", "14:30") into the box above it. */
export function TimeField({ value, onChange, step = 15, className, 'aria-label': label = 'Time' }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const listRef = useRef(null);
  const current = minutes(value);
  const slots = [];
  for (let m = 0; m < 24 * 60; m += step) slots.push(m);
  if (current != null && !slots.includes(current)) slots.splice(slots.findIndex((m) => m > current) >>> 0, 0, current);
  useEffect(() => {
    if (!open) return;
    setTyped('');
    // After the list has rendered in its portal.
    const id = requestAnimationFrame(() => listRef.current?.querySelector('[data-on="true"]')?.scrollIntoView({ block: 'center' }));
    return () => cancelAnimationFrame(id);
  }, [open]);
  const pick = (v) => {
    onChange(v);
    setOpen(false);
  };
  const parsed = typed ? parseTime(typed) : null;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" aria-label={label} className={cx(trigger, className)}>
          <Clock size={13} className="shrink-0 text-ink-3" />
          <span className="truncate">{value ? timeLabel(value) : 'Pick a time'}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} onClick={(e) => e.stopPropagation()} className={cx(panel, 'w-[150px] p-1.5')}>
          <form onSubmit={(e) => (e.preventDefault(), parsed && pick(parsed))}>
            <input
              autoFocus
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder="Type a time"
              aria-label={`${label}, typed`}
              className={cx(
                'mb-1 h-8 w-full rounded-lg border bg-panel px-2 text-[12.5px] text-ink outline-none placeholder:text-ink-3',
                typed && !parsed ? 'border-warn' : 'border-line-strong focus:border-accent-text',
              )}
            />
          </form>
          <div ref={listRef} className="max-h-[220px] overflow-y-auto overscroll-contain">
            {slots.map((m) => {
              const v = hhmm(m);
              const on = m === current;
              return (
                <button
                  key={m}
                  type="button"
                  data-on={on}
                  onClick={() => pick(v)}
                  className={cx('block w-full rounded-md px-2 py-1 text-left text-[12.5px] tabular-nums', on ? 'bg-accent text-accent-ink' : 'text-ink hover:bg-hover')}
                >
                  {timeLabel(v)}
                </button>
              );
            })}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
