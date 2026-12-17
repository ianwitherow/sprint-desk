import { useEffect, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { toast } from 'sonner';
import { api, useIterations } from '../lib/api.js';
import { cx } from '../lib/util.js';
import { Button, IconButton, TypeIcon, useApp } from './ui.jsx';
import { MathInput } from './MathInput.jsx';
import { evalMath } from '../lib/math.js';

const DESCRIPTION_FIELDS = ['System.Description', 'Microsoft.VSTS.TCM.ReproSteps'];
const toHtml = (text) =>
  text
    .trim()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br>');

/**
 * A row button that adds a new item under `parent`. It goes into the sprint being viewed, or the backlog; "Add to the
 * current sprint" (on by default while viewing the current sprint) sends it there instead.
 */
/** align: which edge of the + the form lines up with (start when the + sits at the row's left). */
/** Left out when the token can't change work items. */
export function AddChild(props) {
  return useApp().readOnly ? null : <AddChildForm {...props} />;
}

function AddChildForm({ parent, iteration, onCreated, text, align = 'end', className = 'size-7' }) {
  const { config, team, types, flyTo, childTypes } = useApp();
  // What the team's backlog takes under this type, the usual one first (Bugs follow its "Working with bugs" setting).
  const kinds = childTypes?.[parent.type];
  const [open, setOpen] = useState(false);
  const [picked, setType] = useState(null);
  const type = kinds?.includes(picked) ? picked : kinds?.[0];
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [mine, setMine] = useState(true);
  const [estimate, setEstimate] = useState('');
  const categories = config.taskCategories || [];
  const [category, setCategory] = useState(categories[0] || '');
  const input = useRef(null);
  const descriptionRef = useRef(null);
  const panel = useRef(null);
  const qc = useQueryClient();

  const current = (useIterations(team).data || []).find((i) => i.timeFrame === 'current');
  // From Everything, new work goes to the backlog (or the current sprint, when checked).
  const backlog = !iteration || iteration.timeFrame === 'backlog' || iteration.timeFrame === 'everything';
  const viewingCurrent = !!current && iteration?.path === current.path;
  const [toCurrent, setToCurrent] = useState(viewingCurrent);
  useEffect(() => {
    if (!open) return;
    setToCurrent(viewingCurrent);
    setTimeout(() => input.current?.focus(), 0);
  }, [open]);

  // Where it goes: the current sprint when checked; otherwise the sprint being viewed, or the backlog when that is the
  // current sprint (unchecking means "not this sprint").
  const dest =
    toCurrent && current
      ? { path: current.path, name: current.name, key: current.id }
      : backlog || viewingCurrent
        ? { path: 'backlog', name: 'the team backlog', key: 'backlog' }
        : { path: iteration.path, name: iteration.name, key: iteration.id };
  const elsewhere = dest.path !== (backlog ? 'backlog' : iteration.path);

  // Bugs show Repro Steps where other types show Description; the server fills in whichever the type has.
  const descLabel = type === 'Bug' ? 'Repro steps' : 'Description';
  const needsDescription = (types[type]?.required || []).some((f) => DESCRIPTION_FIELDS.includes(f));
  const ready = title.trim() && (!needsDescription || description.trim());

  const create = useMutation({
    mutationFn: () =>
      api('/api/workitems', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type,
          title,
          description: description.trim() ? toHtml(description) : undefined,
          parentId: parent.id,
          team,
          iteration: dest.path,
          assignToMe: mine,
          estimate: Math.max(0, evalMath(estimate) || 0),
          category,
        }),
      }),
    onSuccess: (s) => {
      qc.invalidateQueries({ queryKey: ['sprint'] });
      qc.invalidateQueries({ queryKey: ['workitem', parent.id] });
      // Landing somewhere off screen: the new card flies from this form into that sprint under the picker.
      const from = panel.current?.getBoundingClientRect();
      if (elsewhere && from && flyTo) flyTo({ from, targetKey: dest.key, item: { id: s.id, type: s.type, title: s.title }, verb: 'Added' });
      toast.success(`Created ${s.type} #${s.id}`, { description: elsewhere ? `${s.title} · in ${dest.name}` : s.title });
      setTitle('');
      setDescription('');
      setEstimate('');
      setOpen(false);
      onCreated?.(s.id);
    },
    onError: (e) => toast.error("Couldn't create it", { description: e.message }),
  });
  if (!kinds) return null;
  const submit = (e) => {
    e?.preventDefault();
    if (create.isPending || !title.trim()) return;
    if (needsDescription && !description.trim()) return descriptionRef.current?.focus();
    create.mutate();
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        {text ? (
          <button type="button" className="inline-flex items-center gap-1 font-medium text-accent-text hover:underline">
            <Plus size={12} />
            {text}
          </button>
        ) : (
          <IconButton label={`Add an item under #${parent.id}`} className={className}>
            <Plus size={15} />
          </IconButton>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          ref={panel}
          align={align}
          sideOffset={6}
          onClick={(e) => e.stopPropagation()}
          className="glass-panel z-[60] w-[380px] rounded-xl border border-line-strong p-3.5 shadow-2xl shadow-black/25 data-[state=open]:animate-rise"
        >
          <form onSubmit={submit} className="space-y-3">
            <div className="flex min-w-0 items-center gap-1.5 text-[12px] text-ink-3">
              Under <TypeIcon type={parent.type} size={10} />
              <span className="min-w-0 truncate text-ink-2">{parent.title}</span>
            </div>
            {kinds.length > 1 && (
              <div role="radiogroup" aria-label="Type" className="flex gap-1 rounded-lg bg-sunken p-1">
                {kinds.map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={type === k}
                    onClick={() => setType(k)}
                    className={cx('flex flex-1 items-center justify-center gap-1.5 rounded-md py-1 text-[12.5px]', type === k ? 'bg-raised text-ink shadow-sm' : 'text-ink-3 hover:text-ink')}
                  >
                    <TypeIcon type={k} size={10} /> {k}
                  </button>
                ))}
              </div>
            )}
            <input
              ref={input}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={`${type} title`}
              maxLength={255}
              className="h-9 w-full rounded-lg border border-line bg-raised px-3 text-[13.5px] text-ink outline-none placeholder:text-ink-3 focus:border-accent"
            />
            <textarea
              ref={descriptionRef}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && submit(e)}
              rows={2}
              aria-label={descLabel}
              aria-required={needsDescription}
              placeholder={needsDescription ? `${descLabel} (your process requires it)` : `${descLabel} (optional)`}
              className="block max-h-40 min-h-[52px] w-full resize-y rounded-lg border border-line bg-raised px-3 py-2 text-[13px] text-ink outline-none placeholder:text-ink-3 focus:border-accent"
            />
            {type === 'Task' && (
              <div className="flex gap-2">
                {categories.length > 0 && (
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    aria-label="Task category"
                    className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-raised px-2 text-[12.5px] text-ink outline-none focus:border-accent"
                  >
                    {categories.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                )}
                <label className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-raised px-2 text-[12.5px] text-ink-3 focus-within:border-accent">
                  <MathInput value={estimate} onValue={setEstimate} placeholder="0" aria-label="Estimate in hours" className="w-9 bg-transparent text-right text-ink outline-none" />
                  h
                </label>
              </div>
            )}
            <div className="space-y-1.5">
              <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
                <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} className="accent-accent" />
                Assign to me
              </label>
              {current && (
                <label className="flex min-w-0 items-center gap-2 text-[12.5px] text-ink-2">
                  <input type="checkbox" checked={toCurrent} onChange={(e) => setToCurrent(e.target.checked)} className="accent-accent" />
                  Add to the current sprint
                  <span className="truncate text-ink-3">({current.name})</span>
                </label>
              )}
            </div>
            <div className="flex items-center gap-2 border-t border-line pt-3">
              <span className="min-w-0 truncate text-[11.5px] text-ink-3">Goes into {dest.name}</span>
              <Button type="submit" variant="primary" size="sm" className="ml-auto shrink-0" disabled={!ready || create.isPending}>
                {create.isPending ? 'Creating...' : `Create ${type}`}
              </Button>
            </div>
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
