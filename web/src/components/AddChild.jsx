import { useEffect, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, Inbox, Maximize2, Plus, X } from 'lucide-react';
import { toast } from 'sonner';
import { api, useIterations, useTeamMembers } from '../lib/api.js';
import { useImagePaste } from '../lib/imagePaste.js';
import { toHtml } from '../lib/markdown.js';
import { cx, load, save } from '../lib/util.js';
import { useLeaveGuard } from '../lib/unsaved.js';
import { REPRO_STEPS, mainTextOf } from '../lib/workitems.js';
import { Avatar, Button, IconButton, TypeIcon, useApp } from './ui.jsx';
import { Picker } from './Picker.jsx';
import { MathInput } from './MathInput.jsx';
import { DiscardBar } from './Unsaved.jsx';
import { askNewItem } from './NewItem.jsx';
import { evalMath } from '../lib/math.js';

const DESCRIPTION_FIELDS = ['System.Description', 'Microsoft.VSTS.TCM.ReproSteps'];

/**
 * What a new item's text is called, as its form in Azure DevOps names it (a Bug's is often Repro Steps, which is where
 * the server puts it then), and whether the process insists on one.
 */
export function descriptionFor(types, type) {
  return { label: mainTextOf(types, type) === REPRO_STEPS ? 'Repro steps' : 'Description', required: (types[type]?.required || []).some((f) => DESCRIPTION_FIELDS.includes(f)) };
}

/**
 * Where a new item goes: the current sprint when "Add to the current sprint" is checked (on by default while viewing
 * the current sprint, set again each time `open` turns on); otherwise the sprint being viewed, or the backlog when that
 * is the current sprint (unchecking means "not this sprint"), the backlog, or Everything.
 */
const BACKLOG = { path: 'backlog', name: 'the team backlog', key: 'backlog' };

// The assignee and sprint last picked in a new item's form (this one or New work item), for an hour: handy while
// planning a sprint. Then the defaults again. Creating an item with them restarts the hour.
const RECENT_MS = 60 * 60 * 1000;
export function recentPlace() {
  const r = load('newItemPlace', null);
  return r && Date.now() - r.at < RECENT_MS ? r : {};
}
export const rememberPlace = (patch) => save('newItemPlace', { ...recentPlace(), ...patch, at: Date.now() });
/** After creating an item: the hour starts again, if something's remembered. */
export const touchPlace = () => Object.keys(recentPlace()).length && rememberPlace({});
/** Who a new form starts with: the one picked in the last hour, else you. */
export const recentWho = () => {
  const r = recentPlace();
  return 'who' in r ? r.who : 'me';
};

/**
 * Where a new item goes: the current sprint while you're viewing it, else the sprint you're viewing, else the backlog,
 * until another is picked (`setDest`). `choices`: the current sprint and those after it, and the one being viewed.
 * `start`: a pick made elsewhere (the quick add, before it opened the full form).
 */
export function useDestination(team, iteration, open, start) {
  const its = useIterations(team).data || [];
  const current = its.find((i) => i.timeFrame === 'current');
  const backlog = !iteration || iteration.timeFrame === 'backlog' || iteration.timeFrame === 'everything';
  const viewingCurrent = !!current && iteration?.path === current.path;
  const fallback = viewingCurrent ? { path: current.path, name: current.name, key: current.id } : backlog ? BACKLOG : { path: iteration.path, name: iteration.name, key: iteration.id };
  const [picked, setPicked] = useState(() => start ?? recentPlace().dest ?? null);
  useEffect(() => {
    if (open) setPicked(start ?? recentPlace().dest ?? null);
  }, [open]);
  const choices = its.filter((i) => i.timeFrame !== 'past' || i.path === iteration?.path).map((i) => ({ path: i.path, name: i.name, key: i.id, current: i.timeFrame === 'current' }));
  // A pick still on offer (a remembered sprint may have ended since).
  const dest = (picked && (picked.path === 'backlog' || choices.some((c) => c.path === picked.path)) ? picked : null) || fallback;
  return { dest, setDest: setPicked, choices, backlog: BACKLOG, elsewhere: dest.path !== (backlog ? 'backlog' : iteration.path) };
}

/**
 * Creates a work item (POST /api/workitems, the description written in Markdown), then refreshes the sprint and the
 * parent, flies the new card to a sprint off screen (`from`, the form's box), and says so in a toast that opens it.
 */
export function useCreateItem() {
  const qc = useQueryClient();
  const { flyTo } = useApp();
  return useMutation({
    mutationFn: ({ body }) =>
      api('/api/workitems', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, description: body.description?.trim() ? toHtml(body.description.trim()) : undefined }),
      }),
    onSuccess: (s, { body, dest, elsewhere, from }) => {
      qc.invalidateQueries({ queryKey: ['sprint'] });
      if (body.parentId) qc.invalidateQueries({ queryKey: ['workitem', body.parentId] });
      // Landing somewhere off screen: the new card flies from the form into that sprint under the picker.
      if (elsewhere && from && flyTo) flyTo({ from, targetKey: dest.key, item: { id: s.id, type: s.type, title: s.title }, verb: 'Added' });
      // Clicking the toast opens the new item's card (main.jsx).
      toast.success(`Created ${s.type} #${s.id}`, { description: elsewhere ? `${s.title} · in ${dest.name}` : s.title });
    },
    onError: (e) => toast.error("Couldn't create it", { description: e.message }),
  });
}

/** A Task's category (when Settings lists some) and estimate in hours. */
export function TaskFields({ categories, category, setCategory, estimate, setEstimate }) {
  return (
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
  );
}

/** "Assign to me" and "Add to the current sprint", for a new item. */
const samePerson = (a, b) => !!a && !!b && (a.id === b.id || (!!a.uniqueName && a.uniqueName.toLowerCase() === b.uniqueName?.toLowerCase()));
const personKey = (p) => (p.uniqueName || p.id || p.displayName).toLowerCase();

/** What a new item's request says about who gets it: `who` is 'me', a person, or null (nobody). */
export const assigneeBody = (who) => (who === 'me' ? { assignToMe: true } : who ? { assignTo: who.uniqueName || who.displayName } : {});

/**
 * Who a new item is assigned to and which sprint it goes into, side by side. `who`: 'me' (the default), a person, or
 * null for nobody; teammates (Settings > My team) and people on the sprint come first, then everyone on the team.
 */
export function PlaceFields({ who, setWho, where }) {
  const { me, team, config, sprintPeople } = useApp();
  const [wanted, setWanted] = useState(false);
  const members = useTeamMembers(team, wanted).data;
  const near = [];
  for (const p of [...(config.people || []), ...(sprintPeople || [])]) if (p && !samePerson(p, me) && !near.some((x) => samePerson(x, p))) near.push(p);
  const rest = (members || []).filter((p) => !samePerson(p, me) && !near.some((x) => samePerson(x, p)));
  const row = (p) => ({ value: personKey(p), label: p.displayName, keywords: [p.uniqueName || ''], icon: <Avatar person={p} size={18} />, person: p });
  const people = [
    { heading: '', items: [{ value: 'me', label: me ? `${me.displayName} (you)` : 'Me', keywords: [me?.uniqueName || ''], icon: <Avatar person={me} size={18} />, person: 'me' }] },
    { heading: 'Team', items: near.map(row) },
    { heading: 'Everyone on the team', items: rest.map(row) },
    { heading: ' ', items: [{ value: 'none', label: 'Unassigned', icon: <Avatar person={null} size={18} />, person: null }] },
  ];
  const sprints = [
    { heading: '', items: where.choices.map((c) => ({ value: c.path, label: c.name, right: c.current ? 'current' : undefined, icon: <CalendarDays size={14} className="text-ink-3" />, dest: c })) },
    { heading: ' ', items: [{ value: 'backlog', label: 'Backlog', icon: <Inbox size={14} className="text-ink-3" />, dest: where.backlog }] },
  ];
  const field = 'w-full h-9 bg-raised px-2.5';
  const label = who === 'me' ? 'Me' : who ? who.displayName : 'Unassigned';
  return (
    <div className="flex gap-2">
      <div className="min-w-0 flex-1">
        <Picker
          value={who === 'me' ? 'me' : who ? personKey(who) : 'none'}
          groups={people}
          onSelect={(v) => {
            const p = people.flatMap((g) => g.items).find((i) => i.value === v)?.person;
            const next = p === undefined ? 'me' : p;
            setWho(next);
            rememberPlace({ who: next && next !== 'me' ? { id: next.id, displayName: next.displayName, uniqueName: next.uniqueName } : next });
          }}
          onOpen={() => setWanted(true)}
          placeholder="Search people..."
          width={300}
          footer={wanted && !members ? 'Loading the team...' : null}
          triggerClassName={field}
          trigger={
            <span className="flex min-w-0 items-center gap-2" aria-label={`Assigned to ${label}`}>
              {/* No "you" ring: the label says so, and the box would clip it. */}
              <Avatar person={who === 'me' ? me : who} size={18} ring={false} />
              <span className="truncate text-ink">{label}</span>
            </span>
          }
        />
      </div>
      {/* A little wider: a sprint's name and "current" need more room than a name. */}
      <div className="min-w-0 flex-[1.25]">
        <Picker
          value={where.dest.path}
          groups={sprints}
          onSelect={(v) => {
            const d = sprints.flatMap((g) => g.items).find((i) => i.value === v)?.dest || null;
            where.setDest(d);
            if (d) rememberPlace({ dest: d });
          }}
          placeholder="Search sprints..."
          width={260}
          triggerClassName={field}
          trigger={
            <span className="flex min-w-0 items-baseline gap-2" aria-label={`Goes into ${where.dest.name}`}>
              {where.dest.path === 'backlog' ? <Inbox size={14} className="shrink-0 self-center text-ink-3" /> : <CalendarDays size={14} className="shrink-0 self-center text-ink-3" />}
              <span className="truncate text-ink">{where.dest.path === 'backlog' ? 'Backlog' : where.dest.name}</span>
              {where.choices.some((c) => c.current && c.path === where.dest.path) && <span className="shrink-0 text-[11px] text-accent-text">current</span>}
            </span>
          }
        />
      </div>
    </div>
  );
}

/**
 * A row button that adds a new item under `parent`. It goes into the sprint being viewed, or the backlog; "Add to the
 * current sprint" (on by default while viewing the current sprint) sends it there instead. Left out when the token
 * can't change work items.
 */
export function AddChild(props) {
  return useApp().readOnly ? null : <AddChildForm {...props} />;
}

function AddChildForm({ parent, iteration, onCreated, text }) {
  const { config, team, types, childTypes } = useApp();
  // What the team's backlog takes under this type, the usual one first (Bugs follow its "Working with bugs" setting).
  const kinds = childTypes?.[parent.type];
  const [open, setOpen] = useState(false);
  const [picked, setType] = useState(null);
  const type = kinds?.includes(picked) ? picked : kinds?.[0];
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [who, setWho] = useState(recentWho);
  const [estimate, setEstimate] = useState('');
  const categories = config.taskCategories || [];
  const [category, setCategory] = useState(categories[0] || '');
  const input = useRef(null);
  // Handing over to the full form: it closes at once, as the full form grows out of its box.
  const [handing, setHanding] = useState(false);
  // Closing, it sinks away from the + it hangs on, so the + stays shown (data-active, for the row) until it's gone.
  const [closing, setClosing] = useState(false);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) return void (wasOpen.current = true);
    if (!wasOpen.current) return;
    wasOpen.current = false;
    setClosing(true);
    const t = setTimeout(() => setClosing(false), 250);
    return () => clearTimeout(t);
  }, [open]);
  const descriptionRef = useRef(null);
  const panel = useRef(null);
  const where = useDestination(team, iteration, open);
  const [uploading, imageProps] = useImagePaste(descriptionRef, setDescription);
  useEffect(() => {
    if (open) setTimeout(() => input.current?.focus(), 0);
    // Picked in another row's form (or the full form) in the last hour.
    if (open) setWho(recentWho());
    if (open) setHanding(false);
  }, [open]);
  const { label: descLabel, required: needsDescription } = descriptionFor(types, type);
  const ready = title.trim() && (!needsDescription || description.trim()) && !uploading;
  const create = useCreateItem();
  // Closing with something typed asks first; discarding clears it.
  const leave = useLeaveGuard(!!(title.trim() || description.trim()) && !create.isPending, () => {
    setTitle('');
    setDescription('');
    setEstimate('');
    setOpen(false);
  });
  if (!kinds) return null;
  // Into New work item, carrying everything over; nothing's lost, so it doesn't ask.
  const expand = () => {
    setHanding(true);
    // Its box, for the full form to grow out of.
    const r = panel.current?.getBoundingClientRect();
    const from = r && { left: r.left, top: r.top, width: r.width, height: r.height };
    askNewItem({ parent: { id: parent.id, type: parent.type, title: parent.title }, type, title, description, estimate, category, who, dest: where.dest, from });
    setTitle('');
    setDescription('');
    setEstimate('');
    setOpen(false);
  };
  const submit = (e) => {
    e?.preventDefault();
    if (create.isPending || uploading || !title.trim()) return;
    if (needsDescription && !description.trim()) return descriptionRef.current?.focus();
    const { dest, elsewhere } = where;
    const body = { type, title, description, parentId: parent.id, team, iteration: dest.path, ...assigneeBody(who), estimate: Math.max(0, evalMath(estimate) || 0), category };
    create.mutate(
      { body, dest, elsewhere, from: panel.current?.getBoundingClientRect() },
      {
        onSuccess: (s) => {
          touchPlace();
          setTitle('');
          setDescription('');
          setEstimate('');
          setOpen(false);
          onCreated?.(s.id);
        },
      },
    );
  };

  return (
    // Esc, a click outside or the + again, with something typed: stays open and asks.
    <Popover.Root open={open} onOpenChange={(o) => (o ? setOpen(true) : leave.guard())}>
      <Popover.Trigger asChild>
        {text ? (
          <button type="button" className="inline-flex items-center gap-1 font-medium text-accent-text hover:underline">
            <Plus size={12} />
            {text}
          </button>
        ) : (
          <IconButton label={`Add an item under #${parent.id}`} className="size-7" data-active={open || closing ? '' : undefined}>
            <Plus size={15} />
          </IconButton>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          ref={panel}
          align="end"
          sideOffset={6}
          onClick={(e) => e.stopPropagation()}
          // With something typed, the first Esc asks; then a double Esc discards.
          onEscapeKeyDown={leave.escape}
          className={cx('glass-panel z-[60] w-[380px] rounded-xl border border-line-strong p-3.5 shadow-2xl shadow-black/25 data-[state=open]:animate-rise', !handing && 'data-[state=closed]:animate-sink')}
        >
          <form onSubmit={submit} className="space-y-3">
            <div className="flex min-w-0 items-center gap-1.5 text-[12px] text-ink-3">
              Under <TypeIcon type={parent.type} size={10} />
              <span className="min-w-0 truncate text-ink-2">{parent.title}</span>
              {/* The full form, with what's typed so far. Negative margins keep the row its text's height. */}
              <IconButton label="Open in the full form" onClick={expand} className="-my-1 ml-auto size-6!">
                <Maximize2 size={13} />
              </IconButton>
              {/* Asks first when something's typed, as Esc does. */}
              <IconButton label="Close" onClick={() => leave.guard()} className="-my-1 -mr-1 size-6!">
                <X size={14} />
              </IconButton>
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
              {...imageProps}
              aria-label={descLabel}
              aria-required={needsDescription}
              placeholder={needsDescription ? `${descLabel} (required)` : `${descLabel} (optional)`}
              className="block max-h-40 min-h-[52px] w-full resize-y rounded-lg border border-line bg-raised px-3 py-2 text-[13px] text-ink outline-none placeholder:text-ink-3 focus:border-accent"
            />
            {type === 'Task' && <TaskFields categories={categories} category={category} setCategory={setCategory} estimate={estimate} setEstimate={setEstimate} />}
            <PlaceFields who={who} setWho={setWho} where={where} />
            {leave.asking ? (
              <DiscardBar className="pt-3" onKeep={() => (leave.keep(), input.current?.focus())} onDiscard={leave.discard} />
            ) : (
              <div className="flex items-center gap-2 border-t border-line pt-3">
                <span className="min-w-0 truncate text-[11.5px] text-ink-3">{uploading ? 'Uploading...' : null}</span>
                <Button type="submit" variant="primary" size="sm" className="ml-auto shrink-0" disabled={!ready || create.isPending}>
                  {create.isPending ? 'Creating...' : `Create ${type}`}
                </Button>
              </div>
            )}
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
