import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Check, Pencil, Plus, RotateCcw, Trash2, TriangleAlert, X } from 'lucide-react';
import { useSaveConfig } from '../lib/api.js';
import { cx } from '../lib/util.js';
import { columnIndex, defaultColumns, extraMenuStates, finishState, parkState, quickStates, startState, targetState, workflowColumns } from '../lib/workflow.js';
import { BEFORE, STARTED, automations, ruleStateFor } from '../lib/automations.js';
import { toast } from 'sonner';
import { Button, IconButton, Tip, Truncate, TypeIcon, useApp } from './ui.jsx';

const CATEGORY_ORDER = ['Proposed', 'InProgress', 'Resolved', 'Completed', 'Removed'];
const CATEGORY_LABEL = { Proposed: 'Not started', InProgress: 'In progress', Resolved: 'Resolved', Completed: 'Completed', Removed: 'Removed' };
const SHOWN_TYPES = ['User Story', 'Product Backlog Item', 'Requirement', 'Bug', 'Task'];

/** Every state across the work types, grouped by ADO category, with which types use it. */
function useAllStates(types) {
  return useMemo(() => {
    const m = new Map();
    for (const [type, t] of Object.entries(types || {})) {
      for (const [name, s] of Object.entries(t.states || {})) {
        if (!m.has(name)) m.set(name, { name, color: s.color, category: s.category, types: [] });
        m.get(name).types.push(type);
      }
    }
    const list = [...m.values()].sort((a, b) => CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category));
    return CATEGORY_ORDER.map((c) => ({ category: c, states: list.filter((s) => s.category === c) })).filter((g) => g.states.length);
  }, [types]);
}

/** Adds a state to a column. Only states no column has yet are offered: a state lives in one column. */
function StatePicker({ groups, used, onToggle }) {
  const open = groups.map((g) => ({ ...g, states: g.states.filter((s) => !used.has(s.name)) })).filter((g) => g.states.length);
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" className="inline-flex h-6 items-center gap-1 rounded-md border border-dashed border-line-strong px-2 text-[11.5px] text-ink-3 hover:text-ink">
          <Plus size={12} /> State
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} className="z-[80] max-h-[340px] w-[280px] overflow-y-auto rounded-xl border border-line-strong bg-raised p-1.5 shadow-2xl data-[state=open]:animate-rise">
          {!open.length && <div className="px-2 py-2 text-[12px] text-ink-3">Every state is already in a column.</div>}
          {open.map((g) => (
            <div key={g.category} className="pb-1">
              <div className="px-2 pt-1.5 pb-1 text-[10.5px] font-semibold tracking-[0.1em] text-ink-3 uppercase">{CATEGORY_LABEL[g.category] || g.category}</div>
              {g.states.map((s) => {
                return (
                  <button
                    key={s.name}
                    type="button"
                    onClick={() => onToggle(s.name)}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] hover:bg-hover"
                  >
                    <span className="size-2 shrink-0 rounded-full" style={{ background: s.color }} />
                    <Truncate className="min-w-0 flex-1">{s.name}</Truncate>
                    <Truncate className="text-[11px] text-ink-3">{s.types.filter((t) => SHOWN_TYPES.includes(t)).join(', ')}</Truncate>
                  </button>
                );
              })}
            </div>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const clean = (cols) => cols.map((c) => ({ name: c.name.trim(), states: c.states })).filter((c) => c.name && c.states.length);

/** Settings > Board. Column edits are a draft until Save in the Settings footer; `onDirty` tells the dialog how to save or discard them. */
export function BoardSettings({ config, onDirty }) {
  const { types } = useApp();
  const groups = useAllStates(types);
  const save = useSaveConfig();
  const [saved, setSaved] = useState(() => (config.boardColumns?.length ? config.boardColumns : defaultColumns(types)));
  const [cols, setCols] = useState(saved);
  const latest = useRef(cols);
  latest.current = cols;
  const dirty = JSON.stringify(clean(cols)) !== JSON.stringify(clean(saved));
  useEffect(() => {
    onDirty?.(
      dirty
        ? {
            // Resolves once stored, throws if it couldn't be: Settings closes only after a save that worked.
            save: async () => {
              const next = clean(latest.current);
              await save.mutateAsync({ boardColumns: next });
              setSaved(next);
              setCols(next);
              toast.success('Board columns saved');
            },
            discard: () => setCols(saved),
          }
        : null,
    );
  }, [dirty, cols, saved]);
  useEffect(() => () => onDirty?.(null), []);

  const update = (i, patch) => setCols((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const moveCol = (i, d) =>
    setCols((cs) => {
      const next = [...cs];
      [next[i], next[i + d]] = [next[i + d], next[i]];
      return next;
    });
  const toggleState = (i, name) => update(i, { states: cols[i].states.includes(name) ? cols[i].states.filter((s) => s !== name) : [...cols[i].states, name] });
  const colorOf = (name) => groups.flatMap((g) => g.states).find((s) => s.name === name)?.color || '#8a8f98';
  // Which state each type would land in, so a "Done" column holding Done and Closed shows Story → Done, Task → Closed.
  const landing = (c) =>
    SHOWN_TYPES.filter((t) => types?.[t])
      .map((t) => [t, targetState(c, { type: t }, types)])
      .filter(([, s]) => s);

  // The first column holding each state: items in that state show there, so a copy in a later column does nothing.
  const used = useMemo(() => {
    const m = new Map();
    cols.forEach((c, i) => c.states.forEach((st) => !m.has(st) && m.set(st, i)));
    return m;
  }, [cols]);
  const inColumns = (st) => cols.flatMap((c, i) => (c.states.includes(st) ? [i] : []));
  // States the board's work types have that no column lists (Removed ones aside: those items never show). Their items
  // fall back to the last column holding a state of the same category, if any.
  const missing = groups
    .flatMap((g) => g.states)
    .filter((st) => st.category !== 'Removed' && !used.has(st.name) && st.types.some((t) => SHOWN_TYPES.includes(t)))
    .map((st) => {
      const at = columnIndex(cols, { type: st.types.find((t) => SHOWN_TYPES.includes(t)), state: st.name }, types);
      return { ...st, fallsTo: at >= 0 ? cols[at].name : null };
    });
  // One column open for editing at a time; the rest are a read-only list.
  const [editing, setEditing] = useState(null);
  const open = editing != null && editing < cols.length ? editing : null;
  const nameRef = useRef(null);
  const moveTo = (i, d) => (moveCol(i, d), setEditing(i + d));
  const remove = (i) => (setCols((cs) => cs.filter((_, j) => j !== i)), setEditing(null));
  const add = () => {
    setCols((cs) => [...cs, { name: 'New column', states: [] }]);
    setEditing(cols.length);
    setTimeout(() => nameRef.current?.select());
  };
  // A state in more than one column: items in it show in the first, so the others are dead weight.
  const alsoIn = (s, i) => inColumns(s).filter((j) => j !== i);
  const dupTip = (s, i) =>
    `Also in ${alsoIn(s, i).map((j) => cols[j].name || 'another column').join(', ')}. It only shows in ${cols[used.get(s)].name || 'the first one'}.`;

  return (
    <div className="space-y-3">
      <p className="text-[12px] leading-relaxed text-ink-3">
        Columns for the Board and each item's state menu. Click one to change it.
      </p>
      <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-panel">
        {cols.map((c, i) => {
          if (i !== open) {
            return (
              <button
                key={i}
                type="button"
                onClick={() => setEditing(i)}
                aria-label={`Edit the ${c.name || 'unnamed'} column`}
                className="group flex min-h-10 w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-hover"
              >
                {/* The number, name and states are different sizes: they share a baseline. */}
                <span className="flex min-w-0 flex-1 items-baseline gap-3">
                  <span className="w-4 shrink-0 text-right font-mono text-[11px] text-ink-3 tabular-nums">{i + 1}</span>
                  <span className="w-[140px] shrink-0 truncate text-[13px] font-medium text-ink">{c.name || 'Unnamed'}</span>
                  <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-0.5 text-[12px] text-ink-2">
                    {c.states.length ? (
                      c.states.map((st) => {
                        const label = (
                          <span key={st} className={cx('whitespace-nowrap', alsoIn(st, i).length && 'text-warn')}>
                            <span className="mr-1.5 inline-block size-1.5 rounded-full align-middle" style={{ background: colorOf(st) }} />
                            {st}
                          </span>
                        );
                        return alsoIn(st, i).length ? (
                          <Tip key={st} content={dupTip(st, i)}>
                            {label}
                          </Tip>
                        ) : (
                          label
                        );
                      })
                    ) : (
                      <span className="text-warn">No states yet</span>
                    )}
                  </span>
                </span>
                <Pencil size={13} className="shrink-0 text-ink-3 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
              </button>
            );
          }
          const lands = landing(c);
          return (
            <div key={i} className="bg-raised/60 p-3">
              <div className="flex items-center gap-2">
                <input
                  ref={nameRef}
                  autoFocus
                  aria-label={`Column ${i + 1} name`}
                  value={c.name}
                  onChange={(e) => update(i, { name: e.target.value })}
                  onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), setEditing(null))}
                  className="h-8 min-w-0 flex-1 rounded-lg border border-line-strong bg-panel px-2.5 text-[13px] font-medium outline-none focus:border-accent-text"
                />
                <IconButton label="Move up" disabled={i === 0} onClick={() => moveTo(i, -1)}>
                  <ArrowUp size={14} />
                </IconButton>
                <IconButton label="Move down" disabled={i === cols.length - 1} onClick={() => moveTo(i, 1)}>
                  <ArrowDown size={14} />
                </IconButton>
                <IconButton label="Remove column" onClick={() => remove(i)}>
                  <Trash2 size={14} />
                </IconButton>
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {c.states.map((st) => {
                  const chip = (
                    <span
                      key={st}
                      className={cx('inline-flex h-6 items-center gap-1.5 rounded-md border pr-1 pl-2 text-[11.5px]', alsoIn(st, i).length ? 'border-warn/50 bg-warn-soft text-ink' : 'border-line bg-panel text-ink-2')}
                    >
                      <span className="size-1.5 rounded-full" style={{ background: colorOf(st) }} />
                      {st}
                      <button type="button" aria-label={`Remove ${st}`} onClick={() => toggleState(i, st)} className="rounded p-0.5 text-ink-3 hover:text-ink">
                        <X size={11} />
                      </button>
                    </span>
                  );
                  return alsoIn(st, i).length ? (
                    <Tip key={st} content={dupTip(st, i)}>
                      {chip}
                    </Tip>
                  ) : (
                    chip
                  );
                })}
                <StatePicker groups={groups} used={used} onToggle={(name) => toggleState(i, name)} />
              </div>
              <div className="mt-2.5 flex items-baseline gap-3">
                <span className="min-w-0 flex-1 text-[11.5px] text-ink-3">
                  {!c.states.length
                    ? "A column needs at least one state; one without any isn't saved."
                    : lands.length > 0 && <>Moving here sets {lands.map(([t, st]) => `${t} → ${st}`).join(' · ')}</>}
                </span>
                <Button size="sm" onClick={() => setEditing(null)}>
                  Done
                </Button>
              </div>
            </div>
          );
        })}
      </div>
      {missing.length > 0 && (
        <div className="rounded-xl border border-warn/40 bg-warn-soft/60 p-2.5">
          <div className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
            <TriangleAlert size={13} className="text-warn" />
            {missing.length === 1 ? 'A state is in no column' : `${missing.length} states are in no column`}
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {missing.map((st) => (
              <Tip key={st.name} content={`${st.types.filter((t) => SHOWN_TYPES.includes(t)).join(', ')}. ${st.fallsTo ? `Shows in ${st.fallsTo}.` : "Doesn't show on the board."}`}>
                <span className="inline-flex h-6 items-center gap-1.5 rounded-md border border-line bg-raised px-2 text-[11.5px] text-ink-2">
                  <span className="size-1.5 rounded-full" style={{ background: st.color }} />
                  {st.name}
                  <span className="text-ink-3">{st.fallsTo ? `→ ${st.fallsTo}` : '→ hidden'}</span>
                </span>
              </Tip>
            ))}
          </div>
          <p className="mt-2 text-[11.5px] text-ink-3">Add them to a column with + State.</p>
        </div>
      )}
      <div className="flex items-center gap-2">
        <Button size="sm" onClick={add}>
          <Plus size={14} /> Add column
        </Button>
        <button
          type="button"
          onClick={() => (setCols(defaultColumns(types)), setEditing(null))}
          className="ml-auto inline-flex items-center gap-1.5 text-[12px] text-ink-3 hover:text-ink"
        >
          <RotateCcw size={12} /> Reset to defaults
        </button>
      </div>
      <label className="flex items-start gap-3 border-t border-line pt-4 text-[12.5px] text-ink-2">
        <input type="checkbox" checked={!!config.usePriority} onChange={(e) => save.mutate({ usePriority: e.target.checked })} className="mt-0.5 accent-[var(--accent)]" />
        <span>
          <span className="text-ink">Use Priority</span>
          <span className="mt-1 block text-[12px] text-ink-3">
            For teams that set Priority (1 urgent to 4 nice to have). Off, Sprint Desk shows nothing about it.
          </span>
        </span>
      </label>
      <label className="flex items-start gap-3 text-[12.5px] text-ink-2">
        <input type="checkbox" checked={!!config.useStoryPoints} onChange={(e) => save.mutate({ useStoryPoints: e.target.checked })} className="mt-0.5 accent-[var(--accent)]" />
        <span>
          <span className="text-ink">Use story points</span>
          <span className="mt-1 block text-[12px] text-ink-3">Points on stories and bugs, and points done in the sprint. Off, Sprint Desk shows nothing about them.</span>
        </span>
      </label>
    </div>
  );
}

/**
 * The extra states in item state menus, below one state per column: any state some type has that its column states
 * don't already offer. Saved as soon as one is picked; until then the parked states are the extras.
 */
function MenuExtras({ config }) {
  const { types } = useApp();
  const save = useSaveConfig();
  const groups = useAllStates(types);
  const cols = workflowColumns(config, types);
  const picked = extraMenuStates(config);
  const options = groups
    .flatMap((g) => g.states)
    .filter((st) => st.types.some((t) => !quickStates(cols, types, t).includes(st.name)));
  if (!options.length) return null;
  const toggle = (s) => save.mutate({ menuStates: picked.includes(s) ? picked.filter((x) => x !== s) : [...picked, s] });
  return (
    <div className="border-t border-line pt-4 text-[12.5px] text-ink-2">
      <div>State menu also offers</div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {options.map((s) => {
          const on = picked.includes(s.name);
          return (
            <button
              key={s.name}
              type="button"
              aria-pressed={on}
              onClick={() => toggle(s.name)}
              className={cx(
                'inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] transition-colors',
                on ? 'border-accent-text/50 bg-accent-soft text-accent-text' : 'border-line-strong bg-panel text-ink-2 hover:border-ink-3 hover:text-ink',
              )}
            >
              {on ? <Check size={12} /> : <span className="size-1.5 rounded-full" style={{ background: s.color }} />}
              {s.name}
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-[12px] text-ink-3">Below one state per Board column.</p>
    </div>
  );
}

/** Settings > Workflow: how items move through states. Saved as soon as they change. */
export function WorkflowSettings({ config }) {
  const { types } = useApp();
  const save = useSaveConfig();
  // Each type the team has, for its own started and finished states.
  const finishTypes = SHOWN_TYPES.filter((t) => types?.[t]);
  return (
    <div className="space-y-4 [&>*:first-child]:border-t-0 [&>*:first-child]:pt-0">
      <div className="border-t border-line pt-4 text-[12.5px] text-ink-2">
        <div>Started work goes to</div>
        <div className="mt-2 grid max-w-[440px] grid-cols-[minmax(0,auto)_minmax(0,1fr)] items-center gap-x-3 gap-y-2">
          {finishTypes
            .filter((t) => Object.values(types[t].states).some((v) => v.category === 'InProgress'))
            .map((t) => (
              <Fragment key={t}>
                <span className="flex min-w-0 items-center gap-1.5">
                  <TypeIcon type={t} size={12} tip={false} />
                  <Truncate>{t}</Truncate>
                </span>
                <select
                  aria-label={`Started state for ${t}`}
                  value={startState(config, types, t) || ''}
                  onChange={(e) => save.mutate({ startStates: { ...(config.startStates || {}), [t]: e.target.value } })}
                  className="h-8 rounded-lg border border-line-strong bg-panel px-2 text-[12.5px] text-ink outline-none focus:border-accent-text"
                >
                  {Object.entries(types[t].states)
                    .filter(([, v]) => v.category === 'InProgress')
                    .map(([s]) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                </select>
              </Fragment>
            ))}
        </div>
        <p className="mt-2 text-[12px] text-ink-3">Where a New item goes when you start it.</p>
      </div>
      <div className="border-t border-line pt-4 text-[12.5px] text-ink-2">
        <div>Finished work goes to</div>
        <div className="mt-2 grid max-w-[440px] grid-cols-[minmax(0,auto)_minmax(0,1fr)] items-center gap-x-3 gap-y-2">
          {finishTypes.map((t) => (
            <Fragment key={t}>
              <span className="flex min-w-0 items-center gap-1.5">
                <TypeIcon type={t} size={12} tip={false} />
                <Truncate>{t}</Truncate>
              </span>
              <select
                aria-label={`Finished state for ${t}`}
                value={finishState(config, types, t) || ''}
                onChange={(e) => save.mutate({ finishStates: { ...(config.finishStates || {}), [t]: e.target.value } })}
                className="h-8 rounded-lg border border-line-strong bg-panel px-2 text-[12.5px] text-ink outline-none focus:border-accent-text"
              >
                {!finishState(config, types, t) && <option value="">Not set</option>}
                {/* Every state the type has in Azure DevOps, in its workflow order; Removed isn't finishing anything. */}
                {Object.entries(types[t].states)
                  .filter(([, v]) => v.category !== 'Removed')
                  .map(([s]) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
              </select>
            </Fragment>
          ))}
        </div>
        <p className="mt-2 text-[12px] text-ink-3">The Now card's Mark done button and Claude both use these when work is finished.</p>
      </div>
      <ParkedStates config={config} />
      <MenuExtras config={config} />
    </div>
  );
}

/**
 * States that pause work (Hold, Blocked): counted as open everywhere, even when Azure DevOps files them under Removed.
 * The server applies them to the state data, so the types and the lists loaded with them are fetched again.
 */
function ParkedStates({ config }) {
  const { types } = useApp();
  const save = useSaveConfig();
  const qc = useQueryClient();
  const parked = config.parkedStates || [];
  const parkTypes = SHOWN_TYPES.filter((t) => Object.values(types?.[t]?.states || {}).some((v) => v.parked));
  // Anything but not started, finished, and Removed itself, by Azure DevOps' own category.
  const options = useMemo(() => {
    const out = new Map();
    for (const t of Object.values(types || {}))
      for (const [s, v] of Object.entries(t.states || {})) {
        const cat = v.adoCategory || v.category;
        if (!['Proposed', 'Completed'].includes(cat) && s !== 'Removed' && !out.has(s)) out.set(s, { name: s, color: v.color, order: CATEGORY_ORDER.indexOf(cat) });
      }
    return [...out.values()].sort((a, b) => b.order - a.order);
  }, [types]);
  const toggle = (s) =>
    save.mutate(
      { parkedStates: parked.includes(s) ? parked.filter((x) => x !== s) : [...parked, s] },
      { onSuccess: () => ['types', 'sprint', 'items', 'carryover'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })) },
    );
  return (
    <div className="border-t border-line pt-4 text-[12.5px] text-ink-2">
      <div>Parked</div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {options.map((s) => {
          const on = parked.includes(s.name);
          return (
            <button
              key={s.name}
              type="button"
              aria-pressed={on}
              onClick={() => toggle(s.name)}
              className={cx(
                'inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] transition-colors',
                on ? 'border-accent-text/50 bg-accent-soft text-accent-text' : 'border-line-strong bg-panel text-ink-2 hover:border-ink-3 hover:text-ink',
              )}
            >
              {on ? <Check size={12} /> : <span className="size-1.5 rounded-full" style={{ background: s.color }} />}
              {s.name}
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-[12px] text-ink-3">Paused, not finished: parked work stays open everywhere, and Resume starts it again.</p>
      {parkTypes.length > 0 && (
        <>
          <div className="mt-4">Park moves work to</div>
          <div className="mt-2 grid max-w-[440px] grid-cols-[minmax(0,auto)_minmax(0,1fr)] items-center gap-x-3 gap-y-2">
            {parkTypes.map((t) => (
              <Fragment key={t}>
                <span className="flex min-w-0 items-center gap-1.5">
                  <TypeIcon type={t} size={12} tip={false} />
                  <Truncate>{t}</Truncate>
                </span>
                <select
                  aria-label={`Parked state for ${t}`}
                  value={parkState(config, types, t) || ''}
                  onChange={(e) => save.mutate({ parkTo: { ...(config.parkTo || {}), [t]: e.target.value } })}
                  className="h-8 rounded-lg border border-line-strong bg-panel px-2 text-[12.5px] text-ink outline-none focus:border-accent-text"
                >
                  {Object.keys(types[t].states)
                    .filter((s) => types[t].states[s].parked)
                    .map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                </select>
              </Fragment>
            ))}
          </div>
          <p className="mt-2 text-[12px] text-ink-3">For Park on an item's panel and its right-click menu.</p>
        </>
      )}
    </div>
  );
}

const RULES = [
  { key: 'timerStart', label: 'A timer starts on it' },
  { key: 'intoNow', label: 'It goes into Now' },
  { key: 'intoNext', label: 'It goes into Up next' },
];
const selectBox = 'h-8 w-full rounded-lg border border-line-strong bg-panel px-2 text-[12.5px] text-ink outline-none focus:border-accent-text disabled:opacity-50';
const DESK_TYPES = [...SHOWN_TYPES, 'Feature', 'Epic'];

/** Settings > Automations: state changes made for you as work moves around the Desk. Saved as soon as they change. */
export function AutomationSettings({ config }) {
  const { types } = useApp();
  const save = useSaveConfig();
  const rules = automations(config);
  const deskTypes = DESK_TYPES.filter((t) => types?.[t]);
  const set = (key, value) => save.mutate({ automations: { ...(config.automations || {}), [key]: value } });
  // The states the Desk's types have, by category. New is left out of the forward rules: everything starts there.
  const statesIn = (category) => {
    const out = [];
    for (const t of deskTypes) for (const [s, v] of Object.entries(types[t].states)) if (v.category === category && !out.includes(s)) out.push(s);
    return out;
  };
  const notStarted = statesIn('Proposed');
  const firstOnly = (s) => deskTypes.every((t) => !types[t].states[s] || Object.keys(types[t].states)[0] === s);
  const groups = [
    { label: 'Not started', states: notStarted.filter((s) => !firstOnly(s)) },
    { label: 'In progress', states: statesIn('InProgress') },
  ].filter((g) => g.states.length);
  // What a target means per type: "In Progress: User Story, Bug · Active: Feature", or which types lack it.
  const appliesTo = (target) => {
    if (!target || target === BEFORE) return null;
    const by = new Map();
    const without = [];
    for (const t of deskTypes) {
      const s = ruleStateFor(config, types, target, t);
      if (s) by.set(s, [...(by.get(s) || []), t]);
      else without.push(t);
    }
    if (target === STARTED) return [...by].map(([s, ts]) => `${s}: ${ts.join(', ')}`).join(' · ');
    if (!by.size) return `None of your types have ${target}, so this does nothing.`;
    return without.length ? `${without.join(', ')} ${without.length === 1 ? "doesn't" : "don't"} have ${target}, so ${without.length === 1 ? "it's" : "they're"} left alone.` : null;
  };
  // A saved state the types no longer have still shows, so it's clear why nothing happens.
  const known = new Set([STARTED, BEFORE, ...notStarted, ...statesIn('InProgress')]);
  const gone = (value) => value && !known.has(value) && <option value={value}>{value} (no type has it now)</option>;
  const hint = (text) => text && <div className="col-start-2 -mt-1 text-[11.5px] text-ink-3">{text}</div>;
  const ruleSelect = (key) => (
    <select id={`auto-${key}`} value={rules[key] || ''} onChange={(e) => set(key, e.target.value)} className={selectBox}>
      <option value="">Leave its state alone</option>
      {gone(rules[key])}
      <option value={STARTED}>Set it to its started state</option>
      {groups.map((g) => (
        <optgroup key={g.label} label={g.label}>
          {g.states.map((s) => (
            <option key={s} value={s}>
              Set it to {s}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );

  return (
    <div className="space-y-4 text-[12.5px] text-ink-2">
      <p className="text-[12px] text-ink-3">
        State changes Sprint Desk makes for you. They only touch work that hasn't been started yet (New, Ready).
      </p>
      <div className="border-t border-line pt-4">
        <div className="text-ink">When...</div>
        <div className="mt-2 grid max-w-[540px] grid-cols-[minmax(0,auto)_minmax(0,1fr)] items-center gap-x-4 gap-y-2.5">
          {RULES.map((r) => (
            <Fragment key={r.key}>
              <label htmlFor={`auto-${r.key}`}>{r.label}</label>
              {ruleSelect(r.key)}
              {hint(appliesTo(rules[r.key]))}
            </Fragment>
          ))}
          <label htmlFor="auto-leaveNext" className={cx(!rules.intoNext && 'opacity-50')}>
            It comes out of Up next
          </label>
          <select id="auto-leaveNext" value={rules.leaveNext || ''} disabled={!rules.intoNext} onChange={(e) => set('leaveNext', e.target.value)} className={selectBox}>
            <option value="">Leave its state alone</option>
            {gone(rules.leaveNext)}
            <option value={BEFORE}>Put it back how it was</option>
            {notStarted.map((s) => (
              <option key={s} value={s}>
                Put it back to {s}
              </option>
            ))}
          </select>
          {hint(
            rules.intoNext
              ? ['Only undoes what going into Up next did.', appliesTo(rules.leaveNext)].filter(Boolean).join(' ')
              : 'This undoes what going into Up next does, so set that first.',
          )}
        </div>
      </div>
      <div className="border-t border-line pt-4">
        <div className="text-ink">When work is finished...</div>
        <label className="mt-2.5 flex items-start gap-3">
          <input type="checkbox" checked={rules.finishedOff} onChange={(e) => set('finishedOff', e.target.checked)} className="mt-0.5 accent-[var(--accent)]" />
          <span className="text-ink">Take it off Now and Up next</span>
        </label>
      </div>
      <div className="border-t border-line pt-4">
        <div className="text-ink">When Claude starts work on an item...</div>
        <p className="mt-1 text-[12px] text-ink-3">
          When Claude creates or checks out an item's branch, or you tell it to start.
        </p>
        <div className="mt-2.5 grid max-w-[540px] grid-cols-[minmax(0,auto)_minmax(0,1fr)] items-center gap-x-4 gap-y-2.5">
          <label htmlFor="auto-claudeStart">Set its state</label>
          {ruleSelect('claudeStart')}
          {hint(
            [
              rules.claudeStart && 'Separate from the rules above.',
              appliesTo(rules.claudeStart),
            ]
              .filter(Boolean)
              .join(' '),
          )}
        </div>
        <div className="mt-3 space-y-2">
          <label className="flex items-start gap-3">
            <input type="checkbox" checked={rules.claudePin} onChange={(e) => set('claudePin', e.target.checked)} className="mt-0.5 accent-[var(--accent)]" />
            <span className="text-ink">Pin it to Now</span>
          </label>
          <label className="flex items-start gap-3">
            <input type="checkbox" checked={rules.claudeTimer} onChange={(e) => set('claudeTimer', e.target.checked)} className="mt-0.5 accent-[var(--accent)]" />
            <span>
              <span className="text-ink">Start a timer on it</span>
              <span className="mt-0.5 block text-[12px] text-ink-3">
                Stops and logs any timer already running.
              </span>
            </span>
          </label>
        </div>
      </div>
      <p className="border-t border-line pt-4 text-[12px] text-ink-3">
        Each type's started state is set in Settings &gt; Workflow.
      </p>
    </div>
  );
}
