// Drafts typed but not saved. Each editor registers while it has one (useDraft):
// - closing or reloading the tab with any draft asks first (the browser's own prompt);
// - the item panel asks before it closes or shows another item while one of its editors has one (leavePanel);
// - a dialog or popup asks in its own footer before Esc or a click outside closes it (useLeaveGuard).
import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';

const drafts = new Map();

/** Two Escapes this close together, while the question shows, discard. One alone does nothing, so a stray key can't. */
const DOUBLE_ESC_MS = 500;
export function useDoubleEscape(onDouble) {
  const last = useRef(0);
  return () => {
    const now = Date.now();
    if (now - last.current < DOUBLE_ESC_MS) {
      last.current = 0;
      onDouble();
    } else last.current = now;
  };
}
let asking = null;
const subs = new Set();
const emit = () => subs.forEach((f) => f());

window.addEventListener('beforeunload', (e) => {
  if (!drafts.size) return;
  e.preventDefault();
  e.returnValue = '';
});

/** Set around the item panel's contents: drafts in there hold the panel open. */
export const InPanel = createContext(false);

/** Registers a draft while `dirty`. */
export function useDraft(dirty) {
  const panel = useContext(InPanel);
  useEffect(() => {
    if (!dirty) return;
    const token = {};
    drafts.set(token, { panel });
    return () => drafts.delete(token);
  }, [dirty, panel]);
}

/** Closes the item panel or shows another item in it (`go`): at once, or once a draft in it is discarded. */
export function leavePanel(go) {
  if (![...drafts.values()].some((d) => d.panel)) return go();
  asking?.resolve(false);
  asking = { resolve: (discard) => discard && go() };
  emit();
}

/** The panel's question, for UnsavedPrompt: open while asking. */
export const usePanelAsking = () =>
  useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => !!asking,
  );

export function answerPanel(discard) {
  const a = asking;
  asking = null;
  emit();
  a?.resolve(discard);
}

/**
 * For a dialog or popup with a form: `guard(then)` runs `then` (default: `close`) at once when nothing's typed, else
 * asks first in the form's footer (`asking`, with `keep` and `discard`). `hold` goes on onInteractOutside and `escape`
 * on onEscapeKeyDown, to stay open and ask; while it asks, a double Escape discards.
 */
export function useLeaveGuard(dirty, close) {
  const [then, setThen] = useState(null);
  useDraft(dirty);
  const guard = useCallback((next = close) => (dirty ? setThen(() => next) : next()), [dirty, close]);
  const discard = () => {
    setThen(null);
    then?.();
  };
  const twice = useDoubleEscape(discard);
  return {
    asking: !!then,
    guard,
    hold: (e) => {
      if (!dirty) return;
      e.preventDefault();
      setThen(() => close);
    },
    escape: (e) => {
      if (!dirty) return;
      e.preventDefault();
      if (then) twice();
      else setThen(() => close);
    },
    keep: () => setThen(null),
    discard,
  };
}
