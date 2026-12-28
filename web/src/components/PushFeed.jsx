import { Fragment, forwardRef, memo, useMemo, useRef, useState } from 'react';
import { CalendarDays, GitBranch, PanelRightClose, PanelRightOpen, Radio, RefreshCw, Search, X } from 'lucide-react';
import { ALL_REPOS, FAVORITE_REPOS, repoSet, usePushes } from '../lib/api.js';
import { cx, dayLabel, displayName, load, save, splitRefs, timeAgo } from '../lib/util.js';
import { opensItem } from '../lib/newTab.js';
import { isMine } from '../lib/workitems.js';
import { Avatar, Chip, Empty, IconButton, Skeleton, Tip, Truncate, useApp } from './ui.jsx';
import { RepoPicker } from './RepoPicker.jsx';

const GROUP_GAP_MS = 3 * 60 * 60 * 1000;
const MAX_COMMITS = 4;

/** Collapse back-to-back pushes by the same person to the same branch into one entry. */
export function groupPushes(pushes) {
  const out = [];
  for (const p of pushes) {
    const key = `${p.pushedBy.id || p.pushedBy.displayName}|${p.repo?.name}|${p.refs.map((r) => r.name).sort().join(',')}`;
    const prev = out[out.length - 1];
    if (prev && prev.key === key && new Date(prev.oldest) - new Date(p.date) < GROUP_GAP_MS) {
      const seen = new Set(prev.commits.map((c) => c.id));
      prev.commits.push(...p.commits.filter((c) => !seen.has(c.id)));
      prev.oldest = p.date;
      prev.ids.push(p.id);
      prev.refs = prev.refs.map((r) => ({ ...r, created: r.created || p.refs.find((x) => x.name === r.name)?.created }));
      continue;
    }
    out.push({ ...p, key, oldest: p.date, ids: [p.id], commits: [...p.commits] });
  }
  return out;
}

/** Commit text with its #ids as buttons that open the item. */
export function RefText({ text, onOpen }) {
  const { sprintIds } = useApp();
  return splitRefs(text || '').map((part, i) =>
    part.id ? (
      <button
        key={i}
        type="button"
        {...opensItem(part.id)}
        onClick={() => onOpen(part.id)}
        className={cx('font-semibold text-accent-text hover:underline', sprintIds.has(part.id) && 'rounded bg-accent-soft px-1')}
      >
        {part.text}
      </button>
    ) : (
      <Fragment key={i}>{part.text}</Fragment>
    ),
  );
}

export const CommitMessage = forwardRef(function CommitMessage({ message, onOpen, ...props }, ref) {
  return (
    <span ref={ref} {...props} className="min-w-0 truncate text-ink-2">
      <RefText text={(message || '').split('\n')[0]} onOpen={onOpen} />
    </span>
  );
});

function CommitList({ commits, pushedBy, onOpen }) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? commits : commits.slice(0, MAX_COMMITS);
  const extra = commits.length - shown.length;
  return (
    <ul className="mt-2 space-y-1">
      {shown.map((c) => (
        <li key={c.id} className="flex min-w-0 items-baseline gap-2.5 text-[12.5px]">
          <a href={c.url} target="_blank" rel="noopener noreferrer" className="shrink-0 font-mono text-[11.5px] text-ink-3 hover:text-accent-text">
            {c.id.slice(0, 7)}
          </a>
          <Tip content={<RefText text={c.message + (c.author && c.author !== pushedBy.displayName ? `\n\nAuthor: ${c.author}` : '')} onOpen={onOpen} />} side="left">
            <CommitMessage message={c.message} onOpen={onOpen} />
          </Tip>
        </li>
      ))}
      {extra > 0 && (
        <li>
          <button type="button" onClick={() => setExpanded(true)} className="text-[12px] text-ink-3 hover:text-ink">
            + {extra} more commit{extra === 1 ? '' : 's'}
          </button>
        </li>
      )}
    </ul>
  );
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Explains a push that added no new commits: a fast-forward, a new branch, a reset, or a force-push. */
function Movement({ push, onOpen }) {
  const m = push.movement;
  if (push.refs.every((r) => r.deleted)) return null;
  const note = (children) => (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 text-[12px] text-ink-3">{children}</div>
  );
  if (!m || m.kind === 'same') return note('Re-pushed with no changes');
  if (m.kind === 'created') {
    return (
      <>
        {note(<>Branched from an existing commit</>)}
        <CommitList commits={[m.head]} pushedBy={push.pushedBy} onOpen={onOpen} />
      </>
    );
  }
  const files = m.files ? ` · ${plural(m.files, 'file')} changed` : '';
  const headline =
    m.kind === 'forward'
      ? `Fast-forwarded with ${plural(m.ahead, 'commit')} already on the server${files}`
      : m.kind === 'reset'
        ? `Reset back ${plural(m.behind, 'commit')}`
        : `Force-pushed: ${m.ahead} added, ${m.behind} dropped${files}`;
  return (
    <>
      {note(
        <span className={cx('inline-flex items-center gap-1.5 rounded-md px-1.5 py-px', m.kind === 'forward' ? 'bg-sunken text-ink-2' : 'bg-warn-soft text-warn')}>
          {headline}
        </span>,
      )}
      {m.commits.length > 0 && <CommitList commits={m.commits} pushedBy={push.pushedBy} onOpen={onOpen} />}
    </>
  );
}

/** clock: the time of day instead of how long ago (under a day heading). */
export function Push({ push, multiRepo, fresh, onOpen, clock = false }) {
  const webUrl = push.repo?.webUrl;
  return (
    <div className={cx('relative grid grid-cols-[28px_minmax(0,1fr)] gap-3 py-3', fresh && 'rounded-lg bg-accent-soft/60 transition-colors duration-[3000ms]')}>
      <div className="relative z-[1] flex justify-center pt-0.5">
        <Avatar person={push.pushedBy} size={26} />
      </div>
      <div className="min-w-0">
        <div className="flex items-baseline gap-2">
          <Truncate className="text-[13px] font-semibold text-ink">{displayName(push.pushedBy.displayName)}</Truncate>
          <Tip content={new Date(push.date).toLocaleString()}>
            <span className="ml-auto shrink-0 text-[11.5px] text-ink-3 tabular-nums">
              {push.ids.length > 1 && <span className="mr-1">{push.ids.length} pushes ·</span>}
              {clock ? new Date(push.date).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : timeAgo(push.date)}
            </span>
          </Tip>
        </div>
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5 text-[12px]">
          {multiRepo && push.repo && (
            <Truncate as={push.repo.webUrl ? 'a' : 'span'} href={push.repo.webUrl} target="_blank" rel="noopener noreferrer" className="text-ink-3 hover:text-ink hover:underline">
              {push.repo.name}
            </Truncate>
          )}
          {push.refs.map((r) => {
            const content = (
              <>
                <GitBranch size={11} className="shrink-0" />
                <Truncate className="">{r.name}</Truncate>
                {r.created && <span className="font-sans text-[10px] font-semibold text-ok uppercase">new</span>}
              </>
            );
            const cls = cx(
              'inline-flex max-w-full items-center gap-1 rounded-md border border-line bg-sunken px-1.5 py-px font-mono text-[11.5px] text-ink-2',
              r.deleted && 'line-through opacity-60',
            );
            return r.deleted || !webUrl ? (
              <span key={r.name} className={cls}>{content}</span>
            ) : (
              <a key={r.name} href={`${webUrl}?version=GB${encodeURIComponent(r.name)}`} target="_blank" rel="noopener noreferrer" className={cx(cls, 'hover:border-accent-text/50 hover:text-ink')}>
                {content}
              </a>
            );
          })}
        </div>
        {push.commits.length > 0 ? (
          <CommitList commits={push.commits} pushedBy={push.pushedBy} onOpen={onOpen} />
        ) : (
          <Movement push={push} onOpen={onOpen} />
        )}
      </div>
    </div>
  );
}

/** Collapsed Pushes: a slim rail with a count of pushes since the feed was last open. */
export function PushRail({ repo, config, onExpand, side = 'pushes' }) {
  const favKey = (config.favoriteRepos || []).join('|');
  const q = usePushes(repo, favKey);
  const seen = load('pushesSeen', null);
  const fresh = seen ? (q.data?.pushes || []).filter((p) => p.date > seen).length : 0;
  return (
    <Tip content={side === 'sprint' ? 'Show the sprint' : 'Show pushes'} icon side="left">
      <button
        type="button"
        onClick={onExpand}
        className="paper shadow-card hidden min-h-0 flex-col items-center gap-3 rounded-2xl border border-line bg-panel py-4 text-ink-3 transition-colors hover:text-ink md:flex"
      >
        <PanelRightOpen size={17} />
        <span className="relative">
          {side === 'sprint' ? <CalendarDays size={17} /> : <GitBranch size={17} />}
          {side !== 'sprint' && fresh > 0 && (
            <span className="absolute -top-2 -right-2.5 min-w-4 rounded-full bg-accent px-1 text-center font-mono text-[10px] leading-4 font-semibold text-accent-ink">{fresh > 99 ? '99+' : fresh}</span>
          )}
        </span>
        <span className="text-[12px] font-medium tracking-wide [writing-mode:vertical-rl]">{side === 'sprint' ? 'Sprint' : 'Pushes'}</span>
      </button>
    </Tip>
  );
}

/** title: replaces the "Pushes" heading (the sidebar's switcher between Pushes and a sprint). */
export const PushFeed = memo(function PushFeed({ repos, repo, onRepo, config, onOpen, onCollapse, title }) {
  const { me } = useApp();
  const favKey = (config.favoriteRepos || []).join('|');
  const q = usePushes(repo, favKey);
  const [text, setText] = useState('');
  const [hideMine, setHideMine] = useState(() => load('hideMine', false));
  const seen = useRef(new Set());
  const seenRepo = useRef(repo);

  const multiRepo = repo === ALL_REPOS || repo === FAVORITE_REPOS || !!repoSet(repo);
  const { groups, freshIds } = useMemo(() => {
    const pushes = q.data?.pushes || [];
    if (seenRepo.current !== repo) {
      seen.current = new Set();
      seenRepo.current = repo;
    }
    const first = seen.current.size === 0;
    const freshIds = new Set(first ? [] : pushes.filter((p) => !seen.current.has(p.id)).map((p) => p.id));
    pushes.forEach((p) => seen.current.add(p.id));
    const needle = text.trim().toLowerCase();
    const filtered = groupPushes(pushes).filter((p) => {
      if (hideMine && isMine(me, p.pushedBy)) return false;
      if (!needle) return true;
      return [p.pushedBy.displayName, p.repo?.name, ...p.refs.map((r) => r.name), ...p.commits.map((c) => c.message)].join(' ').toLowerCase().includes(needle);
    });
    const groups = [];
    for (const p of filtered) {
      const day = dayLabel(p.date);
      if (groups[groups.length - 1]?.day !== day) groups.push({ day, pushes: [] });
      groups[groups.length - 1].pushes.push(p);
    }
    return { groups, freshIds };
  }, [q.data, text, hideMine, me, repo]);

  return (
    <section className="paper shadow-card flex min-h-0 flex-col rounded-2xl border border-line bg-panel">
      <div className="space-y-3 border-b border-line p-4">
        <div className="flex items-center gap-2">
          {title || <h2 className="font-display text-[20px] font-medium tracking-[-0.01em]">Pushes</h2>}
          <Tip content="Refreshes every 2 minutes">
            <span className="flex items-center gap-1.5 rounded-full border border-line px-2 py-0.5 text-[10.5px] font-semibold uppercase tracking-wider text-ink-3">
              <Radio size={11} className="text-accent-text" /> Live
            </span>
          </Tip>
          <IconButton label="Refresh pushes" className="ml-auto" onClick={() => q.refetch()}>
            <RefreshCw size={15} className={q.isFetching ? 'animate-spin' : ''} />
          </IconButton>
          {onCollapse && (
            <IconButton label="Collapse pushes" className="-ml-1 hidden md:inline-flex" onClick={onCollapse}>
              <PanelRightClose size={16} />
            </IconButton>
          )}
        </div>
        <div className="flex min-w-0 items-center gap-2">
          {repos ? <RepoPicker repos={repos} value={repo} onChange={onRepo} config={config} /> : <Skeleton className="h-8 w-48" />}
          {q.data?.repo?.all && <span className="ml-auto shrink-0 text-[12px] text-ink-3">{plural(q.data.repo.count, 'repo')}</span>}
        </div>
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Person, branch, or message"
              aria-label="Filter pushes"
              className="h-8 w-full rounded-lg border border-line bg-raised/70 pr-7 pl-8 text-[13px] outline-none placeholder:text-ink-3 hover:border-line-strong focus:border-accent-text/60"
            />
            {text && (
              <button type="button" aria-label="Clear" onClick={() => setText('')} className="absolute top-1/2 right-2 -translate-y-1/2 text-ink-3 hover:text-ink">
                <X size={14} />
              </button>
            )}
          </div>
          <Chip
            on={hideMine}
            onClick={() => {
              setHideMine(!hideMine);
              save('hideMine', !hideMine);
            }}
          >
            Hide mine
          </Chip>
        </div>
      </div>

      <div className="paper-soft min-h-0 flex-1 overflow-y-auto rounded-b-2xl bg-panel px-4">
        {/* No repo yet: App picks one right after the config loads. */}
        {q.isLoading || !repo ? (
          <div className="space-y-5 py-4">
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="flex gap-3">
                <Skeleton className="size-7 rounded-full" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-3.5 w-1/3" />
                  <Skeleton className="h-3 w-2/3" />
                </div>
              </div>
            ))}
          </div>
        ) : q.isError ? (
          <Empty title="Couldn't load pushes">{q.error.message}</Empty>
        ) : !groups.length ? (
          <Empty icon={GitBranch} title={q.data?.pushes?.length ? 'No pushes match' : 'No recent pushes'} />
        ) : (
          groups.map((g) => (
            <div key={g.day} className="relative">
              <div className="paper-soft sticky top-0 z-[2] -mx-4 bg-panel px-4 pt-3 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-3 backdrop-blur">
                {g.day}
              </div>
              <div className="relative">
                <span className="absolute top-4 bottom-4 left-[13.5px] w-px bg-line" />
                {g.pushes.map((p) => (
                  <Push key={p.key + p.date} push={p} multiRepo={multiRepo} fresh={p.ids.some((id) => freshIds.has(id))} onOpen={onOpen} />
                ))}
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
});
