import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useOpenItems, useSetParent } from '../lib/api.js';
import { record } from '../lib/undo.js';
import { Picker } from './Picker.jsx';
import { Truncate, TypeIcon, useApp } from './ui.jsx';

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

/** The Parent field on an item's card: what it's under, and a picker to put it under another item or none. */
export function ParentField({ item }) {
  const { team, readOnly } = useApp();
  const setParent = useSetParent();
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
  const move = (to) => {
    if ((to?.id ?? null) === (parent?.id ?? null)) return;
    const go = (p) => setParent.mutateAsync({ id: item.id, to: p?.id ?? null, team });
    const what = to ? `Moved #${item.id} under #${to.id}` : `Took #${item.id} out from under #${parent.id}`;
    go(to).then(
      () => record(what, { undo: () => go(parent), redo: () => go(to) }, { title: what, description: to ? to.title : parent.title }),
      (e) => toast.error(`Couldn't move #${item.id}`, { description: e.message }),
    );
  };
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
