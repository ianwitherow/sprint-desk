import { useEffect, useMemo, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { ArrowDown, ArrowUp, Check, Plus, RotateCcw, X } from 'lucide-react';
import { useSaveConfig } from '../lib/api.js';
import { cx } from '../lib/util.js';
import { defaultColumns, targetState } from '../lib/workflow.js';
import { toast } from 'sonner';
import { Button, IconButton, Truncate, useApp } from './ui.jsx';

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

function StatePicker({ column, groups, onToggle }) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" className="inline-flex h-6 items-center gap-1 rounded-md border border-dashed border-line-strong px-2 text-[11.5px] text-ink-3 hover:text-ink">
          <Plus size={12} /> State
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} className="z-[80] max-h-[340px] w-[280px] overflow-y-auto rounded-xl border border-line-strong bg-raised p-1.5 shadow-2xl data-[state=open]:animate-rise">
          {groups.map((g) => (
            <div key={g.category} className="pb-1">
              <div className="px-2 pt-1.5 pb-1 text-[10.5px] font-semibold tracking-[0.1em] text-ink-3 uppercase">{CATEGORY_LABEL[g.category] || g.category}</div>
              {g.states.map((s) => {
                const on = column.states.includes(s.name);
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
                    {on && <Check size={13} className="shrink-0 text-accent-text" />}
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

/** Column edits are a draft until Save in the Settings footer; `onDirty` tells the dialog how to save or discard them. */
export function WorkflowSettings({ config, onDirty }) {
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
            save: () => {
              const next = clean(latest.current);
              save.mutate({ boardColumns: next }, { onSuccess: () => toast.success('Workflow columns saved') });
              setSaved(next);
              setCols(next);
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

  const finishCol = cols.find((c) => c.name === config.focusFinishColumn) || cols[cols.length - 1];
  const finishLands = finishCol ? landing(finishCol) : [];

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
              {c.states.map((s) => (
                <span key={s} className="inline-flex h-6 items-center gap-1.5 rounded-md border border-line bg-raised pr-1 pl-2 text-[11.5px] text-ink-2">
                  <span className="size-1.5 rounded-full" style={{ background: colorOf(s) }} />
                  {s}
                  <button type="button" aria-label={`Remove ${s}`} onClick={() => toggleState(i, s)} className="rounded p-0.5 text-ink-3 hover:text-ink">
                    <X size={11} />
                  </button>
                </span>
              ))}
              <StatePicker column={c} groups={groups} onToggle={(name) => toggleState(i, name)} />
            </div>
            {lands.length > 0 && (
              <div className={cx('mt-1.5 text-[11px] text-ink-3')}>
                Moving here sets: {lands.map(([t, s]) => `${t} → ${s}`).join(' · ')}
              </div>
            )}
          </div>
        );
      })}
      <div className="flex items-center gap-2">
        <Button size="sm" onClick={() => setCols((cs) => [...cs, { name: 'New column', states: [] }])}>
          <Plus size={14} /> Add column
        </Button>
        <Button size="sm" onClick={() => setCols(defaultColumns(types))}>
          <RotateCcw size={13} /> Reset to defaults
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4 text-[12.5px] text-ink-2">
        <span>Finished work goes to</span>
        <select
          value={cols.some((c) => c.name === config.focusFinishColumn) ? config.focusFinishColumn : cols[cols.length - 1]?.name || ''}
          onChange={(e) => save.mutate({ focusFinishColumn: e.target.value })}
          className="h-8 rounded-lg border border-line-strong bg-panel px-2 text-[12.5px] text-ink outline-none focus:border-accent-text"
        >
          {cols.map((c, i) => (
            <option key={c.name + i} value={c.name}>
              {c.name}
            </option>
          ))}
        </select>
        <span className="text-ink-3">{finishLands.length > 0 && `(${finishLands.map(([t, s]) => `${t} → ${s}`).join(' · ')})`}</span>
        <p className="basis-full text-[12px] text-ink-3">The Now card's main button and Claude both use this when work is finished. The button's menu offers the other columns.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4 text-[12.5px] text-ink-2">
        <span>Upcoming sprints in lists</span>
        <select
          value={config.upcomingSprints || 0}
          onChange={(e) => save.mutate({ upcomingSprints: Number(e.target.value) })}
          className="h-8 rounded-lg border border-line-strong bg-panel px-2 text-[12.5px] text-ink outline-none focus:border-accent-text"
        >
          <option value={1}>Next only</option>
          <option value={2}>Next 2</option>
          <option value={3}>Next 3</option>
          <option value={0}>All</option>
        </select>
        <p className="basis-full text-[12px] text-ink-3">
          How many future sprints the sprint picker, search and Move to menus offer. Later sprints stay in Azure DevOps and show up as their turn comes.
        </p>
      </div>
    </div>
  );
}
