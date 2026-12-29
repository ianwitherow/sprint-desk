import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom';

// One tooltip open at a time, for the whole app. A tooltip per element (Radix's) costs about ten components each, and
// they all re-render whenever any one opens or closes, which locked up big trees. Here an element gets pointer and
// focus handlers (tipHandlers), and the one whose tooltip is open renders <TipBubble> (useTipOpen), so its content
// keeps the element's React context.

export const TIP_CLASS = 'z-[90] max-w-xs whitespace-pre-line [overflow-wrap:anywhere] rounded-lg border border-line-strong bg-raised px-2.5 py-1.5 text-[12px] text-ink shadow-xl shadow-black/20';
const TIP_ID = 'app-tooltip';
// Moving from one tooltip to the next within this long opens the next one straight away.
const SKIP_DELAY = 150;
// Time to move the pointer from an element onto its tooltip (to select its text, say) before it closes.
const GRACE = 100;

const store = {
  cur: null, // { id, el, side, get, content }
  wait: null, // { id, timer }
  closing: null,
  suppressed: null,
  closedAt: 0,
  listeners: new Set(),
  subscribe(fn) {
    store.listeners.add(fn);
    return () => store.listeners.delete(fn);
  },
  emit() {
    for (const fn of store.listeners) fn();
  },
  cancelWait() {
    clearTimeout(store.wait?.timer);
    store.wait = null;
  },
  hold() {
    clearTimeout(store.closing);
    store.closing = null;
  },
  open(el, o) {
    store.cancelWait();
    store.hold();
    const content = o.get(el);
    if (content == null || content === '' || content === false) return store.close();
    store.cur = { ...o, el, content };
    store.emit();
  },
  close() {
    store.cancelWait();
    store.hold();
    if (!store.cur) return;
    store.cur = null;
    store.closedAt = Date.now();
    store.emit();
  },
  closeSoon() {
    store.hold();
    store.closing = setTimeout(() => store.close(), GRACE);
  },
};

/** Called by the element's own render: a tooltip that's open on it picks up new content, or closes when it has none. */
export function refreshTip(id) {
  const c = store.cur;
  if (c?.id !== id) return;
  const content = c.get(c.el);
  if (content == null || content === '' || content === false) store.close();
  else if (content !== c.content) (store.cur = { ...c, content }), store.emit();
}

/** The element went away: its tooltip goes with it. */
export function dropTip(id) {
  if (store.wait?.id === id) store.cancelWait();
  if (store.cur?.id === id) store.close();
}

// Tooltips open on focus only when it comes from the keyboard (Tab). Popups and menus move focus by themselves as they
// open and close (to their first button, or back to the one that opened them), and that shouldn't pop a tooltip.
function fromKeyboard(el) {
  try {
    return el.matches(':focus-visible');
  } catch {
    // An older browser without :focus-visible keeps the usual behavior.
    return true;
  }
}

/**
 * Handlers that give an element a tooltip, chained after its own (`props`, the element's props). `get(el)` returns
 * what to show when it opens, or null for nothing.
 */
export function tipHandlers(props, { id, side = 'top', delay, get }) {
  const o = { id, side, get };
  const chain = (name, fn) => (e) => {
    props[name]?.(e);
    fn(e);
  };
  return {
    onPointerEnter: chain('onPointerEnter', (e) => {
      if (e.pointerType === 'touch' || store.suppressed === id) return;
      const el = e.currentTarget;
      if (store.cur?.id === id) return store.hold();
      store.cancelWait();
      // Warm: another tooltip is open or only just closed, so this one doesn't make you wait again.
      if (store.cur || Date.now() - store.closedAt < SKIP_DELAY) return store.open(el, o);
      store.wait = { id, timer: setTimeout(() => store.open(el, o), delay) };
    }),
    onPointerLeave: chain('onPointerLeave', () => {
      if (store.suppressed === id) store.suppressed = null;
      if (store.wait?.id === id) store.cancelWait();
      if (store.cur?.id === id) store.closeSoon();
    }),
    // Clicking puts the tooltip away until the pointer leaves.
    onPointerDown: chain('onPointerDown', () => {
      store.suppressed = id;
      if (store.wait?.id === id) store.cancelWait();
      if (store.cur?.id === id) store.close();
    }),
    onFocus: chain('onFocus', (e) => {
      if (e.currentTarget === e.target && fromKeyboard(e.currentTarget)) store.open(e.currentTarget, o);
    }),
    onBlur: chain('onBlur', () => {
      if (store.cur?.id === id) store.close();
    }),
  };
}

/** Whether this element's tooltip is the one open. Only the elements it changes for re-render. */
export const useTipOpen = (id) => useSyncExternalStore(store.subscribe, () => store.cur?.id === id);

/** The open tooltip, beside the element it belongs to. Rendered by that element while useTipOpen says so. */
export function TipBubble() {
  const cur = useSyncExternalStore(store.subscribe, () => store.cur);
  const ref = useRef(null);
  const el = cur?.el;
  const side = cur?.side;
  useLayoutEffect(() => {
    if (!el) return;
    const floating = ref.current;
    floating.style.visibility = 'hidden';
    const before = el.getAttribute('aria-describedby');
    el.setAttribute('aria-describedby', TIP_ID);
    // A side with no room flips to the other side, then above or below (a narrow window), and stays on screen.
    const place = () => {
      if (!el.isConnected) return store.close();
      computePosition(el, floating, { strategy: 'fixed', placement: side, middleware: [offset(6), flip({ fallbackAxisSideDirection: 'end' }), shift({ padding: 8, crossAxis: true })] }).then(({ x, y }) => {
        Object.assign(floating.style, { left: `${x}px`, top: `${y}px`, visibility: 'visible' });
      });
    };
    const stop = autoUpdate(el, floating, place);
    // Escape closes it, and still goes on to whatever else it closes (the card, say).
    const onKey = (e) => e.key === 'Escape' && store.close();
    const onScroll = (e) => (e.target === document || e.target.contains?.(el)) && store.close();
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      stop();
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('scroll', onScroll, true);
      if (before == null) el.removeAttribute('aria-describedby');
      else el.setAttribute('aria-describedby', before);
    };
  }, [el, side]);
  if (!cur) return null;
  return createPortal(
    <div
      ref={ref}
      id={TIP_ID}
      role="tooltip"
      className={TIP_CLASS}
      style={{ position: 'fixed', left: 0, top: 0, visibility: 'hidden' }}
      onPointerEnter={store.hold}
      onPointerLeave={store.closeSoon}
      // A link or button in it (an item in a list, say) has done its job once clicked. Capture, because some stop the
      // click from going on to the row under the portal; closed a tick later, since closing at once would unmount the
      // button before its own click handler runs.
      onClickCapture={(e) => e.target.closest('button, a') && setTimeout(store.close)}
    >
      {cur.content}
    </div>,
    document.body,
  );
}
