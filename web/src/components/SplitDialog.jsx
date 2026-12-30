import { useMemo, useState, useSyncExternalStore } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { CalendarDays, Inbox } from 'lucide-react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { api, useItems, useIterations, useWorkItem } from '../lib/api.js';
import { record } from '../lib/undo.js';
import { cx } from '../lib/util.js';
import { finishState } from '../lib/workflow.js';
import { refreshWork } from './ChangeType.jsx';
import { plural } from './ParentPicker.jsx';
import { Picker } from './Picker.jsx';
import { Button, Skeleton, Tip, TypeIcon, useApp } from './ui.jsx';

// One dialog for the whole app, opened from an item's menu.
let asking = null;
const subs = new Set();
const set = (v) => ((asking = v), subs.forEach((f) => f()));
const subscribe = (f) => (subs.add(f), () => subs.delete(f));

/** Opens the split dialog for `item` (once the menu that asked has closed). */
export const askSplit = (item) => setTimeout(() => set(item), 0);

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const lastWord = (s) => s.trim().split(/\s+/).pop();
const trailingNumber = (s) => /(\d+)\s*$/.exec(s)?.[1] || null;

/**
 * Where a title names the sprint `from`: its whole name, its last word when that has letters ("S08"), or a short form
 * ending the title with the same number ("Upkeep R-08"). Null when it doesn't.
 */
function findSprint(title, from) {
  if (!from) return null;
  const word = (w) => new RegExp(`(^|[^\\w-])${esc(w)}(?![\\w-])`, 'i');
  const lw = lastWord(from);
  const tries = [[from, 'name'], ...(lw !== from && /[a-z]/i.test(lw) ? [[lw, 'word']] : [])];
  for (const [w, kind] of tries) if (word(w).test(title)) return { re: word(w), kind };
  const n = trailingNumber(from);
  const re = n && new RegExp(`(\\b[A-Za-z][A-Za-z0-9]*[-_ ]?)${n}(\\s*)$`);
  return re && re.test(title) ? { re, kind: 'number' } : null;
}

/** `title` with the sprint `from` in it swapped for `to` ("Support S08" becomes "Support S09"), or null. */
export function swapSprint(title, from, to) {
  const hit = to && findSprint(title, from);
  if (!hit) return null;
  if (hit.kind === 'name') return title.replace(hit.re, (m, pre) => pre + to);
  if (hit.kind === 'word') return title.replace(hit.re, (m, pre) => pre + lastWord(to));
  const n = trailingNumber(to);
  return n ? title.replace(hit.re, (m, pre, space) => pre + n + space) : null;
}

const ACTIONS = [
  { id: 'copy', label: 'Copy', tip: 'A new item under the copy' },
  { id: 'move', label: 'Move', tip: 'Moves it under the copy, into the sprint' },
  { id: 'leave', label: 'Leave', tip: 'Stays under the original' },
];

export function SplitDialog() {
  const item = useSyncExternalStore(subscribe, () => asking);
  const { readOnly } = useApp();
  return (
    <Dialog.Root open={!!item && !readOnly} onOpenChange={(o) => !o && set(null)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[75] bg-black/50 backdrop-blur-[2px]" />
        {item && <SplitForm item={item} onClose={() => set(null)} />}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function SplitForm({ item, onClose }) {
  const { team, types, config } = useApp();
  const qc = useQueryClient();
  const detail = useWorkItem(item.id).data;
  const iterations = useIterations(team).data;
  const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
  const its = iterations || [];
  const fromIdx = its.findIndex((i) => same(i.path, item.iterationPath));
  const curIdx = its.findIndex((i) => i.timeFrame === 'current');
  const fromName = fromIdx >= 0 ? its[fromIdx].name : item.iterationPath?.split('\\').pop();
  // The sprint after the item's, but never one already over: the current sprint for an item further back.
  const start = fromIdx >= 0 ? Math.max(fromIdx + 1, curIdx) : curIdx;
  const fallback = its[start] || its[curIdx] || its.find((i) => i.timeFrame === 'future') || (iterations ? { backlog: true, name: 'the backlog' } : null);
  const [targetPick, setTarget] = useState(null);
  const target = targetPick || fallback;
  const toName = target && !target.backlog ? target.name : null;
  const choices = its.filter((i, n) => i.timeFrame !== 'past' || n === start);

  const cat = (type, state) => {
    const s = types?.[type]?.states?.[state];
    return s?.adoCategory ?? s?.category;
  };
  const isDone = (i) => ['Completed', 'Removed'].includes(cat(i.type, i.state));
  // The state an original is closed with: its finished state (Settings > Workflow) when that's a completed one.
  const closeState = (type) => {
    const f = finishState(config, types, type);
    return f && cat(type, f) === 'Completed' ? f : Object.keys(types?.[type]?.states || {}).find((s) => cat(type, s) === 'Completed') || null;
  };

  const kids = useMemo(() => [...(detail?.children || [])].sort((a, b) => (a.order ?? 1e15) - (b.order ?? 1e15) || a.id - b.id), [detail]);
  const [title, setTitle] = useState(null);
  const [closeMain, setCloseMain] = useState(true);
  const [tags, setTags] = useState(true);
  const [plan, setPlan] = useState({});
  const [busy, setBusy] = useState(false);
  const mainDone = isDone(detail || item);
  // A title that names the sprint gets the new one; any other keeps its name.
  const mainTitle = title ?? swapSprint(item.title, fromName, toName) ?? item.title;
  // A child's row: what's picked, else the default. Open work named for the sprint is copied (recurring work, renamed);
  // other open work moves, as Split! does; finished work stays.
  const row = (c) => {
    const p = plan[c.id] || {};
    const done = isDone(c);
    const action = p.action ?? (done ? 'leave' : findSprint(c.title, fromName) ? 'copy' : 'move');
    return {
      action,
      done,
      title: p.title ?? swapSprint(c.title, fromName, toName) ?? c.title,
      close: !done && action !== 'move' && (p.close ?? action === 'copy'),
      canClose: !done && action !== 'move',
    };
  };
  const update = (id, change) => setPlan((p) => ({ ...p, [id]: { ...p[id], ...change } }));
  // The children's own items (a story's tasks). A moved child takes its open ones in its sprint along, as the server does.
  const grandIds = kids.flatMap((c) => c.childIds || []);
  const grand = new Map((useItems(grandIds).data || []).map((g) => [g.id, g]));
  const under = (c) => {
    const all = (c.childIds || []).map((id) => grand.get(id)).filter(Boolean);
    return { all, along: all.filter((g) => !isDone(g) && same(g.iterationPath, c.iterationPath)) };
  };
  const rows = kids.map((c) => ({ c, ...row(c), ...under(c) }));
  const closable = rows.filter((r) => r.canClose).map((r) => r.close);
  const allClosed = closable.length > 0 && closable.every(Boolean);
  const someClosed = closable.some(Boolean);
  const closeAll = (on) =>
    setPlan((p) => {
      const next = { ...p };
      for (const r of rows) if (r.canClose) next[r.c.id] = { ...next[r.c.id], close: on };
      return next;
    });
  const copies = rows.filter((r) => r.action === 'copy');
  const moves = rows.filter((r) => r.action === 'move');
  const closing = (closeMain && !mainDone ? 1 : 0) + rows.filter((r) => r.close).length;
  const ready = !!detail && !!target && mainTitle.trim() && copies.every((r) => r.title.trim()) && !busy;

  const submit = () => {
    if (!ready) return;
    setBusy(true);
    const body = {
      team,
      iteration: target.backlog ? 'backlog' : target.path,
      title: mainTitle.trim(),
      close: closeMain && !mainDone ? closeState(item.type) : null,
      tags,
      children: rows.map((r) => ({ id: r.c.id, action: r.action, title: r.title.trim(), close: r.close ? closeState(r.c.type) : null })),
    };
    const post = (path, data) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }).finally(() => refreshWork(qc));
    let last = null;
    const split = () => post(`/api/workitem/${item.id}/split`, body).then((r) => (last = r));
    const unsplit = () =>
      post('/api/workitems/split/undo', last).then((r) => r.errors?.length && toast.error(`Couldn't undo all of the split of #${item.id}`, { description: r.errors[0] }));
    const fail = (verb) => (e) => toast.error(`Couldn't ${verb} #${item.id}`, { description: e.message });
    split().then(
      (r) => {
        onClose();
        const parts = [copies.length && `${copies.length} copied`, moves.length && `${moves.length} moved`, closing && `${closing} closed`].filter(Boolean);
        record(
          `Split #${item.id} into #${r.copy.id}`,
          { undo: () => unsplit().catch(fail('undo the split of')), redo: () => split().catch(fail('split')) },
          { title: `#${r.copy.id} split from #${item.id}`, description: [target.backlog ? 'In the backlog' : target.name, ...parts].join(' · ') },
        );
      },
      (e) => {
        setBusy(false);
        fail('split')(e);
      },
    );
  };

  const groups = [
    {
      heading: '',
      items: choices.map((i) => ({ value: i.path, label: i.name, right: i.timeFrame === 'current' ? 'current' : undefined, icon: <CalendarDays size={14} className="text-ink-3" />, it: i })),
    },
    { heading: '', items: [{ value: 'backlog', label: 'Backlog', icon: <Inbox size={14} className="text-ink-3" />, it: { backlog: true, name: 'the backlog' } }] },
  ];
  const input = 'h-8 min-w-0 flex-1 rounded-md border border-line bg-raised px-2 text-[13px] text-ink outline-none focus:border-accent';

  return (
    <Dialog.Content
      aria-describedby={undefined}
      // Closes only the dialog: the app's Escape would close the card behind it too.
      onEscapeKeyDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && submit()}
      className="fixed top-[8vh] left-1/2 z-[76] flex max-h-[84vh] w-[min(780px,calc(100vw-32px))] -translate-x-1/2 flex-col rounded-2xl border border-line-strong bg-raised p-6 shadow-2xl data-[state=open]:animate-rise max-md:top-4 max-md:max-h-[calc(100vh-32px)]"
    >
      <Dialog.Title className="font-display text-[22px] font-medium">Split #{item.id}</Dialog.Title>
      <p className="mt-1.5 flex min-w-0 items-baseline gap-1.5 text-[13px] text-ink-2">
        <span className="flex h-[1lh] shrink-0 items-center self-start">
          <TypeIcon type={item.type} size={11} />
        </span>
        <span className="min-w-0 truncate">{item.title}</span>
        {fromName && <span className="shrink-0 text-ink-3">· {fromName}</span>}
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="text-[12.5px] text-ink-3">Into</span>
        <Picker
          value={target?.backlog ? 'backlog' : target?.path}
          groups={groups}
          onSelect={(v) => setTarget(groups.flatMap((g) => g.items).find((i) => i.value === v)?.it || null)}
          placeholder="Search sprints..."
          width={300}
          triggerClassName="w-60"
          trigger={target ? <span className="text-ink">{target.backlog ? 'Backlog' : target.name}</span> : <span className="text-ink-3">Loading...</span>}
        />
        <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
          <input type="checkbox" checked={tags} onChange={(e) => setTags(e.target.checked)} className="accent-accent" />
          Copy tags
        </label>
        {!mainDone && (
          <Tip content={`Sets #${item.id} to ${closeState(item.type) || 'its finished state'}`}>
            <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
              <input type="checkbox" checked={closeMain} onChange={(e) => setCloseMain(e.target.checked)} className="accent-accent" />
              Close #{item.id}
            </label>
          </Tip>
        )}
      </div>

      <div className="mt-4 min-h-0 flex-1 overflow-y-auto pr-1">
        <SectionHead>New {item.type}</SectionHead>
        <div className="mt-1.5 flex min-w-0 items-center gap-3">
          <TypeIcon type={item.type} size={11} />
          <input value={mainTitle} onChange={(e) => setTitle(e.target.value)} aria-label="Title of the copy" maxLength={255} className={input} />
        </div>

        {(!detail || kids.length > 0) && (
          <>
            <div className="mt-5 flex items-baseline gap-3">
              <SectionHead className="flex-1">Children{detail && <span className="ml-1.5 font-mono font-normal normal-case tracking-normal">{kids.length}</span>}</SectionHead>
              {closable.length > 1 && (
                <label className={cx(closeCol, 'text-[12px] text-ink-3')}>
                  <input
                    type="checkbox"
                    checked={allClosed}
                    ref={(el) => el && (el.indeterminate = someClosed && !allClosed)}
                    onChange={() => closeAll(!allClosed)}
                    className="accent-accent"
                  />
                  Close all
                </label>
              )}
            </div>
            <div className="mt-1.5 space-y-1.5">
              {!detail && [0, 1, 2].map((n) => <Skeleton key={n} className="h-8 w-full" />)}
              {rows.map(({ c, action, title: t, close, canClose, all, along }) => (
                <div key={c.id}>
                  <div className="flex min-w-0 items-center gap-3">
                    {/* State, number and title share the title's baseline, typed or not. */}
                    <div className="flex min-w-0 flex-1 items-baseline gap-2">
                      <span className="flex w-24 shrink-0 items-baseline gap-1.5 text-[12px] text-ink-3">
                        <span className="flex h-[1lh] items-center">
                          <span className="size-2 rounded-full" style={{ background: types?.[c.type]?.states?.[c.state]?.color || 'var(--ink-3)' }} />
                        </span>
                        <span className="truncate">{c.state}</span>
                      </span>
                      <span className="w-14 shrink-0 font-mono text-[11.5px] text-ink-3">#{c.id}</span>
                      {action === 'copy' ? (
                        <input value={t} onChange={(e) => update(c.id, { title: e.target.value })} aria-label={`Title of the copy of #${c.id}`} maxLength={255} className={input} />
                      ) : (
                        <span className={cx('h-8 min-w-0 flex-1 truncate px-2 text-[13px] leading-8', action === 'leave' ? 'text-ink-3' : 'text-ink')}>{c.title}</span>
                      )}
                    </div>
                    <div role="radiogroup" aria-label={`What to do with #${c.id}`} className="flex shrink-0 gap-0.5 rounded-md bg-sunken p-0.5">
                      {ACTIONS.map((x) => (
                        <Tip key={x.id} content={x.tip}>
                          <button
                            type="button"
                            role="radio"
                            aria-checked={action === x.id}
                            onClick={() => update(c.id, { action: x.id })}
                            className={cx('rounded px-2 py-0.5 text-[11.5px]', action === x.id ? 'bg-raised text-ink shadow-sm' : 'text-ink-3 hover:text-ink')}
                          >
                            {x.label}
                          </button>
                        </Tip>
                      ))}
                    </div>
                    {canClose ? (
                      <Tip content={`Sets #${c.id} to ${closeState(c.type) || 'its finished state'}`}>
                        <label className={cx(closeCol, 'text-[12px] text-ink-2')}>
                          <input type="checkbox" checked={close} onChange={(e) => update(c.id, { close: e.target.checked })} className="accent-accent" />
                          Close
                        </label>
                      </Tip>
                    ) : (
                      <span className={closeCol} />
                    )}
                  </div>
                  {note(action, c, all, along) && <div className="mt-0.5 pl-[11rem] text-[11.5px] text-ink-3">{note(action, c, all, along)}</div>}
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="mt-4 flex items-center gap-2 border-t border-line pt-4">
        <span className="min-w-0 flex-1 text-[12.5px] leading-snug text-ink-2">{target && summary(item.type, copies.map((r) => r.c.type), moves.flatMap((r) => [r.c.type, ...(same(r.c.iterationPath, target.path) ? [] : r.along.map((g) => g.type))]), closing, closeMain && !mainDone, target)}</span>
        <Button variant="ghost" size="sm" className="ml-auto shrink-0" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" size="sm" className="shrink-0" disabled={!ready} onClick={submit}>
          {busy ? 'Splitting...' : 'Split'}
        </Button>
      </div>
    </Dialog.Content>
  );
}

/** "Task", "2 open Tasks", "3 items" (of mixed types): a child's own items, for its note. */
function nounFor(list, adj = '') {
  const types = new Set(list.map((g) => g.type));
  const one = types.size === 1 ? [...types][0] : 'item';
  const a = adj ? `${adj} ` : '';
  return list.length === 1 ? `${a}${one}` : `${list.length} ${a}${plural(one)}`;
}

/** What happens to a child's own items: a moved one takes its open work along, a copied one's stay with it. */
function note(action, c, all, along) {
  if (action === 'move' && along.length) return `Its ${nounFor(along, 'open')} ${along.length > 1 ? 'go' : 'goes'} along`;
  if (action === 'copy' && all.length) return `Its ${nounFor(all)} ${all.length > 1 ? 'stay' : 'stays'} with #${c.id}`;
  return null;
}

/** "a User Story and 2 Tasks", from a list of types. */
function kinds(types) {
  const counts = new Map();
  for (const t of types) counts.set(t, (counts.get(t) || 0) + 1);
  const parts = [...counts].map(([t, n]) => (n === 1 ? `${/^[aeio]/i.test(t) ? 'an' : 'a'} ${t}` : `${n} ${plural(t)}`));
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
}

/** What the split does, as a sentence: "Adds a User Story and 2 Tasks to Sprint 27, moves a Task there, and closes 3 originals." */
function summary(type, copied, moved, closing, closesMain, target) {
  const steps = [`Adds ${kinds([type, ...copied])} to ${target.backlog ? 'the backlog' : target.name}`];
  if (moved.length) steps.push(`moves ${kinds(moved)} there`);
  if (closing) steps.push(`closes ${closing > 1 ? `${closing} originals` : closesMain ? 'the original' : 'one original'}`);
  return `${steps.length > 2 ? `${steps.slice(0, -1).join(', ')}, and ${steps.at(-1)}` : steps.join(' and ')}.`;
}

const SectionHead = ({ className, children }) => <div className={cx('text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-3', className)}>{children}</div>;

// The Close column: each original's box, with Close all above them.
const closeCol = 'flex w-20 shrink-0 items-center gap-1.5';
