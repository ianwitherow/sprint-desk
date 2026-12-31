import { forwardRef, useState, useSyncExternalStore } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { CornerLeftUp } from 'lucide-react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { api, useWorkItem } from '../lib/api.js';
import { record } from '../lib/undo.js';
import { ParentPicker, plural, useParentTypes } from './ParentPicker.jsx';
import { Button, Skeleton, TypeIcon, useApp, useLinger, CloseX } from './ui.jsx';

// Types that trade places: a Bug that turns out to be a task, and back.
const SWAPS = { Bug: 'Task', Task: 'Bug' };

/** The type `item` can change into, or null: Bug and Task trade places when the process has both. */
export const swapType = (types, item) => {
  const to = SWAPS[item?.type];
  return to && types?.[to] ? to : null;
};

const a = (word) => `${/^[aeio]/i.test(word) ? 'an' : 'a'} ${word}`; // a User Story, an Epic

// One dialog for the whole app, opened from an item's menu.
let asking = null;
const subs = new Set();
const set = (v) => ((asking = v), subs.forEach((f) => f()));
const subscribe = (f) => (subs.add(f), () => subs.delete(f));

/** Asks where `item` goes as its other type, then changes it (once the menu that asked has closed). */
export const askChangeType = (item) => setTimeout(() => set(item), 0);

export const refreshWork = (qc) => {
  for (const key of ['sprint', 'items', 'carryover', 'workitem', 'find']) qc.invalidateQueries({ queryKey: [key] });
};

export function ChangeTypeDialog() {
  const item = useSyncExternalStore(subscribe, () => asking);
  const { readOnly } = useApp();
  const shown = useLinger(item);
  return (
    <Dialog.Root open={!!item && !readOnly} onOpenChange={(o) => !o && set(null)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[75] bg-black/50 backdrop-blur-[2px] data-[state=closed]:animate-fade-out" />
        {shown && <ChangeTypeForm item={shown} onClose={() => set(null)} />}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// Its ref reaches Dialog.Content, so Radix can wait for the closing animation before unmounting it.
const ChangeTypeForm = forwardRef(function ChangeTypeForm({ item, onClose }, ref) {
  const { team, childTypes } = useApp();
  const qc = useQueryClient();
  const to = SWAPS[item.type];
  const detail = useWorkItem(item.id).data;
  const parentTypes = useParentTypes(to);
  const ancestors = detail?.ancestors || [];
  const parent = ancestors.at(-1) || null;
  const fits = (p) => !!p && parentTypes.includes(p.type);
  // Its parent when that takes the new type, else the one above (a Task's Feature, for a Bug), else none.
  const suggested = fits(parent) ? parent : fits(ancestors.at(-2)) ? ancestors.at(-2) : null;
  const [pick, setPick] = useState(undefined);
  const chosen = pick === undefined ? suggested : pick;
  const kids = detail?.children || [];
  const stuck = kids.filter((c) => !(childTypes?.[to] || []).includes(c.type));
  const [busy, setBusy] = useState(false);
  const ready = !!detail && !stuck.length && !busy;

  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    const moving = (chosen?.id ?? null) !== (parent?.id ?? null);
    const run = (body) =>
      api(`/api/workitem/${item.id}/type`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, team }) }).finally(() => refreshWork(qc));
    const there = { type: to, ...(moving ? { parent: chosen?.id ?? null } : {}) };
    const back = { type: item.type, state: detail.state, ...(moving ? { parent: parent?.id ?? null } : {}) };
    const fail = (verb) => (e) => toast.error(`Couldn't change #${item.id} ${verb}`, { description: e.message });
    try {
      const r = await run(there);
      onClose();
      record(
        `Changed #${item.id} to ${a(to)}`,
        { undo: () => run(back).catch(fail(`back to ${a(item.type)}`)), redo: () => run(there).catch(fail(`to ${a(to)}`)) },
        { title: `#${item.id} is now ${a(to)}`, description: [r.state, moving && (chosen ? `under #${chosen.id}` : 'no parent')].filter(Boolean).join(' · ') },
      );
    } catch (e) {
      setBusy(false);
      fail(`to ${a(to)}`)(e);
    }
  };

  return (
    <Dialog.Content
      ref={ref}
      aria-describedby={undefined}
      // Closes only the dialog: the app's Escape would close the card behind it too.
      onEscapeKeyDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && submit()}
      className="fixed top-[16vh] left-1/2 z-[76] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 rounded-2xl border border-line-strong bg-raised p-6 shadow-2xl data-[state=open]:animate-rise max-md:top-4 data-[state=closed]:animate-sink"
    >
      <Dialog.Title className="font-display text-[22px] font-medium">
        Change #{item.id} to {a(to)}
      </Dialog.Title>
      <p className="mt-2 flex min-w-0 items-baseline gap-1.5 text-[13.5px] text-ink-2">
        <span className="flex h-[1lh] shrink-0 items-center self-start">
          <TypeIcon type={item.type} size={11} />
        </span>
        <span className="min-w-0 truncate">{item.title}</span>
      </p>
      <div className="mt-4 flex min-w-0 items-center gap-3">
        <span className="flex w-16 shrink-0 items-center gap-1.5 text-[12.5px] text-ink-3">
          <CornerLeftUp size={13} /> Parent
        </span>
        {detail ? (
          <ParentPicker type={to} value={chosen} onChange={setPick} exclude={[item.id, ...kids.map((c) => c.id)]} triggerClassName="min-w-0 flex-1" />
        ) : (
          <Skeleton className="h-9 flex-1" />
        )}
      </div>
      {parent && !fits(parent) && (
        <p className="mt-2 text-[12.5px] text-ink-3">
          {a(parent.type)[0].toUpperCase() + a(parent.type).slice(1)} can't have {plural(to)} under it.
        </p>
      )}
      {stuck.length > 0 && (
        <p className="mt-2 text-[12.5px] text-danger">
          {plural(to)} can't have items under them. Move {stuck.length === 1 ? `#${stuck[0].id}` : `its ${stuck.length} children`} first.
        </p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" size="sm" disabled={!ready} onClick={submit}>
          {busy ? 'Changing...' : `Change to ${to}`}
        </Button>
      </div>
      {/* Last, so opening focuses the dialog's own first control rather than this. */}
      <CloseX onClick={onClose} className="absolute top-6 right-4" />
    </Dialog.Content>
  );
});
