import { forwardRef, useMemo, useState, useSyncExternalStore } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { toast } from 'sonner';
import { useOpenItems, useSetParent, useWorkItem } from '../lib/api.js';
import { record } from '../lib/undo.js';
import { Picker, PickerList } from './Picker.jsx';
import { AppContext, CloseX, ItemLink, Skeleton, Truncate, TypeIcon, useApp, useLinger } from './ui.jsx';
import { cx } from '../lib/util.js';

/** The team's backlog types from the top down (Epic, Feature, User Story, Bug, Task), from what goes under what. */
export function typeOrder(childTypes) {
  if (!childTypes) return [];
  const below = new Set(Object.values(childTypes).flat());
  const out = [];
  let level = Object.keys(childTypes).filter((t) => !below.has(t));
  while (level.length) {
    out.push(...level);
    level = [...new Set(level.flatMap((t) => childTypes[t] || []))].filter((t) => !out.includes(t));
  }
  return out;
}

export const plural = (t) => (/[^aeiou]y$/i.test(t) ? `${t.slice(0, -1)}ies` : `${t}s`);

/** The types an item of `type` can go directly under in the team's backlog, top down. */
export function useParentTypes(type) {
  const { childTypes } = useApp();
  return useMemo(() => typeOrder(childTypes).filter((p) => childTypes?.[p]?.includes(type)), [childTypes, type]);
}

// Every word typed is somewhere in the title, its number or its parents.
const byWords = (value, search, keywords = []) => {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  const text = [value, ...keywords].join(' ').toLowerCase();
  return words.every((w) => text.includes(w.replace(/^#/, ''))) ? 1 : 0;
};

/**
 * Picks what an item of `type` goes under: an open item of a type the team's backlog takes directly above it, or none.
 * value: the parent ({ id, type, title }) or null. exclude: ids it can't go under (itself). lazy: loads the list only
 * when opened. variant and triggerClassName style the trigger, as Picker's do; trigger replaces what it shows.
 */
export function ParentPicker({ type, value, onChange, exclude = [], lazy = false, variant = 'field', triggerClassName, trigger }) {
  const { team } = useApp();
  const parentTypes = useParentTypes(type);
  const [wanted, setWanted] = useState(!lazy);
  const candidates = useOpenItems(team, parentTypes, wanted && parentTypes.length > 0);
  if (!parentTypes.length) return <span className="text-[13px] text-ink-3">None, top level</span>;
  const list = (candidates.data || []).filter((i) => !exclude.includes(i.id));
  // The current parent, even when it isn't in the list (closed, or outside the team's area).
  const shown = value && !list.some((i) => i.id === value.id) ? [value, ...list] : list;
  const groups = [
    { heading: '', items: [{ value: 'none', label: 'No parent', icon: <span className="size-3" /> }] },
    ...parentTypes.map((pt) => ({
      heading: plural(pt),
      items: shown
        .filter((i) => i.type === pt)
        .map((i) => ({
          value: String(i.id),
          label: i.title,
          hint: i.path?.map((a) => a.title).join(' › ') || undefined,
          right: `#${i.id}`,
          keywords: [String(i.id), ...(i.path || []).map((a) => a.title)],
          icon: <TypeIcon type={i.type} size={11} />,
          item: i,
        })),
    })),
  ];
  return (
    <Picker
      value={value ? String(value.id) : 'none'}
      groups={groups}
      onSelect={(v) => onChange(v === 'none' ? null : groups.flatMap((g) => g.items).find((i) => i.value === v)?.item || null)}
      onOpen={() => setWanted(true)}
      placeholder={`Search ${parentTypes.map(plural).join(' and ').toLowerCase()}...`}
      width={variant === 'field' ? 'var(--radix-popover-trigger-width)' : 460}
      filter={byWords}
      footer={candidates.isLoading || (wanted && !candidates.data && !candidates.isError) ? 'Loading...' : candidates.isError ? `Couldn't load them: ${candidates.error.message}` : null}
      variant={variant}
      triggerClassName={triggerClassName}
      trigger={
        trigger ||
        (value ? (
          <span className="flex min-w-0 items-baseline gap-2">
            <TypeIcon type={value.type} size={11} className="self-center" />
            <span className="truncate text-ink">{value.title}</span>
            <span className="shrink-0 font-mono text-[11.5px] text-ink-3">#{value.id}</span>
          </span>
        ) : (
          <span className="text-ink-3">No parent</span>
        ))
      }
    />
  );
}

/** Puts `item` under `to` (or none), from `from`, with Undo. */
export function useMoveUnder() {
  const { team } = useApp();
  const setParent = useSetParent();
  return (item, from, to) => {
    if ((to?.id ?? null) === (from?.id ?? null)) return;
    const go = (p) => setParent.mutateAsync({ id: item.id, to: p?.id ?? null, team });
    const what = to ? `Moved #${item.id} under #${to.id}` : `Took #${item.id} out from under #${from.id}`;
    go(to).then(
      () => record(what, { undo: () => go(from), redo: () => go(to) }, { title: what, description: to ? to.title : from.title }),
      (e) => toast.error(`Couldn't move #${item.id}`, { description: e.message }),
    );
  };
}

/** The Parent field on an item's card: what it's under, and a picker to put it under another item or none. */
export function ParentField({ item }) {
  const { readOnly } = useApp();
  const moveUnder = useMoveUnder();
  const parent = item.ancestors?.at(-1) || null;
  const label = (p) =>
    p ? (
      <span className="flex min-w-0 items-center gap-1.5">
        <TypeIcon type={p.type} size={10} />
        <Truncate>{p.title}</Truncate>
      </span>
    ) : (
      <span className="text-ink-3">None</span>
    );
  if (readOnly) return label(parent);
  const move = (to) => moveUnder(item, parent, to);
  return (
    <ParentPicker
      type={item.type}
      value={parent}
      onChange={move}
      exclude={[item.id, ...(item.children || []).map((c) => c.id)]}
      lazy
      variant="bare"
      triggerClassName="-ml-1.5 max-w-full rounded-md px-1.5 py-0.5 hover:bg-line/70 data-[state=open]:bg-line/70"
      trigger={label(parent)}
    />
  );
}

// "Change parent..." from an item's menu: one dialog for the whole app, with the list open straight away.
let asking = null;
const subs = new Set();
const set = (v) => ((asking = v), subs.forEach((f) => f()));
const subscribe = (f) => (subs.add(f), () => subs.delete(f));

/** Opens Change parent for an item ({ id, type, title }), once the menu that asked has closed. */
export const askParent = (item) => item?.id && setTimeout(() => set(item), 0);

export function ParentDialog() {
  const item = useSyncExternalStore(subscribe, () => asking);
  const shown = useLinger(item);
  return (
    <Dialog.Root open={!!item} onOpenChange={(o) => !o && set(null)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[75] bg-black/50 backdrop-blur-[2px] data-[state=closed]:animate-fade-out" />
        {shown && <ChangeParent key={shown.id} item={shown} onClose={() => set(null)} />}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// Its ref reaches Dialog.Content, so Radix can wait for the closing animation before unmounting it.
const ChangeParent = forwardRef(function ChangeParent({ item, onClose }, ref) {
  const { team, sprintIds } = useApp();
  const parentTypes = useParentTypes(item.type);
  const candidates = useOpenItems(team, parentTypes, parentTypes.length > 0);
  // Where it is now, and its children (which it can't go under), from its card's details.
  const detail = useWorkItem(item.id).data;
  const parent = detail ? detail.ancestors?.at(-1) || null : undefined;
  const grand = detail?.ancestors?.at(-2) || null;
  // Above its parent: shown once in the header, so rows in the same place leave it out.
  const above = detail?.ancestors?.slice(0, -1) || [];
  const aboveKey = above.map((a) => a.id).join('/');
  const moveUnder = useMoveUnder();
  const [highlighted, setHighlighted] = useState('');
  // Opening an item from in here shows its card, which sits under the dialog: close first.
  const app = useApp();
  const scoped = useMemo(() => ({ ...app, openItem: (id) => (onClose(), app.openItem(id)) }), [app, onClose]);
  const groups = useMemo(() => {
    const skip = new Set([item.id, ...(detail?.children || []).map((c) => c.id)]);
    const list = (candidates.data || []).filter((i) => !skip.has(i.id));
    const row = (i) => ({
      value: String(i.id),
      label: i.title,
      hint: (i.path || []).map((a) => a.id).join('/') === aboveKey ? undefined : i.path?.map((a) => a.title).join(' › ') || undefined,
      right: `#${i.id}`,
      keywords: [String(i.id), ...(i.path || []).map((a) => a.title)],
      icon: <TypeIcon type={i.type} size={11} />,
      item: i,
    });
    // The usual fixes first: under the current parent's parent (a story under the wrong feature of the same epic), or
    // in the sprint you're looking at (a task under the wrong story). Both before either.
    const sibling = (i) => !!grand && i.path?.at(-1)?.id === grand.id;
    const inSprint = (i) => !!sprintIds?.has(i.id);
    const rank = (i) => (sibling(i) && inSprint(i) ? 0 : sibling(i) ? 1 : 2);
    const suggested = list
      .filter((i) => i.id !== parent?.id && (sibling(i) || inSprint(i)))
      .sort((a, b) => rank(a) - rank(b))
      .slice(0, 8);
    const picked = new Set(suggested.map((i) => i.id));
    return [
      { heading: 'Suggested', items: suggested.map(row) },
      ...parentTypes.map((pt) => ({ heading: plural(pt), items: list.filter((i) => i.type === pt && !picked.has(i.id)).map(row) })),
      ...(parent ? [{ heading: '', items: [{ value: 'none', label: 'No parent', icon: <span className="size-[19px]" /> }] }] : []),
    ];
  }, [candidates.data, detail, parent, grand, aboveKey, parentTypes, sprintIds, item.id]);
  const pick = (v) => {
    if (parent === undefined) return;
    moveUnder(item, parent, v === 'none' ? null : groups.flatMap((g) => g.items).find((i) => i.value === v)?.item || null);
    onClose();
  };
  return (
    <Dialog.Content
      ref={ref}
      aria-describedby={undefined}
      // Closes only the dialog: the app's Escape would close the card behind it too.
      onEscapeKeyDown={(e) => e.stopPropagation()}
      className="fixed top-[12vh] left-1/2 z-[76] w-[min(560px,calc(100vw-32px))] -translate-x-1/2 overflow-hidden rounded-2xl border border-line-strong bg-raised shadow-2xl data-[state=open]:animate-rise max-md:top-4 data-[state=closed]:animate-sink"
    >
      <AppContext.Provider value={scoped}>
      <div className="px-5 pt-4 pb-4">
        <div className="flex items-center gap-3">
          <Dialog.Title className="font-display text-[20px] font-medium">Change parent</Dialog.Title>
          <CloseX onClick={onClose} className="-mr-1.5 ml-auto" />
        </div>
        {/* Where it is now, drawn as the tree draws it: the parent, with the item under it. */}
        <div className="mt-2 mb-1.5 text-[10.5px] font-semibold tracking-[0.12em] text-ink-3 uppercase">Now</div>
        <div className="rounded-xl border border-line bg-sunken/50 px-3.5 py-2.5 text-[13px]">
          {above.length > 0 && <Truncate className="mb-1 block text-[11.5px] text-ink-3">{above.map((a) => a.title).join(' › ')}</Truncate>}
          {parent ? (
            <div className="flex min-w-0 items-baseline gap-3">
              <ItemLink item={parent} className="min-w-0 text-ink-2" />
              <span className="ml-auto shrink-0 font-mono text-[11.5px] text-ink-3">#{parent.id}</span>
            </div>
          ) : parent === null ? (
            <div className="text-ink-3">No parent</div>
          ) : (
            <Skeleton className="my-0.5 h-4 w-48" />
          )}
          <div className={cx('flex min-w-0 items-baseline gap-1.5', parent !== null && 'mt-1 pl-[9px]')}>
            {parent !== null && <span className="h-[11px] w-2.5 shrink-0 self-start rounded-bl-[5px] border-b border-l border-line-strong" />}
            <ItemLink item={detail || item} className="min-w-0 font-medium text-ink" />
            <span className="ml-auto shrink-0 pl-1.5 font-mono text-[11.5px] text-ink-3">#{item.id}</span>
          </div>
        </div>
      </div>
      <div className="border-t border-line">
        <PickerList
          value={parent ? String(parent.id) : null}
          groups={groups}
          onSelect={pick}
          placeholder={`Move it under... (search ${parentTypes.map(plural).join(' and ').toLowerCase()})`}
          filter={byWords}
          highlighted={highlighted}
          onHighlight={setHighlighted}
          maxHeight="min(440px, 60vh)"
          footer={candidates.isLoading ? 'Loading...' : candidates.isError ? `Couldn't load them: ${candidates.error.message}` : null}
        />
      </div>
      </AppContext.Provider>
    </Dialog.Content>
  );
});
