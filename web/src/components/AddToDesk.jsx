import { useMemo, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Command } from 'cmdk';
import { Loader2, Plus } from 'lucide-react';
import { useDebounced, useFind } from '../lib/api.js';
import { cx } from '../lib/util.js';
import { Truncate, TypeIcon, useApp } from './ui.jsx';

const iterName = (p) => (p || '').split('\\').pop();

/** Search sprint items first, then the whole project, and pin the pick to Now (Enter) or Up next (Shift+Enter). */
export function AddToDesk({ sprintItems, pinnedIds, onPin, label = 'Add' }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim(), 250);
  const { team } = useApp();
  const remote = useFind(q, team);
  const needle = search.trim().toLowerCase().replace(/^#/, '');
  const pinned = new Set(pinnedIds);
  // cmdk's onSelect has no event, so the last key or pointer press records whether Shift was held.
  const shift = useRef(false);

  const sprintHits = useMemo(() => {
    if (!needle) return sprintItems.slice(0, 12);
    return sprintItems.filter((i) => String(i.id).includes(needle) || i.title.toLowerCase().includes(needle)).slice(0, 12);
  }, [needle, sprintItems]);
  const sprintIds = new Set(sprintItems.map((i) => i.id));
  const otherHits = (remote.data?.matches || [])
    .filter((m) => !sprintIds.has(m.id))
    .sort((a, b) => (b.changedDate || '').localeCompare(a.changedDate || ''))
    .slice(0, 15);

  const pick = (id, lane) => {
    onPin(id, lane);
    setOpen(false);
    setSearch('');
  };
  const Row = ({ i, offSprint }) => (
    <Command.Item
      value={`${offSprint ? 'o' : 's'}-${i.id}`}
      keywords={[String(i.id), i.title]}
      onSelect={() => pick(i.id, shift.current ? 'next' : 'now')}
      className="group/row flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px]"
    >
      <TypeIcon type={i.type} size={10} />
      <span className="wi-id w-[56px] shrink-0 font-mono text-[11.5px] text-ink-2">{i.id}</span>
      <span className="min-w-0 flex-1">
        <Truncate className="block text-ink">{i.title}</Truncate>
        {offSprint && (
          <Truncate className="block text-[11px] text-ink-3">
            {iterName(i.iterationPath)}
            {i.path?.length ? ` · ${i.path[i.path.length - 1].title}` : ''} · {i.state}
          </Truncate>
        )}
      </span>
      {pinned.has(i.id) ? (
        <span className="shrink-0 text-[11px] text-ink-3">on Desk</span>
      ) : (
        <span className="flex shrink-0 overflow-hidden rounded-md border border-line text-[11.5px] font-medium group-data-[selected=true]/row:border-line-strong">
          {[
            ['now', 'Now'],
            ['next', 'Up next'],
          ].map(([lane, text], k) => (
            <button
              key={lane}
              type="button"
              onPointerDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation();
                pick(i.id, lane);
              }}
              className={cx(
                'px-2 py-0.5 text-ink-3 hover:bg-accent-soft hover:text-accent-text',
                k === 0 && 'border-r border-line group-data-[selected=true]/row:text-ink',
              )}
              aria-label={`Add #${i.id} to ${text}`}
            >
              {text}
            </button>
          ))}
        </span>
      )}
    </Command.Item>
  );

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className="flex items-center gap-1 rounded-md px-1.5 py-0.5 font-normal normal-case tracking-normal text-ink-3 hover:bg-hover hover:text-ink">
          <Plus size={12} /> {label}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} className="z-[80] w-[480px] overflow-hidden rounded-xl border border-line-strong bg-raised shadow-2xl shadow-black/25 data-[state=open]:animate-rise">
          <Command
            loop
            shouldFilter={false}
            onKeyDownCapture={(e) => {
              shift.current = e.shiftKey;
            }}
            onPointerDownCapture={(e) => {
              shift.current = e.shiftKey;
            }}
          >
            <div className="flex items-center border-b border-line pr-3">
              <Command.Input
                autoFocus
                value={search}
                onValueChange={setSearch}
                placeholder="Find a work item to add to your Desk..."
                className="h-11 w-full bg-transparent px-3 text-[13px] text-ink outline-none placeholder:text-ink-3"
              />
              {remote.isFetching && <Loader2 size={14} className="animate-spin text-ink-3" />}
            </div>
            <Command.List className="max-h-[380px] overflow-y-auto p-1.5">
              {sprintHits.length > 0 && (
                <Command.Group heading="In this sprint">
                  {sprintHits.map((i) => (
                    <Row key={i.id} i={i} />
                  ))}
                </Command.Group>
              )}
              {otherHits.length > 0 && (
                <Command.Group heading="Outside this sprint">
                  {otherHits.map((i) => (
                    <Row key={i.id} i={i} offSprint />
                  ))}
                </Command.Group>
              )}
              {!sprintHits.length && !otherHits.length && (
                <div className={cx('px-3 py-6 text-center text-[12.5px] text-ink-3')}>
                  {q.length < 3 ? 'Type at least 3 characters to search the whole project.' : remote.isFetching ? 'Searching...' : 'No matches.'}
                </div>
              )}
            </Command.List>
            <div className="border-t border-line px-3 py-2 text-[11px] text-ink-3">
              <kbd>Enter</kbd> adds to Now · <kbd>Shift</kbd>+<kbd>Enter</kbd> adds to Up next
            </div>
          </Command>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
