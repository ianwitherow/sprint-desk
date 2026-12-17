import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { CalendarCheck, Check, ChevronDown, Inbox, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { record } from '../lib/undo.js';
import { useIterations, useSetIteration } from '../lib/api.js';
import { cx } from '../lib/util.js';
import { Truncate, useApp } from './ui.jsx';

const MENU_ITEM = 'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-ink hover:bg-hover focus-visible:bg-hover focus-visible:outline-none disabled:pointer-events-none disabled:opacity-45';

/** Shared popover shell for the small menus in the item panel. */
export function MenuPopover({ trigger, heading, open, onOpenChange, children, align = 'start' }) {
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align={align}
          sideOffset={4}
          onClick={(e) => e.stopPropagation()}
          className="z-[80] min-w-[230px] rounded-xl border border-line-strong bg-raised p-1.5 shadow-2xl shadow-black/25 data-[state=open]:animate-rise"
        >
          {heading && <div className="px-2.5 pt-1 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-3">{heading}</div>}
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function MenuItem({ icon, children, hint, checked, ...props }) {
  return (
    <button type="button" className={MENU_ITEM} {...props}>
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block">{children}</span>
        {hint && <Truncate className="block text-[11.5px] text-ink-3">{hint}</Truncate>}
      </span>
      {checked && <Check size={14} className="shrink-0 text-accent-text" />}
    </button>
  );
}

/** The Iteration field in the item panel: shows where the item sits and moves it into the team's current sprint or out to the backlog. */
export function IterationMenu({ item }) {
  const { team, flyTo, readOnly } = useApp();
  const iterations = useIterations(team).data || [];
  const current = iterations.find((i) => i.timeFrame === 'current');
  const inCurrent = !!current && item.iterationPath === current.path;
  // Anything not in one of the team's sprints is treated as backlog.
  const inBacklog = iterations.length > 0 && !iterations.some((i) => i.path === item.iterationPath);
  // The backlog is the node above the team's sprints (named after the team, or the project), not a name anyone uses.
  const above = `${item.iterationPath || ''}\\`.toLowerCase();
  const label = item.inBacklog || iterations.some((i) => i.path.toLowerCase().startsWith(above)) ? 'Backlog' : item.iterationPath.split('\\').pop();
  const move = useSetIteration();
  const [open, setOpen] = useState(false);

  // e: the click, so the item's card can fly from the button into its sprint under the picker.
  const go = (to, e) => {
    const start = e?.currentTarget?.getBoundingClientRect();
    setOpen(false);
    const from = item.iterationPath;
    move.mutate(
      { id: item.id, to, team },
      {
        onSuccess: (r) => {
          const trip = start && flyTo ? flyTo({ from: start, targetKey: to === 'current' ? current.id : 'backlog', item, verb: to === 'current' ? 'Added' : 'Moved' }) : null;
          record(
            `Moved #${item.id} to ${r.label}`,
            { undo: () => (trip?.back(), move.mutate({ id: item.id, to: from, team })), redo: () => (trip?.again(), move.mutate({ id: item.id, to, team })) },
            { title: `#${item.id} moved to ${r.label}`, description: item.title },
          );
        },
        onError: (e) => toast.error(`Couldn't move #${item.id}`, { description: e.message }),
      },
    );
  };

  const currentPill = inCurrent && <span className="shrink-0 rounded-full bg-accent-soft px-1.5 py-px text-[10.5px] font-medium text-accent-text">current</span>;
  if (readOnly)
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        <Truncate>{label}</Truncate>
        {currentPill}
      </span>
    );
  const menu = (
    <MenuPopover
      open={open}
      onOpenChange={setOpen}
      heading="Move to"
      trigger={
        <button
          type="button"
          aria-label={`Iteration: ${item.iterationPath}. Move`}
          className={cx(
            'group/it -ml-1.5 flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left transition-colors hover:bg-line/70 data-[state=open]:bg-line/70',
            move.isPending && 'animate-pulse',
          )}
        >
          <Truncate>{label}</Truncate>
          {currentPill}
          <ChevronDown size={12} className="shrink-0 text-ink-3 opacity-50 transition-opacity group-hover/it:opacity-100 group-data-[state=open]/it:opacity-100" />
        </button>
      }
    >
      <MenuItem icon={<CalendarCheck size={15} className="shrink-0 text-ink-3" />} hint={current?.name || 'No current sprint'} checked={inCurrent} disabled={!current || inCurrent} onClick={(e) => go('current', e)}>
        Current sprint
      </MenuItem>
      <MenuItem icon={<Inbox size={15} className="shrink-0 text-ink-3" />} hint="Out of the sprint" checked={inBacklog} disabled={inBacklog} onClick={(e) => go('backlog', e)}>
        Backlog
      </MenuItem>
    </MenuPopover>
  );
  if (inCurrent || !current) return menu;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      {menu}
      <button
        type="button"
        onClick={(e) => go('current', e)}
        disabled={move.isPending}
        className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-accent-text/40 bg-accent-soft px-2 text-[12px] font-medium text-accent-text transition-colors hover:border-accent-text disabled:opacity-50"
      >
        <Plus size={12} /> Add to sprint
      </button>
    </span>
  );
}
