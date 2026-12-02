import { createContext, useContext, useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Popover from '@radix-ui/react-popover';
import { Play, Square, Timer as TimerIcon } from 'lucide-react';
import { toast } from 'sonner';
import { DAY_LABELS, DAYS, fmtElapsed, fmtHours, slotOf, useAdjust, useNow, useTimer, useTimerActions, weekOf } from '../lib/time.js';
import { cx, load } from '../lib/util.js';
import { TimerCheckIn } from './TimerCheckIn.jsx';
import { Button, Tip } from './ui.jsx';

const LONG_TIMER_HOURS = 10;
const TimerCtx = createContext(null);
export const useTimerControl = () => useContext(TimerCtx);

/** Owns the single running timer: start/stop, undo toasts, and the "left it running?" check. */
export function TimerProvider({ enabled, titleFor, switchTargets = [], children }) {
  const timer = useTimer(enabled).data || null;
  const { start, stop, discard, snooze, shift } = useTimerActions();
  const tick = useNow(!!timer, 15000);
  // Hides a check-in right away once answered, before the server's new check-in time arrives.
  const [answered, setAnswered] = useState(null);
  const due = !!timer?.checkInAt && tick >= new Date(timer.checkInAt).getTime() && answered !== timer.checkInAt;
  const [sleep, setSleep] = useState(null);
  const adjust = useAdjust();
  const [confirm, setConfirm] = useState(null);

  const undo = (stopped) => adjust.mutate({ key: stopped.key, changes: stopped.changes.map((c) => ({ ...c, delta: -c.delta })), undoOf: stopped.entryId });
  const reportStopped = (stopped) => {
    if (!stopped) return;
    if (!stopped.hours) {
      toast('Timer stopped', { description: 'Under a minute, so nothing was logged.' });
      return;
    }
    toast.success(`Logged ${fmtHours(stopped.hours)}h`, { description: titleFor(stopped.key), action: { label: 'Undo', onClick: () => undo(stopped) } });
  };
  const elapsedHours = () => (timer ? (Date.now() - new Date(timer.start).getTime()) / 3600000 : 0);

  const doStart = (key, meta) =>
    start.mutate(
      { key, meta },
      {
        onSuccess: (r) => {
          reportStopped(r.stopped);
          toast('Timer started', { description: titleFor(key) });
        },
        onError: (e) => toast.error("Couldn't start the timer", { description: e.message }),
      },
    );
  const doStop = (hours, source) =>
    stop.mutate({ ...(hours == null ? {} : { hours }), ...(source ? { source } : {}) }, {
      onSuccess: (r) => reportStopped(r.stopped),
      onError: (e) => toast.error("Couldn't stop the timer", { description: e.message }),
    });

  const startTimer = (key, meta) => {
    if (timer && elapsedHours() > LONG_TIMER_HOURS) {
      setConfirm({ hours: Math.round(elapsedHours() * 4) / 4, then: () => doStart(key, meta) });
      return;
    }
    doStart(key, meta);
  };
  const stopTimer = () => {
    if (!timer) return;
    if (elapsedHours() > LONG_TIMER_HOURS) {
      setConfirm({ hours: Math.round(elapsedHours() * 4) / 4 });
      return;
    }
    doStop();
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

  const answer = () => {
    if (timer?.checkInAt) setAnswered(timer.checkInAt);
    setSleep(null);
  };
  const keepGoing = () => {
    const wasDue = due;
    answer();
    if (wasDue) snooze.mutate();
  };

  const value = {
    due,
    timer,
    isRunning: (key) => timer?.key === key,
    startTimer,
    stopTimer,
    toggle: (key, meta) => (timer?.key === key ? stopTimer() : startTimer(key, meta)),
  };

  return (
    <TimerCtx.Provider value={value}>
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
          discard.mutate(undefined, { onSuccess: () => toast('Timer discarded') });
        }}
        onSleep={(count) => {
          const gap = sleep ? new Date(sleep.to) - new Date(sleep.from) : 0;
          setSleep(null);
          if (!count && gap > 0) shift.mutate(gap, { onSuccess: () => toast(`Left out ${fmtHours(Math.round((gap / 3600000) * 100) / 100)}h asleep`) });
        }}
      />
      <LongTimerDialog
        state={confirm}
        title={timer ? titleFor(timer.key) : ''}
        onClose={() => setConfirm(null)}
        onLog={(hours) => {
          const then = confirm?.then;
          setConfirm(null);
          doStop(hours);
          then?.();
        }}
        onDiscard={() => {
          const then = confirm?.then;
          setConfirm(null);
          discard.mutate(undefined, { onSuccess: () => toast('Timer discarded') });
          then?.();
        }}
      />
    </TimerCtx.Provider>
  );
}

function LongTimerDialog({ state, title, onClose, onLog, onDiscard }) {
  const [hours, setHours] = useState('');
  return (
    <Dialog.Root open={!!state} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[75] bg-black/50 backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          onOpenAutoFocus={() => setHours(String(state?.hours ?? ''))}
          className="fixed top-1/2 left-1/2 z-[76] w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-line-strong bg-raised p-6 shadow-2xl data-[state=open]:animate-rise"
        >
          <Dialog.Title className="font-display text-[22px] font-medium">Timer ran {fmtHours(state?.hours)}h</Dialog.Title>
          <p className="mt-2 text-[13px] text-ink-2">
            The timer for <span className="text-ink">{title}</span> has been running a long time. How many hours should be logged?
          </p>
          <form
            className="mt-4 flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              onLog(Number(hours) || 0);
            }}
          >
            <input
              autoFocus
              inputMode="decimal"
              value={hours}
              onChange={(e) => setHours(e.target.value.replace(/[^\d.]/g, ''))}
              className="h-9 w-24 rounded-lg border border-line-strong bg-panel px-3 font-mono text-[14px] outline-none focus:border-accent-text"
              aria-label="Hours to log"
            />
            <span className="text-[13px] text-ink-3">hours</span>
            <span className="flex-1" />
            <Button variant="ghost" onClick={onDiscard}>Discard</Button>
            <Button variant="primary" type="submit">Log</Button>
          </form>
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
        {running && fmtElapsed(now - new Date(ctl.timer.start).getTime())}
      </button>
    </Tip>
  );
}

/** Running timer readout for the top bar. */
export function TimerPill({ titleFor, onOpen }) {
  const ctl = useTimerControl();
  const timer = ctl?.timer;
  const now = useNow(!!timer);
  if (!timer) return null;
  const id = timer.key.startsWith('wi:') ? Number(timer.key.slice(3)) : null;
  return (
    <div
      className={cx(
        'flex h-9 shrink-0 items-center gap-1 rounded-lg border pr-1 pl-2.5 text-[12.5px]',
        ctl.due ? 'border-warn/50 bg-warn-soft' : 'border-accent-text/40 bg-accent-soft',
      )}
    >
      <Tip content={`Timing ${titleFor(timer.key)}`}>
        <button type="button" onClick={() => id && onOpen(id)} className="flex items-center gap-2 rounded-md px-0.5 font-mono tabular-nums text-ink">
          <span className="live-dot size-2 rounded-full bg-accent" />
          {fmtElapsed(now - new Date(timer.start).getTime())}
        </button>
      </Tip>
      <Tip content="Stop and log" icon>
        <button type="button" onClick={ctl.stopTimer} aria-label="Stop timer" className="flex size-7 items-center justify-center rounded-md text-ink hover:bg-raised">
          <Square size={11} className="fill-current" />
        </button>
      </Tip>
    </div>
  );
}

const QUICK = [0.25, 0.5, 1, 2];

/**
 * Popover for logging hours without the timer. `targets` lets a pinned parent log to itself or one of its children.
 * `children` is the trigger.
 */
export function LogHours({ targets, weekHours, children }) {
  const [open, setOpen] = useState(false);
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
        onSuccess: (r) =>
          toast.success(`Logged ${fmtHours(hours)}h ${slot === 'any' ? 'this week' : `on ${DAY_LABELS[slot]}`}`, {
            description: target.title,
            action: { label: 'Undo', onClick: () => adjust.mutate({ key: target.key, changes: [{ ...change, delta: -hours }], undoOf: r?.entryId }) },
          }),
        onError: (e) => toast.error("Couldn't log time", { description: e.message }),
      },
    );
    setCustom('');
    setOpen(false);
  };

  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setTargetKey(targets[0]?.key);
      }}
    >
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          onClick={(e) => e.stopPropagation()}
          className="z-[80] w-[300px] rounded-xl border border-line-strong bg-raised p-3 shadow-2xl shadow-black/25 data-[state=open]:animate-rise"
        >
          <div className="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-3">
            <TimerIcon size={12} /> Log time
            {weekHours != null && <span className="ml-auto normal-case tracking-normal">{fmtHours(weekHours)}h this week</span>}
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
          <div className="mt-2.5 flex flex-wrap gap-1" role="radiogroup" aria-label="Day">
            {['mon', 'tue', 'wed', 'thu', 'fri'].map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={slot === s}
                onClick={() => setSlot(s)}
                className={cx(
                  'h-6 rounded-md px-2 text-[11.5px] font-medium transition-colors',
                  slot === s ? 'bg-ink text-bg' : 'text-ink-2 hover:bg-hover',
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
              log(Number(custom));
            }}
          >
            <input
              inputMode="decimal"
              value={custom}
              onChange={(e) => setCustom(e.target.value.replace(/[^\d.]/g, ''))}
              placeholder="Hours, e.g. 3.5"
              aria-label="Hours"
              className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-panel px-2.5 font-mono text-[12.5px] outline-none placeholder:font-sans placeholder:text-ink-3 focus:border-accent-text"
            />
            <Button size="sm" variant="primary" type="submit" disabled={!(Number(custom) > 0)}>
              Log
            </Button>
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
