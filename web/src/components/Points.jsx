import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { ChevronDown } from 'lucide-react';
import { toast } from 'sonner';
import { useSetPoints } from '../lib/api.js';
import { record } from '../lib/undo.js';
import { cx } from '../lib/util.js';
import { Tip, useApp } from './ui.jsx';

export const POINT_VALUES = [1, 2, 3, 5, 8, 13, 21];
// The types that carry story points: stories and bugs, whatever the process calls them.
const POINTED = new Set(['User Story', 'Product Backlog Item', 'Requirement', 'Bug', 'Issue']);
export const takesPoints = (item) => item.effort != null || POINTED.has(item.type);
const pts = (n) => `${n} point${n === 1 ? '' : 's'}`;

/** An item's story points as a small pill. Nothing unless the team uses story points. */
export function PointsMark({ item, className }) {
  const { config } = useApp();
  if (!config?.useStoryPoints || item.effort == null) return null;
  return (
    <Tip content={pts(item.effort)}>
      <span className={cx('shrink-0 rounded-full bg-sunken px-1.5 font-mono text-[10.5px] leading-[16px] text-ink-2 tabular-nums', className)}>{item.effort}</span>
    </Tip>
  );
}

/** Changes an item's story points (null clears them), with Undo. Works after the menu that called it has closed. */
export function useChangePoints() {
  const setPoints = useSetPoints();
  return (item, points) => {
    const from = item.effort ?? null;
    if (from === points) return;
    setPoints.mutateAsync({ id: item.id, points }).then(
      () =>
        record(
          points == null ? `Cleared #${item.id}'s points` : `Set #${item.id} to ${pts(points)}`,
          { undo: () => setPoints.mutate({ id: item.id, points: from }), redo: () => setPoints.mutate({ id: item.id, points }) },
          { title: points == null ? `#${item.id} has no points` : `#${item.id} is ${pts(points)}`, description: from != null ? `was ${from}` : undefined },
        ),
      (e) => toast.error(`Couldn't change #${item.id}'s points`, { description: e.message }),
    );
  };
}

/** The item panel's Story points: the value, and a menu to change it. */
export function PointsMenu({ item }) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState('');
  const change = useChangePoints();
  const pick = (v) => (setOpen(false), setCustom(''), change(item, v));
  if (useApp().readOnly) return item.effort != null ? <span className="font-mono tabular-nums">{item.effort}</span> : <span className="text-ink-3">None</span>;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={`Story points: ${item.effort ?? 'none'}. Change`}
          className="group/pts -ml-1.5 flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left transition-colors hover:bg-line/70 data-[state=open]:bg-line/70"
        >
          {item.effort != null ? <span className="font-mono tabular-nums">{item.effort}</span> : <span className="text-ink-3">None</span>}
          <ChevronDown size={12} className="shrink-0 text-ink-3 opacity-50 group-hover/pts:opacity-100" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          onClick={(e) => e.stopPropagation()}
          className="z-[80] w-[220px] rounded-xl border border-line-strong bg-raised p-2 shadow-2xl shadow-black/25 data-[state=open]:animate-rise"
        >
          <div className="px-0.5 pb-1.5 text-[10.5px] font-semibold tracking-[0.12em] text-ink-3 uppercase">Story points</div>
          <div className="grid grid-cols-4 gap-1">
            {POINT_VALUES.map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={item.effort === v}
                onClick={() => pick(v)}
                className={cx(
                  'h-8 rounded-lg border font-mono text-[13px] tabular-nums transition-colors',
                  item.effort === v ? 'border-accent-text/60 bg-accent-soft text-accent-text' : 'border-line bg-panel text-ink hover:border-line-strong',
                )}
              >
                {v}
              </button>
            ))}
            <input
              value={custom}
              onChange={(e) => setCustom(e.target.value.replace(/[^\d.]/g, ''))}
              onKeyDown={(e) => e.key === 'Enter' && custom && (e.preventDefault(), pick(Number(custom)))}
              placeholder="#"
              aria-label="Other number of points"
              className="h-8 w-full rounded-lg border border-line bg-panel text-center font-mono text-[13px] text-ink outline-none placeholder:text-ink-3 focus:border-accent-text"
            />
          </div>
          {item.effort != null && (
            <button type="button" onClick={() => pick(null)} className="mt-1.5 flex w-full items-center gap-2 rounded-lg px-1 py-1 text-left text-[12.5px] text-ink-3 hover:text-ink">
              Clear points
            </button>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Points for the sprint line: done of total, for the work in view. */
export function pointsText(points) {
  return points?.total ? `${points.done}/${points.total} pts` : null;
}
