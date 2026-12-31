import { forwardRef, useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useImagePaste } from '../lib/imagePaste.js';
import { evalMath } from '../lib/math.js';
import { cx, load, save } from '../lib/util.js';
import { PlaceFields, TaskFields, assigneeBody, descriptionFor, recentWho, touchPlace, useCreateItem, useDestination } from './AddChild.jsx';
import { DiscardBar } from './Unsaved.jsx';
import { useLeaveGuard } from '../lib/unsaved.js';
import { ParentPicker, typeOrder, useParentTypes } from './ParentPicker.jsx';
import { Button, IconButton, TypeIcon, useApp, useLinger } from './ui.jsx';

// One dialog for the whole app: a new work item of any type on the team's backlog, under a parent or on its own.
let asking = null;
const subs = new Set();
const set = (v) => ((asking = v), subs.forEach((f) => f()));
const subscribe = (f) => (subs.add(f), () => subs.delete(f));

/** Opens the new item dialog (once a menu that asked has closed). `parent` ({ id, type, title }) starts it under one. */
export const askNewItem = (opts = {}) => setTimeout(() => set(opts), 0);

// The first type whose children have none of their own: the stories level (User Story, Product Backlog Item).
const storyType = (childTypes, order) => order.find((t) => childTypes[t]?.length && childTypes[t].every((c) => !childTypes[c])) || order[0];

export function NewItemDialog({ iteration }) {
  const opts = useSyncExternalStore(subscribe, () => asking);
  const { readOnly } = useApp();
  const shown = useLinger(opts);
  // Growing out of the quick add, the dimming fades in a little slower than the form grows, so the page doesn't flash.
  const overlay = useRef(null);
  useLayoutEffect(() => {
    if (opts?.from && overlay.current && !matchMedia('(prefers-reduced-motion: reduce)').matches) overlay.current.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 450, easing: 'ease-out' });
  }, [opts]);
  return (
    <Dialog.Root open={!!opts && !readOnly} onOpenChange={(o) => !o && set(null)}>
      <Dialog.Portal>
        <Dialog.Overlay ref={overlay} className="fixed inset-0 z-[75] bg-black/50 backdrop-blur-[2px] data-[state=closed]:animate-fade-out" />
        {shown && <NewItemForm opts={shown} iteration={iteration} onClose={() => set(null)} />}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// Its ref reaches Dialog.Content, so Radix can wait for the closing animation before unmounting it.
const NewItemForm = forwardRef(function NewItemForm({ opts, iteration, onClose }, ref) {
  const { config, team, types, childTypes } = useApp();
  const order = useMemo(() => typeOrder(childTypes), [childTypes]);
  const [picked, setPicked] = useState(() => opts.type || (opts.parent && childTypes?.[opts.parent.type]?.[0]) || load('newItemType', null));
  const type = order.includes(picked) ? picked : storyType(childTypes || {}, order);
  const pick = (t) => {
    setPicked(t);
    save('newItemType', t);
  };
  // What it can go under. A parent picked for another type stays put, ignored, until a type it takes is picked again.
  const parentTypes = useParentTypes(type);
  const [parentPick, setParent] = useState(opts.parent || null);
  const parent = parentPick && parentTypes.includes(parentPick.type) ? parentPick : null;
  // What was typed in the quick add on a row, when it was opened from there (AddChild's expand button).
  const [title, setTitle] = useState(opts.title || '');
  const [description, setDescription] = useState(opts.description || '');
  const [who, setWho] = useState(() => (opts.who === undefined ? recentWho() : opts.who));
  const [estimate, setEstimate] = useState(opts.estimate || '');
  const categories = config.taskCategories || [];
  const [category, setCategory] = useState(opts.category || categories[0] || '');
  const where = useDestination(team, iteration, true, opts.dest);
  const descriptionRef = useRef(null);
  const panel = useRef(null);
  // Its own ref (the box it grows from, and new cards fly from) and Radix's.
  const setPanel = useCallback(
    (el) => {
      panel.current = el;
      if (typeof ref === 'function') ref(el);
      else if (ref) ref.current = el;
    },
    [ref],
  );
  const [uploading, imageProps] = useImagePaste(descriptionRef, setDescription);
  const { label: descLabel, required: needsDescription } = descriptionFor(types, type);
  const create = useCreateItem();
  const ready = title.trim() && (!needsDescription || description.trim()) && !uploading && !create.isPending;
  // Opened from a row's quick add (`opts.from`, its box): grows out of it, so it reads as the same form getting bigger.
  // Scaled, not resized, so nothing reflows on the way; the two have about the same proportions.
  const grow = !!opts.from && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  useLayoutEffect(() => {
    const el = panel.current;
    if (!grow || !el) return;
    const to = el.getBoundingClientRect();
    const f = opts.from;
    el.animate(
      [
        { transformOrigin: 'top left', transform: `translate(${f.left - to.left}px, ${f.top - to.top}px) scale(${f.width / to.width}, ${f.height / to.height})` },
        { transformOrigin: 'top left', transform: 'none' },
      ],
      { duration: 300, easing: 'cubic-bezier(0.2, 0.9, 0.25, 1)' },
    );
  }, []);
  // Esc or a click outside, with something typed: stays open and asks (Cancel doesn't).
  const leave = useLeaveGuard(!!(title.trim() || description.trim()) && !create.isPending, onClose);

  const submit = (e) => {
    e?.preventDefault();
    if (!ready) {
      if (title.trim() && needsDescription && !description.trim()) descriptionRef.current?.focus();
      return;
    }
    const { dest, elsewhere } = where;
    const body = { type, title, description, parentId: parent?.id, team, iteration: dest.path, ...assigneeBody(who), estimate: Math.max(0, evalMath(estimate) || 0), category };
    create.mutate({ body, dest, elsewhere, from: panel.current?.getBoundingClientRect() }, { onSuccess: () => (touchPlace(), onClose()) });
  };

  return (
    <Dialog.Content
      ref={setPanel}
      aria-describedby={undefined}
      // Closes only the dialog: the app's Escape would close the card behind it too.
      onEscapeKeyDown={(e) => (e.stopPropagation(), leave.escape(e))}
      onInteractOutside={leave.hold}
      className={cx('fixed top-[12vh] left-1/2 z-[76] w-[min(620px,calc(100vw-32px))] -translate-x-1/2 rounded-2xl border border-line-strong bg-raised p-6 shadow-2xl max-md:top-4 data-[state=closed]:animate-sink', !grow && 'data-[state=open]:animate-rise')}
    >
      <div className="flex items-center gap-2">
        <Dialog.Title className="font-display text-[22px] font-medium">New work item</Dialog.Title>
        {/* Asks first when something's typed, as Esc does. */}
        <IconButton label="Close" onClick={() => leave.guard()} className="-my-1 -mr-2 ml-auto">
          <X size={16} />
        </IconButton>
      </div>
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
        {/* Reads as the quick add's header does: "Under" the parent. */}
        <ParentPicker
          type={type}
          value={parent}
          onChange={setParent}
          triggerClassName="w-full"
          trigger={
            parent ? (
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="shrink-0 text-ink-3">Under</span>
                <TypeIcon type={parent.type} size={11} className="self-center" />
                <span className="truncate text-ink">{parent.title}</span>
                <span className="shrink-0 font-mono text-[11.5px] text-ink-3">#{parent.id}</span>
              </span>
            ) : (
              <span className="text-ink-3">No parent</span>
            )
          }
        />
        <textarea
          ref={descriptionRef}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          {...imageProps}
          rows={5}
          aria-label={descLabel}
          aria-required={needsDescription}
          placeholder={needsDescription ? `${descLabel} (required)` : `${descLabel} (optional)`}
          className="block max-h-[40vh] min-h-[110px] w-full resize-y rounded-lg border border-line bg-raised px-3 py-2 text-[13.5px] leading-relaxed text-ink outline-none placeholder:text-ink-3 focus:border-accent"
        />
        {type === 'Task' && <TaskFields categories={categories} category={category} setCategory={setCategory} estimate={estimate} setEstimate={setEstimate} />}
        <PlaceFields who={who} setWho={setWho} where={where} />
        {leave.asking ? (
          <DiscardBar className="pt-4" onKeep={leave.keep} onDiscard={leave.discard} />
        ) : (
          <div className="flex items-center gap-2 border-t border-line pt-4">
            <span className="min-w-0 truncate text-[11.5px] text-ink-3">{uploading ? 'Uploading...' : null}</span>
            <Button type="button" variant="ghost" size="sm" className="ml-auto shrink-0" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" className="shrink-0" disabled={!ready}>
              {create.isPending ? 'Creating...' : `Create ${type}`}
            </Button>
          </div>
        )}
      </form>
    </Dialog.Content>
  );
});
