import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Pencil } from 'lucide-react';
import { useSetText } from '../lib/api.js';
import { useImagePaste } from '../lib/imagePaste.js';
import { losesStyling, toHtml, toMarkdown } from '../lib/markdown.js';
import { record } from '../lib/undo.js';
import { useDraft } from '../lib/unsaved.js';
import { REPRO_STEPS } from '../lib/workitems.js';
import { copyText, cx, sanitize } from '../lib/util.js';
import { Button, IconButton, useApp } from './ui.jsx';

/** A textarea as tall as its text, up to `max` px; past that it scrolls. */
const fit = (el, max = Infinity) => {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight + 2, max)}px`;
};

const TITLE = "font-display text-[28px] font-medium leading-[1.15] tracking-[-0.015em] text-ink [font-variation-settings:'opsz'_72]";

/** The card's title. A pencil on hover edits it in place: Enter or clicking away saves, Esc cancels. */
export function EditableTitle({ item }) {
  const { readOnly } = useApp();
  const setText = useSetText();
  const [draft, setDraft] = useState(null);
  const ref = useRef(null);
  const editing = draft != null;
  useLayoutEffect(() => {
    if (editing) fit(ref.current);
  }, [editing]);
  const save = () => {
    const title = (draft || '').replace(/\s+/g, ' ').trim();
    setDraft(null);
    if (!title || title === item.title) return;
    const from = item.title;
    setText.mutateAsync({ id: item.id, title }).then(
      () =>
        record(
          `Renamed #${item.id}`,
          { undo: () => setText.mutate({ id: item.id, title: from }), redo: () => setText.mutate({ id: item.id, title }) },
          { title: `Renamed #${item.id}`, description: `Was "${from}"` },
        ),
      (e) => toast.error(`Couldn't rename #${item.id}`, { description: e.message }),
    );
  };
  if (draft != null)
    return (
      <textarea
        ref={ref}
        autoFocus
        rows={1}
        maxLength={255}
        value={draft}
        aria-label="Title"
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          setDraft(e.target.value.replace(/\n/g, ' '));
          fit(e.target);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            save();
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            setDraft(null);
          }
        }}
        onBlur={save}
        // Lined up so the text doesn't move when editing starts.
        className={cx('-mx-2 mt-[calc(0.5rem-3px)] -mb-[3px] block w-[calc(100%+1rem)] resize-none overflow-hidden rounded-lg border border-accent-text/50 bg-raised px-[7px] py-[2px] outline-none', TITLE)}
      />
    );
  return (
    <h2 className={cx('group/title mt-2', TITLE)}>
      {item.title}
      {!readOnly && (
        <IconButton
          label="Edit title"
          onClick={() => setDraft(item.title)}
          className="ml-1 inline-flex -translate-y-[3px] align-middle opacity-0 transition-opacity group-hover/title:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <Pencil size={14} />
        </IconButton>
      )}
    </h2>
  );
}

/** The description (or, with `repro`, the repro steps) as the card shows it: HTML cleaned for display, or Markdown rendered. */
export const descriptionHtml = (item, repro = false) => {
  const [text, format] = repro ? [item.reproSteps, item.reproFormat] : [item.description, item.descriptionFormat];
  return sanitize(format === 'markdown' ? toHtml(text) : text, { refs: true });
};

/** The pencil for the Description (or Repro steps) section's header, shown on hover (the section is group/desc). */
export function EditDescriptionButton({ onClick, label = 'Edit description' }) {
  if (useApp().readOnly) return null;
  return (
    <IconButton label={label} onClick={onClick} className="-my-1.5 opacity-0 transition-opacity group-hover/desc:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100">
      <Pencil size={13} />
    </IconButton>
  );
}

/**
 * Edits the description in Markdown, with a preview. An HTML description (most) is edited as Markdown made from it
 * and saved back as HTML, so Azure DevOps keeps its rich text editor; a Markdown one stays Markdown. Saving is
 * refused when someone changed the item since the card loaded, and the draft stays put.
 */
export function DescriptionEditor({ item, repro = false, onDone }) {
  const setText = useSetText();
  // Repro Steps, where the type's form shows that in place of Description (a Bug, usually): the same, in its own field.
  const field = repro ? REPRO_STEPS : undefined;
  const what = repro ? 'repro steps' : 'description';
  const markdown = (repro ? item.reproFormat : item.descriptionFormat) === 'markdown';
  // What it was when editing started: the base for Undo and for the stale check.
  const [base] = useState(() => (repro ? { rev: item.rev, description: item.reproSteps || '', format: item.reproFormat } : { rev: item.rev, description: item.description, format: item.descriptionFormat }));
  const initial = useMemo(() => (markdown ? base.description : toMarkdown(base.description)), [base, markdown]);
  const [draft, setDraft] = useState(initial);
  const [preview, setPreview] = useState(false);
  const ref = useRef(null);
  const max = typeof window === 'undefined' ? 600 : Math.round(window.innerHeight * 0.6);
  useLayoutEffect(() => {
    if (!preview) fit(ref.current, max);
  }, [preview, max]);
  const changed = draft.trim() !== initial.trim();
  useDraft(changed);
  // Pictures on their way up to Azure DevOps; saving waits for them.
  const [uploading, imageProps] = useImagePaste(ref, setDraft, (el) => fit(el, max));
  const save = () => {
    if (uploading) return;
    if (!changed) return onDone();
    const value = markdown ? draft.trim() : draft.trim() ? toHtml(draft.trim()) : '';
    setText.mutateAsync({ id: item.id, description: value, format: base.format, field, rev: base.rev }).then(
      () => {
        onDone();
        record(
          `Edited #${item.id}'s ${what}`,
          {
            undo: () => setText.mutate({ id: item.id, description: base.description, format: base.format, field }),
            redo: () => setText.mutate({ id: item.id, description: value, format: base.format, field }),
          },
          { title: `Saved #${item.id}'s ${what}` },
        );
      },
      (e) =>
        toast.error(`Couldn't save the ${what}`, {
          description: e.message,
          ...(e.status === 409 && { action: { label: 'Copy my text', onClick: () => copyText(draft).catch(() => {}) } }),
        }),
    );
  };
  const onKeyDown = (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      save();
    } else if (e.key === 'Escape') {
      // Esc never closes the card here; with nothing changed it also leaves editing.
      e.stopPropagation();
      if (!changed) onDone();
    }
  };
  const tab = (on, label, onClick) => (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className={cx('-mb-px border-b-2 px-2 pt-1.5 pb-1 text-[12px] font-medium', on ? 'border-accent-text text-ink' : 'border-transparent text-ink-3 hover:text-ink')}
    >
      {label}
    </button>
  );
  return (
    <div onKeyDown={onKeyDown}>
      <div className="overflow-hidden rounded-xl border border-line-strong bg-raised focus-within:border-accent-text/60">
        <div className="flex items-baseline gap-1 border-b border-line px-2">
          {tab(!preview, 'Write', () => setPreview(false))}
          {tab(preview, 'Preview', () => setPreview(true))}
          <span className="ml-auto pr-1 text-[11px] text-ink-3">Markdown</span>
        </div>
        {preview ? (
          draft.trim() ? (
            <div className="rich min-h-[120px] px-3 py-2.5 text-[14px]" dangerouslySetInnerHTML={{ __html: sanitize(toHtml(draft), { refs: true }) }} />
          ) : (
            <p className="min-h-[120px] px-3 py-2.5 text-[14px] text-ink-3 italic">Nothing to preview.</p>
          )
        ) : (
          <textarea
            ref={ref}
            autoFocus
            value={draft}
            aria-label={repro ? 'Repro steps' : 'Description'}
            placeholder={repro ? 'Steps to see it happen, and what was expected' : 'What needs doing, and why'}
            onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
            onChange={(e) => {
              setDraft(e.target.value);
              fit(e.target, max);
            }}
            {...imageProps}
            className="block min-h-[120px] w-full resize-y bg-transparent px-3 py-2.5 text-[13.5px] leading-relaxed text-ink outline-none placeholder:text-ink-3 placeholder:opacity-70"
          />
        )}
      </div>
      <div className="mt-2 flex items-center gap-2">
        <span className={cx('mr-auto text-[11.5px]', !markdown && losesStyling(base.description) ? 'text-warn' : 'text-ink-3')}>
          {uploading ? 'Uploading...' : !markdown && losesStyling(base.description) ? 'Saving drops the colors and fonts set in Azure DevOps' : 'Ctrl+Enter to save'}
        </span>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" disabled={setText.isPending || uploading > 0} onClick={save}>
          Save
        </Button>
      </div>
    </div>
  );
}
