import { useEffect, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../lib/api.js';
import { cx } from '../lib/util.js';
import { Button, IconButton, TypeIcon, useApp } from './ui.jsx';
import { MathInput } from './MathInput.jsx';
import { evalMath } from '../lib/math.js';

// The child types offered under each parent type, the first being the usual one.
export const CHILD_TYPES = { Epic: ['Feature', 'User Story', 'Bug'], Feature: ['User Story', 'Bug'], 'User Story': ['Task', 'Bug'], Bug: ['Task'] };

/** A row button that adds a new item under `parent`, in the sprint being viewed (or the backlog). */
export function AddChild({ parent, iteration, onCreated }) {
  const { config, team } = useApp();
  const kinds = CHILD_TYPES[parent.type];
  const [open, setOpen] = useState(false);
  const [type, setType] = useState(kinds?.[0]);
  const [title, setTitle] = useState('');
  const [mine, setMine] = useState(true);
  const [estimate, setEstimate] = useState('');
  const categories = config.taskCategories || [];
  const [category, setCategory] = useState(categories[0] || '');
  const input = useRef(null);
  const qc = useQueryClient();
  useEffect(() => {
    if (open) setTimeout(() => input.current?.focus(), 0);
  }, [open]);

  const backlog = !iteration || iteration.timeFrame === 'backlog';
  const create = useMutation({
    mutationFn: () =>
      api('/api/workitems', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, title, parentId: parent.id, team, iteration: backlog ? 'backlog' : iteration.path, assignToMe: mine, estimate: Math.max(0, evalMath(estimate) || 0), category }),
      }),
    onSuccess: (s) => {
      qc.invalidateQueries({ queryKey: ['sprint'] });
      qc.invalidateQueries({ queryKey: ['workitem', parent.id] });
      toast.success(`Created ${s.type} #${s.id}`, { description: s.title });
      setTitle('');
      setEstimate('');
      setOpen(false);
      onCreated?.(s.id);
    },
    onError: (e) => toast.error("Couldn't create it", { description: e.message }),
  });
  if (!kinds) return null;
  const submit = (e) => {
    e.preventDefault();
    if (title.trim() && !create.isPending) create.mutate();
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <IconButton label={`Add an item under #${parent.id}`} className="size-7">
          <Plus size={15} />
        </IconButton>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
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
            <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
              <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} className="accent-accent" />
              Assign to me
            </label>
            <div className="flex items-center gap-2 border-t border-line pt-3">
              <span className="min-w-0 truncate text-[11.5px] text-ink-3">Goes into {backlog ? 'the team backlog' : iteration.name}</span>
              <Button type="submit" variant="primary" size="sm" className="ml-auto shrink-0" disabled={!title.trim() || create.isPending}>
                {create.isPending ? 'Creating...' : `Create ${type}`}
              </Button>
            </div>
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
