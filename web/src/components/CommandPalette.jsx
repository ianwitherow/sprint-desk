import { useState } from 'react';
import { useDebounced, useFind } from '../lib/api.js';
import * as Dialog from '@radix-ui/react-dialog';
import { Command } from 'cmdk';
import { ArrowUpRight, CalendarDays, FolderGit2, Hash, Layers, Search, SlidersHorizontal, Star } from 'lucide-react';
import { ALL_REPOS, FAVORITE_REPOS } from '../lib/api.js';
import { timeAgo } from '../lib/util.js';
import { StateLabel, TypeIcon } from './ui.jsx';

function Item({ value, keywords, onSelect, children }) {
  return (
    <Command.Item value={value} keywords={keywords} onSelect={onSelect} className="flex items-center gap-3 rounded-lg px-3 py-2 text-[13px]">
      {children}
    </Command.Item>
  );
}

export function CommandPalette({ open, onOpenChange, items, iterations, repos, favorites, actions, onOpenItem, onIteration, onRepo }) {
  const [search, setSearch] = useState('');
  const close = () => onOpenChange(false);
  const run = (fn) => () => {
    fn();
    close();
  };
  const idMatch = search.trim().match(/^#?(\d{2,7})$/);
  // Project-wide matches appear under sprint items, for work outside the sprint.
  const q = useDebounced(search.trim(), 250);
  const remote = useFind(open && !idMatch ? q : '');
  const inList = new Set(items.map((i) => i.id));
  const others = (remote.data?.matches || []).filter((m) => !inList.has(m.id)).slice(0, 12);
  const favSet = new Set((favorites || []).map((f) => f.toLowerCase()));
  const sortedRepos = [...(repos || [])].sort((a, b) => favSet.has(b.name.toLowerCase()) - favSet.has(a.name.toLowerCase()));

  return (
    <Dialog.Root open={open} onOpenChange={(o) => (onOpenChange(o), o || setSearch(''))}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/40 backdrop-blur-[2px] data-[state=open]:animate-[rise_.2s_both]" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-[12vh] left-1/2 z-[71] w-[min(640px,calc(100vw-32px))] -translate-x-1/2 overflow-hidden rounded-2xl border border-line-strong bg-raised shadow-[0_30px_100px_-20px_rgba(0,0,0,0.6)] data-[state=open]:animate-rise"
        >
          <Dialog.Title className="sr-only">Command palette</Dialog.Title>
          <Command loop>
            <div className="flex items-center gap-3 border-b border-line px-4">
              <Search size={17} className="text-ink-3" />
              <Command.Input
                value={search}
                onValueChange={setSearch}
                placeholder="Search work items, sprints, repositories, actions..."
                className="h-14 w-full bg-transparent text-[15px] text-ink outline-none placeholder:text-ink-3"
              />
              <kbd>Esc</kbd>
            </div>
            <Command.List className="max-h-[min(520px,62vh)] overflow-y-auto overscroll-contain p-2">
              <Command.Empty>Nothing found.</Command.Empty>
              {idMatch && (
                <Command.Group heading="Go to">
                  <Item value={`goto-${idMatch[1]}`} keywords={[search]} onSelect={run(() => onOpenItem(Number(idMatch[1])))}>
                    <ArrowUpRight size={15} className="text-accent-text" />
                    Open work item <span className="font-mono">#{idMatch[1]}</span>
                  </Item>
                </Command.Group>
              )}
              <Command.Group heading="Sprint items">
                {items.map((i) => (
                  <Item key={i.id} value={`item-${i.id}`} keywords={[String(i.id), i.title, i.assignedTo?.displayName || '', i.type]} onSelect={run(() => onOpenItem(i.id))}>
                    <TypeIcon type={i.type} size={11} />
                    <span className="w-14 shrink-0 font-mono text-[11.5px] text-ink-3">{i.id}</span>
                    <span className={i.inSprint ? 'min-w-0 flex-1 truncate' : 'min-w-0 flex-1 truncate text-ink-3'}>{i.title}</span>
                    <StateLabel item={i} className="w-[120px] shrink-0" />
                  </Item>
                ))}
              </Command.Group>
              {others.length > 0 && (
                <Command.Group heading="Outside this sprint">
                  {others.map((i) => (
                    <Item key={i.id} value={`other-${i.id}`} keywords={[String(i.id), i.title, search]} onSelect={run(() => onOpenItem(i.id))}>
                      <TypeIcon type={i.type} size={11} />
                      <span className="w-14 shrink-0 font-mono text-[11.5px] text-ink-3">{i.id}</span>
                      <span className="min-w-0 flex-1 truncate">{i.title}</span>
                      <span className="w-[140px] shrink-0 truncate text-right text-[11.5px] text-ink-3">{(i.iterationPath || '').split('\\').pop()}</span>
                    </Item>
                  ))}
                </Command.Group>
              )}
              <Command.Group heading="Actions">
                {actions.map((a) => (
                  <Item key={a.id} value={`action-${a.id}`} keywords={[a.label]} onSelect={run(a.run)}>
                    {a.icon || <SlidersHorizontal size={15} className="text-ink-3" />}
                    <span className="flex-1">{a.label}</span>
                    {a.hint && <span className="text-[11.5px] text-ink-3">{a.hint}</span>}
                  </Item>
                ))}
              </Command.Group>
              <Command.Group heading="Switch sprint">
                {iterations
                  .filter((i) => i.startDate)
                  .slice()
                  .reverse()
                  .map((i) => (
                    <Item key={i.id} value={`iter-${i.id}`} keywords={[i.name, 'sprint']} onSelect={run(() => onIteration(i.id))}>
                      <CalendarDays size={15} className="text-ink-3" />
                      <span className="flex-1">{i.name}</span>
                      {i.timeFrame === 'current' && <span className="text-[11.5px] text-accent-text">current</span>}
                    </Item>
                  ))}
              </Command.Group>
              <Command.Group heading="Show pushes from">
                <Item value="repo-all" keywords={['all repositories', 'feed', 'pushes']} onSelect={run(() => onRepo(ALL_REPOS))}>
                  <Layers size={15} className="text-accent-text" /> All active repositories
                </Item>
                {favorites?.length > 0 && (
                  <Item value="repo-favs" keywords={['favorite repositories', 'feed', 'pushes']} onSelect={run(() => onRepo(FAVORITE_REPOS))}>
                    <Star size={15} className="fill-warn text-warn" /> Favorite repositories
                  </Item>
                )}
                {sortedRepos.map((r) => (
                  <Item key={r.id} value={`repo-${r.name}`} keywords={[r.name, 'repo']} onSelect={run(() => onRepo(r.name))}>
                    {favSet.has(r.name.toLowerCase()) ? <Star size={15} className="fill-warn text-warn" /> : <FolderGit2 size={15} className="text-ink-3" />}
                    <span className="flex-1 truncate">{r.name}</span>
                    {r.lastPush && <span className="text-[11.5px] text-ink-3">{timeAgo(r.lastPush)}</span>}
                  </Item>
                ))}
              </Command.Group>
            </Command.List>
            <div className="flex items-center gap-4 border-t border-line px-4 py-2 text-[11.5px] text-ink-3">
              <span><kbd>↑</kbd> <kbd>↓</kbd> navigate</span>
              <span><kbd>Enter</kbd> select</span>
              <span className="ml-auto flex items-center gap-1"><Hash size={12} /> Type a number to open any work item</span>
            </div>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
