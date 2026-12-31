import { ArrowUpRight, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from 'lucide-react';
import { usePrStatus } from '../lib/api.js';
import { envLook, lookOf, shippingOf, stageOf, stageText, stepOfEnv, topStage, tracksStages } from '../lib/stages.js';
import { cx, dayLabel, displayName, outLink, prBranchUrl, prRepoUrl } from '../lib/util.js';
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
/** "Production: prod, Wednesday", what isn't there yet, and what got it there. `stage`: Shipping's. */
export const stageTip = (stage, s) =>
  [
    `${stage.label}: ${s.branches.join(', ')}${s.at ? ` ${onDay(s.at)}` : ''}`,
    s.missing.length && `Not yet from ${s.missing.join(', ')}`,
    s.open && `${s.open} open pull request${s.open === 1 ? '' : 's'}`,
    s.via.length && `Via ${viaText(s.via)}`,
  ]
    .filter(Boolean)
    .join('\n');

/**
 * The mark on a row or card: the furthest Shipping stage its work has reached, in that stage's icon and color (amber
 * when only partly there), for everyone; else, for developers, its linked pull requests: open (green), draft, or
 * merged; none when all were abandoned.
 */
export function PrBadge({ item }) {
  const { onTest } = useApp();
  const tests = onTest?.[item.id];
  const badge = <PathBadge item={item} />;
  if (!tests?.length) return badge;
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      <OnTest hits={tests} compact />
      {badge}
    </span>
  );
}

/** "On Test: Feature/x, Tuesday 3:04 PM" and which pipeline put it there. */
const testTip = (t, h) => `On ${t.label}: ${h.branch || 'a commit'}, ${onDay(h.at)} ${new Date(h.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}\n${h.pipeline}${h.release?.name ? ` ${h.release.name}` : ''}${t.url ? `\n${t.url}` : ''}`;

/**
 * Where an item's work is deployed for testing right now (Settings > Shipping's test environments): a pill each, a link
 * to the environment when it has one. `hits`: useOnTest's for the item. `compact`: icons only (rows and Board cards).
 */
// Every pill here has one shape: an icon, then text centred on its capitals (trimmed to them, as the font has more room
// above them than below; the padding keeps ascenders and descenders from being clipped).
const PILL = 'inline-flex h-[18px] min-w-0 items-center gap-1 rounded-full px-2 text-[11px] font-medium whitespace-nowrap';
const PILL_TEXT = 'min-w-0 truncate [text-box:trim-both_cap_alphabetic] py-[3px]';

export function OnTest({ hits, compact }) {
  const { config } = useApp();
  const tests = shippingOf(config).tests || [];
  const shown = [...new Map((hits || []).map((h) => [h.test, h])).values()].map((h) => [tests.find((t) => t.id === h.test), h]).filter(([t]) => t);
  if (!shown.length) return null;
  return shown.map(([t, h]) => {
    const { Icon, color, soft } = lookOf(t);
    const Tag = t.url ? 'a' : 'span';
    const link = t.url ? { href: t.url, target: '_blank', rel: 'noopener noreferrer', onClick: (e) => e.stopPropagation() } : {};
    return (
      <Tip key={t.id} content={<span className="whitespace-pre-line">{testTip(t, h)}</span>}>
        {compact ? (
          <Tag {...link} className="inline-flex shrink-0 items-center" style={{ color }} aria-label={`On ${t.label}`}>
            <Icon size={13} />
          </Tag>
        ) : (
          <Tag {...link} className={cx(PILL, t.url && 'hover:underline')} style={{ color, background: soft }}>
            <Icon size={11} className="shrink-0" />
            <span className={PILL_TEXT}>On {t.label}</span>
            {t.url && <ArrowUpRight size={11} className="shrink-0" />}
          </Tag>
        )}
      </Tip>
    );
  });
}

/** The furthest step on the path its work has reached, else its pull requests' mark (PrBadge's). */
function PathBadge({ item }) {
  const { prStatus, dev, config, stages } = useApp();
  const top = topStage(stages?.[item.id], config);
  if (top) {
    const [stage, s] = top;
    const { Icon, color } = lookOf(stage);
    return (
      <Tip content={<span className="whitespace-pre-line">{stageTip(stage, s)}</span>}>
        <span className={cx('inline-flex shrink-0 items-center', s.missing.length && 'text-warn')} style={s.missing.length ? undefined : { color }} aria-label={stageText(stage, s)}>
          <Icon size={13} />
        </span>
      </Tip>
    );
  }
  if (!dev) return null;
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
  // With stages tracked, merged elsewhere (a feature branch) but into none of them yet is grey.
  const notBase = lead === 'merged' && tracksStages(config);
  return (
    <Tip content={<span className="whitespace-pre-line">{tip}</span>}>
      <span className={cx('inline-flex shrink-0 items-center gap-0.5 font-mono text-[10.5px]', notBase ? 'text-ink-3' : st?.text || 'text-ink-3')}>
        <Icon size={13} />
        {shown.length > 1 && shown.length}
      </span>
    </Tip>
  );
}

/** A stage as a pill: its icon and label in its color ("Production", "Feature base · Checkout_Base"). */
export function StagePill({ stage, info, partly, link, className }) {
  const { Icon, color, soft } = lookOf(stage);
  return (
    <span
      className={cx(PILL, partly && 'bg-warn-soft text-warn', className)}
      style={partly ? undefined : { color, background: soft }}
    >
      <Icon size={11} className="shrink-0" />
      <span className={PILL_TEXT}>{partly ? `Partly in ${stageText(stage, info)}` : stageText(stage, info)}</span>
      {link && <ArrowUpRight size={11} className="shrink-0" />}
    </span>
  );
}

/** On the item card, next to its number: the furthest step its work has reached (a link to it, when it has one). */
export function StageBadge({ stages }) {
  const { config } = useApp();
  const top = topStage(stages, config);
  if (!top) return null;
  const [stage, s] = top;
  const pill = <StagePill stage={stage} info={s} partly={s.missing.length > 0} link={!!stage.url} />;
  return (
    <Tip content={<span className="whitespace-pre-line">{stageTip(stage, s) + (stage.url ? `\n${stage.url}` : '')}</span>}>
      {stage.url ? (
        <a href={stage.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 hover:underline">
          {pill}
        </a>
      ) : (
        pill
      )}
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
    shippingOf(config).stages.flatMap((stage) => {
      const s = stages?.[stage.id];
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
                  <a {...outLink(p.url)} className="shrink-0 font-mono hover:text-ink hover:underline">
                    PR {p.id}
                  </a>
                  <a {...outLink(prRepoUrl(p))} className="shrink-0 hover:text-ink hover:underline">
                    {p.repo}
                  </a>
                  {p.status === 'merged' && stageOf(p.target, config, p.repo) ? (
                    (() => {
                      const stage = stageOf(p.target, config, p.repo);
                      const { Icon, color } = lookOf(stage);
                      return (
                        <Tip content={`Tracked as ${stage.label}`}>
                          <a {...outLink(prBranchUrl(p))} className="inline-flex min-w-0 items-baseline gap-1 font-medium hover:underline" style={{ color }}>
                            <Icon size={11} className="shrink-0 self-center" />
                            <Truncate className="min-w-0">into {p.target}</Truncate>
                          </a>
                        </Tip>
                      );
                    })()
                  ) : (
                    <Truncate as="a" {...outLink(prBranchUrl(p))} className="min-w-0 hover:text-ink hover:underline">
                      into {p.target}
                    </Truncate>
                  )}
                  {p.author && !isMine(me, p.author) && <span className="shrink-0">by {displayName(p.author.displayName)}</span>}
                </div>
              )}
              {(p.envs || reached(p).length > 0) && (
                <div className="mt-1.5 flex flex-wrap items-baseline gap-1.5">
                  {reached(p).map(([stage, branch, at]) => (
                    <Tip key={branch} content={`${stage.label}: merged into ${branch}${at ? ` ${onDay(at)}` : ''}${stage.url ? `\n${stage.url}` : ''}`}>
                      {stage.url ? (
                        <a {...outLink(stage.url)} className="inline-flex min-w-0 hover:underline">
                          <StagePill stage={stage} info={{ branches: [branch] }} link />
                        </a>
                      ) : (
                        <StagePill stage={stage} info={{ branches: [branch] }} />
                      )}
                    </Tip>
                  ))}
                  {Object.entries(p.envs || {})
                    .sort((a, b) => a[1].localeCompare(b[1]))
                    .map(([env, at]) => {
                      // Looks like the step it's in (as the step pills beside it do), and opens that step's link.
                      const step = stepOfEnv(config, env);
                      const { Icon, color, soft } = lookOf(envLook(config, env));
                      const Tag = step?.url ? 'a' : 'span';
                      return (
                        <Tip key={env} content={`Deployed ${onDay(at)}, ${new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}${step?.url ? `\n${step.url}` : ''}`}>
                          <Tag {...outLink(step?.url)} className={cx(PILL, step?.url && 'hover:underline')} style={{ color, background: soft }}>
                            <Icon size={11} className="shrink-0" />
                            <span className={PILL_TEXT}>On {env}</span>
                            {step?.url && <ArrowUpRight size={11} className="shrink-0" />}
                          </Tag>
                        </Tip>
                      );
                    })}
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
