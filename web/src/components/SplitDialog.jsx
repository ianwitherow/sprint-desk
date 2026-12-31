import { forwardRef, useMemo, useState, useSyncExternalStore } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { CalendarDays, Inbox, Pencil } from 'lucide-react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { api, useItems, useIterations, useWorkItem } from '../lib/api.js';
import { record } from '../lib/undo.js';
import { useLeaveGuard } from '../lib/unsaved.js';
import { cx } from '../lib/util.js';
import { finishState } from '../lib/workflow.js';
import { refreshWork } from './ChangeType.jsx';
import { plural } from './ParentPicker.jsx';
import { Picker } from './Picker.jsx';
import { ItemHierarchy } from './SprintPane.jsx';
import { AppContext, Button, ItemLink, Skeleton, Tip, TypeIcon, useApp, useLinger, CloseX } from './ui.jsx';
import { DiscardBar } from './Unsaved.jsx';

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
  const shown = useLinger(item);
  return (
    <Dialog.Root open={!!item && !readOnly} onOpenChange={(o) => !o && set(null)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[75] bg-black/50 backdrop-blur-[2px] data-[state=closed]:animate-fade-out" />
        {shown && <SplitForm key={shown.id} item={shown} onClose={() => set(null)} />}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// Its ref reaches Dialog.Content, so Radix can wait for the closing animation before unmounting it.
const SplitForm = forwardRef(function SplitForm({ item, onClose }, ref) {
  const app = useApp();
  const { team, types, config } = app;
  const qc = useQueryClient();
  const detail = useWorkItem(item.id).data;
  const iterations = useIterations(team).data;
  const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
  const its = iterations || [];
  const fromIdx = its.findIndex((i) => same(i.path, item.iterationPath));
  const curIdx = its.findIndex((i) => i.timeFrame === 'current');
  // In none of the team's sprints but above them (the team's or project's root iteration): the backlog, which has no
  // sprint name to show or to swap in titles.
  const inBacklog = fromIdx < 0 && !!item.iterationPath && its.some((i) => i.path.toLowerCase().startsWith(`${item.iterationPath.toLowerCase()}\\`));
  const fromName = fromIdx >= 0 ? its[fromIdx].name : inBacklog ? null : item.iterationPath?.split('\\').pop();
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
  // "Split from" and "split into" comments on the copy and the original.
  const [comment, setComment] = useState(true);
  const [plan, setPlan] = useState({});
  // Edit titles: every child's title becomes editable, so moved and left ones can be renamed too.
  const [editAll, setEditAll] = useState(false);
  const [busy, setBusy] = useState(false);
  // Anything changed: Esc, a click outside or opening an item from in here asks first (Cancel doesn't).
  const leave = useLeaveGuard((title != null || Object.keys(plan).length > 0 || !!targetPick || editAll || !closeMain || !tags || !comment) && !busy, onClose);
  // Opening an item from in here (a number, its hover, its menu) shows its card, which sits under the dialog: close first.
  const { guard } = leave;
  const scoped = useMemo(
    () => ({ ...app, openItem: (id) => guard(() => (onClose(), app.openItem(id))), showInTree: app.showInTree && ((id) => guard(() => (onClose(), app.showInTree(id)))) }),
    [app, onClose, guard],
  );
  const mainDone = isDone(detail || item);
  // A title that names the sprint gets the new one; any other keeps its name.
  const mainTitle = title ?? swapSprint(item.title, fromName, toName) ?? item.title;
  // A child's row: what's picked, else the default. Open work named for the sprint is copied (recurring work, renamed);
  // other open work moves, as Split! does; finished work stays.
  const row = (c) => {
    const p = plan[c.id] || {};
    const done = isDone(c);
    const action = p.action ?? (done ? 'leave' : findSprint(c.title, fromName) ? 'copy' : 'move');
    // A copy needs a title; a moved or left child keeps its own unless Edit titles is on.
    const renaming = action !== 'copy' && editAll;
    return {
      action,
      done,
      renaming,
      editable: action === 'copy' || renaming,
      title: action === 'copy' ? (p.title ?? swapSprint(c.title, fromName, toName) ?? c.title) : renaming ? (p.rename ?? c.title) : c.title,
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
  const renames = rows.filter((r) => r.renaming && r.title.trim() && r.title.trim() !== r.c.title);
  const firstRename = rows.find((r) => r.renaming)?.c.id;
  // Keep titles puts back any a rename changed.
  const toggleEdit = () => {
    if (editAll) setPlan((p) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, { ...v, rename: undefined }])));
    setEditAll(!editAll);
  };
  const ready = !!detail && !!target && mainTitle.trim() && rows.every((r) => !r.editable || r.title.trim()) && !busy;

  const submit = () => {
    if (!ready) return;
    setBusy(true);
    const body = {
      team,
      iteration: target.backlog ? 'backlog' : target.path,
      title: mainTitle.trim(),
      close: closeMain && !mainDone ? closeState(item.type) : null,
      tags,
      note: comment,
      children: rows.map((r) => ({ id: r.c.id, action: r.action, title: r.action === 'copy' || renames.includes(r) ? r.title.trim() : null, close: r.close ? closeState(r.c.type) : null })),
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
        if (r.noteError) toast.error(`Split #${item.id}, but couldn't add the comments`, { description: r.noteError });
        const parts = [copies.length && `${copies.length} copied`, moves.length && `${moves.length} moved`, renames.length && `${renames.length} renamed`, closing && `${closing} closed`].filter(Boolean);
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
      ref={ref}
      aria-describedby={undefined}
      // Closes only the dialog: the app's Escape would close the card behind it too.
      onEscapeKeyDown={(e) => (e.stopPropagation(), leave.escape(e))}
      onInteractOutside={leave.hold}
      // The dialog itself takes focus, not its first link (the item, which Enter would open), so Ctrl+Enter still splits.
      onOpenAutoFocus={(e) => (e.preventDefault(), e.currentTarget.focus())}
      onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && submit()}
      className="fixed top-[8vh] left-1/2 z-[76] flex outline-none max-h-[calc(92vh-16px)] w-[min(780px,calc(100vw-32px))] -translate-x-1/2 flex-col rounded-2xl border border-line-strong bg-raised p-6 shadow-2xl data-[state=open]:animate-rise max-md:top-4 max-md:max-h-[calc(100vh-32px)] data-[state=closed]:animate-sink"
    >
      <AppContext.Provider value={scoped}>
        {/* The item beside the heading, on its baseline. */}
        <div className="flex min-w-0 items-baseline gap-4 pr-9">
          <Dialog.Title className="shrink-0 font-display text-[22px] font-medium">Split #{item.id}</Dialog.Title>
          <p className="flex min-w-0 items-baseline gap-3">
            <ItemLink item={detail || item} iconSize={13} tip={<ItemHierarchy item={detail || item} />} className="min-w-0 text-[16px] font-medium text-ink" />
            {/* Where it is now, marked as Into marks where it goes. */}
            {(fromName || inBacklog) && (
              <span className="flex shrink-0 items-baseline gap-1 text-[13px] text-ink-3">
                <span className="flex h-[1lh] items-center self-start">{inBacklog ? <Inbox size={12} /> : <CalendarDays size={12} />}</span>
                {inBacklog ? 'Backlog' : fromName}
              </span>
            )}
          </p>
        </div>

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
          <Tip content={`"Split from #${item.id}" on the copy, "Split into" on #${item.id}`}>
            <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
              <input type="checkbox" checked={comment} onChange={(e) => setComment(e.target.checked)} className="accent-accent" />
              Add comments
            </label>
          </Tip>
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
              <div className="mt-5 flex items-baseline">
                {/* As wide as the number column, so Edit titles starts where the titles do (number + gap + the title's padding). */}
                <SectionHead className="min-w-[5.5rem] shrink-0 pr-1.5">Children{detail && <span className="ml-1.5 font-mono font-normal normal-case tracking-normal">{kids.length}</span>}</SectionHead>
                {/* Over the titles it opens up; Close all, the list's other control for every row, sits over its column. */}
                {(editAll || rows.some((r) => r.action !== 'copy')) && (
                  <button type="button" onClick={toggleEdit} className="inline-flex items-baseline gap-1 text-[12px] text-ink-3 underline-offset-2 hover:text-ink hover:underline">
                    <span className="flex h-[1lh] items-center self-start">
                      <Pencil size={11} />
                    </span>
                    {editAll ? 'Keep titles' : 'Edit titles'}
                  </button>
                )}
                <span className="flex-1" />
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
                {rows.map(({ c, action, title: t, close, canClose, editable, renaming, all, along }) => (
                  <div key={c.id}>
                    <div className="flex min-w-0 items-center gap-3">
                      {/* Number, title and state share the title's baseline, typed or not. */}
                      <div className="flex min-w-0 flex-1 items-baseline gap-2">
                        {/* Type and number are the item: hover for where it sits, click for its card, right-click or Ctrl+click as anywhere. */}
                        <span className="w-[4.5rem] shrink-0">
                          <ItemLink item={c} iconSize={11} tip={<ItemHierarchy item={c} />} className="font-mono text-[11.5px] text-ink-3 hover:text-ink">
                            #{c.id}
                          </ItemLink>
                        </span>
                        {editable ? (
                          <input
                            value={t}
                            onChange={(e) => update(c.id, action === 'copy' ? { title: e.target.value } : { rename: e.target.value })}
                            aria-label={action === 'copy' ? `Title of the copy of #${c.id}` : `New title for #${c.id}`}
                            maxLength={255}
                            autoFocus={renaming && c.id === firstRename}
                            className={input}
                          />
                        ) : (
                          <span className={cx('h-8 min-w-0 flex-1 truncate px-2 text-[13px] leading-8', action === 'leave' ? 'text-ink-3' : 'text-ink')}>{c.title}</span>
                        )}
                        <span className="flex w-24 shrink-0 pl-1 items-baseline gap-1.5 text-[12px] text-ink-3">
                          <span className="flex h-[1lh] items-center">
                            <span className="size-2 rounded-full" style={{ background: types?.[c.type]?.states?.[c.state]?.color || 'var(--ink-3)' }} />
                          </span>
                          <span className="truncate">{c.state}</span>
                        </span>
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
                    {note(action, c, all, along) && <div className="mt-0.5 pl-[5.5rem] text-[11.5px] text-ink-3">{note(action, c, all, along)}</div>}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        {leave.asking ? (
          <DiscardBar className="mt-4 pt-4" onKeep={leave.keep} onDiscard={leave.discard} />
        ) : (
        <div className="mt-4 flex items-center gap-2 border-t border-line pt-4">
          <span className="min-w-0 flex-1 text-[12.5px] leading-snug text-ink-2">{target && summary(item.type, copies.map((r) => r.c.type), moves.flatMap((r) => [r.c.type, ...(same(r.c.iterationPath, target.path) ? [] : r.along.map((g) => g.type))]), closing, closeMain && !mainDone, target, renames.length)}</span>
          <Button variant="ghost" size="sm" className="ml-auto shrink-0" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" size="sm" className="shrink-0" disabled={!ready} onClick={submit}>
            {busy ? 'Splitting...' : 'Split'}
          </Button>
        </div>
        )}
      </AppContext.Provider>
      {/* Last, so opening focuses the dialog's own first control rather than this. */}
      <CloseX onClick={() => leave.guard()} className="absolute top-6 right-4" />
    </Dialog.Content>
  );
});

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
function summary(type, copied, moved, closing, closesMain, target, renamed = 0) {
  const steps = [`Adds ${kinds([type, ...copied])} to ${target.backlog ? 'the backlog' : target.name}`];
  if (moved.length) steps.push(`moves ${kinds(moved)} there`);
  if (renamed) steps.push(`renames ${renamed > 1 ? `${renamed} items` : 'one'}`);
  if (closing) steps.push(`closes ${closing > 1 ? `${closing} originals` : closesMain ? 'the original' : 'one original'}`);
  return `${steps.length > 2 ? `${steps.slice(0, -1).join(', ')}, and ${steps.at(-1)}` : steps.join(' and ')}.`;
}

const SectionHead = ({ className, children }) => <div className={cx('text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-3', className)}>{children}</div>;

// The Close column: each original's box, with Close all above them.
const closeCol = 'flex w-20 shrink-0 items-center gap-1.5';
