import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Check, ChevronDown } from 'lucide-react';
import { toast } from 'sonner';
import { useSetPriority } from '../lib/api.js';
import { PRIORITIES, priorityLabel } from '../lib/priority.js';
import { record } from '../lib/undo.js';
import { cx } from '../lib/util.js';
import { isDone } from '../lib/workitems.js';
import { Tip, useApp } from './ui.jsx';

/**
 * A small, quiet marker for open work at priority 3 (can wait) or 4 (nice to have). 1 and 2 stay unmarked, so the
 * marker always means "this can wait". Nothing at all unless the team uses Priority.
 */
export function PriorityMark({ item, className }) {
  const { config, types } = useApp();
  if (!config?.usePriority || !(item.priority >= 3) || isDone(types, item)) return null;
  return (
    <Tip content={`Priority ${item.priority}: ${priorityLabel(item.priority).toLowerCase()}`}>
      <span className={cx('shrink-0 rounded border border-line px-1 font-mono text-[10px] leading-[15px] text-ink-3 tabular-nums', item.priority === 4 && 'border-dashed', className)}>
        P{item.priority}
      </span>
    </Tip>
  );
}

/** Changes an item's priority, with Undo. Works after the menu that called it has closed. */
export function useChangePriority() {
  const setPriority = useSetPriority();
  return (item, priority) => {
    const from = item.priority;
    if (from === priority) return;
    setPriority.mutateAsync({ id: item.id, priority }).then(
      () =>
        record(
          `Set #${item.id} to priority ${priority}`,
          { undo: () => setPriority.mutate({ id: item.id, priority: from }), redo: () => setPriority.mutate({ id: item.id, priority }) },
          { title: `#${item.id} is priority ${priority}, ${priorityLabel(priority).toLowerCase()}`, description: from != null ? `was ${from}, ${priorityLabel(from).toLowerCase()}` : undefined },
        ),
      (e) => toast.error(`Couldn't change #${item.id}'s priority`, { description: e.message }),
    );
  };
}

/** The item panel's Priority: its level, and a menu to change it. */
export function PriorityMenu({ item }) {
  const [open, setOpen] = useState(false);
  const change = useChangePriority();
  if (useApp().readOnly)
    return (
      <span className="flex min-w-0 items-baseline gap-1.5">
        <span className="font-mono tabular-nums">{item.priority}</span>
        <span className="truncate text-ink-3">{priorityLabel(item.priority)}</span>
      </span>
    );
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={`Priority ${item.priority}. Change priority`}
          className="group/prio -ml-1.5 flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left transition-colors hover:bg-line/70 data-[state=open]:bg-line/70"
        >
          <span className="font-mono tabular-nums">{item.priority}</span>
          <span className="truncate text-ink-3">{priorityLabel(item.priority)}</span>
          <ChevronDown size={12} className="shrink-0 text-ink-3 opacity-50 group-hover/prio:opacity-100" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          onClick={(e) => e.stopPropagation()}
          className="z-[80] min-w-[190px] rounded-xl border border-line-strong bg-raised p-1.5 shadow-2xl shadow-black/25 data-[state=open]:animate-rise"
        >
          <div className="px-2.5 pt-1 pb-1.5 text-[10.5px] font-semibold tracking-[0.12em] text-ink-3 uppercase">Priority</div>
          {PRIORITIES.map((p) => (
            <button
              key={p.value}
              type="button"
              onClick={() => (setOpen(false), change(item, p.value))}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-ink hover:bg-hover focus-visible:bg-hover focus-visible:outline-none"
            >
              <span className="w-3 font-mono text-[12px] text-ink-3">{p.value}</span>
              <span className="flex-1">{p.label}</span>
              {p.value === item.priority && <Check size={14} className="text-accent-text" />}
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
