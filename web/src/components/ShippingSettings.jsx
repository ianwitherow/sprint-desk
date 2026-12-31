import { useEffect, useMemo, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Command } from 'cmdk';
import { ArrowDown, ArrowUp, ArrowUpRight, Check, ChevronDown, CircleSlash, FolderGit2, Folders, GitBranch, GripVertical, Hash, Plus, Rocket, Search, Workflow, X } from 'lucide-react';
import { toast } from 'sonner';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, useCan, useSaveConfig } from '../lib/api.js';
import { STAGE_COLORS, STAGE_ICONS, branchMatches, envLook, lookOf, shippingOf } from '../lib/stages.js';
import { cx } from '../lib/util.js';
import { Button, IconButton, Tip, Truncate } from './ui.jsx';
import { Picker } from './Picker.jsx';
import { ScopeNote } from './ScopeNote.jsx';
import { byName } from './BranchSettings.jsx';

// Settings > Shipping: the path to production, the steps work goes through (develop, then production, say), each the
// branches it's merged into, in every repository or in one (a repository's own replace the rest there), and where
// pipelines deploy it: whole environments, or single pipelines. Then test environments, off the path: cards show an
// item on one while its work is what's deployed there. Kept as `stages` and `tests`. Branches need only the Code (Read)
// scope; pipelines, the Release or Build one.

const MIN = 60000;

// How a branch is tracked when picked, by its name: the label, look and place (rank) it starts with.
const LOOKS = [
  { test: /^\*_base$/i, label: 'Feature base', color: 'purple', icon: 'Layers', rank: 1, showBranch: true },
  { test: /^(develop|development|dev)$/i, label: 'Develop', color: 'blue', icon: 'GitBranch', rank: 2 },
  { test: /^(staging|stage)$/i, label: 'Staging', color: 'teal', icon: 'FlaskConical', rank: 3 },
  { test: /^(qa|test|testing)$/i, label: 'QA', color: 'teal', icon: 'FlaskConical', rank: 3 },
  { test: /^uat$/i, label: 'UAT', color: 'amber', icon: 'Target', rank: 4 },
  { test: /^releases?\/\*$/i, label: 'Release candidate', color: 'amber', icon: 'Flag', rank: 5, showBranch: true },
  { test: /^hotfix(es)?\/\*$/i, label: 'Hotfix', color: 'red', icon: 'Zap', rank: 5, showBranch: true },
  { test: /^(main|master|production|prod)$/i, label: 'Production', color: 'green', icon: 'Rocket', rank: 6 },
];
// Names worth suggesting when a repository has branches they match.
const COMMON = ['develop', 'main', 'master', 'staging', 'release/*', 'hotfix/*', '*_Base', 'production', 'prod', 'uat', 'qa'];
const rankOf = (label) => LOOKS.find((l) => l.label.toLowerCase() === label.toLowerCase())?.rank ?? 1.5;
const lower = (s) => String(s || '').toLowerCase();
const inScope = (b, repo) => (repo ? lower(b.repo) === lower(repo) : !b.repo);
const parse = (text) => [...new Set(text.split(',').map((p) => p.trim().replace(/^refs\/heads\//, '')).filter(Boolean))];

function lookFor(pattern, stages) {
  const l = LOOKS.find((x) => x.test.test(pattern));
  if (l) return { label: l.label, color: l.color, icon: l.icon, showBranch: !!l.showBranch };
  const used = new Set(stages.map((s) => s.color));
  const label = pattern.replace(/\*/g, ' ').replace(/[/_-]+/g, ' ').trim().replace(/\s+/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) || 'Branch';
  return { label, color: STAGE_COLORS.find((c) => !used.has(c)) || 'grey', icon: 'GitBranch', showBranch: pattern.includes('*') };
}

function uniqueId(label, stages) {
  const base = lower(label).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'stage';
  let id = base;
  for (let n = 2; stages.some((s) => s.id === id); n++) id = `${base}-${n}`;
  return id;
}

/** Tracks a branch (or pattern) in a repo, or in every one: into the stage of the same name if there is one, else a new stage in its usual place. */
function track(sh, pattern, repo) {
  const look = lookFor(pattern, sh.stages);
  const entry = { pattern, repo: repo || null };
  const repos = repo && !sh.repos.some((r) => lower(r) === lower(repo)) ? [...sh.repos, repo] : sh.repos;
  const same = sh.stages.find((s) => lower(s.label) === lower(look.label));
  if (same) {
    // Picked in a repo that had it off ("Don't track here"), it's back on with this branch.
    const branches = same.branches.filter((b) => !(repo && inScope(b, repo) && !b.pattern));
    if (branches.some((b) => inScope(b, repo) && lower(b.pattern) === lower(pattern))) return { sh: { ...sh, repos }, id: same.id };
    return { sh: { ...sh, repos, stages: sh.stages.map((s) => (s === same ? { ...s, branches: [...branches, entry] } : s)) }, id: same.id };
  }
  const stage = { id: uniqueId(look.label, allPlaces(sh)), ...look, url: '', branches: [entry], environments: [], pipelines: [] };
  const r = rankOf(look.label);
  const at = sh.stages.findIndex((s) => rankOf(s.label) > r);
  const stages = at < 0 ? [...sh.stages, stage] : [...sh.stages.slice(0, at), stage, ...sh.stages.slice(at)];
  return { sh: { ...sh, repos, stages }, id: stage.id, created: true };
}

/** A stage's branches in one scope, replaced (none: they go; a stage left with none at all goes too). */
const setPatterns = (sh, id, repo, patterns) => ({
  ...sh,
  stages: sh.stages
    .map((s) => {
      if (s.id !== id) return s;
      const branches = [...s.branches.filter((b) => !inScope(b, repo)), ...patterns.map((pattern) => ({ pattern, repo: repo || null }))];
      // "Not tracked" in a repository means nothing once no branch is tracked for every repository.
      return { ...s, branches: branches.some((b) => !b.repo && b.pattern) ? branches : branches.filter((b) => b.pattern) };
    })
    .filter((s) => !emptyPlace(s)),
});

/** A stage's branches by where they apply: every repository first (every other one, once some have their own), then each repository's. */
function linesOf(stage) {
  const by = new Map();
  for (const b of stage.branches) {
    const k = lower(b.repo || '');
    if (!by.has(k)) by.set(k, { repo: b.repo || null, patterns: [] });
    if (b.pattern) by.get(k).patterns.push(b.pattern);
  }
  const lines = [...by.values()].sort((a, b) => (a.repo ? 1 : 0) - (b.repo ? 1 : 0) || lower(a.repo).localeCompare(lower(b.repo)));
  const others = lines.some((l) => l.repo);
  return lines.map((l) => ({ ...l, off: !!l.repo && !l.patterns.length, others }));
}
const scopeName = (line) => line.repo || (line.others ? 'Other repositories' : 'All repositories');

// Steps and test environments are places a deployment counts: an environment (every pipeline in it), or one pipeline
// in one ({ pipeline, env }). One place each; a pipeline picked by name counts there, not where its environment is.
const allPlaces = (sh) => [...sh.stages, ...(sh.tests || [])];
const emptyPlace = (x) => !(x.branches || []).length && !(x.environments || []).length && !(x.pipelines || []).length;
const hasEnv = (x, env) => (x.environments || []).some((e) => lower(e) === lower(env));
const hasPipe = (x, p) => (x.pipelines || []).some((q) => lower(q.pipeline) === lower(p.pipeline) && lower(q.env) === lower(p.env));
const isPick = (x, pick) => (pick.pipeline ? hasPipe(x, pick) : hasEnv(x, pick.env));
/** The step or test environment a pick is in, if any. */
const placeOfPick = (sh, pick) => allPlaces(sh).find((x) => isPick(x, pick));
const withoutPick = (x, pick) => ({
  ...x,
  environments: pick.pipeline ? x.environments || [] : (x.environments || []).filter((e) => lower(e) !== lower(pick.env)),
  pipelines: pick.pipeline ? (x.pipelines || []).filter((q) => !(lower(q.pipeline) === lower(pick.pipeline) && lower(q.env) === lower(pick.env))) : x.pipelines || [],
});
const withPick = (x, pick) => (pick.pipeline ? { ...x, pipelines: [...(x.pipelines || []), { pipeline: pick.pipeline, env: pick.env }] } : { ...x, environments: [...(x.environments || []), pick.env] });
/** Places with nothing left in them go. */
const prune = (sh) => ({ ...sh, stages: sh.stages.filter((x) => !emptyPlace(x)), tests: (sh.tests || []).filter((x) => !emptyPlace(x)) });
/** Puts a pick in a place (`id`), out of wherever it was; null `id` takes it out. */
const placePick = (sh, id, pick) => {
  const f = (x) => (x.id === id ? withPick(withoutPick(x, pick), pick) : withoutPick(x, pick));
  return prune({ ...sh, stages: sh.stages.map(f), tests: (sh.tests || []).map(f) });
};
/** A new step (at the end of the path) or test environment with a pick in it, named for it until renamed. */
const newPlace = (sh, kind, pick) => {
  const look = envLook(null, pick.env);
  const label = kind === 'tests' && !/test|qa|uat/i.test(pick.env) ? 'Test' : pick.env;
  const base = { id: uniqueId(label, allPlaces(sh)), label, color: kind === 'tests' ? 'teal' : look.color, icon: kind === 'tests' ? 'FlaskConical' : look.icon, url: '', environments: [], pipelines: [] };
  const x = withPick(kind === 'tests' ? base : { ...base, showBranch: false, branches: [] }, pick);
  const out = placePick(sh, null, pick);
  return { sh: kind === 'tests' ? { ...out, tests: [...(out.tests || []), x] } : { ...out, stages: [...out.stages, x] }, id: x.id };
};

/** The project's environments and the pipelines in each (with the draft's moves), for the steps and the list. */
function usePipelineEnvs(sh, enabled) {
  const q = useQuery({ queryKey: ['pipeline-envs'], queryFn: () => api('/api/shipping/environments'), staleTime: 10 * MIN, enabled, retry: (n, e) => e?.code !== 'release_scope' && n < 1 });
  // The server's lists have the saved moves; these put each pipeline where the draft's moves say.
  const found = useMemo(() => {
    const envs = q.data?.environments || [];
    const moved = new Map((sh.moves || []).map((m) => [lower(`${m.pipeline}|${m.from}`), m.to]));
    const placed = new Map(envs.map((e) => [e.name, []]));
    for (const e of envs)
      for (const p of e.list || []) {
        const home = p.from || e.name;
        const to = moved.get(lower(`${p.name}|${home}`)) || home;
        // One there of its own and moved there too is listed once, with the move (to undo).
        const list = placed.get(to) || [];
        const entry = { ...p, from: to !== home ? home : undefined };
        const i = list.findIndex((x) => x.name === p.name && !!x.yaml === !!p.yaml);
        if (i < 0) placed.set(to, [...list, entry]);
        else if (entry.from && !list[i].from) placed.set(to, list.map((x, j) => (j === i ? entry : x)));
      }
    return [...placed].map(([name, list]) => ({ ...(envs.find((e) => e.name === name) || { name, branches: [] }), list: list.sort((x, y) => x.name.localeCompare(y.name)), pipelines: list.length }));
  }, [q.data, sh.moves]);
  return { q, found };
}

/** Edits are a draft until Save in the Settings footer; `onDirty` tells the dialog how to save or discard them. */
export function ShippingSettings({ config, onDirty, onTab }) {
  const { code, known, deploys } = useCan();
  const qc = useQueryClient();
  const save = useSaveConfig();
  const [saved, setSaved] = useState(() => shippingOf(config));
  const [sh, setSh] = useState(saved);
  const dirty = JSON.stringify(sh) !== JSON.stringify(saved);
  const latest = useRef(sh);
  latest.current = sh;
  useEffect(() => {
    onDirty?.(
      dirty
        ? {
            save: async () => {
              const res = await save.mutateAsync({ shipping: latest.current });
              const next = res?.shipping || latest.current;
              setSaved(next);
              setSh(next);
              qc.invalidateQueries({ queryKey: ['stages'] });
              toast.success('Shipping saved');
            },
            discard: () => setSh(saved),
          }
        : null,
    );
  }, [dirty, sh, saved]);
  useEffect(() => () => onDirty?.(null), []);

  const names = useQuery({ queryKey: ['branch-names'], queryFn: () => api('/api/branch-names'), staleTime: 10 * MIN, enabled: code });
  const repoList = useQuery({ queryKey: ['repos'], queryFn: () => api('/api/repos'), staleTime: 10 * MIN, enabled: code });
  const idx = useMemo(() => {
    const byRepo = new Map();
    const defaults = new Map();
    for (const n of names.data || []) {
      for (const r of n.repos) byRepo.set(lower(r), [...(byRepo.get(lower(r)) || []), n.name]);
      for (const r of n.defaultIn || []) defaults.set(lower(r), n.name);
    }
    return { all: names.data || [], byRepo, defaults };
  }, [names.data]);
  const branchesIn = (repo) => (repo ? idx.byRepo.get(lower(repo)) || [] : idx.all.map((n) => n.name));
  const allRepos = (repoList.data || []).map((r) => r.name).sort((a, b) => a.localeCompare(b));
  // Your repositories (My team): listed first, and what branch names come from.
  const yours = new Set((config.favoriteRepos || []).map(lower));
  const repoCount = yours.size || allRepos.length || idx.byRepo.size;

  const { q: envQ, found: envs } = usePipelineEnvs(sh, code && deploys);
  const noPipelines = !deploys || envQ.error?.code === 'release_scope';

  const [open, setOpen] = useState(null); // the open editor: `${place id}|look`, or `${stage id}|${repo or ''}` for a line
  const [drag, setDrag] = useState(null);

  if (!known) return null;
  if (!code) return <ScopeNote scope="code" />;

  const update = (fn) => setSh((cur) => fn(cur));
  const setStage = (id, patch) => update((cur) => ({ ...cur, stages: cur.stages.map((s) => (s.id === id ? { ...s, ...patch } : s)), tests: (cur.tests || []).map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
  const pick = (id, p) => update((cur) => placePick(cur, id, p));
  const addPlace = (kind, p) => {
    const r = newPlace(latest.current, kind, p);
    setSh(r.sh);
    setOpen(`${r.id}|look`);
  };
  /** Where a pick is now, said in a picker: "In Prod". */
  const pickedIn = (p) => {
    const x = placeOfPick(sh, p);
    return x ? `In ${x.label}` : null;
  };
  const move = (id, to) =>
    update((cur) => {
      const from = cur.stages.findIndex((s) => s.id === id);
      if (from < 0 || to < 0 || to >= cur.stages.length) return cur;
      const stages = [...cur.stages];
      stages.splice(to, 0, stages.splice(from, 1)[0]);
      return { ...cur, stages };
    });
  const addStage = (pattern, repo) => {
    const r = track(latest.current, pattern, repo);
    setSh(r.sh);
    // A name of its own gets its label and look set right away.
    if (r.created && !LOOKS.some((l) => l.test.test(pattern))) setOpen(`${r.id}|look`);
  };
  const scopeKey = (repo) => lower(repo || '');
  const lineOpen = (stage, repo) => open === `${stage.id}|${scopeKey(repo)}`;
  /** Whether a stage counts a branch in a repository (its own branches there, else every repository's), or in every one. */
  const tracksIn = (s, p, repo) => {
    const own = repo ? s.branches.filter((b) => inScope(b, repo)) : [];
    return (own.length ? own : s.branches.filter((b) => !b.repo)).some((b) => lower(b.pattern) === lower(p));
  };
  /** The stage (other than `except`) that counts a branch in a scope, if any. */
  const stageTracking = (p, repo, except) => sh.stages.find((s) => s.id !== except && tracksIn(s, p, repo));

  /** What a line says about its branches: which ones match, or where they are. */
  const metaOf = (line, stage) => {
    if (line.off || names.isLoading) return '';
    const hits = [...new Set(line.patterns.flatMap((p) => branchesIn(line.repo).filter((n) => branchMatches(p, n))))];
    if (line.patterns.some((p) => p.includes('*'))) return hits.length ? `Matches ${hits.length}: ${hits.slice(0, 2).join(', ')}${hits.length > 2 ? `, +${hits.length - 2}` : ''}` : line.repo ? 'No match here yet' : 'No match yet';
    if (line.repo) return !hits.length ? 'Not in this repository yet' : line.patterns.some((p) => lower(p) === lower(idx.defaults.get(lower(line.repo)))) ? 'Default branch' : '';
    const own = new Set(linesOf(stage).filter((l) => l.repo).map((l) => lower(l.repo)));
    const inRepos = new Set(idx.all.filter((n) => line.patterns.some((p) => branchMatches(p, n.name))).flatMap((n) => n.repos.map(lower)).filter((r) => !own.has(r)));
    const n = inRepos.size;
    if (!n) return yours.size ? `Not in your ${line.others ? 'other ' : ''}repositories yet` : 'Not in any repository yet';
    return line.others ? `In ${n} repositor${n === 1 ? 'y' : 'ies'}` : `In ${n} of ${repoCount} repositor${repoCount === 1 ? 'y' : 'ies'}`;
  };

  /** Common names the repositories have and no stage tracks yet, to add as a stage in a click. */
  const suggested = COMMON.filter((p) => !sh.stages.some((s) => s.branches.some((b) => lower(b.pattern) === lower(p))))
    .map((p) => ({ p, hits: branchesIn(null).filter((n) => branchMatches(p, n)).length }))
    .filter((s) => s.hits)
    .slice(0, 3);

  const dropLineOf = (id) => (drag?.over === id && drag.id !== id ? (drag.after ? 'after' : 'before') : null);
  const dragSource = (id) => ({
    draggable: true,
    onDragStart: (e) => {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', id);
      setDrag({ id });
    },
    onDragEnd: () => setDrag(null),
  });
  const dropTarget = (id) => ({
    onDragOver: (e) => {
      if (!drag) return;
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      const after = e.clientY > r.top + r.height / 2;
      if (drag.over !== id || drag.after !== after) setDrag({ ...drag, over: id, after });
    },
    onDrop: (e) => {
      e.preventDefault();
      if (drag && drag.id !== id) {
        const rest = sh.stages.filter((s) => s.id !== drag.id);
        const at = rest.findIndex((s) => s.id === id) + (drag.after ? 1 : 0);
        move(drag.id, at);
      }
      setDrag(null);
    },
  });

  const repoItem = (r) => ({ value: r, label: r, hint: idx.defaults.get(lower(r)) ? `Default branch ${idx.defaults.get(lower(r))}` : null });
  const repoGroups = yours.size
    ? [
        { heading: 'Your repositories', items: allRepos.filter((r) => yours.has(lower(r))).map(repoItem) },
        { heading: 'Other repositories', items: allRepos.filter((r) => !yours.has(lower(r))).map(repoItem) },
      ]
    : [{ heading: 'Repositories', items: allRepos.map(repoItem) }];

  /** A step on the path (`kind` stages) or a test environment (tests): its look, its branches, its pipelines. */
  const placeBlock = (stage, i, kind = 'stages') => {
    const test = kind === 'tests';
    const { Icon, color, soft } = lookOf(stage);
    const lookKey = `${stage.id}|look`;
    const editing = open === lookKey;
    const lines = test ? [] : linesOf(stage);
    const dropLine = test ? null : dropLineOf(stage.id);
    const position = sh.stages.findIndex((s) => s.id === stage.id);
    // Environments that deploy one of its branches lately, on no step yet: likely its own.
    const patterns = lines.flatMap((l) => l.patterns);
    const suggestedEnvs = test
      ? []
      : envs.filter((e) => e.branches?.[0] && patterns.some((p) => branchMatches(p, e.branches[0].name)) && !placeOfPick(sh, { env: e.name })).slice(0, 2);
    const firstHit = lines.flatMap((l) => l.patterns.flatMap((p) => branchesIn(l.repo).filter((n) => branchMatches(p, n))))[0];
    const dupe = !test && sh.stages.find((s) => s.id !== stage.id && lower(s.label).trim() === lower(stage.label).trim() && stage.label.trim());
    return (
      <div
        key={stage.id}
        {...(test ? {} : dropTarget(stage.id))}
        className={cx(
          'relative pb-2',
          i > 0 && 'border-t border-line',
          dropLine === 'before' && 'before:absolute before:inset-x-2 before:-top-px before:h-0.5 before:rounded-full before:bg-accent',
          dropLine === 'after' && 'after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full after:bg-accent',
        )}
      >
        <div {...(editing || test ? {} : dragSource(stage.id))} className="group/stage flex h-11 items-center gap-2.5 pr-2 pl-2">
          <GripVertical size={14} className={cx('shrink-0 text-ink-3', editing || test ? 'opacity-0' : 'cursor-grab opacity-50 group-hover/stage:opacity-100')} aria-hidden="true" />
          <button type="button" onClick={() => setOpen(editing ? null : lookKey)} aria-expanded={editing} aria-label={`Edit ${stage.label}`} className="flex h-full min-w-0 flex-1 items-center gap-2.5 text-left">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-md" style={{ color, background: soft }}>
              <Icon size={13} />
            </span>
            <span className="flex min-w-0 flex-1 items-baseline gap-2.5">
              <Truncate className="min-w-0 text-[13.5px] font-medium text-ink">{stage.label || 'Label'}</Truncate>
              {stage.url && <Truncate className="min-w-0 shrink-[2] text-[12px] text-ink-3">{stage.url.replace(/^https?:\/\//, '')}</Truncate>}
            </span>
            <span className="flex size-7 shrink-0 items-center justify-center rounded-lg text-ink-3 group-hover/stage:text-ink">
              <ChevronDown size={15} className={cx('transition-transform', editing && 'rotate-180')} />
            </span>
          </button>
        </div>
        {editing && (
          <StageLookEditor
            stage={stage}
            test={test}
            dupe={dupe}
            example={firstHit || lines.find((l) => l.patterns.length)?.patterns[0] || 'branch'}
            position={position}
            count={sh.stages.length}
            onMove={(to) => move(stage.id, to)}
            onLook={(patch) => setStage(stage.id, patch)}
            onRemove={() => {
              update((cur) => ({ ...cur, stages: cur.stages.filter((s) => s.id !== stage.id), tests: (cur.tests || []).filter((t) => t.id !== stage.id) }));
              setOpen(null);
            }}
            onDone={() => setOpen(null)}
          />
        )}
        {lines.map((line) => (
          <LineRow
            key={scopeKey(line.repo)}
            line={line}
            fallback={!!line.repo && lines.some((l) => !l.repo && l.patterns.length)}
            meta={metaOf(line, stage)}
            open={lineOpen(stage, line.repo)}
            onOpenChange={(o) => setOpen(o ? `${stage.id}|${scopeKey(line.repo)}` : null)}
            matchesFor={(p) => branchesIn(line.repo).filter((n) => branchMatches(p, n))}
            onPatterns={(list) => update((cur) => setPatterns(cur, stage.id, line.repo, list))}
            onRemove={() => {
              update((cur) => setPatterns(cur, stage.id, line.repo, []));
              setOpen(null);
            }}
          />
        ))}
        {(stage.environments?.length > 0 || stage.pipelines?.length > 0) && <DeployLine place={stage} envs={envs} onRemove={(p) => pick(null, p)} />}
        <div className="flex h-8 items-center gap-1 pl-[58px]">
          {!test && (
          <TrackPicker
            label="Add a branch"
            idx={idx}
            loading={names.isLoading}
            repoGroups={repoGroups}
            trackedAs={(p, repo) => {
              if (tracksIn(stage, p, repo)) return 'Already here';
              const other = stageTracking(p, repo, stage.id);
              return other ? `Tracked as ${other.label}` : null;
            }}
            canSkip={(repo) => lines.some((l) => !l.repo && l.patterns.length) && !lines.some((l) => l.repo && lower(l.repo) === lower(repo))}
            onSkip={(repo) => update((cur) => setPatterns(cur, stage.id, repo, ['']))}
            onPick={(p, repo) => {
              const mine = lines.find((l) => scopeKey(l.repo) === scopeKey(repo))?.patterns || [];
              update((cur) => setPatterns({ ...cur, repos: repo && !cur.repos.some((r) => lower(r) === lower(repo)) ? [...cur.repos, repo] : cur.repos }, stage.id, repo, [...mine, p]));
            }}
          />
          )}
          {!noPipelines && <DeployPicker label="Add a pipeline" envs={envs} loading={envQ.isLoading} pickedIn={(p) => (isPick(stage, p) ? 'Already here' : pickedIn(p))} onPick={(p) => pick(stage.id, p)} />}
          {suggestedEnvs.map((e) => (
            <Tip key={e.name} content={`Deploys ${e.branches[0].name}`}>
              <button type="button" onClick={() => pick(stage.id, { env: e.name })} className={SUGGEST}>
                <Plus size={11} className="self-center" /> {e.name}
              </button>
            </Tip>
          ))}
        </div>
      </div>
    );
  };

  const found = COMMON.filter((p) => idx.all.some((n) => branchMatches(p, n.name)));
  const has = (n) => idx.all.some((x) => lower(x.name) === n);
  const devName = ['develop', 'development', 'dev'].find(has) || 'develop';
  const prodName = ['main', 'master', 'production', 'prod'].find(has) || 'main';
  const presets = [
    { label: `${devName}, then ${prodName}`, icon: GitBranch, patterns: [devName, prodName] },
    { label: 'Git flow', icon: Workflow, patterns: [devName, 'release/*', prodName] },
  ];

  return (
    <div className="space-y-5 text-[13px]">
      <p className="text-[12.5px] leading-relaxed text-ink-3">Each step is the branches work is merged into and the pipelines that deploy it. Items show the furthest step they've reached.</p>

      {!sh.stages.length && (
        <div className="flex flex-wrap items-center gap-4 rounded-xl border border-line bg-panel px-5 py-4">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-sunken text-ink-3">
            <Rocket size={19} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="font-medium text-ink">Nothing tracked yet</div>
            <div className="mt-0.5 text-[12px] text-ink-2">
              Start from a common setup, then change anything.
              {found.length > 0 && <> Found in your repositories: {found.slice(0, 4).join(', ')}.</>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {presets.map((p) => (
              <Button key={p.label} size="sm" onClick={() => setSh(p.patterns.reduce((acc, x) => track(acc, x, null).sh, latest.current))}>
                <p.icon size={13} /> {p.label}
              </Button>
            ))}
          </div>
        </div>
      )}

      <section className="space-y-2.5">
        {sh.stages.length > 0 && (
          <>
            <div className="flex items-baseline gap-2.5">
              <h3 className="text-[10.5px] font-semibold tracking-[0.1em] text-ink-3 uppercase">Path to production</h3>
              <span className="text-[12px] text-ink-3">First to last; drag to reorder.</span>
            </div>
            <div className="rounded-xl border border-line bg-raised">{sh.stages.map((st, i) => placeBlock(st, i))}</div>
          </>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <TrackPicker
            label="Add a step"
            outlined
            hints
            idx={idx}
            loading={names.isLoading}
            repoGroups={repoGroups}
            trackedAs={(p, repo) => {
              const s = stageTracking(p, repo);
              return s ? `Tracked as ${s.label}` : null;
            }}
            onPick={addStage}
          />
          {suggested.length > 0 && <span className="ml-1 text-[12px] text-ink-3">Suggested</span>}
          {suggested.map(({ p, hits }) => (
            <button
              key={p}
              type="button"
              onClick={() => addStage(p, null)}
              className="inline-flex h-[26px] items-baseline gap-1.5 rounded-full border border-dashed border-line-strong px-2.5 text-[12px] leading-[24px] text-ink-2 transition-colors hover:border-ink-3 hover:text-ink"
            >
              <code className="font-mono text-[11.5px]">{p}</code>
              {p.includes('*') && <span className="text-ink-3">{hits}</span>}
            </button>
          ))}
          {!noPipelines && <DeployPicker label="Add a step from a pipeline" envs={envs} loading={envQ.isLoading} pickedIn={pickedIn} onPick={(p) => addPlace('stages', p)} />}
        </div>
      </section>

      {!noPipelines && (
        <section className="space-y-2.5">
          <div className="flex items-baseline gap-2.5">
            <h3 className="text-[10.5px] font-semibold tracking-[0.1em] text-ink-3 uppercase">Test environments</h3>
            <span className="text-[12px] text-ink-3">Cards show these while an item's work is deployed there.</span>
          </div>
          {sh.tests?.length > 0 && <div className="rounded-xl border border-line bg-raised">{sh.tests.map((t, i) => placeBlock(t, i, 'tests'))}</div>}
          <DeployPicker label="Add a test environment" outlined envs={envs} loading={envQ.isLoading} pickedIn={pickedIn} onPick={(p) => addPlace('tests', p)} />
        </section>
      )}

      <Environments
        sh={sh}
        q={envQ}
        found={envs}
        noPipelines={noPipelines}
        onPick={pick}
        onNew={addPlace}
        onMoves={(moves) => update((cur) => ({ ...cur, moves }))}
        onTab={onTab}
      />
    </div>
  );
}

/**
 * Every environment the pipelines deploy to (classic stages, YAML environments, YAML pipelines named for one), for
 * finding which is which: the pipelines in each and the branch it usually takes, the step or test environment it's in
 * (or a place to put it), and pipelines moved to another one than they're named into.
 */
// Environments listed before "Show all".
const ENVS_SHOWN = 8;

function Environments({ sh, q, found, noPipelines, onPick, onNew, onMoves, onTab }) {
  const [open, setOpen] = useState(null);
  const [all, setAll] = useState(false);
  const [filter, setFilter] = useState('');
  const move = (p, from, to) => {
    const rest = (sh.moves || []).filter((m) => !(m.pipeline === p.name && m.from === from));
    onMoves(to === from ? rest : [...rest, { pipeline: p.name, from, to }]);
  };
  const names = found.map((e) => e.name);
  const typed = filter.trim().toLowerCase();
  const placeLabel = (name) => placeOfPick(sh, { env: name })?.label || '';
  const matching = typed ? names.filter((n) => n.toLowerCase().includes(typed) || placeLabel(n).toLowerCase().includes(typed)) : names;
  const shown = typed || all ? matching : matching.slice(0, ENVS_SHOWN);
  if (noPipelines)
    return (
      <section className="space-y-2.5">
        <h3 className="text-[10.5px] font-semibold tracking-[0.1em] text-ink-3 uppercase">Pipelines</h3>
        <ScopeNote scope="deploys" />
      </section>
    );
  if (!q.isLoading && !names.length) return null;
  // Where an environment can go: a step, a test environment, or a new one of either.
  const placeGroups = (name) => [
    { heading: 'Path to production', items: sh.stages.map((x) => ({ value: x.id, label: x.label, icon: <PlaceIcon place={x} /> })) },
    { heading: 'Test environments', items: (sh.tests || []).map((x) => ({ value: x.id, label: x.label, icon: <PlaceIcon place={x} /> })) },
    {
      heading: 'New',
      items: [
        { value: '__stages', label: 'New step', icon: <Plus size={13} className="text-ink-3" /> },
        { value: '__tests', label: 'New test environment', icon: <Plus size={13} className="text-ink-3" /> },
        ...(placeOfPick(sh, { env: name }) ? [{ value: '__out', label: 'Take it out', icon: <X size={13} className="text-ink-3" /> }] : []),
      ],
    },
  ];
  return (
    <section className="space-y-2.5">
      <div className="flex items-baseline gap-2.5">
        <h3 className="text-[10.5px] font-semibold tracking-[0.1em] text-ink-3 uppercase">Environments</h3>
        <span className="min-w-0 flex-1 truncate text-[12px] text-ink-3">
          {q.data?.yours ? `From the ${q.data.pipelines} pipeline${q.data.pipelines === 1 ? '' : 's'} that deploy your repositories` : 'From your pipelines'}
        </span>
        {names.length > ENVS_SHOWN && (
          <label className="flex h-7 w-[180px] shrink-0 items-center gap-1.5 self-center rounded-lg border border-line-strong bg-panel px-2 focus-within:border-accent-text">
            <Search size={13} className="shrink-0 text-ink-3" />
            <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" aria-label="Filter environments" className="min-w-0 flex-1 bg-transparent text-[12.5px] text-ink outline-none placeholder:text-ink-3" />
          </label>
        )}
      </div>
      {q.data && !q.data.yours && q.data.total > ENVS_SHOWN && onTab && (
        <div className="flex flex-wrap items-baseline gap-x-2 text-[12px] text-ink-3">
          {q.data.total} pipelines.
          <button type="button" onClick={() => onTab('team')} className="font-medium text-accent-text hover:underline">
            Pick your repositories
          </button>
          to list only theirs.
        </div>
      )}
      {q.data?.unread?.some((u) => u === 'Build' || u === 'Environment') && (
        <ScopeNote>{q.data.unread.includes('Build') ? 'YAML pipelines need the Build (Read) scope on your token.' : 'YAML environments need the Environment scope on your token.'}</ScopeNote>
      )}
      <div className="overflow-hidden rounded-xl border border-line bg-raised">
        {q.isLoading && <div className="px-3 py-3 text-[12.5px] text-ink-3">Loading pipelines...</div>}
        {typed && !matching.length && <div className="px-3 py-3 text-[12.5px] text-ink-3">No environment matches.</div>}
        {shown.map((name, i) => {
          const env = found.find((e) => e.name === name);
          const place = placeOfPick(sh, { env: name });
          const n = env?.pipelines || 0;
          const list = env?.list || [];
          const isOpen = open === name;
          return (
            <div key={name} className={cx(i > 0 && 'border-t border-line')}>
              <div className="flex h-[42px] items-center gap-2.5 pr-2 pl-3">
                <button type="button" onClick={() => setOpen(isOpen ? null : name)} aria-expanded={isOpen} aria-label={`Pipelines in ${name}`} className="flex h-full min-w-0 flex-1 items-center gap-2.5 text-left">
                  <span className="flex min-w-0 flex-1 items-baseline gap-2.5">
                    <span className="shrink-0 text-[13px] font-medium text-ink">{name}</span>
                    <Tip content={list.length ? <span className="whitespace-pre-line">{list.slice(0, 12).map((p) => (p.yaml ? `${p.name} (YAML)` : p.name)).join('\n') + (list.length > 12 ? `\n+${list.length - 12} more` : '')}</span> : null}>
                      <span className="shrink-0 text-[12px] text-ink-3">{n ? `${n} pipeline${n === 1 ? '' : 's'}` : 'Not in any pipeline now'}</span>
                    </Tip>
                    {env?.branches?.length > 0 && (
                      // What it deploys from lately (its usual branch, and how many others): which is which.
                      <Tip content={<span className="whitespace-pre-line">{`Deployed in the last 90 days:\n${env.branches.map((b) => `${b.name}: ${b.count}`).join('\n')}`}</span>}>
                        <span className="flex min-w-0 items-baseline gap-1 text-[12px] text-ink-3">
                          from <Truncate className="min-w-0 font-mono text-[11.5px] text-ink-2">{env.branches[0].name}</Truncate>
                          {env.branches.length > 1 && <span className="shrink-0">+{env.branches.length - 1}</span>}
                        </span>
                      </Tip>
                    )}
                  </span>
                </button>
                <Picker
                  value={place?.id || null}
                  variant="bare"
                  align="end"
                  width={280}
                  placeholder="Search steps..."
                  groups={placeGroups(name)}
                  onSelect={(v) => (v === '__stages' || v === '__tests' ? onNew(v.slice(2), { env: name }) : onPick(v === '__out' ? null : v, { env: name }))}
                  triggerClassName={cx('h-7 shrink-0 rounded-lg px-1.5 text-[12px] data-[state=open]:bg-hover', place ? 'hover:bg-hover' : 'text-ink-3 hover:bg-hover hover:text-ink')}
                  trigger={place ? <PlaceChip place={place} /> : 'Add to...'}
                />
                <button type="button" onClick={() => setOpen(isOpen ? null : name)} aria-label={isOpen ? 'Close' : `Pipelines in ${name}`} className="flex size-7 shrink-0 items-center justify-center rounded-lg text-ink-3 hover:text-ink">
                  <ChevronDown size={15} className={cx('transition-transform', isOpen && 'rotate-180')} />
                </button>
              </div>
              {isOpen && list.length > 0 && (
                // The pipelines that make up this environment, the stage when it's named otherwise, where one picked by
                // name counts, and a move to another environment.
                <ul className="max-h-[220px] min-w-0 overflow-y-auto overscroll-contain border-t border-line py-1.5 pr-2 pl-3 text-[12px]">
                  {list.map((p) => {
                    const own = placeOfPick(sh, { pipeline: p.name, env: name });
                    return (
                      <li key={`${p.yaml ? 'y' : 'r'}|${p.name}`} className="flex h-7 min-w-0 items-center gap-2">
                        <span className="flex min-w-0 flex-1 items-baseline gap-2">
                          <Truncate className="min-w-0 font-mono text-[11.5px] text-ink-2">{p.name}</Truncate>
                          {p.yaml && <span className="shrink-0 text-[10.5px] font-semibold tracking-wide text-ink-3">YAML</span>}
                          {p.stage && lower(p.stage) !== lower(name) && <span className="shrink-0 text-ink-3">stage {p.stage}</span>}
                          {own && <span className="shrink-0 text-ink-3">in {own.label}</span>}
                          {p.from ? (
                            <span className="shrink-0 text-ink-3">moved from {p.from}</span>
                          ) : (
                            !own && p.path && p.path !== '\\' && <Truncate className="min-w-0 shrink-[2] text-ink-3">{p.path.replace(/^\\/, '')}</Truncate>
                          )}
                        </span>
                        {p.from ? (
                          <button type="button" onClick={() => move(p, p.from, p.from)} className="shrink-0 rounded-md px-1.5 text-[12px] text-ink-3 hover:bg-hover hover:text-ink">
                            Move back
                          </button>
                        ) : (
                          <Picker
                            value={null}
                            variant="bare"
                            align="end"
                            width={300}
                            placeholder="Move to..."
                            onSelect={(to) => to && move(p, name, to)}
                            triggerClassName="shrink-0 rounded-md px-1.5 text-[12px] text-ink-3 hover:bg-hover hover:text-ink data-[state=open]:bg-hover"
                            trigger="Move"
                            groups={[{ heading: 'Count it in', items: names.filter((x) => x !== name).map((x) => ({ value: x, label: x, right: placeLabel(x) || undefined })) }]}
                          />
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
        {!typed && matching.length > ENVS_SHOWN && (
          <button type="button" onClick={() => setAll(!all)} className="flex h-9 w-full items-center gap-1.5 border-t border-line px-3 text-[12.5px] text-ink-2 hover:bg-hover hover:text-ink">
            <ChevronDown size={14} className={cx('transition-transform', all && 'rotate-180')} />
            {all ? 'Show fewer' : `Show all ${matching.length}`}
          </button>
        )}
      </div>
    </section>
  );
}

/** A step's or test environment's icon, small, in its color. */
function PlaceIcon({ place }) {
  const { Icon, color } = lookOf(place);
  return <Icon size={13} style={{ color }} className="shrink-0" />;
}

/** "Prod" as a pill in its look: where an environment is. */
function PlaceChip({ place }) {
  const { Icon, color, soft } = lookOf(place);
  return (
    <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] leading-[14px] font-medium" style={{ color, background: soft }}>
      <Icon size={11} className="shrink-0" />
      {place.label}
    </span>
  );
}

// A one-click suggestion: dashed, like the branch names offered under the path.
const SUGGEST = 'inline-flex h-[24px] items-baseline gap-1 rounded-full border border-dashed border-line-strong px-2 text-[12px] leading-[22px] text-ink-2 transition-colors hover:border-ink-3 hover:text-ink';

/**
 * A place's pipelines: whole environments (every pipeline in them, with how many and the branch they usually take)
 * and pipelines picked by name. Each comes out with its X.
 */
function DeployLine({ place, envs, onRemove }) {
  const chip = 'group/chip inline-flex min-w-0 shrink items-baseline gap-1 rounded bg-sunken py-px pr-0.5 pl-1.5 text-[11.5px] text-ink-2';
  const x = (pick, label) => (
    <button type="button" onClick={() => onRemove(pick)} aria-label={`Take out ${label}`} className="flex size-4 shrink-0 items-center justify-center self-center rounded text-ink-3 opacity-0 group-hover/chip:opacity-100 hover:text-ink focus-visible:opacity-100">
      <X size={11} />
    </button>
  );
  const branches = [...new Set((place.environments || []).map((n) => envs.find((e) => e.name === n)?.branches?.[0]?.name).filter(Boolean))];
  return (
    <div className="flex h-8 min-w-0 items-center gap-2 pr-2 pl-[66px]">
      <Rocket size={13} className="shrink-0 text-ink-3" />
      <span className="flex min-w-0 flex-1 items-baseline gap-2.5">
        <span className="w-[150px] shrink-0 text-[12.5px] text-ink-2">Pipelines</span>
        {(place.environments || []).map((name) => {
          const env = envs.find((e) => e.name === name);
          const list = env?.list || [];
          return (
            <Tip key={`e|${name}`} content={<span className="whitespace-pre-line">{list.length ? `Every pipeline in ${name}:\n${list.slice(0, 12).map((p) => (p.yaml ? `${p.name} (YAML)` : p.name)).join('\n')}${list.length > 12 ? `\n+${list.length - 12} more` : ''}` : `${name}: no pipeline deploys there now`}</span>}>
              <span className={chip}>
                <Truncate className="min-w-0">{name}</Truncate>
                <span className="shrink-0 text-ink-3">{list.length}</span>
                {x({ env: name }, name)}
              </span>
            </Tip>
          );
        })}
        {(place.pipelines || []).map((p) => (
          <Tip key={`p|${p.pipeline}|${p.env}`} content={`${p.pipeline}, in ${p.env}`}>
            <span className={chip}>
              <Truncate className="min-w-0 font-mono">{p.pipeline}</Truncate>
              {x(p, p.pipeline)}
            </span>
          </Tip>
        ))}
        {branches.length > 0 && (
          <span className="flex min-w-0 shrink-[2] items-baseline gap-1 text-[12px] text-ink-3">
            from <Truncate className="min-w-0 font-mono text-[11.5px]">{branches[0]}</Truncate>
            {branches.length > 1 && <span className="shrink-0">+{branches.length - 1}</span>}
          </span>
        )}
      </span>
    </div>
  );
}

/**
 * Picks where pipelines deploy: an environment (every pipeline in it, now and later) or one pipeline in one. `pickedIn(pick)`
 * says where one is already ("In Prod"); picking it moves it here.
 */
function DeployPicker({ label, outlined, envs, loading, pickedIn, onPick }) {
  const groups = [
    {
      heading: 'Environments',
      items: envs.map((e) => ({
        value: `e\u0000${e.name}`,
        label: e.name,
        hint: [`${e.pipelines} pipeline${e.pipelines === 1 ? '' : 's'}`, e.branches?.[0] && `from ${e.branches[0].name}`].filter(Boolean).join(' · '),
        right: pickedIn({ env: e.name }) || undefined,
        icon: <Folders size={13} className="shrink-0 text-ink-3" />,
      })),
    },
    {
      heading: 'Pipelines',
      items: envs
        .flatMap((e) =>
          (e.list || []).map((p) => ({
            value: `p\u0000${e.name}\u0000${p.name}`,
            label: p.name,
            keywords: [e.name],
            hint: [e.name, p.yaml && 'YAML', p.stage && lower(p.stage) !== lower(e.name) && `stage ${p.stage}`].filter(Boolean).join(' · '),
            right: pickedIn({ pipeline: p.name, env: e.name }) || undefined,
            icon: <Rocket size={13} className="shrink-0 text-ink-3" />,
          })),
        )
        .slice(0, 400),
    },
  ];
  return (
    <Picker
      value={null}
      variant="bare"
      width={380}
      placeholder={loading ? 'Loading pipelines...' : 'Environment or pipeline'}
      filter={byName}
      groups={groups}
      footer="An environment counts every pipeline in it, now and later."
      onSelect={(v) => {
        if (!v) return;
        const [kind, env, pipeline] = v.split('\u0000');
        onPick(kind === 'p' ? { pipeline, env } : { env });
      }}
      triggerClassName={
        outlined
          ? 'inline-flex h-7 items-center gap-1.5 rounded-lg border border-line-strong bg-raised px-2.5 text-[12px] font-medium text-ink hover:border-ink-3'
          : 'inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] text-ink-3 hover:bg-hover hover:text-ink'
      }
      chevron={false}
      // A block row, not inline: inline, it sits on the wrapper's text baseline, a pixel off the branch adder beside it.
      trigger={
        <span className="flex items-center gap-1.5">
          <Plus size={13} className="shrink-0" /> {label}
        </span>
      }
    />
  );
}

// The editors' layout: a label column, then the field, a row each.
const EDIT_GRID = 'grid grid-cols-[60px_minmax(0,1fr)] items-baseline gap-x-3 gap-y-3';
const EDIT_LABEL = 'text-[12px] font-medium text-ink-2';

/** Color and icon choices, for a stage or an environment: two rows of the editor's grid. */
function LookRows({ look, onLook }) {
  const { color, soft } = lookOf(look);
  return (
    <>
      <span className={cx(EDIT_LABEL, 'self-center')}>Color</span>
      <div className="flex flex-wrap items-center gap-2 self-center py-0.5">
        {STAGE_COLORS.map((c) => (
          <Tip key={c} content={c.replace(/^\w/, (x) => x.toUpperCase())} icon>
            <button
              type="button"
              aria-label={c}
              aria-pressed={look.color === c}
              onClick={() => onLook({ color: c })}
              className="size-[22px] rounded-full"
              style={{ background: `var(--stage-${c})`, boxShadow: look.color === c ? `0 0 0 2px var(--raised), 0 0 0 4px var(--stage-${c})` : 'none' }}
            />
          </Tip>
        ))}
      </div>
      <span className={cx(EDIT_LABEL, 'self-center')}>Icon</span>
      <div className="flex flex-wrap gap-1 self-center">
        {Object.entries(STAGE_ICONS).map(([name, I]) => (
          <button
            key={name}
            type="button"
            aria-label={name}
            aria-pressed={look.icon === name}
            onClick={() => onLook({ icon: name })}
            className={cx('flex h-7 w-[30px] items-center justify-center rounded-md border', look.icon !== name && 'border-line text-ink-2 hover:bg-hover hover:text-ink')}
            style={look.icon === name ? { borderColor: color, background: soft, color } : undefined}
          >
            <I size={14} />
          </button>
        ))}
      </div>
    </>
  );
}

const FIELD = 'h-8 w-full rounded-lg border border-line-strong bg-panel px-2.5 text-[13px] text-ink outline-none placeholder:text-ink-3 focus:border-accent-text';
const same = (a, b) => a.length === b.length && a.every((x, i) => lower(x) === lower(b[i]));
// The editors open under their row, inset to line up with the stage's name.
const INSET = 'mr-2 mb-2 ml-[58px] rounded-lg border border-line bg-panel p-3';

/**
 * Where a stage's branches apply (every repository, or one) and which they are. Opens in place to edit them.
 * `fallback`: a repository's line that the other repositories' branches take over from once it goes.
 */
function LineRow({ line, fallback, meta, open, onOpenChange, matchesFor, onPatterns, onRemove }) {
  const name = scopeName(line);
  const removeLabel = line.off ? 'Track here again' : fallback ? 'Same as other repositories' : line.repo ? 'Stop tracking here' : 'Stop tracking';
  return (
    <>
      <div className="group/line flex h-8 items-center gap-2 pr-2 pl-[66px]">
        <button type="button" onClick={() => onOpenChange(!open)} aria-expanded={open} aria-label={`Edit branches in ${name}`} className="flex h-full min-w-0 flex-1 items-center gap-2 text-left">
          {line.repo ? <FolderGit2 size={13} className="shrink-0 text-ink-3" /> : <Folders size={13} className="shrink-0 text-ink-3" />}
          <span className="flex min-w-0 flex-1 items-baseline gap-2.5">
            <Truncate className={cx('w-[150px] shrink-0 text-[12.5px]', line.off ? 'text-ink-3' : 'text-ink-2')}>{name}</Truncate>
            {line.off ? (
              <span className="text-[12px] text-ink-3">Not tracked</span>
            ) : (
              // Long branch names shrink and cut off rather than run into the end of the row.
              line.patterns.map((p) => (
                <Tip key={p} content={p.length > 24 ? p : null}>
                  <code className="min-w-[3.5rem] truncate rounded bg-sunken px-1.5 py-px font-mono text-[11.5px] text-ink-2">{p}</code>
                </Tip>
              ))
            )}
            <Truncate className="min-w-0 shrink-[2] text-[12px] text-ink-3">{meta}</Truncate>
          </span>
        </button>
        <IconButton label={removeLabel} className="size-6 opacity-0 group-hover/line:opacity-100 focus-visible:opacity-100" onClick={onRemove}>
          <X size={13} />
        </IconButton>
      </div>
      {open && <LineEditor line={line} removeLabel={removeLabel} matchesFor={matchesFor} onPatterns={onPatterns} onRemove={onRemove} onDone={() => onOpenChange(false)} />}
    </>
  );
}

/** A line's branches, applied as they're typed (an empty box keeps what was there). */
function LineEditor({ line, removeLabel, matchesFor, onPatterns, onRemove, onDone }) {
  const [text, setText] = useState(line.patterns.join(', '));
  const list = parse(text);
  const type = (value) => {
    setText(value);
    const next = parse(value);
    if (next.length && !same(next, line.patterns)) onPatterns(next);
  };
  const hits = [...new Set(list.flatMap(matchesFor))];
  return (
    <div className={INSET}>
      <div className={EDIT_GRID}>
        <span className={EDIT_LABEL}>Branch</span>
        <div className="min-w-0">
          <input
            autoFocus
            value={text}
            onChange={(e) => type(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && onDone()}
            placeholder={line.off ? 'Not tracked here' : 'develop'}
            spellCheck={false}
            aria-label="Branch name or pattern"
            className={cx(FIELD, 'font-mono')}
          />
          <div className="mt-1.5 flex min-w-0 items-baseline gap-3 text-[11.5px]">
            {list.length > 0 ? (
              <Tip content={hits.length > 1 ? <span className="whitespace-pre-line font-mono">{hits.slice(0, 30).join('\n')}</span> : null}>
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-medium text-ink-2">{hits.length ? `Matches ${hits.length}` : line.repo ? 'No match in this repository yet' : 'No match yet'}</span>
                  {hits.length > 0 && <span className="font-mono text-ink-2">: {hits.join(', ')}</span>}
                </span>
              </Tip>
            ) : (
              <span className="flex-1" />
            )}
            <span className="shrink-0 text-ink-3">* matches any text</span>
          </div>
        </div>
      </div>
      <div className="mt-3 flex items-center gap-1 border-t border-line pt-2.5">
        <button type="button" onClick={onRemove} className={cx('-ml-2 h-7 rounded-lg px-2 text-[12.5px] font-medium hover:bg-hover', line.off || removeLabel.startsWith('Same') ? 'text-accent-text' : 'text-danger')}>
          {removeLabel}
        </button>
        <span className="flex-1" />
        <Button size="sm" variant="primary" onClick={onDone}>
          <Check size={13} /> Done
        </Button>
      </div>
    </div>
  );
}

/** A step's (or a test environment's) name, link and look, which go everywhere it shows, and its place in the path. */
function StageLookEditor({ stage, test, dupe, example, position, count, onMove, onLook, onRemove, onDone }) {
  const { Icon, color, soft } = lookOf(stage);
  const enter = (e) => e.key === 'Enter' && onDone();
  const badUrl = stage.url && !/^https?:\/\/\S+$/i.test(stage.url.trim());
  return (
    <div className={INSET}>
      <div className={EDIT_GRID}>
        <span className={EDIT_LABEL}>Label</span>
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-2">
            <input autoFocus value={stage.label} onChange={(e) => onLook({ label: e.target.value.slice(0, 40) })} onKeyDown={enter} aria-label="Label" className={cx(FIELD, 'max-w-[240px]')} />
            {!test && (
              <label className="flex cursor-pointer items-baseline gap-2 text-[12px] text-ink-2">
                <input type="checkbox" checked={!!stage.showBranch} onChange={(e) => onLook({ showBranch: e.target.checked })} className="self-center accent-[var(--accent)]" />
                Show the branch on items
              </label>
            )}
          </div>
          {dupe && <div className="mt-1.5 text-[11.5px] text-warn">Saving combines it with the other {dupe.label} step.</div>}
        </div>
        <span className={EDIT_LABEL}>Link</span>
        <div className="min-w-0">
          <input value={stage.url || ''} onChange={(e) => onLook({ url: e.target.value.slice(0, 500) })} onKeyDown={enter} placeholder="https://" spellCheck={false} aria-label="Link" className={cx(FIELD, 'font-mono text-[12.5px]')} />
          {badUrl && <div className="mt-1.5 text-[11.5px] text-warn">Starts with https:// or http://</div>}
        </div>
        <LookRows look={stage} onLook={onLook} />
        <span className={cx(EDIT_LABEL, 'self-center')}>On items</span>
        <div className="flex min-w-0 self-center">
          <span className="inline-flex h-[22px] min-w-0 items-center gap-1 rounded-full px-2 text-[11.5px] font-medium" style={{ color, background: soft }}>
            <Icon size={11} className="shrink-0" />
            <Truncate className="min-w-0">
              {test ? `On ${stage.label || 'Label'}` : stage.label || 'Label'}
              {!test && stage.showBranch ? ` · ${example}` : ''}
            </Truncate>
            {stage.url && !badUrl && <ArrowUpRight size={11} className="shrink-0" />}
          </span>
        </div>
      </div>
      <div className="mt-3 flex items-center gap-1 border-t border-line pt-2.5">
        <button type="button" onClick={onRemove} className="-ml-2 h-7 rounded-lg px-2 text-[12.5px] font-medium text-danger hover:bg-hover">
          {test ? 'Remove test environment' : 'Remove step'}
        </button>
        <span className="flex-1" />
        {!test && (
          <>
            <IconButton label="Earlier step" className="size-7" disabled={position <= 0} onClick={() => onMove(position - 1)}>
              <ArrowUp size={14} />
            </IconButton>
            <IconButton label="Later step" className="size-7" disabled={position >= count - 1} onClick={() => onMove(position + 1)}>
              <ArrowDown size={14} />
            </IconButton>
          </>
        )}
        <Button size="sm" variant="primary" className="ml-1" onClick={onDone}>
          <Check size={13} /> Done
        </Button>
      </div>
    </div>
  );
}

/**
 * Picks a branch to track, in every repository or one (chosen at the top): its default branch, common names, every
 * branch, or a name typed in (with * for a family). `canSkip(repo)` offers "Not tracked in" that repository instead.
 * `hints`: names the stage a common branch would start (Develop for develop).
 */
function TrackPicker({ label, outlined, hints, idx, loading, repoGroups, trackedAs, canSkip, onSkip, onPick }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [repo, setRepo] = useState(null);
  const input = useRef(null);
  const names = repo ? idx.byRepo.get(lower(repo)) || [] : idx.all.map((n) => n.name);
  const count = (p) => names.filter((n) => branchMatches(p, n)).length;
  const defaults = repo ? [idx.defaults.get(lower(repo))].filter(Boolean) : [...new Set([...idx.defaults.values()])];
  const common = COMMON.filter((p) => !defaults.some((d) => lower(d) === lower(p)) && count(p));
  const listed = new Set([...defaults, ...common].map(lower));
  const rest = names.filter((n) => !listed.has(lower(n))).slice(0, 300);
  const typed = search.trim();
  const showTyped = typed && !names.some((n) => lower(n) === lower(typed)) && !COMMON.some((p) => lower(p) === lower(typed));
  const skip = repo && canSkip?.(repo);
  const close = () => (setOpen(false), setSearch(''), setRepo(null));
  const choose = (p) => (onPick(p, repo), close());
  const item = (p, what) => {
    const as = trackedAs(p, repo);
    // Adding a stage, what it'll be called.
    const hint = as || (hints && LOOKS.find((l) => l.test.test(p))?.label) || '';
    return (
      <Command.Item key={p} value={p} disabled={!!as} onSelect={() => choose(p)} className="flex h-[34px] items-center gap-2.5 rounded-lg px-2 text-[13px]">
        {p.includes('*') ? <Hash size={13} className="shrink-0 text-ink-3" /> : <GitBranch size={13} className="shrink-0 text-ink-3" />}
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          <Truncate as="code" className="min-w-0 font-mono text-[12px] text-ink">
            {p}
          </Truncate>
          {what && <span className="shrink-0 text-[11.5px] text-ink-3">{what}</span>}
        </span>
        {hint && <span className="shrink-0 text-[11.5px] text-ink-2">{hint}</span>}
      </Command.Item>
    );
  };
  return (
    <Popover.Root open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
      <Popover.Trigger asChild>
        {outlined ? (
          <button type="button" className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-line-strong bg-raised px-2.5 text-[12px] font-medium text-ink hover:border-ink-3">
            <Plus size={13} /> {label}
          </button>
        ) : (
          <button type="button" className="inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] text-ink-3 hover:bg-hover hover:text-ink">
            <Plus size={13} /> {label}
          </button>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={8}
          // Straight to the search box, past the repository choice above it.
          onOpenAutoFocus={(e) => (e.preventDefault(), input.current?.focus())}
          className="z-[80] w-[420px] overflow-hidden rounded-xl border border-line-strong bg-raised shadow-2xl shadow-black/25 data-[state=open]:animate-rise"
        >
          <div className="flex items-center gap-1 border-b border-line bg-panel px-3 py-1.5 text-[12px] text-ink-3">
            In
            <Picker
              value={repo || ''}
              variant="bare"
              width={320}
              placeholder="Search repositories..."
              groups={[{ heading: '', items: [{ value: '', label: 'All repositories', icon: <Folders size={13} className="text-ink-3" /> }] }, ...repoGroups]}
              filter={byName}
              trigger={repo || 'All repositories'}
              triggerClassName="h-7 rounded-md px-1.5 text-[12px] font-medium text-ink hover:bg-hover"
              onSelect={(r) => (setRepo(r || null), setTimeout(() => input.current?.focus()))}
            />
          </div>
          <Command filter={byName} loop>
            <div className="flex items-center gap-2 border-b border-line px-3">
              <Search size={15} className="text-ink-3" />
              <Command.Input
                ref={input}
                autoFocus
                value={search}
                onValueChange={setSearch}
                placeholder="Branch name or pattern"
                spellCheck={false}
                className="h-11 w-full bg-transparent font-mono text-[13px] text-ink outline-none placeholder:font-sans placeholder:text-ink-3"
              />
            </div>
            <Command.List style={{ maxHeight: 'min(380px, 55vh, calc(var(--radix-popover-content-available-height) - 130px))' }} className="overflow-y-auto overscroll-contain p-1.5">
              {loading && <div className="px-3 py-6 text-center text-ink-3">Loading branches...</div>}
              {(showTyped || skip) && (
                <Command.Group>
                  {showTyped && (
                    <Command.Item forceMount value={`__typed ${typed}`} onSelect={() => choose(typed)} className="flex h-[34px] items-center gap-2.5 rounded-lg px-2 text-[13px]">
                      {typed.includes('*') ? <Hash size={13} className="shrink-0 text-ink-3" /> : <GitBranch size={13} className="shrink-0 text-ink-3" />}
                      <span className="flex min-w-0 flex-1 items-baseline gap-2">
                        <Truncate as="code" className="min-w-0 font-mono text-[12px] text-ink">
                          {typed}
                        </Truncate>
                        <span className="shrink-0 text-[11.5px] text-ink-3">{count(typed) ? `matches ${count(typed)}` : 'no match yet'}</span>
                      </span>
                    </Command.Item>
                  )}
                  {skip && !typed && (
                    <Command.Item value={`__skip ${repo}`} onSelect={() => (onSkip(repo), close())} className="flex h-[34px] items-center gap-2.5 rounded-lg px-2 text-[13px]">
                      <CircleSlash size={13} className="shrink-0 text-ink-3" />
                      <span className="min-w-0 flex-1 truncate">Not tracked in {repo}</span>
                    </Command.Item>
                  )}
                </Command.Group>
              )}
              {defaults.length > 0 && <Command.Group heading={repo ? 'Default branch' : 'Default branches'}>{defaults.map((p) => item(p, repo ? '' : `default in ${idx.all.find((n) => n.name === p)?.defaultIn.length || 0}`))}</Command.Group>}
              {common.length > 0 && <Command.Group heading="Common">{common.map((p) => item(p, p.includes('*') ? `matches ${count(p)}` : ''))}</Command.Group>}
              {rest.length > 0 && <Command.Group heading="All branches">{rest.map((p) => item(p, ''))}</Command.Group>}
              {!loading && !showTyped && <Command.Empty>No matches.</Command.Empty>}
            </Command.List>
            <div className="border-t border-line px-3 py-2 text-[11.5px] text-ink-3">Type a name with * to track a family of branches.</div>
          </Command>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
