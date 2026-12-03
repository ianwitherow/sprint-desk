import { useRef } from 'react';
import * as CM from '@radix-ui/react-context-menu';
import { CalendarCheck, CalendarDays, Check, ChevronRight, Flag, Columns3, Copy, ListTree, ExternalLink, GitBranch, Hash, Hourglass, Inbox, Link2, PanelRight, Pin, PinOff, Play, Square, User, X } from 'lucide-react';
import { toast } from 'sonner';
import { record } from '../lib/undo.js';
import { useIterations, useSetAssignee, useSetIteration, useSetState } from '../lib/api.js';
import { itemKey } from '../lib/time.js';
import { branchName } from '../lib/util.js';
import { stateInfo } from '../lib/workitems.js';
import { quickStates, workflowColumns } from '../lib/workflow.js';
import { useTimerControl } from './Time.jsx';
import { Avatar, useApp } from './ui.jsx';
import { useChangePriority } from './Priority.jsx';
import { PRIORITIES } from '../lib/priority.js';

const PANEL = 'glass-panel z-[95] min-w-[220px] rounded-xl border border-line-strong p-1.5 text-[13px] text-ink data-[state=open]:animate-rise';
const ROW =
  'flex cursor-default items-center gap-2.5 rounded-lg px-2.5 py-1.5 outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-45 data-[highlighted]:bg-hover';

function Item({ icon: Icon, children, hint, ...props }) {
  return (
    <CM.Item className={ROW} {...props}>
      {Icon && <Icon size={14} className="shrink-0 text-ink-3" />}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint && <span className="shrink-0 text-[11.5px] text-ink-3">{hint}</span>}
    </CM.Item>
  );
}

function Sub({ icon: Icon, label, children }) {
  return (
    <CM.Sub>
      <CM.SubTrigger className={ROW}>
        {Icon && <Icon size={14} className="shrink-0 text-ink-3" />}
        <span className="flex-1">{label}</span>
        <ChevronRight size={13} className="text-ink-3" />
      </CM.SubTrigger>
      <CM.Portal>
        <CM.SubContent sideOffset={6} className={PANEL}>
          {children}
        </CM.SubContent>
      </CM.Portal>
    </CM.Sub>
  );
}

const Sep = () => <CM.Separator className="my-1 h-px bg-line" />;

const samePerson = (a, b) => !!a && !!b && (a.id === b.id || (!!a.uniqueName && a.uniqueName.toLowerCase() === b.uniqueName?.toLowerCase()));

/** You, your teammates (Settings > My team), and whoever has the item now if that's someone else. */
function assignees(app, current) {
  const list = app.me ? [app.me] : [];
  for (const p of [...(app.config.people || []), current]) if (p && !list.some((x) => samePerson(x, p))) list.push(p);
  return list;
}

/** current: the item's assignee (null when unassigned), or undefined for several items with mixed assignees. */
function AssignSub({ app, current, onPick }) {
  return (
    <Sub icon={User} label="Assign">
      {assignees(app, current).map((p) => {
        const on = samePerson(current, p);
        return (
          <CM.Item key={p.uniqueName || p.id} className={ROW} disabled={on} onSelect={() => onPick(p)}>
            <Avatar person={p} size={18} />
            <span className="min-w-0 flex-1 truncate">
              {p.displayName}
              {samePerson(p, app.me) && <span className="text-ink-3"> (you)</span>}
            </span>
            {on && <Check size={13} className="text-accent-text" />}
          </CM.Item>
        );
      })}
      <Sep />
      <CM.Item className={ROW} disabled={current === null} onSelect={() => onPick(null)}>
        <Avatar person={null} size={18} />
        <span className="flex-1">Unassigned</span>
        {current === null && <Check size={13} className="text-accent-text" />}
      </CM.Item>
    </Sub>
  );
}

/** Priority 1 to 4, for teams that use it. `current` is checked (undefined in the bulk menu). */
function PrioritySub({ current, onPick }) {
  return (
    <Sub icon={Flag} label="Priority">
      {PRIORITIES.map((p) => (
        <CM.Item key={p.value} className={ROW} disabled={p.value === current} onSelect={() => onPick(p.value)}>
          <span className="w-3 shrink-0 font-mono text-[11.5px] text-ink-3">{p.value}</span>
          <span className="flex-1">{p.label}</span>
          {p.value === current && <Check size={13} className="text-accent-text" />}
        </CM.Item>
      ))}
    </Sub>
  );
}

async function copy(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`Copied ${label}`, { description: text });
  } catch {
    toast.error('Clipboard unavailable');
  }
}

/**
 * Right-click menu for any work item: open it, pin it, time it, change its state or sprint, copy references.
 * Wraps a single element (passed through as the trigger).
 */
/** Right-click menu for a count of items in a workflow column: open the Board, or the Tree filtered to that column. */
export function ColumnMenu({ index, name, mine = false, children }) {
  const { viewColumn } = useApp();
  return (
    <CM.Root>
      <CM.Trigger asChild>{children}</CM.Trigger>
      <CM.Portal>
        <CM.Content className={PANEL}>
          <CM.Label className="px-2.5 pt-1 pb-1.5 text-[11.5px] text-ink-3">{mine ? `Your work in ${name}` : name}</CM.Label>
          <Item icon={Columns3} onSelect={() => viewColumn(index, 'board', mine)}>
            View in Board
          </Item>
          <Item icon={ListTree} onSelect={() => viewColumn(index, 'sprint', mine)}>
            View in Tree
          </Item>
        </CM.Content>
      </CM.Portal>
    </CM.Root>
  );
}

export function ItemContextMenu({ item, children }) {
  const app = useApp();
  // Where the menu was opened: a moved item's card flies out of that spot into its sprint.
  const origin = useRef(null);
  if (!item?.id) return children;
  return (
    <CM.Root>
      <CM.Trigger asChild onContextMenu={(e) => (origin.current = { left: e.clientX, top: e.clientY, width: 0, height: 0 })}>
        {children}
      </CM.Trigger>
      <CM.Portal>
        <CM.Content className={PANEL} onClick={(e) => e.stopPropagation()}>
          {/* Right-clicking one of several checked rows acts on all of them. */}
          {app.bulk?.has(item.id) && app.bulk.count > 1 ? <BulkMenuBody bulk={app.bulk} origin={origin} /> : <MenuBody item={item} app={app} origin={origin} />}
        </CM.Content>
      </CM.Portal>
    </CM.Root>
  );
}

function BulkMenuBody({ bulk, origin }) {
  const app = useApp();
  return (
    <>
      <CM.Label className="px-2.5 pt-1 pb-1.5 text-[11.5px] text-ink-3">{bulk.count} items selected</CM.Label>
      {/* Same order as the single-item menu (Next, then State, Assign, Priority, Move, Copy), for muscle memory. */}
      <Item icon={Hourglass} hint="N" onSelect={bulk.pinNext}>
        Add to Next
      </Item>
      <Sep />
      {bulk.states.length > 0 && (
        <Sub icon={Check} label="State">
          {bulk.states.map((s) => (
            <CM.Item key={s.name} className={ROW} onSelect={() => bulk.setState(bulk.ids, s.name)}>
              <span className="size-2 shrink-0 rounded-full" style={{ background: s.color }} />
              <span className="flex-1">{s.name}</span>
            </CM.Item>
          ))}
        </Sub>
      )}
      <AssignSub app={app} current={undefined} onPick={(p) => bulk.assign(bulk.ids, p)} />
      {app.config?.usePriority && bulk.hasPriority && <PrioritySub onPick={(p) => bulk.setPriority(bulk.ids, p)} />}
      <Sub icon={CalendarDays} label="Move to">
        {bulk.targets.map((t) => (
          <Item
            key={t.key}
            icon={t.key === 'backlog' ? Inbox : t.rel === 'current' ? CalendarCheck : CalendarDays}
            hint={t.disabled ? 'viewing' : t.rel}
            disabled={t.disabled}
            onSelect={() => bulk.moveTo(bulk.ids, t, { from: origin.current })}
          >
            <span className={t.rel === 'current' ? 'font-semibold' : undefined}>{t.label}</span>
          </Item>
        ))}
      </Sub>
      <Item icon={Copy} onSelect={bulk.copy}>
        Copy numbers and titles
      </Item>
      <Sep />
      <Item icon={X} hint="Esc" onSelect={bulk.clear}>
        Clear selection
      </Item>
    </>
  );
}

function MenuBody({ item, app, origin }) {
  const { types, config, team, focusLane, focusInherited, pin, unpin, openItem, flyTo } = app;
  const timer = useTimerControl();
  const setState = useSetState();
  const move = useSetIteration();
  const assign = useSetAssignee();
  const changePriority = useChangePriority();
  const iterations = useIterations(team).data || [];
  const current = iterations.find((i) => i.timeFrame === 'current');
  const inCurrent = !!current && item.iterationPath === current.path;
  const lane = focusLane.get(item.id);
  const covered = !lane && focusInherited.get(item.id);
  const key = itemKey(item.id);
  const running = timer?.isRunning(key);
  const states = item.state ? quickStates(workflowColumns(config, types), types, item.type) : [];
  const url = item.url || `${location.origin}/#item=${item.id}`;

  // These wait on the request's promise rather than passing callbacks to mutate(): the menu closes (and unmounts) as
  // soon as you pick something, and React Query drops mutate() callbacks for unmounted components, which lost the Undo
  // entry and the fly-in.
  const changeState = (state) => {
    const from = item.state;
    setState.mutateAsync({ id: item.id, state }).then(
      () =>
        record(
          `Moved #${item.id} to ${state}`,
          { undo: () => setState.mutate({ id: item.id, state: from }), redo: () => setState.mutate({ id: item.id, state }) },
          { title: `#${item.id} moved to ${state}`, description: `was ${from}` },
        ),
      (e) => toast.error(`Couldn't move #${item.id} to ${state}`, { description: e.message }),
    );
  };
  const changeSprint = (to) => {
    const from = item.iterationPath;
    const start = origin?.current;
    move.mutateAsync({ id: item.id, to, team }).then(
      (r) => {
        const trip = start && flyTo ? flyTo({ from: start, targetKey: to === 'current' ? current.id : 'backlog', item, verb: to === 'current' ? 'Added' : 'Moved' }) : null;
        record(
          `Moved #${item.id} to ${r.label}`,
          { undo: () => (trip?.back(), move.mutate({ id: item.id, to: from, team })), redo: () => (trip?.again(), move.mutate({ id: item.id, to, team })) },
          { title: `#${item.id} moved to ${r.label}`, description: item.title },
        );
      },
      (e) => toast.error(`Couldn't move #${item.id}`, { description: e.message }),
    );
  };
  const changeAssignee = (person) => {
    const from = item.assignedTo || null;
    assign.mutateAsync({ id: item.id, person }).then(
      () =>
        record(
          person ? `Assigned #${item.id} to ${person.displayName}` : `Unassigned #${item.id}`,
          { undo: () => assign.mutate({ id: item.id, person: from }), redo: () => assign.mutate({ id: item.id, person }) },
          { title: person ? `#${item.id} assigned to ${person.displayName}` : `#${item.id} unassigned`, description: `was ${from?.displayName || 'unassigned'}` },
        ),
      (e) => toast.error(`Couldn't assign #${item.id}`, { description: e.message }),
    );
  };

  return (
    <>
      <CM.Label className="truncate px-2.5 pt-1 pb-1.5 text-[11.5px] text-ink-3">
        <span className="wi-id font-mono">#{item.id}</span> {item.title}
      </CM.Label>
      <Item icon={PanelRight} onSelect={() => openItem(item.id)}>
        Open
      </Item>
      {item.url && (
        <Item icon={ExternalLink} onSelect={() => window.open(item.url, '_blank', 'noopener')}>
          Open in Azure DevOps
        </Item>
      )}
      <Sep />
      {covered ? (
        <Item icon={Pin} disabled>
          Covered by pinned #{covered.root}
        </Item>
      ) : (
        <>
          {lane !== 'now' && (
            <Item icon={Pin} hint="n" onSelect={() => pin(item.id, 'now')}>
              Pin to Now
            </Item>
          )}
          {lane !== 'next' && (
            <Item icon={Hourglass} hint="N" onSelect={() => pin(item.id, 'next')}>
              Add to Next
            </Item>
          )}
          {lane && (
            <Item icon={PinOff} onSelect={() => unpin(item.id)}>
              Unpin from {lane === 'now' ? 'Now' : 'Next'}
            </Item>
          )}
        </>
      )}
      {timer && (
        <Item icon={running ? Square : Play} hint="t" onSelect={() => timer.toggle(key, { kind: 'item', id: item.id, title: item.title, type: item.type })}>
          {running ? 'Stop timer' : 'Start timer'}
        </Item>
      )}
      <Sep />
      {states.length > 0 && (
        <Sub icon={Check} label="State">
          {states.map((s) => (
            <CM.Item key={s} className={ROW} disabled={s === item.state} onSelect={() => changeState(s)}>
              <span className="size-2 shrink-0 rounded-full" style={{ background: stateInfo(types, { type: item.type, state: s }).color }} />
              <span className="flex-1">{s}</span>
              {s === item.state && <Check size={13} className="text-accent-text" />}
            </CM.Item>
          ))}
        </Sub>
      )}
      <AssignSub app={app} current={item.assignedTo || null} onPick={changeAssignee} />
      {config?.usePriority && item.priority != null && <PrioritySub current={item.priority} onPick={(p) => changePriority(item, p)} />}
      {current && item.iterationPath && (
        inCurrent ? (
          <Item icon={Inbox} onSelect={() => changeSprint('backlog')}>
            Move to backlog
          </Item>
        ) : (
          <Item icon={CalendarCheck} hint={current.name} onSelect={() => changeSprint('current')}>
            Add to sprint
          </Item>
        )
      )}
      <Sub icon={Copy} label="Copy">
        <Item icon={Hash} onSelect={() => copy(`#${item.id} ${item.title}`, 'reference')}>
          Number and title
        </Item>
        <Item icon={GitBranch} hint="b" onSelect={() => copy(branchName(config, item), 'branch name')}>
          Branch name
        </Item>
        <Item icon={Link2} onSelect={() => copy(url, 'link')}>
          Link
        </Item>
      </Sub>
    </>
  );
}
