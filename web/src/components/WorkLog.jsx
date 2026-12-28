import { useEffect, useRef, useState } from 'react';
import { AlarmClock, Check, ChevronRight, Copy, GitBranch, Lock, NotebookPen, Pencil, Plus, RotateCcw, Sparkles, StickyNote, X } from 'lucide-react';
import { toast } from 'sonner';
import { useItemWork, useWorklog, useWorklogActions } from '../lib/api.js';
import { record } from '../lib/undo.js';
import { branchName, cx, dayLabel, load, save } from '../lib/util.js';
import { Button, IconButton, SectionLabel, Tip, useApp, useCollapsed } from './ui.jsx';
import { MenuItem, MenuPopover } from './IterationMenu.jsx';
import { DateField, TimeField } from './DateTime.jsx';

// An item's saved branches, work log and notes (lib/worklog.js), on its card. Claude keeps the branches and log through
// the MCP; you can add, fix and remove anything here.

const SHOWN = 3;
const clock = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const pad = (n) => String(n).padStart(2, '0');
const localDate = (iso) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const localTime = (iso) => {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const toIso = (date, time) => new Date(`${date}T${time || '00:00'}`).toISOString();

/** "9:10 AM - 12:45 PM", one time when they match, the days too when it crosses midnight. */
export function timeRange(e) {
  if (localDate(e.start) !== localDate(e.end)) return `${dayLabel(e.start)} ${clock(e.start)} - ${dayLabel(e.end)} ${clock(e.end)}`;
  return clock(e.start) === clock(e.end) ? clock(e.start) : `${clock(e.start)} - ${clock(e.end)}`;
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success('Copied branch name', { description: text });
  } catch {
    toast.error('Clipboard unavailable');
  }
}

/** Escape cancels the form without closing the card. */
const escape = (cancel) => (e) => {
  if (e.key !== 'Escape') return;
  e.stopPropagation();
  cancel();
};

const field = 'h-8 rounded-lg border border-line-strong bg-panel px-2 text-[12.5px] text-ink outline-none placeholder:text-ink-3 focus:border-accent-text';

function BranchForm({ initial, suggested, onSave, onCancel }) {
  const [label, setLabel] = useState(initial?.label || '');
  const [name, setName] = useState(initial?.name ?? suggested ?? '');
  const nameRef = useRef(null);
  useEffect(() => nameRef.current?.select(), []);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) onSave({ label: label.trim(), name: name.trim() });
      }}
      onKeyDown={escape(onCancel)}
      className="flex flex-wrap items-center gap-2 py-1"
    >
      <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Label" aria-label="Label, e.g. Backend" maxLength={40} className={cx(field, 'w-28')} />
      <input ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} placeholder="Branch name" aria-label="Branch name" className={cx(field, 'min-w-[220px] flex-1 font-mono')} />
      <Button size="sm" variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
      <Button size="sm" variant="primary" type="submit" disabled={!name.trim()}>
        Save
      </Button>
    </form>
  );
}

function Branches({ item, branches, adding, onAdding }) {
  const { config } = useApp();
  const actions = useWorklogActions();
  const [editing, setEditing] = useState(null);
  const [shut, toggle] = useCollapsed('branches');
  const folded = shut && !adding && editing === null;
  const labelled = branches.some((b) => b.label);
  const commit = (next, label) => {
    const prev = branches.map(({ label, name }) => ({ label, name }));
    actions.setBranches(item, next).then(
      () => record(label, { undo: () => actions.setBranches(item, prev), redo: () => actions.setBranches(item, next) }),
      () => {},
    );
  };
  const plain = branches.map(({ label, name }) => ({ label, name }));
  const saveAt = (i) => (b) => {
    setEditing(null);
    onAdding(false);
    const next = i == null ? [...plain, b] : plain.map((x, j) => (j === i ? b : x));
    commit(next, `Saved branch ${b.name}`);
  };
  const remove = (i) => commit(plain.filter((_, j) => j !== i), `Removed branch ${branches[i].name}`);

  if (!branches.length && !adding) return null;
  return (
    <section className="mt-6">
      <SectionLabel
        className={folded ? '' : 'mb-2'}
        collapsed={folded}
        onToggle={toggle}
        right={
          !adding && (
            <button type="button" onClick={() => (setEditing(null), onAdding(true))} className="inline-flex items-center gap-1 text-[12px] font-medium text-ink-3 hover:text-ink">
              <Plus size={13} /> Add
            </button>
          )
        }
      >
        <GitBranch size={12} /> Branches
        {folded && <span className="rounded-full bg-sunken px-1.5 py-px font-mono text-[10.5px] tracking-normal text-ink-2">{branches.length}</span>}
      </SectionLabel>
      {!folded && (
      <ul>
        {branches.map((b, i) =>
          editing === i ? (
            <li key={i}>
              <BranchForm initial={b} onSave={saveAt(i)} onCancel={() => setEditing(null)} />
            </li>
          ) : (
            <li key={i} className="group/branch -mx-2 flex items-baseline gap-3 rounded-lg px-2 py-1 hover:bg-hover">
              {labelled && <span className="w-20 shrink-0 truncate text-[12px] font-medium text-ink-2">{b.label}</span>}
              <Tip content={`Copy · ${b.created ? 'created' : 'saved'} ${b.by === 'claude' ? 'by Claude ' : ''}${dayLabel(b.at).replace(/^(Today|Yesterday)$/, (d) => d.toLowerCase())}`}>
                <button type="button" onClick={() => copy(b.name)} className="min-w-0 truncate text-left font-mono text-[12.5px] text-ink hover:underline">
                  {b.name}
                </button>
              </Tip>
              <span className="ml-auto flex shrink-0 self-center opacity-0 transition-opacity group-hover/branch:opacity-100 focus-within:opacity-100">
                <IconButton label="Copy" onClick={() => copy(b.name)} className="size-7">
                  <Copy size={13} />
                </IconButton>
                <IconButton label="Edit" onClick={() => (onAdding(false), setEditing(i))} className="size-7">
                  <Pencil size={13} />
                </IconButton>
                <IconButton label="Remove" onClick={() => remove(i)} className="size-7">
                  <X size={14} />
                </IconButton>
              </span>
            </li>
          ),
        )}
        {adding && (
          <li>
            <BranchForm suggested={branchName(config, item)} onSave={saveAt(null)} onCancel={() => onAdding(false)} />
          </li>
        )}
      </ul>
      )}
    </section>
  );
}

function EntryForm({ entry, onSave, onCancel }) {
  const now = new Date().toISOString();
  const [date, setDate] = useState(localDate(entry?.start || now));
  const [start, setStart] = useState(localTime(entry?.start || now));
  const [end, setEnd] = useState(localTime(entry?.end || now));
  const [note, setNote] = useState(entry?.note || '');
  const submit = (e) => {
    e?.preventDefault();
    if (!note.trim() || !date || !start || !end) return;
    onSave({ start: toIso(date, start), end: toIso(date, end), note: note.trim() });
  };
  return (
    <form onSubmit={submit} onKeyDown={escape(onCancel)} className="space-y-2 py-3">
      <div className="flex flex-wrap items-center gap-2 text-[12px] text-ink-3">
        <DateField value={date} onChange={setDate} aria-label="Day" />
        <TimeField value={start} onChange={setStart} aria-label="Start" />
        <span>-</span>
        <TimeField value={end} onChange={setEnd} aria-label="End" />
      </div>
      <textarea
        autoFocus
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && submit(e)}
        rows={Math.min(8, Math.max(2, note.split('\n').length + 1))}
        placeholder="What was done"
        aria-label="Note"
        className="w-full resize-y rounded-lg border border-line-strong bg-panel px-2.5 py-2 text-[13px] leading-relaxed text-ink outline-none placeholder:text-ink-3 focus:border-accent-text"
      />
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" type="submit" disabled={!note.trim()}>
          Save
        </Button>
      </div>
    </form>
  );
}

/** A note's lines; several read as a list. */
export function NoteText({ note, className }) {
  const lines = note.split('\n').map((l) => l.replace(/^\s*[-*•]\s*/, '').trim()).filter(Boolean);
  if (lines.length < 2) return <div className={cx('whitespace-pre-line', className)}>{lines[0] || note}</div>;
  return (
    <ul className={cx('list-disc space-y-0.5 pl-4 marker:text-ink-3', className)}>
      {lines.map((l, i) => (
        <li key={i}>{l}</li>
      ))}
    </ul>
  );
}

export function ByClaude() {
  return (
    <span className="inline-flex items-center gap-1 self-center rounded-full bg-sunken px-1.5 py-px text-[10.5px] font-medium text-ink-2">
      <Sparkles size={10} /> Claude
    </span>
  );
}

function Log({ item, log, adding, onAdding }) {
  const actions = useWorklogActions();
  const [editing, setEditing] = useState(null);
  const [all, setAll] = useState(() => load('workLogAll', false));
  const [shut, toggle] = useCollapsed('worklog');
  const folded = shut && !adding && editing === null;
  const shown = all ? log : log.slice(0, SHOWN);

  const add = (entry) =>
    actions.addEntry(item, entry).then(
      (r) => {
        onAdding(false);
        const made = r.entry;
        record('Added to the log', { undo: () => actions.removeEntry(item.id, made.id), redo: () => actions.restoreEntry(item, made) });
      },
      () => {},
    );
  const edit = (e) => (patch) =>
    actions.editEntry(item.id, e.id, patch).then(
      () => {
        setEditing(null);
        const prev = { start: e.start, end: e.end, note: e.note };
        record('Edited a log entry', { undo: () => actions.editEntry(item.id, e.id, prev), redo: () => actions.editEntry(item.id, e.id, patch) });
      },
      () => {},
    );
  const remove = (e) =>
    actions.removeEntry(item.id, e.id).then(
      () => record('Removed a log entry', { undo: () => actions.restoreEntry(item, e), redo: () => actions.removeEntry(item.id, e.id) }, { title: 'Removed a log entry' }),
      () => {},
    );

  if (!log.length && !adding) return null;
  return (
    <section className="mt-8">
      <SectionLabel
        className={folded ? '' : 'mb-3'}
        collapsed={folded}
        onToggle={toggle}
        right={
          !adding && (
            <button type="button" onClick={() => (setEditing(null), onAdding(true))} className="inline-flex items-center gap-1 text-[12px] font-medium text-ink-3 hover:text-ink">
              <Plus size={13} /> Add
            </button>
          )
        }
      >
        <NotebookPen size={12} /> Work log
        {log.length > 0 && <span className="rounded-full bg-sunken px-1.5 py-px font-mono text-[10.5px] tracking-normal text-ink-2">{log.length}</span>}
      </SectionLabel>
      {!folded && (
      <>
      <ol className="divide-y divide-line rounded-xl border border-line bg-raised/60 px-4">
        {adding && (
          <li>
            <EntryForm onSave={add} onCancel={() => onAdding(false)} />
          </li>
        )}
        {shown.map((e) =>
          editing === e.id ? (
            <li key={e.id}>
              <EntryForm entry={e} onSave={edit(e)} onCancel={() => setEditing(null)} />
            </li>
          ) : (
            <li key={e.id} className="group/entry py-2.5">
              <div className="flex items-center gap-2 text-[12px] text-ink-3">
                <Tip content={new Date(e.start).toLocaleString()}>
                  <span className="font-medium text-ink-2">{dayLabel(e.start)}</span>
                </Tip>
                <span>{timeRange(e)}</span>
                {e.by === 'claude' && <ByClaude />}
                <span className="ml-auto flex shrink-0 opacity-0 transition-opacity group-hover/entry:opacity-100 focus-within:opacity-100">
                  <IconButton label="Edit" onClick={() => (onAdding(false), setEditing(e.id))} className="size-7">
                    <Pencil size={13} />
                  </IconButton>
                  <IconButton label="Remove" onClick={() => remove(e)} className="size-7">
                    <X size={14} />
                  </IconButton>
                </span>
              </div>
              <NoteText note={e.note} className="mt-0.5 text-[13px] leading-relaxed text-ink" />
            </li>
          ),
        )}
      </ol>
      {log.length > SHOWN && (
        <button type="button" onClick={() => setAll((v) => (save('workLogAll', !v), !v))} className="mt-2 flex items-center gap-1.5 text-[12px] text-ink-3 hover:text-ink">
          <ChevronRight size={13} className={cx('transition-transform', all && 'rotate-90')} />
          {all ? 'Show fewer' : `Show ${log.length - SHOWN} earlier`}
        </button>
      )}
      </>
      )}
    </section>
  );
}

/** Notes, branches and work log on an item's card, notes first. With none of them, quiet links to start each. */
export function ItemWork({ item }) {
  const { branches, log, notes } = useItemWork(item.id);
  // Until the work log loads, every item looks like it has none.
  const worklogQ = useWorklog();
  const [addBranch, setAddBranch] = useState(false);
  const [addEntry, setAddEntry] = useState(false);
  const [addNotes, setAddNotes] = useState(false);
  if (worklogQ.data === undefined) return worklogQ.isError ? <p className="mt-3 text-[12px] text-danger">Couldn't load the work log: {worklogQ.error.message}</p> : null;
  const none = !branches.length && !log.length && !notes && !addBranch && !addEntry && !addNotes;
  return (
    <>
      <ItemNotes item={item} adding={addNotes} onAdding={setAddNotes} quiet={none} />
      {none && (
        <div className="mt-3 flex items-center gap-4 text-[12px] text-ink-3">
          <button type="button" onClick={() => setAddNotes(true)} className="inline-flex items-center gap-1.5 hover:text-ink">
            <StickyNote size={13} /> Add notes
          </button>
          <button type="button" onClick={() => setAddBranch(true)} className="inline-flex items-center gap-1.5 hover:text-ink">
            <GitBranch size={13} /> Save a branch
          </button>
          <button type="button" onClick={() => setAddEntry(true)} className="inline-flex items-center gap-1.5 hover:text-ink">
            <NotebookPen size={13} /> Add to log
          </button>
        </div>
      )}
      <Branches item={item} branches={branches} adding={addBranch} onAdding={setAddBranch} />
      <Log item={item} log={log} adding={addEntry} onAdding={setAddEntry} />
    </>
  );
}

/** An item's notes with a draft for editing: `draft` is null when not editing. */
function useNotesDraft(item) {
  const { notes } = useItemWork(item.id);
  const actions = useWorklogActions();
  const [draft, setDraft] = useState(null);
  const commit = () => {
    const next = draft.replace(/\s+$/, '');
    setDraft(null);
    if (next === notes) return;
    const prev = notes;
    actions.setNotes(item, next).then(
      () => record(next ? 'Edited notes' : 'Cleared notes', { undo: () => actions.setNotes(item, prev), redo: () => actions.setNotes(item, next) }),
      () => setDraft(next),
    );
  };
  return { notes, draft, setDraft, editing: draft !== null, commit };
}

/** The notes editor: Ctrl+Enter saves, Esc cancels without closing what it sits in. */
function NotesForm({ draft, setDraft, commit, className, hint = 'text-ink-3' }) {
  return (
    <form onSubmit={(e) => (e.preventDefault(), commit())} onKeyDown={escape(() => setDraft(null))} className="space-y-2">
      <textarea
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && (e.preventDefault(), commit())}
        onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
        rows={Math.min(16, Math.max(4, draft.split('\n').length + 1))}
        aria-label="Notes"
        className={cx('w-full resize-y rounded-lg border px-3 py-2.5 text-[13.5px] leading-relaxed outline-none', className)}
      />
      <div className="flex items-center justify-end gap-2">
        <span className={cx('mr-auto text-[11.5px]', hint)}>Ctrl+Enter to save, Esc to cancel</span>
        <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" type="submit">
          Save
        </Button>
      </div>
    </form>
  );
}

/**
 * Your own notes on an item, at the top of its card: kept in Sprint Desk with its branches and log, never written to
 * Azure DevOps. With none, a quiet link to start them, unless `quiet` (ItemWork's row of links offers it, and sets
 * `adding`). Click the text (without selecting any) or the pencil to edit. Notes marked done stay behind a quiet link
 * until asked for, muted, and leave the item's rows and the Now card.
 */
function ItemNotes({ item, adding, onAdding, quiet }) {
  const { notes, draft, setDraft, editing, commit } = useNotesDraft(item);
  const { notesDone, remindAt } = useItemWork(item.id);
  const actions = useWorklogActions();
  const [shut, toggle] = useCollapsed('notes');
  const [showDone, setShowDone] = useState(false);
  const done = !!notesDone && !!notes;
  const folded = !done && shut && !editing;
  const markDone = (to) => {
    const reminder = remindAt;
    if (to) setShowDone(false);
    actions.setNotesDone(item, to).then(
      () =>
        record(to ? 'Marked notes done' : 'Reopened notes', {
          undo: () => actions.setNotesDone(item, !to).then(() => to && reminder && Date.parse(reminder) > Date.now() && actions.setReminder(item, reminder)),
          redo: () => actions.setNotesDone(item, to),
        }),
      () => {},
    );
  };
  useEffect(() => {
    if (!adding) return;
    setDraft(notes);
    onAdding(false);
  }, [adding]);
  if (!notes && !editing && quiet) return null;
  if (!notes && !editing)
    return (
      <button type="button" onClick={() => setDraft('')} className="mt-6 inline-flex items-center gap-1.5 text-[12px] text-ink-3 hover:text-ink">
        <StickyNote size={13} /> Add notes
      </button>
    );
  if (done && !showDone && !editing)
    return (
      <Tip content={`Marked done ${new Date(notesDone).toLocaleString()}`}>
        <button type="button" onClick={() => setShowDone(true)} className="mt-6 inline-flex items-center gap-1.5 text-[12px] text-ink-3 hover:text-ink">
          <StickyNote size={13} /> Done notes
          <ChevronRight size={12} />
        </button>
      </Tip>
    );
  return (
    <section className="mt-8">
      <SectionLabel
        className={folded ? '' : 'mb-3'}
        collapsed={folded}
        onToggle={done ? () => setShowDone(false) : toggle}
        right={
          <span className="inline-flex items-center gap-3 text-[11.5px] text-ink-3">
            {notes && !editing && !done && <ReminderButton item={item} />}
            <Tip content="Kept in Sprint Desk only, never saved to Azure DevOps">
              <span className="inline-flex items-center gap-1">
                <Lock size={11} /> Only you
              </span>
            </Tip>
            {!editing && (
              <span className="inline-flex items-center">
                {done ? (
                  <IconButton label="Reopen notes" onClick={() => markDone(false)} className="size-6">
                    <RotateCcw size={12} />
                  </IconButton>
                ) : (
                  <IconButton label="Mark notes done: kept here for history, hidden from rows and Now" onClick={() => markDone(true)} className="size-6">
                    <Check size={13} />
                  </IconButton>
                )}
                <IconButton label="Edit notes" onClick={() => setDraft(notes)} className="size-6">
                  <Pencil size={12} />
                </IconButton>
              </span>
            )}
          </span>
        }
      >
        <StickyNote size={12} /> Notes
        {done && <span className="rounded-full bg-sunken px-1.5 py-px text-[10px] tracking-normal normal-case text-ink-3">Done</span>}
      </SectionLabel>
      {folded ? (
        <button type="button" onClick={toggle} className="mt-1 block w-full truncate text-left text-[12.5px] text-ink-2 hover:text-ink">
          {notes.split('\n').find((l) => l.trim())?.trim()}
        </button>
      ) : editing ? (
        <NotesForm draft={draft} setDraft={setDraft} commit={commit} className="border-line-strong bg-panel text-ink focus:border-accent-text" />
      ) : (
        <div
          onClick={() => !window.getSelection()?.toString() && setDraft(notes)}
          className={cx(
            'cursor-text rounded-xl border px-4 py-3 text-[13.5px] leading-relaxed whitespace-pre-wrap',
            done ? 'border-dashed border-line text-ink-2' : 'border-line bg-raised/60 text-ink',
          )}
        >
          {notes}
        </div>
      )}
    </section>
  );
}

const LONG_NOTES = (notes) => notes.split('\n').length > 3 || notes.length > 280;

/**
 * The notes on the Now card, under its title, in the card's own colours: the first few lines, all of them on More.
 * Click the text (without selecting any) or the pencil to edit them in place. Nothing when there are none.
 */
export function NowNotes({ item }) {
  const { notes, draft, setDraft, editing, commit } = useNotesDraft(item);
  const { remindAt, notesDone } = useItemWork(item.id);
  const [open, setOpen] = useState(false);
  if ((!notes || notesDone) && !editing) return null;
  if (editing)
    return (
      <div className="relative mt-4">
        <NotesForm
          draft={draft}
          setDraft={setDraft}
          commit={commit}
          hint="opacity-60"
          className="border-hero-ink/25 bg-hero-ink/[0.04] text-hero-ink backdrop-blur-[4px] focus:border-spot"
        />
      </div>
    );
  return (
    <div className="group/notes relative mt-4 flex items-start gap-2.5 rounded-xl border border-hero-ink/15 bg-hero-ink/[0.04] px-3.5 py-2.5 text-[13.5px] backdrop-blur-[4px]">
      <StickyNote size={14} className="mt-[3px] shrink-0 opacity-60" />
      <div className="min-w-0 flex-1">
        <div
          onClick={() => !window.getSelection()?.toString() && setDraft(notes)}
          className={cx('cursor-text leading-relaxed whitespace-pre-wrap', !open && 'line-clamp-3')}
        >
          {notes}
        </div>
        {LONG_NOTES(notes) && (
          <button type="button" onClick={() => setOpen((v) => !v)} className="mt-1 text-[12px] font-medium opacity-60 hover:opacity-100">
            {open ? 'Less' : 'More'}
          </button>
        )}
      </div>
      {/* One text line tall (the notes' leading), so the controls centre on the first line whatever their size. */}
      <div className="flex h-[1.625em] shrink-0 items-center gap-1">
        <div className={cx('flex transition-opacity', !remindAt && 'opacity-0 group-hover/notes:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100')}>
          <ReminderButton item={item} tone="hero" />
        </div>
        <Tip content="Edit notes (only in Sprint Desk)">
          <button
            type="button"
            aria-label="Edit notes"
            onClick={() => setDraft(notes)}
            className="-mr-1.5 flex size-7 shrink-0 items-center justify-center rounded-lg opacity-0 transition-opacity group-hover/notes:opacity-60 hover:bg-hero-ink/10 hover:!opacity-100 focus-visible:opacity-100"
          >
            <Pencil size={13} />
          </button>
        </Tip>
      </div>
    </div>
  );
}

/**
 * A note icon on an item's rows and cards when it has notes; hovering shows them. With `excerpt`, the first line
 * follows the icon and takes whatever width the row has left (moving to its own line when that's too little).
 */
export function NotesMark({ id, excerpt = false, className = 'text-accent-text' }) {
  const { notes, notesDone, remindAt } = useItemWork(id);
  if (!notes || notesDone) return null;
  const first = notes.split('\n').find((l) => l.trim())?.trim() || '';
  return (
    <Tip
      content={
        <div>
          <div className="mb-1 flex items-center gap-1 text-[10.5px] font-semibold tracking-[0.1em] uppercase opacity-70">
            <StickyNote size={11} /> Notes
          </div>
          <div className="line-clamp-[14] text-[12.5px] leading-relaxed whitespace-pre-wrap">{notes}</div>
          {remindAt && (
            <div className="mt-1.5 flex items-center gap-1 text-[11.5px] opacity-70">
              <AlarmClock size={11} /> Reminder {remindLabel(remindAt)}
            </div>
          )}
        </div>
      }
    >
      <span className={cx('inline-flex min-w-0 shrink-0 items-center gap-1', excerpt && 'min-w-[140px] shrink grow basis-0', className)} aria-label="Has notes">
        <StickyNote size={12} className="shrink-0" />
        {excerpt && <span className="truncate">{first}</span>}
      </span>
    </Tip>
  );
}

export const REMINDER_DEFAULTS = { soon: 60, later: '17:00', morning: '09:00', weekday: 1 };
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const atTime = (d, hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  d.setHours(h, m, 0, 0);
  return d;
};
/** "In 30 minutes", "In an hour", "In 2 hours". */
export const soonLabel = (mins) => (mins < 60 ? `In ${mins === 1 ? 'a minute' : `${mins} minutes`}` : mins === 60 ? 'In an hour' : `In ${mins / 60} hours`);

/** "Today 3:00 PM", "Tomorrow 9:00 AM", "Monday 9:00 AM" within the week, else "Dec 28, 9:00 AM". */
export function remindLabel(iso) {
  const d = new Date(iso);
  const startOf = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(d) - startOf(new Date())) / 86400000);
  const day = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days > 1 && days < 7 ? d.toLocaleDateString(undefined, { weekday: 'long' }) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `${day}${days >= 7 || days < 0 ? ',' : ''} ${clock(iso)}`;
}

/**
 * Quick picks from Settings > Notifications: in a little while, later today, tomorrow morning, and the morning of the
 * chosen weekday next. Ones already past, or the same as tomorrow's, are left out.
 */
function presets(config) {
  const r = { ...REMINDER_DEFAULTS, ...config?.reminders };
  const now = new Date();
  const soon = new Date(Math.ceil((now.getTime() + r.soon * 60000) / 300000) * 300000);
  const later = atTime(new Date(now), r.later);
  const tomorrow = atTime(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1), r.morning);
  const week = atTime(new Date(now.getFullYear(), now.getMonth(), now.getDate() + ((r.weekday - now.getDay() + 7) % 7 || 7)), r.morning);
  return [
    [soonLabel(r.soon), soon],
    later.getTime() - now.getTime() > 30 * 60000 && ['Later today', later],
    ['Tomorrow morning', tomorrow],
    week.getTime() !== tomorrow.getTime() && [`${WEEKDAYS[r.weekday]} morning`, week],
  ].filter(Boolean);
}

/**
 * Sets, changes or clears a reminder for an item's notes. When it's due, it shows under the bell and as a browser
 * notification. `tone`: 'card' on the item card, 'hero' on the Now card, which has its own colours.
 */
export function ReminderButton({ item, tone = 'card' }) {
  const { config } = useApp();
  const { remindAt } = useItemWork(item.id);
  const actions = useWorklogActions();
  const [open, setOpen] = useState(false);
  const tomorrow = atTime(new Date(Date.now() + 86400000), { ...REMINDER_DEFAULTS, ...config?.reminders }.morning);
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const set = (at) => {
    setOpen(false);
    const prev = remindAt;
    actions.setReminder(item, at).then(
      () =>
        record(at ? 'Set a reminder' : 'Removed the reminder', { undo: () => actions.setReminder(item, prev), redo: () => actions.setReminder(item, at) }, at ? { title: `Reminder set for ${remindLabel(at)}` } : undefined),
      () => {},
    );
  };
  const opening = (v) => {
    if (v) {
      const base = remindAt ? new Date(remindAt) : tomorrow;
      setDate(localDate(base.toISOString()));
      setTime(localTime(base.toISOString()));
    }
    setOpen(v);
  };
  const custom = date && time ? toIso(date, time) : null;
  const past = custom && Date.parse(custom) <= Date.now();
  const hero = tone === 'hero';
  return (
    <MenuPopover
      open={open}
      onOpenChange={opening}
      align="end"
      heading="Remind me"
      trigger={
        remindAt ? (
          <button
            type="button"
            className={cx(
              'inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[11.5px] font-medium normal-case tracking-normal',
              hero ? 'bg-hero-ink/[0.07] hover:bg-hero-ink/[0.12]' : 'bg-accent-soft text-accent-text hover:brightness-95',
            )}
          >
            <AlarmClock size={12} /> {remindLabel(remindAt)}
          </button>
        ) : (
          <button
            type="button"
            className={cx('inline-flex shrink-0 items-center gap-1 text-[11.5px] normal-case tracking-normal', hero ? 'opacity-60 hover:opacity-100' : 'text-ink-3 hover:text-ink')}
          >
            <AlarmClock size={12} /> Remind me
          </button>
        )
      }
    >
      {presets(config).map(([label, d]) => (
        <MenuItem key={label} icon={<AlarmClock size={15} className="shrink-0 text-ink-3" />} hint={remindLabel(d.toISOString())} onClick={() => set(d.toISOString())}>
          {label}
        </MenuItem>
      ))}
      <form
        onSubmit={(e) => (e.preventDefault(), custom && !past && set(custom))}
        className="mt-1 flex w-[320px] items-center gap-1.5 border-t border-line px-1.5 pt-2 pb-1"
      >
        <DateField value={date} onChange={setDate} min={new Date()} aria-label="Reminder day" className="flex-1" />
        <TimeField value={time} onChange={setTime} aria-label="Reminder time" className="w-[112px]" />
        <Button size="sm" variant="primary" type="submit" disabled={!custom || past}>
          Set
        </Button>
      </form>
      {past && <div className="px-2.5 pb-1 text-[11.5px] text-warn">That time has passed.</div>}
      {remindAt && (
        <MenuItem icon={<X size={15} className="shrink-0 text-ink-3" />} onClick={() => set(null)}>
          Remove reminder
        </MenuItem>
      )}
    </MenuPopover>
  );
}
