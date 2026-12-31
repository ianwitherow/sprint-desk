import { useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Popover from '@radix-ui/react-popover';
import { Command } from 'cmdk';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, FilePlus2, Link2, Plus, Rocket, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../lib/api.js';
import { record } from '../lib/undo.js';
import { useDraft } from '../lib/unsaved.js';
import { copyText, cx, load, save, outLink } from '../lib/util.js';
import { Button, IconButton, SectionLabel, Tip, Truncate, TypeIcon, useApp } from './ui.jsx';
import { DateField } from './DateTime.jsx';
import { Picker } from './Picker.jsx';

const projectUrl = (config) => `https://dev.azure.com/${encodeURIComponent(config?.org || '')}/${encodeURIComponent(config?.project || '')}`;
const itemUrl = (base, id) => `${base}/_workitems/edit/${id}`;
const releaseUrl = (base, id) => `${base}/_releaseProgress?releaseId=${id}&_a=release-pipeline-progress`;
const STATUSES = ['Completed Successfully', 'Completed with Issues', 'Rolled Back'];
const FIELD_LABEL = 'mb-1 block text-[12px] font-medium text-ink-2';
const FIELD = 'block h-9 w-full rounded-lg border border-line-strong bg-panel px-2.5 text-[13px] text-ink outline-none placeholder:text-ink-3 focus:border-accent-text';

const todayYmd = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}
/** 2026-10-14 -> "Wednesday, October 14th, 2026" */
function longDate(ymd) {
  const d = new Date(`${ymd}T12:00:00`);
  return `${d.toLocaleDateString('en-US', { weekday: 'long' })}, ${d.toLocaleDateString('en-US', { month: 'long' })} ${ordinal(d.getDate())}, ${d.getFullYear()}`;
}
const endWithPeriod = (s) => (s && !/[.!?]$/.test(s) ? `${s}.` : s);

/** The blurb as text and link segments, shared by the preview, the HTML copy and the plain-text copy. */
function compose(note, base) {
  const seg = [];
  const text = (t) => t && seg.push({ text: t });
  const summary = note.summary.trim();
  // Several lines (a list) start on a line of their own and keep their breaks; the rest follows on its own line too.
  const lines = summary.includes('\n');
  text(`${note.completed ? 'Completed - ' : ''}Published to production on ${longDate(note.date)}: `);
  const body = lines
    ? `${note.project.trim()}\n${summary.replace(/\n{3,}/g, '\n\n')}`
    : endWithPeriod([note.project.trim(), summary].filter(Boolean).join(' - '));
  let last = 0;
  for (const m of body.matchAll(/#(\d{3,7})\b/g)) {
    text(body.slice(last, m.index));
    seg.push({ text: m[0], href: itemUrl(base, m[1]), itemId: Number(m[1]) });
    last = m.index + m[0].length;
  }
  text(body.slice(last));
  const tail = [];
  if (note.change.trim()) tail.push(endWithPeriod(note.change.trim()));
  if (tail.length || note.releases.length || note.status.trim()) text(lines ? '\n' : ' ');
  if (tail.length) text(tail.join(' '));
  if (note.releases.length) {
    text(`${tail.length ? ' ' : ''}Release - `);
    note.releases.forEach((r, i) => {
      if (i) text(', ');
      seg.push(r.id ? { text: r.number, href: releaseUrl(base, r.id) } : { text: r.number });
    });
    text('.');
  }
  if (note.status.trim()) text(`${tail.length || note.releases.length ? ' ' : ''}Status: ${note.status.trim()}`);
  return seg;
}
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// Line breaks as <br>, so Google Docs keeps them (it drops plain newlines in pasted HTML).
const toHtml = (seg) => `<meta charset="utf-8"><span>${seg.map((s) => (s.href ? `<a href="${esc(s.href)}">${esc(s.text)}</a>` : esc(s.text).replace(/\n/g, '<br>'))).join('')}</span>`;
const toPlain = (seg) => seg.map((s) => s.text).join('');

/**
 * Textarea with "#" work item autocomplete. Suggestions come pre-ranked (pinned, logged this week, your sprint...)
 * and narrow by id prefix as digits are typed, or by title words.
 */
function HashTextarea({ value, onChange, candidates }) {
  const ref = useRef(null);
  const [query, setQuery] = useState(null);
  const [index, setIndex] = useState(0);

  const detect = (text, caret) => {
    const m = text.slice(0, caret).match(/(?:^|[\s(,;])#([\w-]*)$/);
    return m ? m[1] : null;
  };
  const sync = () => {
    const el = ref.current;
    setQuery(detect(el.value, el.selectionStart));
    setIndex(0);
  };
  const matches = useMemo(() => {
    if (query == null) return [];
    const q = query.toLowerCase();
    if (!q) return candidates.slice(0, 8);
    if (/^\d+$/.test(q)) {
      const hits = candidates.filter((c) => String(c.id).includes(q));
      return [...hits.filter((c) => String(c.id).startsWith(q)), ...hits.filter((c) => !String(c.id).startsWith(q))].slice(0, 8);
    }
    return candidates.filter((c) => c.title.toLowerCase().includes(q)).slice(0, 8);
  }, [query, candidates]);

  const accept = (c) => {
    const el = ref.current;
    const caret = el.selectionStart;
    const before = value.slice(0, caret).replace(/#([\w-]*)$/, `#${c.id} `);
    onChange(before + value.slice(caret));
    setQuery(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(before.length, before.length);
    });
  };

  return (
    <div className="relative">
      <textarea
        id="release-summary"
        ref={ref}
        value={value}
        rows={5}
        onChange={(e) => {
          onChange(e.target.value);
          setQuery(detect(e.target.value, e.target.selectionStart));
          setIndex(0);
        }}
        onClick={sync}
        onBlur={() => setTimeout(() => setQuery(null), 150)}
        onKeyDown={(e) => {
          if (!matches.length) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setIndex((i) => (i + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length);
          } else if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault();
            accept(matches[index]);
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            setQuery(null);
          }
        }}
        placeholder={'What shipped, e.g. the new export screen and sign-in fixes. #1234, #1240\nOr a list, one per line.'}
        className="w-full resize-y rounded-lg border border-line-strong bg-panel px-3 py-2 text-[13.5px] leading-relaxed text-ink outline-none placeholder:text-ink-3 focus:border-accent-text"
      />
      {matches.length > 0 && (
        <ul className="absolute right-0 left-0 z-10 mt-1 overflow-hidden rounded-xl border border-line-strong bg-raised p-1 shadow-2xl shadow-black/30" role="listbox">
          {matches.map((c, i) => (
            <li
              key={c.id}
              role="option"
              aria-selected={i === index}
              onMouseDown={(e) => {
                e.preventDefault();
                accept(c);
              }}
              onMouseEnter={() => setIndex(i)}
              className={cx('flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px]', i === index && 'bg-hover')}
            >
              <TypeIcon type={c.type} size={10} />
              <span className="wi-id w-[60px] shrink-0 font-mono text-[12px] text-ink-2">#{c.id}</span>
              <Truncate className="min-w-0 flex-1 text-ink">{c.title}</Truncate>
              {c.reason && <span className="shrink-0 rounded bg-sunken px-1.5 text-[10.5px] text-ink-3">{c.reason}</span>}
            </li>
          ))}
          <li className="px-2.5 pt-1 pb-0.5 text-[11px] text-ink-3">
            <kbd>↑</kbd> <kbd>↓</kbd> choose · <kbd>Enter</kbd> insert · <kbd>Esc</kbd> close
          </li>
        </ul>
      )}
    </div>
  );
}

function ReleasePicker({ value, onChange, team }) {
  const { config } = useApp();
  const defsQ = useQuery({ queryKey: ['release-definitions'], queryFn: () => api('/api/release-definitions'), retry: false, staleTime: 30 * 60 * 1000 });
  const defs = defsQ.data || [];
  const inTeam = (d) => team && d.path.toLowerCase().startsWith(`\\${team.toLowerCase()}`);
  // Until one is picked: the (non-retired) production pipeline that deploys your repositories, else the team's.
  const prod = (d) => /prod/i.test(d.name) && !/\[old\]/i.test(d.name);
  const guess = (defs.find((d) => d.yours && prod(d)) || defs.find((d) => inTeam(d) && prod(d)))?.id ?? '';
  const [picked, setPicked] = useState(() => load('releaseDefId', null));
  const defId = picked ?? guess;
  const q = useQuery({
    queryKey: ['releases', defId],
    queryFn: () => api(`/api/releases${defId ? `?definitionId=${defId}` : ''}`),
    retry: false,
    staleTime: 5 * 60 * 1000,
    enabled: defsQ.isSuccess || defsQ.isError,
  });
  const [open, setOpen] = useState(false);
  const [manualNum, setManualNum] = useState('');
  const [manualUrl, setManualUrl] = useState('');
  const releases = q.data || [];
  // Ones that deploy Your repositories (My team) first, then the team's by folder, then the rest.
  const yourDefs = defs.filter((d) => d.yours);
  const teamDefs = defs.filter((d) => !d.yours && inTeam(d));
  const otherDefs = defs.filter((d) => !d.yours && !inTeam(d));
  const add = (r) => {
    if (value.some((x) => x.number === r.number && x.id === r.id)) return;
    onChange([...value, r]);
  };
  const noScope = q.error?.code === 'release_scope' || defsQ.error?.code === 'release_scope';
  const pickDef = (v) => {
    const id = v === 'all' ? '' : Number(v);
    setPicked(id);
    save('releaseDefId', id);
  };
  // Searchable, as a project can have hundreds; "All pipelines" is a choice of its own, so it's never the quiet default.
  const defItem = (d) => ({ value: String(d.id), label: d.name, hint: d.path !== '\\' ? d.path.replace(/^\\/, '') : '' });
  const pipelineGroups = [
    ...(yourDefs.length ? [{ heading: 'Deploying your repositories', items: yourDefs.map(defItem) }] : []),
    ...(teamDefs.length ? [{ heading: `${team} pipelines`, items: teamDefs.map(defItem) }] : []),
    { heading: yourDefs.length || teamDefs.length ? 'Other pipelines' : 'Pipelines', items: otherDefs.map(defItem) },
    { heading: '', items: [{ value: 'all', label: 'All pipelines', hint: "Every pipeline's releases" }] },
  ];
  const defName = defId === '' ? 'All pipelines' : defs.find((d) => d.id === defId)?.name || `Pipeline ${defId}`;

  return (
    <div>
      {!noScope && defs.length > 0 && (
        <div className="mb-2 flex min-w-0 items-baseline gap-1">
          <span className="text-[12px] text-ink-3">From</span>
          <Picker variant="inline" value={defId === '' ? 'all' : String(defId)} groups={pipelineGroups} onSelect={pickDef} trigger={defName} placeholder="Search pipelines..." width={400} triggerClassName={cx('text-[12.5px]', defId === '' && 'text-warn')} />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {value.map((r, i) => (
          <span key={`${r.number}-${i}`} className="inline-flex h-7 items-center gap-1 rounded-full border border-line-strong bg-panel pr-1 pl-2.5 text-[12.5px]">
            {r.id ? <Link2 size={12} className="text-accent-text" /> : null}
            {r.id ? (
              <a {...outLink(releaseUrl(projectUrl(config), r.id))} className="hover:underline">
                Release {r.number}
              </a>
            ) : (
              `Release ${r.number}`
            )}
            <IconButton label="Remove" className="size-5" onClick={() => onChange(value.filter((_, j) => j !== i))}>
              <X size={12} />
            </IconButton>
          </span>
        ))}
        {!noScope && (
          <Popover.Root open={open} onOpenChange={setOpen}>
            <Popover.Trigger asChild>
              <button type="button" className="inline-flex h-7 items-center gap-1 rounded-full border border-dashed border-line-strong px-2.5 text-[12.5px] text-ink-2 hover:border-ink-3 hover:text-ink">
                <Plus size={13} /> Add release
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content align="start" sideOffset={4} className="z-[90] w-[440px] overflow-hidden rounded-xl border border-line-strong bg-raised shadow-2xl shadow-black/30 data-[state=open]:animate-rise">
                <div className="truncate border-b border-line px-3 py-2 text-[12px] text-ink-3">
                  {defId === '' ? <span className="text-warn">From every pipeline: check each one's name</span> : <>From {defName}</>}
                </div>
                <Command loop>
                  <Command.Input autoFocus placeholder="Search releases, e.g. 122" className="h-11 w-full border-b border-line bg-transparent px-3 text-[13px] text-ink outline-none placeholder:text-ink-3" />
                  <Command.List className="max-h-[320px] overflow-y-auto p-1.5">
                    <Command.Empty>{q.isPending ? 'Loading releases...' : q.isError ? <span className="text-[12px] text-danger">Couldn't load releases: {q.error.message}</span> : 'No releases found.'}</Command.Empty>
                    {releases.map((r) => (
                      <Command.Item
                        key={r.id}
                        value={`${r.id}`}
                        keywords={[r.name, r.definition, r.number]}
                        onSelect={() => {
                          add({ number: r.number, id: r.id });
                          setOpen(false);
                        }}
                        className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px]"
                      >
                        <Rocket size={14} className="shrink-0 text-ink-3" />
                        <span className="min-w-0 flex-1">
                          <Truncate className="block text-ink">{r.name}</Truncate>
                          <Truncate className={cx('block text-[11.5px]', defId === '' ? 'font-medium text-ink-2' : 'text-ink-3')}>{r.definition}</Truncate>
                        </span>
                        <span className="shrink-0 text-right text-[11px] text-ink-3">
                          {new Date(r.createdOn).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                          <span className="block">
                            {r.environments.map((e) => (
                              <span key={e.name} title={`${e.name}: ${e.status}`} className={cx('ml-1 inline-block size-1.5 rounded-full', e.status === 'succeeded' ? 'bg-ok' : e.status === 'rejected' || e.status === 'canceled' ? 'bg-danger' : e.status === 'inProgress' ? 'bg-info' : 'bg-line-strong')} />
                            ))}
                          </span>
                        </span>
                      </Command.Item>
                    ))}
                  </Command.List>
                </Command>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        )}
      </div>
      {noScope && (
        <div className="mt-2 rounded-lg border border-line bg-sunken/60 p-2.5">
          <p className="text-[12px] text-ink-2">
            To pick releases from a list (with links filled in), add the <b>Release (Read)</b> scope to your token in Azure DevOps (User settings → Personal access tokens → Edit). Until then, add them by hand:
          </p>
          <form
            className="mt-2 flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              const id = Number(manualUrl.match(/releaseId=(\d+)/)?.[1]) || null;
              if (!manualNum.trim()) return;
              add({ number: manualNum.trim(), id });
              setManualNum('');
              setManualUrl('');
            }}
          >
            <input value={manualNum} onChange={(e) => setManualNum(e.target.value)} placeholder="Release #, e.g. 122" aria-label="Release number" className="h-8 w-[130px] rounded-lg border border-line-strong bg-panel px-2.5 text-[12.5px] outline-none focus:border-accent-text" />
            <input value={manualUrl} onChange={(e) => setManualUrl(e.target.value)} placeholder="Paste release link (optional)" aria-label="Release link" className="h-8 min-w-0 flex-1 rounded-lg border border-line-strong bg-panel px-2.5 text-[12.5px] outline-none focus:border-accent-text" />
            <Button size="sm" type="submit" disabled={!manualNum.trim()}>Add</Button>
          </form>
        </div>
      )}
    </div>
  );
}

function blankNote(latest, defaultProject = '') {
  return {
    id: null,
    date: todayYmd(),
    completed: true,
    project: latest?.project || defaultProject,
    summary: '',
    change: '',
    status: latest?.status || STATUSES[0],
    releases: [],
  };
}

export function ReleaseNoteDialog({ open, onOpenChange, candidates, team }) {
  const qc = useQueryClient();
  const { config } = useApp();
  const base = projectUrl(config);
  const defaultProject = config?.releaseNoteProject || '';
  const notesQ = useQuery({ queryKey: ['notes'], queryFn: () => api('/api/notes'), enabled: open });
  const notes = notesQ.data || [];
  const [note, setNote] = useState(() => blankNote(null, defaultProject));
  const [copied, setCopied] = useState(false);
  const saveM = useMutation({
    mutationFn: (n) => api('/api/notes', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(n) }),
    onSuccess: (saved) => {
      setNote((n) => ({ ...n, id: saved.id }));
      qc.invalidateQueries({ queryKey: ['notes'] });
    },
  });
  const refreshNotes = () => qc.invalidateQueries({ queryKey: ['notes'] });
  const delM = useMutation({
    mutationFn: (n) => api(`/api/notes/${n.id}`, { method: 'DELETE' }),
    onSuccess: (_r, n) => {
      refreshNotes();
      const fail = (e) => toast.error("Couldn't change the note", { description: e.message });
      // Saving it back under its id puts it where it was.
      const put = () => api('/api/notes', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(n) }).then(refreshNotes, fail);
      const del = () => api(`/api/notes/${n.id}`, { method: 'DELETE' }).then(refreshNotes, fail);
      record('Deleted a release note', { undo: put, redo: del }, { title: 'Note deleted', description: n.summary || 'No summary' });
    },
    onError: (e) => toast.error("Couldn't delete the note", { description: e.message }),
  });

  // A fresh note picks up the project and status used last time.
  useEffect(() => {
    if (!open || note.id || note.summary) return;
    if (notes[0]) setNote((n) => ({ ...n, project: notes[0].project || n.project, status: notes[0].status || n.status }));
    else if (defaultProject) setNote((n) => (n.project ? n : { ...n, project: defaultProject }));
  }, [open, notes, defaultProject]);

  const set = (k, v) => setNote((n) => ({ ...n, [k]: v }));
  // It's kept while the page is open (closing the dialog loses nothing) and saved on Copy: a reload asks first.
  // As the server keeps it (lib/notes.js), so a note just loaded doesn't read as changed.
  const fields = (n) => JSON.stringify([n.date, n.completed !== false, n.project || '', n.summary || '', n.change || '', n.status || '', (n.releases || []).map((r) => [String(r.number), Number.isInteger(r.id) ? r.id : null])]);
  const saved = note.id && notes.find((n) => n.id === note.id);
  useDraft(note.id ? !!saved && fields(saved) !== fields(note) : !!(note.summary.trim() || note.change.trim() || note.releases.length));
  const segments = useMemo(() => compose(note, base), [note, base]);
  const titleOf = (id) => candidates.find((c) => c.id === id)?.title;

  const copy = async () => {
    try {
      await copyText(toPlain(segments), toHtml(segments));
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
      toast.success('Copied with links', { description: 'Paste into the roadmap doc.' });
      saveM.mutate(note);
    } catch (e) {
      toast.error("Couldn't copy", { description: e.message });
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/40 backdrop-blur-[2px] data-[state=closed]:animate-fade-out" />
        <Dialog.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            document.getElementById('release-summary')?.focus();
          }}
          className="fixed top-1/2 left-1/2 z-[71] flex h-[min(720px,calc(100vh-32px))] w-[min(1040px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-line-strong bg-raised shadow-2xl data-[state=open]:animate-rise data-[state=closed]:animate-sink"
        >
          <aside className="flex w-[250px] shrink-0 flex-col border-r border-line bg-panel">
            <div className="flex items-center gap-2 px-4 pt-4 pb-2">
              <SectionLabel>Published</SectionLabel>
              <Tip content="Start a new note">
                <button type="button" onClick={() => setNote(blankNote(notes[0], defaultProject))} className="ml-auto inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] text-ink-2 hover:bg-hover hover:text-ink">
                  <FilePlus2 size={13} /> New
                </button>
              </Tip>
            </div>
            <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3">
              {notesQ.isError && !notesQ.data && <p className="px-2 py-4 text-[12px] text-danger">Couldn't load notes: {notesQ.error.message}</p>}
              {notesQ.data && !notes.length && <p className="px-2 py-4 text-[12px] text-ink-3">Notes you copy are kept here, so you can reopen one to add a follow-up release.</p>}
              {notes.map((n) => (
                <div
                  key={n.id}
                  onClick={() => setNote({ ...blankNote(null, defaultProject), ...n })}
                  className={cx('group cursor-pointer rounded-lg px-2.5 py-2 hover:bg-hover', note.id === n.id && 'bg-select')}
                >
                  <div className="flex items-center gap-2">
                    <span className="text-[12px] font-medium text-ink">
                      {new Date(`${n.date}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                    </span>
                    {n.releases.length > 0 && <span className="font-mono text-[11px] text-ink-3">R{n.releases.map((r) => r.number).join(', ')}</span>}
                    <IconButton
                      label="Delete note"
                      className="ml-auto size-6 opacity-0 group-hover:opacity-100"
                      onClick={(e) => {
                        e.stopPropagation();
                        delM.mutate(n);
                      }}
                    >
                      <Trash2 size={12} />
                    </IconButton>
                  </div>
                  <Truncate as="div" lines={2} className="mt-0.5 text-[12px] text-ink-3">{n.summary || 'No summary'}</Truncate>
                </div>
              ))}
            </div>
          </aside>

          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex items-center gap-3 border-b border-line px-6 py-4">
              <Rocket size={18} className="text-accent-text" />
              <Dialog.Title className="font-display text-[22px] font-medium">Production release note</Dialog.Title>
              <Dialog.Close asChild>
                <IconButton label="Close" className="ml-auto">
                  <X size={17} />
                </IconButton>
              </Dialog.Close>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
              {/* Every field has its label above it; the two short ones share a row. */}
              <div className="grid grid-cols-[180px_minmax(0,1fr)] gap-4 max-sm:grid-cols-1">
                <div>
                  <span className={FIELD_LABEL}>Published</span>
                  <DateField value={note.date} onChange={(v) => set('date', v)} aria-label="Published" className="h-9 w-full text-[13px]" />
                </div>
                <label className="block">
                  <span className={FIELD_LABEL}>Status</span>
                  <input list="release-statuses" value={note.status} onChange={(e) => set('status', e.target.value)} className={FIELD} />
                  <datalist id="release-statuses">
                    {STATUSES.map((s) => (
                      <option key={s} value={s} />
                    ))}
                  </datalist>
                </label>
              </div>
              <label className="block">
                <span className={FIELD_LABEL}>Project</span>
                <input value={note.project} onChange={(e) => set('project', e.target.value)} className={FIELD} />
              </label>
              <div>
                <span className={FIELD_LABEL}>
                  What shipped <span className="font-normal text-ink-3">· type <kbd>#</kbd> to insert a work item</span>
                </span>
                <HashTextarea value={note.summary} onChange={(v) => set('summary', v)} candidates={candidates} />
              </div>
              <div className="grid grid-cols-[minmax(0,1fr)_180px] gap-4 max-sm:grid-cols-1">
                <div className="min-w-0">
                  <span className={FIELD_LABEL}>Releases</span>
                  <ReleasePicker value={note.releases} onChange={(v) => set('releases', v)} team={team} />
                </div>
                <label className="block">
                  <span className={FIELD_LABEL}>
                    Change # <span className="font-normal text-ink-3">(optional)</span>
                  </span>
                  <input value={note.change} onChange={(e) => set('change', e.target.value)} placeholder="CHG0123456" className={cx(FIELD, 'font-mono')} />
                </label>
              </div>
            </div>

            <div className="border-t border-line bg-panel px-6 py-4">
              <div className="flex items-center gap-3">
                <SectionLabel>Preview</SectionLabel>
                <label className="flex cursor-pointer items-center gap-1.5 text-[12px] text-ink-2">
                  <input type="checkbox" checked={note.completed} onChange={(e) => set('completed', e.target.checked)} className="accent-[var(--accent)]" />
                  Start with "Completed -"
                </label>
                <Button variant="primary" className="ml-auto" onClick={copy} disabled={!note.summary.trim()}>
                  {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy for Google Docs'}
                </Button>
              </div>
              <p className="mt-2 max-h-[30vh] overflow-y-auto text-[13.5px] leading-relaxed whitespace-pre-line text-ink">
                {segments.map((s, i) =>
                  s.href ? (
                    <Tip key={i} content={s.itemId ? titleOf(s.itemId) || s.href : s.href}>
                      <a href={s.href} target="_blank" rel="noopener noreferrer" className="text-accent-text underline decoration-accent-text/40 underline-offset-2 hover:decoration-current">
                        {s.text}
                      </a>
                    </Tip>
                  ) : (
                    <span key={i}>{s.text}</span>
                  ),
                )}
              </p>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
