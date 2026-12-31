import { useMemo } from 'react';
import { motion } from 'motion/react';
import { cx, fmtDate, plural, sprintUrl, backlogUrl, outLink } from '../lib/util.js';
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

/** Where the sprint stands: its days, today, how much is done and in progress, and whether that keeps pace. */
function usePace(iteration, stats) {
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
  return { types, columns, days, now, todayIdx, workdaysLeft, elapsedPct, donePct, doingPct, ahead: donePct >= elapsedPct };
}

/** The progress bar with its "today" marker. `tip` is what hovering the bar shows. */
function SprintBar({ pace, tip, className }) {
  const { now, todayIdx, days, donePct, doingPct } = pace;
  const n = days.length;
  return (
    <div className={cx('relative', className)}>
      <Tip content={tip} side="bottom">
        <div className="relative h-2 overflow-hidden rounded-full bg-sunken">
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
        </div>
      </Tip>
      {todayIdx >= 0 && (
        <Tip content={`Today, ${fmtDate(now.toISOString(), { weekday: 'short', month: 'short', day: 'numeric' })}`} side="top" delay={0}>
          {/* A wider invisible strip around the marker makes it easy to hover. */}
          <div
            className="group/today absolute -top-1.5 -bottom-1.5 flex w-4 -translate-x-1/2 cursor-default justify-center"
            style={{ left: `${(todayIdx / (n - 1)) * 100}%` }}
          >
            <div className="h-full w-[3px] rounded-full bg-accent shadow-[0_0_0_1.5px_var(--panel)] transition-all duration-150 group-hover/today:-my-0.5 group-hover/today:h-[calc(100%+4px)] group-hover/today:w-[5px] group-hover/today:shadow-[0_0_0_1.5px_var(--panel),0_0_0_5px_color-mix(in_oklab,var(--accent)_25%,transparent)]" />
          </div>
        </Tip>
      )}
    </div>
  );
}

const paceText = (pace) => `${Math.round(pace.donePct)}% done, ${Math.round(pace.elapsedPct)}% of workdays used`;
const statusOf = (iteration) =>
  iteration.timeFrame === 'backlog' ? 'Open work not in any sprint' : iteration.timeFrame === 'everything' ? 'All open work' : !iteration.startDate ? 'Iteration' : { current: 'Current sprint', past: 'Past sprint' }[iteration.timeFrame] || 'Upcoming sprint';

/**
 * The Tree's header line: the sprint's name and dates, its progress bar, and the workdays left. The counts by column
 * and the pace are in the bar's tooltip.
 */
export function SprintLine({ team, iteration, stats, scopeLabel, className }) {
  const current = iteration.timeFrame === 'current';
  return (
    // Baseline-aligned, so the caption, dates and workdays sit on the title's baseline; the dot and bar are centered.
    <div className={cx('flex min-w-0 items-baseline gap-3 animate-rise max-md:flex-wrap max-md:gap-y-2', className)}>
      {current && <span className="live-dot size-1.5 shrink-0 self-center rounded-full bg-accent" />}
      <h1 className="shrink-0 font-display text-[22px] leading-tight font-medium tracking-[-0.01em] text-ink max-md:text-[20px]">
        <SprintLink team={team} iteration={iteration} />
      </h1>
      {!current && <span className="shrink-0 truncate text-[11px] font-semibold tracking-[0.14em] text-ink-3 uppercase">{statusOf(iteration)}</span>}
      {iteration.startDate && <SprintLineBar iteration={iteration} stats={stats} scopeLabel={scopeLabel} />}
    </div>
  );
}

function SprintLineBar({ iteration, stats, scopeLabel }) {
  const { config } = useApp();
  const pace = usePace(iteration, stats);
  const points = config?.useStoryPoints && stats.points?.total ? stats.points : null;
  const { columns } = pace;
  const counts = columns.map((c, i) => (stats.byColumn[i] ? `${stats.byColumn[i]} ${c.name.toLowerCase()}` : null)).filter(Boolean);
  for (const [state, n] of Object.entries(stats.other || {})) counts.push(`${n} ${state.toLowerCase()}`);
  const tip = [
    `${scopeLabel ? `${scopeLabel}: ` : ''}${counts.join(' · ') || 'nothing yet'}`,
    stats.remaining > 0 ? `${plural(stats.remaining, 'hr')} remaining` : null,
    points ? `${points.done} of ${points.total} points done` : null,
    iteration.timeFrame === 'current' ? paceText(pace) : `${Math.round(pace.donePct)}% done`,
  ]
    .filter(Boolean)
    .join('\n');
  const left = pace.workdaysLeft;
  return (
    <>
      <span className="shrink-0 font-mono text-[11.5px] text-ink-3 max-md:hidden">
        {fmtDate(iteration.startDate)} - {fmtDate(iteration.finishDate)}
      </span>
      {/* A phone puts the bar on a line of its own, under the title and what's left. */}
      <SprintBar pace={pace} tip={tip} className="min-w-[100px] flex-1 self-center max-md:order-last max-md:basis-full" />
      {points && (
        <span className="shrink-0 text-[12.5px] whitespace-nowrap text-ink-2">
          <span className="font-mono tabular-nums">
            {points.done}/{points.total}
          </span>{' '}
          pts
        </span>
      )}
      {iteration.timeFrame === 'current' ? (
        <Tip content={paceText(pace)}>
          <span className="flex shrink-0 items-center gap-1.5 text-[12.5px] whitespace-nowrap text-ink-2 max-md:ml-auto">
            <span className={cx('size-1.5 shrink-0 rounded-full', pace.ahead ? 'bg-ok' : 'bg-warn')} />
            {left} workday{left === 1 ? '' : 's'} left
          </span>
        </Tip>
      ) : (
        <span className="shrink-0 text-[12.5px] whitespace-nowrap text-ink-2 max-md:ml-auto">{Math.round(pace.donePct)}% done</span>
      )}
    </>
  );
}

/** The progress bar with a "today" marker, and (unless collapsed) the counts by workflow column under it. */
function Timeline({ iteration, stats, scopeLabel, collapsed }) {
  const { config } = useApp();
  const pace = usePace(iteration, stats);
  const { types, columns, workdaysLeft, elapsedPct, donePct, ahead } = pace;

  return (
    <div className="mt-2">
      <SprintBar pace={pace} tip={Object.entries(stats.byState).map(([k, v]) => `${k}: ${v}`).join('\n')} />

      {!collapsed && (
      <div className="mt-2.5 flex flex-wrap items-center gap-x-5 gap-y-1 text-[12.5px] text-ink-2">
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
          <Tip key={state} content={`${state}: ${n}\nNot in any Board column (Settings > Board)`}>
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
        {config?.useStoryPoints && stats.points?.total > 0 && (
          <span>
            <b className="font-semibold text-ink tabular-nums">{stats.points.done}</b> of {stats.points.total} points done
          </span>
        )}
        {iteration.timeFrame === 'current' && (
          <span className="ml-auto flex items-center gap-1.5">
            <span className={cx('size-1.5 shrink-0 rounded-full', ahead ? 'bg-ok' : 'bg-warn')} />
            {Math.round(donePct)}% done, {Math.round(elapsedPct)}% of workdays used · {workdaysLeft} workday{workdaysLeft === 1 ? '' : 's'} left
          </span>
        )}
      </div>
      )}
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
    <div aria-busy="true" aria-label="Loading sprint">
      <div className="flex items-center gap-3">
        <Skeleton className="h-6 w-44" />
        <Skeleton className="h-3 w-64" />
      </div>
      <Skeleton className="mt-3 h-2 w-full rounded-full" />
      <div className="mt-3 flex gap-4">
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
  // Everything is Azure DevOps' backlog with in-progress items on.
  const backlog = iteration?.timeFrame === 'backlog' || iteration?.timeFrame === 'everything';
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

/** `collapsed` hides the counts row (and the app hides Now and Next) to leave more room for the items. */
export function SprintHeader({ team, iteration, stats, scopeLabel, collapsed = false, onToggle }) {
  const { config } = useApp();
  if (!iteration) return null;
  const status = statusOf(iteration);
  return (
    <div className="animate-rise">
      {/* Baseline-aligned: the small caps sit on the title's baseline instead of floating at its middle. */}
      <div className="flex min-w-0 items-baseline gap-3">
        {iteration.timeFrame === 'current' && <span className="live-dot size-1.5 shrink-0 self-center rounded-full bg-accent" />}
        <h1 className="shrink-0 font-display text-[22px] leading-tight font-medium tracking-[-0.01em] text-ink">
          <SprintLink team={team} iteration={iteration} />
        </h1>
        <span className="truncate text-[11px] font-semibold tracking-[0.14em] text-ink-3 uppercase">
          <a {...outLink(backlogUrl(config, team))} className="hover:text-ink hover:underline">
            {team}
          </a>{' '}
          · {status}
          {iteration.startDate && (
            <span className="font-mono tracking-normal normal-case">
              {' '}
              · {fmtDate(iteration.startDate)} - {fmtDate(iteration.finishDate)}
            </span>
          )}
        </span>
        {onToggle && (
          <IconButton label={collapsed ? 'Show your work and Desk' : 'Hide your work and Desk for more room'} className="ml-auto size-7 self-center" onClick={onToggle}>
            {collapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
          </IconButton>
        )}
      </div>
      {iteration.startDate ? <Timeline iteration={iteration} stats={stats} scopeLabel={scopeLabel} collapsed={collapsed} /> : null}
    </div>
  );
}
