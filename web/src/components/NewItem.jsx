import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { CornerLeftUp } from 'lucide-react';
import { useOpenItems } from '../lib/api.js';
import { useImagePaste } from '../lib/imagePaste.js';
import { evalMath } from '../lib/math.js';
import { cx, load, save } from '../lib/util.js';
import { PlaceFields, TaskFields, descriptionFor, useCreateItem, useDestination } from './AddChild.jsx';
import { Picker } from './Picker.jsx';
import { Button, TypeIcon, useApp } from './ui.jsx';

// One dialog for the whole app: a new work item of any type on the team's backlog, under a parent or on its own.
let asking = null;
const subs = new Set();
const set = (v) => ((asking = v), subs.forEach((f) => f()));
const subscribe = (f) => (subs.add(f), () => subs.delete(f));

/** Opens the new item dialog (once a menu that asked has closed). `parent` ({ id, type, title }) starts it under one. */
export const askNewItem = (opts = {}) => setTimeout(() => set(opts), 0);

/** The team's backlog types from the top down (Epic, Feature, User Story, Bug, Task), from what goes under what. */
function typeOrder(childTypes) {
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

// The first type whose children have none of their own: the stories level (User Story, Product Backlog Item).
const storyType = (childTypes, order) => order.find((t) => childTypes[t]?.length && childTypes[t].every((c) => !childTypes[c])) || order[0];

const plural = (t) => (/[^aeiou]y$/i.test(t) ? `${t.slice(0, -1)}ies` : `${t}s`);

// Every word typed is somewhere in the title, its number or its parents.
const byWords = (value, search, keywords = []) => {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  const text = [value, ...keywords].join(' ').toLowerCase();
  return words.every((w) => text.includes(w.replace(/^#/, ''))) ? 1 : 0;
};

export function NewItemDialog({ iteration }) {
  const opts = useSyncExternalStore(subscribe, () => asking);
  const { readOnly } = useApp();
  return (
    <Dialog.Root open={!!opts && !readOnly} onOpenChange={(o) => !o && set(null)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[75] bg-black/50 backdrop-blur-[2px]" />
        {opts && <NewItemForm opts={opts} iteration={iteration} onClose={() => set(null)} />}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function NewItemForm({ opts, iteration, onClose }) {
  const { config, team, types, childTypes } = useApp();
  const order = useMemo(() => typeOrder(childTypes), [childTypes]);
  const [picked, setPicked] = useState(() => opts.type || (opts.parent && childTypes?.[opts.parent.type]?.[0]) || load('newItemType', null));
  const type = order.includes(picked) ? picked : storyType(childTypes || {}, order);
  const pick = (t) => {
    setPicked(t);
    save('newItemType', t);
  };
  // What it can go under. A parent picked for another type stays put, ignored, until a type it takes is picked again.
  const parentTypes = useMemo(() => order.filter((p) => childTypes?.[p]?.includes(type)), [order, childTypes, type]);
  const [parentPick, setParent] = useState(opts.parent || null);
  const parent = parentPick && parentTypes.includes(parentPick.type) ? parentPick : null;
  const candidates = useOpenItems(team, parentTypes, parentTypes.length > 0);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [mine, setMine] = useState(true);
  const [estimate, setEstimate] = useState('');
  const categories = config.taskCategories || [];
  const [category, setCategory] = useState(categories[0] || '');
  const where = useDestination(team, iteration, true);
  const descriptionRef = useRef(null);
  const panel = useRef(null);
  const [uploading, imageProps] = useImagePaste(descriptionRef, setDescription);
  const { label: descLabel, required: needsDescription } = descriptionFor(types, type);
  const create = useCreateItem();
  const ready = title.trim() && (!needsDescription || description.trim()) && !uploading && !create.isPending;

  const list = candidates.data || [];
  // The parent it started under, even when it isn't in the list (closed, or outside the team's area).
  const shown = parentPick && !list.some((i) => i.id === parentPick.id) ? [parentPick, ...list] : list;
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

  const submit = (e) => {
    e?.preventDefault();
    if (!ready) {
      if (title.trim() && needsDescription && !description.trim()) descriptionRef.current?.focus();
      return;
    }
    const { dest, elsewhere } = where;
    const body = { type, title, description, parentId: parent?.id, team, iteration: dest.path, assignToMe: mine, estimate: Math.max(0, evalMath(estimate) || 0), category };
    create.mutate({ body, dest, elsewhere, from: panel.current?.getBoundingClientRect() }, { onSuccess: onClose });
  };

  return (
    <Dialog.Content
      ref={panel}
      aria-describedby={undefined}
      // Closes only the dialog: the app's Escape would close the card behind it too.
      onEscapeKeyDown={(e) => e.stopPropagation()}
      className="fixed top-[12vh] left-1/2 z-[76] w-[min(620px,calc(100vw-32px))] -translate-x-1/2 rounded-2xl border border-line-strong bg-raised p-6 shadow-2xl data-[state=open]:animate-rise max-md:top-4"
    >
      <Dialog.Title className="font-display text-[22px] font-medium">New work item</Dialog.Title>
      <form onSubmit={submit} onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && submit(e)} className="mt-4 space-y-3.5">
        <div role="radiogroup" aria-label="Type" className="flex gap-1 rounded-lg bg-sunken p-1">
          {order.map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={type === k}
              onClick={() => pick(k)}
              className={cx('flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md py-1.5 text-[12.5px]', type === k ? 'bg-raised text-ink shadow-sm' : 'text-ink-3 hover:text-ink')}
            >
              <TypeIcon type={k} size={10} />
              <span className="truncate">{k}</span>
            </button>
          ))}
        </div>
        <input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={`${type} title`}
          aria-label="Title"
          maxLength={255}
          className="h-12 w-full rounded-lg border border-line bg-raised px-3 font-display text-[20px] text-ink outline-none placeholder:text-ink-3 placeholder:opacity-70 focus:border-accent"
        />
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex w-16 shrink-0 items-center gap-1.5 text-[12.5px] text-ink-3">
            <CornerLeftUp size={13} /> Parent
          </span>
          {parentTypes.length ? (
            <Picker
              value={parent ? String(parent.id) : 'none'}
              groups={groups}
              onSelect={(v) => setParent(v === 'none' ? null : groups.flatMap((g) => g.items).find((i) => i.value === v)?.item || null)}
              placeholder={`Search ${parentTypes.map(plural).join(' and ').toLowerCase()}...`}
              width="var(--radix-popover-trigger-width)"
              filter={byWords}
              footer={candidates.isLoading ? 'Loading...' : candidates.isError ? `Couldn't load them: ${candidates.error.message}` : null}
              triggerClassName="min-w-0 flex-1"
              trigger={
                parent ? (
                  <span className="flex min-w-0 items-baseline gap-2">
                    <TypeIcon type={parent.type} size={11} className="self-center" />
                    <span className="truncate text-ink">{parent.title}</span>
                    <span className="shrink-0 font-mono text-[11.5px] text-ink-3">#{parent.id}</span>
                  </span>
                ) : (
                  <span className="text-ink-3">No parent</span>
                )
              }
            />
          ) : (
            <span className="text-[13px] text-ink-3">None, top level</span>
          )}
        </div>
        <textarea
          ref={descriptionRef}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          {...imageProps}
          rows={5}
          aria-label={descLabel}
          aria-required={needsDescription}
          placeholder={needsDescription ? `${descLabel} (your process requires it)` : `${descLabel} (optional)`}
          className="block max-h-[40vh] min-h-[110px] w-full resize-y rounded-lg border border-line bg-raised px-3 py-2 text-[13.5px] leading-relaxed text-ink outline-none placeholder:text-ink-3 focus:border-accent"
        />
        {type === 'Task' && <TaskFields categories={categories} category={category} setCategory={setCategory} estimate={estimate} setEstimate={setEstimate} />}
        <PlaceFields mine={mine} setMine={setMine} where={where} />
        <div className="flex items-center gap-2 border-t border-line pt-4">
          <span className="min-w-0 truncate text-[11.5px] text-ink-3">{uploading ? 'Uploading...' : `Goes into ${where.dest.name}`}</span>
          <Button type="button" variant="ghost" size="sm" className="ml-auto shrink-0" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" size="sm" className="shrink-0" disabled={!ready}>
            {create.isPending ? 'Creating...' : `Create ${type}`}
          </Button>
        </div>
      </form>
    </Dialog.Content>
  );
}
