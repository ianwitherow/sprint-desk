import { useMemo } from 'react';
import { motion } from 'motion/react';
import { fmtDate } from '../lib/util.js';
import { Tip } from './ui.jsx';

const DAY = 86400000;

function sprintDays(start, finish) {
  const days = [];
  const s = new Date(start);
  const f = new Date(finish);
  for (let t = Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate()); t <= f.getTime(); t += DAY) {
    const d = new Date(t);
    days.push({ t, weekend: d.getUTCDay() === 0 || d.getUTCDay() === 6, date: d });
  }
  return days;
}

/** Day ruler across the sprint with a "today" marker, and the progress bar with a pace marker under it. */
function Timeline({ iteration, stats, scopeLabel }) {
  const days = useMemo(() => sprintDays(iteration.startDate, iteration.finishDate), [iteration.startDate, iteration.finishDate]);
  const now = new Date();
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const todayIdx = days.findIndex((d) => d.t === todayUtc);
  const workdays = days.filter((d) => !d.weekend);
  const workdaysDone = workdays.filter((d) => d.t < todayUtc).length;
  const workdaysLeft = workdays.length - workdaysDone;
  const elapsedPct =
    todayUtc < days[0].t ? 0 : todayUtc > days[days.length - 1].t ? 100 : (workdaysDone / Math.max(workdays.length, 1)) * 100;
  const total = Math.max(stats.total, 1);
  const donePct = (stats.cats.done / total) * 100;
  const doingPct = (stats.cats.doing / total) * 100;
  const ahead = donePct >= elapsedPct;
  const n = days.length;

  return (
    <div className="mt-5">
      <div className="relative h-9">
        {days.map((d, i) => {
          const left = (i / (n - 1)) * 100;
          const isToday = i === todayIdx;
          const edge = i === 0 || i === n - 1;
          const nearToday = todayIdx >= 0 && Math.abs(i - todayIdx) <= 2;
          const showLabel = !nearToday && (edge || (d.date.getUTCDay() === 1 && i > 1 && i < n - 3));
          const align = i === 0 ? 'left-0' : i === n - 1 ? 'right-0' : 'left-1/2 -translate-x-1/2';
          return (
            <div key={d.t} className="absolute bottom-0 -translate-x-1/2" style={{ left: `${left}%` }}>
              {showLabel && !isToday && (
                <div className={`absolute bottom-4 whitespace-nowrap font-mono text-[10px] text-ink-3 ${align}`}>
                  {fmtDate(d.date.toISOString(), { month: 'short', day: 'numeric' })}
                </div>
              )}
              <div className={d.weekend ? 'h-1.5 w-px bg-line-strong/60' : showLabel ? 'h-3 w-px bg-ink-3' : 'h-2 w-px bg-ink-3/60'} />
            </div>
          );
        })}
        {todayIdx >= 0 && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.3 }}
            className="absolute bottom-0 -translate-x-1/2"
            style={{ left: `${(todayIdx / (n - 1)) * 100}%` }}
          >
            <div className="absolute bottom-5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-accent px-2 py-0.5 text-[10.5px] font-semibold text-accent-ink shadow-sm">
              Today
            </div>
            <div className="mx-auto h-4 w-0.5 rounded-full bg-accent" />
          </motion.div>
        )}
      </div>

      <Tip content={Object.entries(stats.byState).map(([k, v]) => `${k}: ${v}`).join('\n')} side="bottom">
        <div className="relative mt-1.5 h-2.5 overflow-hidden rounded-full bg-sunken">
          <motion.div
            className="absolute inset-y-0 left-0 rounded-full bg-ok"
            initial={{ width: 0 }}
            animate={{ width: `${donePct}%` }}
            transition={{ duration: 0.9, ease: [0.2, 0.8, 0.2, 1] }}
          />
          <motion.div
            className="absolute inset-y-0 rounded-r-full bg-info/70"
            initial={{ width: 0, left: 0 }}
            animate={{ left: `${donePct}%`, width: `${doingPct}%` }}
            transition={{ duration: 0.9, delay: 0.1, ease: [0.2, 0.8, 0.2, 1] }}
          />
          {todayIdx >= 0 && <div className="absolute inset-y-0 w-0.5 bg-ink/70" style={{ left: `${(todayIdx / (n - 1)) * 100}%` }} />}
        </div>
      </Tip>

      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-[12.5px] text-ink-2">
        {scopeLabel && <span className="font-medium text-ink">{scopeLabel}:</span>}
        <Legend color="var(--color-ok)" n={stats.cats.done} label="done" />
        <Legend color="color-mix(in srgb, var(--color-info) 70%, transparent)" n={stats.cats.doing} label="in progress" />
        <Legend color="var(--color-sunken)" border n={stats.cats.todo} label="to do" />
        {stats.remaining > 0 && (
          <span>
            <b className="font-semibold text-ink tabular-nums">{stats.remaining}</b> hrs remaining
          </span>
        )}
        {iteration.timeFrame === 'current' && (
          <span className="ml-auto flex items-center gap-1.5">
            <span className={ahead ? 'text-ok' : 'text-warn'}>●</span>
            {Math.round(donePct)}% done, {Math.round(elapsedPct)}% of workdays used · {workdaysLeft} workday{workdaysLeft === 1 ? '' : 's'} left
          </span>
        )}
      </div>
    </div>
  );
}

function Legend({ color, n, label, border }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={border ? 'size-2.5 rounded-sm border border-line-strong' : 'size-2.5 rounded-sm'} style={{ background: color }} />
      <b className="font-semibold text-ink tabular-nums">{n}</b> {label}
    </span>
  );
}

export function SprintHeader({ team, iteration, stats, scopeLabel }) {
  if (!iteration) return null;
  const status = iteration.timeFrame === 'current' ? 'Current sprint' : iteration.timeFrame === 'past' ? 'Past sprint' : 'Upcoming';
  return (
    <div className="animate-rise">
      <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-3">
        {iteration.timeFrame === 'current' && <span className="live-dot size-1.5 rounded-full bg-accent" />}
        {team} · {status}
        {iteration.startDate && (
          <span className="font-mono normal-case tracking-normal">
            · {fmtDate(iteration.startDate)} - {fmtDate(iteration.finishDate)}
          </span>
        )}
      </div>
      <h1 className="mt-1 font-display text-[38px] font-medium leading-[1.05] tracking-[-0.02em] text-ink [font-variation-settings:'opsz'_96,'SOFT'_50]">
        {iteration.name}
      </h1>
      {iteration.startDate ? <Timeline iteration={iteration} stats={stats} scopeLabel={scopeLabel} /> : null}
    </div>
  );
}
