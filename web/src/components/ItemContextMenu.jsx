import { useRef, useState } from 'react';
import * as CM from '@radix-ui/react-context-menu';
import { ArrowRightLeft, CalendarCheck, CalendarDays, CalendarPlus, Check, ChevronDown, ChevronRight, Flag, Gauge, Columns3, Copy, ListTree, ExternalLink, GitBranch, Hash, Hourglass, Inbox, Link2, PanelRight, Pause, Pin, PinOff, Play, Split, Square, SquareArrowOutUpRight, SquareParking, Tag, Trash2, User, X, Plus, CornerLeftUp } from 'lucide-react';
import { toast } from 'sonner';
import { record } from '../lib/undo.js';
import { useChangeState, useIterations, useSetAssignee, useSetIteration } from '../lib/api.js';
import { itemKey, useAddRow, useCopyRows, useWeek, weekOf } from '../lib/time.js';
import { branchName, copyText, cx, displayName } from '../lib/util.js';
import { openInNewTab } from '../lib/newTab.js';
import { stateInfo, typeColor, typeIcon } from '../lib/workitems.js';
import { menuStates, parkState, startState } from '../lib/workflow.js';
import { useTimerControl } from './Time.jsx';
import { Avatar, Truncate, useApp } from './ui.jsx';
import { askDelete } from './DeleteDialog.jsx';
import { askTags } from './TagsDialog.jsx';
import { askChangeType, swapType } from './ChangeType.jsx';
import { askSplit } from './SplitDialog.jsx';
import { askNewItem } from './NewItem.jsx';
import { askParent } from './ParentPicker.jsx';
import { MenuItem, MenuPopover } from './IterationMenu.jsx';
import { useChangePriority } from './Priority.jsx';
import { PRIORITIES } from '../lib/priority.js';
import { POINT_VALUES, takesPoints, useChangePoints } from './Points.jsx';

const PANEL = 'glass-panel z-[95] min-w-[220px] rounded-xl border border-line-strong p-1.5 text-[13px] text-ink data-[state=open]:animate-rise';
const ROW =
  'flex cursor-default items-center gap-2.5 rounded-lg px-2.5 py-1.5 outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-45 data-[highlighted]:bg-hover';

function Item({ icon: Icon, children, hint, danger, ...props }) {
  return (
    <CM.Item className={cx(ROW, danger && 'text-danger')} {...props}>
      {Icon && <Icon size={14} className={cx('shrink-0', danger ? 'text-danger' : 'text-ink-3')} />}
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

/** A work item type to make, with its icon in its color. */
function TypeItem({ type, onSelect }) {
  const { types } = useApp();
  const Icon = typeIcon(type);
  return (
    <CM.Item className={ROW} onSelect={onSelect}>
      <Icon size={14} strokeWidth={2.2} className="shrink-0" style={{ color: `color-mix(in srgb, ${typeColor(types, type)} 80%, var(--type-ink-mix))` }} />
      <span className="min-w-0 flex-1 truncate">{type}...</span>
    </CM.Item>
  );
}

const samePerson = (a, b) => !!a && !!b && (a.id === b.id || (!!a.uniqueName && a.uniqueName.toLowerCase() === b.uniqueName?.toLowerCase()));

/** You, your teammates (Settings > My team), and whoever has the item now if that's someone else. */
function assignees(app, current) {
  const list = app.me ? [app.me] : [];
  for (const p of [...(app.config.people || []), current]) if (p && !list.some((x) => samePerson(x, p))) list.push(p);
  return list;
}

/** Assigns an item (null: unassigns), with Undo in the toast. */
export function useAssign() {
  const assign = useSetAssignee();
  // Waits on the request's promise rather than mutate() callbacks: a menu that closes unmounts before they'd run.
  return (item, person) => {
    const from = item.assignedTo || null;
    return assign.mutateAsync({ id: item.id, person }).then(
      () =>
        record(
          person ? `Assigned #${item.id} to ${person.displayName}` : `Unassigned #${item.id}`,
          { undo: () => assign.mutate({ id: item.id, person: from }), redo: () => assign.mutate({ id: item.id, person }) },
          { title: person ? `#${item.id} assigned to ${person.displayName}` : `#${item.id} unassigned`, description: `was ${from?.displayName || 'unassigned'}` },
        ),
      (e) => toast.error(`Couldn't assign #${item.id}`, { description: e.message }),
    );
  };
}

/** The Assigned field in the item panel: who has it, and a menu to give it to someone else. */
export function AssigneeMenu({ item }) {
  const app = useApp();
  const assign = useAssign();
  const [open, setOpen] = useState(false);
  const current = item.assignedTo || null;
  const pick = (p) => (setOpen(false), assign(item, p));
  if (app.readOnly)
    return (
      <span className="flex min-w-0 items-center gap-2">
        <Avatar person={current} size={20} />
        <Truncate>{displayName(current?.displayName) || 'Unassigned'}</Truncate>
      </span>
    );
  return (
    <MenuPopover
      open={open}
      onOpenChange={setOpen}
      heading="Assign to"
      trigger={
        <button
          type="button"
          aria-label={`Assigned: ${current ? displayName(current.displayName) : 'nobody'}. Change`}
          className="group/as -ml-1.5 flex min-w-0 items-center gap-2 rounded-md px-1.5 py-0.5 text-left transition-colors hover:bg-line/70 data-[state=open]:bg-line/70"
        >
          <Avatar person={current} size={20} />
          <Truncate>{displayName(current?.displayName) || 'Unassigned'}</Truncate>
          <ChevronDown size={12} className="shrink-0 text-ink-3 opacity-50 transition-opacity group-hover/as:opacity-100 group-data-[state=open]/as:opacity-100" />
        </button>
      }
    >
      {assignees(app, current).map((p) => (
        <MenuItem key={p.uniqueName || p.id} icon={<Avatar person={p} size={18} ring={false} />} checked={samePerson(current, p)} disabled={samePerson(current, p)} onClick={() => pick(p)}>
          {displayName(p.displayName)}
          {samePerson(p, app.me) && <span className="text-ink-3"> (you)</span>}
        </MenuItem>
      ))}
      <div className="mx-1 my-1 h-px bg-line" />
      <MenuItem icon={<Avatar person={null} size={18} />} checked={!current} disabled={!current} onClick={() => pick(null)}>
        Unassigned
      </MenuItem>
    </MenuPopover>
  );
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

/** Story points, for teams that use them. */
function PointsSub({ current, onPick }) {
  return (
    <Sub icon={Gauge} label="Story points">
      {POINT_VALUES.map((v) => (
        <CM.Item key={v} className={ROW} disabled={v === current} onSelect={() => onPick(v)}>
          <span className="flex-1 font-mono tabular-nums">{v}</span>
          {v === current && <Check size={13} className="text-accent-text" />}
        </CM.Item>
      ))}
      {current != null && (
        <>
          <Sep />
          <CM.Item className={ROW} onSelect={() => onPick(null)}>
            Clear points
          </CM.Item>
        </>
      )}
    </Sub>
  );
}

async function copy(text, label) {
  try {
    await copyText(text);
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
      <CM.Trigger
        asChild
        onContextMenu={(e) => (origin.current = { left: e.clientX, top: e.clientY, width: 0, height: 0 })}
        // A right-click in a popup drawn elsewhere on the page (a form opened from the row) reaches here through React,
        // not the page: it's left to the browser's own menu, and the popup stays open.
        onContextMenuCapture={(e) => !e.currentTarget.contains(e.target) && e.stopPropagation()}
      >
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
      {!app.readOnly && (
        <>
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
        </>
      )}
      <Item icon={Copy} onSelect={bulk.copy}>
        Copy numbers and titles
      </Item>
      <Sep />
      {!app.readOnly && (
        <Item icon={Trash2} hint="Del" danger onSelect={() => askDelete(bulk.items)}>
          Delete {bulk.count} items...
        </Item>
      )}
      <Item icon={X} hint="Esc" onSelect={bulk.clear}>
        Clear selection
      </Item>
    </>
  );
}

function MenuBody({ item, app, origin }) {
  const { types, config, team, focusLane, focusInherited, pin, unpin, openItem, flyTo } = app;
  const timer = useTimerControl();
  const changeState = useChangeState();
  const move = useSetIteration();
  const assign = useAssign();
  const changePriority = useChangePriority();
  const changePoints = useChangePoints();
  const iterations = useIterations(team).data || [];
  const current = iterations.find((i) => i.timeFrame === 'current');
  const inCurrent = !!current && item.iterationPath === current.path;
  const lane = focusLane.get(item.id);
  const covered = !lane && focusInherited.get(item.id);
  const key = itemKey(item.id);
  const running = timer?.isRunning(key);
  // This week's timesheet, for "Add to timesheet" when the item has no row there yet.
  const week = weekOf();
  const weekRows = useWeek(week).data?.rows;
  const onSheet = !weekRows || weekRows.some((r) => r.key === key);
  const addRow = useAddRow();
  const { undo: removeEmpty } = useCopyRows();
  const meta = { kind: 'item', id: item.id, title: item.title, type: item.type };
  const addToSheet = () =>
    addRow.mutateAsync({ week, key, meta }).then(
      () =>
        record(
          `Added #${item.id} to the timesheet`,
          // Undo takes the row off only while it's still empty.
          { undo: () => removeEmpty.mutate({ week, keys: [key] }), redo: () => addRow.mutate({ week, key, meta }) },
          { title: `#${item.id} added to this week's timesheet`, description: item.title },
        ),
      (e) => toast.error(`Couldn't add #${item.id}`, { description: e.message }),
    );
  // The shortlist, then the extra states picked in Settings > Workflow, as in the item panel's state menu.
  const { short: states, more: moreStates } = item.state ? menuStates(config, types, item.type) : { short: [], more: [] };
  // Park (Settings > Workflow) for open work, Resume for parked work.
  const cat = item.state ? stateInfo(types, item).category : null;
  const isParked = !!types?.[item.type]?.states?.[item.state]?.parked;
  const park = (cat === 'todo' || cat === 'doing') && !isParked ? parkState(config, types, item.type) : null;
  const resume = isParked ? startState(config, types, item.type) : null;
  const stateRow = (s) => (
    <CM.Item key={s} className={ROW} disabled={s === item.state} onSelect={() => changeState(item, s)}>
      <span className="size-2 shrink-0 rounded-full" style={{ background: stateInfo(types, { type: item.type, state: s }).color }} />
      <span className="flex-1">{s}</span>
      {s === item.state && <Check size={13} className="text-accent-text" />}
    </CM.Item>
  );
  const url = item.url || `${location.origin}/#item=${item.id}`;
  const swap = swapType(types, item);
  const kinds = app.childTypes?.[item.type] || [];
  // Some type in the team's backlog takes it as a child.
  const movable = Object.values(app.childTypes || {}).some((k) => k.includes(item.type));
  const newChild = (type) => askNewItem({ parent: { id: item.id, type: item.type, title: item.title }, type });

  // These wait on the request's promise rather than passing callbacks to mutate(): the menu closes (and unmounts) as
  // soon as you pick something, and React Query drops mutate() callbacks for unmounted components, which lost the Undo
  // entry and the fly-in.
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
  const changeAssignee = (person) => assign(item, person);

  return (
    <>
      <CM.Label className="truncate px-2.5 pt-1 pb-1.5 text-[11.5px] text-ink-3">
        <span className="wi-id font-mono">#{item.id}</span> {item.title}
      </CM.Label>
      <Item icon={PanelRight} onSelect={() => openItem(item.id)}>
        Open
      </Item>
      <Item icon={SquareArrowOutUpRight} onSelect={() => openInNewTab(item.id)}>
        Open in new tab
      </Item>
      {item.url && (
        <Item icon={ExternalLink} onSelect={() => window.open(item.url, '_blank', 'noopener')}>
          Open in Azure DevOps
        </Item>
      )}
      {app.showInTree && !(app.view === 'sprint' && app.inTree?.(item.id)) && (
        <Item icon={ListTree} hint="T" onSelect={() => app.showInTree(item.id)}>
          View in tree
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
          {running ? 'Stop timer' : timer.isPaused(key) ? 'Resume timer' : 'Start timer'}
        </Item>
      )}
      {timer && running && (
        <Item icon={Pause} onSelect={() => timer.pauseTimer()}>
          Pause timer
        </Item>
      )}
      {!onSheet && app.time && (
        <Item icon={CalendarPlus} onSelect={addToSheet}>
          Add to timesheet
        </Item>
      )}
      <Sep />
      {/* Changes to the item, left out when the token can't make them. */}
      {!app.readOnly && (
        <>
      {states.length > 0 && (
        <Sub icon={Check} label="State">
          {states.map(stateRow)}
          {moreStates.length > 0 && <Sep />}
          {moreStates.map(stateRow)}
        </Sub>
      )}
      {park && park !== item.state && (
        <Item icon={SquareParking} hint={park} onSelect={() => changeState(item, park)}>
          Park
        </Item>
      )}
      {resume && resume !== item.state && (
        <Item icon={Play} hint={resume} onSelect={() => changeState(item, resume)}>
          Resume
        </Item>
      )}
      <AssignSub app={app} current={item.assignedTo || null} onPick={changeAssignee} />
      {config?.usePriority && item.priority != null && <PrioritySub current={item.priority} onPick={(p) => changePriority(item, p)} />}
      {config?.useStoryPoints && takesPoints(item) && <PointsSub current={item.effort ?? null} onPick={(p) => changePoints(item, p)} />}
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
        </>
      )}
      <Sub icon={Copy} label="Copy">
        <Item icon={Hash} onSelect={() => copy(`#${item.id} ${item.title}`, 'reference')}>
          Number and title
        </Item>
        {app.dev && (
          <Item icon={GitBranch} hint="b" onSelect={() => copy(branchName(config, item), 'branch name')}>
            Branch name
          </Item>
        )}
        <Item icon={Link2} onSelect={() => copy(url, 'link')}>
          Link
        </Item>
      </Sub>
      {!app.readOnly && (
        <>
          {/* A child, of the types the team's backlog takes under this one (Bugs follow its "Working with bugs"
              setting): one row for one type, else a submenu. Opens New work item under it. */}
          {kinds.length === 1 ? (
            <Item icon={Plus} onSelect={() => newChild(kinds[0])}>
              New {kinds[0]}...
            </Item>
          ) : kinds.length > 1 ? (
            <Sub icon={Plus} label="New">
              {kinds.map((k) => (
                <TypeItem key={k} type={k} onSelect={() => newChild(k)} />
              ))}
            </Sub>
          ) : null}
          {/* Most often a story put under the wrong feature, or a task under the wrong story. */}
          {movable && (
            <Item icon={CornerLeftUp} onSelect={() => askParent(item)}>
              Change parent...
            </Item>
          )}
          <Item icon={Tag} hint={item.tags?.length ? item.tags.join(', ') : null} onSelect={() => askTags(item)}>
            Tags...
          </Item>
          {swap && (
            <Item icon={ArrowRightLeft} onSelect={() => askChangeType(item)}>
              Change to {swap}...
            </Item>
          )}
          {item.iterationPath && (
            <Item icon={Split} onSelect={() => askSplit(item)}>
              Split...
            </Item>
          )}
          <Sep />
          <Item icon={Trash2} hint="Del" danger onSelect={() => askDelete([item])}>
            Delete...
          </Item>
        </>
      )}
    </>
  );
}
