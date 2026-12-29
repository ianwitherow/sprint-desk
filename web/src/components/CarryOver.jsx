import { useState } from 'react';
import { CalendarArrowRight, X } from 'lucide-react';
import { cx } from '../lib/util.js';
import { Button, IconButton } from './ui.jsx';

const plural = (n, word) => `${n} ${n === 1 ? word : /[^aeiou]y$/i.test(word) ? `${word.slice(0, -1)}ies` : `${word}s`}`;

/**
 * Open work left in finished sprints, offered for the sprint under way: move it all in one go, or review it in the
 * tree first. carry: what /api/carryover returns. onMoveAll gets the click, for the card's flight.
 */
export function CarryOverBanner({ carry, readyCount = 0, onMoveAll, onReview, onHide, className }) {
  const [busy, setBusy] = useState(false);
  const n = carry.items.length;
  const title = carry.sprints.length === 1 ? `${carry.sprints[0].name} left ${plural(n, 'item')} open` : `${plural(n, 'item')} left open in past sprints`;
  // One sprint: what kind of work it is. Several: how much each left.
  const byType = new Map();
  for (const i of carry.items) byType.set(i.type, (byType.get(i.type) || 0) + 1);
  const detail = [...(carry.sprints.length === 1 ? [...byType].map(([t, k]) => plural(k, t)) : carry.sprints.map((s) => `${s.name}: ${s.n}`)), readyCount ? `${readyCount} ready to close` : null].filter(Boolean);
  // Work with everything under it done stays behind, for closing.
  const moving = n - readyCount;
  const moveAll = async (e) => {
    setBusy(true);
    try {
      await onMoveAll(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="status" className={cx('flex flex-wrap items-center gap-3 rounded-xl border border-accent-text/40 bg-accent-soft/60 px-4 py-3', className)}>
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-text">
        <CalendarArrowRight size={16} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13.5px] font-medium text-ink">{title}</span>
        {/* Spaced apart with the dots as their own marks: plain " · " runs the counts together at this size. */}
        <span className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-[12px] text-ink-3">
          {detail.map((d, i) => (
            <span key={d} className="flex items-baseline gap-x-2 whitespace-nowrap">
              {i > 0 && (
                <span aria-hidden className="font-bold">
                  ·
                </span>
              )}
              {d}
            </span>
          ))}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-2">
        {moving > 0 && (
          <Button variant="primary" onClick={moveAll} disabled={busy}>
            {n === 1 ? `Move to ${carry.target.name}` : readyCount ? `Move ${moving} to ${carry.target.name}` : `Move all to ${carry.target.name}`}
          </Button>
        )}
        <Button onClick={onReview} disabled={busy}>
          Review
        </Button>
        <IconButton label="Hide for this sprint" onClick={onHide}>
          <X size={15} />
        </IconButton>
      </span>
    </div>
  );
}
