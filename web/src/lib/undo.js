import { toast } from 'sonner';

// Undo history for this page load: Ctrl+Z undoes the newest action from any screen, Ctrl+Shift+Z or Ctrl+Y
// redoes it, and each undo or redo says what changed in a toast that offers the opposite.

const LIMIT = 50;
const SHOW_MS = 8000;
const done = [];
const undone = [];

/**
 * Records an action as undoable and returns its entry. `label` names the action ("Unpinned #123").
 * With `notice`, also shows a toast for it ({ title?, description? }) whose Undo button undoes this entry.
 */
export function record(label, { undo, redo }, notice) {
  const entry = { label, undo, redo };
  done.push(entry);
  if (done.length > LIMIT) done.shift();
  undone.length = 0;
  if (notice) {
    const { title, ...rest } = notice;
    entry.toastId = toast.success(title ?? label, { ...rest, action: { label: 'Undo', onClick: inPlace(() => undoAction(entry)) } });
  }
  return entry;
}

const move = (from, to, entry) => {
  const i = from.lastIndexOf(entry);
  if (i < 0) return false;
  from.splice(i, 1);
  to.push(entry);
  return true;
};

/**
 * A toast's Undo or Redo button turns that same toast into the next one ("Undone: ...", with Redo) rather than closing
 * it and adding another. New toasts would push older ones past the stack's limit, hiding them while you're still
 * clicking through, and shift the stack under the pointer.
 */
const inPlace = (fn) => (e) => {
  e.preventDefault();
  fn();
};

/** Takes back an entry whose action failed, so Ctrl+Z skips it, and closes its toast. */
export function forget(entry) {
  for (const list of [done, undone]) {
    const i = list.lastIndexOf(entry);
    if (i >= 0) list.splice(i, 1);
  }
  if (entry.toastId != null) toast.dismiss(entry.toastId);
}

/** Undoes `entry`, or the newest action when none is given. */
export function undoAction(entry = done.at(-1)) {
  if (!entry) return void toast('Nothing to undo', { duration: 2000 });
  if (!move(done, undone, entry)) return;
  entry.undo();
  // The entry's toast, if it's still up, becomes this one.
  entry.toastId = toast(`Undone: ${entry.label}`, {
    id: entry.toastId ?? undefined,
    // Updating merges into the old toast: drop its success icon and description, which were about the action.
    type: 'default',
    description: undefined,
    duration: SHOW_MS,
    action: entry.redo ? { label: 'Redo', onClick: inPlace(() => redoAction(entry)) } : undefined,
  });
  if (!entry.redo) undone.pop();
}

/** Redoes `entry`, or the newest undone action when none is given. */
export function redoAction(entry = undone.at(-1)) {
  if (!entry) return void toast('Nothing to redo', { duration: 2000 });
  if (!move(undone, done, entry)) return;
  entry.redo();
  entry.toastId = toast(`Redone: ${entry.label}`, { id: entry.toastId ?? undefined, type: 'default', description: undefined, duration: SHOW_MS, action: { label: 'Undo', onClick: inPlace(() => undoAction(entry)) } });
}
