import { forwardRef, useState, useSyncExternalStore } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { saveTags, useProjectTags } from '../lib/api.js';
import { Button, TypeIcon, useLinger, CloseX } from './ui.jsx';

// One dialog for the whole app, opened from an item's menu (tags change rarely, so they have no button of their own).
let asking = null;
const subs = new Set();
const set = (v) => ((asking = v), subs.forEach((f) => f()));
const subscribe = (f) => (subs.add(f), () => subs.delete(f));

/** Opens the tag editor for an item, once the menu that asked has closed. */
export const askTags = (item) => item?.id && setTimeout(() => set(item), 0);
export const tagsAsking = () => !!asking;

const same = (a, b) => a.toLowerCase() === b.toLowerCase();

export function TagsDialog() {
  const item = useSyncExternalStore(subscribe, () => asking);
  const shown = useLinger(item);
  return (
    <Dialog.Root open={!!item} onOpenChange={(o) => !o && set(null)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[75] bg-black/50 backdrop-blur-[2px] data-[state=closed]:animate-fade-out" />
        {shown && <TagsEditor key={shown.id} item={shown} onClose={() => set(null)} />}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// Its ref reaches Dialog.Content, so Radix can wait for the closing animation before unmounting it.
const TagsEditor = forwardRef(function TagsEditor({ item, onClose }, ref) {
  const qc = useQueryClient();
  const [tags, setTags] = useState(item.tags || []);
  const [text, setText] = useState('');
  const known = useProjectTags(true).data || [];
  const typed = text.trim();
  // The project's tags that match what's typed (all of them while nothing is), minus the ones on the item.
  const suggest = known.filter((k) => !tags.some((t) => same(t, k)) && (!typed || k.toLowerCase().includes(typed.toLowerCase()))).slice(0, 8);
  const add = (t) => {
    const name = known.find((k) => same(k, t)) || t.replace(/;/g, ' ').trim();
    if (name && !tags.some((x) => same(x, name))) setTags([...tags, name]);
    setText('');
  };
  const done = () => {
    // A tag still in the box counts, as if Enter had added it.
    const named = typed ? known.find((k) => same(k, typed)) || typed.replace(/;/g, ' ').trim() : null;
    const final = named && !tags.some((x) => same(x, named)) ? [...tags, named] : tags;
    const was = item.tags || [];
    onClose();
    if (final.length !== was.length || final.some((t, i) => t !== was[i])) saveTags(qc, item, final);
  };
  return (
    <Dialog.Content
      ref={ref}
      aria-describedby={undefined}
      // Closes only the dialog: the app's Escape would close the card behind it too.
      onEscapeKeyDown={(e) => e.stopPropagation()}
      className="fixed top-1/2 left-1/2 z-[76] w-[min(440px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-line-strong bg-raised p-6 shadow-2xl data-[state=open]:animate-rise data-[state=closed]:animate-sink"
    >
      <Dialog.Title className="font-display text-[22px] font-medium">Tags</Dialog.Title>
      <div className="mt-1 flex min-w-0 items-baseline gap-1.5 text-[13px] text-ink-2">
        <span className="flex h-[1lh] shrink-0 items-center self-start">
          <TypeIcon type={item.type} size={11} />
        </span>
        <span className="shrink-0 font-mono text-[12px] text-ink-3">#{item.id}</span>
        <span className="min-w-0 truncate">{item.title}</span>
      </div>
      <div className="mt-4 flex min-h-9 flex-wrap items-center gap-1.5 rounded-lg border border-line-strong bg-panel px-2 py-1.5 focus-within:border-accent-text">
        {tags.map((t) => (
          <span key={t} className="inline-flex h-6 items-center gap-1 rounded-md bg-sunken pr-0.5 pl-2 text-[12px] text-ink">
            {t}
            <button type="button" aria-label={`Remove ${t}`} onClick={() => setTags(tags.filter((x) => x !== t))} className="rounded p-0.5 text-ink-3 hover:text-ink">
              <X size={11} />
            </button>
          </span>
        ))}
        <input
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              typed ? add(typed) : done();
            } else if (e.key === 'Backspace' && !text && tags.length) setTags(tags.slice(0, -1));
          }}
          placeholder={tags.length ? 'Add a tag' : 'Add a tag, e.g. Monday'}
          aria-label="Add a tag"
          className="h-6 min-w-[120px] flex-1 bg-transparent px-1 text-[13px] text-ink outline-none placeholder:text-ink-3"
        />
      </div>
      {suggest.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {suggest.map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => add(k)}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-dashed border-line-strong px-2 text-[12px] text-ink-2 hover:border-ink-3 hover:text-ink"
            >
              <Plus size={11} /> {k}
            </button>
          ))}
        </div>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" onClick={done}>
          Save
        </Button>
      </div>
      {/* Last, so opening focuses the dialog's own first control rather than this. */}
      <CloseX onClick={onClose} className="absolute top-6 right-4" />
    </Dialog.Content>
  );
});
