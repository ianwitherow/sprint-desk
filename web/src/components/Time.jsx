import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { useStable } from '../lib/stable.js';
import * as Dialog from '@radix-ui/react-dialog';
import * as Popover from '@radix-ui/react-popover';
import { ChevronDown, Pause, Pencil, Play, Square, Timer as TimerIcon, X } from 'lucide-react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import {
  DAY_LABELS,
  DAYS,
  announceTime,
  fmtElapsed,
  fmtHM,
  fmtHours,
  invalidateTime,
  onTimeMessage,
  recordLogged,
  slotOf,
  useAdjust,
  useEntries,
  useNow,
  usePaused,
  useTimer,
  useTimerActions,
  useTimerList,
  weekOf,
} from '../lib/time.js';
import { cx, load } from '../lib/util.js';
import { record } from '../lib/undo.js';
import { ItemContextMenu } from './ItemContextMenu.jsx';
import { TimerCheckIn } from './TimerCheckIn.jsx';
import { Button, IconButton, ItemLink, Tip, Truncate, useApp, useLinger, CloseX } from './ui.jsx';
import { TimeField } from './DateTime.jsx';
import { useChangeState } from '../lib/api.js';
import { startFor } from '../lib/workflow.js';
import { automatedState } from '../lib/automations.js';
import { MathInput } from './MathInput.jsx';
import { evalMath } from '../lib/math.js';

const LONG_TIMER_HOURS = 10;
const clock = (d) => new Date(d).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const pad = (n) => String(n).padStart(2, '0');
const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const fmtDur = (ms) => {
  const m = Math.max(0, Math.round(ms / 60000));
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};
/** A typed "14:05" as the latest such moment that isn't in the future: today, or yesterday if it's still to come. */
function lastAt(value) {
  const [h, m] = value.split(':').map(Number);
  const d = new Date();
  d.setHours(h, m, 0, 0);
  if (d.getTime() > Date.now()) d.setDate(d.getDate() - 1);
  return d;
}
const TimerCtx = createContext(null);
export const useTimerControl = () => useContext(TimerCtx);

/**
 * Owns the single running timer: start/stop/pause, undo toasts, and the "left it running?" check. With time tracking
 * off (`off`, Settings > Time tracking) there's no timer to reach, so every timer control hides.
 */
export function TimerProvider({ enabled, off = false, titleFor, lookupItem, switchTargets = [], children }) {
  // Off: a timer left from before is kept, but nothing asks about it.
  const timerQ = useTimer(enabled);
  const timer = off ? null : timerQ.data || null;
  const app = useApp();
  const changeState = useChangeState();
  // A pause belongs to its day: the next morning the top bar goes back to its usual resume button.
  const pausedQ = usePaused(enabled);
  const pausedRaw = off ? null : pausedQ.data || null;
  const paused = !timer && pausedRaw && new Date(pausedRaw.at).toDateString() === new Date().toDateString() ? pausedRaw : null;
  const { start, stop, discard, restore, restoreListed, snooze, shift, remove, startAt } = useTimerActions();
  const tick = useNow(!!timer, 15000);
  // Hides a check-in right away once answered, before the server's new check-in time arrives.
  const [answered, setAnswered] = useState(null);
  const due = !!timer?.checkInAt && tick >= new Date(timer.checkInAt).getTime() && answered !== timer.checkInAt;
  const [sleep, setSleep] = useState(null);
  const [confirm, setConfirm] = useState(null);

  const reportStopped = (stopped, pause) => {
    if (!stopped) return;
    if (!stopped.hours) {
      // A pause keeps even a few seconds: they carry into the next stretch.
      if (pause) toast('Timer paused', { description: titleFor(stopped.key) });
      else toast('Timer stopped', { description: 'Under a minute, so nothing was logged.' });
      return;
    }
    const h = fmtHours(stopped.hours);
    toast.success(pause ? `Paused · logged ${h}h` : `Logged ${h}h`, { description: titleFor(stopped.key) });
  };
  const discardTimer = () =>
    discard.mutate(undefined, {
      onSuccess: (r) => {
        if (!r.discarded) return;
        const name = titleFor(r.discarded.key);
        const fail = (e) => toast.error("Couldn't change the timer", { description: e.message });
        record(
          `Discarded the timer on ${name}`,
          { undo: () => restore.mutateAsync(r.discarded).catch(fail), redo: () => discard.mutateAsync().catch(fail) },
          { title: 'Timer discarded', description: name },
        );
      },
      onError: (e) => toast.error("Couldn't discard the timer", { description: e.message }),
    });
  const elapsedHours = () => (timer ? (Date.now() - new Date(timer.start).getTime()) / 3600000 : 0);

  // What a backdated start changed beyond the timer itself: time taken off the run before it, or where it had to stop.
  const startNotes = (r) =>
    [
      r.trimmed?.hours > 0 && `Took ${fmtDur(r.trimmed.hours * 3600000)} off ${titleFor(r.trimmed.key)}, which was running then.`,
      r.limit?.why === 'start' && `It can't start before ${clock(r.limit.at)}, when ${titleFor(r.limit.key)} started.`,
      r.limit?.why === 'end' && `It can't start before ${clock(r.limit.at)}: ${titleFor(r.limit.key)} has hours set by hand up to then.`,
    ]
      .filter(Boolean)
      .join(' ');
  // `at` backdates the start ("I started 15 minutes ago").
  const doStart = (key, meta, at) =>
    start.mutate(
      { key, meta, ...(at ? { start: at.toISOString() } : {}) },
      {
        onSuccess: (r) => {
          reportStopped(r.stopped);
          const title = key === paused?.key ? 'Timer resumed' : 'Timer started';
          const description = at ? [`${titleFor(key)}, from ${clock(r.timer.start)}.`, startNotes(r)].filter(Boolean).join(' ') : titleFor(key);
          // Timing something usually means you've started it: move it along (Settings > Automations), or offer to.
          const item = key.startsWith('wi:') ? lookupItem?.(Number(key.slice(3))) : null;
          // Not with a read-only token, which can't change the state.
          const auto = app?.readOnly ? null : automatedState(app?.config, app?.types, 'timerStart', item);
          const target = app?.readOnly ? null : startFor(app?.config, app?.types, item);
          if (auto) changeState(item, auto, { title, description: `${description} · moved to ${auto} (was ${item.state})` });
          else if (target) toast(title, { description, duration: 8000, action: { label: `Set to ${target}`, onClick: () => changeState(item, target) } });
          else toast(title, { description });
        },
        onError: (e) => toast.error("Couldn't start the timer", { description: e.message }),
      },
    );
  // `pause` logs the stretch the same way, and keeps the item ready to resume.
  const doStop = (hours, source, pause) =>
    stop.mutate({ ...(hours == null ? {} : { hours }), ...(source ? { source } : {}), ...(pause ? { pause: true } : {}) }, {
      onSuccess: (r) => reportStopped(r.stopped, pause),
      onError: (e) => toast.error(pause ? "Couldn't pause the timer" : "Couldn't stop the timer", { description: e.message }),
    });

  const startTimer = (key, meta, at) => {
    if (timer && elapsedHours() > LONG_TIMER_HOURS) {
      setConfirm({ hours: Math.round(elapsedHours() * 4) / 4, then: () => doStart(key, meta, at) });
      return;
    }
    doStart(key, meta, at);
  };
  // Moves the running timer's start, with Undo (which also gives back any time taken off the run before it).
  const setStart = (date) => {
    if (!timer) return;
    const from = timer.start;
    const again = (b) => startAt.mutateAsync(b).catch((e) => toast.error("Couldn't move the timer's start", { description: e.message }));
    startAt.mutate(
      { start: date.toISOString() },
      {
        onSuccess: (r) => {
          const to = r.timer.start;
          record(
            `Moved the timer's start to ${clock(to)}`,
            { undo: () => again({ start: from, restore: r.trimmed?.before }), redo: () => again({ start: to }) },
            { title: `Timer started at ${clock(to)}`, description: startNotes(r) || titleFor(r.timer.key) },
          );
        },
        onError: (e) => toast.error("Couldn't move the timer's start", { description: e.message }),
      },
    );
  };
  const endTimer = (pause) => {
    if (!timer) return;
    if (elapsedHours() > LONG_TIMER_HOURS) {
      setConfirm({ hours: Math.round(elapsedHours() * 4) / 4, pause });
      return;
    }
    doStop(undefined, undefined, pause);
  };
  // A long gap between ticks means the computer slept (or the tab was frozen) while the timer ran.
  useEffect(() => {
    if (!timer) return;
    let last = Date.now();
    const id = setInterval(() => {
      const now = Date.now();
      const from = Math.max(last, new Date(timer.start).getTime());
      if (now - from > 15 * 60000) setSleep({ from: new Date(from).toISOString(), to: new Date(now).toISOString() });
      last = now;
    }, 30000);
    return () => clearInterval(id);
  }, [timer?.key, timer?.start]);

  // A due check-in also shows in the tab title, and as a notification when the tab is in the background.
  useEffect(() => {
    if (!due) return;
    const base = document.title;
    document.title = `⏱ Still working? · ${base}`;
    if (document.hidden && load('timerNotify', false) && 'Notification' in window && Notification.permission === 'granted') {
      const n = new Notification('Still working?', { body: titleFor(timer.key), tag: 'sprint-desk-timer' });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    }
    return () => {
      document.title = base;
    };
  }, [due]);

  // Another tab answered or changed the timer: refetch, and drop any prompt it already dealt with.
  const qc = useQueryClient();
  useEffect(
    () =>
      onTimeMessage((msg) => {
        if (msg.type === 'answered') {
          if (msg.checkInAt) setAnswered(msg.checkInAt);
          setSleep(null);
        } else if (msg.type === 'slept') setSleep(null);
        invalidateTime(qc);
      }),
    [qc],
  );

  const answer = () => {
    if (timer?.checkInAt) setAnswered(timer.checkInAt);
    setSleep(null);
    announceTime({ type: 'answered', checkInAt: timer?.checkInAt || null });
  };
  const keepGoing = () => {
    const wasDue = due;
    answer();
    if (wasDue) snooze.mutate();
  };

  // Every timer button reads this, so it only changes when the timers do; the actions keep their identity.
  const toggle = (key, meta) => (timer?.key === key ? endTimer(false) : startTimer(key, meta));
  // Undo puts it back on the list (and its pause); hours it logged on the way off stay logged.
  const removeTimer = (key) =>
    remove.mutate(key, {
      onSuccess: (r) => {
        const name = titleFor(key);
        const fail = (e) => toast.error("Couldn't change the timers", { description: e.message });
        record(
          `Took ${name} off the timers`,
          { undo: () => r.removed?.entry && restoreListed.mutateAsync(r.removed).catch(fail), redo: () => remove.mutateAsync(key).catch(fail) },
          { title: 'Removed from timers', description: r.stopped?.hours ? `Logged ${fmtHours(r.stopped.hours)}h on ${name}` : name },
        );
      },
      onError: (e) => toast.error("Couldn't remove the timer", { description: e.message }),
    });
  const actions = {
    titleFor: useStable(titleFor),
    startTimer: useStable(startTimer),
    stopTimer: useStable(() => endTimer(false)),
    pauseTimer: useStable(() => endTimer(true)),
    setStart: useStable(setStart),
    toggle: useStable(toggle),
    removeTimer: useStable(removeTimer),
  };
  const value = useMemo(
    () => ({ due, timer, paused, isRunning: (key) => timer?.key === key, isPaused: (key) => paused?.key === key, ...actions }),
    [due, timer, paused],
  );

  return (
    <TimerCtx.Provider value={off ? null : value}>
      {children}
      <TimerCheckIn
        open={!!timer && (due || !!sleep)}
        timer={timer}
        title={timer ? titleFor(timer.key) : ''}
        sleep={sleep}
        switchTargets={switchTargets}
        onStillWorking={keepGoing}
        onStopAt={(end) => {
          answer();
          stop.mutate({ end, source: 'checkin' }, { onSuccess: (r) => reportStopped(r.stopped), onError: (e) => toast.error("Couldn't stop the timer", { description: e.message }) });
        }}
        onLogHours={(hours) => {
          answer();
          doStop(hours, 'checkin');
        }}
        onSwitch={(t) => {
          answer();
          doStart(t.key, t.meta);
        }}
        onDiscard={() => {
          answer();
          discardTimer();
        }}
        onSleep={(count) => {
          const gap = sleep ? new Date(sleep.to) - new Date(sleep.from) : 0;
          setSleep(null);
          // Other tabs saw the same sleep; only this one should shift the timer for it.
          announceTime({ type: 'slept' });
          if (!count && gap > 0 && timer) {
            const from = timer.start;
            const fail = (e) => toast.error("Couldn't change the timer's start", { description: e.message });
            const label = `Left out ${fmtHours(Math.round((gap / 3600000) * 100) / 100)}h asleep`;
            shift.mutate(gap, {
              onSuccess: () => record(label, { undo: () => startAt.mutateAsync({ start: from }).catch(fail), redo: () => shift.mutateAsync(gap).catch(fail) }, { title: label }),
            });
          }
        }}
      />
      <LongTimerDialog
        state={confirm}
        title={timer ? titleFor(timer.key) : ''}
        onClose={() => setConfirm(null)}
        onLog={(hours) => {
          const then = confirm?.then;
          setConfirm(null);
          doStop(hours, undefined, confirm?.pause);
          then?.();
        }}
        onDiscard={() => {
          const then = confirm?.then;
          setConfirm(null);
          discardTimer();
          then?.();
        }}
      />
    </TimerCtx.Provider>
  );
}

function LongTimerDialog({ state: live, title, onClose, onLog, onDiscard }) {
  // Still shown while it animates out.
  const state = useLinger(live);
  const [hours, setHours] = useState('');
  return (
    <Dialog.Root open={!!live} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[75] bg-black/50 backdrop-blur-[2px] data-[state=closed]:animate-fade-out" />
        <Dialog.Content
          aria-describedby={undefined}
          onOpenAutoFocus={() => setHours(String(state?.hours ?? ''))}
          className="fixed top-1/2 left-1/2 z-[76] w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-line-strong bg-raised p-6 shadow-2xl data-[state=open]:animate-rise data-[state=closed]:animate-sink"
        >
          <Dialog.Title className="font-display text-[22px] font-medium">Timer ran {fmtHours(state?.hours)}h</Dialog.Title>
          <p className="mt-2 text-[13px] text-ink-2">
            The timer for <span className="text-ink">{title}</span> has been running a long time. How many hours should be logged?
          </p>
          <form
            className="mt-4 flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              onLog(evalMath(hours) || 0);
            }}
          >
            <MathInput
              autoFocus
              value={hours}
              onValue={setHours}
              className="h-9 w-24 rounded-lg border border-line-strong bg-panel px-3 font-mono text-[14px] outline-none focus:border-accent-text"
              aria-label="Hours to log"
            />
            <span className="text-[13px] text-ink-3">hours</span>
            <span className="flex-1" />
            <Button variant="ghost" onClick={onDiscard}>Discard</Button>
            <Button variant="primary" type="submit">Log</Button>
          </form>
          {/* Last, so opening focuses the dialog's own first control rather than this. */}
          <CloseX onClick={onClose} className="absolute top-6 right-4" />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Play/stop for one row. Shows live elapsed time while running. */
export function TimerButton({ rowKey, meta, compact = false, className }) {
  const ctl = useTimerControl();
  const running = ctl?.isRunning(rowKey);
  const now = useNow(running);
  const total = useTodayTotal();
  if (!ctl) return null;
  return (
    <Tip content={running ? 'Stop timer and log the time' : 'Start a timer (stops any other)'} icon>
      <button
        type="button"
        onClick={() => ctl.toggle(rowKey, meta)}
        aria-label={running ? 'Stop timer' : 'Start timer'}
        className={cx(
          'inline-flex shrink-0 items-center gap-1.5 rounded-md font-mono text-[11.5px] tabular-nums transition-colors',
          compact ? 'h-6 px-1.5' : 'h-7 px-2',
          running ? 'bg-accent text-accent-ink hover:brightness-105' : 'text-ink-3 hover:bg-line hover:text-ink',
          className,
        )}
      >
        {running ? <Square size={10} className="fill-current" /> : <Play size={11} className="fill-current" />}
        {running && fmtElapsed(total(rowKey, now))}
      </button>
    </Tip>
  );
}

/**
 * Picks when you really started: steps back from `base`, or a typed time (yesterday if that's still to come today).
 * `onSet(date)` applies it.
 */
function StartEditor({ base, verb, suffix, note, heading = 'When did you start?', onSet }) {
  const [draft, setDraft] = useState(() => new Date(base));
  const now = useNow(true, 15000);
  const back = (min) => setDraft((d) => new Date(Math.max(d.getTime() - min * 60000, Date.now() - 24 * 3600000 + 60000)));
  const yesterday = draft.toDateString() !== new Date(now).toDateString();
  const chip = 'h-7 flex-1 rounded-md border border-line-strong font-mono text-[12px] text-ink-2 tabular-nums transition-colors hover:border-accent-text hover:text-accent-text';
  return (
    <form
      className="w-[264px]"
      onSubmit={(e) => {
        e.preventDefault();
        onSet(draft);
      }}
    >
      <div className="flex items-center text-[10.5px] font-semibold tracking-[0.12em] text-ink-3 uppercase">
        {heading}
        <Popover.Close asChild>
          <CloseX small className="-my-1 -mr-1 ml-auto" />
        </Popover.Close>
      </div>
      <div className="mt-2 flex gap-1.5">
        {[5, 15, 30, 60].map((m) => (
          <button key={m} type="button" onClick={() => back(m)} className={chip}>
            −{m < 60 ? `${m}m` : '1h'}
          </button>
        ))}
      </div>
      <div className="mt-2 flex items-center gap-2">
        <TimeField value={hhmm(draft)} onChange={(v) => v && setDraft(lastAt(v))} step={5} aria-label="Start time" className="w-[120px]" />
        <span className="text-[12px] text-ink-3 tabular-nums">
          {yesterday && 'yesterday · '}
          {fmtDur(now - draft)} {suffix}
        </span>
      </div>
      {note && <p className="mt-2 text-[11.5px] leading-relaxed text-ink-3">{note}</p>}
      <Button variant="primary" size="sm" type="submit" className="mt-3 w-full justify-center">
        {verb} {clock(draft)}
      </Button>
    </form>
  );
}

const editorBox = 'z-[70] rounded-xl border border-line-strong bg-raised p-3 text-ink shadow-2xl shadow-black/25 data-[state=open]:animate-rise';

/**
 * "Started 9:42" by a running clock, or "Resumed 1:05" when the item already has time today (the clock shows the
 * day's total; this is when the current stretch began). Opens the editor to move that start.
 */
export function StartedAt({ className }) {
  const ctl = useTimerControl();
  const today = useTodayHours();
  const [open, setOpen] = useState(false);
  if (!ctl?.timer) return null;
  const resumed = (today.get(ctl.timer.key) || 0) > 0;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tip content={resumed ? 'Got back to it before you pressed Resume? Change it' : 'Started before you pressed Start? Change it'}>
        <Popover.Trigger asChild>
          <button type="button" className={cx('group/started inline-flex items-center gap-1 hover:underline', className)}>
            {resumed ? 'Resumed' : 'Started'} {clock(ctl.timer.start)}
            <Pencil size={10} className="opacity-50 group-hover/started:opacity-100" />
          </button>
        </Popover.Trigger>
      </Tip>
      <Popover.Portal>
        <Popover.Content sideOffset={6} align="start" collisionPadding={16} onCloseAutoFocus={(e) => e.preventDefault()} className={editorBox}>
          <StartEditor
            key={ctl.timer.start}
            base={ctl.timer.start}
            verb={resumed ? 'Resumed at' : 'Set start to'}
            suffix="so far"
            heading={resumed ? 'When did you get back to it?' : undefined}
            note="If another timer was running then, the overlap comes off it."
            onSet={(d) => {
              setOpen(false);
              ctl.setStart(d);
            }}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Starts (or resumes) the clock from when you actually began. */
export function StartFromEditor({ rowKey, meta, resume = false, onDone }) {
  const ctl = useTimerControl();
  if (!ctl) return null;
  return (
    <StartEditor
      base={Date.now()}
      verb={resume ? 'Resume from' : 'Start from'}
      suffix="ago"
      heading={resume ? 'When did you get back to it?' : undefined}
      note={ctl.timer ? 'The timer running now stops at that time instead.' : 'If another timer was running then, the overlap comes off it.'}
      onSet={(d) => {
        onDone?.();
        ctl.startTimer(rowKey, meta, d);
      }}
    />
  );
}

/** Today's logged hours per row key, from this week's entries. */
function useTodayHours() {
  const week = weekOf();
  const today = slotOf();
  const entries = useEntries(week).data?.entries || [];
  const m = new Map();
  for (const e of entries) for (const c of e.changes || []) if (c.week === week && c.slot === today) m.set(e.key, (m.get(e.key) || 0) + c.delta);
  return m;
}

/**
 * A function giving a row's time today in ms: what's logged today plus the running stretch (counted from midnight
 * if it began yesterday). This is what timer clocks show, so time adds up across pauses and switches.
 */
export function useTodayTotal() {
  const ctl = useTimerControl();
  const today = useTodayHours();
  return (key, now = Date.now()) => {
    let ms = (today.get(key) || 0) * 3600000;
    const t = ctl?.timer;
    // carryMs: seconds a pause couldn't log yet (hours are kept to 0.01h); they go in with the next stretch.
    if (t?.key === key) ms += (t.carryMs || 0) + now - Math.max(new Date(t.start).getTime(), new Date(now).setHours(0, 0, 0, 0));
    else if (ctl?.paused?.key === key) ms += ctl.paused.carryMs || 0;
    return Math.max(0, ms);
  };
}

const asItem = (t) => (t.key.startsWith('wi:') ? { id: Number(t.key.slice(3)), title: t.meta?.title || t.key, type: t.meta?.type } : null);

function TimerRow({ t, running, now, todayHours, titleFor }) {
  const ctl = useTimerControl();
  const total = useTodayTotal();
  const item = asItem(t);
  const logged = todayHours.get(t.key) || 0;
  const paused = ctl.isPaused(t.key);
  // Right-click anywhere on the row (its button and clock too) for the item's menu: pause, stop, state and the rest.
  return (
    <ItemContextMenu item={item}>
    <li className={cx('group/timer flex items-center gap-2.5 rounded-xl px-2 py-2', running && 'bg-accent-soft')}>
      <Tip content={running ? 'Stop and log' : paused ? 'Resume' : 'Start (stops the running one)'} icon>
        <button
          type="button"
          onClick={() => ctl.toggle(t.key, t.meta)}
          aria-label={running ? 'Stop timer' : paused ? 'Resume timer' : 'Start timer'}
          className={cx(
            'flex size-8 shrink-0 items-center justify-center rounded-full transition-colors',
            running ? 'bg-accent text-accent-ink hover:brightness-105' : 'border border-line-strong text-ink-2 hover:border-accent-text hover:text-accent-text',
          )}
        >
          {running ? <Square size={11} className="fill-current" /> : <Play size={12} className="ml-px fill-current" />}
        </button>
      </Tip>
      <div className="min-w-0 flex-1">
        {item ? <ItemLink item={item} iconSize={9} className="text-[13px] font-medium text-ink" /> : <Truncate as="div" className="text-[13px] font-medium text-ink">{t.meta?.label || titleFor(t.key)}</Truncate>}
        <div className="mt-0.5 flex items-center gap-2 font-mono text-[11px] text-ink-3 tabular-nums">
          {running ? (
            <>
              <span className="text-accent-text">{fmtElapsed(total(t.key, now))}</span>
              <StartedAt className="font-sans hover:text-ink" />
            </>
          ) : (
            <span>
              {paused && <span className="font-sans text-ink-2">Paused · </span>}
              {logged ? `${fmtHours(logged)}h logged today` : 'nothing logged today'}
            </span>
          )}
        </div>
      </div>
      <IconButton
        label={running ? 'Stop, log and remove from the list' : 'Remove from the list'}
        onClick={() => ctl.removeTimer(t.key)}
        className="size-7 opacity-0 transition-opacity group-hover/timer:opacity-100 focus-visible:opacity-100"
      >
        <X size={14} />
      </IconButton>
    </li>
    </ItemContextMenu>
  );
}

/**
 * The top bar's timer: the running one's clock and a stop button, or a resume button for the last one. Opens a
 * list of recently timed items, each with its own start/stop; only one runs at a time.
 */
export function TimerPill({ titleFor }) {
  const ctl = useTimerControl();
  const list = useTimerList().data || [];
  const timer = ctl?.timer;
  const now = useNow(!!timer);
  const todayHours = useTodayHours();
  const dayTotal = useTodayTotal();
  const [open, setOpen] = useState(false);
  if (!ctl || (!timer && !list.length)) return null;
  const paused = ctl.paused;
  // Resume picks up the paused one, or else the last one timed.
  const last = (paused && list.find((t) => t.key === paused.key)) || list[0];
  const total = [...todayHours.values()].reduce((a, b) => a + b, 0) + (timer ? (now - new Date(timer.start).getTime()) / 3600000 : 0);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <div
        className={cx(
          'flex h-9 shrink-0 items-center gap-0.5 rounded-lg border px-1 text-[12.5px]',
          !timer ? (paused ? 'border-line-strong bg-raised' : 'border-line bg-raised/70') : ctl.due ? 'border-warn/50 bg-warn-soft' : 'border-accent-text/40 bg-accent-soft',
        )}
      >
        {!timer && (
          <Tip content={`Resume ${titleFor(last.key)}`} icon>
            <button type="button" onClick={() => ctl.startTimer(last.key, last.meta)} aria-label="Resume timer" className="flex size-7 items-center justify-center rounded-md text-ink-2 hover:bg-hover hover:text-ink">
              <Play size={12} className="fill-current" />
            </button>
          </Tip>
        )}
        <Tip content={timer ? `Timing ${titleFor(timer.key)}: today so far` : paused ? `Paused: ${titleFor(paused.key)}, today so far` : 'Timers'}>
          <Popover.Trigger asChild>
            <button
              type="button"
              aria-label="Timers"
              className={cx('flex h-7 items-center gap-1.5 rounded-md px-1.5 tabular-nums hover:bg-raised/70', timer ? 'font-mono text-ink' : paused ? 'font-mono text-ink-2 hover:text-ink' : 'text-ink-3 hover:text-ink')}
            >
              {timer ? <span className="live-dot size-2 rounded-full bg-accent" /> : paused ? <Pause size={12} className="fill-current" /> : <TimerIcon size={14} />}
              {/* Under 1280px: the clock and a count, no wording or chevron (a running one keeps its time). */}
              {timer ? fmtElapsed(dayTotal(timer.key, now)) : paused ? fmtElapsed(dayTotal(paused.key)) : <span className="max-xl:hidden">{list.length > 1 ? `${list.length} timers` : 'Timer'}</span>}
              {!timer && !paused && list.length > 1 && <span className="font-sans text-[12px] font-medium text-ink-2 xl:hidden">{list.length}</span>}
              {timer && list.length > 1 && <span className="rounded-full bg-raised/80 px-1.5 font-sans text-[10.5px] font-semibold text-ink-2 max-xl:hidden">{list.length}</span>}
              <ChevronDown size={13} className={cx('text-ink-3 transition-transform max-xl:hidden', open && 'rotate-180')} />
            </button>
          </Popover.Trigger>
        </Tip>
        {timer && (
          <>
            <Tip content="Pause (logs the time so far)" icon>
              <button type="button" onClick={ctl.pauseTimer} aria-label="Pause timer" className="flex size-7 items-center justify-center rounded-md text-ink hover:bg-raised">
                <Pause size={12} className="fill-current" />
              </button>
            </Tip>
            <Tip content="Stop and log" icon>
              <button type="button" onClick={ctl.stopTimer} aria-label="Stop timer" className="flex size-7 items-center justify-center rounded-md text-ink hover:bg-raised">
                <Square size={11} className="fill-current" />
              </button>
            </Tip>
          </>
        )}
      </div>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          collisionPadding={16}
          onClickCapture={(e) => e.target.closest?.('[class*="group/link"]') && setTimeout(() => setOpen(false))}
          // Opening an item closes this panel; handing focus back to the trigger would close the item panel again.
          onCloseAutoFocus={(e) => e.preventDefault()}
          className="z-[60] w-[min(380px,calc(100vw-32px))] rounded-2xl border border-line-strong bg-raised p-2 shadow-2xl shadow-black/25 data-[state=open]:animate-rise"
        >
          <div className="flex items-baseline gap-2 px-2 pt-1.5 pb-2">
            <h2 className="font-display text-[17px] font-medium text-ink">Timers</h2>
            <span className="ml-auto font-mono text-[11.5px] text-ink-3 tabular-nums">{fmtHours(Math.round(total * 100) / 100)}h today</span>
            <Popover.Close asChild>
            <CloseX small className="-my-1 -mr-0.5 ml-1.5 self-center" />
          </Popover.Close>
          </div>
          <ul className="space-y-0.5">
            {list.map((t) => (
              <TimerRow key={t.key} t={t} running={timer?.key === t.key} now={now} todayHours={todayHours} titleFor={titleFor} />
            ))}
          </ul>
          <p className="px-2 pt-2 pb-1 text-[11.5px] leading-relaxed text-ink-3">Starting one stops the one running and logs it. Clocks show each item's time today.</p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const QUICK = [0.25, 0.5, 1, 2];

/**
 * Popover for logging hours without the timer. `targets` lets a pinned parent log to itself or one of its children.
 * `children` is the trigger.
 */
export function LogHours({ targets, weekHours, children }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          onClick={(e) => e.stopPropagation()}
          className="z-[80] w-[300px] rounded-xl border border-line-strong bg-raised p-3 shadow-2xl shadow-black/25 data-[state=open]:animate-rise"
        >
          <LogHoursForm targets={targets} weekHours={weekHours} onDone={() => setOpen(false)} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** LogHours' form on its own, for a popover that holds other things too. It starts fresh each time it's shown. */
export function LogHoursForm({ targets, weekHours, onDone }) {
  const [targetKey, setTargetKey] = useState(targets[0]?.key);
  const today = slotOf();
  const [slot, setSlot] = useState(DAYS.indexOf(today) < 5 ? today : 'fri');
  const [custom, setCustom] = useState('');
  const adjust = useAdjust();
  const target = targets.find((t) => t.key === targetKey) || targets[0];

  const log = (hours) => {
    if (!(hours > 0)) return;
    const change = { week: weekOf(), slot, delta: hours };
    adjust.mutate(
      { key: target.key, meta: target.meta, changes: [change] },
      {
        onSuccess: (r) => {
          const when = slot === 'any' ? 'this week' : `on ${DAY_LABELS[slot]}`;
          recordLogged(adjust, { key: target.key, meta: target.meta, changes: [change], entryId: r?.entryId }, `Logged ${fmtHours(hours)}h ${when} on ${target.title}`, {
            title: `Logged ${fmtHours(hours)}h ${when}`,
            description: target.title,
          });
        },
        onError: (e) => toast.error("Couldn't log time", { description: e.message }),
      },
    );
    setCustom('');
    onDone?.();
  };

  return (
    <>
      <div className="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-3">
        <TimerIcon size={12} /> Log time
        {weekHours != null && <span className="ml-auto normal-case tracking-normal">{fmtHM(weekHours)} this week</span>}
        <Popover.Close asChild>
          <CloseX small className={cx('-my-1 -mr-1', weekHours == null && 'ml-auto')} />
        </Popover.Close>
      </div>
      {targets.length > 1 && (
        <select
          value={targetKey}
          onChange={(e) => setTargetKey(e.target.value)}
          aria-label="Log to"
          className="mt-2.5 h-8 w-full rounded-lg border border-line bg-panel px-2 text-[12.5px] text-ink outline-none focus:border-accent-text"
        >
          {targets.map((t) => (
            <option key={t.key} value={t.key}>
              {t.label}
            </option>
          ))}
        </select>
      )}
      <div className="mt-2.5 inline-flex flex-wrap rounded-lg border border-line bg-sunken p-0.5" role="radiogroup" aria-label="Day">
        {['mon', 'tue', 'wed', 'thu', 'fri'].map((s) => (
          <button
            key={s}
            type="button"
            role="radio"
            aria-checked={slot === s}
            onClick={() => setSlot(s)}
            className={cx(
              'h-6 rounded-md px-2 text-[11.5px] font-medium transition-colors',
              slot === s ? 'bg-raised text-ink shadow-sm' : 'text-ink-3 hover:text-ink',
              s === today && slot !== s && 'underline decoration-dotted underline-offset-2',
            )}
          >
            {s === 'any' ? 'Any day' : DAY_LABELS[s]}
          </button>
        ))}
      </div>
      <div className="mt-2.5 grid grid-cols-4 gap-1">
        {QUICK.map((h) => (
          <button
            key={h}
            type="button"
            onClick={() => log(h)}
            className="h-8 rounded-lg border border-line bg-panel font-mono text-[12.5px] text-ink hover:border-accent-text/60 hover:bg-accent-soft"
          >
            +{h < 1 ? `${h * 60}m` : `${h}h`}
          </button>
        ))}
      </div>
      <form
        className="mt-2 flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          log(evalMath(custom));
        }}
      >
        <MathInput
          value={custom}
          onValue={setCustom}
          placeholder="Hours, e.g. 3.5"
          aria-label="Hours"
          className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-panel px-2.5 font-mono text-[12.5px] outline-none placeholder:font-sans placeholder:text-ink-3 focus:border-accent-text"
        />
        <Button size="sm" variant="primary" type="submit" disabled={!(evalMath(custom) > 0)}>
          Log
        </Button>
      </form>
    </>
  );
}
