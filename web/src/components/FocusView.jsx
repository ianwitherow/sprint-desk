import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { LayoutGroup, MotionConfig, motion } from 'motion/react';
import * as Popover from '@radix-ui/react-popover';
import { ArrowRight, Check, ChevronDown, CircleCheck, ChevronUp, ChevronsDownUp, ChevronsUpDown, ClockPlus, Columns2, Columns3, Eye, EyeOff, History, Hourglass, Pause, Pin, PinOff, Play, Square, X } from 'lucide-react';
import { useCan, useChangeState, useFeed, usePushes, useWorklog } from '../lib/api.js';
import { STREAM_KIND, StreamChips, UpdateRow, WorkRow, useStreamKinds, workStream } from './Activity.jsx';
import { kindOf } from './Feed.jsx';
import { fmtElapsed, fmtHM, fmtHours, itemKey, slotOf, useEntries, useNow, weekOf } from '../lib/time.js';
import { cx, displayName, firstName, fmtDate, load, plural, save, timeAgo } from '../lib/util.js';
import { opensItem } from '../lib/newTab.js';
import { isDone, readyToClose, stateInfo } from '../lib/workitems.js';
import { columnColor, columnIndex, finishLabel, finishState, startFor, targetState, workflowColumns } from '../lib/workflow.js';
import { buildCards } from './SprintBoard.jsx';
import { Lineage, PaneRow, planRows } from './SprintPane.jsx';
import { ByMenu } from './TreeHeader.jsx';
import { dragItem, isDragFrom, isItemDrag, readDrag } from './FocusTray.jsx';
import { dragIdOf } from '../lib/drag.js';
import { CommitMessage, RefText } from './PushFeed.jsx';
import { SprintLink } from './SprintHeader.jsx';
import { LogHoursForm, StartFromEditor, StartedAt, useTimerControl, useTodayTotal } from './Time.jsx';
import { Avatar, CopyId, Empty, ItemLink, Skeleton, Tip, Truncate, TypeIcon, useApp, CloseX } from './ui.jsx';
import { NotesMark, NowNotes } from './WorkLog.jsx';
import { ColumnMenu, ItemContextMenu } from './ItemContextMenu.jsx';
import { EntryEditor, SOURCES, range } from './EntryLog.jsx';
import { useIsMobile } from '../lib/media.js';

const DAY = 86400000;
const NO_FILTERS = { text: '', hideDone: false, needsDrive: false };
const ME = (me) => ({ kind: 'person', person: me });
// How "The whole sprint" shows your work, as the Tree's "by" menu does: a card per Epic or Feature, or the Sprint pane's list.
const WHOLE_SPRINT_BY = [
  { id: 'epic', label: 'by Epic', hint: 'A card per Epic' },
  { id: 'feature', label: 'by Feature', hint: 'A card per Feature' },
  { id: 'story', label: 'by Story', hint: 'Stories and bugs in a list, as in the Sprint pane' },
];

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

function rowMeta(item) {
  return { kind: 'item', id: item.id, title: item.title, type: item.type };
}

function Dot({ color, className }) {
  return <span className={cx('size-2 shrink-0 rounded-full', className)} style={{ background: color }} />;
}

/** The dot between details on one line. */
const Sep = () => (
  <span aria-hidden className="opacity-40">
    ·
  </span>
);

/** The one item in Now: path, title, live clock, and the three things you do with it. */
const shortClock = (d) => new Date(d).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/**
 * "2 entries today" in the Now card's details (with a separator before it); it opens the day's entries, each of
 * which can be adjusted or deleted. It lights up for a minute after something is logged (e.g. stopping the clock).
 */
function TodayEntries({ itemId }) {
  const week = weekOf();
  const today = slotOf();
  const q = useEntries(week);
  const now = useNow(true, 15000);
  const key = itemKey(itemId);
  const todayHours = (e) => e.changes.filter((c) => c.week === week && c.slot === today).reduce((a, c) => a + c.delta, 0);
  const list = (q.data?.entries || []).filter((e) => e.key === key && e.source !== 'earlier' && e.changes.some((c) => c.week === week && c.slot === today));
  if (!list.length) return null;
  const total = Math.round(list.reduce((a, e) => a + todayHours(e), 0) * 100) / 100;
  const isFresh = (e) => now - new Date(e.at).getTime() < 60000;
  const fresh = list.some(isFresh);
  return (
    <Popover.Root>
      <Sep />
      <Popover.Trigger asChild>
        <button type="button" className={cx('inline-flex items-baseline gap-0.5 transition-colors duration-1000 hover:text-hero-ink', fresh && 'font-medium text-accent-text')}>
          {list.length} {list.length === 1 ? 'entry' : 'entries'} today
          <ChevronDown size={11} className="self-center opacity-60" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} collisionPadding={16} className="z-[70] w-[320px] rounded-xl border border-line-strong bg-raised p-1.5 shadow-2xl shadow-black/25 data-[state=open]:animate-rise">
          <div className="flex items-baseline px-2 pt-1 pb-1.5 text-[12px]">
            <span className="font-medium text-ink-2">Today</span>
            <span className="ml-auto font-mono text-ink-3">{fmtHours(total)}h</span>
            <Popover.Close asChild>
              <CloseX small className="-my-1 ml-1.5 self-center" />
            </Popover.Close>
          </div>
          <ul>
            {[...list].reverse().map((e) => {
              const src = SOURCES[e.source] || SOURCES.quick;
              return (
                <li key={e.id}>
                  <EntryEditor entry={e} week={week} side="right" align="start">
                    <button type="button" className={cx('flex w-full items-start gap-2.5 rounded-lg px-2 py-1.5 text-left text-[12.5px] hover:bg-hover', isFresh(e) && 'bg-accent-soft')}>
                      <src.icon size={13} className="mt-0.5 shrink-0 text-ink-3" />
                      <span className="min-w-0 flex-1">
                        <span className="text-ink">{src.label}</span>
                        <span className="ml-2 text-ink-3 tabular-nums">{e.start ? range(e.start, e.end) : shortClock(e.at)}</span>
                        {e.note && <Truncate as="div" className="text-[11.5px] text-ink-3">{e.note}</Truncate>}
                      </span>
                      <span className={cx('shrink-0 font-mono', e.hours < 0 ? 'text-danger' : 'text-ink')}>
                        {e.hours > 0 ? '+' : '−'}
                        {fmtHours(Math.abs(todayHours(e)))}h
                      </span>
                    </button>
                  </EntryEditor>
                </li>
              );
            })}
          </ul>
          <p className="px-2 pt-1.5 pb-1 text-[11px] text-ink-3">Click an entry to change its time or delete it.</p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const MENU_BOX = 'z-[80] min-w-[240px] rounded-xl border border-line-strong bg-raised p-1.5 text-ink shadow-2xl shadow-black/25 data-[state=open]:animate-rise';

/** The workflow's columns, to move the item to one (and take it out of Now). The finished one is ticked. */
function MoveMenu({ item, onPick }) {
  const { types, config } = useApp();
  const columns = workflowColumns(config, types);
  const finish = finishState(config, types, item.type);
  const main = finish ? columnIndex(columns, { type: item.type, state: finish }, types) : -1;
  const current = columnIndex(columns, item, types);
  return (
    <>
      <div className="px-2.5 pt-1 pb-1.5 text-[10.5px] font-semibold tracking-[0.12em] text-ink-3 uppercase">Move to, and take out of Now</div>
      {columns.map((c, i) => {
        const state = targetState(c, item, types);
        return (
          <button
            key={c.name + i}
            type="button"
            disabled={!state || i === current}
            onClick={() => onPick(i)}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-ink hover:bg-hover disabled:pointer-events-none disabled:opacity-40"
          >
            <span className="size-2 shrink-0 rounded-full" style={{ background: columnColor(c, types) }} />
            <span className="flex-1">{c.name}</span>
            <span className="text-[11.5px] text-ink-3">{i === current ? 'current' : state || 'no state'}</span>
            {i === main && <Check size={13} className="text-accent-text" />}
          </button>
        );
      })}
    </>
  );
}

const TITLE_MAX = 34;
const TITLE_MIN = 24;
const TITLE_TWO_LINES = 28;

/**
 * Sizes the Now title to fit on one line: full size when it fits, smaller (down to TITLE_MIN) only as much as needed,
 * and two lines when even that would cut it off. measureRef is a hidden copy of the title at TITLE_MAX.
 */
function useFitTitle(title) {
  const boxRef = useRef(null);
  const measureRef = useRef(null);
  // A phone scales the sizes down, so a title fits in two lines there rather than four.
  const scale = useIsMobile() ? 0.75 : 1;
  const [fit, setFit] = useState({ size: TITLE_MAX * scale, lines: undefined });
  useLayoutEffect(() => {
    const box = boxRef.current;
    const measure = measureRef.current;
    if (!box || !measure) return;
    const update = () => {
      const icon = box.querySelector('button')?.firstElementChild;
      const avail = box.clientWidth - (icon && icon !== box.querySelector('.truncate, .line-clamp-2') ? icon.offsetWidth + 12 : 0);
      const natural = measure.offsetWidth;
      const max = TITLE_MAX * scale;
      const size = natural * scale <= avail ? max : Math.floor((TITLE_MAX * avail) / natural);
      const next = size >= TITLE_MIN * scale ? { size, lines: undefined } : { size: Math.round(TITLE_TWO_LINES * scale), lines: 2 };
      setFit((cur) => (cur.size === next.size && cur.lines === next.lines ? cur : next));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(box);
    document.fonts?.ready.then(update);
    return () => ro.disconnect();
  }, [title, scale]);
  return [boxRef, measureRef, fit];
}

/**
 * The state with its next step beside it: "Set to Active" for an item that's still New, "Unpin from Now" for one that's
 * already done, else "Mark done" (or "Move to Resolved"). The state itself opens the column menu.
 */
function StateStep({ item, startAs, onDone }) {
  const { types, config, readOnly, unpin } = useApp();
  // Already finished (closed elsewhere, or by hand): marking it done again would change nothing in Azure DevOps.
  const finished = isDone(types, item);
  const changeState = useChangeState();
  const label = finishLabel(config, types, item.type);
  const [open, setOpen] = useState(false);
  const st = stateInfo(types, item);
  // A read-only token: the state, with nothing to change it.
  if (readOnly)
    return (
      <span className="inline-flex h-7 shrink-0 items-center rounded-lg bg-hero-ink/10 px-2.5 text-[12px] backdrop-blur-[4px]">
        <span className="inline-flex items-baseline gap-1.5">
          <Dot color={st.color} className="size-1.5 self-center" />
          {item.state}
        </span>
      </span>
    );
  return (
    // Frosted like the Next list, since the Now card's ring runs behind it.
    <span className="inline-flex h-7 shrink-0 items-stretch overflow-hidden rounded-lg bg-hero-ink/10 text-[12px] backdrop-blur-[4px]">
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button type="button" aria-label={`${item.state}: move to another column`} className="inline-flex items-center pr-1.5 pl-2.5 transition-colors hover:bg-hero-ink/[0.07]">
            {/* The text gives the pill its baseline, so it lines up with the text beside it. */}
            <span className="inline-flex items-baseline gap-1.5">
              <Dot color={st.color} className="size-1.5 self-center" />
              {item.state}
              <ChevronDown size={12} className="self-center opacity-70" />
            </span>
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="end" sideOffset={6} className={MENU_BOX}>
            <MoveMenu item={item} onPick={(i) => (setOpen(false), onDone(i))} />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <span aria-hidden className="my-1.5 w-px bg-hero-ink/15" />
      {startAs ? (
        <button type="button" onClick={() => changeState(item, startAs)} className="inline-flex items-center gap-1 bg-accent-soft pr-2.5 pl-2 font-semibold text-accent-text transition-[filter] hover:brightness-95">
          <ArrowRight size={12} /> Set to {startAs}
        </button>
      ) : finished ? (
        <Tip content={`Already ${item.state}: takes it off Now`}>
          <button type="button" onClick={() => unpin(item.id, { notice: true })} className="inline-flex items-center gap-1.5 pr-2.5 pl-2 font-semibold transition-colors hover:bg-hero-ink/[0.07]">
            <PinOff size={13} /> Unpin from Now
          </button>
        </Tip>
      ) : (
        <button type="button" onClick={() => onDone(null)} className="inline-flex items-center gap-1.5 pr-2.5 pl-2 font-semibold transition-colors hover:bg-hero-ink/[0.07]">
          <Check size={13} /> {label}
        </button>
      )}
    </span>
  );
}

/** The chevron beside Start or Resume: start from an earlier time, or log time by hand. One popover, three views. */
function ClockMenu({ item, paused, weekHours, className }) {
  const [view, setView] = useState(null);
  const key = itemKey(item.id);
  const meta = rowMeta(item);
  const row = 'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-ink hover:bg-hover';
  return (
    <Popover.Root open={!!view} onOpenChange={(o) => setView(o ? 'menu' : null)}>
      <Popover.Trigger asChild>
        <button type="button" aria-label={`${paused ? 'Resume' : 'Start'} from an earlier time, or log time`} className={className}>
          <ChevronDown size={15} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          collisionPadding={16}
          onCloseAutoFocus={(e) => e.preventDefault()}
          className={cx(MENU_BOX, view === 'log' ? 'w-[300px] p-3' : view === 'earlier' && 'p-3')}
        >
          {view === 'menu' && (
            <>
              <button type="button" className={row} onClick={() => setView('earlier')}>
                <History size={14} className="text-ink-3" /> {paused ? 'Resume' : 'Start'} from an earlier time...
              </button>
              <button type="button" className={row} onClick={() => setView('log')}>
                <ClockPlus size={14} className="text-ink-3" /> Log time by hand...
              </button>
            </>
          )}
          {view === 'earlier' && <StartFromEditor rowKey={key} meta={meta} resume={paused} onDone={() => setView(null)} />}
          {view === 'log' && <LogHoursForm targets={[{ key, label: item.title, title: item.title, meta }]} weekHours={weekHours} onDone={() => setView(null)} />}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * The item being worked on. The state carries the next step, and everything about the clock sits on one row under
 * the title: Pause and Stop while it runs; Start or Resume, with a menu for starting from earlier or logging by hand,
 * when it doesn't.
 */
function NowCard({ item, path, weekHours, onDone, onShowLog, reveal, stack }) {
  const [titleBox, titleMeasure, titleFit] = useFitTitle(item.title);
  const { types, config, time } = useApp();
  const timer = useTimerControl();
  const key = itemKey(item.id);
  const running = timer?.isRunning(key);
  const other = !running && timer?.timer ? timer.timer : null;
  const now = useNow(running || !!other);
  const paused = timer?.isPaused(key);
  const total = useTodayTotal();
  const ms = total(key, now);
  const startAs = startFor(config, types, item);
  const secs = Math.floor(ms / 1000);
  const two = (n) => String(n).padStart(2, '0');
  const clock = `${Math.floor(secs / 3600)}:${two(Math.floor((secs % 3600) / 60))}:${two(secs % 60)}`;
  const spot = 'inline-flex h-10 items-center bg-spot text-spot-ink transition-opacity hover:opacity-90';

  return (
    <motion.div layoutId={`now-${item.id}`} style={{ borderRadius: 24 }} className="relative z-10 overflow-hidden shadow-card">
    <ItemContextMenu item={item}>
    <section {...dragProps(item.id, 'now')} className="relative overflow-hidden rounded-3xl border border-accent-text/25 bg-hero p-7 text-hero-ink max-md:p-5">
      <div aria-hidden className="pointer-events-none absolute -top-24 -right-24 size-[360px] rounded-full border-[44px] border-spot/20" />
      <motion.div layout="position" initial={reveal ? { opacity: 0.4 } : false} animate={{ opacity: 1 }}>
      {/* One baseline for all the text in this row: the chips and pill are centred around their own text. */}
      <div className="relative flex min-w-0 items-baseline gap-3 text-[12.5px] max-md:flex-wrap max-md:gap-y-3">
        <span className="inline-flex shrink-0 items-baseline gap-1.5 rounded-full bg-spot px-2.5 py-0.5 font-mono text-[10.5px] font-semibold tracking-[0.12em] text-spot-ink uppercase">
          <span className="size-1.5 self-center rounded-full bg-current" /> Now
        </span>
        {/* top-0: the id's nudge is for centred rows, and this one is on the baseline already. */}
        <CopyId id={item.id} className="top-0! shrink-0 text-[11.5px] opacity-70 hover:opacity-100 max-md:hidden" />
        {/* A phone gives the path a line of its own, under the chips. */}
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden opacity-75 max-md:order-last max-md:basis-full">
          {path.map((p, i) => (
            <span key={p.id ?? i} className="flex min-w-0 items-baseline gap-1.5">
              {i > 0 && <span className="opacity-60">›</span>}
              {p.id ? <ItemLink item={p} iconSize={9} /> : <Truncate className="">{p.title}</Truncate>}
            </span>
          ))}
        </span>
        <span className="-my-1 flex shrink-0 items-baseline gap-3 max-md:ml-auto">
          <StateStep item={item} startAs={startAs} onDone={onDone} />
          {stack?.count > 1 && (
            <Tip content="See them side by side (V)">
              <button
                type="button"
                onClick={stack.onShowAll}
                className="-my-1 inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-hero-ink/15 px-2.5 text-[11.5px] font-medium text-hero-ink/75 tabular-nums transition-colors hover:border-hero-ink/30 hover:bg-hero-ink/[0.06] hover:text-hero-ink"
              >
                <span className="inline-flex items-baseline gap-1.5">
                  {stack.count === 2 ? <Columns2 size={12} className="self-center" /> : <Columns3 size={12} className="self-center" />}1 of {stack.count}
                </span>
              </button>
            </Tip>
          )}
        </span>
      </div>
      <div ref={titleBox} className="relative mt-4 min-w-0">
        <span ref={titleMeasure} aria-hidden className="pointer-events-none invisible absolute top-0 left-0 font-display font-medium whitespace-nowrap" style={{ fontSize: TITLE_MAX }}>
          {item.title}
        </span>
        <ItemLink item={item} iconSize={16} lines={titleFit.lines} className="gap-3 font-display leading-tight font-medium" style={{ fontSize: titleFit.size }} />
      </div>
      <NowNotes item={item} />
      {time && other && (
        <div className="relative mt-5 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-spot/40 bg-hero-ink/[0.04] px-3.5 py-2.5 text-[13px] backdrop-blur-[4px]">
          <span className="live-dot size-2 shrink-0 rounded-full bg-spot" />
          <span className="min-w-0 flex-1">
            The clock is still running on <span className="font-semibold">{timer.titleFor(other.key)}</span>
            <span className="ml-1.5 font-mono text-[12px] opacity-70 tabular-nums">{fmtElapsed(total(other.key, now))}</span>
          </span>
          <button type="button" onClick={() => timer.startTimer(key, rowMeta(item))} className="h-8 rounded-lg bg-spot px-3 text-[12.5px] font-semibold text-spot-ink transition-opacity hover:opacity-90">
            Switch to this
          </button>
          <button type="button" onClick={() => timer.stopTimer()} className="h-8 rounded-lg border border-hero-ink/30 px-3 text-[12.5px] font-medium transition-colors hover:bg-hero-ink/[0.06]">
            Stop it
          </button>
        </div>
      )}
      {/* The clock: left out with time tracking off. */}
      {time && (
      <div className="relative mt-5 flex items-center gap-4 border-t border-hero-ink/15 pt-4 max-md:flex-wrap max-md:gap-y-3">
        {running ? <span className="live-dot -mr-1.5 size-2 shrink-0 rounded-full bg-spot" /> : paused ? <Pause size={12} className="-mr-1.5 shrink-0 fill-current opacity-50" /> : null}
        {/* The clock and its details share a baseline. */}
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-4 gap-y-1">
          {running || ms > 0 ? (
            <span className={cx('font-mono text-[26px] leading-none tracking-tight tabular-nums', !running && 'opacity-55')}>{clock}</span>
          ) : (
            <span className="text-[15px] font-medium opacity-75">Not started today</span>
          )}
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-[12px] text-hero-ink/75">
            {running && (
              <>
                <StartedAt className="hover:text-hero-ink" />
                <Sep />
              </>
            )}
            {paused && (
              <>
                <span>Paused at {shortClock(timer.paused.at)}</span>
                <Sep />
              </>
            )}
            <button type="button" onClick={onShowLog} className="hover:text-hero-ink hover:underline">
              {fmtHM(weekHours)} this week
            </button>
            <TodayEntries itemId={item.id} />
          </span>
        </div>
        {running ? (
          <span className="inline-flex shrink-0 max-md:w-full">
            <button type="button" onClick={() => timer.pauseTimer()} className={cx(spot, 'gap-2 rounded-l-xl pr-4 pl-[18px] text-[13.5px] font-semibold max-md:h-11 max-md:flex-1 max-md:justify-center')}>
              <Pause size={14} className="fill-current" /> Pause
            </button>
            <Tip content="Stop (logs the time)" icon>
              <button type="button" onClick={() => timer.stopTimer()} aria-label="Stop clock" className={cx(spot, 'rounded-r-xl border-l border-spot-ink/20 px-3 max-md:h-11 max-md:px-4')}>
                <Square size={13} className="fill-current" />
              </button>
            </Tip>
          </span>
        ) : (
          <span className="inline-flex shrink-0 max-md:w-full">
            <button type="button" onClick={() => timer?.startTimer(key, rowMeta(item))} className={cx(spot, 'gap-2 rounded-l-xl pr-4 pl-[18px] text-[13.5px] font-semibold max-md:h-11 max-md:flex-1 max-md:justify-center')}>
              <Play size={14} className="fill-current" /> {paused ? 'Resume' : 'Start clock'}
            </button>
            <ClockMenu item={item} paused={paused} weekHours={weekHours} className={cx(spot, 'rounded-r-xl border-l border-spot-ink/20 px-2.5 max-md:h-11 max-md:px-4')} />
          </span>
        )}
      </div>
      )}
      </motion.div>
    </section>
    </ItemContextMenu>
    </motion.div>
  );
}

const MORPH = { type: 'spring', stiffness: 380, damping: 34 };
// Swapping two cards is the whole show, so it runs slower with a slight settle.
const SWAP = { type: 'spring', stiffness: 170, damping: 22, mass: 1.1 };
const PEEK = 12;
// Next shows this many until "Show all" (remembered).
const NEXT_SHORT = 5;
// How far the next card slides out from under the main one while the stack is hovered.
const REVEAL = 34;
// Each card behind sits this far right of the one in front, so the pile trends down and to the right.
const SHIFT = 10;

/**
 * The focused Now item, with the other Now items as cards stacked behind it. Hovering the stack slides the next card
 * out far enough to read its title. With one other item, clicking it swaps the two and its split button (or V) lays both
 * out side by side without committing; with more, clicking spreads every Now item into a grid in the same space and the
 * one picked grows back into the main card. Dragging a card in that grid reorders Now; first place is the focus.
 */
function NowStack({ items, renderCard, weekTotals, groupFor, onChoose, onToNext, onReorder, added }) {
  const [choosing, setChoosing] = useState(false);
  // An item just added to the back of the pile slides its card out for a moment, to show where it went.
  const [announce, setAnnounce] = useState(null);
  useEffect(() => {
    if (!added || Date.now() - added.at > 5000) return;
    setAnnounce(added.id);
    const t = setTimeout(() => setAnnounce(null), 2400);
    return () => clearTimeout(t);
  }, [added]);
  // The pointer on that card's strip keeps it out, so it doesn't slide away from under a click.
  const [held, setHeld] = useState(null);
  const [peek, setPeek] = useState(false);
  const [swapping, setSwapping] = useState(false);
  // A card that becomes the main one after the first render morphs in from elsewhere, so its content brightens in.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
  }, []);
  const [primary, ...rest] = items;
  const behind = rest.slice(0, 2);
  const open = choosing && items.length > 1;
  const shown = peek ? null : behind.find((i) => i.id === announce || i.id === held);
  // Hovering fans every card behind out, one strip each, so any of them can be picked directly.
  const fan = behind.length * REVEAL;

  useEffect(() => {
    if (!open) return;
    const key = (e) => {
      if (e.key === 'Escape') return setChoosing(false);
      const n = Number(e.key);
      if (n >= 1 && n <= items.length && !e.target.closest?.('input, textarea, [contenteditable]')) pick(items[n - 1].id);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  useEffect(() => {
    if (open || !rest.length) return;
    const key = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      const k = e.key.toLowerCase();
      if (k === 's' && rest.length === 1) swap();
      else if (k === 'v') setChoosing(true);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  const pick = (id) => {
    setChoosing(false);
    setPeek(false);
    if (id !== primary.id) onChoose(id);
  };
  const swapTo = (id) => {
    setSwapping(true);
    pick(id);
    setTimeout(() => setSwapping(false), 900);
  };
  const swap = () => swapTo(rest[0].id);

  // Reordering in the chooser: where the dragged card would land (before an id, or null for the end), and whether the
  // cards run across (a row) or down (one column on a narrow screen), which says where the marker goes.
  const [slot, setSlot] = useState(null);
  const slotAt = (e) => {
    const cards = [...e.currentTarget.querySelectorAll('[data-now-id]')];
    const boxes = cards.map((c) => c.getBoundingClientRect());
    const across = boxes.length < 2 || Math.abs(boxes[0].top - boxes[1].top) < 4;
    const at = boxes.findIndex((b) => (across ? e.clientX < b.left + b.width / 2 : e.clientY < b.top + b.height / 2));
    return { before: at < 0 ? null : Number(cards[at].dataset.nowId), across };
  };
  // Dropping a card next to where it already is changes nothing, so it shows no marker.
  const moves = (id, before) => {
    const from = items.findIndex((i) => i.id === id);
    const to = before == null ? items.length : items.findIndex((i) => i.id === before);
    return from >= 0 && to !== from && to !== from + 1;
  };
  const dragOver = (e) => {
    if (!isDragFrom(e, 'now')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const s = slotAt(e);
    setSlot(moves(dragIdOf(e), s.before) ? s : null);
  };
  const drop = (e) => {
    if (!isDragFrom(e, 'now')) return;
    e.preventDefault();
    e.stopPropagation();
    const id = readDrag(e)?.id;
    const { before } = slotAt(e);
    setSlot(null);
    if (id && moves(id, before)) onReorder(id, before);
  };
  const marker = (edge) => (
    <span
      aria-hidden
      className={cx(
        'pointer-events-none absolute z-10 rounded-full bg-accent',
        slot.across ? 'inset-y-3 w-0.5' : 'inset-x-3 h-0.5',
        slot.across ? (edge === 'start' ? '-left-[7px]' : '-right-[7px]') : edge === 'start' ? '-top-[7px]' : '-bottom-[7px]',
      )}
    />
  );

  return (
    <MotionConfig transition={swapping ? SWAP : MORPH}>
    <LayoutGroup id="now-stack">
      {open ? (
        <section aria-label="Choose what to focus on" className="rounded-3xl border border-dashed border-accent-text/30 p-4">
          <div className="mb-3 flex items-baseline gap-3 px-1">
            <span className="font-display text-[20px] font-medium text-ink">Which one has your focus?</span>
            <span className="text-[12px] text-ink-3">
              Click a card or press {items.map((_, i) => i + 1).join(', ')}. Drag to reorder, or to Next
            </span>
            <button type="button" onClick={() => setChoosing(false)} aria-label="Close" className="ml-auto flex size-8 items-center justify-center self-center rounded-lg text-ink-3 hover:bg-hover hover:text-ink">
              <X size={16} />
            </button>
          </div>
          <div
            onDragOver={dragOver}
            onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget) && setSlot(null)}
            onDrop={drop}
            onDragEnd={() => setSlot(null)}
            className={cx('grid gap-3', items.length === 2 ? 'sm:grid-cols-2' : 'sm:grid-cols-3')}
          >
            {items.map((item, i) => (
              <div key={item.id} data-now-id={item.id} className="relative">
                {slot?.before === item.id && marker('start')}
                {slot && slot.before === null && i === items.length - 1 && marker('end')}
                <ChoiceCard item={item} group={groupFor(item)} index={i} focused={item.id === primary.id} weekHours={weekTotals.get(itemKey(item.id)) || 0} onPick={() => pick(item.id)} onToNext={() => onToNext(item.id)} />
              </div>
            ))}
          </div>
        </section>
      ) : (
        <div className="relative" style={{ paddingBottom: behind.length * PEEK }}>
          <Fragment key={primary.id}>{renderCard(primary, mounted.current, { count: items.length, onShowAll: () => setChoosing(true) })}</Fragment>
          {behind.length > 0 && (
            <div
              onMouseEnter={() => setPeek(true)}
              onMouseLeave={() => setPeek(false)}
              className="absolute z-20"
              style={{ left: SHIFT, right: -behind.length * SHIFT, bottom: peek ? -fan : 0, height: behind.length * PEEK + 14 + (peek ? fan : 0) }}
            >
              {behind.map((item, k) => {
                // Each slid-out card gets its own click target over its strip; the nearest one also covers the stack's edge.
                const bottom = peek ? (behind.length - 1 - k) * (REVEAL + PEEK) : 0;
                return (
                  <button
                    key={item.id}
                    type="button"
                    {...dragProps(item.id, 'now')}
                    onDragEnd={() => setPeek(false)}
                    onClick={() => swapTo(item.id)}
                    onFocus={() => setPeek(true)}
                    onBlur={() => setPeek(false)}
                    aria-label={`Switch focus to #${item.id} ${item.title}`}
                    className="absolute inset-x-0 cursor-pointer rounded-b-3xl outline-none"
                    style={{ bottom, top: k === 0 ? 0 : 'auto', height: k === 0 ? undefined : REVEAL + PEEK, display: !peek && k > 0 ? 'none' : undefined }}
                  />
                );
              })}
            </div>
          )}
          {/* The card slid out to show where it went is a click target too: clicking it makes it the focus. It sits below
              the stack's own target, which covers only the stack's edge. */}
          {shown &&
            (() => {
              const k = behind.indexOf(shown);
              return (
                <button
                  type="button"
                  onClick={() => (setHeld(null), swapTo(shown.id))}
                  onMouseEnter={() => setHeld(shown.id)}
                  onMouseLeave={() => setHeld(null)}
                  aria-label={`Switch focus to #${shown.id} ${shown.title}`}
                  className="absolute z-30 cursor-pointer rounded-b-3xl outline-none"
                  style={{ left: (k + 1) * SHIFT, right: -(k + 1) * SHIFT, bottom: (behind.length - k - 1) * PEEK - REVEAL, height: REVEAL + PEEK }}
                />
              );
            })()}
          {behind.map((item, k) => {
            const out = peek || shown?.id === item.id;
            const lift = peek ? (k + 1) * REVEAL : REVEAL;
            return (
            <motion.div
              key={item.id}
              layoutId={`now-${item.id}`}
              aria-hidden
              // A step darker per card back, like a shadow under the Now card.
              className="pointer-events-none absolute overflow-hidden border border-accent-text/25 bg-hero text-hero-ink shadow-card transition-[translate] duration-300 ease-out"
              style={{
                borderRadius: 24,
                left: (k + 1) * SHIFT,
                right: -(k + 1) * SHIFT,
                top: (k + 1) * PEEK,
                bottom: (behind.length - k - 1) * PEEK,
                zIndex: behind.length - k,
                translate: out ? `0 ${lift}px` : '0 0',
                filter: `brightness(${1 - 0.06 * (k + 1)})`,
              }}
            >
              {/* The same ring as the Now card's, fainter, so its slice shows on the edge that peeks out. Fainter again on
                  each card further back, since the darker card makes its ring look darker too. */}
              <div
                aria-hidden
                className="pointer-events-none absolute -top-24 -right-24 size-[360px] rounded-full border-[44px] border-spot"
                style={{ opacity: 0.07 * 0.6 ** k }}
              />
              <div
                className={cx('absolute inset-x-0 bottom-0 flex items-center gap-2 px-5 transition-opacity duration-200', out ? 'opacity-100 delay-75' : 'opacity-0')}
                style={{ height: REVEAL + PEEK - 2 }}
              >
                {shown?.id === item.id && (
                  <span className="shrink-0 rounded-full bg-spot px-1.5 py-px font-mono text-[9.5px] font-semibold tracking-[0.12em] text-spot-ink uppercase">Added</span>
                )}
                <TypeIcon type={item.type} size={11} />
                <span className="wi-id shrink-0 font-mono text-[11px] opacity-70">#{item.id}</span>
                <span className="min-w-0 truncate text-[13px] font-medium">{item.title}</span>
                <NotesMark id={item.id} />
              </div>
            </motion.div>
            );
          })}
        </div>
      )}
    </LayoutGroup>
    </MotionConfig>
  );
}

/** One Now item in the focus chooser. */
function ChoiceCard({ item, group, index, focused, weekHours, onPick, onToNext }) {
  const { types } = useApp();
  const timer = useTimerControl();
  const key = itemKey(item.id);
  const running = timer?.isRunning(key);
  const now = useNow(running);
  const total = useTodayTotal();
  const st = stateInfo(types, item);
  return (
    <motion.div
      layoutId={`now-${item.id}`}
     
      style={{ borderRadius: 16 }}
      role="button"
      tabIndex={0}
      onClick={onPick}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onPick())}
      className={cx(
        'group/choice relative flex h-full min-h-[176px] cursor-pointer flex-col overflow-hidden border bg-hero text-left text-hero-ink shadow-card outline-none transition-[translate,box-shadow] duration-200 hover:-translate-y-1 hover:shadow-xl focus-visible:ring-2 focus-visible:ring-accent',
        focused ? 'border-accent-text/60' : 'border-accent-text/25',
      )}
    >
      <div {...dragProps(item.id, 'now')} className="flex flex-1 flex-col p-5">
      <motion.div layout="position" initial={{ opacity: 0.4 }} animate={{ opacity: 1 }} className="flex flex-1 flex-col">
        <div className="flex h-7 items-center gap-2 text-[11.5px]">
          <kbd className="opacity-70">{index + 1}</kbd>
          <span className="inline-flex min-w-0 items-center gap-1.5 opacity-80">
            <TypeIcon type={item.type} size={11} />
            <Truncate>{item.type}</Truncate>
          </span>
          {focused ? (
            <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 rounded-full bg-spot px-2 py-px font-mono text-[10px] font-semibold tracking-[0.12em] text-spot-ink uppercase">
              <span className="size-1.5 rounded-full bg-current" /> Focus
            </span>
          ) : (
            <Tip content="Add to Next" icon>
              <button
                type="button"
                onClick={(e) => (e.stopPropagation(), onToNext())}
                aria-label={`Add #${item.id} to Next`}
                className="ml-auto flex size-7 shrink-0 items-center justify-center rounded-lg opacity-0 group-hover/choice:opacity-70 hover:bg-hero-ink/10 hover:!opacity-100 focus-visible:opacity-100"
              >
                <Hourglass size={13} />
              </button>
            </Tip>
          )}
        </div>
        <div className="mt-2.5 line-clamp-3 font-display text-[19px] leading-snug font-medium">{item.title}</div>
        {group && (
          <div className="mt-1.5 flex min-w-0 items-center gap-1.5 text-[12px] opacity-70">
            <TypeIcon type={group.type} size={9} />
            <Truncate>{group.title}</Truncate>
          </div>
        )}
        <div className="mt-auto flex flex-wrap items-baseline gap-x-3 gap-y-1 pt-4 text-[11.5px] opacity-80">
          <span className="inline-flex items-baseline gap-1.5">
            <span className="flex h-[1lh] items-center self-start">
              <Dot color={st.color} className="size-1.5" />
            </span>
            {item.state}
          </span>
          <span className="wi-id font-mono">#{item.id}</span>
          <NotesMark id={item.id} className="self-center text-accent-text" />
          {running ? (
            <span className="inline-flex items-baseline gap-1.5 font-mono font-medium text-accent-text">
              <span className="flex h-[1lh] items-center self-start">
                <span className="size-1.5 animate-pulse rounded-full bg-current" />
              </span>
              {fmtElapsed(total(key, now))}
            </span>
          ) : weekHours ? (
            <span>{fmtHM(weekHours)} this week</span>
          ) : null}
        </div>
      </motion.div>
      </div>
    </motion.div>
  );
}

function HeroSkeleton() {
  return (
    <section aria-busy="true" aria-label="Loading" className="rounded-3xl border border-accent-text/25 bg-hero p-7 shadow-card">
      <div className="h-5 w-24 animate-pulse rounded-full bg-hero-ink/15" />
      <div className="mt-5 h-9 w-2/3 animate-pulse rounded-lg bg-hero-ink/15" />
      <div className="mt-4 flex gap-2">
        <div className="h-6 w-24 animate-pulse rounded-md bg-hero-ink/10" />
        <div className="h-6 w-20 animate-pulse rounded-md bg-hero-ink/10" />
        <div className="h-6 w-40 animate-pulse rounded-md bg-hero-ink/10" />
      </div>
      <div className="mt-6 flex items-end gap-4 border-t border-hero-ink/15 pt-5">
        <div className="mr-auto h-12 w-64 animate-pulse rounded-lg bg-hero-ink/15" />
        <div className="h-11 w-32 animate-pulse rounded-xl bg-hero-ink/10" />
        <div className="h-11 w-24 animate-pulse rounded-xl bg-hero-ink/10" />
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

// The empty states' backdrop: the filled card's ring as an outline, waiting to be filled. A solid stroke, since thin
// dashed rings here looked like a hair on the screen.
function HeroDecor() {
  return (
    <div aria-hidden className="pointer-events-none absolute -top-24 -right-24 size-[360px] rounded-full border-2 border-spot/25">
      <div className="absolute inset-[42px] rounded-full border-2 border-spot/25" />
    </div>
  );
}

function EmptyChip({ children }) {
  return <span className="inline-flex items-center rounded-md border border-dashed border-spot px-2 py-0.5 font-mono text-[10.5px] font-semibold tracking-[0.12em] text-spot uppercase">{children}</span>;
}

/** Nothing in Now and nothing in Next. */
function EmptyHero() {
  return (
    <section className="relative overflow-hidden rounded-3xl border border-accent-text/25 bg-hero p-7 text-hero-ink shadow-card">
      <HeroDecor />
      <EmptyChip>Nothing pinned</EmptyChip>
      <div className="relative mt-5 flex items-center gap-6">
        <div className="flex size-[84px] shrink-0 -rotate-3 items-center justify-center rounded-2xl border-2 border-dashed border-hero-ink/30 text-spot">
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

/**
 * Nothing in Now, but Next has items: a short, empty Now slot (drop an item on it to start on it), with the first in
 * Next a click away. Next itself is the usual list below, which reorders.
 */
function NowSlot({ first, onStart }) {
  return (
    <section className="flex items-center gap-4 rounded-3xl border-2 border-dashed border-accent-text/30 bg-hero/70 px-6 py-5 text-hero-ink max-md:flex-wrap max-md:px-4 max-md:py-4">
      <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-spot/12 text-spot">
        <Pin size={18} />
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="font-display text-[26px] leading-tight font-medium max-md:text-[22px]">Nothing in Now</h2>
        <p className="mt-0.5 flex min-w-0 items-baseline gap-1.5 text-[13.5px]">
          <span className="shrink-0 opacity-70">First in Next:</span>
          <ItemLink item={first} className="font-medium" />
        </p>
      </div>
      <button
        type="button"
        onClick={() => onStart(first.id)}
        className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-spot px-4 text-[13px] font-semibold text-spot-ink transition-opacity hover:opacity-90 max-md:w-full max-md:justify-center"
      >
        <Play size={12} className="fill-current" /> Start it
      </button>
    </section>
  );
}

/** Wraps a Focus area so items can be dropped on it; shows an outline and label only while dragging over. */
function DropZone({ onDrop, label, hint, active, accept = () => true, radius = 'rounded-3xl', children }) {
  const [over, setOver] = useState(false);
  return (
    <div
      className={cx('relative transition-[outline-color] duration-150', radius, active && !over ? 'outline-2 outline-offset-4 outline-accent-text/45 outline-dashed' : 'outline-transparent')}
      onDragOver={(e) => {
        if (!isItemDrag(e) || !accept(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setOver(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget) && setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const d = readDrag(e);
        if (d && accept(e)) {
          e.preventDefault();
          onDrop(d.id, d.from);
        }
      }}
    >
      {children}
      {/* The outline and hint sit outside the box, and Now's stacked cards stick out past its right edge: while something
          is dragged, this takes a drop anywhere they show, which would otherwise fall on the page and do nothing. */}
      {active && <div aria-hidden className="absolute -inset-1.5 -top-3 -right-5 z-20" />}
      {active && !over && hint && (
        <span className="pointer-events-none absolute -top-3 right-4 z-10 rounded-full border border-accent-text/30 bg-raised px-2.5 py-0.5 text-[11.5px] font-medium text-accent-text shadow-card">
          {hint}
        </span>
      )}
      {over && (
        <div className={cx('pointer-events-none absolute inset-0 z-10 flex items-center justify-center border-2 border-dashed border-accent-text bg-accent-soft/70', radius)}>
          <span className="rounded-full bg-raised px-3 py-1.5 text-[13px] font-medium text-ink shadow-card">{label}</span>
        </div>
      )}
    </div>
  );
}

const dragProps = (id, from = 'focus') => ({
  draggable: true,
  onDragStart: (e) => dragItem(e, id, from),
});

function ItemMeta({ item, group }) {
  const { types } = useApp();
  return (
    <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-ink-3">
      {/* Same icon size as the title link above it (10), so the icons and the text line up. */}
      {group && <ItemLink item={group} iconSize={10} className="hover:text-ink" />}
      <span className="inline-flex items-center gap-1.5">
        <Dot color={stateInfo(types, item).color} className="size-1.5" /> {item.state}
      </span>
      <CopyId id={item.id} className="text-[11px]" />
      <NotesMark id={item.id} excerpt />
    </div>
  );
}

function StartButton({ onClick, children = 'Start' }) {
  return (
    <button type="button" onClick={onClick} className="h-9 shrink-0 rounded-lg border border-line-strong bg-raised px-4 text-[13px] font-medium text-ink transition-colors hover:border-ink">
      {children}
    </button>
  );
}

/** One row in a card's list: drags like a row, right-click for the item menu, a pin when it's in Now or Next. */
function CardRow({ item, children }) {
  const { types, focusLane, focusInherited } = useApp();
  const lane = focusLane.get(item.id) || focusInherited.get(item.id)?.lane || null;
  return (
    <ItemContextMenu item={item}>
    <li {...dragProps(item.id)} className="-mx-2 flex cursor-grab items-start gap-2 rounded-lg px-2 py-2 hover:bg-hover active:cursor-grabbing">
      <Dot color={stateInfo(types, item).color} className="mt-[7px] size-1.5" />
      <div className="min-w-0 flex-1">
        <ItemLink item={item} iconSize={9} lines={2} className="text-[13px] leading-snug text-ink" />
        {children}
      </div>
      <NotesMark id={item.id} className="mt-1 text-accent-text" />
      {lane && (
        <Tip content={lane === 'now' ? 'Pinned to Now' : 'Pinned to Next'}>
          <span className="mt-0.5 shrink-0 text-accent-text">{lane === 'now' ? <Pin size={12} /> : <Hourglass size={12} />}</span>
        </Tip>
      )}
    </li>
    </ItemContextMenu>
  );
}

function ShowToggle({ open, onToggle, count, what = 'item' }) {
  return (
    <button type="button" onClick={onToggle} className="mt-3 inline-flex items-center gap-1 text-[12.5px] font-medium text-accent-text hover:underline">
      {open ? 'Hide items' : `Show ${count} ${what}${count === 1 ? '' : 's'}`}
      {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
    </button>
  );
}

function StateBars({ cards }) {
  const { types, openItem } = useApp();
  return (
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
          <button type="button" {...dragProps(c.item.id)} {...opensItem(c.item.id)} aria-label={`#${c.item.id} ${c.item.title}, ${c.item.state}`} onClick={() => openItem?.(c.item.id)} className="h-1.5 w-8 rounded-full" style={{ background: stateInfo(types, c.item).color }} />
        </Tip>
      ))}
    </div>
  );
}

/**
 * A feature's (or epic's) open work. Its bar and totals count the finished items too; those are listed in the Completed
 * card. The title stands alone; hovering it shows what's above it (a feature's epic), as the Sprint pane's list does.
 */
function FeatureCard({ group, node, cards, byId, open, onToggle }) {
  const { types, openItem } = useApp();
  const left = cards.filter((c) => !isDone(types, c.item));
  const done = cards.length - left.length;
  return (
    <div className="shadow-card rounded-2xl border border-line bg-raised p-4">
      <div {...(node?.id ? dragProps(node.id) : {})} className={cx('flex items-start gap-2.5', node?.id && 'cursor-grab active:cursor-grabbing')}>
        <div className="min-w-0">
          {/* No color dot before the title: the type icon is enough, and the title gets the room. */}
          {node?.id ? (
            <ItemLink item={node} iconSize={11} tip={byId.has(node.parentId) && <Lineage item={node} byId={byId} onOpen={openItem} />} className="font-display text-[18px] font-medium text-ink" />
          ) : (
            <Truncate as="div" className="font-display text-[18px] font-medium text-ink">{group}</Truncate>
          )}
          <div className="text-[12px] text-ink-3">
            {left.length} open · {done} done
          </div>
        </div>
      </div>
      <StateBars cards={cards} />
      <ShowToggle open={open} onToggle={onToggle} count={left.length} what="open item" />
      {open && (
        <ul className="mt-2 divide-y divide-line border-t border-line">
          {left.map((c) => (
            <CardRow key={c.item.id} item={c.item} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** Everything you finished this sprint, newest first, each with the feature it belongs to. Only there when there is some. */
function CompletedCard({ cards, open, onToggle }) {
  return (
    <div className="shadow-card rounded-2xl border border-line bg-raised p-4">
      <div className="flex items-start gap-2.5">
        <CircleCheck size={17} className="mt-[5px] shrink-0 text-ok" />
        <div className="min-w-0">
          <div className="font-display text-[18px] font-medium text-ink">Completed</div>
          <div className="text-[12px] text-ink-3">{cards.length} finished this sprint</div>
        </div>
      </div>
      <StateBars cards={cards} />
      <ShowToggle open={open} onToggle={onToggle} count={cards.length} />
      {open && (
        <ul className="mt-2 divide-y divide-line border-t border-line">
          {cards.map((c) => (
            <CardRow key={c.item.id} item={c.item}>
              {c.groupNode?.id && <ItemLink item={c.groupNode} iconSize={9} className="mt-0.5 max-w-full text-[11.5px] text-ink-3 hover:text-ink" />}
            </CardRow>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The sprint clock and your counts. Without dates (a team with no current sprint, on its backlog) it says what's shown. */
function SprintRing({ iteration, columns, counts, loading, failed }) {
  const { types, team } = useApp();
  const undated = !!iteration && !iteration.startDate;
  const w = workdays(iteration);
  const r = 70;
  const c = 2 * Math.PI * r;
  const frac = w ? w.left / Math.max(w.total, 1) : 0;
  return (
    <section className="shadow-card rounded-3xl border border-line bg-raised p-5">
      {undated && !w && !loading && (
        <div className="text-center">
          <div className="text-[14px] font-semibold text-ink">
            <SprintLink team={team} iteration={iteration} />
          </div>
          <div className="text-[12px] text-ink-3">{iteration.timeFrame === 'backlog' ? 'Open work not in any sprint' : iteration.timeFrame === 'everything' ? 'All open work' : 'An iteration without dates'}</div>
        </div>
      )}
      {(loading || (!w && !undated)) && (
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
            <div className="mt-1 text-[11.5px] text-ink-3">{w.left === 1 ? 'workday' : 'workdays'} left</div>
          </div>
          <div className="text-[14px] font-semibold text-ink">
            <SprintLink team={team} iteration={iteration} />
          </div>
          <div className="text-[12px] text-ink-3">
            {/* Only without a current sprint is this one not under way; say so rather than count its days. */}
            {iteration.timeFrame === 'future'
              ? `Starts ${fmtDate(iteration.startDate)} · ${plural(w.total, 'workday')}`
              : iteration.timeFrame === 'past'
                ? `Ended ${fmtDate(iteration.finishDate)}`
                : `Day ${Math.min(w.done + 1, w.total)} of ${w.total} · ${fmtDate(iteration.startDate)} - ${fmtDate(iteration.finishDate)}`}
          </div>
        </div>
      )}
      <div className="mt-4 grid grid-cols-2 gap-2">
        {columns.map((col, i) => (
          <ColumnMenu key={col.name + i} index={i} name={col.name} mine>
          <div className="paper-soft rounded-xl bg-sunken px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-[11.5px] text-ink-3">
              <Dot color={columnColor(col, types)} className="size-1.5" />
              <Truncate className="">{col.name}</Truncate>
            </div>
            {loading ? (
              <Skeleton className="mt-1.5 mb-1 h-5 w-6" />
            ) : (
              <div className={cx('mt-0.5 font-display text-[24px] leading-tight font-medium', failed ? 'text-ink-3' : 'text-ink')}>{failed ? '-' : counts[i]}</div>
            )}
          </div>
          </ColumnMenu>
        ))}
      </div>
    </section>
  );
}

// Work log rows on the card look back this far (the Activity page shows everything).
const WORK_DAYS = 14;

function TeamFeed({ repo, lookup, onSeeAll }) {
  const { openItem } = useApp();
  const q = usePushes(repo);
  const can = useCan();
  const [shown, toggle, showOnly, showAll] = useStreamKinds();
  const pushes = shown.push && can.pushes ? (q.data?.pushes || []).filter((p) => !p.refs.every((r) => r.deleted)).slice(0, 8) : [];
  // Sprint additions, comments and attachments from the bell's feed share the stream with pushes, newest first.
  // A squashed entry shows when any of its updates would (an assignment alone has no chip and stays out).
  const feedQ = useFeed(true);
  const updates = (feedQ.data?.events || []).filter((e) => (e.parts || [e]).some((p) => shown[STREAM_KIND[kindOf(p)]]));
  const worklogQ = useWorklog(!!shown.work);
  const worklog = worklogQ.data;
  const loading = (shown.push && q.isLoading) || feedQ.isPending || (shown.work && can.dev && worklogQ.isPending);
  const error = (shown.push && can.pushes && q.error) || feedQ.error || (shown.work && can.dev && worklogQ.error) || null;
  const work = shown.work && can.dev ? workStream(worklog, lookup, new Date(Date.now() - WORK_DAYS * 86400000).toISOString()) : [];
  const stream = [...pushes.map((p) => ({ kind: 'push', at: p.date, p })), ...updates.map((e) => ({ kind: 'update', at: e.at, e })), ...work]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 8);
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
      <StreamChips shown={shown} onToggle={toggle} onOnly={showOnly} onAll={showAll} className="mt-3" />
      <ul className="mt-2 divide-y divide-line">
        {stream.map((row, i) => {
          const { kind, p, e } = row;
          // Work log entries, branches and notes are WorkRows; only pushes reach the last branch.
          return kind === 'work' || kind === 'branch' || kind === 'note' ? (
            <WorkRow key={row.key} row={row} />
          ) : kind === 'update' ? (
            <UpdateRow key={e.id} event={e} />
          ) : (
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
                  <Tip content={<RefText text={p.commits[0].message} onOpen={openItem} />} side="left">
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
          );
        })}
        {!stream.length && (
          <li className={cx('py-3', error && !loading ? 'text-[12px] text-danger' : 'text-[12.5px] text-ink-3')}>
            {loading ? 'Loading...' : error ? `Couldn't load: ${error.message}` : 'Nothing to show.'}
          </li>
        )}
      </ul>
      {onSeeAll && (
        <button type="button" onClick={onSeeAll} className="mt-1 inline-flex items-center gap-1 text-[12px] font-medium text-ink-3 hover:text-ink">
          See all activity <ArrowRight size={13} />
        </button>
      )}
    </section>
  );
}

/** notice: a banner under the greeting (open work a finished sprint left behind). */
export function FocusView({ items, iteration, focus, lookupItem, weekTotals, weekTotal, loading: dataLoading, error, onShowLog, onShowActivity, repo, onOpen, onFocus: swapIn, nowAdded, onDone: markDone, notice }) {
  const { types, config, me, unpin, pin } = useApp();
  const mobile = useIsMobile();
  const timer = useTimerControl();
  // Changing what's in Now leaves the timer alone: a clock running on something else says so on the Now card, which
  // offers to switch it over or stop it.
  const onFocus = (id) => swapIn(id);
  // With Now empty, starting an item (from the Now slot or Next) also starts its clock, unless one is running on
  // something else.
  const startNow = (id) => {
    swapIn(id);
    const item = lookupItem(id).item;
    if (item && !timer?.timer) timer?.startTimer(itemKey(id), rowMeta(item));
  };
  const onDone = (item, colIdx) => {
    if (timer?.isRunning(itemKey(item.id))) timer.stopTimer();
    markDone(item, colIdx);
  };
  const columns = useMemo(() => workflowColumns(config, types), [config, types]);
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const ready = useMemo(() => readyToClose(items, types, config), [items, types, config]);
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
  const nowItems = focus.now.map((e) => lookupItem(e.id).item).filter(Boolean);
  const loading = dataLoading || focus.now.some((e) => !lookupItem(e.id).item) || focus.next.some((e) => !lookupItem(e.id).item);
  // Something it was waiting for failed, so it won't arrive.
  const failed = !!error && loading;
  const pathOf = (item) => {
    const out = [];
    for (let p = byId.get(item.parentId); p; p = byId.get(p.parentId)) out.unshift(p);
    return out.length ? out : item.path || [];
  };

  const [nextAll, setNextAll] = useState(() => load('focusNextAll', false));
  const upNext = useMemo(() => focus.next.map((e) => lookupItem(e.id).item).filter(Boolean), [focus, lookupItem]);
  const nextShown = nextAll ? upNext : upNext.slice(0, NEXT_SHORT);
  // Dropped below the last row shown, a reordered item lands before the first one hidden, not after all of them.
  const nextTail = upNext[nextShown.length]?.id ?? null;

  // Where the item being dragged came from (now, next, focus, tree, board), or null when nothing is dragged.
  const [dragging, setDragging] = useState(null);
  useEffect(() => {
    const start = (e) => isItemDrag(e) && setDragging(['now', 'next', 'focus', 'tree', 'board'].find((f) => isDragFrom(e, f)) || 'other');
    const stop = () => {
      setDragging(null);
      setReorderBefore(undefined);
    };
    // No mouse moves reach the page during a drag, so one means it's over: a drag whose row went away mid-way (and so
    // never sends dragend) can't leave the drop zones up, and their catch layer blocking clicks.
    const moved = () => setDragging((d) => (d ? null : d));
    document.addEventListener('dragstart', start);
    document.addEventListener('dragend', stop);
    document.addEventListener('drop', stop);
    document.addEventListener('mousemove', moved);
    return () => {
      document.removeEventListener('dragstart', start);
      document.removeEventListener('dragend', stop);
      document.removeEventListener('drop', stop);
      document.removeEventListener('mousemove', moved);
    };
  }, []);
  // Reordering Next: the row the dragged item will land before (null = the end, undefined = not reordering).
  const [reorderBefore, setReorderBefore] = useState(undefined);
  const insertBefore = (e) => {
    const row = e.target.closest?.('[data-next-id]');
    if (!row) return null;
    const box = row.getBoundingClientRect();
    if (e.clientY < box.top + box.height / 2) return Number(row.dataset.nextId);
    const after = row.nextElementSibling?.matches?.('[data-next-id]') ? row.nextElementSibling : row.parentElement?.nextElementSibling?.querySelector?.('[data-next-id]');
    return after ? Number(after.dataset.nextId) : nextTail;
  };
  // Which feature cards are expanded, remembered between visits.
  const [openGroups, setOpenGroupsState] = useState(() => new Set(load('focusOpenGroups', [])));
  const setOpenGroups = (update) =>
    setOpenGroupsState((cur) => {
      const next = typeof update === 'function' ? update(cur) : update;
      save('focusOpenGroups', [...next]);
      return next;
    });
  const toggleGroup = (g) =>
    setOpenGroups((cur) => {
      const next = new Set(cur);
      next.has(g) ? next.delete(g) : next.add(g);
      return next;
    });
  // By Epic, by Feature (cards) or by Story (the Sprint pane's list), remembered between visits.
  const [by, setBy] = useState(() => load('focusBy', 'feature'));
  // The current sprint, as a rule; without one (between sprints, or a team without them) it's whatever is picked, so
  // the heading names it.
  const tf = iteration?.timeFrame;
  const wholeTitle = !iteration || tf === 'current' ? 'The whole sprint' : tf === 'backlog' ? 'The team backlog' : tf === 'everything' ? 'All open work' : iteration.name;
  const changeBy = (v) => (setBy(v), save('focusBy', v));
  const [hideDone, setHideDone] = useState(() => load('focusHideDone', false));
  const plan = useMemo(() => (me && by === 'story' ? planRows(items, { types, scope: ME(me), filters: NO_FILTERS, columns }) : []), [items, types, me, by, columns]);
  const planShown = hideDone ? plan.filter((r) => !isDone(types, r.item)) : plan;
  // A card per feature (or epic) with open work; finished items go to one Completed card after them. By Epic, work
  // with no Epic above it stays under its Feature, as in the tree.
  const groups = useMemo(() => {
    const epicOf = (item) => {
      for (let p = byId.get(item.parentId); p; p = byId.get(p.parentId)) if (p.type === 'Epic') return p;
      return null;
    };
    const m = new Map();
    for (const c of mine) {
      const node = (by === 'epic' && epicOf(c.item)) || c.groupNode;
      const key = node?.title || 'No parent';
      if (!m.has(key)) m.set(key, { node, cards: [] });
      m.get(key).cards.push(c);
    }
    return [...m].filter(([, g]) => g.cards.some((c) => !isDone(types, c.item))).sort((a, b) => (a[0] === 'No parent') - (b[0] === 'No parent') || a[0].localeCompare(b[0]));
  }, [mine, byId, types, by]);
  const completed = useMemo(() => mine.filter((c) => isDone(types, c.item)).sort((a, b) => (b.item.changedDate || '').localeCompare(a.item.changedDate || '')), [mine, types]);
  const COMPLETED = '\u0000completed';
  const cardKeys = [...groups.map(([g]) => g), ...(completed.length ? [COMPLETED] : [])];

  const allOpen = cardKeys.length > 0 && cardKeys.every((g) => openGroups.has(g));
  const toggleAll = () => setOpenGroups(allOpen ? new Set() : new Set(cardKeys));

  return (
    <div className="mx-auto grid max-w-[1360px] gap-8 px-6 py-10 max-md:grid-cols-[minmax(0,1fr)] max-md:gap-7 max-md:px-4 max-md:pt-6 max-md:pb-8 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="min-w-0 space-y-8">
        <header>
          <h1 className="font-display text-[46px] leading-[1.05] font-medium tracking-[-0.02em] text-ink max-md:text-[32px]">
            {greeting()}, <em className="text-accent-text">{firstName(me?.displayName || '')}.</em>
          </h1>
          <p className="mt-2 text-[14.5px] text-ink-2 max-md:text-[13.5px]">
            {failed ? null : loading ? (
              <Skeleton className="inline-block h-4 w-72 align-middle" />
            ) : nowItem
              ? `${doing} ${doing === 1 ? 'thing' : 'things'} in progress and ${todo} to do. Start with the one below.`
              : upNext.length
                ? `${doing} ${doing === 1 ? 'thing' : 'things'} in progress and ${todo} to do.`
                : 'Nothing pinned yet. Pick one thing to focus on and the rest can wait.'}
          </p>
        </header>

        {notice}

        {failed ? (
          <Empty title="Couldn't load your work">{error.message}</Empty>
        ) : loading ? (
          <HeroSkeleton />
        ) : (
           <DropZone onDrop={(id) => (nowItem ? pin(id, 'now') : onFocus(id))} accept={(e) => !isDragFrom(e, 'now')} active={!!dragging && dragging !== 'now'} hint={nowItem ? 'Drop here to add it to Now' : 'Drop here to start on it'} label={nowItem ? 'Drop to add this to Now' : 'Drop to start on this'}>
        {nowItem ? (
          <NowStack
            items={nowItems}
            weekTotals={weekTotals}
            groupFor={groupFor}
            onChoose={onFocus}
            added={nowAdded}
            onToNext={(id) => pin(id, 'next', focus.next[0]?.id ?? null)}
            onReorder={(id, before) => pin(id, 'now', before)}
            renderCard={(item, reveal, stack) => (
              <NowCard item={item} stack={stack} path={pathOf(item)} weekHours={weekTotals.get(itemKey(item.id)) || 0} onDone={(colIdx) => onDone(item, colIdx)} onShowLog={onShowLog} reveal={reveal} />
            )}
          />
        ) : upNext.length ? (
          <NowSlot first={upNext[0]} onStart={startNow} />
        ) : (
          <EmptyHero />
        )}
          </DropZone>
        )}

        {failed ? null : loading ? (
          <section>
            <h2 className="mb-3 font-display text-[24px] font-medium text-ink">Next</h2>
            <ListSkeleton />
          </section>
        ) : (
          <section>
            <div className="mb-3 flex items-baseline gap-2 whitespace-nowrap">
              <h2 className="truncate font-display text-[24px] font-medium text-ink max-md:text-[21px]">Next</h2>
            </div>
            <DropZone onDrop={(id) => pin(id, 'next')} accept={(e) => !isDragFrom(e, 'next')} active={!!dragging && dragging !== 'next'} hint="Drop here to add to Next" label="Drop to add to Next" radius="rounded-2xl">
            {upNext.length ? (
              <ol
                className="shadow-card divide-y divide-line overflow-hidden rounded-2xl border border-line bg-raised"
                onDragOver={(e) => {
                  if (!isDragFrom(e, 'next')) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  setReorderBefore(insertBefore(e));
                }}
                onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget) && setReorderBefore(undefined)}
                onDrop={(e) => {
                  if (!isDragFrom(e, 'next')) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const d = readDrag(e);
                  const before = insertBefore(e);
                  setReorderBefore(undefined);
                  if (d && before !== d.id) pin(d.id, 'next', before);
                }}
              >
                {nextShown.map((item, i) => (
                  <ItemContextMenu key={item.id} item={item}>
                  <li {...dragProps(item.id, 'next')} data-next-id={item.id} className="group/next relative flex cursor-grab items-center gap-4 px-5 py-3.5 active:cursor-grabbing max-md:gap-3 max-md:px-3.5">
                    {reorderBefore === item.id && <span className="absolute -top-px right-3 left-3 h-0.5 rounded-full bg-accent" />}
                    {reorderBefore === nextTail && i === nextShown.length - 1 && <span className="absolute right-3 -bottom-px left-3 h-0.5 rounded-full bg-accent" />}
                    <span className="w-6 shrink-0 text-center font-display text-[26px] text-accent-text italic max-md:w-4 max-md:text-[22px]">{i + 1}</span>
                    <div className="min-w-0 flex-1">
                      <ItemLink item={item} lines={mobile ? 2 : undefined} className="text-[14.5px] font-medium text-ink" />
                      <ItemMeta item={item} group={groupFor(item)} />
                    </div>
                    <StartButton onClick={() => (nowItem ? onFocus(item.id) : startNow(item.id))} />
                    <Tip content="Unpin from Next" icon>
                      <button
                        type="button"
                        aria-label={`Unpin #${item.id} from Next`}
                        onClick={() => unpin(item.id)}
                        className="-ml-2 rounded-md p-1 text-ink-3 opacity-0 transition-opacity group-hover/next:opacity-100 hover:bg-hover hover:text-ink focus-visible:opacity-100 max-md:-ml-1 [@media(hover:none)]:opacity-100"
                      >
                        <X size={14} />
                      </button>
                    </Tip>
                  </li>
                  </ItemContextMenu>
                ))}
                {/* Under the last one shown, where the eye ends up, as lists elsewhere put it. */}
                {upNext.length > NEXT_SHORT && (
                  <li>
                    <button
                      type="button"
                      aria-expanded={nextAll}
                      onClick={() => setNextAll((v) => (save('focusNextAll', !v), !v))}
                      className="flex w-full items-center gap-4 px-5 py-2.5 text-left text-[12.5px] font-medium text-ink-3 transition-colors hover:bg-hover hover:text-ink max-md:gap-3 max-md:px-3.5"
                    >
                      <span className="flex w-6 shrink-0 justify-center max-md:w-4">{nextAll ? <ChevronUp size={15} /> : <ChevronDown size={15} />}</span>
                      {nextAll ? 'Show fewer' : `Show ${upNext.length - NEXT_SHORT} more`}
                    </button>
                  </li>
                )}
              </ol>
            ) : (
              <div className="flex items-center gap-3 rounded-2xl border border-dashed border-line-strong px-5 py-4 text-[13px] text-ink-3">
                <ArrowRight size={15} className="shrink-0" />
                <span>
                  Nothing lined up. Press <strong className="text-ink">Next</strong> on any item, or drag it here, so there's always something ready when you finish.
                </span>
              </div>
            )}
            </DropZone>
          </section>
        )}

        {dataLoading && !failed && (
          <section aria-hidden>
            <h2 className="mb-3 font-display text-[24px] font-medium text-ink">{wholeTitle}</h2>
            {by === 'story' ? (
              <div className="space-y-2 rounded-2xl border border-line bg-raised p-3">
                {[0, 1, 2, 3, 4].map((i) => (
                  <Skeleton key={i} className="h-5 w-full" />
                ))}
              </div>
            ) : (
            <div className="grid gap-3 max-sm:grid-cols-[minmax(0,1fr)] sm:grid-cols-2 xl:grid-cols-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="space-y-3 rounded-2xl border border-line bg-raised p-4">
                  <Skeleton className="h-5 w-2/3" />
                  <Skeleton className="h-3 w-1/2" />
                  <Skeleton className="h-1.5 w-1/3" />
                </div>
              ))}
            </div>
            )}
          </section>
        )}

        {(by === 'story' ? plan.length : cardKeys.length) > 0 && (
          <section>
            <div className="mb-3 flex items-baseline gap-2 whitespace-nowrap">
              <h2 className="truncate font-display text-[24px] font-medium text-ink max-md:text-[21px]">{wholeTitle}</h2>
              <ByMenu value={by} onChange={changeBy} options={WHOLE_SPRINT_BY} tip="How to show the sprint" />
              {by === 'story' ? (
                <button type="button" onClick={() => setHideDone((v) => (save('focusHideDone', !v), !v))} className="ml-auto inline-flex items-baseline gap-1 text-[12.5px] font-medium text-ink-3 hover:text-ink">
                  {hideDone ? <Eye size={14} className="self-center" /> : <EyeOff size={14} className="self-center" />}
                  {hideDone ? 'Show done' : 'Hide done'}
                </button>
              ) : (
                <button type="button" onClick={toggleAll} className="ml-auto inline-flex items-baseline gap-1 text-[12.5px] font-medium text-ink-3 hover:text-ink">
                  {allOpen ? <ChevronsDownUp size={14} className="self-center" /> : <ChevronsUpDown size={14} className="self-center" />}
                  {allOpen ? 'Collapse all' : 'Expand all'}
                </button>
              )}
            </div>
            <DropZone
              onDrop={(id) => unpin(id, { notice: true })}
              accept={(e) => isDragFrom(e, 'now') || isDragFrom(e, 'next')}
              active={dragging === 'now' || dragging === 'next'}
              hint="Drop here to unpin"
              label="Drop to unpin"
              radius="rounded-2xl"
            >
            {by !== 'story' ? (
            <div className="grid items-start gap-3 max-sm:grid-cols-[minmax(0,1fr)] sm:grid-cols-2 xl:grid-cols-3">
              {groups.map(([g, { node, cards }]) => (
                <FeatureCard key={g} group={g} node={node} cards={cards} byId={byId} open={openGroups.has(g)} onToggle={() => toggleGroup(g)} />
              ))}
              {completed.length > 0 && <CompletedCard cards={completed} open={openGroups.has(COMPLETED)} onToggle={() => toggleGroup(COMPLETED)} />}
            </div>
            ) : planShown.length ? (
              // The Sprint pane's rows: hover one for its parents, right-click for the item menu, drag it to Now or Next.
              <div role="tree" aria-label="Your sprint items" className="shadow-card rounded-2xl border border-line bg-raised p-2">
                {planShown.map((r) => (
                  <PaneRow key={r.item.id} row={r} types={types} flat byId={byId} lit={false} ready={ready.get(r.item.id)} iteration={iteration} onOpen={onOpen} onToggle={() => {}} onDragRow={(e, item) => dragItem(e, item.id, 'focus')} tipSide="right" />
                ))}
              </div>
            ) : (
              <div className="rounded-2xl border border-dashed border-line-strong px-5 py-4 text-[13px] text-ink-3">Everything here is done.</div>
            )}
            </DropZone>
          </section>
        )}
      </div>

      <aside className="space-y-4 lg:sticky lg:top-6 lg:self-start">
        <SprintRing iteration={iteration} columns={columns} counts={counts} loading={dataLoading && !failed} failed={failed} />
        <TeamFeed repo={repo} lookup={(id) => lookupItem(id)?.item} onSeeAll={onShowActivity} />
      </aside>
    </div>
  );
}
