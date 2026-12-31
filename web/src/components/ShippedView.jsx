import { useMemo, useState } from 'react';
import { Copy, FolderGit2, GitBranch, GitCommitHorizontal, GitPullRequest, RefreshCw, Rocket, Settings } from 'lucide-react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { useCan, useShipped } from '../lib/api.js';
import { envLook, lookOf, shippingOf, stageById, tracksStages } from '../lib/stages.js';
import { copyText, cx, dayLabel, load, save } from '../lib/util.js';
import { isMine } from '../lib/workitems.js';
import { Avatar, Button, Chip, Empty, IconButton, ItemLink, Skeleton, Tip, Truncate, useApp } from './ui.jsx';
import { ItemHierarchy } from './SprintPane.jsx';
import { Picker } from './Picker.jsx';
import { StagePill } from './PullRequests.jsx';
import { ScopeNote } from './ScopeNote.jsx';

// The Shipped page: the team's work that lately reached a Shipping stage (Merged), or that a release pipeline deployed
// (Deployed), newest first, with a stage or environment to narrow it to.

const DAY_OPTIONS = [7, 14, 30, 90];
const clock = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const dayKey = (iso) => new Date(iso).toDateString();

/** Its stages (or environments) in order, filled where it has got to. */
function Dots({ order, reached }) {
  if (!order.length) return <span className="w-[46px] shrink-0" />;
  const label = order.filter((o) => reached.has(o.key)).map((o) => o.label);
  return (
    <Tip content={label.length ? `Reached ${label.join(', ')}` : 'Nowhere yet'}>
      <span className="flex w-[46px] shrink-0 items-center gap-1 self-center" aria-label={label.length ? `Reached ${label.join(', ')}` : 'Nowhere yet'}>
        {order.slice(0, 5).map((o) => (
          <span key={o.key} className="size-[7px] rounded-full" style={reached.has(o.key) ? { background: o.color } : { boxShadow: 'inset 0 0 0 1.5px var(--line-strong)' }} />
        ))}
      </span>
    </Tip>
  );
}

/** What brought it there: a pull request (a link to it), a commit, or a branch; the branch it came from, then the repository. */
function Via({ via, from, repo }) {
  const Icon = via.kind === 'pr' ? GitPullRequest : via.kind === 'commit' ? GitCommitHorizontal : GitBranch;
  const label = via.kind === 'pr' ? `PR ${via.id}` : via.kind === 'commit' ? via.sha.slice(0, 7) : via.name;
  const mono = via.kind !== 'pr' && 'font-mono text-[11.5px]';
  return (
    <span className="flex min-w-0 items-baseline gap-1.5">
      <Icon size={12} className="shrink-0 self-center" />
      {via.url ? (
        <a href={via.url} target="_blank" rel="noopener noreferrer" className={cx('shrink-0 text-ink-2 hover:text-ink hover:underline', mono)}>
          {label}
        </a>
      ) : (
        <Truncate className={cx('min-w-0 text-ink-2', mono)}>{label}</Truncate>
      )}
      {from && (
        <>
          <span className="shrink-0">from</span>
          <Truncate className="min-w-0 font-mono text-[11.5px] text-ink-2">{from}</Truncate>
        </>
      )}
      {repo && (
        <>
          <span className="shrink-0">in</span>
          <span className="shrink-0 text-ink-2">{repo}</span>
        </>
      )}
    </span>
  );
}

/** One item reaching a stage (or deployed): its title across the row, and under it how it got there. */
function Row({ row, showStage, order }) {
  const { item } = row;
  return (
    <li className="flex items-baseline gap-3 px-1 py-2.5">
      {row.time && <span className="w-[56px] shrink-0 font-mono text-[11.5px] text-ink-3">{row.time}</span>}
      <div className="min-w-0 flex-1">
        {item ? (
          <ItemLink item={item} iconSize={10} tip={<ItemHierarchy item={item} />} className="max-w-full text-[13.5px] text-ink">
            <span className="mr-1.5 font-mono text-[11.5px] text-ink-3">{item.id}</span>
            {item.title}
          </ItemLink>
        ) : (
          <span className="font-mono text-[12px] text-ink-3">#{row.id}</span>
        )}
        <div className="mt-1 flex min-w-0 items-center gap-2.5 text-[12px] text-ink-3">
          {showStage && row.stage && <StagePill stage={row.stage} info={{ branches: [row.branch] }} className="max-w-[45%] shrink-0" />}
          <Via via={row.via} from={row.from} repo={row.repo} />
        </div>
      </div>
      <Dots order={order} reached={row.reached} />
      <span className="shrink-0 self-center">
        <Avatar person={row.by} size={22} />
      </span>
    </li>
  );
}

/** `onSetup`: opens Settings > Shipping. */
export function ShippedView({ onSetup }) {
  const { config, me, team } = useApp();
  const can = useCan();
  const qc = useQueryClient();
  const [mode, setModeState] = useState(() => load('shippedMode', 'merged'));
  const [days, setDaysState] = useState(() => load('shippedDays', 14));
  const [only, setOnly] = useState('all');
  const [repo, setRepo] = useState(null);
  const [mine, setMine] = useState(false);
  const setMode = (m) => (setModeState(m), save('shippedMode', m), setOnly('all'));
  const setDays = (d) => (setDaysState(d), save('shippedDays', d));
  const tracks = tracksStages(config);
  const deployed = mode === 'deployed';
  const q = useShipped(mode, days, team, can.code && (deployed || tracks));
  const data = q.data && (deployed ? q.data.releases : q.data.events) ? q.data : null;
  const noScope = q.error?.code === 'release_scope';

  // Every row, before the stage chips narrow them: merged ones by day, deployed ones by deployment.
  const { groups, keys, order, repos, total } = useMemo(() => {
    const items = data?.items || {};
    const isYours = (row) => isMine(me, row.by) || isMine(me, row.item?.assignedTo);
    if (!deployed) {
      const stages = shippingOf(config).stages;
      const order = stages.map((s) => ({ key: s.id, label: s.label, color: lookOf(s).color }));
      const rows = (data?.events || []).map((e) => ({
        key: `${e.id}|${e.stage}|${e.at}|${e.repo}|${e.branch}`,
        id: e.id,
        item: items[e.id],
        at: e.at,
        time: clock(e.at),
        stage: stageById(config, e.stage),
        stageId: e.stage,
        branch: e.branch,
        // A pull request straight into the branch says where from (develop); one that got there through later merges doesn't.
        from: e.via.kind === 'pr' && e.via.target?.toLowerCase() === e.branch?.toLowerCase() ? e.via.source : null,
        repo: e.repo,
        via: e.via,
        by: e.via.by || items[e.id]?.assignedTo || null,
        reached: new Set(data.reached?.[e.id] || []),
      }));
      const repos = [...new Set(rows.map((r) => r.repo))].sort();
      const kept = rows.filter((r) => (!repo || r.repo === repo) && (!mine || isYours(r)));
      const keys = stages.map((s) => ({ key: s.id, label: s.label, look: lookOf(s), count: kept.filter((r) => r.stageId === s.id).length }));
      const shown = kept.filter((r) => only === 'all' || r.stageId === only);
      const byDay = new Map();
      for (const r of shown) byDay.set(dayKey(r.at), [...(byDay.get(dayKey(r.at)) || []), r]);
      const groups = [...byDay.values()].map((rows) => ({ key: dayKey(rows[0].at), at: rows[0].at, rows }));
      return { groups, keys, order, repos, total: kept.length };
    }
    const releases = (data?.releases || []).filter((r) => !envLook(config, r.env).off);
    // Environments in the order pipelines run them (Dev, UAT, Prod), as releases list them.
    const envs = [];
    for (const r of releases) for (const e of [...(r.envs || []).map((x) => x.env), r.env]) if (!envs.includes(e) && !envLook(config, e).off) envs.push(e);
    const all = releases.map((r) => ({
      key: `${r.release.id}|${r.env}|${r.at}`,
      release: r.release,
      env: r.env,
      pipeline: r.pipeline,
      at: r.at,
      repo: r.repo,
      order: (r.envs || []).filter((x) => !envLook(config, x.env).off).map((x) => ({ key: x.env, label: envLook(config, x.env).label, color: lookOf(envLook(config, x.env)).color })),
      reached: new Set((r.envs || []).filter((x) => x.status === 'succeeded').map((x) => x.env)),
      rows: r.rows.map((x) => ({ key: `${r.release.id}|${r.env}|${x.id}`, id: x.id, item: items[x.id], via: x.via, repo: r.repo, by: x.via.by || items[x.id]?.assignedTo || null })),
    }));
    const repos = [...new Set(all.map((r) => r.repo))].sort();
    const kept = all
      .filter((g) => !repo || g.repo === repo)
      .map((g) => ({ ...g, rows: mine ? g.rows.filter(isYours) : g.rows }))
      .filter((g) => g.rows.length);
    const keys = envs.map((e) => ({ key: e, label: envLook(config, e).label, look: lookOf(envLook(config, e)), count: kept.filter((g) => g.env === e).reduce((n, g) => n + g.rows.length, 0) }));
    const groups = kept.filter((g) => only === 'all' || g.env === only).map((g) => ({ ...g, rows: g.rows.map((r) => ({ ...r, reached: g.reached })) }));
    return { groups, keys, order: null, repos, total: kept.reduce((n, g) => n + g.rows.length, 0) };
  }, [data, deployed, config, me, repo, mine, only]);

  const byRepo = useMemo(() => {
    const m = new Map();
    for (const g of groups) for (const r of g.rows) m.set(r.repo, (m.get(r.repo) || new Set()).add(r.id));
    return [...m].map(([name, ids]) => ({ name, n: ids.size })).sort((a, b) => b.n - a.n);
  }, [groups]);
  const max = Math.max(1, ...keys.map((k) => k.count));

  const copyNotes = async () => {
    const seen = new Set();
    const lines = [];
    for (const g of groups)
      for (const r of g.rows) {
        if (seen.has(r.id) || !r.item) continue;
        seen.add(r.id);
        lines.push(r.item);
      }
    if (!lines.length) return;
    const base = config?.org ? `https://dev.azure.com/${encodeURIComponent(config.org)}/${encodeURIComponent(config.project)}/_workitems/edit/` : null;
    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const text = lines.map((i) => `- ${i.title} (#${i.id})`).join('\n');
    const html = `<meta charset="utf-8"><ul>${lines.map((i) => `<li>${esc(i.title)} (${base ? `<a href="${base}${i.id}">#${i.id}</a>` : `#${i.id}`})</li>`).join('')}</ul>`;
    await copyText(text, html);
    toast.success(`Copied ${lines.length} item${lines.length === 1 ? '' : 's'}`);
  };

  const filters = (
    <div className="flex flex-wrap items-center gap-1.5">
      <Picker
        value={repo || ''}
        variant="inline"
        width={300}
        groups={[{ heading: 'Repositories', items: [{ value: '', label: 'All repositories' }, ...repos.map((r) => ({ value: r, label: r }))] }]}
        onSelect={(v) => setRepo(v || null)}
        trigger={
          <span className="inline-flex items-center gap-1.5 text-[12.5px]">
            <FolderGit2 size={13} className="text-ink-3" /> {repo || 'All repositories'}
          </span>
        }
        triggerClassName="h-7"
      />
      <Picker
        value={String(days)}
        variant="inline"
        width={200}
        groups={[{ heading: 'Show', items: DAY_OPTIONS.map((d) => ({ value: String(d), label: `Last ${d} days` })) }]}
        onSelect={(v) => setDays(Number(v))}
        trigger={<span className="text-[12.5px]">Last {days} days</span>}
        triggerClassName="h-7"
      />
      <Chip on={mine} onClick={() => setMine(!mine)}>
        Your work
      </Chip>
    </div>
  );

  let body;
  if (!can.known) body = null;
  else if (!can.code) body = <ScopeNote scope="code" className="mt-6" />;
  else if (!deployed && !tracks)
    body = (
      <div className="mt-6 rounded-2xl border border-dashed border-line-strong px-5 py-8 text-center text-[13px] text-ink-3">
        <p>No branches tracked yet.</p>
        <Button size="sm" className="mt-3" onClick={onSetup}>
          <Settings size={13} /> Set up Shipping
        </Button>
      </div>
    );
  else if (noScope) body = <ScopeNote scope="release" className="mt-6" />;
  // Loading, or still showing the last answer while a new one loads (it may be the other mode's, or come up empty).
  else if ((!data || (q.isPlaceholderData && !groups.length)) && (q.isLoading || q.isFetching))
    body = (
      <div className="mt-6 space-y-3">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-9 w-full rounded-lg" />
        ))}
      </div>
    );
  else if (!data && q.error) body = <Empty title="Couldn't load what shipped">{q.error.message}</Empty>;
  else if (!groups.length)
    body = <div className="mt-6 rounded-2xl border border-dashed border-line-strong px-5 py-8 text-center text-[13px] text-ink-3">{repo || mine || only !== 'all' ? 'Nothing matches.' : `Nothing in the last ${days} days.`}</div>;
  else
    body = groups.map((g) => (
      <section key={g.key} className={cx('mt-5 transition-opacity', q.isPlaceholderData && 'opacity-60')}>
        <h2 className="sticky top-0 z-10 -mx-2 flex items-baseline gap-2 bg-bg/90 px-2 py-1.5 backdrop-blur">
          {deployed ? (
            <>
              <a href={g.release.url} target="_blank" rel="noopener noreferrer" className="font-display text-[17px] font-medium text-ink hover:underline">
                {g.release.name}
              </a>
              {(() => {
                const look = envLook(config, g.env);
                const { Icon, color, soft } = lookOf(look);
                return (
                  <span className="inline-flex h-5 items-center gap-1 self-center rounded-full px-2 text-[11px] font-medium" style={{ color, background: soft }}>
                    <Icon size={11} /> {look.label}
                  </span>
                );
              })()}
              <Truncate className="min-w-0 text-[12px] text-ink-3">
                {g.pipeline} · {dayLabel(g.at)} {clock(g.at)}
              </Truncate>
            </>
          ) : (
            <>
              <span className="font-display text-[17px] font-medium text-ink">{dayLabel(g.at)}</span>
              {!/\d/.test(dayLabel(g.at)) && <span className="text-[12px] text-ink-3">{new Date(g.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>}
            </>
          )}
          <span className="ml-auto font-mono text-[11px] text-ink-3">{g.rows.length}</span>
        </h2>
        <ul className="shadow-card mt-1 divide-y divide-line rounded-2xl border border-line bg-raised px-3">
          {g.rows.map((r) => (
            <Row key={r.key} row={r} showStage={!deployed && only === 'all'} order={deployed ? g.order : order} />
          ))}
        </ul>
      </section>
    ));

  return (
    <div className="mx-auto flex w-full max-w-[1240px] flex-wrap items-start gap-6 px-6 pt-6 pb-16">
      <div className="min-w-0 flex-[999_1_620px]">
        <header className="flex flex-wrap items-end gap-3">
          <div className="min-w-0">
            <h1 className="font-display text-[28px] leading-tight font-medium text-ink">Shipped</h1>
            <div className="text-[12.5px] text-ink-3">{deployed ? 'Deployed by release pipelines, newest first' : 'Merged into tracked branches, newest first'}</div>
          </div>
          <span className="flex-1" />
          {filters}
          <IconButton label="Refresh" onClick={() => qc.invalidateQueries({ queryKey: ['shipped'] })}>
            <RefreshCw size={15} className={cx(q.isFetching && 'animate-spin')} />
          </IconButton>
        </header>

        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          <div role="radiogroup" aria-label="What counts as shipped" className="inline-flex rounded-lg border border-line bg-sunken p-0.5">
            {[
              ['merged', 'Merged', GitBranch],
              ['deployed', 'Deployed', Rocket],
            ].map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={mode === id}
                onClick={() => setMode(id)}
                className={cx('inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-[12.5px] font-medium transition-colors', mode === id ? 'bg-raised text-ink shadow-sm' : 'text-ink-3 hover:text-ink')}
              >
                <Icon size={13} /> {label}
              </button>
            ))}
          </div>
          {keys.length > 0 && <span className="h-5 w-px bg-line-strong" />}
          {keys.length > 0 && (
            <Chip on={only === 'all'} count={data ? total : null} onClick={() => setOnly('all')}>
              All
            </Chip>
          )}
          {keys.map((k) => (
            <Chip key={k.key} on={only === k.key} count={data ? k.count : null} onClick={() => setOnly(only === k.key ? 'all' : k.key)}>
              <k.look.Icon size={12} style={only === k.key ? undefined : { color: k.look.color }} /> {k.label}
            </Chip>
          ))}
        </div>

        {body}
      </div>

      {groups.length > 0 && (
        <aside className="flex max-w-[340px] min-w-[260px] flex-[1_1_280px] flex-col gap-4 lg:sticky lg:top-6 lg:mt-[104px]">
          <div className="shadow-card rounded-xl border border-line bg-raised p-4">
            <h2 className="mb-3 text-[10.5px] font-semibold tracking-[0.1em] text-ink-3 uppercase">Last {days} days</h2>
            <div className="space-y-3">
              {keys.map((k) => (
                <div key={k.key}>
                  <div className="flex items-baseline gap-2">
                    <k.look.Icon size={13} className="shrink-0 self-center" style={{ color: k.look.color }} />
                    <span className="flex-1 text-[12.5px] font-medium text-ink-2">{k.label}</span>
                    <span className="font-mono text-[12px] text-ink">{k.count}</span>
                  </div>
                  <div className="mt-1.5 h-1.5 rounded-full bg-sunken">
                    <div className="h-1.5 rounded-full" style={{ width: `${Math.round((k.count / max) * 100)}%`, background: k.look.color }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
          {byRepo.length > 1 && (
            <div className="shadow-card rounded-xl border border-line bg-raised p-4">
              <h2 className="mb-2 text-[10.5px] font-semibold tracking-[0.1em] text-ink-3 uppercase">By repository</h2>
              {byRepo.map((p) => (
                <button key={p.name} type="button" onClick={() => setRepo(repo === p.name ? null : p.name)} className="flex w-full items-baseline gap-2 rounded py-1 text-left hover:text-ink">
                  <FolderGit2 size={13} className="shrink-0 self-center text-ink-3" />
                  <Truncate className={cx('flex-1 text-[12.5px]', repo === p.name ? 'font-medium text-ink' : 'text-ink-2')}>{p.name}</Truncate>
                  <span className="font-mono text-[12px] text-ink">{p.n}</span>
                </button>
              ))}
            </div>
          )}
          <Tip content="The list as filtered, one line per item">
            <Button className="self-start" onClick={copyNotes}>
              <Copy size={14} /> Copy as release notes
            </Button>
          </Tip>
        </aside>
      )}
    </div>
  );
}
