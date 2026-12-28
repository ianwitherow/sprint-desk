import { useRef, useState } from 'react';
import { cx } from '../lib/util.js';

/** How much wider than its usual width the side pane can be made. */
export const PANE_EXTRA_MAX = 250;
const STEP = 25;

/**
 * The gap between the sprint and the side pane, as a handle: drag it left to widen the pane, double-click to put it
 * back. A grid item of `main` placed over the gap (main is `relative`); while dragging it sets main's --pane-extra
 * itself, so the page doesn't re-render on every move, and reports the width once, on release.
 */
export function PaneResizer({ main, value, onChange }) {
  const [dragging, setDragging] = useState(false);
  const start = useRef(null);
  const apply = (v) => main.current?.style.setProperty('--pane-extra', `${v}px`);
  const clamp = (v) => Math.round(Math.max(0, Math.min(PANE_EXTRA_MAX, v)));
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the side pane"
      aria-valuemin={0}
      aria-valuemax={PANE_EXTRA_MAX}
      aria-valuenow={value}
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, value, last: value };
        setDragging(true);
        document.body.style.cursor = 'col-resize';
      }}
      onPointerMove={(e) => {
        const s = start.current;
        if (!s) return;
        s.last = clamp(s.value + s.x - e.clientX);
        apply(s.last);
      }}
      onPointerUp={() => {
        const s = start.current;
        if (!s) return;
        start.current = null;
        setDragging(false);
        document.body.style.cursor = '';
        if (s.last !== value) onChange(s.last);
      }}
      onLostPointerCapture={() => {
        if (!start.current) return;
        const { last } = start.current;
        start.current = null;
        setDragging(false);
        document.body.style.cursor = '';
        if (last !== value) onChange(last);
      }}
      onDoubleClick={() => onChange(0)}
      onKeyDown={(e) => {
        const by = e.key === 'ArrowLeft' ? STEP : e.key === 'ArrowRight' ? -STEP : null;
        if (e.key === 'Home') return e.preventDefault(), onChange(0);
        if (e.key === 'End') return e.preventDefault(), onChange(PANE_EXTRA_MAX);
        if (by == null) return;
        e.preventDefault();
        onChange(clamp(value + by));
      }}
      className="group absolute inset-y-0 -left-4 z-20 col-start-2 row-start-1 w-4 cursor-col-resize touch-none outline-none max-md:hidden"
    >
      <span
        className={cx(
          'absolute top-1/2 left-1/2 h-10 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full transition-colors',
          dragging ? 'bg-accent' : 'bg-transparent group-hover:bg-line-strong group-focus-visible:bg-accent',
        )}
      />
    </div>
  );
}
