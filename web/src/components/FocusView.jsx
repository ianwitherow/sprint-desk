import { useMemo, useState } from 'react';
import { ArrowRight, Check, ChevronDown, ChevronUp, Pin, Play, Square, X } from 'lucide-react';
import { usePushes } from '../lib/api.js';
import { fmtElapsed, fmtHours, itemKey, slotOf, useEntries, useNow, weekOf } from '../lib/time.js';
import { cx, displayName, firstName, fmtDate, timeAgo } from '../lib/util.js';
import { isDone, stateInfo } from '../lib/workitems.js';
import { columnColor, columnIndex, workflowColumns } from '../lib/workflow.js';
import { buildCards, hashColor } from './SprintBoard.jsx';
import { CommitMessage } from './PushFeed.jsx';
import { SprintLink } from './SprintHeader.jsx';
import { LogHours, useTimerControl } from './Time.jsx';
import { Avatar, CopyId, ItemLink, Skeleton, Tip, Truncate, useApp } from './ui.jsx';
import { ItemContextMenu } from './ItemContextMenu.jsx';

const DAY = 86400000;
const NO_FILTERS = { text: '', hideDone: false, needsDrive: false };
const ME = (me) => ({ kind: 'person', person: me });

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

function workdays(iteration) {
  if (!iteration?.startDate) return null;
  const s = new Date(iteration.startDate);
  const f = new Date(iteration.finishDate);
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  let total = 0;
  let done = 0;
  for (let t = Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate()); t <= f.getTime(); t += DAY) {
    const d = new Date(t).getUTCDay();
    if (d === 0 || d === 6) continue;
    total++;
    if (t < today) done++;
  }
  return { total, done, left: total - done };
}

function fmtHm(hours) {
  const mins = Math.round((hours || 0) * 60);
  return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`;
}

function rowMeta(item) {
  return { kind: 'item', id: item.id, title: item.title, type: item.type };
}

function Dot({ color, className }) {
  return <span className={cx('size-2 shrink-0 rounded-full', className)} style={{ background: color }} />;
}

/** The one item in Now: path, title, live clock, and the three things you do with it. */
const SOURCE_LABEL = { timer: 'timer', checkin: 'timer', quick: 'quick log', grid: 'grid edit' };
const shortClock = (d) => new Date(d).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** Today's log entries for one item, newest last; one logged in the last minute is highlighted. */
function TodayEntries({ itemId }) {
  const week = weekOf();
  const today = slotOf();
  const q = useEntries(week);
  const now = useNow(true, 15000);
  const key = itemKey(itemId);
  const list = (q.data?.entries || []).filter((e) => e.key === key && e.source !== 'earlier' && e.changes.some((c) => c.week === week && c.slot === today));
  if (!list.length) return null;
  const shown = list.slice(-4);
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11.5px]">
      <span className="opacity-60">Today</span>
      {list.length > shown.length && <span className="opacity-60">+{list.length - shown.length} earlier ·</span>}
      {shown.map((e) => {
        const fresh = now - new Date(e.at).getTime() < 60000;
        const when = e.start ? `${shortClock(e.start)}-${shortClock(e.end)}` : shortClock(e.at);
        return (
          <Tip key={e.id} content={`${SOURCE_LABEL[e.source] || e.source}, ${when}${e.note ? `\n${e.note}` : ''}`}>
            <span
              className={cx(
                'rounded-md px-1.5 py-0.5 font-mono transition-colors duration-1000',
                fresh ? 'bg-spot text-spot-ink' : e.hours < 0 ? 'bg-bg/10 text-danger' : 'bg-bg/10',
              )}
            >
              {e.hours > 0 ? '+' : '−'}
              {fmtHours(Math.abs(e.hours))}h <span className="font-sans opacity-80">{SOURCE_LABEL[e.source] || ''}</span>
            </span>
          </Tip>
        );
      })}
    </div>
  );
}

function NowCard({ item, path, group, weekHours, onDone, onShowLog }) {
  const { types } = useApp();
  const timer = useTimerControl();
  const key = itemKey(item.id);
  const running = timer?.isRunning(key);
  const now = useNow(running);
  const elapsed = running ? fmtElapsed(now - new Date(timer.timer.start).getTime()) : '0:00:00';
  const [h, m, s] = elapsed.split(':').length === 3 ? elapsed.split(':') : ['0', ...elapsed.split(':')];
  const clock = `${h.padStart(2, '0')}:${m.padStart(2, '0')}:${(s || '00').padStart(2, '0')}`;
  const st = stateInfo(types, item);

  return (
    <ItemContextMenu item={item}>
    <section className="inverted relative overflow-hidden rounded-3xl bg-ink p-7 text-bg shadow-xl">
      <div aria-hidden className="pointer-events-none absolute -top-24 -right-24 size-[360px] rounded-full border-[44px] border-spot/15" />
      <div className="relative flex min-w-0 items-center gap-3 text-[12.5px]">
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-spot px-2.5 py-0.5 font-mono text-[10.5px] font-semibold tracking-[0.12em] text-spot-ink uppercase">
          <span className="size-1.5 rounded-full bg-current" /> Now
        </span>
        <span className="flex min-w-0 items-center gap-1.5 overflow-hidden opacity-75">
          {path.map((p, i) => (
            <span key={p.id ?? i} className="flex min-w-0 items-center gap-1.5">
              {i > 0 && <span className="opacity-60">›</span>}
              {p.id ? <ItemLink item={p} iconSize={9} /> : <Truncate className="">{p.title}</Truncate>}
            </span>
          ))}
        </span>
      </div>
      <ItemLink item={item} iconSize={16} className="relative mt-4 gap-3 font-display text-[34px] leading-tight font-medium" />
      <div className="relative mt-4 flex flex-wrap gap-2 text-[12px]">
        <span className="inline-flex items-center gap-1.5 rounded-md bg-bg/10 px-2 py-1">
          <Dot color={st.color} className="size-1.5" /> {item.state}
        </span>
        <span className="rounded-md bg-bg/10 px-2 py-1">
          <CopyId id={item.id} inverted />
        </span>
        {group && (
          <span className="inline-flex min-w-0 items-center rounded-md bg-bg/10 px-2 py-1">
            <ItemLink item={group} iconSize={9} />
          </span>
        )}
      </div>
      <div className="relative mt-6 flex flex-wrap items-end gap-4 border-t border-bg/15 pt-5">
        <div className="mr-auto">
          <div className={cx('font-mono text-[52px] leading-none tracking-tight tabular-nums', !running && 'opacity-80')}>{clock}</div>
          <button type="button" onClick={onShowLog} className="mt-2 text-[12px] opacity-70 hover:underline hover:opacity-100">
            {fmtHours(weekHours)}h logged this week
          </button>
          <TodayEntries itemId={item.id} />
        </div>
        <button
          type="button"
          onClick={() => timer?.toggle(key, rowMeta(item))}
          className="inline-flex h-11 items-center gap-2 rounded-xl bg-spot px-5 text-[14px] font-semibold text-spot-ink transition-opacity hover:opacity-90"
        >
          {running ? <Square size={15} className="fill-current" /> : <Play size={15} className="fill-current" />}
          {running ? 'Stop clock' : 'Start clock'}
        </button>
        <LogHours targets={[{ key, label: item.title, title: item.title, meta: rowMeta(item) }]} weekHours={weekHours}>
          <button type="button" className="h-11 rounded-xl border border-bg/30 px-4 text-[14px] font-medium transition-colors hover:bg-bg/10">
            Log time
          </button>
        </LogHours>
        <button type="button" onClick={onDone} className="inline-flex h-11 items-center gap-2 rounded-xl border border-bg/30 px-4 text-[14px] font-medium transition-colors hover:bg-bg/10">
          <Check size={15} /> Mark done
        </button>
      </div>
    </section>
    </ItemContextMenu>
  );
}

function HeroSkeleton() {
  return (
    <section aria-busy="true" aria-label="Loading" className="rounded-3xl bg-ink p-7 shadow-xl">
      <div className="h-5 w-24 animate-pulse rounded-full bg-bg/15" />
      <div className="mt-5 h-9 w-2/3 animate-pulse rounded-lg bg-bg/15" />
      <div className="mt-4 flex gap-2">
        <div className="h-6 w-24 animate-pulse rounded-md bg-bg/10" />
        <div className="h-6 w-20 animate-pulse rounded-md bg-bg/10" />
        <div className="h-6 w-40 animate-pulse rounded-md bg-bg/10" />
      </div>
      <div className="mt-6 flex items-end gap-4 border-t border-bg/15 pt-5">
        <div className="mr-auto h-12 w-64 animate-pulse rounded-lg bg-bg/15" />
        <div className="h-11 w-32 animate-pulse rounded-xl bg-bg/10" />
        <div className="h-11 w-24 animate-pulse rounded-xl bg-bg/10" />
      </div>
    </section>
  );
}

function ListSkeleton({ rows = 3 }) {
  return (
    <div aria-hidden className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-raised">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-4 px-5 py-4">
          <Skeleton className="h-6 w-5" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-3 w-1/3" />
          </div>
          <Skeleton className="h-9 w-16 rounded-lg" />
        </div>
      ))}
    </div>
  );
}

function HeroDecor() {
  return (
    <>
      <div aria-hidden className="pointer-events-none absolute -top-28 -right-20 size-[340px] rounded-full border border-dashed border-spot/40" />
      <div aria-hidden className="pointer-events-none absolute top-8 right-10 size-[120px] rounded-full border border-dashed border-spot/30" />
    </>
  );
}

function EmptyChip({ children }) {
  return <span className="inline-flex items-center rounded-md border border-dashed border-spot px-2 py-0.5 font-mono text-[10.5px] font-semibold tracking-[0.12em] text-spot uppercase">{children}</span>;
}

/** Nothing in Now and nothing in Next. */
function EmptyHero() {
  return (
    <section className="inverted relative overflow-hidden rounded-3xl bg-ink p-7 text-bg shadow-xl">
      <HeroDecor />
      <EmptyChip>Nothing pinned</EmptyChip>
      <div className="relative mt-5 flex items-center gap-6">
        <div className="flex size-[84px] shrink-0 -rotate-3 items-center justify-center rounded-2xl border-2 border-dashed border-bg/30 text-spot">
          <Pin size={26} />
        </div>
        <div className="min-w-0">
          <h2 className="font-display text-[34px] leading-tight font-medium">What are you working on?</h2>
          <p className="mt-1.5 text-[14px] opacity-75">
            Choose one item for <strong className="opacity-100">Now</strong>, and line a few up for <strong className="opacity-100">Next</strong>.
          </p>
        </div>
      </div>
    </section>
  );
}

/** Nothing in Now, but Next has items: start one from right here. */
function ReadyHero({ next, groupFor, weekTotal, onStart, onRemove }) {
  const { types } = useApp();
  return (
    <section className="inverted relative overflow-hidden rounded-3xl bg-ink p-7 text-bg shadow-xl">
      <HeroDecor />
      <EmptyChip>Now is empty</EmptyChip>
      <h2 className="relative mt-4 font-display text-[34px] leading-tight font-medium">Ready for the next one?</h2>
      <p className="relative mt-1 text-[14px] opacity-75">You lined these up as Next. Start one and the clock begins.</p>
      <div className="relative mt-6 font-mono text-[10.5px] font-semibold tracking-[0.12em] text-spot uppercase">
        Up next · {next.length} pinned
      </div>
      <ol className="relative mt-2 divide-y divide-bg/10 overflow-hidden rounded-xl border border-bg/15 bg-bg/5">
        {next.map((item, i) => (
          <ItemContextMenu key={item.id} item={item}>
          <li className="flex items-center gap-3 px-4 py-2.5">
            <span className="w-5 shrink-0 text-center font-display text-[20px] text-spot italic">{i + 1}</span>
            <div className="min-w-0 flex-1">
              <ItemLink item={item} className="text-[14px] font-medium" />
              <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2.5 text-[11.5px] opacity-75">
                {groupFor(item) && <ItemLink item={groupFor(item)} iconSize={8} />}
                <CopyId id={item.id} inverted />
                <span className="inline-flex items-center gap-1.5">
                  <Dot color={stateInfo(types, item).color} className="size-1.5" /> {item.state}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onStart(item.id)}
              className={cx(
                'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-[12.5px] font-semibold transition-opacity hover:opacity-90',
                i === 0 ? 'bg-spot text-spot-ink' : 'border border-bg/30 hover:bg-bg/10',
              )}
            >
              <Play size={12} className="fill-current" /> {i === 0 ? 'Start it' : 'Start'}
            </button>
            <Tip content="Remove from Next" icon>
              <button type="button" aria-label="Remove from Next" onClick={() => onRemove(item.id)} className="rounded-md p-1 opacity-60 hover:bg-bg/10 hover:opacity-100">
                <X size={14} />
              </button>
            </Tip>
          </li>
          </ItemContextMenu>
        ))}
      </ol>
      <div className="relative mt-5 flex items-baseline gap-3">
        <span className="font-mono text-[30px] leading-none tracking-tight tabular-nums opacity-40">00:00:00</span>
        <span className="text-[12px] opacity-70">{fmtHm(weekTotal)} logged this week</span>
      </div>
    </section>
  );
}

function ItemMeta({ item, group }) {
  const { types } = useApp();
  return (
    <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-ink-3">
      {group && <ItemLink item={group} iconSize={8} className="hover:text-ink" />}
      <span className="inline-flex items-center gap-1.5">
        <Dot color={stateInfo(types, item).color} className="size-1.5" /> {item.state}
      </span>
      <CopyId id={item.id} className="text-[11px]" />
    </div>
  );
}

function MiniButton({ onClick, children }) {
  return (
    <button type="button" onClick={onClick} className="h-7 shrink-0 rounded-md border border-line px-2.5 text-[12px] font-medium text-ink-2 hover:border-line-strong hover:text-ink">
      {children}
    </button>
  );
}

function StartButton({ onClick, children = 'Start' }) {
  return (
    <button type="button" onClick={onClick} className="h-9 shrink-0 rounded-lg border border-line-strong bg-raised px-4 text-[13px] font-medium text-ink transition-colors hover:border-ink">
      {children}
    </button>
  );
}

function FeatureCard({ group, node, cards, onOpen, onFocus }) {
  const { types, focusLane, focusInherited, pin } = useApp();
  const laneOf = (id) => focusLane.get(id) || focusInherited.get(id)?.lane || null;
  const [open, setOpen] = useState(false);
  const done = cards.filter((c) => isDone(types, c.item)).length;
  const parent = node?.parent;
  return (
    <div className="shadow-card rounded-2xl border border-line bg-raised p-4">
      <div className="flex items-start gap-2.5">
        <span className="mt-2 size-2.5 shrink-0 rounded-[3px]" style={{ background: hashColor(group) }} />
        <div className="min-w-0">
          {node?.id ? (
            <ItemLink item={node} iconSize={11} className="font-display text-[18px] font-medium text-ink" />
          ) : (
            <Truncate as="div" className="font-display text-[18px] font-medium text-ink">{group}</Truncate>
          )}
          <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-[12px] text-ink-3">
            {parent && (
              <>
                <ItemLink item={parent} iconSize={8} className="hover:text-ink" />
                <span>·</span>
              </>
            )}
            <span>
              {cards.length - done} open · {done} done
            </span>
          </div>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-1">
        {cards.map((c) => (
          <Tip
            key={c.item.id}
            content={
              <span className="flex max-w-[280px] flex-col gap-0.5">
                <span className="font-medium">{c.item.title}</span>
                <span className="flex items-center gap-1.5 opacity-80">
                  <Dot color={stateInfo(types, c.item).color} className="size-1.5" /> {c.item.state} · #{c.item.id}
                </span>
              </span>
            }
          >
            <button type="button" aria-label={`#${c.item.id} ${c.item.title}, ${c.item.state}`} onClick={() => onOpen(c.item.id)} className="h-1.5 w-8 rounded-full" style={{ background: stateInfo(types, c.item).color }} />
          </Tip>
        ))}
      </div>
      <button type="button" onClick={() => setOpen((o) => !o)} className="mt-3 inline-flex items-center gap-1 text-[12.5px] font-medium text-accent-text hover:underline">
        {open ? 'Hide items' : `Show ${cards.length} ${cards.length === 1 ? 'item' : 'items'}`}
        {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
      </button>
      {open && (
        <ul className="mt-2 divide-y divide-line border-t border-line">
          {cards.map((c) => (
            <ItemContextMenu key={c.item.id} item={c.item}>
            <li className="flex items-center gap-2 py-2">
              <Dot color={stateInfo(types, c.item).color} className="size-1.5" />
              <ItemLink item={c.item} iconSize={9} className="min-w-0 flex-1 text-[13px] text-ink" />
              {!isDone(types, c.item) && laneOf(c.item.id) !== 'now' && <MiniButton onClick={() => onFocus(c.item.id)}>Now</MiniButton>}
              {!isDone(types, c.item) && !laneOf(c.item.id) && <MiniButton onClick={() => pin(c.item.id, 'next')}>Next</MiniButton>}
            </li>
            </ItemContextMenu>
          ))}
        </ul>
      )}
    </div>
  );
}

function SprintRing({ iteration, columns, counts, loading }) {
  const { types, team } = useApp();
  const w = workdays(iteration);
  const r = 70;
  const c = 2 * Math.PI * r;
  const frac = w ? w.left / Math.max(w.total, 1) : 0;
  return (
    <section className="shadow-card rounded-3xl border border-line bg-raised p-5">
      {(loading || !w) && (
        <div aria-busy="true" className="flex flex-col items-center">
          <svg viewBox="0 0 180 180" className="size-[180px] animate-pulse">
            <circle cx="90" cy="90" r={r} fill="none" stroke="var(--sunken)" strokeWidth="16" />
          </svg>
          <Skeleton className="mt-[2px] h-4 w-28" />
          <Skeleton className="mt-1.5 h-3 w-40" />
        </div>
      )}
      {!loading && w && (
        <div className="flex flex-col items-center">
          <svg viewBox="0 0 180 180" className="size-[180px] -rotate-90">
            <circle cx="90" cy="90" r={r} fill="none" stroke="var(--sunken)" strokeWidth="16" />
            <circle cx="90" cy="90" r={r} fill="none" stroke="var(--accent)" strokeWidth="16" strokeDasharray={`${c * frac} ${c}`} strokeLinecap="butt" />
          </svg>
          <div className="-mt-[118px] mb-[62px] text-center">
            <div className="font-display text-[44px] leading-none font-medium text-ink">{w.left}</div>
            <div className="mt-1 text-[11.5px] text-ink-3">workdays left</div>
          </div>
          <div className="text-[14px] font-semibold text-ink">
            <SprintLink team={team} iteration={iteration} />
          </div>
          <div className="text-[12px] text-ink-3">
            Day {Math.min(w.done + 1, w.total)} of {w.total} · {fmtDate(iteration.startDate)} - {fmtDate(iteration.finishDate)}
          </div>
        </div>
      )}
      <div className="mt-4 grid grid-cols-2 gap-2">
        {columns.map((col, i) => (
          <div key={col.name + i} className="paper rounded-xl bg-sunken px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-[11.5px] text-ink-3">
              <Dot color={columnColor(col, types)} className="size-1.5" />
              <Truncate className="">{col.name}</Truncate>
            </div>
            {loading ? (
              <Skeleton className="mt-1.5 mb-1 h-5 w-6" />
            ) : (
              <div className="mt-0.5 font-display text-[24px] leading-tight font-medium text-ink">{counts[i]}</div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

function TeamFeed({ repo }) {
  const { openItem } = useApp();
  const q = usePushes(repo);
  const pushes = (q.data?.pushes || []).filter((p) => !p.refs.every((r) => r.deleted)).slice(0, 5);
  return (
    <section className="shadow-card rounded-3xl border border-line bg-raised p-5">
      <div className="flex items-baseline gap-2">
        <h2 className="font-display text-[20px] font-medium text-ink">On the team</h2>
        <span className="ml-auto inline-flex items-center gap-1 text-[10.5px] font-semibold tracking-[0.1em] text-ok uppercase">
          <span className="live-dot size-1.5 rounded-full bg-ok" /> Live
        </span>
      </div>
      {pushes[0]?.repo?.webUrl && pushes[0].repo.name === q.data?.repo?.name ? (
        <Truncate as="a" href={pushes[0].repo.webUrl} target="_blank" rel="noopener noreferrer" className="block text-[11.5px] text-ink-3 hover:text-ink hover:underline">
          {q.data.repo.name}
        </Truncate>
      ) : (
        <Truncate as="div" className="text-[11.5px] text-ink-3">{q.data?.repo?.name}</Truncate>
      )}
      <ul className="mt-3 divide-y divide-line">
        {pushes.map((p, i) => (
          <li key={i} className="flex gap-3 py-3">
            <Avatar person={p.pushedBy} size={30} />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <Truncate className="text-[13px] font-medium text-ink">{displayName(p.pushedBy.displayName)}</Truncate>
                <span className="ml-auto shrink-0 text-[11.5px] text-ink-3">{timeAgo(p.date)}</span>
              </div>
              {p.commits[0] ? (
                <div className="flex min-w-0 items-baseline gap-2 text-[12.5px]">
                  <a href={p.commits[0].url} target="_blank" rel="noopener noreferrer" className="shrink-0 font-mono text-[11px] text-ink-3 hover:text-accent-text">
                    {p.commits[0].id.slice(0, 7)}
                  </a>
                  <Tip content={p.commits[0].message} side="left">
                    <CommitMessage message={p.commits[0].message} onOpen={openItem} />
                  </Tip>
                </div>
              ) : (
                <div className="text-[12.5px] text-ink-3">{p.refs.some((r) => r.created) ? 'Created a branch' : 'Updated a branch'}</div>
              )}
              <div className="flex min-w-0 flex-wrap gap-x-2">
                {p.refs.map((r) =>
                  p.repo?.webUrl ? (
                    <Truncate
                      as="a"
                      key={r.name}
                      href={`${p.repo.webUrl}?version=GB${encodeURIComponent(r.name)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-w-0 font-mono text-[11px] text-ink-3 hover:text-accent-text hover:underline"
                    >
                      {r.name}
                    </Truncate>
                  ) : (
                    <Truncate key={r.name} className="min-w-0 font-mono text-[11px] text-ink-3">
                      {r.name}
                    </Truncate>
                  ),
                )}
              </div>
            </div>
          </li>
        ))}
        {!pushes.length && <li className="py-3 text-[12.5px] text-ink-3">{q.isLoading ? 'Loading pushes...' : 'No recent pushes.'}</li>}
      </ul>
    </section>
  );
}

export function FocusView({ items, iteration, focus, lookupItem, weekTotals, weekTotal, loading: dataLoading, onShowLog, repo, onOpen, onFocus: swapIn, onDone: markDone }) {
  const { types, config, me, unpin } = useApp();
  const timer = useTimerControl();
  // Starting something swaps it into Now; a running clock moves with it, logging the time so far to the old item.
  const onFocus = (id) => {
    swapIn(id);
    const item = lookupItem(id).item;
    if (timer?.timer && item && !timer.isRunning(itemKey(id))) timer.startTimer(itemKey(id), rowMeta(item));
  };
  // From the "Now is empty" card, starting an item also starts its clock.
  const startNow = (id) => {
    swapIn(id);
    const item = lookupItem(id).item;
    if (item && !timer?.isRunning(itemKey(id))) timer?.startTimer(itemKey(id), rowMeta(item));
  };
  const onDone = (item) => {
    if (timer?.isRunning(itemKey(item.id))) timer.stopTimer();
    markDone(item);
  };
  const [moreNext, setMoreNext] = useState(false);
  const columns = workflowColumns(config, types);
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const mine = useMemo(() => (me ? buildCards(items, { mode: 'tasks', types, scope: ME(me), filters: NO_FILTERS }) : []), [items, types, me]);
  // The item's Feature (or Epic, or topmost parent), as an item so it can be shown as a link.
  const groupFor = (item) => {
    const card = mine.find((c) => c.item.id === item.id);
    if (card) return card.groupNode;
    let epic = null;
    let top = null;
    for (let p = byId.get(item.parentId); p; p = byId.get(p.parentId)) {
      if (p.type === 'Feature') return p;
      if (p.type === 'Epic' && !epic) epic = p;
      top = p;
    }
    return epic || top || item.path?.at(-1) || null;
  };

  const counts = columns.map(() => 0);
  for (const c of mine) {
    const i = columnIndex(columns, c.item, types);
    if (i >= 0) counts[i]++;
  }
  // "To do" is the first workflow column, "in progress" the first one holding in-progress states.
  const stateCat = (name) => Object.values(types || {}).find((t) => t.states?.[name])?.states[name].category;
  const doingCol = columns.findIndex((c, i) => i > 0 && c.states.some((st) => stateCat(st) === 'InProgress'));
  const todo = counts[0] || 0;
  const doing = doingCol >= 0 ? counts[doingCol] : 0;

  const nowEntry = focus.now[0];
  const nowItem = nowEntry ? lookupItem(nowEntry.id).item : null;
  // Pinned items outside the sprint load separately, so wait for them too before showing an empty state.
  const loading = dataLoading || (nowEntry && !nowItem) || focus.next.some((e) => !lookupItem(e.id).item);
  const pathOf = (item) => {
    const out = [];
    for (let p = byId.get(item.parentId); p; p = byId.get(p.parentId)) out.unshift(p);
    return out.length ? out : item.path || [];
  };

  const upNext = useMemo(() => focus.next.map((e) => lookupItem(e.id).item).filter(Boolean), [focus, lookupItem]);
  const shownNext = moreNext ? upNext : upNext.slice(0, 3);

  const groups = useMemo(() => {
    const m = new Map();
    for (const c of mine) {
      if (!m.has(c.group)) m.set(c.group, { node: c.groupNode ? { ...c.groupNode, parent: byId.get(c.groupNode.parentId) || null } : null, cards: [] });
      m.get(c.group).cards.push(c);
    }
    return [...m].sort((a, b) => (a[0] === 'No parent') - (b[0] === 'No parent') || a[0].localeCompare(b[0]));
  }, [mine, byId]);

  return (
    <div className="mx-auto grid max-w-[1320px] gap-8 px-6 py-10 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="min-w-0 space-y-8">
        <header>
          <h1 className="font-display text-[46px] leading-[1.05] font-medium tracking-[-0.02em] text-ink">
            {greeting()}, <em className="text-accent-text">{firstName(me?.displayName || '')}.</em>
          </h1>
          <p className="mt-2 text-[14.5px] text-ink-2">
            {loading ? (
              <Skeleton className="inline-block h-4 w-72 align-middle" />
            ) : nowItem
              ? `${doing} ${doing === 1 ? 'thing' : 'things'} in progress and ${todo} to do. Start with the one below.`
              : upNext.length
                ? 'Now is empty, but your next item is ready to go.'
                : 'Nothing pinned yet. Pick one thing to focus on and the rest can wait.'}
          </p>
        </header>

        {loading ? (
          <HeroSkeleton />
        ) : nowItem ? (
          <NowCard item={nowItem} path={pathOf(nowItem)} group={groupFor(nowItem)} weekHours={weekTotals.get(itemKey(nowItem.id)) || 0} onDone={() => onDone(nowItem)} onShowLog={onShowLog} />
        ) : upNext.length ? (
          <ReadyHero next={upNext} groupFor={groupFor} weekTotal={weekTotal} onStart={startNow} onRemove={unpin} />
        ) : (
          <EmptyHero />
        )}

        {loading ? (
          <section>
            <h2 className="mb-3 font-display text-[24px] font-medium text-ink">Up next</h2>
            <ListSkeleton />
          </section>
        ) : (nowItem || !upNext.length) && (
          <section>
            <div className="mb-3 flex items-baseline gap-3">
              <h2 className="font-display text-[24px] font-medium text-ink">Up next</h2>
              {upNext.length > 3 && (
                <button type="button" onClick={() => setMoreNext((v) => !v)} className="text-[12.5px] text-ink-3 hover:text-ink">
                  {moreNext ? 'Show fewer' : `${upNext.length - 3} more after these`}
                </button>
              )}
            </div>
            {shownNext.length ? (
              <ol className="shadow-card divide-y divide-line overflow-hidden rounded-2xl border border-line bg-raised">
                {shownNext.map((item, i) => (
                  <ItemContextMenu key={item.id} item={item}>
                  <li className="flex items-center gap-4 px-5 py-3.5">
                    <span className="w-6 shrink-0 text-center font-display text-[26px] text-accent-text italic">{i + 1}</span>
                    <div className="min-w-0 flex-1">
                      <ItemLink item={item} className="text-[14.5px] font-medium text-ink" />
                      <ItemMeta item={item} group={groupFor(item)} />
                    </div>
                    <StartButton onClick={() => onFocus(item.id)} />
                  </li>
                  </ItemContextMenu>
                ))}
              </ol>
            ) : (
              <div className="flex items-center gap-3 rounded-2xl border border-dashed border-line-strong px-5 py-4 text-[13px] text-ink-3">
                <ArrowRight size={15} className="shrink-0" />
                <span>
                  Nothing lined up. Press <strong className="text-ink">Next</strong> on any item to queue it here, so there's always something ready when you finish.
                </span>
              </div>
            )}
          </section>
        )}

        {dataLoading && (
          <section aria-hidden>
            <h2 className="mb-3 font-display text-[24px] font-medium text-ink">The whole sprint</h2>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="space-y-3 rounded-2xl border border-line bg-raised p-4">
                  <Skeleton className="h-5 w-2/3" />
                  <Skeleton className="h-3 w-1/2" />
                  <Skeleton className="h-1.5 w-1/3" />
                </div>
              ))}
            </div>
          </section>
        )}

        {groups.length > 0 && (
          <section>
            <div className="mb-3 flex items-baseline gap-2">
              <h2 className="font-display text-[24px] font-medium text-ink">The whole sprint</h2>
              <span className="text-[12.5px] text-ink-3">by feature</span>
            </div>
            <div className="grid items-start gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {groups.map(([g, { node, cards }]) => (
                <FeatureCard key={g} group={g} node={node} cards={cards} onOpen={onOpen} onFocus={onFocus} />
              ))}
            </div>
          </section>
        )}
      </div>

      <aside className="space-y-4 lg:sticky lg:top-6 lg:self-start">
        <SprintRing iteration={iteration} columns={columns} counts={counts} loading={dataLoading} />
        <TeamFeed repo={repo} />
      </aside>
    </div>
  );
}
