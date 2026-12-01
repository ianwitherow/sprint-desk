import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Check, ChevronDown } from 'lucide-react';
import { toast } from 'sonner';
import { useSetState } from '../lib/api.js';
import { cx } from '../lib/util.js';
import { stateInfo } from '../lib/workitems.js';
import { StateLabel, useApp } from './ui.jsx';

const STORY_TYPES = new Set(['User Story', 'Product Backlog Item', 'Requirement']);

/**
 * The short list of states worth one click. Each slot lists acceptable names in preference order,
 * and only names that exist for the item's type are offered.
 */
export function quickStates(types, type) {
  const states = types?.[type]?.states || {};
  const finish = STORY_TYPES.has(type) ? ['Done', 'Closed'] : ['Closed', 'Done'];
  const slots = [['New'], ['In Progress', 'Active'], ['Waiting for response'], ['Under Test in UAT'], finish];
  return slots.map((names) => names.find((n) => states[n])).filter(Boolean);
}

export function StateMenu({ item, className, align = 'start' }) {
  const { types } = useApp();
  const [open, setOpen] = useState(false);
  const setState = useSetState();
  const options = quickStates(types, item.type);
  if (!options.length) return <StateLabel item={item} className={className} />;

  const choose = (state) => {
    setOpen(false);
    if (state === item.state) return;
    const from = item.state;
    setState.mutate(
      { id: item.id, state },
      {
        onSuccess: () => toast.success(`#${item.id} moved to ${state}`, { description: `was ${from}` }),
        onError: (e) => toast.error(`Couldn't move #${item.id} to ${state}`, { description: e.message }),
      },
    );
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={`State: ${item.state}. Change state`}
          className={cx(
            'group/state -ml-1.5 flex min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-left transition-colors hover:bg-line/70 data-[state=open]:bg-line/70',
            setState.isPending && 'animate-pulse',
            className,
          )}
        >
          <StateLabel item={item} />
          <ChevronDown size={12} className="shrink-0 text-ink-3 opacity-0 transition-opacity group-hover/state:opacity-100 group-data-[state=open]/state:opacity-100" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align={align}
          sideOffset={4}
          onClick={(e) => e.stopPropagation()}
          className="z-[80] min-w-[210px] rounded-xl border border-line-strong bg-raised p-1.5 shadow-2xl shadow-black/25 data-[state=open]:animate-rise"
        >
          <div className="px-2.5 pt-1 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-3">Move to</div>
          {!options.includes(item.state) && (
            <div className="mb-1 flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] text-ink-3">
              <span className="size-2 rounded-full" style={{ background: stateInfo(types, item).color }} />
              <span className="flex-1">{item.state}</span>
              <span className="text-[11px]">current</span>
            </div>
          )}
          {options.map((s) => (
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
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
