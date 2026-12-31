import { mapLimit } from './ado.js';
import { added, itemStages } from './stages.js';
import { buildDefinitions, deploymentsSince, environmentNamer, pathEnvs, stepOf, yamlSetup } from './deploys.js';

// The Shipped page: the team's work that lately reached a Shipping stage (merged), or that a pipeline (classic or YAML)
// deployed (deployed), newest first. Both start from the same items: the team's with code linked to them, changed
// lately, plus the ones Sprint Desk keeps branches for.

const API = 'api-version=7.1';
const DAY = 86400000;
// Work merged this long before the window can still reach a stage in it (develop, then production weeks later).
const LEAD_DAYS = 120;
const MAX_ITEMS = 400;
// A deployment's work is what it has that the pipeline stage's previous deployment didn't: found this far back.
const DEPLOY_LOOKBACK_DAYS = 45;
const TTL_MS = 60000;
// How far back Settings looks for the branches each environment deploys.
const BRANCH_DAYS = 90;

// Your repositories (My team), lowercased, or null when none are picked: then every repository counts.
const yoursOf = (a) => {
  const list = (a.cfg.favoriteRepos || []).map((n) => n.toLowerCase());
  return list.length ? new Set(list) : null;
};

const cache = new Map();
const cached = (key, fn) => {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = fn().catch((e) => {
    cache.delete(key);
    throw e;
  });
  cache.set(key, { at: Date.now(), value });
  return value;
};

async function candidates(a, team, days, extra) {
  const q = `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.State] <> 'Removed' AND [System.ExternalLinkCount] > 0 AND [System.ChangedDate] >= @today - ${days + LEAD_DAYS}${await a.areaClause(team)} ORDER BY [System.ChangedDate] DESC`;
  const res = await a.wiql(q, MAX_ITEMS);
  return [...new Set([...(res.workItems || []).map((w) => w.id), ...extra])].slice(0, MAX_ITEMS);
}

/** The items rows show, by id: type, title, state, who it's assigned to, and its parents (for the hover card). */
async function itemsById(a, ids) {
  if (!ids.length) return {};
  const list = await a.summaries(ids);
  return Object.fromEntries(list.map((i) => [i.id, { id: i.id, type: i.type, title: i.title, state: i.state, assignedTo: i.assignedTo || null, path: i.path || [] }]));
}

/**
 * Merged: each time an item's work landed in a stage's branch within the window, by when it landed (undated
 * landings, older than the branches' kept pushes, are left out). { events, reached, items }.
 */
export function shippedMerged(a, { team, stages, days, savedBranches, extraIds = [] }) {
  return cached(`m|${a.cfg.org}|${a.proj}|${team}|${days}|${JSON.stringify(stages)}`, async () => {
    const from = Date.now() - days * DAY;
    const ids = await candidates(a, team, days, extraIds);
    const st = ids.length ? await itemStages(a, ids, stages, savedBranches) : {};
    const events = [];
    const reached = {};
    for (const [id, s] of Object.entries(st)) {
      reached[id] = Object.keys(s);
      for (const [stage, info] of Object.entries(s)) {
        const seen = new Set();
        for (const v of info.via) {
          if (!v.at || Date.parse(v.at) < from) continue;
          // A pull request and its branch landing in one push are one landing.
          const k = `${v.repo}|${v.branch}|${v.at.slice(0, 16)}`;
          if (seen.has(k)) continue;
          seen.add(k);
          events.push({ id: Number(id), stage, at: v.at, repo: v.repo, branch: v.branch, via: v.kind === 'pr' ? { kind: 'pr', id: v.id } : v.kind === 'commit' ? { kind: 'commit', sha: v.sha } : { kind: 'branch', name: v.name } });
        }
      }
    }
    events.sort((x, y) => y.at.localeCompare(x.at) || x.id - y.id);
    const pending = waitingMerges(st, stages);
    const withVia = [...events, ...pending.filter((p) => p.via)];
    const prs = await a.prStatuses([...new Set(withVia.filter((e) => e.via.kind === 'pr').map((e) => e.via.id))], { max: 3000 });
    for (const e of withVia) if (e.via.kind === 'pr') e.via = { ...e.via, url: prs[e.via.id]?.url || null, source: prs[e.via.id]?.source || null, target: prs[e.via.id]?.target || null, by: prs[e.via.id]?.author || null };
    return { events, reached, pending, items: await itemsById(a, [...new Set([...events, ...pending].map((e) => e.id))]) };
  });
}

/**
 * Merged work not in the last step yet: each item's work, by repository, that landed in a step on the path but not in
 * the last one, whenever it got there (the window is for what shipped; what's waiting may have waited longer). A
 * repository counts once the last step's branch is in it: some item landed there, or is missing from it.
 * [{ id, stage, repo, branch, at, steps, via }], where at is when it first landed in the step it's in.
 */
function waitingMerges(st, stages) {
  const order = (stages || []).filter((s) => s.branches?.some((b) => b.pattern)).map((s) => s.id);
  const last = order.at(-1);
  if (order.length < 2) return [];
  const withLast = new Set(Object.values(st).flatMap((s) => [...(s[last]?.repos || []), ...(s[last]?.missing || [])]));
  const out = [];
  for (const [id, s] of Object.entries(st)) {
    for (const repo of new Set(Object.values(s).flatMap((info) => info.repos))) {
      if (!withLast.has(repo) || s[last]?.repos.includes(repo)) continue;
      const stage = [...order].reverse().find((k) => s[k]?.repos.includes(repo));
      if (!stage) continue;
      const vias = s[stage].via.filter((v) => v.repo === repo);
      const v = vias[0];
      out.push({
        id: Number(id),
        stage,
        repo,
        branch: v?.branch || null,
        at: vias.map((x) => x.at).filter(Boolean).sort()[0] || null,
        steps: order.filter((k) => s[k]?.repos.includes(repo)),
        via: !v ? null : v.kind === 'pr' ? { kind: 'pr', id: v.id } : v.kind === 'commit' ? { kind: 'commit', sha: v.sha } : { kind: 'branch', name: v.name },
      });
    }
  }
  return out;
}

const releaseCache = new Map();
/** A release's environments and where each stands, kept a couple of minutes. */
function releaseEnvs(a, id) {
  const hit = releaseCache.get(id);
  if (hit && Date.now() - hit.at < 2 * 60000) return hit.value;
  const value = a.vsrm(`releases/${id}?${API}`).then((r) => (r.environments || []).map((e) => ({ name: e.name, status: e.status }))).catch(() => []);
  releaseCache.set(id, { at: Date.now(), value });
  if (releaseCache.size > 500) releaseCache.delete(releaseCache.keys().next().value);
  return value;
}

const rangeCache = new Map();
const rangeOf = (a, repoId, from, to) => {
  const k = `${repoId}:${from}:${to}`;
  if (!rangeCache.has(k)) {
    if (rangeCache.size > 300) rangeCache.clear();
    rangeCache.set(k, added(a, repoId, from, to).then((list) => new Set(list)).catch((e) => (rangeCache.delete(k), Promise.reject(e))));
  }
  return rangeCache.get(k);
};

/**
 * Deployed work not in the last step yet: what each repository's latest deployment to an earlier step has that its
 * latest deployment to the last step hasn't (the nearest step first, so work on Stage isn't also counted on Develop).
 * Repositories with no deployment to the last step in the lookback don't count. `firstAt` dates the ones that reached
 * their step in the window. [{ id, step, repo, at, steps, via }].
 */
async function waitingDeploys(a, sh, deps, work, firstAt) {
  const order = (sh?.stages || []).filter((st) => st.environments?.length || st.pipelines?.length).map((st) => st.id);
  if (order.length < 2) return [];
  const last = order.at(-1);
  // Each repository's latest deployment to each step (deps are oldest first).
  const latest = new Map();
  for (const d of deps) latest.set(d.repoId, (latest.get(d.repoId) || new Map()).set(d.step, d));
  const out = [];
  await mapLimit([...latest], 3, async ([repoId, byStep]) => {
    const prod = byStep.get(last);
    if (!prod) return;
    const placed = new Set();
    for (const step of order.slice(0, -1).reverse()) {
      const d = byStep.get(step);
      if (!d || d.commit === prod.commit) continue;
      const range = await rangeOf(a, repoId, prod.commit, d.commit).catch(() => null);
      if (!range?.size) continue;
      for (const w of work) {
        if (placed.has(w.id)) continue;
        const hit = w.commits.find((c) => c.repoId === repoId && range.has(c.sha));
        if (!hit) continue;
        placed.add(w.id);
        const known = (k) => k === step || firstAt.has(`${k}|${repoId}|${w.id}`);
        out.push({ id: w.id, step, repo: d.repo, at: firstAt.get(`${step}|${repoId}|${w.id}`) || null, steps: order.slice(0, order.indexOf(step) + 1).filter(known), via: hit.via });
      }
    }
  });
  return out;
}

/**
 * Deployed: each succeeded deployment in the window (a release reaching one of its environments, or a YAML run) to an
 * environment on the path to production (in a step, Settings > Shipping), with the team's items it brought there: their
 * merged pull requests' merge commits or linked commits, in what it deployed that the pipeline stage's previous
 * deployment didn't. An item shows once a step for each repository (a front end and a back end are two), under the
 * deployment that first brought it; deployments of one commit to one step (a pipeline for each service, or two
 * environments in a step) are one, with every pipeline. Each has its `step` id.
 * Environments are named as pull request updates name them. { releases, items, unread }.
 */
export function shippedDeployed(a, { team, days, extraIds = [] }) {
  const yours = yoursOf(a);
  const sh = a.cfg.shipping;
  const steps = JSON.stringify((sh?.stages || []).map((st) => [st.id, st.environments || [], st.pipelines || []]).concat((sh?.tests || []).map((t) => [t.pipelines || []])));
  return cached(`d|${a.cfg.org}|${a.proj}|${team}|${days}|${[...(yours || [])].sort().join(',')}|${JSON.stringify(sh?.moves || [])}|${steps}`, async () => {
    // Nothing counts until an environment is on the path.
    if (!pathEnvs(sh)) return { releases: [], unread: [], items: {} };
    const from = Date.now() - days * DAY;
    const [{ list, unread }, ids, envOf] = await Promise.all([deploymentsSince(a, from - DEPLOY_LOOKBACK_DAYS * DAY), candidates(a, team, days, extraIds), environmentNamer(a)]);
    const deps = list
      .filter((d) => (!yours || yours.has(d.repo.toLowerCase())) && stepOf(sh, d.env, d.pipeline))
      .map((d) => ({ ...d, step: stepOf(sh, d.env, d.pipeline).id }))
      .sort((x, y) => x.at.localeCompare(y.at));

    // Each item's work, by repository: merged pull requests' merge commits and linked commits.
    const raws = ids.length ? await a.workItems(ids) : [];
    const links = raws.map((wi) => ({ id: wi.id, links: (wi.relations || []).filter((r) => r.rel === 'ArtifactLink').map((r) => a.parseArtifact(r.url)).filter(Boolean) }));
    const prs = await a.prStatuses(links.flatMap((i) => i.links.filter((l) => l.kind === 'pr').map((l) => l.prId)), { max: 3000 });
    const work = links.map((i) => ({
      id: i.id,
      commits: [
        ...i.links.filter((l) => l.kind === 'pr').map((l) => prs[l.prId]).filter((p) => p?.status === 'merged' && p.mergeCommit).map((p) => ({ repoId: p.repoId, sha: p.mergeCommit, via: { kind: 'pr', id: p.id, url: p.url, by: p.author } })),
        ...i.links.filter((l) => l.kind === 'commit').map((l) => ({ repoId: l.repoId, sha: l.sha, via: { kind: 'commit', sha: l.sha } })),
      ],
    }));

    const found = [];
    const lastByKey = new Map();
    const inWindow = [];
    for (const d of deps) {
      if (Date.parse(d.at) >= from) inWindow.push({ d, prev: lastByKey.get(d.key) || null });
      lastByKey.set(d.key, d);
    }
    await mapLimit(inWindow, 4, async ({ d, prev }) => {
      // The first deployment found for a stage, or one that redeployed the same commit, brought nothing to tell apart.
      if (!prev || prev.commit === d.commit || prev.repoId !== d.repoId) return;
      const range = await rangeOf(a, d.repoId, prev.commit, d.commit).catch(() => null);
      if (!range?.size) return;
      const rows = [];
      for (const w of work) {
        const hit = w.commits.find((c) => c.repoId === d.repoId && range.has(c.sha));
        if (hit) rows.push({ id: w.id, via: hit.via });
      }
      if (rows.length) found.push({ ...d, rows });
    });
    const seen = new Set();
    // When each item's work first reached a step, by repository: `${step}|${repoId}|${id}` -> at.
    const firstAt = new Map();
    const groups = new Map();
    for (const r of found.sort((x, y) => x.at.localeCompare(y.at))) {
      const rows = r.rows.filter((x) => !seen.has(`${r.step}|${r.repoId}|${x.id}`));
      for (const x of rows) (seen.add(`${r.step}|${r.repoId}|${x.id}`), firstAt.set(`${r.step}|${r.repoId}|${x.id}`, r.at));
      const k = `${r.step}|${r.repoId}|${r.commit}`;
      const g = groups.get(k);
      if (!g) groups.set(k, { ...r, rows, pipelines: [r.pipeline] });
      else {
        g.rows.push(...rows);
        if (!g.pipelines.includes(r.pipeline)) g.pipelines.push(r.pipeline);
      }
    }
    const releases = [...groups.values()].filter((g) => g.rows.length).sort((x, y) => y.at.localeCompare(x.at));
    // A classic release's environments and where each stands (a YAML run's come with it), as the steps they're in.
    await mapLimit(
      releases.filter((r) => r.kind === 'release'),
      6,
      async (r) => (r.envs = (await releaseEnvs(a, r.release.id)).map((e) => ({ env: envOf(r.pipeline, e.name), status: e.status }))),
    );
    for (const r of releases) r.steps = [...new Set((r.envs || []).filter((e) => e.status === 'succeeded').map((e) => stepOf(sh, e.env, r.pipeline)?.id).filter(Boolean))];
    const pending = await waitingDeploys(a, sh, deps, work, firstAt);
    return { releases, unread, pending, items: await itemsById(a, [...new Set([...releases.flatMap((r) => r.rows.map((x) => x.id)), ...pending.map((p) => p.id)])]) };
  });
}

let repoMapCache = null;
/**
 * The repositories each release pipeline deploys ({ [definition id]: Set of lowercased names }): from an artifact that
 * names its repository, else the build pipeline it takes (with the Build (Read) scope), else what its latest release
 * took. Kept 6 hours.
 */
async function pipelineRepos(a, full) {
  const key = `${a.cfg.org}|${a.proj}`;
  if (repoMapCache?.key === key && Date.now() - repoMapCache.at < 6 * 3600000) return repoMapCache.map;
  const map = new Map();
  const add = (id, name) => name && map.set(id, new Set([...(map.get(id) || []), name.toLowerCase()]));
  const fromBuilds = new Map();
  for (const d of full)
    for (const art of d.artifacts || []) {
      const ref = art.definitionReference || {};
      if (ref.repository?.name) add(d.id, ref.repository.name);
      else if (art.type === 'Git') add(d.id, ref.definition?.name);
      else if (art.type === 'Build' && ref.definition?.id) fromBuilds.set(d.id, [...(fromBuilds.get(d.id) || []), String(ref.definition.id)]);
    }
  const builds = await buildDefinitions(a)
    .then((list) => new Map(list.map((b) => [String(b.id), b.repo])))
    .catch(() => null);
  const left = [];
  for (const [id, buildIds] of fromBuilds) {
    const names = builds ? buildIds.map((b) => builds.get(b)).filter(Boolean) : [];
    names.forEach((n) => add(id, n));
    if (!map.has(id)) left.push(id);
  }
  await mapLimit(left.slice(0, 500), 8, async (id) => {
    const r = await a.vsrm(`releases?definitionId=${id}&$top=1&$expand=artifacts&${API}`).catch(() => null);
    for (const art of r?.value?.[0]?.artifacts || []) add(id, art.definitionReference?.repository?.name);
  });
  repoMapCache = { key, at: Date.now(), map };
  return map;
}

/** The release pipelines that deploy one of Your repositories (My team), by id; null when none are picked. */
export async function yourPipelines(a) {
  const yours = yoursOf(a);
  if (!yours) return null;
  const full = (await a.vsrm(`definitions?$expand=artifacts&$top=1000&${API}`)).value || [];
  const repos = await pipelineRepos(a, full);
  return new Set(full.filter((d) => [...(repos.get(d.id) || [])].some((r) => yours.has(r))).map((d) => d.id));
}

/**
 * The environments the project's pipelines deploy to, as named here, with the pipelines that reach each: for Settings.
 * A classic pipeline's stages, a YAML environment, a YAML pipeline that deploys by name. With Your repositories set
 * (My team), only pipelines that deploy one of them. { environments: [{ name, pipelines: how many, list: [{ name, stage,
 * path, yaml }], branches: [{ name, count }] (what it deployed lately, most first) }], yours: whether that narrowed it,
 * pipelines: how many counted, total, unread: scopes that would show more }.
 */
export async function pipelineEnvironments(a) {
  const yours = yoursOf(a);
  const mine = (repo) => !yours || (!!repo && yours.has(repo.toLowerCase()));
  const envOf = await environmentNamer(a);
  const byEnv = new Map();
  // A pipeline once in an environment (a classic one and a YAML one may share a name), with where it was moved from:
  // one there of its own and moved there too keeps the move, to undo.
  const add = (env, p) => {
    const m = byEnv.get(env) || new Map();
    const k = `${p.yaml ? 'y' : 'r'}|${p.name}`;
    if (!m.has(k) || (p.from && !m.get(k).from)) m.set(k, p);
    byEnv.set(env, m);
  };
  let counted = 0;
  let total = 0;

  // Classic pipelines: a pipeline counts once in an environment, by its first stage there.
  const full = await a
    .vsrm(`definitions?$expand=environments${yours ? ',artifacts' : ''}&$top=1000&${API}`)
    .then((r) => r.value || [])
    .catch((e) => {
      if (e.code === 'release_scope') return null;
      throw e;
    });
  if (full) {
    const repos = yours ? await pipelineRepos(a, full) : null;
    const kept = yours ? full.filter((d) => [...(repos.get(d.id) || [])].some((r) => yours.has(r))) : full;
    for (const d of kept)
      for (const e of d.environments || []) {
        const home = envOf.home(d.name, e.name);
        const env = envOf(d.name, e.name);
        add(env, { name: d.name, stage: e.name, path: d.path || '\\', ...(env !== home && { from: home }) });
      }
    counted += kept.length;
    total += full.length;
  }

  // Lately: the branches each environment took, and the YAML pipelines that reached it (ones that haven't lately aren't
  // listed). A YAML environment nothing deployed to lately is listed on its own.
  const [yaml, { list, unread }] = await Promise.all([yamlSetup(a), deploymentsSince(a, Date.now() - BRANCH_DAYS * DAY).catch(() => ({ list: [], unread: [] }))]);
  const deps = list.filter((d) => mine(d.repo));
  const yamlIds = new Set();
  for (const d of deps)
    if (d.kind === 'yaml') {
      add(d.env, { name: d.pipeline, stage: d.stage, path: d.path, yaml: true, ...(d.env !== d.home && { from: d.home }) });
      yamlIds.add(d.defId);
    }
  if (yaml && !yours) for (const name of yaml.environments) if (!byEnv.has(name)) byEnv.set(name, new Map());
  counted += yamlIds.size;
  total += yaml?.total || 0;
  const branches = new Map();
  for (const d of deps) {
    if (!d.branch) continue;
    const m = branches.get(d.env) || new Map();
    branches.set(d.env, m.set(d.branch, (m.get(d.branch) || 0) + 1));
  }
  const environments = [...byEnv]
    .map(([name, m]) => {
      const list = [...m.values()].sort((x, y) => x.name.localeCompare(y.name));
      return {
        name,
        pipelines: list.length,
        list,
        branches: [...(branches.get(name) || [])].map(([b, count]) => ({ name: b, count })).sort((x, y) => y.count - x.count || x.name.localeCompare(y.name)),
      };
    })
    .sort((x, y) => y.pipelines - x.pipelines || x.name.localeCompare(y.name));
  return { environments, yours: !!yours, pipelines: counted, total, unread: [...(full ? [] : ['Release']), ...unread.filter((u) => u !== 'Release')] };
}
