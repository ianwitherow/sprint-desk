import { useEffect, useMemo, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { useQueryClient } from '@tanstack/react-query';
import { AlarmClock, AtSign, Bell, BellOff, CircleArrowRight, CircleCheck, Eye, GitMerge, GitPullRequest, GitPullRequestCreate, ListMinus, ListPlus, MessageSquare, Paperclip, Pin, PinOff, RefreshCw, Rocket, UserCheck, UserRoundPen, X } from 'lucide-react';
import { toast } from 'sonner';
import { record } from '../lib/undo.js';
import { api, attachmentUrl, useCan, useFeed, useFeedActions, useSaveConfig, useWorklog } from '../lib/api.js';
import { attachmentFile, previewClick } from './Preview.jsx';
import { TAB_ID, announceNew, askOnFirstClick, commentsOf, extrasOf, filesOf, handOff, idsOf, insecureHint, joinAnd, notifyEvents, onFeedMessage, permission, reviewVerb, stageHeadline, trackTab } from '../lib/notify.js';
import { lookOf, stageById, tracksStages } from '../lib/stages.js';
import { cx, dayLabel, displayName, outLink, prBranchUrl, prRepoUrl } from '../lib/util.js';
import { isMine } from '../lib/workitems.js';
import { AppContext, Avatar, Button, CopyId, Empty, IconButton, ItemLink, Skeleton, StateLabel, Tip, Truncate, useApp } from './ui.jsx';
import { TimeField } from './DateTime.jsx';
import { REMINDER_DEFAULTS, soonLabel } from './WorkLog.jsx';

const clock = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const when = (iso) => `${dayLabel(iso)} ${clock(iso)}`;
const featureOf = (item) => [...(item.path || [])].reverse().find((p) => p.type === 'Feature') || item.path?.at(-1);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Off unless turned on; every other kind is on unless turned off.
const OFF_BY_DEFAULT = { feed: new Set(['commentSprint']), notify: new Set(['commentSprint', 'added', 'own', 'state', 'reassigned', 'stage']) };
const isOn = (settings, k, which) => (OFF_BY_DEFAULT[which].has(k) ? settings?.[k] === true : settings?.[k] !== false);

/** The Settings rows an event falls under (the server's lib/feed.js has the same rule for the feed). */
function settingKeys(e) {
  if (e.parts) return [...new Set(e.parts.flatMap(settingKeys))];
  if (!e.kind || e.kind === 'added' || e.kind === 'removed') {
    if (e.elsewhere) return ['own'];
    return e.forMe ? [e.backlog ? 'backlog' : 'added', 'assigned'] : [e.backlog ? 'backlog' : 'added'];
  }
  if (['assigned', 'mention', 'attachment', 'reminder', 'prCreated', 'prMerged', 'prDeployed', 'prReview', 'state', 'reassigned', 'stage'].includes(e.kind)) return [e.kind];
  return [e.reason === 'assigned' ? 'commentMine' : 'commentSprint'];
}

// How often tabs look at your pull requests (the server looks at most this often too).
const PR_EVERY = 5 * 60000;
/** Whether your pull requests are followed: developer features on, a token that can read code, and checks on. */
export const usePrWatch = (config) => {
  const can = useCan();
  return !!config?.notifySprintAdds && can.dev && can.code;
};

const both = (config, k) => isOn(config?.notifyKinds, k, 'feed') && isOn(config?.notifyAlerts, k, 'notify');
// A change you made to work, or Claude did with your token (lib/feed.js has the same rule).
const ownChange = (e) => !!e.mine && ['added', 'removed', 'assigned', 'state', 'reassigned', 'prReview'].includes(e.kind || 'added');
/** Whether an event pops up a notification: some row it falls under has both Feed and Notify on (and Your own changes, for yours). */
const alerts = (e, config) => (!ownChange(e) || both(config, 'own')) && settingKeys(e).some((k) => both(config, k));

/** Checks the team's sprint on the configured interval while any tab is open, and shows notifications. */
export function useFeedWatcher({ config, team, onNotificationClick }) {
  const qc = useQueryClient();
  const { check } = useFeedActions();
  const feedQ = useFeed(!!config);
  const enabled = !!config?.notifySprintAdds;
  const myTeam = config?.team || team;
  const every = (config?.notifyMinutes || 30) * 60000;
  const watchPrs = usePrWatch(config);
  const { prs } = useFeedActions();
  const latest = useRef();
  latest.current = { feed: feedQ.data, me: config?.me, config, onNotificationClick, check, prs };
  const attempted = useRef(0);
  const prsAttempted = useRef(0);

  useEffect(trackTab, []);
  useEffect(() => (enabled ? askOnFirstClick() : undefined), [enabled]);
  useEffect(
    () =>
      onFeedMessage((msg, shouldNotify) => {
        if (msg.from !== TAB_ID) qc.invalidateQueries({ queryKey: ['feed'] });
        if (shouldNotify) {
          const { me, config: cfg } = latest.current;
          notifyEvents(msg.events.filter((e) => alerts(e, cfg)), me, (id) => latest.current.onNotificationClick(id));
        }
      }),
    [qc],
  );

  const loaded = !!feedQ.data;
  useEffect(() => {
    if (!enabled || !myTeam || !loaded) return;
    const tick = () => {
      const { feed, check } = latest.current;
      const last = feed?.checked?.[myTeam]?.at;
      if (last && Date.now() - new Date(last).getTime() < every) return;
      // A failing check (expired token, ADO down) waits before trying again rather than retrying every minute.
      if (check.isPending || Date.now() - attempted.current < Math.min(every, 5 * 60000)) return;
      attempted.current = Date.now();
      check.mutate({ team: myTeam }, { onSuccess: (r) => r.events?.length && announceNew(r.events, false) });
    };
    tick();
    const id = setInterval(tick, 60000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [enabled, myTeam, every, loaded]);

  // Your pull requests have their own, shorter round, so a merge shows up within minutes.
  useEffect(() => {
    if (!watchPrs || !loaded) return;
    const tick = () => {
      const { prs } = latest.current;
      if (prs.isPending || Date.now() - prsAttempted.current < PR_EVERY) return;
      prsAttempted.current = Date.now();
      prs.mutate({}, { onSuccess: (r) => r.events?.length && announceNew(r.events, false) });
    };
    tick();
    const id = setInterval(tick, 60000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [watchPrs, loaded]);

  return feedQ.data;
}

// Past this, a browser runs a timeout straight away; a later reminder waits for the minute check instead.
const MAX_TIMEOUT = 2 ** 31 - 1;

/**
 * Fires note reminders (lib/worklog.js) when they come due: at the earliest one's time, every minute, and when the tab
 * comes back. The server hands each one out once, so whichever tab asks first announces it to all of them.
 */
export function useReminderWatcher() {
  const qc = useQueryClient();
  const items = useWorklog().data?.items;
  const next = useMemo(() => {
    let min = null;
    for (const rec of Object.values(items || {})) for (const n of rec.notes || []) if (n.remindAt && !n.done && (!min || n.remindAt < min)) min = n.remindAt;
    return min;
  }, [items]);
  useEffect(() => {
    if (!next) return;
    let busy = false;
    const fire = () => {
      if (busy || Date.parse(next) > Date.now()) return;
      busy = true;
      api('/api/reminders/fire', { method: 'POST' })
        .then((r) => {
          qc.setQueryData(['feed'], r.feed);
          qc.invalidateQueries({ queryKey: ['worklog'] });
          if (r.events.length) announceNew(r.events, false);
        })
        .catch(() => {})
        .finally(() => (busy = false));
    };
    const wait = Date.parse(next) - Date.now();
    const at = wait < MAX_TIMEOUT ? setTimeout(fire, Math.max(0, wait) + 500) : null;
    const every = setInterval(fire, 60000);
    document.addEventListener('visibilitychange', fire);
    return () => {
      clearTimeout(at);
      clearInterval(every);
      document.removeEventListener('visibilitychange', fire);
    };
  }, [next, qc]);
}

/** Runs a check right away. From Settings in another tab, the notification shows in the tab you used before it. */
export function useCheckNow() {
  const { check, prs } = useFeedActions();
  const { config, team } = useApp();
  const watchPrs = usePrWatch(config);
  const [result, setResult] = useState(null);
  const run = () => {
    if (watchPrs) prs.mutate({ force: true }, { onSuccess: (r) => r.events.length && announceNew(r.events, true) });
    check.mutate(
      { team: config.team || team, force: true },
      {
        onSuccess: (r) => {
          if (r.events.length) announceNew(r.events, true);
          setResult(
            r.baseline
              ? `Started watching ${r.iteration.name}. Items others add from now on will show up.`
              : r.events.length
                ? `Found ${plural(r.events.length, 'new update')}.`
                : `Nothing new in ${r.iteration.name}.`,
          );
        },
        onError: (e) => setResult(`Couldn't check: ${e.message}`),
      },
    );
  };
  return { run, pending: check.isPending || prs.isPending, result };
}

export const KIND = {
  assigned: { icon: UserCheck, verb: () => 'assigned you an item' },
  added: { icon: ListPlus, verb: (n) => `added ${n === 1 ? 'an item' : plural(n, 'item')}` },
  removed: { icon: ListMinus, verb: (n) => `took ${n === 1 ? 'an item' : plural(n, 'item')} out` },
  mention: { icon: AtSign, verb: () => 'mentioned you' },
  comment: { icon: MessageSquare, verb: () => 'commented' },
  attachment: { icon: Paperclip, verb: () => 'attached a file' },
  reminder: { icon: AlarmClock, verb: () => 'reminder' },
  prCreated: { icon: GitPullRequestCreate, verb: () => 'opened a pull request' },
  prMerged: { icon: GitMerge, verb: () => 'merged your pull request' },
  prDeployed: { icon: Rocket, verb: () => 'deployed' },
  prReview: { icon: Eye, verb: () => 'reviewed a pull request' },
  state: { icon: CircleArrowRight, verb: () => 'moved an item' },
  reassigned: { icon: UserRoundPen, verb: () => 'reassigned an item' },
  stage: { icon: GitMerge, verb: () => 'reached a tracked branch' },
};
// Pull request updates: their rows show the pull request rather than a work item.
export const PR_KINDS = new Set(['prCreated', 'prMerged', 'prDeployed', 'prReview']);
// Updates nobody in particular made: a pull request moving on, work reaching a branch. Their header has an icon and a headline.
const BY_NOBODY = new Set(['prCreated', 'prMerged', 'prDeployed', 'stage']);
export const kindOf = (e) => e.kind || 'added';
const REASON = { assigned: 'on your item', sprint: 'in the sprint' };
const SPRINT_KINDS = new Set(['added', 'removed']);
/** "You" for your own changes, otherwise the person's name. */
export const whoName = (e, me) => (e.mine || isMine(me, e.by) ? 'You' : displayName(e.by.displayName));

// The server squashes one person's updates to one item within this long (lib/feed.js); sprint adds group the same way.
const GROUP_MS = 2 * 3600000;

/**
 * One person's sprint additions (or removals) from one check or close together share a group, apart from ones they also
 * assigned to you; every other entry is its own.
 */
function groupEvents(events) {
  const groups = [];
  for (const e of [...events].sort((a, b) => b.at.localeCompare(a.at))) {
    const kind = kindOf(e);
    const near = (x) => x.batch === e.batch || Date.parse(x.at) - Date.parse(e.at) <= GROUP_MS;
    const g =
      (SPRINT_KINDS.has(kind) &&
        groups.find((x) => x.kind === kind && x.by.id === e.by.id && !!x.events[0].assignedYou === !!e.assignedYou && !!x.events[0].backlog === !!e.backlog && near(x.events[0]))) ||
      // A release can carry several of your pull requests: one group per environment.
      (BY_NOBODY.has(kind) && kind !== 'stage' && groups.find((x) => x.kind === kind && x.events[0].env === e.env && near(x.events[0]))) ||
      // Items reaching the same branch together.
      (kind === 'stage' && groups.find((x) => x.kind === kind && x.events[0].stage === e.stage && x.events[0].branches?.[0] === e.branches?.[0] && near(x.events[0])));
    g ? g.events.push(e) : groups.push({ key: e.id, kind, by: e.by, events: [e] });
  }
  return groups;
}

/** What one update's header says they did, without the extras. */
function leadVerb(e, kind, { did, you, where }) {
  if (kind === 'state') return `moved an item to ${e.to}`;
  if (kind === 'reassigned') return handOff(e);
  if (e.elsewhere) return `created an item in ${e.iteration.name}`;
  if (e.assignedYou) return `${did} ${e.mine ? 'an item for yourself' : 'and assigned you an item'}${where}`;
  if (kind === 'comment' && commentsOf(e).length > 1) return `left ${commentsOf(e).length} comments`;
  if (kind === 'attachment' && filesOf(e).length > 1) return `attached ${filesOf(e).length} files`;
  if (kind === 'added' && e.how === 'created') return `created an item${where}`;
  if (kind === 'assigned') return e.how === 'created' ? `created an item for ${you}` : e.mine ? 'assigned yourself an item' : KIND[kind].verb(1);
  return `${KIND[kind].verb(1)}${where}`;
}

/** What a group's header says they did: "created and assigned you an item", "commented and attached 2 files". */
function GroupVerb({ group: { kind, events } }) {
  const e = events[0];
  const n = events.length;
  const did = events.every((x) => x.how === 'created') ? 'created' : 'added';
  const you = e.mine ? 'yourself' : 'you';
  // Sprint adds read as in the sprint the panel names; backlog ones say so.
  const where = kind === 'added' && e.backlog ? (did === 'created' ? ' on the backlog' : ' to the backlog') : '';
  if (n > 1) return `${e.assignedYou ? `${did} and assigned ${you} ${plural(n, 'item')}` : KIND[kind].verb(n)}${where}`;
  if (kind === 'prReview') return reviewVerb(e);
  const lead = leadVerb(e, kind, { did, you, where });
  const extras = extrasOf(e);
  const reason = kind !== 'mention' && kind !== 'assigned' && REASON[e.reason];
  return (
    <>
      {lead}
      {reason && <span className="text-ink-3"> {reason}</span>}
      {extras.length > 0 && `${extras.length === 1 ? ' and ' : ', '}${joinAnd(extras)}`}
    </>
  );
}

/** A comment's text, with @mentions of you highlighted. */
export function CommentText({ text: raw, lines = 4, className }) {
  const { me } = useApp();
  const text = (raw || '').replace(/\n\s*\n+/g, '\n').trim();
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const names = me ? ['you', me.displayName, displayName(me.displayName)].filter(Boolean).map(esc) : [];
  const mine = names.length ? new RegExp(`(@(?:${names.join('|')}))`, 'i') : null;
  return (
    <Truncate as="div" lines={lines} tip={text} className={cx('text-[12.5px] leading-relaxed whitespace-pre-line text-ink-2', className)}>
      {mine ? text.split(mine).map((part, i) => (i % 2 ? <span key={i} className="mention">{part}</span> : part)) : text}
    </Truncate>
  );
}

function FeedRow({ event, lookup, onDismiss }) {
  const { me, focusLane, pin, unpin } = useApp();
  const item = lookup(event.itemId) || event.item;
  const feature = featureOf(event.item);
  const lane = focusLane?.get(item.id);
  const kind = kindOf(event);
  const files = filesOf(event);
  const togglePin = () => {
    if (lane) unpin(item.id, { notice: true });
    else pin(item.id, 'next', null, { notice: true });
  };
  return (
    <li className="group/row flex gap-2 py-2.5">
      <div className="min-w-0 flex-1">
        {kind === 'reminder' && event.text && (
          <div className="mb-1.5 line-clamp-6 rounded-lg border-l-2 border-accent-text/60 bg-sunken/60 px-2.5 py-1.5 text-[12.5px] leading-relaxed whitespace-pre-wrap text-ink-2">{event.text}</div>
        )}
        {commentsOf(event).map((c) => (
          <div key={c.id} className="mb-1.5 rounded-lg border-l-2 border-line-strong bg-sunken/60 px-2.5 py-1.5">
            <CommentText text={c.text} />
          </div>
        ))}
        {files.map((f, i) => (
          <a
            key={f.url}
            href={attachmentUrl(f.url, f.name)}
            onClick={(e) => previewClick(e, files.map(attachmentFile), i)}
            target="_blank"
            rel="noopener noreferrer"
            className="mb-1.5 flex min-w-0 items-center gap-2 rounded-lg bg-sunken/60 px-2.5 py-1.5 text-[12.5px] text-ink-2 hover:text-ink hover:underline"
          >
            <Paperclip size={13} className="shrink-0 text-ink-3" />
            <Truncate className="min-w-0">{f.name}</Truncate>
          </a>
        ))}
        <ItemLink item={item} lines={SPRINT_KINDS.has(kind) ? 2 : 1} className={cx('leading-snug font-medium text-ink', SPRINT_KINDS.has(kind) ? 'text-[13px]' : 'text-[12.5px]')} />
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 pl-[26px] text-[11.5px] text-ink-3">
          <CopyId id={item.id} />
          {item.state && <StateLabel item={item} className="text-[11.5px] text-ink-3" />}
          {kind === 'removed' && <span>{event.to ? `to ${event.to}` : 'out of the sprint'}</span>}
          {SPRINT_KINDS.has(kind) &&
            (isMine(me, item.assignedTo) ? (
              <span className="rounded-full bg-accent-soft px-1.5 py-px text-[10.5px] font-semibold text-accent-text">You</span>
            ) : (
              <span className="inline-flex items-center gap-1">
                <Avatar person={item.assignedTo} size={15} />
                {item.assignedTo && <Truncate className="max-w-[110px]">{displayName(item.assignedTo.displayName)}</Truncate>}
              </span>
            ))}
          {feature && <ItemLink item={feature} iconSize={9} className="max-w-[170px] text-ink-3 hover:text-ink" />}
        </div>
      </div>
      <div className="flex shrink-0 items-start gap-0.5">
        <IconButton label={lane ? `Unpin from ${lane === 'now' ? 'Now' : 'Next'}` : 'Add to Next'} active={!!lane} onClick={togglePin} className="size-7">
          {lane ? <PinOff size={14} /> : <Pin size={14} />}
        </IconButton>
        <IconButton label="Dismiss" onClick={() => onDismiss([event])} className="size-7">
          <X size={14} />
        </IconButton>
      </div>
    </li>
  );
}

/** A step's mark (Settings > Shipping), the size of an avatar, in the step's icon and color. */
export function StageIcon({ event: e, size = 30 }) {
  const { config } = useApp();
  const { Icon, color, soft } = lookOf(stageById(config, e.stage, e.label));
  return (
    <span className="flex shrink-0 items-center justify-center rounded-full" style={{ width: size, height: size, color, background: soft }}>
      <Icon size={Math.round(size / 2)} />
    </span>
  );
}

/** What a group of pull request updates says: "Pull request merged", "3 pull requests deployed to UAT". */
export function prHeadline(kind, events) {
  const n = events.length;
  if (kind === 'prCreated') return n === 1 ? 'Pull request opened' : `${n} pull requests opened`;
  if (kind === 'prMerged') return n === 1 ? 'Pull request merged' : `${n} pull requests merged`;
  return n === 1 ? `Deployed to ${events[0].env}` : `${n} pull requests deployed to ${events[0].env}`;
}

/** Where a pull request update came from: the pull request, its repo, and where it went (into a branch, or by which pipelines). */
export function PrMeta({ event: e, className }) {
  const { me } = useApp();
  const pipes = e.pipelines || [];
  return (
    <div className={cx('flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-[11.5px] text-ink-3', className)}>
      {/* The number, repository and branch open them in Azure DevOps. */}
      <a {...outLink(e.pr.url)} className="shrink-0 font-mono hover:text-ink hover:underline">
        PR {e.pr.id}
      </a>
      <a {...outLink(prRepoUrl(e.pr))} className="shrink-0 hover:text-ink hover:underline">
        {e.pr.repo}
      </a>
      {e.kind !== 'prDeployed' ? (
        <>
          <Truncate as="a" {...outLink(prBranchUrl(e.pr))} className="min-w-0 hover:text-ink hover:underline">
            into {e.pr.target}
          </Truncate>
          {e.draft && <span className="shrink-0">draft</span>}
          {e.kind === 'prReview'
            ? !e.yours && e.author && <span className="shrink-0">by {displayName(e.author.displayName)}</span>
            : e.by && !e.mine && !isMine(me, e.by) && <span className="shrink-0">by {displayName(e.by.displayName)}</span>}
        </>
      ) : (
        pipes.length > 0 && (
          <Tip content={pipes.length > 1 ? pipes.join(', ') : null}>
            <a href={e.release?.url} target="_blank" rel="noopener noreferrer" className="flex min-w-0 hover:text-ink hover:underline">
              <span className="truncate">{pipes[0]}</span>
              {pipes.length > 1 && <span className="shrink-0">&nbsp;+{pipes.length - 1}</span>}
            </a>
          </Tip>
        )
      )}
    </div>
  );
}

/** A pull request update in the bell: its title (opens it in Azure DevOps), where it went, and its work items. */
function PrRow({ event: e, lookup, onDismiss }) {
  const items = (e.items || []).map((i) => lookup(i.id) || i);
  return (
    <li className="group/row flex gap-2 py-2.5">
      <div className="min-w-0 flex-1">
        <a href={e.pr.url} target="_blank" rel="noopener noreferrer" className="flex min-w-0 items-baseline gap-1.5 text-[12.5px] leading-snug font-medium text-ink hover:underline">
          <span className="flex h-[1lh] shrink-0 items-center self-start">
            <GitPullRequest size={13} className="text-ink-3" />
          </span>
          <Truncate lines={2} className="min-w-0">
            {e.pr.title}
          </Truncate>
        </a>
        <PrMeta event={e} className="mt-1 pl-[19px]" />
        {items.map((item) => (
          <ItemLink key={item.id} item={item} iconSize={9} className="mt-1 ml-[19px] max-w-[300px] text-[11.5px] text-ink-3 hover:text-ink" />
        ))}
      </div>
      <div className="flex shrink-0 items-start gap-0.5">
        <IconButton label="Dismiss" onClick={() => onDismiss([e])} className="size-7">
          <X size={14} />
        </IconButton>
      </div>
    </li>
  );
}

export function FeedButton({ feed, open, onOpenChange, lookup, onSeeAll }) {
  const app = useApp();
  const { config, team, me } = app;
  const scoped = useMemo(
    () => ({ ...app, openItem: (id) => (app.openItem(id), setTimeout(() => onOpenChange(false))), showInTree: app.showInTree && ((id) => (app.showInTree(id), setTimeout(() => onOpenChange(false)))) }),
    [app, onOpenChange],
  );
  const { seen, dismiss } = useFeedActions();
  const feedError = useFeed(!!config).error;
  const saveConfig = useSaveConfig();
  const checkNow = useCheckNow();
  // The bell holds only the kinds set to Notify; everything with Feed on shows in Focus's "On the team" stream.
  const events = useMemo(() => (feed?.events || []).filter((e) => !e.dismissed && alerts(e, config)), [feed, config]);
  const unseen = events.filter((e) => !e.seen).length;
  const groups = useMemo(() => groupEvents(events), [events]);
  const myTeam = config.team || team;
  const checked = feed?.checked?.[myTeam];
  const off = !config.notifySprintAdds;
  const perm = permission();
  const blocked = perm === 'denied' || perm === 'insecure';

  useEffect(() => {
    if (open && unseen) seen.mutate();
  }, [open, unseen]);

  const dismissEvents = (list) => {
    const ids = list.flatMap(idsOf);
    dismiss.mutate({ ids });
    const label = list.length === 1 ? 'Dismissed 1 update' : `Dismissed ${list.length} updates`;
    record(label, { undo: () => dismiss.mutate({ ids, undo: true }), redo: () => dismiss.mutate({ ids }) }, {});
  };

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Tip content={unseen ? plural(unseen, 'new update') : 'Updates'} icon>
        <Popover.Trigger asChild>
          <button
            type="button"
            aria-label="Updates"
            className={cx(
              'relative flex size-9 shrink-0 items-center justify-center rounded-lg text-ink-3 transition-colors hover:bg-hover hover:text-ink',
              open && 'bg-hover text-ink',
            )}
          >
            {off ? <BellOff size={17} /> : <Bell size={17} />}
            {unseen > 0 && (
              <span className="absolute top-1 right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] leading-none font-semibold text-accent-ink ring-2 ring-panel">
                {unseen > 9 ? '9+' : unseen}
              </span>
            )}
            {!unseen && events.length > 0 && <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-ink-3 ring-2 ring-panel" />}
          </button>
        </Popover.Trigger>
      </Tip>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          collisionPadding={16}
          onClickCapture={(e) => e.target.closest?.('[class*="group/link"]') && setTimeout(() => onOpenChange(false))}
          // Opening an item closes this panel (after the item's own click has run); handing focus back to the
          // trigger would then close the item panel again.
          onCloseAutoFocus={(e) => e.preventDefault()}
          className="paper z-[60] flex max-h-[min(640px,calc(100vh-90px))] w-[min(420px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-line-strong bg-raised shadow-2xl shadow-black/25 data-[state=open]:animate-rise"
        >
          {/* Opening an item from a right-click menu closes the panel too, as clicking its link does. */}
          <AppContext.Provider value={scoped}>
          <div className="flex items-center gap-2 border-b border-line py-2.5 pr-2.5 pl-4">
            <div className="flex min-w-0 items-baseline gap-2">
              <h2 className="font-display text-[18px] font-medium text-ink">Updates</h2>
              {checked?.iteration && <Truncate className="min-w-0 text-[12px] text-ink-3">{checked.iteration}</Truncate>}
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              {events.length > 1 && (
                <button type="button" onClick={() => dismissEvents(events)} className="text-[12px] text-ink-3 hover:text-ink hover:underline">
                  Dismiss all
                </button>
              )}
              <Popover.Close asChild>
                <IconButton label="Close" className="size-7 text-ink-3">
                  <X size={15} />
                </IconButton>
              </Popover.Close>
            </div>
          </div>
          <div className="paper-soft min-h-0 flex-1 overflow-y-auto overscroll-contain px-4">
            {!feed && feedError ? (
              <Empty title="Couldn't load updates">{feedError.message}</Empty>
            ) : !feed ? (
              <div className="space-y-2.5 py-4">
                {[0, 1, 2].map((k) => (
                  <Skeleton key={k} className="h-8 w-full" />
                ))}
              </div>
            ) : groups.length === 0 ? (
              <div className="flex flex-col items-center px-6 py-10 text-center">
                <CircleCheck size={22} className="text-ink-3" />
                <div className="mt-2 text-[13.5px] font-medium text-ink-2">Nothing new</div>
                <p className="mt-1 text-[12px] leading-relaxed text-ink-3">
                  Updates you've set to Notify in Settings show up here. The rest are in On the team on Focus.
                </p>
              </div>
            ) : (
              groups.map((g) => (
                <section key={g.key} className="border-b border-line py-3 last:border-b-0">
                  <div className="group/head flex items-center gap-2">
                    {g.kind === 'reminder' ? (
                      <>
                        <span className="flex size-[22px] shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent-text">
                          <AlarmClock size={13} />
                        </span>
                        <span className="text-[12.5px] font-medium text-ink">Reminder</span>
                      </>
                    ) : g.kind === 'stage' ? (
                      <>
                        <StageIcon event={g.events[0]} size={22} />
                        <Truncate className="min-w-0 text-[12.5px] font-medium text-ink">
                          {stageHeadline(g.events[0])}
                          {g.events.length > 1 && <span className="font-normal text-ink-3"> · {plural(g.events.length, 'item')}</span>}
                        </Truncate>
                      </>
                    ) : BY_NOBODY.has(g.kind) ? (
                      <>
                        <span className="flex size-[22px] shrink-0 items-center justify-center rounded-full bg-ok-soft text-ok">
                          {g.kind === 'prCreated' ? <GitPullRequestCreate size={13} /> : g.kind === 'prMerged' ? <GitMerge size={13} /> : <Rocket size={13} />}
                        </span>
                        <Truncate className="min-w-0 text-[12.5px] font-medium text-ink">{prHeadline(g.kind, g.events)}</Truncate>
                      </>
                    ) : (
                      <>
                        <Avatar person={g.by} size={22} ring={false} />
                        <Truncate className="min-w-0 text-[12.5px] text-ink-2">
                          <span className="font-medium text-ink">{whoName(g.events[0], me)}</span> <GroupVerb group={g} />
                        </Truncate>
                      </>
                    )}
                    <Tip content={`${when(g.events[0].at)}${g.events[0].how === 'created' ? ` (created ${g.events[0].backlog ? 'on the backlog' : 'in the sprint'})` : ''}`}>
                      <span className="ml-auto shrink-0 text-[11.5px] text-ink-3">{when(g.events[0].at)}</span>
                    </Tip>
                    {g.events.length > 1 && (
                      <button
                        type="button"
                        onClick={() => dismissEvents(g.events)}
                        className="shrink-0 text-[11.5px] text-ink-3 opacity-0 transition-opacity group-hover/head:opacity-100 hover:text-ink hover:underline focus-visible:opacity-100"
                      >
                        Dismiss
                      </button>
                    )}
                  </div>
                  <ul className="mt-0.5 divide-y divide-line/60">
                    {g.events.map((e) =>
                      PR_KINDS.has(e.kind) ? <PrRow key={e.id} event={e} lookup={lookup} onDismiss={dismissEvents} /> : <FeedRow key={e.id} event={e} lookup={lookup} onDismiss={dismissEvents} />,
                    )}
                  </ul>
                </section>
              ))
            )}
          </div>
          <div className="flex items-center gap-2 border-t border-line px-4 py-2.5 text-[11.5px] text-ink-3">
            {off ? (
              <>
                <span>Checks are off.</span>
                <button type="button" onClick={() => saveConfig.mutate({ notifySprintAdds: true })} className="text-accent-text hover:underline">
                  Turn on
                </button>
              </>
            ) : (
              // The blocked note goes first, so it's the part that survives truncation.
              <Truncate className="min-w-0" tip={perm === 'insecure' ? insecureHint() : undefined}>
                {blocked && (perm === 'insecure' ? 'No notifications on this address · ' : 'Notifications blocked · ')}
                {checkNow.result || (checked?.at ? `Checked ${clock(checked.at)} · every ${config.notifyMinutes || 30} min` : feed ? 'Not checked yet' : '')}
              </Truncate>
            )}
            {onSeeAll && (
              <button type="button" onClick={onSeeAll} className="ml-auto shrink-0 font-medium text-ink-3 hover:text-ink">
                See all activity
              </button>
            )}
            <Button size="sm" variant="ghost" className={cx('shrink-0', !onSeeAll && 'ml-auto')} disabled={checkNow.pending} onClick={checkNow.run}>
              <RefreshCw size={13} className={cx(checkNow.pending && 'animate-spin')} /> Check now
            </Button>
          </div>
          </AppContext.Provider>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const INTERVALS = [
  [15, '15 minutes'],
  [30, '30 minutes'],
  [60, '1 hour'],
  [120, '2 hours'],
];

const KIND_OPTIONS = [
  ['assigned', 'Work assigned to you', 'Assigned to you by someone else, or your items moved in or out of the sprint'],
  ['mention', 'Comments that mention you'],
  ['commentMine', 'Comments on items assigned to you'],
  ['attachment', 'Attachments added to items assigned to you'],
  ['added', 'Anything added to or taken out of the sprint', 'Everyone on the team, any item'],
  ['state', 'State changes', 'Sprint items moving between states'],
  ['reassigned', 'Assignment changes', 'Sprint items handed to someone else'],
  ['backlog', 'New work on the backlog', 'Created there, or moved in from outside the team'],
  ['commentSprint', 'Comments on other items in the sprint'],
  ['prCreated', 'Pull requests you open', 'Including ones Claude opens for you', 'code'],
  ['prReview', 'Pull request reviews', 'Votes on yours, and reviews asked of you', 'code'],
  ['prMerged', 'Your pull requests merged', null, 'code'],
  ['prDeployed', 'Your merged changes deployed', 'Each environment a pipeline first puts them on', 'release'],
  ['stage', 'Work reaching a step to production', 'Settings > Shipping', 'stages'],
  ['own', 'Your own changes', 'Work you create, move, assign or review, or Claude does as you'],
];

export function FeedSettings() {
  const { config, team } = useApp();
  const can = useCan();
  const qc = useQueryClient();
  const saveConfig = useSaveConfig();
  const checkNow = useCheckNow();
  const [perm, setPerm] = useState(permission);
  const myTeam = config.team || team;
  const allow = async () => setPerm(await Notification.requestPermission());
  const kinds = config.notifyKinds || {};
  const alertsOn = config.notifyAlerts || {};
  const refresh = { onSuccess: () => qc.invalidateQueries({ queryKey: ['feed'] }) };
  // Notify needs Feed: a notification opens the feed, so turning Notify on turns Feed on, and Feed off turns Notify off.
  const setFeed = (k, on) => saveConfig.mutate({ notifyKinds: { ...kinds, [k]: on }, ...(on ? {} : { notifyAlerts: { ...alertsOn, [k]: false } }) }, refresh);
  const setNotify = (k, on) => saveConfig.mutate({ notifyAlerts: { ...alertsOn, [k]: on }, ...(on ? { notifyKinds: { ...kinds, [k]: true } } : {}) }, refresh);
  return (
    <div className="space-y-5 text-[13px]">
      <p className="text-[12.5px] leading-relaxed text-ink-3">
        Sprint Desk can tell you when others change work assigned to you, and {myTeam ? <span className="text-ink-2">{myTeam}</span> : 'your team'}'s current sprint.
      </p>
      <label className="flex cursor-pointer items-center gap-3">
        <input type="checkbox" checked={!!config.notifySprintAdds} onChange={(e) => saveConfig.mutate({ notifySprintAdds: e.target.checked })} className="accent-[var(--accent)]" />
        <span className="text-ink-2">Check for updates</span>
      </label>
      <fieldset disabled={!config.notifySprintAdds} className="pl-7 disabled:opacity-50">
        <div role="table" aria-label="What to collect and what to notify about" className="grid grid-cols-[1fr_60px_60px] items-center">
          <div role="row" className="contents text-[10.5px] font-semibold tracking-[0.1em] text-ink-3 uppercase">
            <span role="columnheader" className="pb-1.5">Update</span>
            <span role="columnheader" className="pb-1.5 text-center">Feed</span>
            <span role="columnheader" className="pb-1.5 text-center">Notify</span>
          </div>
          {KIND_OPTIONS.filter(([, , , needs]) => !needs || (needs === 'stages' ? can.code && tracksStages(config) : can.dev && can.code && (needs !== 'release' || can.deploys))).map(([k, label, detail]) => (
            <div key={k} role="row" className="contents">
              <span role="cell" className="border-t border-line py-2 pr-2">
                <span className="text-ink-2">{label}</span>
                {detail && <span className="block text-[11.5px] text-ink-3">{detail}</span>}
              </span>
              <span role="cell" className="flex h-full items-start justify-center border-t border-line pt-[11px]">
                <input type="checkbox" aria-label={`${label}: show in the feed`} checked={isOn(kinds, k, 'feed')} onChange={(e) => setFeed(k, e.target.checked)} className="accent-[var(--accent)]" />
              </span>
              <span role="cell" className="flex h-full items-start justify-center border-t border-line pt-[11px]">
                <input
                  type="checkbox"
                  aria-label={`${label}: send a notification`}
                  checked={isOn(kinds, k, 'feed') && isOn(alertsOn, k, 'notify')}
                  onChange={(e) => setNotify(k, e.target.checked)}
                  className="accent-[var(--accent)]"
                />
              </span>
            </div>
          ))}
        </div>
        <p className="mt-2 text-[12px] text-ink-3">Feed shows updates in On the team on Focus. Notify also lists them under the bell and pops up a browser notification.</p>
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <span className="w-[160px] text-ink-2">Check every</span>
        <select
          value={config.notifyMinutes || 30}
          disabled={!config.notifySprintAdds}
          onChange={(e) => saveConfig.mutate({ notifyMinutes: Number(e.target.value) })}
          className="h-8 rounded-lg border border-line-strong bg-panel px-2 outline-none focus:border-accent-text disabled:opacity-50"
        >
          {INTERVALS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        <Button size="sm" disabled={checkNow.pending} onClick={checkNow.run}>
          <RefreshCw size={13} className={cx(checkNow.pending && 'animate-spin')} /> Check now
        </Button>
      </div>
      {checkNow.result && <p className="-mt-2 text-[12px] text-ink-2">{checkNow.result}</p>}
      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
        <span className="w-[160px] text-ink-2">Browser notifications</span>
        {perm === 'granted' ? (
          <span className="inline-flex items-center gap-1.5 text-ink-2">
            <CircleCheck size={14} className="text-ok" /> Allowed
          </span>
        ) : perm === 'insecure' ? (
          <span className="min-w-0 flex-1 text-[12px] leading-relaxed text-ink-3">{insecureHint()}</span>
        ) : perm === 'denied' ? (
          <span className="text-[12px] leading-relaxed text-ink-3">Blocked. Click the icon left of the address bar, set Notifications to Allow, then reload.</span>
        ) : perm === 'unsupported' ? (
          <span className="text-[12px] text-ink-3">This browser doesn't support them.</span>
        ) : (
          <Button size="sm" onClick={allow}>
            <Bell size={13} /> Allow notifications
          </Button>
        )}
      </div>
      <ReminderSettings />
    </div>
  );
}

const SOON = [15, 30, 60, 120, 240];
const WEEKDAY_OPTIONS = [
  [1, 'Monday'],
  [2, 'Tuesday'],
  [3, 'Wednesday'],
  [4, 'Thursday'],
  [5, 'Friday'],
];

/** The quick picks in a note's Remind me menu. Saved as soon as they change. */
function ReminderSettings() {
  const { config } = useApp();
  const saveConfig = useSaveConfig();
  const r = { ...REMINDER_DEFAULTS, ...config.reminders };
  const set = (k, v) => saveConfig.mutate({ reminders: { ...r, [k]: v } });
  const select = 'h-8 rounded-lg border border-line-strong bg-panel px-2 outline-none focus:border-accent-text';
  return (
    <div className="space-y-3 border-t border-line pt-4">
      <div>
        <div className="text-ink-2">Reminder times</div>
        <p className="mt-0.5 text-[12px] text-ink-3">The quick picks when you set a reminder on an item's notes.</p>
      </div>
      <div className="grid grid-cols-[160px_auto] items-center gap-x-3 gap-y-2">
        <span className="text-ink-2">In a little while</span>
        <select value={r.soon} onChange={(e) => set('soon', Number(e.target.value))} aria-label="In a little while" className={cx(select, 'w-[160px]')}>
          {SOON.map((m) => (
            <option key={m} value={m}>
              {soonLabel(m)}
            </option>
          ))}
        </select>
        <span className="text-ink-2">Later today</span>
        <TimeField value={r.later} onChange={(v) => set('later', v)} aria-label="Later today" className="w-[160px]" />
        <span className="text-ink-2">Mornings</span>
        <TimeField value={r.morning} onChange={(v) => set('morning', v)} aria-label="Morning time" className="w-[160px]" />
        <span className="text-ink-2">Next week on</span>
        <select value={r.weekday} onChange={(e) => set('weekday', Number(e.target.value))} aria-label="Next week on" className={cx(select, 'w-[160px]')}>
          {WEEKDAY_OPTIONS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

/** Marks an item added to the sprint, until it's dismissed from the bell. */
export function NewMark({ id }) {
  const { feedNew, me } = useApp();
  const e = feedNew?.get(id);
  if (!e) return null;
  return (
    <Tip content={`Added by ${whoName(e, me).replace(/^You$/, 'you')} · ${when(e.at)}`}>
      <span className="shrink-0 rounded-full bg-accent-soft px-1.5 py-px text-[10px] leading-tight font-semibold tracking-wide text-accent-text uppercase">New</span>
    </Tip>
  );
}
