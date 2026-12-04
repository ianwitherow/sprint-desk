import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { ArrowDown, ArrowUp, Plus, RotateCcw, TriangleAlert, X } from 'lucide-react';
import { useSaveConfig } from '../lib/api.js';
import { cx } from '../lib/util.js';
import { columnIndex, defaultColumns, finishState, startState, targetState } from '../lib/workflow.js';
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
          {!open.length && <div className="px-2 py-2 text-[12px] text-ink-3">Every state is in a column. Remove one from its column to move it here.</div>}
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
  return (
    <div className="space-y-2">
      <p className="text-[12px] leading-relaxed text-ink-3">
        Columns for the Board view, in order. They also set the shortlist in each item's state menu. Moving an item into a column sets the first of its states that the item's type has, so
        one column can mean Done for stories and Closed for tasks.
      </p>
      {cols.map((c, i) => {
        const lands = landing(c);
        return (
          <div key={i} className="rounded-xl border border-line bg-panel p-2.5">
            <div className="flex items-center gap-2">
              <input
                aria-label={`Column ${i + 1} name`}
                value={c.name}
                onChange={(e) => update(i, { name: e.target.value })}
                className="h-8 min-w-0 flex-1 rounded-lg border border-line-strong bg-raised px-2.5 text-[13px] font-medium outline-none focus:border-accent-text"
              />
              <IconButton label="Move up" disabled={i === 0} onClick={() => moveCol(i, -1)}>
                <ArrowUp size={14} />
              </IconButton>
              <IconButton label="Move down" disabled={i === cols.length - 1} onClick={() => moveCol(i, 1)}>
                <ArrowDown size={14} />
              </IconButton>
              <IconButton label="Remove column" onClick={() => setCols((cs) => cs.filter((_, j) => j !== i))}>
                <X size={15} />
              </IconButton>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {c.states.map((s) => {
                // A state in more than one column: items in it show in the first, so the others are dead weight.
                const also = inColumns(s).filter((j) => j !== i);
                const chip = (
                  <span key={s} className={cx('inline-flex h-6 items-center gap-1.5 rounded-md border pr-1 pl-2 text-[11.5px]', also.length ? 'border-warn/50 bg-warn-soft text-ink' : 'border-line bg-raised text-ink-2')}>
                    <span className="size-1.5 rounded-full" style={{ background: colorOf(s) }} />
                    {s}
                    <button type="button" aria-label={`Remove ${s}`} onClick={() => toggleState(i, s)} className="rounded p-0.5 text-ink-3 hover:text-ink">
                      <X size={11} />
                    </button>
                  </span>
                );
                return also.length ? (
                  <Tip
                    key={s}
                    content={`Also in ${also.map((j) => cols[j].name || 'another column').join(', ')}. Items in ${s} show in ${cols[used.get(s)].name || 'the first one'}, the first column that lists it, so remove it from the other.`}
                  >
                    {chip}
                  </Tip>
                ) : (
                  chip
                );
              })}
              <StatePicker groups={groups} used={used} onToggle={(name) => toggleState(i, name)} />
            </div>
            {lands.length > 0 && (
              <div className={cx('mt-1.5 text-[11px] text-ink-3')}>
                Moving here sets: {lands.map(([t, s]) => `${t} → ${s}`).join(' · ')}
              </div>
            )}
          </div>
        );
      })}
      {missing.length > 0 && (
        <div className="rounded-xl border border-warn/40 bg-warn-soft/60 p-2.5">
          <div className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
            <TriangleAlert size={13} className="text-warn" />
            {missing.length === 1 ? 'A state is in no column' : `${missing.length} states are in no column`}
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {missing.map((st) => (
              <Tip key={st.name} content={`${st.types.filter((t) => SHOWN_TYPES.includes(t)).join(', ')}. ${st.fallsTo ? `Items in it show in ${st.fallsTo}, the last column with a state of the same kind.` : "Items in it don't show on the board."}`}>
                <span className="inline-flex h-6 items-center gap-1.5 rounded-md border border-line bg-raised px-2 text-[11.5px] text-ink-2">
                  <span className="size-1.5 rounded-full" style={{ background: st.color }} />
                  {st.name}
                  <span className="text-ink-3">{st.fallsTo ? `→ ${st.fallsTo}` : '→ hidden'}</span>
                </span>
              </Tip>
            ))}
          </div>
          <p className="mt-2 text-[11.5px] text-ink-3">Add them to a column with + State, so they land where you expect.</p>
        </div>
      )}
      <div className="flex items-center gap-2">
        <Button size="sm" onClick={() => setCols((cs) => [...cs, { name: 'New column', states: [] }])}>
          <Plus size={14} /> Add column
        </Button>
        <Button size="sm" onClick={() => setCols(defaultColumns(types))}>
          <RotateCcw size={13} /> Reset to defaults
        </Button>
      </div>
      <label className="flex items-start gap-3 border-t border-line pt-4 text-[12.5px] text-ink-2">
        <input type="checkbox" checked={!!config.usePriority} onChange={(e) => save.mutate({ usePriority: e.target.checked })} className="mt-0.5 accent-[var(--accent)]" />
        <span>
          <span className="text-ink">Use Priority</span>
          <span className="mt-1 block text-[12px] text-ink-3">
            For teams that set Priority on their work: 1 urgent, 2 normal, 3 can wait, 4 nice to have. Rows and cards mark priority 3 and 4, the tree and board get a Hide nice-to-haves filter, and Priority can be changed from the item panel and right-click menus. Off, Sprint Desk shows nothing about Priority, Claude's work item summaries included.
          </span>
        </span>
      </label>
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
        <p className="mt-2 text-[12px] text-ink-3">Where a New item goes when you start it: the Set to button on the timer's toast and the Now card, and Settings &gt; Automations rules set to the started state.</p>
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
        <p className="mt-2 text-[12px] text-ink-3">The Now card's Mark done button and Claude both use these when work is finished. The button's menu offers the Board's columns too.</p>
      </div>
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

  return (
    <div className="space-y-4 text-[12.5px] text-ink-2">
      <p className="text-[12px] text-ink-3">
        State changes Sprint Desk makes for you. They only touch work that hasn't been started yet (New, Ready) and only move it forward, so nothing in progress or finished changes. Each one shows in a toast with Undo, and Claude's pins follow them too.
      </p>
      <div className="border-t border-line pt-4">
        <div className="text-ink">When...</div>
        <div className="mt-2 grid max-w-[540px] grid-cols-[minmax(0,auto)_minmax(0,1fr)] items-center gap-x-4 gap-y-2.5">
          {RULES.map((r) => (
            <Fragment key={r.key}>
              <label htmlFor={`auto-${r.key}`}>{r.label}</label>
              <select id={`auto-${r.key}`} value={rules[r.key] || ''} onChange={(e) => set(r.key, e.target.value)} className={selectBox}>
                <option value="">Leave its state alone</option>
                {gone(rules[r.key])}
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
              ? ["For work you queued and didn't get to: only when going into Up next changed its state and it's still in that state, and not when it goes into Now.", appliesTo(rules.leaveNext)].filter(Boolean).join(' ')
              : 'This undoes what going into Up next does, so set that first.',
          )}
        </div>
      </div>
      <div className="border-t border-line pt-4">
        <div className="text-ink">When Claude starts work on an item...</div>
        <p className="mt-1 text-[12px] text-ink-3">
          In Claude Code with the Sprint Desk MCP: when it creates or checks out an item's branch or worktree, or you tell it to start. It always shows the session on the item.
        </p>
        <div className="mt-2.5 space-y-2">
          <label className="flex items-start gap-3">
            <input type="checkbox" checked={rules.claudePin} onChange={(e) => set('claudePin', e.target.checked)} className="mt-0.5 accent-[var(--accent)]" />
            <span>
              <span className="text-ink">Pin it to Now</span>
              <span className="mt-0.5 block text-[12px] text-ink-3">Its state follows &quot;It goes into Now&quot; above.</span>
            </span>
          </label>
          <label className="flex items-start gap-3">
            <input type="checkbox" checked={rules.claudeTimer} onChange={(e) => set('claudeTimer', e.target.checked)} className="mt-0.5 accent-[var(--accent)]" />
            <span>
              <span className="text-ink">Start a timer on it</span>
              <span className="mt-0.5 block text-[12px] text-ink-3">
                A timer already running stops and is logged, as when you switch. One running over 10 hours is left alone in case it was forgotten. Its state follows &quot;A timer starts on it&quot; above.
              </span>
            </span>
          </label>
        </div>
      </div>
      <p className="border-t border-line pt-4 text-[12px] text-ink-3">
        Each type's started state is set in Settings &gt; Workflow. With no timer rule, the timer's toast offers to start a New item instead, and the Now card has a button for it.
      </p>
    </div>
  );
}
