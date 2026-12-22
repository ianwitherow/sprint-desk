import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStable } from '../lib/stable.js';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { motion, useReducedMotion } from 'motion/react';
import { CalendarArrowRight, CalendarCheck, CalendarDays, Check, Copy, Hourglass, Inbox, Layers, Trash2, User, X } from 'lucide-react';
import { toast } from 'sonner';
import { api, offerClose, offerCloseKids } from '../lib/api.js';
import { record } from '../lib/undo.js';
import { cx, fmtDate, sprintRels } from '../lib/util.js';
import { priorityLabel } from '../lib/priority.js';
import { childrenMap, isDone, stateInfo } from '../lib/workitems.js';
import { quickStates, workflowColumns } from '../lib/workflow.js';
import { isItemDrag, readDrag } from './FocusTray.jsx';
import { MenuItem, MenuPopover } from './IterationMenu.jsx';
import { Avatar, Button, IconButton, Tip, Truncate, TypeIcon, useApp } from './ui.jsx';
import { shortcut } from '../lib/keys.js';
import { askDelete } from './DeleteDialog.jsx';

// Stories, bugs and tasks take their open children along when moved; Epics and Features move alone.
const CONTAINERS = new Set(['Epic', 'Feature']);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const post = (path, body) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** The sprint before the current one, the current one, then up to `ahead` after it. Between sprints, the next one stands in. */
export function sprintTargets(iterations, viewingId, ahead = 1) {
  const dated = iterations.filter((i) => i.startDate).sort((a, b) => a.startDate.localeCompare(b.startDate));
  let at = dated.findIndex((i) => i.timeFrame === 'current');
  if (at === -1) at = dated.findIndex((i) => i.timeFrame === 'future');
  if (at === -1) at = dated.length;
  const rels = sprintRels(iterations);
  const sprints = dated.slice(Math.max(at - 1, 0), at + 1 + ahead).map((i) => ({
    key: i.id,
    to: i.path,
    label: i.name,
    hint: `${fmtDate(i.startDate)} - ${fmtDate(i.finishDate)}`,
    rel: ['current', 'previous', 'next'].includes(rels.get(i.id)) ? rels.get(i.id) : null,
    disabled: i.id === viewingId,
  }));
  return [...sprints, { key: 'backlog', to: 'backlog', label: 'Team backlog', hint: 'Out of the sprint', rel: null, disabled: viewingId === 'backlog' }];
}

const targetIcon = (t) => (t.key === 'backlog' ? Inbox : t.rel === 'current' ? CalendarCheck : CalendarDays);

/**
 * Everything the tree can do to several checked items at once. Shared by the action bar, the right-click menu and
 * the drop zones under the sprint picker.
 */
export function useBulk({ team, items, byId, checked, setChecked, rows, iterations, iterationId, types, config, pinMany, flyTo, onTouch, readOnly }) {
  const qc = useQueryClient();
  const selected = useMemo(() => [...checked].map((id) => byId.get(id)).filter(Boolean), [checked, byId]);
  const ids = useMemo(() => selected.map((i) => i.id), [selected]);
  const kids = useMemo(() => childrenMap(items), [items]);
  const sprintPaths = useMemo(() => new Set(iterations.filter((i) => i.startDate).map((i) => i.path)), [iterations]);
  const targets = useMemo(() => sprintTargets(iterations, iterationId, config?.upcomingSprints || Infinity), [iterations, iterationId, config?.upcomingSprints]);
  const dropTargets = useMemo(() => sprintTargets(iterations, iterationId, 1), [iterations, iterationId]);

  // States every selected type has, in workflow order.
  const states = useMemo(() => {
    if (!selected.length) return [];
    const columns = workflowColumns(config, types);
    const per = [...new Set(selected.map((i) => i.type))].map((t) => quickStates(columns, types, t));
    return per[0].filter((s) => per.every((list) => list.includes(s))).map((name) => ({ name, color: stateInfo(types, { type: selected[0].type, state: name }).color }));
  }, [selected, config, types]);

  const refresh = useCallback(() => {
    for (const key of ['sprint', 'items', 'workitem', 'find', 'carryover']) qc.invalidateQueries({ queryKey: [key] });
  }, [qc]);

  // A few requests at a time; returns the ones that failed.
  const run = useCallback(
    async (jobs) => {
      const failed = [];
      let next = 0;
      const worker = async () => {
        while (next < jobs.length) {
          const job = jobs[next++];
          try {
            await job.fn();
          } catch (e) {
            failed.push({ id: job.id, error: e.message });
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, jobs.length) }, worker));
      refresh();
      return failed;
    },
    [refresh],
  );

  const failureNote = (failed) => (failed.length ? `${plural(failed.length, 'item')} couldn't change. #${failed[0].id}: ${failed[0].error}` : undefined);

  // from: where the action was clicked (a DOMRect), so a card can fly from there into the sprint once it's done.
  // pool: the items to look the ids up in, when they come from somewhere other than the tree (the sprint pane).
  const moveTo = useCallback(
    async (pickedIds, target, { from: origin, pool, confirmed } = {}) => {
      // Every drop onto a sprint ends here: a read-only token can't move anything.
      if (readOnly) return;
      onTouch?.(pickedIds);
      // Rows dragged from the sprint pane aren't in the tree: look them up in the loaded sprints, freshest first.
      if (!pool && pickedIds.some((id) => !byId.has(id))) {
        const loaded = qc.getQueryCache().findAll({ queryKey: ['sprint'] }).filter((q) => q.state.data?.items).sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt);
        const seen = new Map();
        for (const q of loaded) for (const i of q.state.data.items) if (!seen.has(i.id)) seen.set(i.id, i);
        pool = [...seen.values()];
      }
      // Links dragged from the feeds or Focus can be items that aren't loaded anywhere: fetch those.
      const known = pool ? new Set(pool.map((i) => i.id)) : byId;
      const unknown = pickedIds.filter((id) => !known.has(id));
      if (unknown.length) pool = [...(pool || byId.values()), ...(await api(`/api/items?ids=${unknown.join(',')}`).catch(() => []))];
      const lookup = pool ? new Map(pool.map((i) => [i.id, i])) : byId;
      const family = pool ? childrenMap(pool) : kids;
      const picked = pickedIds.map((id) => lookup.get(id)).filter(Boolean);
      if (!picked.length) return toast.error(`Couldn't find ${pickedIds.length === 1 ? `#${pickedIds[0]}` : 'those items'}`, { description: 'It may have been deleted, or you no longer have access.' });
      const all = new Map();
      // An Epic or Feature usually spans sprints, so one in the backlog stays there: moving it moves the open work under
      // it that's in view (the stories, bugs and tasks where it was dragged from). One already scheduled into a sprint
      // travels with that work. With nothing open under it, it moves itself either way.
      const expanded = [];
      for (const p of picked) {
        if (CONTAINERS.has(p.type)) {
          const scheduled = sprintPaths.has(p.iterationPath);
          const work = [];
          const down = (pid) =>
            (family.get(pid) || []).forEach((c) => {
              if (c.inSprint && !isDone(types, c) && (scheduled || !CONTAINERS.has(c.type))) work.push(c);
              down(c.id);
            });
          down(p.id);
          for (const w of work) all.set(w.id, w);
          if (work.length && !scheduled) expanded.push(p);
          else all.set(p.id, p);
          continue;
        }
        all.set(p.id, p);
        // Like Azure DevOps' planning pane: open children that sat in the same iteration come along.
        const walk = (pid) =>
          (family.get(pid) || []).forEach((c) => {
            if (all.has(c.id) || c.iterationPath !== p.iterationPath || isDone(types, c)) return;
            all.set(c.id, c);
            walk(c.id);
          });
        walk(p.id);
      }
      const moving = [...all.values()].filter((i) => (target.to === 'backlog' ? sprintPaths.has(i.iterationPath) : i.iterationPath !== target.to));
      if (!moving.length) return toast(`Already in ${target.label}`);
      const parents = picked.filter((i) => CONTAINERS.has(i.type));
      const under = parents.length === 1 ? parents[0].title : plural(parents.length, 'parent');
      const stays = expanded.length ? ` The ${expanded.length === 1 ? expanded[0].type : 'parents'} ${expanded.length === 1 ? 'stays' : 'stay'} in the backlog.` : '';
      // Lots of work you didn't check moving at once (say, one Epic dragged by mistake) is more likely a slip: ask first.
      // A selection you checked yourself just moves.
      const unchecked = moving.filter((i) => !pickedIds.includes(i.id)).length;
      if (unchecked > 8 && !confirmed) {
        toast(`Move ${moving.length} items to ${target.to === 'backlog' ? 'the backlog' : target.label}?`, {
          description: `${plural(unchecked, 'open item')} under ${under} would come along.${stays}`,
          action: { label: `Move ${moving.length}`, onClick: () => moveTo(pickedIds, target, { from: origin, pool, confirmed: true }) },
          duration: 12000,
        });
        return;
      }
      const from = new Map(moving.map((i) => [i.id, i.iterationPath]));
      const go = (list, dest) => run(list.map((i) => ({ id: i.id, fn: () => post(`/api/workitem/${i.id}/iteration`, { to: dest(i), team }) })));
      setChecked(new Set());
      const failed = await go(moving, () => target.to);
      const done = moving.filter((i) => !failed.some((f) => f.id === i.id));
      const where = target.to === 'backlog' ? 'the backlog' : target.label;
      if (!done.length) return toast.error(`Couldn't move ${plural(moving.length, 'item')}`, { description: failed[0]?.error });
      const along = done.filter((i) => !pickedIds.includes(i.id)).length;
      const mainItems = done.filter((i) => pickedIds.includes(i.id));
      // The card shows what was picked, or for an Epic or Feature, the work that moved in its place.
      const shown = mainItems.length ? mainItems : done;
      const trip = origin ? flyTo?.({ from: origin, targetKey: target.key, item: shown.length === 1 ? shown[0] : null, count: shown.length, verb: 'Moved' }) : null;
      const direct = done.length - along;
      record(
        `Moved ${plural(done.length, 'item')} to ${where}`,
        { undo: () => (trip?.back(), go(done, (i) => from.get(i.id))), redo: () => (trip?.again(), go(done, () => target.to)) },
        expanded.length && !direct
          ? {
              title: `Moved the open work under ${under} to ${where}`,
              description: [`${plural(done.length, 'item')}.${stays}`, failureNote(failed)].filter(Boolean).join(' '),
            }
          : {
              title: `Moved ${plural(direct, 'item')} to ${where}`,
              description: [along ? `${plural(along, 'open item')} under them came along.` : null, stays.trim() || null, failureNote(failed)].filter(Boolean).join(' ') || undefined,
            },
      );
    },
    [byId, kids, types, sprintPaths, run, team, setChecked, flyTo, qc, onTouch, readOnly],
  );

  const setState = useCallback(
    async (pickedIds, state) => {
      const list = pickedIds.map((id) => byId.get(id)).filter((i) => i && i.state !== state);
      if (!list.length) return toast(`Already ${state}`);
      const from = new Map(list.map((i) => [i.id, i.state]));
      // Show the new state right away; the refetch after the requests settles anything that failed.
      const show = (map) => qc.setQueriesData({ queryKey: ['sprint'] }, (old) => (old ? { ...old, items: old.items.map((i) => (map.has(i.id) ? { ...i, state: map.get(i.id) } : i)) } : old));
      const go = (items, pick) => {
        show(new Map(items.map((i) => [i.id, pick(i)])));
        return run(items.map((i) => ({ id: i.id, fn: () => post(`/api/workitem/${i.id}/state`, { state: pick(i) }) })));
      };
      const failed = await go(list, () => state);
      const done = list.filter((i) => !failed.some((f) => f.id === i.id));
      if (!done.length) return toast.error(`Couldn't move ${plural(list.length, 'item')} to ${state}`, { description: failed[0]?.error });
      record(
        `Moved ${plural(done.length, 'item')} to ${state}`,
        { undo: () => go(done, (i) => from.get(i.id)), redo: () => go(done, () => state) },
        { title: `Moved ${plural(done.length, 'item')} to ${state}`, description: failureNote(failed) },
      );
      offerClose(qc, done.map((i) => ({ id: i.id, from: from.get(i.id) })));
      offerCloseKids(qc, done.map((i) => ({ id: i.id, from: from.get(i.id) })));
    },
    [byId, qc, run],
  );

  // Items without a Priority field (null) are left out.
  const setPriority = useCallback(
    async (pickedIds, priority) => {
      const list = pickedIds.map((id) => byId.get(id)).filter((i) => i && i.priority != null && i.priority !== priority);
      if (!list.length) return toast(`Already priority ${priority}`);
      const from = new Map(list.map((i) => [i.id, i.priority]));
      const show = (map) => qc.setQueriesData({ queryKey: ['sprint'] }, (old) => (old ? { ...old, items: old.items.map((i) => (map.has(i.id) ? { ...i, priority: map.get(i.id) } : i)) } : old));
      const go = (items, pick) => {
        show(new Map(items.map((i) => [i.id, pick(i)])));
        return run(items.map((i) => ({ id: i.id, fn: () => post(`/api/workitem/${i.id}/priority`, { priority: pick(i) }) })));
      };
      const failed = await go(list, () => priority);
      const done = list.filter((i) => !failed.some((f) => f.id === i.id));
      if (!done.length) return toast.error(`Couldn't change the priority of ${plural(list.length, 'item')}`, { description: failed[0]?.error });
      record(
        `Set ${plural(done.length, 'item')} to priority ${priority}`,
        { undo: () => go(done, (i) => from.get(i.id)), redo: () => go(done, () => priority) },
        { title: `Set ${plural(done.length, 'item')} to priority ${priority}, ${priorityLabel(priority).toLowerCase()}`, description: failureNote(failed) },
      );
    },
    [byId, qc, run],
  );

  const assign = useCallback(
    async (pickedIds, person) => {
      const who = (p) => (p?.uniqueName || '').toLowerCase();
      const list = pickedIds.map((id) => byId.get(id)).filter((i) => i && who(i.assignedTo) !== who(person));
      if (!list.length) return toast(person ? `Already assigned to ${person.displayName}` : 'Already unassigned');
      const from = new Map(list.map((i) => [i.id, i.assignedTo || null]));
      const show = (map) => qc.setQueriesData({ queryKey: ['sprint'] }, (old) => (old ? { ...old, items: old.items.map((i) => (map.has(i.id) ? { ...i, assignedTo: map.get(i.id) } : i)) } : old));
      const go = (items, pick) => {
        show(new Map(items.map((i) => [i.id, pick(i)])));
        return run(items.map((i) => ({ id: i.id, fn: () => post(`/api/workitem/${i.id}/assignee`, { to: pick(i)?.uniqueName || '' }) })));
      };
      const failed = await go(list, () => person);
      const done = list.filter((i) => !failed.some((f) => f.id === i.id));
      const label = person ? `Assigned ${plural(done.length, 'item')} to ${person.displayName}` : `Unassigned ${plural(done.length, 'item')}`;
      if (!done.length) return toast.error(`Couldn't assign ${plural(list.length, 'item')}`, { description: failed[0]?.error });
      record(label, { undo: () => go(done, (i) => from.get(i.id)), redo: () => go(done, () => person) }, { title: label, description: failureNote(failed) });
    },
    [byId, qc, run],
  );

  const copy = useCallback(async () => {
    const text = selected.map((i) => `#${i.id} ${i.title}`).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`Copied ${plural(selected.length, 'item')}`);
    } catch {
      toast.error('Clipboard unavailable');
    }
  }, [selected]);

  // The bulk actions sit in the app's context, which every row reads, so they change with the rows only while something
  // is checked: filtering or folding the tree otherwise re-rendered every row.
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const visible = checked.size ? rows.filter((r) => r.item.inSprint).length : 0;
  const act = {
    moveTo: useStable(moveTo),
    setState: useStable(setState),
    setPriority: useStable(setPriority),
    assign: useStable(assign),
    copy: useStable(copy),
    pinMany: useStable(pinMany),
    setChecked: useStable(setChecked),
  };
  return useMemo(
    () => ({
      ids,
      items: selected,
      count: ids.length,
      // Select all takes the rows that belong to this view, not the grey parents shown above them for context.
      visible,
      has: (id) => checked.has(id),
      targets,
      dropTargets,
      states,
      moveTo: act.moveTo,
      setState: act.setState,
      setPriority: act.setPriority,
      hasPriority: selected.some((i) => i.priority != null),
      assign: act.assign,
      copy: act.copy,
      pinNext: () => act.pinMany(ids, 'next'),
      selectAll: () => act.setChecked(new Set(rowsRef.current.filter((r) => r.item.inSprint).map((r) => r.item.id))),
      clear: () => act.setChecked(new Set()),
    }),
    [ids, visible, checked, targets, dropTargets, states, selected],
  );
}

// forwardRef: the State, Assign and Move to menus anchor to this button; without the ref their popups opened off screen.
const BarButton = forwardRef(function BarButton({ icon: Icon, children, ...props }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium whitespace-nowrap text-ink-2 transition-colors hover:bg-hover hover:text-ink data-[state=open]:bg-hover data-[state=open]:text-ink"
      {...props}
    >
      {Icon && <Icon size={14} className="shrink-0 text-ink-3" />}
      {children}
    </button>
  );
});

function MoveMenu({ bulk }) {
  const [open, setOpen] = useState(false);
  return (
    <MenuPopover open={open} onOpenChange={setOpen} heading="Move to" align="center" trigger={<BarButton icon={CalendarDays}>Move to</BarButton>}>
      {bulk.targets.map((t) => {
        const Icon = targetIcon(t);
        const current = t.rel === 'current';
        return (
          <MenuItem
            key={t.key}
            icon={<Icon size={15} className={cx('shrink-0', current ? 'text-accent-text' : 'text-ink-3')} />}
            hint={t.disabled ? 'Viewing now' : [t.rel, t.hint].filter(Boolean).join(' · ')}
            disabled={t.disabled}
            onClick={(e) => {
              const from = e.currentTarget.getBoundingClientRect();
              setOpen(false);
              bulk.moveTo(bulk.ids, t, { from });
            }}
          >
            {/* The current sprint stands out a little. */}
            <span className={current ? 'font-semibold' : undefined}>{t.label}</span>
          </MenuItem>
        );
      })}
    </MenuPopover>
  );
}

function StatesMenu({ bulk }) {
  const [open, setOpen] = useState(false);
  return (
    <MenuPopover open={open} onOpenChange={setOpen} heading="Set state" align="center" trigger={<BarButton icon={Check}>State</BarButton>}>
      {bulk.states.map((s) => (
        <MenuItem
          key={s.name}
          icon={<span className="mx-[3.5px] size-2 shrink-0 rounded-full" style={{ background: s.color }} />}
          onClick={() => {
            setOpen(false);
            bulk.setState(bulk.ids, s.name);
          }}
        >
          {s.name}
        </MenuItem>
      ))}
    </MenuPopover>
  );
}

function AssignMenu({ bulk }) {
  const { me, config } = useApp();
  const [open, setOpen] = useState(false);
  const same = (a, b) => a.id === b.id || (!!a.uniqueName && a.uniqueName.toLowerCase() === b.uniqueName?.toLowerCase());
  const people = [me, ...(config.people || [])].filter((p, i, all) => p && all.findIndex((x) => x && same(x, p)) === i);
  const pick = (p) => {
    setOpen(false);
    bulk.assign(bulk.ids, p);
  };
  return (
    <MenuPopover open={open} onOpenChange={setOpen} heading="Assign to" align="center" trigger={<BarButton icon={User}>Assign</BarButton>}>
      {people.map((p) => (
        <MenuItem key={p.uniqueName || p.id} icon={<Avatar person={p} size={18} />} onClick={() => pick(p)}>
          {p.displayName}
          {same(p, me) && <span className="text-ink-3"> (you)</span>}
        </MenuItem>
      ))}
      <MenuItem icon={<Avatar person={null} size={18} />} onClick={() => pick(null)}>
        Unassigned
      </MenuItem>
    </MenuPopover>
  );
}

/**
 * Floats over the bottom of the tree while items are checked. carryTo: the sprint under way, when the tree shows a
 * finished one, so what it left open moves on in one click.
 */
export function BulkBar({ bulk, carryTo }) {
  // A read-only token keeps what doesn't change work items: Next, Copy.
  const { readOnly } = useApp();
  if (!bulk.count) return null;
  return (
    <div
      role="toolbar"
      aria-label="Checked items"
      /* w-max: centered with left-1/2, it would otherwise only get half the tree's width and wrap its labels. */
      className="absolute bottom-4 left-1/2 z-20 flex w-max -translate-x-1/2 animate-rise items-center gap-0.5 rounded-xl border border-line-strong bg-raised p-1 shadow-2xl shadow-black/25"
    >
      <span className="inline-flex h-8 items-center pl-2.5 text-[13px] font-semibold whitespace-nowrap text-ink tabular-nums">{bulk.count} selected</span>
      {bulk.count < bulk.visible ? (
        <Tip content={shortcut('A')}>
          <button type="button" onClick={bulk.selectAll} className="ml-0.5 inline-flex h-8 items-center rounded-lg px-2 text-[13px] font-medium whitespace-nowrap text-accent-text tabular-nums hover:bg-hover">
            Select all {bulk.visible}
          </button>
        </Tip>
      ) : (
        <span className="w-1.5" />
      )}
      <span className="mx-1 h-5 w-px bg-line" />
      {carryTo && !readOnly && (
        <Button variant="primary" className="mr-1" onClick={(e) => bulk.moveTo(bulk.ids, carryTo, { from: e.currentTarget.getBoundingClientRect() })}>
          <CalendarArrowRight size={14} /> Move {bulk.count} to {carryTo.label}
        </Button>
      )}
      {/* Same order as the right-click menus. */}
      <BarButton icon={Hourglass} onClick={bulk.pinNext}>
        Add to Next
      </BarButton>
      {!readOnly && bulk.states.length > 0 && <StatesMenu bulk={bulk} />}
      {!readOnly && <AssignMenu bulk={bulk} />}
      {!readOnly && <MoveMenu bulk={bulk} />}
      <BarButton icon={Copy} onClick={bulk.copy}>
        Copy
      </BarButton>
      {!readOnly && (
        <IconButton label="Delete (Del)" className="size-8 hover:!text-danger" onClick={() => askDelete(bulk.items)}>
          <Trash2 size={15} />
        </IconButton>
      )}
      <span className="mx-1 h-5 w-px bg-line" />
      <IconButton label="Clear selection (Esc)" className="size-8" onClick={bulk.clear}>
        <X size={15} />
      </IconButton>
    </div>
  );
}

// The zone's body language: it leans in under a dragged row, opens up just before a flying card arrives, then gulps
// it (squash flat, rebound tall, settle).
export const zoneMotion = ({ over, aim, landed, caught, source, reduce }) => {
  if (reduce) return { animate: { scaleX: 1, scaleY: 1 }, transition: { duration: 0 } };
  // Undo: the card pops back out of this zone as the panel settles (the gulp, played the other way).
  if (source)
    return {
      animate: { scaleX: [1, 1.07, 0.97, 1], scaleY: [1, 0.9, 1.04, 1] },
      transition: { delay: 0.3, duration: 0.45, times: [0, 0.3, 0.65, 1], ease: 'easeOut' },
    };
  // A drop gets a smaller thank-you than a fly-in: a quick waggle, wide then tall, settling down.
  if (caught)
    return {
      animate: { scaleX: [1.03, 1.05, 0.97, 1.02, 0.99, 1], scaleY: [1.03, 0.95, 1.04, 0.98, 1.01, 1] },
      transition: { duration: 0.75, times: [0, 0.18, 0.4, 0.62, 0.82, 1], ease: 'easeInOut' },
    };
  if (landed)
    return {
      animate: { scaleX: [1.05, 1.1, 0.95, 1.02, 1], scaleY: [1.05, 0.82, 1.09, 0.98, 1] },
      transition: { duration: 0.62, times: [0, 0.16, 0.44, 0.72, 1], ease: 'easeOut' },
    };
  // The card is in the air from about 0.28s to 1.08s after the panel opens; the zone is wide open as it arrives.
  if (aim) return { animate: { scaleX: 1.05, scaleY: 1.05 }, transition: { delay: 0.82, duration: 0.24, ease: 'easeOut' } };
  if (over) return { animate: { scaleX: 1.03, scaleY: 1.03 }, transition: { type: 'spring', stiffness: 420, damping: 22 } };
  return { animate: { scaleX: 1, scaleY: 1 }, transition: { type: 'spring', stiffness: 420, damping: 26 } };
};

/**
 * One sprint (or the backlog) in the panel under the sprint picker. With onDrop it takes dragged rows; without it the
 * panel is only showing where something just went: `aim` marks the target, `landed` flashes it when the card arrives.
 */
/** True `delay` ms after `on` turns on: a flight's target fills in a beat before the card arrives. */
export function useWarm(on, delay = 750) {
  const [warm, setWarm] = useState(false);
  useEffect(() => {
    setWarm(false);
    if (!on) return;
    const t = setTimeout(() => setWarm(true), delay);
    return () => clearTimeout(t);
  }, [on, delay]);
  return warm;
}

function RelBadge({ rel, small, className }) {
  return (
    <span
      className={cx(
        'pointer-events-none shrink-0 rounded-full font-semibold',
        className,
        small ? 'px-1.5 py-px text-[10px]' : 'px-2 py-0.5 text-[10.5px]',
        rel === 'current' ? 'bg-accent text-accent-ink' : 'bg-sunken text-ink-3',
      )}
    >
      {rel}
    </span>
  );
}

function DropZone({ target, onDrop, aim, landed, caught, source, wide }) {
  const [over, setOver] = useState(false);
  const reduce = useReducedMotion();
  const Icon = targetIcon(target);
  const lit = over || aim || source;
  // The card arrives ~1.08s after the panel opens; the target fills in about a third of a second before that.
  const warm = useWarm(aim);
  return (
    <motion.div
      data-drop-key={target.key}
      {...zoneMotion({ over, aim, landed, caught, source, reduce })}
      onDragOver={(e) => {
        if (!onDrop || target.disabled || !isItemDrag(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setOver(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget) && setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const d = readDrag(e);
        if (!onDrop || !d || target.disabled) return;
        e.preventDefault();
        onDrop(d.ids || [d.id], target);
      }}
      className={cx(
        'relative flex items-center gap-2.5 rounded-lg border px-3 py-2.5 transition-colors duration-300',
        wide && 'w-[200px] min-w-0 shrink',
        landed || caught || warm || source ? 'border-accent-text bg-accent-soft' : lit ? 'border-dashed border-accent-text bg-accent-soft/60' : 'border-dashed',
        !lit && !landed && !caught && (target.disabled ? 'border-line opacity-45' : 'border-line-strong'),
      )}
    >
      {landed && (
        <motion.span
          aria-hidden
          className="pointer-events-none absolute -inset-px rounded-lg border-2 border-accent-text"
          initial={{ opacity: 0.8, scale: 1 }}
          animate={{ opacity: 0, scale: 1.14 }}
          transition={{ duration: 0.65, ease: 'easeOut' }}
        />
      )}
      <Icon size={15} className={cx('shrink-0', lit || landed || caught ? 'text-accent-text' : 'text-ink-3')} />
      <span className="pointer-events-none min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[13px] font-medium text-ink">{target.label}</span>
          {/* In the row layout the badge ends the name line, so the dates below keep the full width. */}
          {wide && target.rel && <RelBadge rel={target.rel} small className="ml-auto" />}
        </span>
        <span className="block truncate text-[11.5px] text-ink-3">{target.disabled ? target.disabledHint || 'Viewing now' : target.hint}</span>
      </span>
      {landed || caught ? (
        <motion.span
          initial={{ scale: 0, rotate: -30, opacity: 0 }}
          animate={{ scale: 1, rotate: 0, opacity: 1 }}
          transition={{ type: 'spring', stiffness: 520, damping: 14, delay: caught ? 0.05 : 0.1 }}
          className="pointer-events-none flex size-5 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink"
        >
          <Check size={12} strokeWidth={3} />
        </motion.span>
      ) : (
        !wide && target.rel && <RelBadge rel={target.rel} />
      )}
    </motion.div>
  );
}

/**
 * The panel under the sprint picker: drop targets while tree rows are dragged (onDrop), or, after something was added
 * or moved elsewhere, the sprints with the destination marked (aimKey) while a card flies in (landedKey on arrival).
 */
export function SprintDropZones({ targets, heading, onDrop, aimKey, landedKey, caughtKey, sourceKey, horizontal = false }) {
  return (
    <motion.div
      data-sprint-zones
      /* Drops down out of the picker, and folds back up into it when done. */
      style={{ transformOrigin: 'top left' }}
      initial={{ opacity: 0, y: -10, scaleY: 0.94 }}
      animate={{ opacity: 1, y: 0, scaleY: 1 }}
      exit={{ opacity: 0, y: -12, scaleY: 0.86, transition: { duration: 0.22, ease: [0.5, 0, 0.9, 0.6] } }}
      transition={{ duration: 0.24, ease: [0.2, 0.8, 0.2, 1] }}
      /* Horizontal (while dragging) it's one short row, so the Now / Next lanes below stay reachable. */
      className={cx(
        'absolute top-full left-0 z-[90] mt-2 rounded-xl border border-line-strong bg-raised p-2 shadow-2xl shadow-black/25',
        horizontal ? 'flex max-w-[calc(100vw-360px)] items-center gap-1.5' : 'w-[320px]',
      )}
    >
      <div className={cx('text-[10.5px] font-semibold tracking-[0.12em] text-ink-3 uppercase', horizontal ? 'w-[64px] shrink-0 px-1 leading-snug' : 'px-1 pb-2')}>{heading}</div>
      <div className={horizontal ? 'contents' : 'space-y-1.5'}>
        {targets.map((t) => (
          <DropZone key={t.key} target={t} onDrop={onDrop} aim={t.key === aimKey} landed={t.key === landedKey} caught={t.key === caughtKey} source={t.key === sourceKey} wide={horizontal} />
        ))}
      </div>
    </motion.div>
  );
}

const CARD_W = 280;
const CARD_H = 42;
const FLY_SECONDS = 0.8;
const LIFT = 10;

const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const bezier = (a, b, c, d, t) => {
  const u = 1 - t;
  return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
};

const rand = (lo, hi) => lo + Math.random() * (hi - lo);

/**
 * The flight as evenly timed keyframes along a curve. Motion eases each segment between keyframes separately, so a
 * path with one middle keyframe slowed to a near stop halfway; here the easing is applied once, to where along the
 * curve each frame sits, and the frames play linearly. Each flight is a little different: it swings out to a random
 * side by a random amount, rising, level or dipping as it goes, then comes up into the target, usually from that same
 * side and now and then from the other (an S-curve), banking into its turns by a random amount.
 */
function flightPath(sx, sy, ex, ey, land, start = 1.03) {
  const dist = Math.hypot(ex - sx, ey - sy);
  const side = Math.random() < 0.5 ? 1 : -1;
  const back = Math.random() < 0.25 ? -side : side;
  const swing = Math.min(Math.max(dist * 0.28, 60), 200) * rand(0.7, 1.35);
  // Keep the curve's pull on screen, so a wide swing can't carry the card off the edge.
  const onScreen = (x) => Math.min(Math.max(x, 8), window.innerWidth - CARD_W - 8);
  const c1 = { x: onScreen(sx + side * swing * rand(0.6, 1.2)), y: sy - swing * rand(-0.15, 0.45) };
  const c2 = { x: onScreen(ex + back * swing * rand(0.8, 1.3)), y: ey + swing * rand(0.35, 0.8) };
  const bank = rand(6, 12);
  const N = 32;
  const x = [];
  const y = [];
  const scale = [];
  for (let k = 0; k <= N; k++) {
    const t = easeInOutCubic(k / N);
    x.push(bezier(sx, c1.x, c2.x, ex, t));
    y.push(bezier(sy, c1.y, c2.y, ey, t));
    scale.push(start + (land - start) * t);
  }
  // Bank with the horizontal speed, levelling out on arrival.
  const step = Math.max(...x.slice(1).map((v, k) => Math.abs(v - x[k])), 1);
  const rotate = x.map((v, k) => (k === 0 || k === N ? 0 : Math.max(-bank, Math.min(bank, ((x[k + 1] - x[k - 1]) / (2 * step)) * bank))));
  return { x, y, scale, rotate, times: x.map((_, k) => k / N) };
}

/**
 * The card that flies from where an item was added or moved (flight.from, a DOMRect) into its sprint in the panel
 * under the sprint picker (or the sprint pane), in three beats:
 *   lift     it appears where you acted and rises a little while the panel slides in
 *   fly      it sweeps over, fully visible, and arrives sized to sit inside the target
 *   swallow  it squishes flat into the target as the target gulps it (onLand starts the gulp)
 * With reduced motion it skips straight to the landing.
 */
/**
 * Undo's way back: the item's row if it's in the list again and on screen, else the spot the flight left from, when
 * that's still on screen. Null skips the animation.
 */
function backRect(flight) {
  // `from` can be a point (where the right-click was), with no size.
  const visible = (r) => !!r && r.top + (r.height || 0) >= 0 && r.top <= window.innerHeight && r.left <= window.innerWidth && r.left + (r.width || 0) >= 0;
  const row = flight.item && document.querySelector(`[data-id="${CSS.escape(String(flight.item.id))}"]`)?.getBoundingClientRect();
  if (row?.width && visible(row)) return row;
  return visible(flight.from) ? flight.from : null;
}

/**
 * Forward (`flight.reverse` unset): lift, fly into the sprint, swallowed as the sprint gulps it (onLand starts the
 * gulp). Reverse (Undo): the card pops back out of that sprint, flies home along its own curve, and settles where it
 * came from (onLand when done).
 */
export function FlightCard({ flight, onLand }) {
  const reduce = useReducedMotion();
  const rev = !!flight.reverse;
  const [to, setTo] = useState(null);
  const [home, setHome] = useState(null);
  const [phase, setPhase] = useState(rev ? 'wait' : 'lift');
  useEffect(() => {
    // The panel takes ~240ms to slide in; aim once it has settled.
    const t = setTimeout(() => {
      // flight.selector: a different landing spot (the sprint pane's card) than the panel under the picker.
      const el = document.querySelector(flight.selector || `[data-drop-key="${CSS.escape(String(flight.targetKey))}"]`);
      const back = rev ? backRect(flight) : null;
      if (el && !reduce && (!rev || back)) {
        setTo(el.getBoundingClientRect());
        if (rev) setHome(back);
        setPhase(rev ? 'emerge' : 'fly');
      } else onLand();
    }, 280);
    return () => clearTimeout(t);
  }, [flight]);
  const f = rev ? home || flight.from : flight.from;
  const sx = Math.min(Math.max(f.left + f.width / 2 - CARD_W / 2, 8), window.innerWidth - CARD_W - 8);
  const sy = f.top + f.height / 2 - CARD_H / 2;
  const ex = to ? to.left + to.width / 2 - CARD_W / 2 : sx;
  const ey = to ? to.top + to.height / 2 - CARD_H / 2 : sy;
  // Arrive just smaller than the target, so it visibly drops into it.
  const land = to ? Math.min(0.82, (to.width - 28) / CARD_W, (to.height - 10) / CARD_H) : 1;
  const path = useMemo(() => (to ? (rev ? flightPath(ex, ey, sx, sy, 1, land) : flightPath(sx, sy - LIFT, ex, ey, land)) : null), [to]);
  if (reduce || (rev && phase === 'wait')) return null;
  const flyTiming = (delay) => ({ duration: FLY_SECONDS, delay, ease: 'linear', times: path.times });
  // The card scales with scaleX/scaleY only (Motion multiplies `scale` into them), so it can squish when swallowed.
  const card = {
    // Rises for the whole wait, so it's still moving when the flight takes over.
    lift: { animate: { x: sx, y: sy - LIFT, scaleX: 1.03, scaleY: 1.03, rotate: 0, opacity: 1 }, transition: { duration: 0.28, ease: 'easeOut' } },
    // Undo: unsquishes out of the sprint it went into.
    emerge: { animate: { x: ex, y: ey, scaleX: land, scaleY: land, rotate: 0, opacity: 1 }, transition: { duration: 0.24, ease: [0.2, 0.8, 0.3, 1] } },
    fly: path && { animate: { x: path.x, y: path.y, scaleX: path.scale, scaleY: path.scale, rotate: path.rotate, opacity: 1 }, transition: flyTiming(0) },
    swallow: { animate: { x: ex, y: ey, scaleX: land * 0.6, scaleY: 0.08, rotate: 0, opacity: 0 }, transition: { duration: 0.18, ease: [0.55, 0, 1, 0.45] } },
    // Undo: back where it came from, it sinks in and fades.
    settle: { animate: { x: sx, y: sy + 3, scaleX: 0.98, scaleY: 0.98, rotate: 0, opacity: 0 }, transition: { duration: 0.32, ease: 'easeOut' } },
  }[phase];
  const initial = rev ? { x: ex, y: ey, scaleX: land * 0.6, scaleY: 0.08, opacity: 0 } : { x: sx, y: sy + 6, scaleX: 0.92, scaleY: 0.92, opacity: 0 };
  return createPortal(
    <>
      {/* Two faint copies a beat behind make a short trail while it flies; they fade out before it lands. */}
      {phase === 'fly' &&
        path &&
        [
          { delay: 0.05, opacity: 0.32 },
          { delay: 0.1, opacity: 0.15 },
        ].map((g) => (
          <motion.div
            key={g.delay}
            aria-hidden
            className="pointer-events-none fixed top-0 left-0 z-[199] rounded-lg border border-accent-text/60 bg-accent-soft"
            style={{ width: CARD_W, height: CARD_H }}
            initial={{ x: path.x[0], y: path.y[0], scaleX: path.scale[0], scaleY: path.scale[0], opacity: 0 }}
            animate={{ x: path.x, y: path.y, scaleX: path.scale, scaleY: path.scale, rotate: path.rotate, opacity: path.times.map((t) => (t < 0.8 ? g.opacity : g.opacity * (1 - (t - 0.8) / 0.2))) }}
            transition={flyTiming(g.delay)}
          />
        ))}
      <motion.div
        aria-hidden
        className="pointer-events-none fixed top-0 left-0 z-[200] flex items-center gap-2 rounded-lg border border-accent-text/50 bg-raised px-3 text-[13px] text-ink shadow-2xl shadow-black/30"
        style={{ width: CARD_W, height: CARD_H }}
        initial={initial}
        animate={card.animate}
        transition={card.transition}
        onAnimationComplete={() => {
          if (phase === 'emerge') return setPhase('fly');
          if (phase === 'settle') return onLand();
          if (phase !== 'fly') return;
          if (rev) return setPhase('settle');
          setPhase('swallow');
          onLand();
        }}
      >
        {flight.item ? (
          <>
            <TypeIcon type={flight.item.type} size={11} />
            <span className="wi-id shrink-0 font-mono text-[11.5px] text-ink-2 tabular-nums">{flight.item.id}</span>
            <Truncate className="min-w-0 font-medium">{flight.item.title}</Truncate>
          </>
        ) : (
          <>
            <Layers size={15} className="shrink-0 text-accent-text" />
            <span className="font-medium">{plural(flight.count || 1, 'item')}</span>
          </>
        )}
      </motion.div>
    </>,
    document.body,
  );
}

/** A small "3 items" chip as the drag image when several rows travel together. */
export function dragBadge(e, text) {
  const el = document.createElement('div');
  el.textContent = text;
  el.style.cssText = 'position:fixed;top:-200px;left:0;padding:6px 12px;border-radius:10px;font:600 13px system-ui,sans-serif;background:#1f1d1a;color:#fff;';
  document.body.appendChild(el);
  e.dataTransfer.setDragImage(el, 14, 14);
  setTimeout(() => el.remove(), 0);
}
