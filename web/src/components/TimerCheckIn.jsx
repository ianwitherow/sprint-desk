import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Bot, GitBranch, Moon, Pencil, Play, Trash2, X } from 'lucide-react';
import { fmtElapsed, useTimerActivity } from '../lib/time.js';
import { cx } from '../lib/util.js';
import { Button, IconButton, useLinger } from './ui.jsx';
import { TimeField } from './DateTime.jsx';
import { MathInput } from './MathInput.jsx';
import { evalMath } from '../lib/math.js';

const clock = (d) => new Date(d).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const ACTIVITY_ICON = { push: GitBranch, claude: Bot, ado: Pencil };

/** "HH:MM" today, as an ISO time, clamped to the timer's range by the server. */
function todayAt(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.toISOString();
}

function Chip({ onClick, icon: Icon, children, hint }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-line bg-panel px-2.5 py-1.5 text-left text-[12.5px] text-ink-2 transition-colors hover:border-line-strong hover:text-ink"
    >
      {Icon && <Icon size={13} className="shrink-0 text-ink-3" />}
      <span className="min-w-0 truncate">{children}</span>
      {hint && <span className="shrink-0 font-mono text-[11.5px] text-ink-3">{hint}</span>}
    </button>
  );
}

/**
 * Asks what to do with a timer that has run past its check-in (or across a sleep). Closing it with Esc or the
 * X counts as "still working": nothing is logged and it asks again after the next interval.
 */
export function TimerCheckIn({ open, timer: liveTimer, title, sleep, switchTargets, onStillWorking, onStopAt, onLogHours, onSwitch, onDiscard, onSleep }) {
  // Still shown while it animates out, after a stop clears the timer.
  const timer = useLinger(liveTimer);
  const [time, setTime] = useState('');
  const [hours, setHours] = useState('');
  const due = !!timer && !!timer.checkInAt && Date.now() >= new Date(timer.checkInAt).getTime();
  const id = timer?.key.startsWith('wi:') ? Number(timer.key.slice(3)) : null;
  const activity = useTimerActivity(id, timer?.start, open && due).data || [];
  const elapsed = timer ? fmtElapsed(Date.now() - new Date(timer.start).getTime()) : '';
  const targets = (switchTargets || []).filter((t) => t.key !== timer?.key).slice(0, 5);

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onStillWorking()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[75] bg-black/40 backdrop-blur-[2px] data-[state=closed]:animate-fade-out" />
        <Dialog.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => e.preventDefault()}
          className="fixed top-1/2 left-1/2 z-[76] max-h-[calc(100vh-32px)] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-line-strong bg-raised p-6 shadow-2xl outline-none data-[state=open]:animate-rise data-[state=closed]:animate-sink"
        >
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="font-display text-[22px] font-medium">{due ? 'Still working on this?' : 'Welcome back'}</Dialog.Title>
              <p className="mt-1 truncate text-[13px] text-ink-2">{title}</p>
              <p className="text-[12px] text-ink-3">
                Timer running <span className="font-mono">{elapsed}</span> · started {clock(timer?.start || Date.now())}
              </p>
            </div>
            <Dialog.Close asChild>
              <IconButton label="Keep it running (Esc)">
                <X size={17} />
              </IconButton>
            </Dialog.Close>
          </div>

          {sleep && (
            <div className="mt-4 rounded-xl border border-warn/30 bg-warn-soft px-4 py-3">
              <div className="flex items-center gap-2 text-[13px] text-ink">
                <Moon size={14} className="shrink-0 text-warn" />
                Your computer seemed to be asleep from {clock(sleep.from)} to {clock(sleep.to)}.
              </div>
              <div className="mt-2.5 flex gap-2">
                <Button size="sm" onClick={() => onSleep(false)}>
                  Don't count that time
                </Button>
                <Button size="sm" variant="ghost" onClick={() => onSleep(true)}>
                  Count it
                </Button>
              </div>
            </div>
          )}

          {due && (
            <>
              <div className="mt-5 flex justify-start">
                <Button variant="primary" onClick={onStillWorking}>
                  <Play size={13} className="fill-current" /> Still working
                </Button>
              </div>

              <div className="mt-6 text-[10.5px] font-semibold tracking-[0.12em] text-ink-3 uppercase">I stopped at</div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Chip onClick={() => onStopAt(timer.checkInAt)} hint={clock(timer.checkInAt)}>
                  When this appeared
                </Chip>
                {activity.map((a) => (
                  <Chip key={a.kind + a.at} icon={ACTIVITY_ICON[a.kind]} onClick={() => onStopAt(a.at)} hint={clock(a.at)}>
                    {a.label}
                  </Chip>
                ))}
                <Chip onClick={() => onStopAt(new Date(Date.now() - 30 * 60000).toISOString())}>30 min ago</Chip>
                <Chip onClick={() => onStopAt(new Date(Date.now() - 60 * 60000).toISOString())}>1 hour ago</Chip>
              </div>
              <form
                className="mt-2 flex items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (time) onStopAt(todayAt(time));
                }}
              >
                <TimeField value={time} onChange={setTime} step={5} aria-label="Stop time" className="w-[120px]" />
                <Button size="sm" type="submit" disabled={!time}>
                  Stop at this time
                </Button>
              </form>

              <div className="mt-5 text-[10.5px] font-semibold tracking-[0.12em] text-ink-3 uppercase">Or log a set amount</div>
              <form
                className="mt-2 flex items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (evalMath(hours) > 0) onLogHours(evalMath(hours));
                }}
              >
                <MathInput
                  value={hours}
                  onValue={setHours}
                  placeholder="1.5"
                  aria-label="Hours to log"
                  className="h-8 w-20 rounded-lg border border-line-strong bg-panel px-2 font-mono text-[13px] outline-none placeholder:text-ink-3 focus:border-accent-text"
                />
                <span className="text-[12.5px] text-ink-3">hours</span>
                <Button size="sm" type="submit" disabled={!(evalMath(hours) > 0)}>
                  Log and stop
                </Button>
              </form>

              {targets.length > 0 && (
                <>
                  <div className="mt-5 text-[10.5px] font-semibold tracking-[0.12em] text-ink-3 uppercase">Switch to</div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {targets.map((t) => (
                      <Chip key={t.key} icon={Play} onClick={() => onSwitch(t)}>
                        {t.title}
                      </Chip>
                    ))}
                  </div>
                  <p className="mt-1 text-[11.5px] text-ink-3">Logs the time so far, then starts the clock on that item.</p>
                </>
              )}

              <div className={cx('mt-6 flex items-center border-t border-line pt-4')}>
                <span className="text-[11.5px] text-ink-3">Esc keeps it running and asks again later.</span>
                <Button size="sm" variant="ghost" className="ml-auto text-danger" onClick={onDiscard}>
                  <Trash2 size={13} /> Discard timer
                </Button>
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
