import { createContext, forwardRef, useContext, useRef, useState } from 'react';
import { dragItem } from '../lib/drag.js';
import * as RTooltip from '@radix-ui/react-tooltip';
import { CalendarDays, Check, ChevronRight, Inbox } from 'lucide-react';
import { toast } from 'sonner';
import { ItemContextMenu } from './ItemContextMenu.jsx';
import { cx, displayName, fmtDate, hue, initials, load, save } from '../lib/util.js';
import { isDone, isMine, stateInfo, typeColor, typeIcon } from '../lib/workitems.js';

export const AppContext = createContext(null);
export const useApp = () => useContext(AppContext);

/** A work item reference anywhere in the app: type icon and title; click opens it, right-click shows the item menu. */
/** tip: shown on hovering the title in place of the full-title tip (where the item sits, say), so two don't open at once. */
export function ItemLink({ item, className, style, iconSize = 10, icon = true, lines, tip, children }) {
  const app = useApp();
  if (!item) return null;
  return (
    <ItemContextMenu item={item}>
    <button
      type="button"
      // On its own (a feed, a panel) it drags like a row, onto Now / Up next or the sprint row. Inside something that
      // drags already (the Now card, a tree row) it leaves the drag to that, so unpinning and multi-row drags still work.
      onMouseDown={(e) => (e.currentTarget.draggable = !e.currentTarget.parentElement?.closest('[draggable="true"]'))}
      onDragStart={(e) => {
        if (!e.currentTarget.draggable) return;
        e.stopPropagation();
        dragItem(e, item.id, 'link');
      }}
      onClick={(e) => {
        e.stopPropagation();
        app?.openItem?.(item.id);
      }}
      // Baseline-aligned, so a link sits on the same line as text beside it; the icon is centred on the first line.
      className={cx('group/link inline-flex max-w-full min-w-0 items-baseline gap-1.5 text-left', className)}
      style={style}
    >
      {/* Centred on the first line (one line-height tall), wrapping or not. */}
      {icon && item.type && (
        <span className="flex h-[1lh] shrink-0 items-center self-start">
          <TypeIcon type={item.type} size={iconSize} />
        </span>
      )}
      {tip ? (
        <Tip content={tip}>
          <span className={cx(CLAMP[lines] || 'truncate', LINK_TEXT)}>{children ?? item.title}</span>
        </Tip>
      ) : (
        <Truncate lines={lines} className={LINK_TEXT}>
          {children ?? item.title}
        </Truncate>
      )}
    </button>
    </ItemContextMenu>
  );
}

/** "#123456" that copies itself, with the same tooltip everywhere. */
export function CopyId({ id, className }) {
  const copy = async (e) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(`#${id}`);
      toast.success(`Copied #${id}`);
    } catch {
      toast.error('Clipboard unavailable');
    }
  };
  return (
    <Tip content={`Copy #${id}`}>
      <button type="button" onClick={copy} className={cx('wi-id -mx-1 rounded px-1 font-mono hover:bg-hover hover:text-ink', className)}>
        #{id}
      </button>
    </Tip>
  );
}

const TIP_CLASS = 'z-[90] max-w-xs whitespace-pre-line [overflow-wrap:anywhere] rounded-lg border border-line-strong bg-raised px-2.5 py-1.5 text-[12px] text-ink shadow-xl shadow-black/20';

/** True when an element's text is cut off by an ellipsis or a line clamp. */
function isClipped(el) {
  const cs = getComputedStyle(el);
  if (cs.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 1) return true;
  return !!cs.webkitLineClamp && cs.webkitLineClamp !== 'none' && el.scrollHeight > el.clientHeight + 1;
}

const TEXT_DELAY = 500;
// Tooltips open on focus only when it comes from the keyboard (Tab). Popups and menus move focus by themselves as they
// open and close (to their first button, or back to the one that opened them), and that shouldn't pop a tooltip.
const keyboardFocusOnly = (e) => {
  let keyboard = true;
  try {
    keyboard = e.target.matches(':focus-visible');
  } catch {
    // An older browser without :focus-visible keeps the usual behavior.
  }
  if (!keyboard) e.preventDefault();
};
const ICON_DELAY = 1000;
const CLAMP = { 2: 'line-clamp-2', 3: 'line-clamp-3' };
const LINK_TEXT = 'min-w-0 decoration-1 underline-offset-2 group-hover/link:underline';

/**
 * Text that may be cut off. It truncates on one line (or clamps to `lines`), and when the text doesn't fit,
 * resting on it for 500ms shows the full text in the usual tooltip. `tip` overrides the tooltip text.
 */
export const Truncate = forwardRef(function Truncate({ as: Tag = 'span', lines, tip, className, children, ...props }, ref) {
  const [text, setText] = useState(null);
  const own = useRef(null);
  const setRef = (node) => {
    own.current = node;
    if (typeof ref === 'function') ref(node);
    else if (ref) ref.current = node;
  };
  return (
    <RTooltip.Root delayDuration={TEXT_DELAY} open={text != null} onOpenChange={(o) => setText(o && own.current && isClipped(own.current) ? (tip ?? own.current.textContent.trim()) : null)}>
      <RTooltip.Trigger asChild onFocus={keyboardFocusOnly}>
        <Tag ref={setRef} className={cx(CLAMP[lines] || 'truncate', className)} {...props}>
          {children}
        </Tag>
      </RTooltip.Trigger>
      <RTooltip.Portal>
        <RTooltip.Content side="top" sideOffset={6} className={TIP_CLASS} onEscapeKeyDown={tipEscape}>
          {text}
        </RTooltip.Content>
      </RTooltip.Portal>
    </RTooltip.Root>
  );
});

// Radix marks an Escape that closed something as handled, tooltips included. Tooltips tag theirs, so the app's own
// Escape (closing the card) can tell a closed tooltip, which shouldn't stop it, from a closed menu, which should.
const tipEscape = (e) => {
  e.tooltipOnly = true;
};
/** Whether an open menu, popover or dialog already used this Escape. */
export const escapeUsed = (e) => e.defaultPrevented && !e.tooltipOnly;

/** Tooltip. Text tooltips wait 500ms; `icon` (for icon-only buttons and links) waits 1000ms. */
export function Tip({ content, children, side = 'top', icon = false, delay = icon ? ICON_DELAY : TEXT_DELAY }) {
  if (!content) return children;
  return (
    <RTooltip.Root delayDuration={delay}>
      <RTooltip.Trigger asChild onFocus={keyboardFocusOnly}>
        {children}
      </RTooltip.Trigger>
      <RTooltip.Portal>
        <RTooltip.Content
          side={side}
          sideOffset={6}
          className={TIP_CLASS}
          onEscapeKeyDown={tipEscape}
        >
          {content}
        </RTooltip.Content>
      </RTooltip.Portal>
    </RTooltip.Root>
  );
}

export function Avatar({ person, size = 24, ring }) {
  const { me } = useApp();
  const name = person?.displayName;
  if (!name) {
    return (
      <Tip content="Unassigned">
        <span className="inline-block shrink-0 rounded-full border-[1.5px] border-dashed border-line-strong" style={{ width: size, height: size }} />
      </Tip>
    );
  }
  const mine = ring ?? isMine(me, person);
  const h = hue(name);
  return (
    <Tip content={`${displayName(name)}${mine ? ' (you)' : ''}`}>
      <span
        className={cx(
          'inline-flex shrink-0 select-none items-center justify-center rounded-full font-semibold tracking-tight',
          mine && 'ring-2 ring-accent ring-offset-2 ring-offset-panel',
        )}
        style={{
          width: size,
          height: size,
          fontSize: Math.max(9, size * 0.4),
          background: `linear-gradient(140deg, hsl(${h} 45% 48%), hsl(${(h + 40) % 360} 50% 36%))`,
          color: 'white',
        }}
      >
        {initials(name)}
      </span>
    </Tip>
  );
}

export function StateLabel({ item, className }) {
  const { types } = useApp();
  const s = stateInfo(types, item);
  return (
    <span className={cx('inline-flex min-w-0 items-center gap-2 text-[12.5px] text-ink-2', className)}>
      <span className="relative flex size-2 shrink-0">
        {s.category === 'doing' && <span className="absolute inset-0 animate-ping rounded-full opacity-40" style={{ background: s.color }} />}
        <span className="relative size-2 rounded-full" style={{ background: s.color }} />
      </span>
      <span className="truncate">{item.state}</span>
    </span>
  );
}

/**
 * Where a parent shown only for context really is, beside its title: the sprint it's scheduled in, or the team backlog
 * (a story whose tasks were planned without it). Nothing for the sprint's own work. Open stories and bugs only get the
 * Backlog badge: Epics and Features normally live there.
 */
export function ParentWhere({ item, iteration }) {
  const { types, sprintByPath } = useApp();
  if (item.inSprint) return null;
  const sprint = item.iterationPath !== iteration?.path ? sprintByPath?.get(item.iterationPath) : null;
  const backlog = !sprint && item.inBacklog && item.type !== 'Epic' && item.type !== 'Feature' && !isDone(types, item);
  if (!sprint && !backlog) return null;
  const Icon = sprint ? CalendarDays : Inbox;
  const tip = sprint
    ? `Scheduled in ${sprint.name} (${fmtDate(sprint.startDate)} - ${fmtDate(sprint.finishDate)}). It's here as the parent of work in this view, so Select all leaves it out.`
    : "In the team backlog, not in any sprint. It's here as the parent of work in this sprint, so Select all leaves it out. Moving it here brings it into the sprint with its tasks.";
  return (
    <Tip content={tip}>
      <span className="flex shrink-0 items-center gap-1 rounded-full bg-sunken px-1.5 py-px text-[10.5px] font-medium text-ink-3">
        <Icon size={10} />
        {sprint ? sprint.name : 'Backlog'}
      </span>
    </Tip>
  );
}

/** Just the state's color dot, with its name on hover: for lists with no room for a State column. */
export function StateDot({ item }) {
  const { types } = useApp();
  const s = stateInfo(types, item);
  return (
    <Tip content={item.state}>
      <span role="img" aria-label={item.state} className="size-2 shrink-0 rounded-full" style={{ background: s.color }} />
    </Tip>
  );
}

/** tip={false} drops the type-name tooltip, for icons inside another tooltip or its trigger (only one can be open). */
export function TypeIcon({ type, size = 14, className, tip = true }) {
  const { types } = useApp();
  const Icon = typeIcon(type);
  const color = typeColor(types, type);
  return (
    <Tip content={tip && type}>
      <span
        className={cx('inline-flex shrink-0 items-center justify-center rounded-md', className)}
        style={{ width: size + 8, height: size + 8, color: `color-mix(in srgb, ${color} 80%, var(--type-ink-mix))`, background: `color-mix(in srgb, ${color} 18%, transparent)` }}
      >
        <Icon size={size} strokeWidth={2.2} />
      </span>
    </Tip>
  );
}

export const Button = forwardRef(function Button({ variant = 'default', size = 'md', className, children, ...props }, ref) {
  const Comp = props.href ? 'a' : 'button';
  return (
    <Comp
      ref={ref}
      {...(props.href ? { target: '_blank', rel: 'noopener noreferrer' } : { type: 'button' })}
      {...props}
      className={cx(
        'inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-medium transition-[background,border-color,color,transform] active:translate-y-px disabled:pointer-events-none disabled:opacity-50',
        size === 'sm' ? 'h-7 px-2.5 text-[12px]' : 'h-8 px-3 text-[13px]',
        variant === 'primary' && 'bg-accent text-accent-ink hover:brightness-105',
        variant === 'default' && 'border border-line-strong bg-raised text-ink hover:border-ink-3',
        variant === 'ghost' && 'text-ink-2 hover:bg-hover hover:text-ink',
        variant === 'danger' && 'bg-danger text-white hover:brightness-110',
        className,
      )}
    >
      {children}
    </Comp>
  );
});

export const IconButton = forwardRef(function IconButton({ label, className, children, active, ...props }, ref) {
  return (
    <Tip content={label} icon>
      <button
        ref={ref}
        type="button"
        aria-label={label}
        {...props}
        className={cx(
          'inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-ink-3 transition-colors hover:bg-hover hover:text-ink',
          active && 'bg-hover text-ink',
          className,
        )}
      >
        {children}
      </button>
    </Tip>
  );
});

// forwardRef and the rest of the props: a Tip around a Chip anchors to it and listens for hover through them.
export const Chip = forwardRef(function Chip({ on, onClick, children, tone = 'accent', count, ...props }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      aria-pressed={on}
      {...props}
      onClick={onClick}
      className={cx(
        'inline-flex h-7 items-center gap-1.5 rounded-full border px-3 text-[12.5px] font-medium transition-all',
        on
          ? tone === 'warn'
            ? 'border-warn/50 bg-warn-soft text-warn'
            : 'border-accent-text/40 bg-accent-soft text-accent-text'
          : 'border-line-strong text-ink-2 hover:border-ink-3 hover:text-ink',
      )}
    >
      {on && <Check size={13} strokeWidth={3} />}
      {children}
      {count != null && (
        <span className={cx('rounded-full px-1.5 text-[11px] tabular-nums', on ? 'bg-black/10 dark:bg-white/10' : 'bg-sunken text-ink-3')}>{count}</span>
      )}
    </button>
  );
});

/** `baseline`: line the label, its count and `right` up on the text baseline, when `right` is text-sized (no tall buttons). */
/**
 * A section's label. With `onToggle`, the label folds the section: a chevron shows which way, and `collapsed` says
 * whether it's folded now.
 */
export function SectionLabel({ children, className, right, baseline = false, collapsed, onToggle }) {
  return (
    <div className={cx('section-label flex gap-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-3', baseline ? 'items-baseline' : 'items-center', className)}>
      {onToggle ? (
        <button type="button" aria-expanded={!collapsed} onClick={onToggle} className="-ml-[17px] flex min-w-0 items-center gap-2 uppercase hover:text-ink">
          <ChevronRight size={11} className={cx('-mr-0.5 shrink-0 transition-transform', !collapsed && 'rotate-90')} />
          {children}
        </button>
      ) : (
        children
      )}
      {right && <span className="ml-auto min-w-0 normal-case tracking-normal">{right}</span>}
    </div>
  );
}

/** Whether a card section is folded, remembered per section (the same on every card): [collapsed, toggle]. */
export function useCollapsed(id) {
  const [collapsed, setCollapsed] = useState(() => load(`collapsed:${id}`, false));
  const toggle = () =>
    setCollapsed((v) => {
      save(`collapsed:${id}`, !v);
      return !v;
    });
  return [collapsed, toggle];
}

export function Empty({ icon: Icon, title, children }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-14 text-center">
      {Icon && (
        <span className="mb-1 flex size-10 items-center justify-center rounded-xl bg-sunken text-ink-3">
          <Icon size={18} />
        </span>
      )}
      <div className="font-medium text-ink-2">{title}</div>
      {children && <div className="max-w-sm text-[13px] text-ink-3">{children}</div>}
    </div>
  );
}

export function Skeleton({ className, ...props }) {
  return <div {...props} className={cx('animate-pulse rounded-md bg-sunken', className)} />;
}
