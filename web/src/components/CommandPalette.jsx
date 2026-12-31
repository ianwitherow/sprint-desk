import { useEffect, useMemo, useRef, useState } from 'react';
import { useCan, useDebounced, useFind } from '../lib/api.js';
import * as Dialog from '@radix-ui/react-dialog';
import { Command, defaultFilter, useCommandState } from 'cmdk';
import { ArrowUpRight, CalendarDays, FolderGit2, Hash, Layers, Loader2, Search, SlidersHorizontal, Star } from 'lucide-react';
import { ALL_REPOS, FAVORITE_REPOS } from '../lib/api.js';
import { cx, fmtDate, nameFormatter, timeAgo } from '../lib/util.js';
import { opensItem } from '../lib/newTab.js';
import { dragItem } from '../lib/drag.js';
import { StateDot, StateLabel, Tip, Truncate, TypeIcon, useApp, CloseX } from './ui.jsx';
import { ItemContextMenu } from './ItemContextMenu.jsx';

// The most of the view's own items the list shows at once.
const SHOWN = 50;

// Server matches (whole words in a title or description) rank below what's spelled out in the view's own items and
// above their fuzzy matches, so they lead when the view only has near misses.
const OTHER_SCORE = 0.6;
const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * How well a work item matches the search, 0 to 1, for ranking: its id, then the title starting with the search, the
 * search as whole words in the title, anywhere in the title, every word of it somewhere (word starts first), and last
 * cmdk's fuzzy match (letters in order), which still finds things but ranks below anything spelled out.
 */
// Recent activity counts too: a match's score is scaled from RECENT_FLOOR (long untouched) up to 1 (changed today),
// halving every RECENT_HALF_LIFE days, so a recent near match can pass an old exact one but never a fuzzy one.
const RECENT_FLOOR = 0.88;
const RECENT_HALF_LIFE = 14;
const recency = (iso) => {
  const days = iso ? (Date.now() - Date.parse(iso)) / 86400000 : Infinity;
  return RECENT_FLOOR + (1 - RECENT_FLOOR) * 0.5 ** (Math.max(0, days) / RECENT_HALF_LIFE);
};

function itemScore(search, [id, title = '', ...rest], changed) {
  const tier = matchTier(search, [id, title, ...rest]);
  return tier === 1 ? 1 : tier * recency(changed);
}

function matchTier(search, [id, title = '', ...rest]) {
  const q = search.trim().toLowerCase().replace(/^#(?=\d)/, '');
  if (!q) return 1;
  const t = title.toLowerCase();
  if (id === q) return 1;
  if (t.startsWith(q)) return 0.97;
  if (new RegExp(`\\b${escapeRe(q)}\\b`).test(t)) return 0.94;
  if (/^\d+$/.test(q) && id.startsWith(q)) return 0.92;
  if (t.includes(q)) return 0.9;
  const words = q.split(/\s+/);
  const all = [t, ...rest.map((x) => x.toLowerCase())].join(' ');
  if (words.every((w) => new RegExp(`\\b${escapeRe(w)}`).test(all))) return 0.8;
  if (words.every((w) => all.includes(w))) return 0.7;
  return 0.5 * defaultFilter(id, search, [title, ...rest]);
}

function Item({ value, keywords, onSelect, children, ...rest }) {
  return (
    <Command.Item value={value} keywords={keywords} onSelect={onSelect} className="flex items-center gap-3 rounded-lg px-3 py-2 text-[13px]" {...rest}>
      {children}
    </Command.Item>
  );
}

/** Where an item sits, for its hover: its parents (top first), the item, and its sprint. */
function Where({ item, chain }) {
  const { sprintByPath } = useApp();
  const path = item.iterationPath || '';
  const sprint = sprintByPath?.get(path);
  const name = sprint?.name || (item.inBacklog || !path.includes('\\') ? 'Backlog' : path.split('\\').pop());
  return (
    <div className="max-w-[380px] py-0.5">
      {/* As Lineage: the item's own title wraps (its full title, which the row cuts off); the parents above it truncate. */}
      {[...chain, item].map((i, k) => (
        <div key={i.id} className={cx('flex min-w-0 items-baseline gap-1.5 py-0.5', i === item ? 'font-medium' : 'text-ink-2')} style={{ paddingLeft: k * 12 }}>
          <span className="flex h-[1lh] shrink-0 items-center self-start">
            <TypeIcon type={i.type} size={9} tip={false} />
          </span>
          <span className="shrink-0 font-mono text-[10.5px] tabular-nums">{i.id}</span>
          <span className={i === item ? 'min-w-0 break-words' : 'truncate'}>{i.title}</span>
        </div>
      ))}
      {path && (
        <div className="mt-1 flex items-center gap-1.5 border-t border-line pt-1.5 text-ink-2">
          <CalendarDays size={11} className="shrink-0 text-ink-3" />
          {name}
          {sprint?.startDate && (
            <span className="text-ink-3">
              {fmtDate(sprint.startDate)} - {fmtDate(sprint.finishDate)}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * A work item in the results: hover shows where it sits, right-click gives its menu, and it drags like any item link.
 * The palette gets out of the way once a drag starts, so it can land on the page.
 */
function WorkItem({ item, chain, value, keywords, onSelect, onDragOut, children }) {
  return (
    <ItemContextMenu item={item}>
      <Item value={value} keywords={keywords} onSelect={onSelect} {...opensItem(item.id)} draggable onDragStart={(e) => (dragItem(e, item.id, 'link'), setTimeout(onDragOut, 0))}>
        <Tip content={<Where item={item} chain={chain} />} side="right">
          <span className="flex min-w-0 flex-1 items-center gap-3">{children}</span>
        </Tip>
      </Item>
    </ItemContextMenu>
  );
}

/**
 * Elsewhere's heading and spinner while Azure DevOps is searched and the quick answer found nothing, so matches it
 * adds don't pop in unannounced. Not when nothing else shows either: the list's own "Searching..." says it then.
 */
function SearchingElsewhere() {
  const any = useCommandState((s) => s.filtered.count > 0);
  if (!any) return null;
  return (
    <div cmdk-group-heading="" className="flex items-center gap-1.5">
      Elsewhere
      <Loader2 size={11} className="animate-spin" aria-label="Searching" />
    </div>
  );
}

export function CommandPalette({ open, onOpenChange, items, iterations, repos, favorites, actions, onOpenItem, onIteration, onRepo }) {
  const [search, setSearch] = useState('');
  // Cleared as it opens rather than as it closes, so the list doesn't change while it animates out.
  useEffect(() => {
    if (open) setSearch('');
  }, [open]);
  const close = () => onOpenChange(false);
  const run = (fn) => () => {
    fn();
    close();
  };
  // "Open work item" only for a number as long as the ids here (one digit either way), so a year or a phone number
  // doesn't offer one.
  const idLength = String(items.reduce((m, i) => Math.max(m, i.id), 0)).length;
  const idMatch = search.trim().match(idLength > 1 ? new RegExp(`^#?(\\d{${Math.max(2, idLength - 1)},${idLength + 1}})$`) : /^#?(\d{4,7})$/);
  // Project-wide matches appear under sprint items, for work outside the sprint.
  const q = useDebounced(search.trim(), 250);
  // The server's quick answer comes from memory, so it's asked sooner.
  const fastQ = useDebounced(search.trim(), 60);
  const { me, sprintPeople } = useApp();
  // The view's own items, best matches first and only the first SHOWN: rendering every item (hundreds in Everything)
  // made the palette take seconds to open.
  const keywordsOf = (i) => [String(i.id), i.title, i.assignedTo?.displayName || '', i.type];
  const shown = useMemo(() => {
    const s = search.trim();
    if (!open) return [];
    if (!s) return items.slice(0, SHOWN).map((i) => [i, 1]);
    return items
      .map((i) => [i, itemScore(s, keywordsOf(i), i.changedDate)])
      .filter(([, score]) => score > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, SHOWN);
  }, [open, items, search]);
  // When the view only has near misses (fuzzy), the matches from elsewhere lead.
  const bestHere = shown[0]?.[1] ?? 0;
  const byId = new Map(items.map((i) => [i.id, i]));
  const chainOf = (i) => {
    const chain = [];
    for (let p = byId.get(i.parentId); p && chain.length < 10; p = byId.get(p.parentId)) chain.unshift(p);
    return chain;
  };
  const firstName = nameFormatter([me, ...(sprintPeople || [])].filter(Boolean), 'first');
  const who = (i) => (
    <span className="w-[84px] shrink-0 truncate text-[11.5px] text-ink-3 max-md:hidden">{i.assignedTo?.displayName ? firstName(i.assignedTo.displayName) : ''}</span>
  );
  // Every team's work, not just this one's: what you're after may sit in another team's area.
  const remote = useFind(open && !idMatch ? q : '', '*', open && !idMatch && search.trim().length >= 3 ? fastQ : '');
  const { pushes: code } = useCan();
  const inList = new Set(items.map((i) => i.id));
  // Matches for what's typed, or, while those load, for the start of it (dimmed): never an earlier, different search.
  const typed = search.trim().toLowerCase();
  const answered = (remote.data?.q || '').toLowerCase();
  const answerFits = !!answered && typed.startsWith(answered);
  const answerOld = answerFits && answered !== typed;
  // Project matches come already matched by the server (title or description) and sorted newest-changed first.
  const others = (answerFits ? remote.data?.matches || [] : [])
    .filter((m) => !inList.has(m.id))
    .sort((a, b) => (b.changedDate || '').localeCompare(a.changedDate || '') || b.id - a.id)
    .slice(0, 12);
  // cmdk keeps its highlighted row when results arrive and re-sorts around it, which can leave the list scrolled to
  // the middle. Each new search, and each new set of server matches, starts again from the top result instead.
  const [selected, setSelected] = useState('');
  const listRef = useRef(null);
  const othersKey = others.map((o) => o.id).join(',');
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const list = listRef.current;
      if (!list) return;
      list.scrollTop = 0;
      const first = list.querySelector('[cmdk-item]:not([aria-disabled="true"])');
      if (first) setSelected(first.getAttribute('data-value'));
    });
    return () => cancelAnimationFrame(frame);
  }, [open, search, othersKey]);
  const favSet = new Set((favorites || []).map((f) => f.toLowerCase()));
  const sortedRepos = [...(repos || [])].sort((a, b) => favSet.has(b.name.toLowerCase()) - favSet.has(a.name.toLowerCase()));

  const othersFirst = !!search.trim() && others.length > 0 && bestHere < OTHER_SCORE;
  const changedOf = new Map([...items.map((i) => [`item-${i.id}`, i.changedDate]), ...others.map((i) => [`other-${i.id}`, i.changedDate])]);
  const hereGroup = (
    <Command.Group key="here" heading="Sprint items">
      {shown.map(([i]) => (
        <WorkItem
          key={i.id}
          item={i}
          chain={chainOf(i)}
          value={`item-${i.id}`}
          keywords={keywordsOf(i)}
          onSelect={run(() => onOpenItem(i.id))}
          onDragOut={close}
        >
          <TypeIcon type={i.type} size={11} tip={false} />
          <span className="wi-id w-14 shrink-0 font-mono text-[11.5px] text-ink-3 max-md:w-auto">{i.id}</span>
          <span className={cx('min-w-0 flex-1 truncate', !i.inSprint && 'text-ink-3')}>{i.title}</span>
          {who(i)}
          <StateLabel item={i} className="w-[120px] shrink-0 max-md:hidden" />
          <span className="flex md:hidden">
            <StateDot item={i} />
          </span>
        </WorkItem>
      ))}
    </Command.Group>
  );
  const elsewhereGroup = others.length > 0 && (
    <Command.Group
      key="elsewhere"
      className={cx('transition-opacity', answerOld && 'opacity-50')}
      heading={
        <span className="flex items-center gap-1.5">
          Elsewhere
          {/* Azure DevOps is still being searched: these may change. */}
          {remote.isFetching && <Loader2 size={11} className="animate-spin" aria-label="Searching" />}
        </span>
      }
    >
      {others.map((i) => (
        <WorkItem
          key={i.id}
          item={i}
          chain={i.path || []}
          value={`other-${i.id}`}
          keywords={[String(i.id), i.title, search]}
          onSelect={run(() => onOpenItem(i.id))}
          onDragOut={close}
        >
          <TypeIcon type={i.type} size={11} tip={false} />
          <span className="wi-id w-14 shrink-0 font-mono text-[11.5px] text-ink-3 max-md:w-auto">{i.id}</span>
          <span className="min-w-0 flex-1 truncate">{i.title}</span>
          {who(i)}
          <span className="w-[150px] shrink-0 truncate text-right text-[11.5px] text-ink-3 max-md:hidden">
            {(i.areaPath || '').split('\\').pop()} · {i.inBacklog || !(i.iterationPath || '').includes('\\') ? 'Backlog' : (i.iterationPath || '').split('\\').pop()}
          </span>
        </WorkItem>
      ))}
    </Command.Group>
  );

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/40 backdrop-blur-[2px] data-[state=open]:animate-[rise_.2s_both] data-[state=closed]:animate-fade-out" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-[12vh] left-1/2 z-[71] w-[min(640px,calc(100vw-32px))] max-md:top-[calc(env(safe-area-inset-top)+10px)] max-md:w-[calc(100vw-20px)] -translate-x-1/2 overflow-hidden rounded-2xl border border-line-strong bg-raised shadow-[0_30px_100px_-20px_rgba(0,0,0,0.6)] data-[state=open]:animate-rise data-[state=closed]:animate-sink"
        >
          <Dialog.Title className="sr-only">Command palette</Dialog.Title>
          {/* cmdk only re-scores an item when its value changes, so server matches would be filtered against stale
              keywords as you type; they skip its filter and keep the server's order. */}
          <Command loop value={selected} onValueChange={setSelected} filter={(value, search, keywords) => (value.startsWith('other-') ? OTHER_SCORE * recency(changedOf.get(value)) : value.startsWith('item-') ? itemScore(search, keywords, changedOf.get(value)) : defaultFilter(value, search, keywords))}>
            <div className="flex items-center gap-3 border-b border-line px-4">
              <Search size={17} className="text-ink-3" />
              <Command.Input
                value={search}
                onValueChange={setSearch}
                placeholder="Search work items, sprints, repositories, actions..."
                className="h-14 w-full bg-transparent text-[15px] text-ink outline-none placeholder:text-ink-3"
              />
              <kbd>Esc</kbd>
              <CloseX small className="-mr-1.5" onClick={() => onOpenChange(false)} />
            </div>
            <Command.List ref={listRef} className="max-h-[min(520px,62vh)] overflow-y-auto overscroll-contain p-2 max-md:max-h-[50dvh]">
              {/* The project search runs once typing settles, so it isn't "nothing" until that has come back. */}
              <Command.Empty>
                {remote.isFetching || (search.trim().length >= 3 && q !== search.trim()) ? (
                  'Searching...'
                ) : remote.isError ? (
                  <span className="text-[12px] text-danger">Couldn't search the project: {remote.error.message}</span>
                ) : (
                  'Nothing found.'
                )}
              </Command.Empty>
              {idMatch && (
                <Command.Group heading="Go to">
                  <Item value={`goto-${idMatch[1]}`} keywords={[search]} {...opensItem(Number(idMatch[1]))} onSelect={run(() => onOpenItem(Number(idMatch[1])))}>
                    <ArrowUpRight size={15} className="text-accent-text" />
                    Open work item <span className="wi-id font-mono">#{idMatch[1]}</span>
                  </Item>
                </Command.Group>
              )}
              {othersFirst ? [elsewhereGroup, hereGroup] : [hereGroup, elsewhereGroup]}
              {!elsewhereGroup && !idMatch && typed.length >= 3 && remote.isFetching && <SearchingElsewhere />}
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
              {code && (
              <Command.Group heading="Show pushes from">
                <Item value="repo-all" keywords={['all repositories', 'feed', 'pushes']} onSelect={run(() => onRepo(ALL_REPOS))}>
                  <Layers size={15} className="text-accent-text" /> All active repositories
                </Item>
                {favorites?.length > 0 && (
                  <Item value="repo-favs" keywords={['your repositories', 'favorite repositories', 'feed', 'pushes']} onSelect={run(() => onRepo(FAVORITE_REPOS))}>
                    <Star size={15} className="fill-warn text-warn" /> Your repositories
                  </Item>
                )}
                {sortedRepos.map((r) => (
                  <Item key={r.id} value={`repo-${r.name}`} keywords={[r.name, 'repo']} onSelect={run(() => onRepo(r.name))}>
                    {favSet.has(r.name.toLowerCase()) ? <Star size={15} className="fill-warn text-warn" /> : <FolderGit2 size={15} className="text-ink-3" />}
                    <Truncate className="flex-1">{r.name}</Truncate>
                    {r.lastPush && <span className="text-[11.5px] text-ink-3">{timeAgo(r.lastPush)}</span>}
                  </Item>
                ))}
              </Command.Group>
              )}
            </Command.List>
            <div className="flex items-center gap-4 border-t border-line px-4 py-2 text-[11.5px] text-ink-3 max-md:hidden">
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
