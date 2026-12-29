import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from 'lucide-react';
import { usePrStatus } from '../lib/api.js';
import { STAGES, stageOf, topStage } from '../lib/stages.js';
import { cx, dayLabel, displayName } from '../lib/util.js';
import { isMine } from '../lib/workitems.js';
import { Tip, Truncate, useApp } from './ui.jsx';

// Pull requests linked to work items: a mark on rows and Board cards, and a list on the item's card.
export const PR_STATUS = {
  open: { label: 'Open', icon: GitPullRequest, text: 'text-ok' },
  draft: { label: 'Draft', icon: GitPullRequestDraft, text: 'text-ink-3' },
  merged: { label: 'Merged', icon: GitMerge, text: 'text-info' },
  abandoned: { label: 'Abandoned', icon: GitPullRequestClosed, text: 'text-ink-3' },
};
/** "today", "yesterday", "on Monday", "on Dec 15", to follow "Merged" or "Deployed". */
const onDay = (iso) => {
  const l = dayLabel(iso);
  return l === 'Today' || l === 'Yesterday' ? l.toLowerCase() : `on ${l}`;
};

// The one a row's mark shows when an item has several: what still needs something first.
const RANK = ['open', 'draft', 'merged', 'abandoned'];

/** Who or what got it there, shortly: "PR 2718, PR 2723", else "commit 2025acf" or "branch x". */
const viaText = (via) => {
  const prs = via.filter((v) => v.kind === 'pr');
  const list = prs.length ? prs.map((v) => `PR ${v.id}`) : via.map((v) => (v.kind === 'commit' ? `commit ${v.sha.slice(0, 7)}` : `branch ${v.name}`));
  return list.slice(0, 3).join(', ') + (list.length > 3 ? ` +${list.length - 3}` : '');
};
/** "In production: prod, Wednesday", what isn't there yet, and what got it there. */
export const stageTip = (stage, s) =>
  [
    `${STAGES[stage].verb}: ${s.branches.join(', ')}${s.at ? ` ${onDay(s.at)}` : ''}`,
    s.missing.length && `Not yet from ${s.missing.join(', ')}`,
    s.open && `${s.open} open pull request${s.open === 1 ? '' : 's'}`,
    s.via.length && `Via ${viaText(s.via)}`,
  ]
    .filter(Boolean)
    .join('\n');

/**
 * The mark on a row or card: how far the work has gone when branches are tracked (a rocket for production, a merge
 * for a base branch; amber when only partly), else its linked pull requests: open (green), draft, or merged; none
 * when all were abandoned.
 */
export function PrBadge({ item }) {
  const { prStatus, dev, config, stages } = useApp();
  if (!dev) return null;
  const top = topStage(stages?.[item.id]);
  if (top) {
    const [stage, s] = top;
    const Icon = STAGES[stage].icon;
    return (
      <Tip content={<span className="whitespace-pre-line">{stageTip(stage, s)}</span>}>
        <span className={cx('inline-flex shrink-0 items-center', s.missing.length ? 'text-warn' : STAGES[stage].text)} aria-label={STAGES[stage].label(s)}>
          <Icon size={13} />
        </span>
      </Tip>
    );
  }
  const ids = item.prIds || [];
  if (!ids.length) return null;
  const known = ids.map((id) => prStatus?.[id]).filter(Boolean);
  // Before the statuses come back, a plain mark says there is one.
  const lead = known.length ? RANK.find((s) => known.some((p) => p.status === s)) : 'unknown';
  if (lead === 'abandoned') return null;
  const st = PR_STATUS[lead];
  const Icon = st?.icon || GitPullRequest;
  const shown = known.filter((p) => p.status !== 'abandoned');
  const tip = shown.length ? shown.map((p) => `PR ${p.id} ${PR_STATUS[p.status].label.toLowerCase()}: ${p.title}`).join('\n') : `${ids.length} linked pull request${ids.length === 1 ? '' : 's'}`;
  // With base branches tracked, merged elsewhere (a feature branch) but not into one yet is grey: blue is for base.
  const notBase = lead === 'merged' && config?.baseBranches?.length;
  return (
    <Tip content={<span className="whitespace-pre-line">{tip}</span>}>
      <span className={cx('inline-flex shrink-0 items-center gap-0.5 font-mono text-[10.5px]', notBase ? 'text-ink-3' : st?.text || 'text-ink-3')}>
        <Icon size={13} />
        {shown.length > 1 && shown.length}
      </span>
    </Tip>
  );
}

/** On the item card, next to its number: how far its work has gone ("In production", "Merged to develop"). */
export function StageBadge({ stages }) {
  const top = topStage(stages);
  if (!top) return null;
  const [stage, s] = top;
  const Icon = STAGES[stage].icon;
  return (
    <Tip content={<span className="whitespace-pre-line">{stageTip(stage, s)}</span>}>
      <span className={cx('inline-flex items-center gap-1 rounded-full px-2 py-px text-[11px] font-medium', s.missing.length ? 'bg-warn-soft text-warn' : STAGES[stage].pill)}>
        <Icon size={11} /> {s.missing.length ? `Partly ${STAGES[stage].label(s).replace(/^\w/, (c) => c.toLowerCase())}` : STAGES[stage].label(s)}
      </span>
    </Tip>
  );
}

/**
 * The item card's list: each linked pull request with its state, branches, the environments yours have reached, and
 * the tracked branches its merge has reached since (`stages`: the item's, from useStages).
 */
export function PrList({ ids, stages }) {
  const { me, config } = useApp();
  const q = usePrStatus(ids);
  const prs = ids.map((id) => q.data?.[id] || { id, status: null }).sort((a, b) => RANK.indexOf(a.status) - RANK.indexOf(b.status) || b.id - a.id);
  // Tracked branches a pull request's merge has reached, past its own target: [[stage, branch, at]].
  const reached = (p) =>
    ['base', 'production'].flatMap((stage) => {
      const s = stages?.[stage];
      const branch = s?.prs?.[p.id];
      if (!branch || branch.toLowerCase() === (p.target || '').toLowerCase()) return [];
      return [[stage, branch, s.via.find((v) => v.kind === 'pr' && v.id === p.id)?.at]];
    });
  return (
    <ul className="space-y-3">
      {prs.map((p) => {
        const st = PR_STATUS[p.status];
        const Icon = st?.icon || GitPullRequest;
        return (
          <li key={p.id} className="flex min-w-0 gap-2 text-[13px] leading-snug">
            {/* The state leads the title as an icon, centred on its first line, so every title starts at the same place. */}
            <Tip content={st?.label || (q.isLoading ? 'Loading' : 'Unknown')}>
              <span className={cx('flex h-[1lh] shrink-0 items-center', st?.text || 'text-ink-3')}>
                <Icon size={14} />
              </span>
            </Tip>
            <div className="min-w-0 flex-1">
              {p.title ? (
                <Truncate as="a" href={p.url} target="_blank" rel="noopener noreferrer" lines={2} className="font-medium text-ink hover:underline">
                  {p.title}
                </Truncate>
              ) : (
                <span className="text-ink-3">Pull request {p.id}</span>
              )}
              {p.repo && (
                <div className="mt-0.5 flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-[11.5px] text-ink-3">
                  <span className={cx('shrink-0 font-medium', st?.text)}>{p.closed ? `${st?.label || 'Closed'} ${onDay(p.closed)}` : p.status === 'draft' ? `Draft, opened ${onDay(p.created)}` : `Opened ${onDay(p.created)}`}</span>
                  <span className="shrink-0 font-mono">PR {p.id}</span>
                  <span className="shrink-0">{p.repo}</span>
                  {p.status === 'merged' && stageOf(p.target, config) ? (
                    <Tip content={stageOf(p.target, config) === 'production' ? 'A production branch' : 'A base branch'}>
                      <span className={cx('inline-flex min-w-0 items-baseline gap-1 font-medium', STAGES[stageOf(p.target, config)].text)}>
                        {(() => {
                          const Icon = STAGES[stageOf(p.target, config)].icon;
                          return <Icon size={11} className="shrink-0 self-center" />;
                        })()}
                        <Truncate className="min-w-0">into {p.target}</Truncate>
                      </span>
                    </Tip>
                  ) : (
                    <Truncate className="min-w-0">into {p.target}</Truncate>
                  )}
                  {p.author && !isMine(me, p.author) && <span className="shrink-0">by {displayName(p.author.displayName)}</span>}
                </div>
              )}
              {(p.envs || reached(p).length > 0) && (
                <div className="mt-1.5 flex flex-wrap items-baseline gap-1.5">
                  {reached(p).map(([stage, branch, at]) => {
                    const Icon = STAGES[stage].icon;
                    return (
                      <Tip key={branch} content={`Merged into ${branch}${at ? ` ${onDay(at)}` : ''}`}>
                        <span className={cx('inline-flex items-center gap-1 rounded-full px-2 py-px text-[11px] font-medium', STAGES[stage].pill)}>
                          <Icon size={10} /> In {branch}
                        </span>
                      </Tip>
                    );
                  })}
                  {Object.entries(p.envs || {})
                    .sort((a, b) => a[1].localeCompare(b[1]))
                    .map(([env, at]) => (
                      <Tip key={env} content={`Deployed ${onDay(at)}, ${new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`}>
                        <span className="rounded-full bg-ok-soft px-2 py-px text-[11px] font-medium text-ok">On {env}</span>
                      </Tip>
                    ))}
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
