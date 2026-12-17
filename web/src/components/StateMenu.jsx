import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { ArrowRight, Check, ChevronDown, SquareParking } from 'lucide-react';
import { useChangeState } from '../lib/api.js';
import { cx } from '../lib/util.js';
import { isDone, stateInfo } from '../lib/workitems.js';
import { finishLabel, finishState, menuStates, parkState, startFor, startState } from '../lib/workflow.js';
import { IconButton, StateLabel, Tip, useApp } from './ui.jsx';

const STEP = 'inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-2 text-[12px] font-medium transition-colors';

/**
 * The next step beside an item's state on its card: Start (its started state, Settings > Workflow) while it hasn't
 * been started, Resume while it's parked, Mark done (its finished state) while it's in progress. Mark done is left out
 * while anything under it is still open, and goes green once everything is done, when it also replaces Start. On an
 * item in Now it also takes it out, like the Now card. Beside it, Park for open work, once parked states are set.
 */
export function StateAction({ item }) {
  const { types, config, readOnly } = useApp();
  const changeState = useChangeState();
  if (readOnly) return null;
  const cat = stateInfo(types, item).category;
  // Park (Settings > Workflow): open work that isn't parked already, into its type's parked state.
  const park = (cat === 'todo' || cat === 'doing') && !types?.[item.type]?.states?.[item.state]?.parked ? parkState(config, types, item.type) : null;
  return (
    <>
      <StateStep item={item} />
      {park && park !== item.state && (
        <IconButton label={`Park · Move to ${park}`} className="size-6 rounded-md" onClick={() => changeState(item, park)}>
          <SquareParking size={14} />
        </IconButton>
      )}
    </>
  );
}

function StateStep({ item }) {
  const { types, config, focusLane, markDone } = useApp();
  const changeState = useChangeState();
  const kids = item.children || [];
  const allDone = !kids.some((c) => !isDone(types, c)) && kids.some((c) => stateInfo(types, c).category === 'done');
  // Parked (Settings > Workflow): back to its started state.
  const parked = types?.[item.type]?.states?.[item.state]?.parked;
  const start = parked ? startState(config, types, item.type) : startFor(config, types, item);
  // Not started but everything under it is done: finishing it is the step left, not starting it.
  if (start && start !== item.state && !(allDone && !parked)) {
    return (
      <Tip content={`Move to ${start}`}>
        <button type="button" onClick={() => changeState(item, start)} className={cx(STEP, 'border-accent-text/40 bg-accent-soft text-accent-text hover:border-accent-text')}>
          <ArrowRight size={12} /> {parked ? 'Resume' : 'Start'}
        </button>
      </Tip>
    );
  }
  const cat = stateInfo(types, item).category;
  const finish = cat === 'doing' || (cat === 'todo' && allDone) ? finishState(config, types, item.type) : null;
  if (!finish || finish === item.state || kids.some((c) => !isDone(types, c))) return null;
  const finishIt = () => (focusLane?.get(item.id) === 'now' && markDone ? markDone(item) : changeState(item, finish));
  return (
    <Tip content={allDone ? `Everything under it is done · Move to ${finish}` : `Move to ${finish}`}>
      <button
        type="button"
        onClick={finishIt}
        className={cx(STEP, allDone ? 'border-ok/40 bg-ok-soft text-ok hover:border-ok' : 'border-line-strong bg-raised text-ink-2 hover:border-ink-3 hover:text-ink')}
      >
        <Check size={12} /> {finishLabel(config, types, item.type)}
      </button>
    </Tip>
  );
}

/** `showChevron` keeps the chevron visible (the item panel); in dense rows it appears on hover. */
export function StateMenu({ item, className, align = 'start', showChevron = false }) {
  const { types, config, readOnly } = useApp();
  const [open, setOpen] = useState(false);
  // Undoable (Ctrl+Z, or the toast's Undo), like every other state change.
  const changeState = useChangeState();
  const [pending, setPending] = useState(false);
  // The workflow's shortlist, then the extra states picked in Settings > Board.
  const { short: options, more } = menuStates(config, types, item.type);
  // A read-only token (no Work Items write) gets the state without the menu.
  if (readOnly || !options.length) return <StateLabel item={item} className={className} />;
  const row = (s) => (
    <button
      key={s}
      type="button"
      onClick={() => choose(s)}
      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-ink hover:bg-hover focus-visible:bg-hover focus-visible:outline-none"
    >
      <span className="size-2 rounded-full" style={{ background: stateInfo(types, { type: item.type, state: s }).color }} />
      <span className="flex-1">{s}</span>
      {s === item.state && <Check size={14} className="text-accent-text" />}
    </button>
  );

  const choose = (state) => {
    setOpen(false);
    if (state === item.state) return;
    setPending(true);
    changeState(item, state).finally(() => setPending(false));
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={`State: ${item.state}. Change state`}
          className={cx(
            'group/state -ml-1.5 flex min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-left transition-colors hover:bg-line/70 data-[state=open]:bg-line/70',
            pending && 'animate-pulse',
            className,
          )}
        >
          <StateLabel item={item} />
          <ChevronDown size={12} className={cx('shrink-0 text-ink-3 transition-opacity group-hover/state:opacity-100 group-data-[state=open]/state:opacity-100', showChevron ? 'opacity-50' : 'opacity-0')} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align={align}
          sideOffset={4}
          onClick={(e) => e.stopPropagation()}
          className="z-[80] max-h-[var(--radix-popover-content-available-height)] min-w-[210px] overflow-y-auto rounded-xl border border-line-strong bg-raised p-1.5 shadow-2xl shadow-black/25 data-[state=open]:animate-rise"
        >
          <div className="px-2.5 pt-1 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-3">Move to</div>
          {!options.includes(item.state) && !more.includes(item.state) && (
            <div className="mb-1 flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] text-ink-3">
              <span className="size-2 rounded-full" style={{ background: stateInfo(types, item).color }} />
              <span className="flex-1">{item.state}</span>
              <span className="text-[11px]">current</span>
            </div>
          )}
          {options.map(row)}
          {more.length > 0 && <div className="mx-2.5 my-1 h-px bg-line" />}
          {more.map(row)}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
