import { useMemo } from 'react';
import { motion } from 'motion/react';
import { cx, fmtDate, sprintUrl, backlogUrl } from '../lib/util.js';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { IconButton, Skeleton, Tip, useApp } from './ui.jsx';
import { ColumnMenu } from './ItemContextMenu.jsx';
import { columnColor, workflowColumns } from '../lib/workflow.js';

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
function Timeline({ iteration, stats, scopeLabel, compact }) {
  const { types, config } = useApp();
  const columns = workflowColumns(config, types);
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
  // Done = the last workflow column; the lighter segment is everything past the first column and not yet done.
  const bc = stats.byColumn || [];
  const doneN = bc.length ? bc[bc.length - 1] : stats.cats.done;
  const doingN = bc.length > 2 ? bc.slice(1, -1).reduce((a, b) => a + b, 0) : stats.cats.doing;
  const donePct = (doneN / total) * 100;
  const doingPct = (doingN / total) * 100;
  const ahead = donePct >= elapsedPct;
  const n = days.length;

  return (
    <div className={compact ? 'mt-2' : 'mt-5'}>
      <div className={cx('relative h-9', compact && 'hidden')}>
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
        <div className={cx('relative overflow-hidden rounded-full bg-sunken', compact ? 'h-1.5' : 'mt-1.5 h-2.5')}>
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

      <div className={cx('flex flex-wrap items-center gap-x-5 gap-y-1 text-[12.5px] text-ink-2', compact ? 'mt-2' : 'mt-3')}>
        {scopeLabel && <span className="font-medium text-ink">{scopeLabel}:</span>}
        {columns.map((c, i) =>
          stats.byColumn[i] ? (
            <ColumnMenu key={c.name + i} index={i} name={c.name}>
              <span>
                <Tip content={Object.entries(stats.columnStates?.[i] || {}).map(([st, n]) => `${st}: ${n}`).join('\n')}>
                  <span>
                    <Legend color={columnColor(c, types)} n={stats.byColumn[i]} label={c.name.toLowerCase()} />
                  </span>
                </Tip>
              </span>
            </ColumnMenu>
          ) : null,
        )}
        {Object.entries(stats.other || {}).map(([state, n]) => (
          <Tip key={state} content={`${state}: ${n}\nNot in any workflow column (Settings > Workflow)`}>
            <span>
              <Legend color={Object.values(types || {}).find((t) => t.states?.[state])?.states[state].color || 'var(--color-line-strong)'} n={n} label={state.toLowerCase()} />
            </span>
          </Tip>
        ))}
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

/** Same footprint as the loaded header, so nothing jumps when the sprint arrives. */
export function SprintHeaderSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading sprint" className="h-[150px]">
      <Skeleton className="h-3 w-64" />
      <Skeleton className="mt-3 h-9 w-72" />
      <div className="mt-6 flex justify-between">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-2.5 w-12" />
        ))}
      </div>
      <Skeleton className="mt-3 h-2 w-full rounded-full" />
      <div className="mt-4 flex gap-4">
        <Skeleton className="h-3.5 w-20" />
        <Skeleton className="h-3.5 w-24" />
        <Skeleton className="h-3.5 w-16" />
        <Skeleton className="ml-auto h-3.5 w-64" />
      </div>
    </div>
  );
}

/** The sprint's name, linking to its taskboard in Azure DevOps. */
export function SprintLink({ team, iteration, className }) {
  const { config } = useApp();
  const backlog = iteration?.timeFrame === 'backlog';
  const url = backlog ? backlogUrl(config, team) : sprintUrl(config, team, iteration?.path);
  if (!url) return <span className={className}>{iteration?.name}</span>;
  return (
    <Tip content={backlog ? 'Open the backlog in Azure DevOps' : 'Open the taskboard in Azure DevOps'}>
      <a href={url} target="_blank" rel="noopener noreferrer" className={cx('decoration-1 underline-offset-4 hover:underline', className)}>
        {iteration.name}
      </a>
    </Tip>
  );
}

export function SprintHeader({ team, iteration, stats, scopeLabel, compact = false, onToggleCompact }) {
  if (!iteration) return null;
  const status =
    iteration.timeFrame === 'backlog' ? 'Open work not in any sprint' : !iteration.startDate ? 'Iteration' : { current: 'Current sprint', past: 'Past sprint' }[iteration.timeFrame] || 'Upcoming sprint';
  const toggle = onToggleCompact && (
    <IconButton label={compact ? 'Show the full sprint header' : 'Make the sprint header compact'} className="ml-auto size-7" onClick={onToggleCompact}>
      {compact ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
    </IconButton>
  );
  if (compact) {
    return (
      <div className="animate-rise">
        <div className="flex min-w-0 items-center gap-3">
          {iteration.timeFrame === 'current' && <span className="live-dot size-1.5 shrink-0 rounded-full bg-accent" />}
          <h1 className="shrink-0 font-display text-[22px] leading-tight font-medium tracking-[-0.01em] text-ink">
            <SprintLink team={team} iteration={iteration} />
          </h1>
          <span className="truncate text-[11px] font-semibold tracking-[0.14em] text-ink-3 uppercase">
            {team} · {status}
            {iteration.startDate && (
              <span className="font-mono tracking-normal normal-case">
                {' '}
                · {fmtDate(iteration.startDate)} - {fmtDate(iteration.finishDate)}
              </span>
            )}
          </span>
          {toggle}
        </div>
        {iteration.startDate ? <Timeline iteration={iteration} stats={stats} scopeLabel={scopeLabel} compact /> : null}
      </div>
    );
  }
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
        {toggle}
      </div>
      <h1 className="mt-1 font-display text-[38px] font-medium leading-[1.05] tracking-[-0.02em] text-ink [font-variation-settings:'opsz'_96,'SOFT'_50]">
        <SprintLink team={team} iteration={iteration} />
      </h1>
      {iteration.startDate ? <Timeline iteration={iteration} stats={stats} scopeLabel={scopeLabel} /> : null}
    </div>
  );
}
