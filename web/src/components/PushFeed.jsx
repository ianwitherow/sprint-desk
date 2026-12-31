import { Fragment, forwardRef, useState } from 'react';
import { GitBranch } from 'lucide-react';
import { cx, displayName, splitRefs, timeAgo } from '../lib/util.js';
import { opensItem } from '../lib/newTab.js';
import { Avatar, Tip, Truncate, useApp } from './ui.jsx';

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
                <GitBranch size={11} className="shrink-0 self-center" />
                <Truncate className="">{r.name}</Truncate>
                {r.created && <span className="font-sans text-[10px] font-semibold text-ok uppercase">new</span>}
              </>
            );
            const cls = cx(
              // Baseline, so the smaller "new" sits on the name's line; the icon is centred on its own.
              'inline-flex max-w-full items-baseline gap-1 rounded-md border border-line bg-sunken px-1.5 py-px font-mono text-[11.5px] text-ink-2',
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
