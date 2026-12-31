import { useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, ChevronDown, CircleArrowRight, CircleCheck, GitBranch, GitCommitHorizontal, GitMerge, GitPullRequest, GitPullRequestCreate, MessageSquare, NotebookPen, Paperclip, RefreshCw, Rocket, Search, Sparkles, StickyNote, X } from 'lucide-react';
import { attachmentUrl, useCan, useFeed, usePushes, useWorklog } from '../lib/api.js';
import { commentsOf, filesOf, samePerson, stageHeadline } from '../lib/notify.js';
import { cx, dayLabel, displayName, load, save, timeAgo, outLink, sprintUrl } from '../lib/util.js';
import { useHighlight } from '../lib/highlight.js';
import { wordSearch } from '../lib/search.js';
import { isMine } from '../lib/workitems.js';
import { CommentText, KIND, PrMeta, StageIcon, kindOf, prHeadline, whoName } from './Feed.jsx';
import { attachmentFile, previewClick } from './Preview.jsx';
import { Push, groupPushes } from './PushFeed.jsx';
import { NoteText, timeRange } from './WorkLog.jsx';
import { MenuItem, MenuPopover } from './IterationMenu.jsx';
import { Avatar, Empty, IconButton, ItemLink, Skeleton, Tip, Truncate, useApp } from './ui.jsx';
import { ItemHierarchy } from './SprintPane.jsx';
import { RepoPicker } from './RepoPicker.jsx';

// The team stream: pushes, sprint changes, comments, files and the work log, newest first. Focus's "On the team" card
// shows the latest few; the Activity page shows it all, by day. Both use the same kind toggles.

export const STREAM_FILTERS = [
  ['push', 'Pushes', GitCommitHorizontal],
  ['pr', 'Pull requests', GitPullRequest],
  ['added', 'Sprint', ArrowLeftRight],
  ['change', 'Changes', CircleArrowRight],
  ['comment', 'Comments', MessageSquare],
  ['attachment', 'Files', Paperclip],
  ['work', 'Work log', NotebookPen],
];
const STREAM_ON = { push: true, pr: true, added: true, change: true, comment: true, attachment: true, work: true };
export const STREAM_KIND = {
  added: 'added',
  removed: 'added',
  state: 'change',
  reassigned: 'change',
  mention: 'comment',
  comment: 'comment',
  attachment: 'attachment',
  prCreated: 'pr',
  prMerged: 'pr',
  prDeployed: 'pr',
  prReview: 'pr',
  stage: 'pr',
};

// A review's vote, as its row says it.
const VOTE = { 10: ['Approved', 'text-ok'], 5: ['Approved with suggestions', 'text-ok'], [-5]: ['Waiting for author', 'text-warn'], [-10]: ['Rejected', 'text-danger'] };
const nameOf = (p) => displayName(p?.displayName || '');

/** Which kinds show, shared by the card and the page (and kept between visits). */
export function useStreamKinds() {
  const [shown, setShown] = useState(() => ({ ...STREAM_ON, ...load('teamFeedKinds', {}) }));
  const set = (fn) =>
    setShown((s) => {
      const next = fn(s);
      save('teamFeedKinds', next);
      return next;
    });
  const toggle = (k) => set((s) => ({ ...s, [k]: !s[k] }));
  // Just one kind, or every kind again.
  const only = (k) => set(() => ({ ...Object.fromEntries(Object.keys(STREAM_ON).map((x) => [x, false])), [k]: true }));
  const all = () => set(() => ({ ...STREAM_ON }));
  return [shown, toggle, only, all];
}

export function StreamChips({ shown, onToggle, onOnly, onAll, counts, className }) {
  // No Pushes or Pull requests chip without the Code scope (there would never be any), and no Work log without developer
  // features.
  // The chip stays while the scope check is still out, so the row doesn't shift when it comes back.
  const { known, pushes, dev } = useCan();
  const chips = STREAM_FILTERS.filter(([k]) => ((k !== 'push' && k !== 'pr') || pushes || !known) && (k !== 'work' || dev));
  const on = chips.filter(([k]) => shown[k]);
  return (
    <div role="group" aria-label="Show" className={cx('flex flex-wrap items-center gap-1.5', className)}>
      {chips.map(([k, label, Icon]) => (
        <span key={k} className="group/chip relative inline-flex">
          <button
            type="button"
            aria-pressed={!!shown[k]}
            onClick={() => onToggle(k)}
            className={cx(
              'inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11.5px] transition-colors',
              shown[k] ? 'border-accent-text/40 bg-accent-soft text-accent-text' : 'border-line text-ink-3 hover:border-line-strong hover:text-ink',
            )}
          >
            <Icon size={11} /> {label}
            {counts?.[k] > 0 && <span className="font-mono text-[10.5px] opacity-70">{counts[k]}</span>}
          </button>
          {/* On hover, a badge on the corner shows just this kind (not when it's already the only one). */}
          {onOnly && !(on.length === 1 && shown[k]) && (
            <button
              type="button"
              onClick={() => onOnly(k)}
              aria-label={`Show only ${label}`}
              className="pointer-events-none absolute -top-[11px] -right-1.5 z-[1] rounded-full border border-line-strong bg-raised px-1.5 text-[10px] leading-[14px] font-medium text-ink-2 opacity-0 shadow-sm transition-opacity group-hover/chip:pointer-events-auto group-hover/chip:opacity-100 hover:border-accent-text/50 hover:text-accent-text focus-visible:pointer-events-auto focus-visible:opacity-100"
            >
              only
            </button>
          )}
        </span>
      ))}
      {/* Its space is kept while every kind shows, so what follows doesn't jump when it appears. */}
      {onAll && (
        <button
          type="button"
          onClick={onAll}
          tabIndex={on.length < chips.length ? undefined : -1}
          aria-hidden={on.length < chips.length ? undefined : true}
          className={cx('px-1 text-[11.5px] text-ink-3 hover:text-ink hover:underline', on.length === chips.length && 'invisible')}
        >
          Show all
        </button>
      )}
    </div>
  );
}

/**
 * Work log entries, saved branches and your notes (lib/worklog.js) as stream rows. A continued entry counts from its
 * latest end. A note shows when it was added, and again when it was checked off.
 */
export function workStream(data, lookup, since) {
  const out = [];
  const after = (at) => at && (!since || at >= since);
  for (const [id, rec] of Object.entries(data?.items || {})) {
    const item = lookup?.(Number(id)) || { id: Number(id), title: rec.title || `#${id}`, type: rec.type };
    for (const e of rec.log || []) if (after(e.end)) out.push({ kind: 'work', at: e.end, key: `w:${e.id}`, item, e });
    for (const b of rec.branches || []) if (after(b.at)) out.push({ kind: 'branch', at: b.at, key: `b:${id}:${b.label}:${b.name}`, item, b });
    for (const n of Array.isArray(rec.notes) ? rec.notes : []) {
      if (after(n.at)) out.push({ kind: 'note', at: n.at, key: `n:${id}:${n.id}`, item, n });
      if (after(n.done)) out.push({ kind: 'note', at: n.done, key: `nd:${id}:${n.id}`, item, n, checked: true });
    }
  }
  return out;
}

/** Claude's mark in the stream, the size of a person's avatar. */
export function ClaudeAvatar({ size = 30 }) {
  return (
    <span className="flex shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent-text" style={{ width: size, height: size }}>
      <Sparkles size={Math.round(size / 2)} />
    </span>
  );
}

const clock = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** When, top right of a row: "2h ago" on the card, the clock time under a day heading on the page. */
function When({ at, full }) {
  return (
    <Tip content={new Date(at).toLocaleString()}>
      <span className="ml-auto shrink-0 text-[11.5px] text-ink-3 tabular-nums">{full ? clock(at) : timeAgo(at)}</span>
    </Tip>
  );
}

/** An item's work reaching a Shipping stage (Settings > Shipping): "Reached Production". */
function StageRow({ event: e, full }) {
  const { me } = useApp();
  const branches = e.branches || [];
  const meta = [branches.length > 1 ? branches.join(', ') : null, e.by && (isMine(me, e.by) ? 'Yours' : nameOf(e.by))].filter(Boolean);
  return (
    <li className="flex gap-3 py-3">
      <StageIcon event={e} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <Truncate className="text-[13px] font-medium text-ink">{stageHeadline(e)}</Truncate>
          <When at={e.at} full={full} />
        </div>
        <ItemLink item={e.item} iconSize={9} tip={e.item && <ItemHierarchy item={e.item} />} className="max-w-full text-[12.5px] text-ink-2 hover:text-ink" />
        {meta.length > 0 && (
          <Truncate as="div" className="text-[11px] text-ink-3">
            {meta.join(' · ')}
          </Truncate>
        )}
      </div>
    </li>
  );
}

/** One of your pull requests opened, merged (by whoever completed it), deployed to an environment, or reviewed. */
function PrUpdateRow({ event: e, full }) {
  const { me } = useApp();
  const merged = e.kind === 'prMerged';
  const review = e.kind === 'prReview' && (e.requested ? ['Review requested', 'text-ink-3'] : VOTE[e.vote] || ['Reviewed', 'text-ink-3']);
  // Opened and merged have someone behind them; deployments don't.
  const who = e.kind !== 'prDeployed' && e.by;
  const Icon = e.kind === 'prCreated' ? GitPullRequestCreate : merged ? GitMerge : Rocket;
  return (
    <li className="flex gap-3 py-3">
      {who ? (
        <Avatar person={e.by} size={30} ring={false} />
      ) : (
        <span className="flex size-[30px] shrink-0 items-center justify-center rounded-full bg-ok-soft text-ok">
          <Icon size={15} />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <Truncate className="text-[13px] font-medium text-ink">{who ? whoName(e, me) : prHeadline(e.kind, [e])}</Truncate>
          <When at={e.at} full={full} />
        </div>
        <div className="flex min-w-0 items-baseline gap-1.5 text-[12.5px]">
          <span className="flex h-[1lh] shrink-0 items-center self-start">
            <GitPullRequest size={13} className="text-ink-3" />
          </span>
          {review ? (
            <span className={cx('shrink-0', review[1])}>{review[0]}</span>
          ) : (
            <span className="shrink-0 text-ink-3">{who ? (merged ? 'Merged' : 'Opened') : 'Your pull request'}</span>
          )}
          <Truncate as="a" href={e.pr.url} target="_blank" rel="noopener noreferrer" className="min-w-0 text-ink-2 hover:text-ink hover:underline">
            {e.pr.title}
          </Truncate>
        </div>
        <PrMeta event={e} />
        {(e.items || []).map((item) => (
          <ItemLink key={item.id} item={item} iconSize={9} className="max-w-full text-[11.5px] text-ink-3 hover:text-ink" />
        ))}
      </div>
    </li>
  );
}

/** A sprint change, comment or attachment from the bell's feed, with whatever squashed into it. */
export function UpdateRow({ event: e, full = false }) {
  if (e.pr) return <PrUpdateRow event={e} full={full} />;
  if (e.kind === 'stage') return <StageRow event={e} full={full} />;
  return <ItemUpdateRow event={e} full={full} />;
}

/** What a row says was done to its item, before the item's title. */
function rowLabel(e, kind, self) {
  if (kind === 'state') return 'Moved';
  if (kind === 'reassigned') return !e.to ? 'Unassigned' : self ? 'Picked up' : e.from ? 'Reassigned' : 'Assigned';
  if (kind === 'added') return e.how === 'created' ? 'Created' : 'Added';
  if (kind === 'removed') return 'Took out';
  if (kind === 'assigned') return e.how === 'created' ? `Created for ${e.mine ? 'yourself' : 'you'}` : e.mine ? 'Assigned yourself' : 'Assigned you';
  if (kind === 'mention') return 'Mentioned you on';
  if (kind === 'comment') return 'Commented on';
  return 'Attached to';
}

function ItemUpdateRow({ event: e, full }) {
  const { me, config, team } = useApp();
  // The sprint named opens its taskboard in Azure DevOps.
  const sprint = (it) => (
    <a {...outLink(sprintUrl(config, team, it.path))} className="hover:text-ink hover:underline">
      {it.name}
    </a>
  );
  const kind = kindOf(e);
  const Icon = KIND[kind].icon;
  const files = filesOf(e);
  // A hand-off: to someone, to nobody, or to the person who made it.
  const self = kind === 'reassigned' && e.to && samePerson(e.by, e.to);
  const was = kind === 'reassigned' && e.from ? (e.fromYou ? 'you' : nameOf(e.from)) : null;
  const handed =
    kind === 'reassigned' && (!e.to ? (was ? `was ${was}` : null) : self ? (was ? `from ${was}` : null) : `${was ? `from ${was} ` : ''}to ${nameOf(e.to)}`);
  // What else the entry did, when a state change or hand-off folded into it (lib/feed.js).
  const also = [e.stateTo && `Now ${e.stateTo}`, e.handedTo !== undefined && (e.handedTo ? `Assigned to ${nameOf(e.handedTo)}` : 'Unassigned')].filter(Boolean);
  const label = rowLabel(e, kind, self);
  return (
    <li className="flex gap-3 py-3">
      <Avatar person={e.by} size={30} ring={false} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <Truncate className="text-[13px] font-medium text-ink">{whoName(e, me)}</Truncate>
          <When at={e.at} full={full} />
        </div>
        <div className="flex min-w-0 items-center gap-1.5 text-[12.5px]">
          <Icon size={13} className={cx('shrink-0', kind === 'mention' ? 'text-accent-text' : 'text-ink-3')} />
          <span className="shrink-0 text-ink-3">{label}</span>
          <ItemLink item={e.item} iconSize={9} tip={e.item && <ItemHierarchy item={e.item} />} className="min-w-0 text-ink-2 hover:text-ink" />
        </div>
        {commentsOf(e).map((c) =>
          full ? (
            <div key={c.id} className="mt-1.5 rounded-lg border-l-2 border-line-strong bg-sunken/60 px-2.5 py-1.5">
              <CommentText text={c.text} lines={12} />
            </div>
          ) : (
            <CommentText key={c.id} text={c.text} lines={2} className="mt-0.5 text-[12px] text-ink-3" />
          ),
        )}
        {files.map((f, i) => (
          <Truncate
            key={f.url}
            as="a"
            href={attachmentUrl(f.url, f.name)}
            onClick={(ev) => previewClick(ev, files.map(attachmentFile), i)}
            target="_blank"
            rel="noopener noreferrer"
            className="block font-mono text-[11px] text-ink-3 hover:text-accent-text hover:underline"
          >
            {f.name}
          </Truncate>
        ))}
        {kind === 'added' && (
          <Truncate as="div" className="text-[11px] text-ink-3">
            {e.how === 'created' ? (e.backlog ? 'on' : 'in') : 'to'} {e.backlog ? e.iteration.name : sprint(e.iteration)}
            {e.assignedYou ? ', assigned to you' : ''}
          </Truncate>
        )}
        {kind === 'removed' && (
          <Truncate as="div" className="text-[11px] text-ink-3">
            of {sprint(e.iteration)}
            {e.to ? `, now in ${e.to}` : ''}
          </Truncate>
        )}
        {kind === 'state' && (
          <Truncate as="div" className="text-[11px] text-ink-3">
            {e.from} → <span className="text-ink-2">{e.to}</span>
          </Truncate>
        )}
        {handed && (
          <Truncate as="div" className="text-[11px] text-ink-3">
            {handed}
          </Truncate>
        )}
        {also.length > 0 && (
          <Truncate as="div" className="text-[11px] text-ink-3">
            {also.join(' · ')}
          </Truncate>
        )}
      </div>
    </li>
  );
}

/** A work log entry or a saved branch, by Claude or by you. The card shows a note's newest lines; the page, all of it. */
export function WorkRow({ row: { kind, item, e, b, n, checked, at }, full = false }) {
  const { me } = useApp();
  // Notes are always yours.
  const claude = (e || b)?.by === 'claude';
  const lines = e ? e.note.split('\n').filter((l) => l.trim()) : [];
  const shown = full ? lines : lines.slice(-2);
  return (
    <li className="flex gap-3 py-3">
      {claude ? <ClaudeAvatar /> : <Avatar person={me} size={30} ring={false} />}
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <Truncate className="text-[13px] font-medium text-ink">{claude ? 'Claude' : 'You'}</Truncate>
          <When at={at} full={full} />
        </div>
        <div className="flex min-w-0 items-center gap-1.5 text-[12.5px]">
          {kind === 'work' ? (
            <NotebookPen size={13} className="shrink-0 text-ink-3" />
          ) : kind === 'note' ? (
            checked ? <CircleCheck size={13} className="shrink-0 text-ok" /> : <StickyNote size={13} className="shrink-0 text-ink-3" />
          ) : (
            <GitBranch size={13} className="shrink-0 text-ink-3" />
          )}
          <span className="shrink-0 text-ink-3">
            {kind === 'work' ? 'Worked on' : kind === 'note' ? (checked ? 'Checked off a note on' : 'Added a note to') : b.created ? 'Created a branch for' : 'Saved a branch for'}
          </span>
          <ItemLink item={item} iconSize={9} tip={<ItemHierarchy item={item} />} className="min-w-0 text-ink-2 hover:text-ink" />
        </div>
        {kind === 'note' ? (
          <>
            <div className={cx('mt-0.5 leading-relaxed whitespace-pre-wrap', full ? 'text-[12.5px] text-ink-2' : 'line-clamp-2 text-[12px] text-ink-3', checked && 'line-clamp-2')}>{n.text}</div>
            {n.updated && !checked && <div className="text-[11px] text-ink-3">Edited {timeAgo(n.updated)}</div>}
          </>
        ) : kind === 'work' ? (
          <>
            <NoteText note={shown.join('\n')} className={cx('mt-0.5 leading-relaxed', full ? 'text-[12.5px] text-ink-2' : 'text-[12px] text-ink-3')} />
            <div className="text-[11px] text-ink-3">
              {timeRange(e)}
              {lines.length > shown.length && ` · ${lines.length - shown.length} more`}
            </div>
          </>
        ) : (
          <Truncate as="div" className="font-mono text-[11px] text-ink-3">
            {b.label ? `${b.label}: ` : ''}
            {b.name}
          </Truncate>
        )}
      </div>
    </li>
  );
}

// ---- The Activity page

const PAGE_DAYS = 14;
const PUSHES = 100;
// Identity ids match across pushes, work item changes and you; some feed entries have no email.
const pkey = (p) => (p?.id || p?.uniqueName || p?.displayName || '').toLowerCase();

/** Every row the page can show, each with who did it and the text search looks through. */
function useRows({ repo, lookup, shown }) {
  const { me } = useApp();
  const can = useCan();
  const pushesQ = usePushes(repo, undefined, PUSHES);
  const feedQ = useFeed(true);
  const feed = feedQ.data;
  const wlQ = useWorklog();
  const worklog = can.dev ? wlQ.data : null;
  const rows = useMemo(() => {
    const out = [];
    for (const p of groupPushes((can.pushes && pushesQ.data?.pushes) || [])) {
      if (p.refs.every((r) => r.deleted)) continue;
      out.push({
        kind: 'push',
        at: p.date,
        key: `p:${p.id}`,
        push: p,
        who: { key: pkey(p.pushedBy), name: displayName(p.pushedBy.displayName), person: p.pushedBy },
        text: [p.pushedBy.displayName, p.repo?.name, ...p.refs.map((r) => r.name), ...p.commits.map((c) => c.message)].join(' '),
      });
    }
    for (const e of feed?.events || []) {
      const kinds = (e.parts || [e]).map((x) => STREAM_KIND[kindOf(x)]).filter(Boolean);
      if (!kinds.length) continue;
      out.push({
        kind: 'update',
        kinds,
        at: e.at,
        key: `u:${e.id}`,
        e,
        who: e.by ? { key: pkey(e.by), name: e.mine || isMine(me, e.by) ? 'You' : displayName(e.by.displayName), person: e.by } : { key: null },
        // A pull request's row lists every item linked to it, so all of them are searched.
        // The sprint line ("to Sprint 4", "now in ...") is searched too, as it's on the row.
        // So are a move's states, a hand-off's people, a review's vote and the branches work reached.
        text: [
          e.by?.displayName,
          e.item?.title,
          e.item?.id,
          ...(e.items || []).flatMap((i) => [i.title, i.id]),
          e.iteration?.name,
          typeof e.to === 'string' ? e.to : e.to?.displayName,
          typeof e.from === 'string' ? e.from : e.from?.displayName,
          e.stateTo,
          e.handedTo?.displayName,
          e.kind === 'stage' && stageHeadline(e),
          ...(e.branches || []),
          e.kind === 'prReview' && (e.requested ? 'Review requested' : VOTE[e.vote]?.[0]),
          e.author?.displayName,
          e.pr?.title,
          e.pr && `PR ${e.pr.id}`,
          e.pr?.repo,
          e.env,
          ...commentsOf(e).map((c) => c.text),
          ...filesOf(e).map((f) => f.name),
        ]
          .filter(Boolean)
          .join(' '),
      });
    }
    for (const r of workStream(worklog, lookup)) {
      const claude = (r.e || r.b)?.by === 'claude';
      out.push({
        ...r,
        who: claude ? { key: 'claude', name: 'Claude', claude: true } : { key: pkey(me), name: 'You', person: me },
        text: [claude ? 'Claude' : 'You', r.item.title, r.item.id, r.e?.note, r.b?.label, r.b?.name, r.n?.text].join(' '),
      });
    }
    return out.sort((a, b) => b.at.localeCompare(a.at));
  }, [pushesQ.data, can.pushes, feed, worklog, lookup, me]);
  const visible = rows.filter((r) => (r.kind === 'push' ? shown.push : r.kind === 'update' ? r.kinds.some((k) => shown[k]) : shown.work));
  // The bell's feed and the work log are still on their way (the work log only counts with developer features on).
  const waiting = feedQ.isPending || (can.dev && wlQ.isPending);
  const error = (shown.push && can.pushes && pushesQ.error) || feedQ.error || (can.dev && wlQ.error) || null;
  return { rows: visible, all: rows, pushesQ, waiting, error };
}

function PeopleMenu({ people, value, onChange }) {
  const [open, setOpen] = useState(false);
  const current = people.find((p) => p.key === value);
  const pick = (k) => (onChange(k), setOpen(false));
  return (
    <MenuPopover
      open={open}
      onOpenChange={setOpen}
      align="end"
      trigger={
        <button
          type="button"
          className={cx('inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12.5px]', value ? 'border-accent-text/40 bg-accent-soft text-accent-text' : 'border-line-strong bg-raised text-ink-2 hover:border-ink-3')}
        >
          {current ? current.name : 'Everyone'} <ChevronDown size={13} />
        </button>
      }
    >
      <MenuItem icon={<span className="size-5 shrink-0" />} checked={!value} onClick={() => pick(null)}>
        Everyone
      </MenuItem>
      {people.map((p) => (
        <MenuItem
          key={p.key}
          icon={p.claude ? <ClaudeAvatar size={20} /> : <Avatar person={p.person} size={20} ring={false} />}
          checked={p.key === value}
          onClick={() => pick(p.key)}
        >
          {p.name} <span className="ml-1 font-mono text-[11px] text-ink-3">{p.count}</span>
        </MenuItem>
      ))}
    </MenuPopover>
  );
}

/** The whole team stream on its own page: by day, every kind, with people and search filters. */
export function ActivityView({ repo, lookup, repos, onRepo, config }) {
  const qc = useQueryClient();
  const can = useCan();
  const { openItem } = useApp();
  const [shown, toggle, showOnly, showAll] = useStreamKinds();
  const [who, setWho] = useState(null);
  const [query, setQuery] = useState('');
  const [days, setDays] = useState(PAGE_DAYS);
  const { rows, all, pushesQ, waiting, error } = useRows({ repo, lookup, shown });
  const since = new Date(Date.now() - days * 86400000).toISOString();

  const people = useMemo(() => {
    const m = new Map();
    for (const r of rows) {
      if (r.at < since || !r.who.key) continue;
      const p = m.get(r.who.key) || { ...r.who, count: 0 };
      p.count++;
      m.set(r.who.key, p);
    }
    return [...m.values()].sort((a, b) => b.count - a.count);
  }, [rows, since]);

  const counts = useMemo(() => {
    const c = {};
    for (const r of all) {
      if (r.at < since) continue;
      const ks = r.kind === 'push' ? ['push'] : r.kind === 'update' ? [...new Set(r.kinds)] : ['work'];
      for (const k of ks) c[k] = (c[k] || 0) + 1;
    }
    return c;
  }, [all, since]);

  const q = query.trim();
  // Each word on its own, in any order, typos allowed (lib/search.js). What matched is marked in the rows shown, so
  // it's clear why each one is there.
  const search = useMemo(() => wordSearch(q), [q]);
  const hits = new Set();
  const matching = rows.filter((r) => {
    if (who && r.who.key !== who) return false;
    if (!search) return true;
    const found = search(r.text);
    if (found && r.at >= since) for (const h of found) hits.add(h);
    return !!found;
  });
  const listRef = useRef(null);
  useHighlight(listRef, [...hits].sort());
  const inRange = matching.filter((r) => r.at >= since);
  const older = matching.length - inRange.length;
  const groups = useMemo(() => {
    const out = [];
    for (const r of inRange) {
      const k = new Date(r.at).toDateString();
      if (out.at(-1)?.k !== k) out.push({ k, at: r.at, rows: [] });
      out.at(-1).rows.push(r);
    }
    return out;
  }, [inRange]);

  const refresh = () => ['pushes', 'feed', 'worklog'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  const repoInfo = pushesQ.data?.repo;
  // Pushes sort in among everything else, so the list waits for them rather than redrawing when they land.
  const loading = (pushesQ.isLoading && shown.push) || waiting;

  return (
    <div className="mx-auto w-full max-w-[860px] px-6 pt-6 pb-16">
      <header className="flex items-end gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-[28px] leading-tight font-medium text-ink">Activity</h1>
          <Truncate as="div" className="text-[12.5px] text-ink-3">
            last {days} days
          </Truncate>
        </div>
        {/* Which repositories the pushes come from (Focus and My week show the same ones). */}
        {can.pushes && repos && config && (
          <div className="ml-auto min-w-0">
            <RepoPicker repos={repos} value={repo} onChange={onRepo} config={config} />
          </div>
        )}
        <IconButton label="Refresh" onClick={refresh} className={cx(!(can.pushes && repos && config) && 'ml-auto')}>
          <RefreshCw size={15} className={cx(pushesQ.isFetching && 'animate-spin')} />
        </IconButton>
      </header>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <StreamChips shown={shown} onToggle={toggle} onOnly={showOnly} onAll={showAll} counts={counts} className="mr-auto" />
        <PeopleMenu people={people} value={who} onChange={setWho} />
        <label className="relative">
          <Search size={13} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && query && (e.stopPropagation(), setQuery(''))}
            placeholder="Search"
            aria-label="Search activity"
            className="h-8 w-[180px] rounded-lg border border-line-strong bg-raised pr-7 pl-7 text-[12.5px] text-ink outline-none placeholder:text-ink-3 focus:border-accent-text"
          />
          {query && (
            <button type="button" aria-label="Clear search" onClick={() => setQuery('')} className="absolute top-1/2 right-2 -translate-y-1/2 text-ink-3 hover:text-ink">
              <X size={13} />
            </button>
          )}
        </label>
      </div>

      <div ref={listRef}>
      {loading ? (
        <div className="mt-6 space-y-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex gap-3">
              <Skeleton className="size-[30px] rounded-full" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-3.5 w-40" />
                <Skeleton className="h-3 w-3/4" />
              </div>
            </div>
          ))}
        </div>
      ) : !groups.length && error && !who && !q ? (
        <Empty title="Couldn't load activity">{error.message}</Empty>
      ) : !groups.length ? (
        <div className="mt-6 rounded-2xl border border-dashed border-line-strong px-5 py-8 text-center text-[13px] text-ink-3">
          {who || q ? 'Nothing matches.' : `Nothing in the last ${days} days.`}
        </div>
      ) : (
        groups.map((d) => (
          <section key={d.k} className="mt-6">
            <h2 className="sticky top-0 z-10 -mx-2 flex items-baseline gap-2 bg-bg/90 px-2 py-1.5 backdrop-blur">
              <span className="font-display text-[17px] font-medium text-ink">{dayLabel(d.at)}</span>
              {/* "Today" and "Monday" get the date beside them; older days already are one. */}
              {!/\d/.test(dayLabel(d.at)) && (
                <span className="text-[12px] text-ink-3">
                  {new Date(d.at).toLocaleDateString(undefined, /^(Today|Yesterday)$/.test(dayLabel(d.at)) ? { weekday: 'long', month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric' })}
                </span>
              )}
              <span className="ml-auto font-mono text-[11px] text-ink-3">{d.rows.length}</span>
            </h2>
            <ul className="shadow-card mt-1 divide-y divide-line rounded-2xl border border-line bg-raised px-4">
              {d.rows.map((r) =>
                r.kind === 'push' ? (
                  <li key={r.key}>
                    <Push push={r.push} multiRepo={!!repoInfo?.all} onOpen={openItem} clock />
                  </li>
                ) : r.kind === 'update' ? (
                  <UpdateRow key={r.key} event={r.e} full />
                ) : (
                  <WorkRow key={r.key} row={r} full />
                ),
              )}
            </ul>
          </section>
        ))
      )}
      </div>

      {!loading && older > 0 && (
        <div className="mt-6 text-center">
          <button type="button" onClick={() => setDays((n) => n + PAGE_DAYS)} className="inline-flex h-8 items-center rounded-lg border border-line-strong bg-raised px-3 text-[12.5px] text-ink-2 hover:border-ink-3 hover:text-ink">
            Show older
          </button>
        </div>
      )}
    </div>
  );
}
