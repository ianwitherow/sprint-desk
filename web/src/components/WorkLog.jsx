import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Copy, GitBranch, NotebookPen, Pencil, Plus, Sparkles, X } from 'lucide-react';
import { toast } from 'sonner';
import { useItemWork, useWorklogActions } from '../lib/api.js';
import { record } from '../lib/undo.js';
import { branchName, cx, dayLabel, load, save } from '../lib/util.js';
import { Button, IconButton, SectionLabel, Tip, useApp } from './ui.jsx';

// An item's saved branches and work log (lib/worklog.js), on its card. Claude keeps them through the MCP; you can add,
// fix and remove anything here.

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
        className="mb-2"
        right={
          !adding && (
            <button type="button" onClick={() => (setEditing(null), onAdding(true))} className="inline-flex items-center gap-1 text-[12px] font-medium text-ink-3 hover:text-ink">
              <Plus size={13} /> Add
            </button>
          )
        }
      >
        <GitBranch size={12} /> Branches
      </SectionLabel>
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
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Day" className={field} />
        <input type="time" value={start} onChange={(e) => setStart(e.target.value)} aria-label="Start" className={field} />
        <span>-</span>
        <input type="time" value={end} onChange={(e) => setEnd(e.target.value)} aria-label="End" className={field} />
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
        className="mb-3"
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
              <div className="flex items-baseline gap-2 text-[12px] text-ink-3">
                <Tip content={new Date(e.start).toLocaleString()}>
                  <span className="font-medium text-ink-2">{dayLabel(e.start)}</span>
                </Tip>
                <span>{timeRange(e)}</span>
                {e.by === 'claude' && <ByClaude />}
                <span className="ml-auto flex shrink-0 self-center opacity-0 transition-opacity group-hover/entry:opacity-100 focus-within:opacity-100">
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
    </section>
  );
}

/** Branches and work log on an item's card. With neither, two quiet links to start them. */
export function ItemWork({ item }) {
  const { branches, log } = useItemWork(item.id);
  const [addBranch, setAddBranch] = useState(false);
  const [addEntry, setAddEntry] = useState(false);
  const none = !branches.length && !log.length && !addBranch && !addEntry;
  return (
    <>
      {none && (
        <div className="mt-3 flex items-center gap-4 text-[12px] text-ink-3">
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
