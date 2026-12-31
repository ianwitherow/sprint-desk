import { mapLimit } from './ado.js';
import { added, itemStages } from './stages.js';
import { definitions, envNamer } from './prwatch.js';

// The Shipped page: the team's work that lately reached a Shipping stage (merged), or that a classic release pipeline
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

const person = (p) => (p ? { id: p.id, displayName: p.displayName, uniqueName: p.uniqueName || '', imageUrl: p.imageUrl || '' } : null);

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
    const prs = await a.prStatuses([...new Set(events.filter((e) => e.via.kind === 'pr').map((e) => e.via.id))], { max: 3000 });
    for (const e of events) if (e.via.kind === 'pr') e.via = { ...e.via, url: prs[e.via.id]?.url || null, source: prs[e.via.id]?.source || null, target: prs[e.via.id]?.target || null, by: prs[e.via.id]?.author || null };
    return { events, reached, items: await itemsById(a, [...new Set(events.map((e) => e.id))]) };
  });
}

/** Succeeded deployments since `from`, newest first, a page at a time (the API gives at most 100). */
async function deploymentsSince(a, from) {
  const out = [];
  let max = null;
  for (let page = 0; page < 6; page++) {
    const d = await a.vsrm(`deployments?minStartedTime=${new Date(from).toISOString()}${max ? `&maxStartedTime=${max}` : ''}&deploymentStatus=succeeded&queryOrder=descending&$top=100&${API}`);
    const list = d.value || [];
    out.push(...list);
    if (list.length < 100) break;
    const oldest = list.at(-1)?.startedOn;
    if (!oldest) break;
    max = new Date(Date.parse(oldest) - 1).toISOString();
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
 * Deployed: each succeeded deployment in the window (a release reaching one of its environments) with the team's
 * items it brought there: their merged pull requests' merge commits or linked commits, in what it deployed that the
 * stage's previous deployment didn't. Environments are named as pull request updates name them. { releases, items }.
 */
export function shippedDeployed(a, { team, days, extraIds = [] }) {
  return cached(`d|${a.cfg.org}|${a.proj}|${team}|${days}`, async () => {
    const from = Date.now() - days * DAY;
    const [defs, raw, ids] = await Promise.all([definitions(a), deploymentsSince(a, from - DEPLOY_LOOKBACK_DAYS * DAY), candidates(a, team, days, extraIds)]);
    const envOf = envNamer(defs);
    const deps = raw
      .map((d) => {
        const art = d.release?.artifacts?.find((x) => x.isPrimary) || d.release?.artifacts?.[0];
        const ref = art?.definitionReference || {};
        return {
          // The pipeline's stage, the same for every release (a release's environment id is new each release).
          key: `${d.releaseDefinition?.id}:${d.definitionEnvironmentId ?? d.releaseEnvironment?.name}`,
          at: d.completedOn || d.startedOn,
          commit: ref.sourceVersion?.id,
          repoId: ref.repository?.id,
          repo: ref.repository?.name || '',
          branch: (ref.branch?.name || ref.branches?.name || '').replace(/^refs\/heads\//, ''),
          env: envOf(d.releaseDefinition?.name, d.releaseEnvironment?.name),
          pipeline: d.releaseDefinition?.name || '',
          release: { id: d.release?.id, name: d.release?.name || '', url: a.releaseUrl(d.release?.id) },
          by: person(d.requestedFor || d.requestedBy),
        };
      })
      .filter((d) => d.at && d.commit && d.repoId)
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

    const releases = [];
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
      if (rows.length) releases.push({ ...d, rows });
    });
    releases.sort((x, y) => y.at.localeCompare(x.at));
    await mapLimit(releases, 6, async (r) => {
      const def = defs.find((x) => x.name === r.pipeline);
      r.envs = (await releaseEnvs(a, r.release.id)).map((e) => ({ env: envOf(def?.name || r.pipeline, e.name), status: e.status }));
    });
    return { releases, items: await itemsById(a, [...new Set(releases.flatMap((r) => r.rows.map((x) => x.id)))]) };
  });
}

/** The environments the project's release pipelines deploy to, as named here, with how many pipelines each: for Settings. */
export async function pipelineEnvironments(a) {
  const defs = await definitions(a);
  const envOf = envNamer(defs);
  const full = await a.vsrm(`definitions?$expand=environments&$top=1000&${API}`);
  const count = new Map();
  for (const d of full.value || []) for (const env of new Set((d.environments || []).map((e) => envOf(d.name, e.name)))) count.set(env, (count.get(env) || 0) + 1);
  return [...count].map(([name, pipelines]) => ({ name, pipelines })).sort((x, y) => y.pipelines - x.pipelines || x.name.localeCompare(y.name));
}
