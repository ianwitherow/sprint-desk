import { useMemo, useState } from 'react';
import {
  CalendarRange,
  CircleArrowRight,
  CirclePlus,
  FolderTree,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestCreate,
  Link,
  Link2,
  ListMinus,
  ListPlus,
  ListTree,
  Loader2,
  MessageSquare,
  Paperclip,
  Pencil,
  Rocket,
  Shapes,
  SlidersHorizontal,
  Tag,
  UserRoundPen,
} from 'lucide-react';
import { useItemActivity } from '../lib/api.js';
import { stageHeadline } from '../lib/notify.js';
import { branchUrlOf, cx, displayName, outLink, prBranchUrl, repoUrlOf, timeAgo } from '../lib/util.js';
import { isMine } from '../lib/workitems.js';
import { ClaudeAvatar } from './Activity.jsx';
import { CommentText, StageIcon } from './Feed.jsx';
import { Avatar, ItemLink, SectionLabel, Tip, Truncate, useApp, useCollapsed } from './ui.jsx';

// The card's Activity section: everything that happened to the item, newest first. Azure DevOps' history (created,
// each change, links), its comments, and for developers its pull requests, deployments, tracked-branch stages and
// saved branches (lib/itemactivity.js). One person's changes close together read as one entry.

const GROUP_MS = 10 * 60000;
const SHORT = 12;

const toText = (html) => new DOMParser().parseFromString(html || '', 'text/html').body.textContent || '';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const isoDate = /^\d{4}-\d{2}-\d{2}T/;
const fmt = (v) => (isoDate.test(v) ? new Date(v).toLocaleDateString() : v);

/** Who an entry is by, for putting one person's changes together; null for what nobody in particular did. */
function actorOf(e, me) {
  if (e.kind === 'saved') return e.claude ? 'claude' : 'me';
  if (!e.by) return null;
  return isMine(me, e.by) ? 'me' : (e.by.uniqueName || e.by.displayName || '').toLowerCase();
}

const PR_KINDS = new Set(['prOpened', 'prMerged', 'prAbandoned']);
// What an entry gathers: one person's changes, or one pull request's.
const topicOf = (e) => (PR_KINDS.has(e.kind) ? `pr:${e.pr.id}` : 'work');

// Changes that say where something ended up: a later one of the same kind takes over the earlier one's "to".
const sigOf = (c) => (['state', 'assigned', 'iteration', 'area', 'title', 'type'].includes(c.f) ? c.f : c.f === 'field' || c.f === 'text' ? `${c.f}:${c.name}` : null);
const same = (x, y) => (x && typeof x === 'object' ? (x.uniqueName || x.displayName) === (y?.uniqueName || y?.displayName) : x === y);

/** Revisions in one entry as one list of changes: a field changed twice says where it started and ended, once. */
function mergeUpdates(events) {
  const out = [];
  for (const e of events) {
    const prev = out.at(-1);
    if (e.kind !== 'update' || prev?.kind !== 'update') {
      out.push(e.kind === 'update' ? { ...e, changes: [...e.changes] } : e);
      continue;
    }
    for (const c of e.changes) {
      const sig = sigOf(c);
      const i = sig ? prev.changes.findIndex((x) => sigOf(x) === sig) : -1;
      if (i < 0) prev.changes.push(c);
      else prev.changes[i] = { ...prev.changes[i], ...c, from: prev.changes[i].from };
    }
    // Moved there and back again: nothing to say.
    prev.changes = prev.changes.filter((c) => !('from' in c && 'to' in c && c.f !== 'title' && c.from != null && same(c.from, c.to)));
    prev.key = `${prev.key}+${e.key}`;
  }
  return out.filter((e) => e.kind !== 'update' || e.changes.length);
}

/**
 * Events into entries: one person's within a few minutes share one (a pull request's opening and merging share their
 * own), oldest line first.
 */
function entriesOf(events, me) {
  const out = [];
  for (const e of events) {
    const actor = actorOf(e, me);
    const topic = topicOf(e);
    const last = out.at(-1);
    if (actor && last?.actor === actor && last.topic === topic && Date.parse(last.at) - Date.parse(e.at) <= GROUP_MS) last.events.push(e);
    else out.push({ key: e.key, actor, topic, at: e.at, events: [e] });
  }
  for (const g of out) g.events = mergeUpdates(g.events.reverse());
  return out.filter((g) => g.events.length);
}

/** One line of an entry: an icon in the first line's height, then what happened. */
function Line({ icon: Icon, tone, children }) {
  return (
    <div className="flex min-w-0 items-baseline gap-1.5 text-[12.5px] text-ink-2">
      <span className="flex h-[1lh] shrink-0 items-center self-start">
        <Icon size={12} className={tone || 'text-ink-3'} />
      </span>
      <span className="min-w-0 flex-1">{children}</span>
    </div>
  );
}

const Muted = ({ children }) => <span className="text-ink-3">{children}</span>;

function Pr({ pr }) {
  return (
    <>
      <a href={pr.url} target="_blank" rel="noopener noreferrer" className="font-mono text-[11.5px] text-ink-2 hover:text-ink hover:underline">
        PR {pr.id}
      </a>{' '}
      <a {...outLink(pr.url)} className="text-ink-2 hover:text-ink hover:underline">
        {pr.title}
      </a>
    </>
  );
}

/** A field change, as its line says it. */
/** " into <branch>", the branch a link to it in Azure DevOps. */
function Into({ pr }) {
  return (
    <Muted>
      {' '}
      into{' '}
      <a {...outLink(prBranchUrl(pr))} className="hover:text-ink hover:underline">
        {pr.target}
      </a>
    </Muted>
  );
}

function Change({ c, me }) {
  const { config } = useApp();
  const who = (p) => (isMine(me, p) ? 'you' : displayName(p?.displayName || ''));
  const item = (removed) => <ItemLink item={c.item} iconSize={9} className={cx('max-w-full align-baseline text-ink-2 hover:text-ink', removed && 'line-through decoration-ink-3/60')} />;
  switch (c.f) {
    case 'state':
      return (
        <Line icon={CircleArrowRight}>
          {c.from ? <Muted>{c.from} → </Muted> : 'State '}
          <span className="text-ink">{c.to || 'none'}</span>
        </Line>
      );
    case 'assigned':
      return (
        <Line icon={UserRoundPen}>
          {c.to ? `Assigned to ${who(c.to)}` : 'Unassigned'}
          {c.from && <Muted>, was {who(c.from)}</Muted>}
        </Line>
      );
    case 'iteration':
      return (
        <Line icon={CalendarRange}>
          Moved to {c.to || 'no sprint'}
          {c.from && <Muted> from {c.from}</Muted>}
        </Line>
      );
    case 'area':
      return (
        <Line icon={FolderTree}>
          Area {c.to || 'none'}
          {c.from && <Muted>, was {c.from}</Muted>}
        </Line>
      );
    case 'title':
      return c.from ? (
        <Line icon={Pencil}>
          Renamed <Muted>from “{c.from}”</Muted>
        </Line>
      ) : (
        <Line icon={Pencil}>Titled “{c.to}”</Line>
      );
    case 'type':
      return (
        <Line icon={Shapes}>
          Changed to a {c.to}
          {c.from && <Muted>, was a {c.from}</Muted>}
        </Line>
      );
    case 'tags':
      return (
        <Line icon={Tag}>
          {c.added.length > 0 && `Tagged ${c.added.join(', ')}`}
          {c.added.length > 0 && c.removed.length > 0 && <Muted> · </Muted>}
          {c.removed.length > 0 && `Untagged ${c.removed.join(', ')}`}
        </Line>
      );
    case 'text':
      return <Line icon={Pencil}>{c.cleared ? `Cleared the ${c.name}` : `Edited the ${c.name}`}</Line>;
    case 'field':
      return (
        <Line icon={SlidersHorizontal}>
          {c.name} {c.to == null ? <Muted>cleared</Muted> : fmt(c.to)}
          {c.from != null && <Muted>, was {fmt(c.from)}</Muted>}
        </Line>
      );
    case 'parent':
      return (
        <Line icon={ListTree}>
          {c.removed ? 'Taken out from under ' : 'Put under '}
          {item(c.removed)}
        </Line>
      );
    case 'child':
      return (
        <Line icon={c.removed ? ListMinus : ListPlus}>
          {c.removed ? 'Removed child ' : 'Added child '}
          {item(c.removed)}
        </Line>
      );
    case 'link':
      return (
        <Line icon={Link2}>
          {c.removed ? 'Unlinked ' : 'Linked '}
          {item(c.removed)}
          <Muted> ({c.name.toLowerCase()})</Muted>
        </Line>
      );
    case 'attachment':
      return (
        <Line icon={Paperclip}>
          {c.removed ? 'Removed ' : 'Attached '}
          <span className={cx(c.removed && 'line-through decoration-ink-3/60')}>{c.name}</span>
        </Line>
      );
    case 'hyperlink': {
      let host = c.url;
      try {
        host = new URL(c.url).hostname;
      } catch {}
      return (
        <Line icon={Link}>
          {c.removed ? 'Removed a link to ' : 'Added a link to '}
          <a href={c.url} target="_blank" rel="noopener noreferrer" className="text-ink-2 hover:text-ink hover:underline">
            {host}
          </a>
        </Line>
      );
    }
    case 'branch':
      return (
        <Line icon={GitBranch}>
          {c.removed ? 'Unlinked branch ' : 'Linked branch '}
          <a {...outLink(branchUrlOf(config, c.repo, c.name))} className="font-mono text-[11.5px] break-all hover:underline">
            {c.name}
          </a>
          {c.repo && (
            <Muted>
              {' '}
              in{' '}
              <a {...outLink(repoUrlOf(config, c.repo))} className="hover:text-ink hover:underline">
                {c.repo}
              </a>
            </Muted>
          )}
        </Line>
      );
    case 'prLink':
      return (
        <Line icon={GitPullRequest}>
          {c.removed ? 'Unlinked' : 'Linked'} <span className="font-mono text-[11.5px]">PR {c.prId}</span>
        </Line>
      );
    case 'commits':
      return (
        <Line icon={GitCommitHorizontal}>
          {c.removed ? `Unlinked ${plural(c.n, 'commit')}` : `Linked ${c.n === 1 ? 'a commit' : `${c.n} commits`}`}
          {(c.list || []).map((x) => (
            <span key={x.sha} className="block min-w-0">
              {x.url ? (
                <a href={x.url} target="_blank" rel="noopener noreferrer" className="font-mono text-[11.5px] text-ink-2 hover:text-ink hover:underline">
                  {x.sha.slice(0, 7)}
                </a>
              ) : (
                <span className="font-mono text-[11.5px]">{x.sha.slice(0, 7)}</span>
              )}
              {x.message && <span className="text-ink-2"> {x.message}</span>}
              {x.repo && (
                <Muted>
                  {' '}
                  in{' '}
                  <a {...outLink(repoUrlOf(config, x.repo))} className="hover:text-ink hover:underline">
                    {x.repo}
                  </a>
                </Muted>
              )}
            </span>
          ))}
        </Line>
      );
    default:
      return <Line icon={Link2}>{c.removed ? 'Unlinked' : 'Linked'} {c.name}</Line>;
  }
}

/** One event's lines. */
function EventLines({ e, me }) {
  switch (e.kind) {
    case 'created':
      return (
        <Line icon={CirclePlus}>
          Created {e.type ? `this ${e.type}` : 'it'}
          <Muted>
            {e.iteration ? ` in ${e.iteration}` : ''}
            {e.state ? ` · ${e.state}` : ''}
            {e.assignedTo ? ` · for ${isMine(me, e.assignedTo) ? 'you' : displayName(e.assignedTo.displayName)}` : ''}
          </Muted>
        </Line>
      );
    case 'update':
      return e.changes.map((c, i) => <Change key={i} c={c} me={me} />);
    case 'comment':
      return (
        <>
          <Line icon={MessageSquare}>Commented</Line>
          <CommentText text={e.text} lines={2} className="pl-[18px] text-[12px] text-ink-3" />
        </>
      );
    case 'prOpened':
      return (
        <Line icon={GitPullRequestCreate}>
          Opened <Pr pr={e.pr} />
          {e.pr.target && <Into pr={e.pr} />}
        </Line>
      );
    case 'prMerged':
      return (
        <Line icon={GitMerge} tone="text-ok">
          Merged <Pr pr={e.pr} />
          {e.pr.target && <Into pr={e.pr} />}
        </Line>
      );
    case 'prAbandoned':
      return (
        <Line icon={GitPullRequestClosed}>
          Abandoned <Pr pr={e.pr} />
        </Line>
      );
    case 'deployed':
      return (
        <Line icon={Rocket} tone="text-ok">
          <Pr pr={e.pr} />
        </Line>
      );
    case 'stage':
      return (
        <Line icon={GitBranch}>
          <span className="font-mono text-[11.5px] break-all">{e.branches.join(', ')}</span>
        </Line>
      );
    case 'saved':
      return (
        <Line icon={GitBranch}>
          Saved branch <span className="font-mono text-[11.5px] break-all">{e.name}</span>
          {e.label && <Muted> ({e.label})</Muted>}
        </Line>
      );
    default:
      return null;
  }
}

/** Who an entry is by (or, for what nobody did, what happened), and its mark. */
function Head({ g, me }) {
  const e = g.events[0];
  if (g.actor === 'claude') return [<ClaudeAvatar key="a" size={22} />, 'Claude'];
  if (g.actor === 'me' && e.kind === 'saved') return [<Avatar key="a" person={me} size={22} ring={false} />, 'You'];
  if (e.kind === 'stage') return [<StageIcon key="a" event={e} size={22} />, stageHeadline(e)];
  if (e.kind === 'deployed')
    return [
      <span key="a" className="flex size-[22px] shrink-0 items-center justify-center rounded-full bg-ok-soft text-ok">
        <Rocket size={12} />
      </span>,
      `Deployed to ${e.env}`,
    ];
  // Azure DevOps doesn't always say who completed or abandoned a pull request.
  if (!e.by && e.kind === 'prAbandoned')
    return [
      <span key="a" className="flex size-[22px] shrink-0 items-center justify-center rounded-full bg-sunken text-ink-3">
        <GitPullRequestClosed size={12} />
      </span>,
      'Pull request abandoned',
    ];
  if (!e.by)
    return [
      <span key="a" className="flex size-[22px] shrink-0 items-center justify-center rounded-full bg-ok-soft text-ok">
        <GitMerge size={12} />
      </span>,
      'Pull request merged',
    ];
  return [<Avatar key="a" person={e.by} size={22} ring={false} />, g.actor === 'me' ? 'You' : displayName(e.by.displayName)];
}

function Entry({ g, me }) {
  const [mark, name] = Head({ g, me });
  return (
    <li className="flex gap-2.5 py-2.5">
      {mark}
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <Truncate className="min-w-0 text-[12.5px] font-medium text-ink">{name}</Truncate>
          <Tip content={new Date(g.at).toLocaleString()}>
            <span className="ml-auto shrink-0 text-[11px] text-ink-3 tabular-nums">{timeAgo(g.at)}</span>
          </Tip>
        </div>
        <div className="mt-0.5 space-y-0.5">
          {g.events.map((e) => (
            <EventLines key={e.key} e={e} me={me} />
          ))}
        </div>
      </div>
    </li>
  );
}

/** The card's Activity section, folded until opened (remembered). It loads when open. */
export function ItemActivity({ item }) {
  const { me } = useApp();
  const [collapsed, toggle] = useCollapsed('activity', true);
  const [all, setAll] = useState(false);
  const q = useItemActivity(item.id, item.changedDate, !collapsed);
  const entries = useMemo(() => {
    if (!q.data) return null;
    // A comment only names its author, so yours are told apart by your name.
    const author = (name) => (me && name?.toLowerCase() === me.displayName?.toLowerCase() ? me : { displayName: name });
    const comments = (item.comments || []).map((c) => ({ kind: 'comment', key: `c${c.id}`, at: c.date, by: author(c.author), text: toText(c.html) }));
    const events = [...q.data.events, ...comments].sort((x, y) => y.at.localeCompare(x.at) || y.key.localeCompare(x.key));
    return entriesOf(events, me);
  }, [q.data, item.comments, me]);
  const shown = entries && (all ? entries : entries.slice(0, SHORT));
  return (
    <section className="mt-8">
      <SectionLabel baseline collapsed={collapsed} onToggle={toggle} className="mb-2">
        Activity
        {entries && <span className="rounded-full bg-sunken px-1.5 py-px font-mono text-[10.5px] tracking-normal text-ink-2">{entries.length}</span>}
        {!collapsed && q.isFetching && <Loader2 size={11} className="animate-spin" />}
      </SectionLabel>
      {!collapsed &&
        (q.error ? (
          <p className="text-[12.5px] text-ink-3">Couldn't load the history: {q.error.message}</p>
        ) : !shown ? (
          <p className="text-[12.5px] text-ink-3">Loading…</p>
        ) : (
          <>
            <ol className="divide-y divide-line/60">
              {shown.map((g) => (
                <Entry key={g.key} g={g} me={me} />
              ))}
            </ol>
            {entries.length > SHORT && (
              <button type="button" onClick={() => setAll((v) => !v)} className="mt-1 text-[12px] text-ink-3 hover:text-ink hover:underline">
                {all ? 'Show fewer' : `Show all ${entries.length}`}
              </button>
            )}
          </>
        ))}
    </section>
  );
}
