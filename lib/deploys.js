import { mapLimit } from './ado.js';

// Deployments in one shape, from classic release pipelines and from YAML pipelines, for Shipped, Settings > Shipping and
// the pull request updates in the bell. A YAML run deploys to an environment when a deployment job names one
// (Pipelines > Environments), and goes by that name. A YAML pipeline that names none is a deployment of its own when its
// name ends in an environment's word (..._Dev, ..._Prod): named the way a classic stage is.

const API = 'api-version=7.1';
const DEFS_TTL_MS = 6 * 3600000;
const ENVS_TTL_MS = 10 * 60000;
const TTL_MS = 60000;

// Stage names vary ("Develop", "Production"): these read as one environment.
export function norm(stage) {
  const t = (stage || '').trim();
  const l = t.toLowerCase();
  if (l.startsWith('dev')) return 'Dev';
  if (l.startsWith('prod')) return 'Prod';
  if (l.startsWith('stag')) return 'Stage';
  if (l === 'uat' || l === 'qa') return l.toUpperCase();
  return t;
}
const words = (name) => name.split(/[\s_.-]+/).filter(Boolean);

// The last word of a YAML pipeline's name that makes it a deployment of its own.
const ENV_WORDS = new Set(['dev', 'prod', 'stage', 'uat', 'qa', 'test', 'preprod', 'live', 'sandbox', 'demo', 'sit']);
const envWord = (name) => {
  const last = words(name || '').at(-1);
  return last && ENV_WORDS.has(norm(last).toLowerCase()) ? last : null;
};

/**
 * Names the environment a pipeline's stage deploys to. Stages are usually just "Dev" or "Prod", so when many pipelines'
 * names end in the same word before the stage ("..._Acme_Dev" for each service), that word is part of it ("Acme Dev",
 * apart from another team's "Dev"); a word only one pipeline has there is the service's name, and is left out.
 */
export function envNamer(defs) {
  const pairs = new Map();
  for (const d of defs) {
    const w = words(d.name);
    if (w.length > 1) {
      const k = `${w.at(-2)} ${norm(w.at(-1))}`.toLowerCase();
      pairs.set(k, (pairs.get(k) || 0) + 1);
    }
  }
  return (defName, stage) => {
    const env = norm(stage);
    const w = words(defName || '');
    if (w.length > 1 && norm(w.at(-1)).toLowerCase() === env.toLowerCase() && (pairs.get(`${w.at(-2)} ${env}`.toLowerCase()) || 0) >= 3) return `${w.at(-2)} ${env}`;
    return env;
  };
}

/** A value kept for `ms`, shared by callers while it loads; a failure isn't kept. */
function keeper(ms) {
  const m = new Map();
  return (key, fn) => {
    const hit = m.get(key);
    if (hit && Date.now() - hit.at < ms) return hit.value;
    const value = fn();
    m.set(key, { at: Date.now(), value });
    value.catch(() => m.get(key)?.value === value && m.delete(key));
    return value;
  };
}
const longKept = keeper(DEFS_TTL_MS);
const envsKept = keeper(ENVS_TTL_MS);
const shortKept = keeper(TTL_MS);
const proj = (a) => `${a.cfg.org}|${a.cfg.project}`;

/** The classic release pipelines ({ id, name, path }). Needs the Release (Read) scope. */
export const definitions = (a) => longKept(`r|${proj(a)}`, () => a.releaseDefinitions());

/** The build and YAML pipelines ({ id, name, path, yaml, repo }). Needs the Build (Read) scope. */
export const buildDefinitions = (a) =>
  longKept(`b|${proj(a)}`, async () => {
    const r = await a.request(`/${a.proj}/_apis/build/definitions?includeAllProperties=true&$top=1000&${API}`);
    return (r.value || []).map((d) => ({ id: d.id, name: d.name, path: d.path || '\\', yaml: d.process?.type === 2, repo: d.repository?.name || null }));
  });

/** The YAML pipelines' environments ({ id, name }). Needs the Environment scope. */
export const yamlEnvironments = (a) =>
  envsKept(`e|${proj(a)}`, async () => {
    const r = await a.request(`/${a.proj}/_apis/distributedtask/environments?$top=1000&${API}`);
    return (r.value || []).map((e) => ({ id: e.id, name: e.name }));
  });

/** The YAML pipelines that are deployments of their own by name (see above). */
const namedYaml = (bdefs) => (bdefs || []).filter((d) => d.yaml && envWord(d.name));

/** Where Settings > Shipping moved pipelines: (pipeline, environment it's named into) => the environment it counts in. */
export function mover(a) {
  const m = new Map((a.cfg.shipping?.moves || []).map((x) => [`${x.pipeline}|${x.from}`.toLowerCase(), x.to]));
  return (pipeline, env) => m.get(`${pipeline}|${env}`.toLowerCase()) || env;
}
const movesKey = (a) => JSON.stringify(a.cfg.shipping?.moves || []);

/**
 * Where a deployment counts in Settings > Shipping: the step on the path to production (or, with `tests`, the test
 * environment) that picks its pipeline there by name, else the one with its whole environment; or null. A pipeline
 * named in one place doesn't count in another that has its environment.
 */
export function placeOf(shipping, env, pipeline, { tests = false } = {}) {
  const e = String(env || '').toLowerCase();
  const p = String(pipeline || '').toLowerCase();
  const places = [...(shipping?.stages || []), ...(tests ? shipping?.tests || [] : [])];
  const named = (x) => (x.pipelines || []).some((q) => q.env.toLowerCase() === e && q.pipeline.toLowerCase() === p);
  if (p) {
    const hit = places.find(named);
    if (hit) return hit;
    // Named in a test environment, it isn't a step's (when steps are asked about alone).
    if (!tests && (shipping?.tests || []).some(named)) return null;
  }
  return places.find((x) => (x.environments || []).some((y) => y.toLowerCase() === e)) || null;
}
/** The step on the path to production a deployment counts in, or null. */
export const stepOf = (shipping, env, pipeline) => placeOf(shipping, env, pipeline);
/** Whether any step has an environment or a pipeline: then only those count. */
export const pathEnvs = (shipping) => (shipping?.stages || []).some((st) => st.environments?.length || st.pipelines?.length);
/** How an environment reads: its step's label once it's in one, else its own name. */
export const envLabel = (shipping, env, pipeline) => stepOf(shipping, env, pipeline)?.label || env;

/**
 * Names environments across classic stages and YAML pipelines, so the two kinds of "..._Acme_Dev" are one "Acme Dev",
 * then where Settings moved the pipeline. Its .home names without the move.
 */
export async function environmentNamer(a) {
  const [rdefs, bdefs] = await Promise.all([definitions(a).catch(() => []), buildDefinitions(a).catch(() => [])]);
  const home = envNamer([...rdefs, ...namedYaml(bdefs)]);
  const move = mover(a);
  return Object.assign((defName, stage) => move(defName, home(defName, stage)), { home });
}

const person = (p) => (p ? { id: p.id, displayName: p.displayName, uniqueName: p.uniqueName || '', imageUrl: p.imageUrl || '' } : null);
const branchOf = (ref) => (ref || '').replace(/^refs\/heads\//, '');

/** Succeeded classic deployments since `from`, newest first, a page at a time (the API gives at most 100). */
async function releaseDeploys(a, from, envOf) {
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
  return out
    .map((d) => {
      const art = d.release?.artifacts?.find((x) => x.isPrimary) || d.release?.artifacts?.[0];
      const ref = art?.definitionReference || {};
      return {
        kind: 'release',
        // The pipeline's stage, the same for every release (a release's environment id is new each release).
        key: `r${d.releaseDefinition?.id}:${d.definitionEnvironmentId ?? d.releaseEnvironment?.name}`,
        at: d.completedOn || d.startedOn,
        commit: ref.sourceVersion?.id,
        repoId: ref.repository?.id,
        repo: ref.repository?.name || '',
        branch: branchOf(ref.branch?.name || ref.branches?.name),
        env: envOf(d.releaseDefinition?.name, d.releaseEnvironment?.name),
        home: envOf.home(d.releaseDefinition?.name, d.releaseEnvironment?.name),
        stage: d.releaseEnvironment?.name || '',
        pipeline: d.releaseDefinition?.name || '',
        defId: d.releaseDefinition?.id,
        release: { id: d.release?.id, name: d.release?.name || '', url: a.releaseUrl(d.release?.id) },
        by: person(d.requestedFor || d.requestedBy),
      };
    })
    .filter((d) => d.at && d.commit && d.repoId);
}

/** An environment's deployment records since `from`, newest first, following the continuation header. */
async function recordsOf(a, env, from) {
  const out = [];
  let next = null;
  for (let page = 0; page < 10; page++) {
    const res = await a.request(`/${a.proj}/_apis/distributedtask/environments/${env.id}/environmentdeploymentrecords?top=1000${next ? `&continuationToken=${encodeURIComponent(next)}` : ''}&${API}`, {
      raw: true,
      headers: { Accept: 'application/json' },
    });
    const list = (await res.json()).value || [];
    out.push(...list.map((r) => ({ ...r, env: env.name })));
    next = res.headers.get('x-ms-continuationtoken');
    const oldest = list.at(-1);
    if (!next || !list.length || Date.parse(oldest.startTime || oldest.queueTime) < from) break;
  }
  return out;
}

// Runs by id: what they built (branch, commit, repository) never changes. Null for one that's gone.
const runCache = new Map();
async function runsById(a, ids) {
  const need = [...new Set(ids)].filter((id) => !runCache.has(id));
  const chunks = [];
  for (let i = 0; i < need.length; i += 100) chunks.push(need.slice(i, i + 100));
  await mapLimit(chunks, 4, async (chunk) => {
    const r = await a.request(`/${a.proj}/_apis/build/builds?buildIds=${chunk.join(',')}&${API}`);
    const got = new Map((r.value || []).map((b) => [b.id, b]));
    for (const id of chunk) runCache.set(id, got.has(id) ? runOf(a, got.get(id)) : null);
  });
  if (runCache.size > 8000) for (const k of [...runCache.keys()].slice(0, 2000)) runCache.delete(k);
  return runCache;
}

function runOf(a, b) {
  const git = b.repository?.type === 'TfsGit';
  return {
    id: b.id,
    number: b.buildNumber || String(b.id),
    commit: git ? b.sourceVersion : null,
    repoId: git ? b.repository.id : null,
    repo: b.repository?.name || '',
    branch: branchOf(b.sourceBranch),
    url: `${a.base}/${a.proj}/_build/results?buildId=${b.id}`,
    by: person(b.requestedFor || b.requestedBy),
    pr: b.reason === 'pullRequest' || /^refs\/pull\//.test(b.sourceBranch || ''),
  };
}

const OK = new Set(['succeeded', 'succeededWithIssues']);

/**
 * YAML deployments since `from`: runs that reached an environment, and runs of pipelines that are deployments of their
 * own by name. { list, unread: scopes it couldn't use }. Needs Build (Read); environments need the Environment scope too.
 */
async function yamlDeploys(a, from, envOf) {
  const bdefs = await buildDefinitions(a);
  const unread = [];
  const envs = await yamlEnvironments(a).catch((e) => {
    if (e.status !== 403 && e.status !== 401) throw e;
    unread.push('Environment');
    return [];
  });
  const records = (await mapLimit(envs, 6, (e) => recordsOf(a, e, from))).flat().filter((r) => r.planType === 'Build' && r.owner?.id);
  // Every run that reached an environment, whatever came of it: those aren't deployments of their own by name.
  const viaEnv = new Set(records.map((r) => r.owner.id));
  const named = namedYaml(bdefs);
  let runs = [];
  if (named.length) {
    let next = null;
    for (let page = 0; page < 5; page++) {
      const res = await a.request(
        `/${a.proj}/_apis/build/builds?definitions=${named.map((d) => d.id).join(',')}&minTime=${new Date(from).toISOString()}&statusFilter=completed&resultFilter=succeeded&queryOrder=finishTimeDescending&$top=1000${next ? `&continuationToken=${encodeURIComponent(next)}` : ''}&${API}`,
        { raw: true, headers: { Accept: 'application/json' } },
      );
      const list = (await res.json()).value || [];
      runs.push(...list);
      next = res.headers.get('x-ms-continuationtoken');
      if (!next || !list.length) break;
    }
    runs = runs.filter((b) => !viaEnv.has(b.id));
  }
  const kept = records.filter((r) => OK.has(r.result) && Date.parse(r.finishTime || r.startTime) >= from);
  const byId = await runsById(a, kept.map((r) => r.owner.id));
  for (const b of runs) if (!runCache.has(b.id)) runCache.set(b.id, runOf(a, b));
  const paths = new Map(bdefs.map((d) => [d.id, d.path]));
  const move = mover(a);

  // Where each run went, for the steps a row shows: its environments, in the order it reached them.
  const stepsOf = new Map();
  for (const r of [...records].sort((x, y) => String(x.startTime).localeCompare(String(y.startTime)))) {
    const s = stepsOf.get(r.owner.id) || new Map();
    const env = move(r.definition?.name, r.env);
    if (!s.has(env) || OK.has(r.result)) s.set(env, OK.has(r.result) ? 'succeeded' : r.result);
    stepsOf.set(r.owner.id, s);
  }
  const list = [];
  const seen = new Set();
  for (const r of kept) {
    const run = byId.get(r.owner.id);
    // One run's jobs in one environment (several jobs, or a retried stage) are one deployment.
    if (!run?.commit || run.pr || seen.has(`${run.id}|${r.env}`)) continue;
    seen.add(`${run.id}|${r.env}`);
    list.push({
      kind: 'yaml',
      key: `y${r.definition?.id}:${r.env}`,
      at: r.finishTime || r.startTime,
      ...pick(run),
      env: move(r.definition?.name, r.env),
      home: r.env,
      stage: r.stageName || '',
      pipeline: r.definition?.name || '',
      defId: r.definition?.id,
      path: paths.get(r.definition?.id) || '\\',
      release: { id: run.id, name: run.number, url: run.url },
      envs: [...(stepsOf.get(run.id) || [])].map(([env, status]) => ({ env, status })),
    });
  }
  for (const b of runs) {
    const run = runCache.get(b.id);
    if (!run?.commit || run.pr) continue;
    const home = envOf.home(b.definition?.name, envWord(b.definition?.name));
    const env = move(b.definition?.name, home);
    list.push({
      kind: 'yaml',
      key: `y${b.definition?.id}:${home}`,
      at: b.finishTime || b.startTime,
      ...pick(run),
      env,
      home,
      stage: '',
      pipeline: b.definition?.name || '',
      defId: b.definition?.id,
      path: paths.get(b.definition?.id) || '\\',
      release: { id: run.id, name: run.number, url: run.url },
      envs: [{ env, status: 'succeeded' }],
    });
  }
  return { list: list.filter((d) => d.at), unread };
}
const pick = (run) => ({ commit: run.commit, repoId: run.repoId, repo: run.repo, branch: run.branch, by: run.by });

/**
 * Every succeeded deployment since `from` this token can read, newest first: { list, unread: the scopes that would show
 * more (Release, Build, Environment) }. Throws only when it can read none of them. Kept a minute.
 */
export function deploymentsSince(a, from) {
  // A minute's slack, so callers asking for "the last N days" a moment apart share one answer.
  const since = Math.floor(from / TTL_MS) * TTL_MS;
  return shortKept(`d|${proj(a)}|${since}|${movesKey(a)}`, async () => {
    const envOf = await environmentNamer(a);
    const [classic, yaml] = await Promise.allSettled([releaseDeploys(a, since, envOf), yamlDeploys(a, since, envOf)]);
    const scope = (e) => e?.code === 'release_scope' || e?.code === 'scope_missing' || e?.status === 401 || e?.status === 403;
    // One kind failing leaves the other; only both failing is an error (the one that isn't a missing scope, if any).
    const failed = [classic, yaml].filter((r) => r.status === 'rejected');
    if (failed.length === 2) throw (failed.find((r) => !scope(r.reason)) || classic).reason;
    for (const r of failed) if (!scope(r.reason)) console.error('Reading deployments failed:', r.reason.message);
    const unread = [...(classic.status === 'rejected' && scope(classic.reason) ? ['Release'] : []), ...(yaml.status === 'rejected' ? (scope(yaml.reason) ? ['Build'] : []) : yaml.value.unread)];
    const list = [...(classic.value || []), ...(yaml.value?.list || [])].sort((x, y) => y.at.localeCompare(x.at));
    return { list, unread };
  });
}

/** The YAML side of Settings > Shipping: { environments: [name], total: YAML pipelines }; null without Build (Read). */
export async function yamlSetup(a) {
  const bdefs = await buildDefinitions(a).catch(() => null);
  if (!bdefs) return null;
  const envs = await yamlEnvironments(a).catch(() => []);
  return { environments: envs.map((e) => e.name), total: bdefs.filter((d) => d.yaml).length };
}
