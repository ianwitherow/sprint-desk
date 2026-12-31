import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { deploymentsSince, envLabel, pathEnvs, stepOf } from './deploys.js';

// Your pull requests from review to production, for the bell: an update when one is opened and when it's merged, then one for each
// environment its merge commit first reaches through a pipeline, classic or YAML (Dev, then UAT, then Prod). A
// deployment counts when the commit it deployed has the merge commit in its history, so a change merged into a
// feature branch shows up once that branch has been merged on and deployed.
const FILE = path.join(DATA_DIR, 'prwatch.json');
const API = 'api-version=7.1';
// How often a check reaches Azure DevOps; tabs ask every minute.
const EVERY_MS = 5 * 60000;
// A merged pull request is followed this long, or until it reaches production.
const FOLLOW_DAYS = 90;
// The first look at deployments goes back this far, to know what each pipeline last deployed.
const LOOKBACK_DAYS = 30;
// Deployments can run long: each check reads back this far past the last one, skipping ones it has seen.
const OVERLAP_MS = 3 * 3600000;

function load() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    return null;
  }
}

function save(s) {
  fs.writeFileSync(FILE, JSON.stringify(s, null, 2) + '\n');
}

/**
 * Production is as far as anything goes: a pull request there is no longer followed. With environments on the path to
 * production (Settings > Shipping), the last step that has any; else one named like prod.
 */
function prodTest(shipping) {
  const last = (shipping?.stages || []).filter((st) => st.environments?.length || st.pipelines?.length).at(-1);
  return last ? (env, pipeline) => stepOf(shipping, env, pipeline)?.id === last.id : (env) => /\bprod$/i.test(env);
}

// Whether a commit has another in its history, by their merge base. Kept, since neither answer changes.
const containsCache = new Map();
async function contains(a, repoId, commit, other) {
  if (commit === other) return true;
  const k = `${repoId}:${commit}:${other}`;
  if (!containsCache.has(k)) {
    if (containsCache.size > 5000) containsCache.clear();
    const q = a
      .request(`/${a.proj}/_apis/git/repositories/${repoId}/commits/${commit}/mergebases?otherCommitId=${other}&${API}`)
      .then((r) => (r.value || []).some((m) => m.commitId === commit))
      // Not found (a commit since deleted): it isn't there. Anything else is asked again next time.
      .catch((e) => {
        if (e.status === 404) return false;
        containsCache.delete(k);
        throw e;
      });
    containsCache.set(k, q);
  }
  return containsCache.get(k);
}

/** The work items linked to a pull request, as the feed shows items. */
async function workItemsOf(a, p) {
  const ids = await a
    .request(`/${a.proj}/_apis/git/repositories/${p.repository.id}/pullRequests/${p.pullRequestId}/workitems?${API}`)
    .then((d) => (d.value || []).map((w) => Number(w.id)))
    .catch(() => []);
  const items = ids.length ? await a.summaries(ids.slice(0, 10)).catch(() => []) : [];
  return items.map((i) => ({ id: i.id, type: i.type, title: i.title, state: i.state, path: i.path || [] }));
}

const person = (p) => (p ? { id: p.id, displayName: p.displayName, uniqueName: p.uniqueName || '', imageUrl: p.imageUrl || '' } : null);
const branch = (ref) => (ref || '').replace(/^refs\/heads\//, '');

/** What every event about a pull request carries: the pull request, and its first linked work item as the item. */
function prEvent(t, extra) {
  return {
    pr: { id: t.id, repo: t.repo, title: t.title, url: t.url, target: t.target, source: t.source },
    itemId: t.items[0]?.id ?? null,
    item: t.items[0] || null,
    items: t.items,
    seen: false,
    dismissed: null,
    ...extra,
  };
}

const idOfIdentity = (x) => (x?.url || '').split('/').pop() || x?.id || '';
const VOTED = { 10: 'approved', 5: 'approvedSuggestions', [-5]: 'waiting', [-10]: 'rejected' };

/**
 * Reviews: votes others leave on your pull requests, your own votes on other people's, and reviews asked of you. A pull
 * request's threads are read only when its reviewers' votes changed since the last look (the list carries them). The
 * first look records where things stand.
 */
async function reviewEvents(a, me, s, yours, now) {
  const baseline = !s.reviewsAt;
  const cutoff = baseline ? now : new Date(Date.parse(s.reviewsAt) - OVERLAP_MS).toISOString();
  const theirs = await a.request(`/${a.proj}/_apis/git/pullrequests?searchCriteria.reviewerId=${me.id}&searchCriteria.status=all&$top=40&${API}`);
  const recent = (p) => p.status === 'active' || (p.status === 'completed' && (p.closedDate || '') > cutoff);
  const looks = [
    ...yours.filter(recent).map((p) => ({ p, mineToo: true })),
    ...(theirs.value || []).filter((p) => p.createdBy?.id !== me.id && recent(p)).map((p) => ({ p, mineToo: false })),
  ];
  const votes = s.votes || {};
  const next = {};
  const out = [];
  let repos = null;
  for (const { p, mineToo } of looks) {
    const k = `${p.repository.id}:${p.pullRequestId}`;
    const snap = JSON.stringify((p.reviewers || []).filter((r) => !r.isContainer).map((r) => [r.id, r.vote]).sort());
    next[k] = snap;
    if (baseline || votes[k] === snap) continue;
    const threads = await a
      .request(`/${a.proj}/_apis/git/repositories/${p.repository.id}/pullRequests/${p.pullRequestId}/threads?${API}`)
      .then((d) => d.value || [])
      .catch(() => null);
    if (!threads) {
      delete next[k];
      continue;
    }
    const found = [];
    let asked = null;
    for (const th of threads) {
      const type = th.properties?.CodeReviewThreadType?.$value;
      if ((th.publishedDate || '') <= cutoff) continue;
      if (type === 'VoteUpdate') {
        const vote = Number(th.properties?.CodeReviewVoteResult?.$value);
        const by = th.comments?.[0]?.author;
        if (!VOTED[vote] || !by) continue;
        // On yours: what reviewers said. On theirs: what you said.
        if (mineToo ? by.id === me.id : by.id !== me.id) continue;
        found.push({ id: `pr-${p.repository.id}-${p.pullRequestId}-vote-${th.id}`, vote, by: person(by), mine: by.id === me.id, at: th.publishedDate });
      } else if (type === 'ReviewersUpdate' && !mineToo) {
        const ids = th.identities || {};
        const added = ids[th.properties?.CodeReviewReviewersUpdatedAddedIdentity?.$value];
        const by = ids[th.properties?.CodeReviewReviewersUpdatedByIdentity?.$value];
        if (idOfIdentity(added) !== me.id || idOfIdentity(by) === me.id) continue;
        asked = { by: { id: idOfIdentity(by), displayName: by?.displayName || 'Someone', uniqueName: '', imageUrl: by?._links?.avatar?.href || '' }, at: th.publishedDate };
      }
    }
    // Named a reviewer when it was opened: no thread says so.
    if (!mineToo && !asked && !votes[k] && p.status === 'active' && (p.creationDate || '') > cutoff) asked = { by: person(p.createdBy), at: p.creationDate };
    if (asked) found.push({ id: `pr-${p.repository.id}-${p.pullRequestId}-asked`, requested: true, vote: 0, by: asked.by, mine: false, at: asked.at });
    if (!found.length) continue;
    if (!repos) repos = new Map((await a.repos().catch(() => [])).map((r) => [r.id, r]));
    const t = s.prs[k] || {
      id: p.pullRequestId,
      repoId: p.repository.id,
      repo: p.repository.name,
      url: `${repos.get(p.repository.id)?.webUrl || `${a.base}/${a.proj}/_git/${encodeURIComponent(p.repository.name)}`}/pullrequest/${p.pullRequestId}`,
      items: await workItemsOf(a, p),
    };
    const base = { ...t, title: p.title, source: branch(p.sourceRefName), target: branch(p.targetRefName) };
    for (const f of found) out.push(prEvent(base, { kind: 'prReview', yours: mineToo, author: person(p.createdBy), ...f }));
  }
  s.votes = next;
  s.reviewsAt = now;
  return out;
}

/** Where your followed pull requests have been deployed, by pull request id: { [id]: { [env]: at } }. `shipping`: Settings'. */
export function reachedEnvs(shipping) {
  const s = load();
  const strict = pathEnvs(shipping);
  const out = {};
  for (const t of Object.values(s?.prs || {})) {
    // Named as their steps once on the path (two environments in a step are one, the first there), the rest left out.
    const m = {};
    for (const [env, at] of Object.entries(t.reached || {})) {
      const by = t.reachedBy?.[env];
      if (strict && !stepOf(shipping, env, by)) continue;
      const k = envLabel(shipping, env, by);
      if (!m[k] || at < m[k]) m[k] = at;
    }
    if (Object.keys(m).length) out[t.id] = m;
  }
  return out;
}

/**
 * Reads your pull requests and recent deployments, and returns the new events (lib/feed.js adds them to the feed).
 * The first check only records where things stand. Skips when the last check was under EVERY_MS ago, unless forced.
 */
export async function checkPullRequests(a, { force = false } = {}) {
  const me = await a.me();
  const key = `${a.cfg.org}|${a.cfg.project}|${me.id}`;
  const now = new Date().toISOString();
  let s = load();
  if (!s || s.key !== key) s = { key, since: now, checkedAt: null, deploysAt: null, latest: {}, prs: {} };
  if (!force && s.checkedAt && Date.now() - Date.parse(s.checkedAt) < EVERY_MS - 30000) return { skipped: true, events: [] };
  const since = Date.parse(s.since);
  const events = [];

  // Your pull requests: new ones to follow, and merges.
  const list = await a.request(`/${a.proj}/_apis/git/pullrequests?searchCriteria.creatorId=${me.id}&searchCriteria.status=all&$top=60&${API}`);
  const followFrom = Date.now() - FOLLOW_DAYS * 86400000;
  const repos = new Map();
  for (const p of list.value || []) {
    const k = `${p.repository.id}:${p.pullRequestId}`;
    let t = s.prs[k];
    if (p.status === 'abandoned' || (!t && p.status === 'completed' && Date.parse(p.closedDate) < followFrom)) {
      delete s.prs[k];
      continue;
    }
    if (!t) {
      if (!repos.size) for (const r of await a.repos().catch(() => [])) repos.set(r.id, r);
      const items = await workItemsOf(a, p);
      t = s.prs[k] = {
        id: p.pullRequestId,
        repoId: p.repository.id,
        repo: p.repository.name,
        url: `${repos.get(p.repository.id)?.webUrl || `${a.base}/${a.proj}/_git/${encodeURIComponent(p.repository.name)}`}/pullrequest/${p.pullRequestId}`,
        items,
        merged: null,
        reached: {},
      };
      // Opened since the watching started (by you, or by Claude for you).
      if (Date.parse(p.creationDate) >= since) {
        Object.assign(t, { title: p.title, source: branch(p.sourceRefName), target: branch(p.targetRefName) });
        events.push(prEvent(t, { id: `pr-${t.repoId}-${t.id}-created`, kind: 'prCreated', by: person(p.createdBy), mine: true, at: p.creationDate, draft: !!p.isDraft }));
      }
    }
    Object.assign(t, { title: p.title, source: branch(p.sourceRefName), target: branch(p.targetRefName), status: p.status });
    if (p.status === 'completed' && !t.merged) {
      t.merged = p.closedDate;
      t.commit = p.lastMergeCommit?.commitId || null;
      if (Date.parse(p.closedDate) >= since) {
        // The list leaves out who completed it, and work items may have been linked since it was opened.
        const [full, items] = await Promise.all([
          a.request(`/${a.proj}/_apis/git/pullrequests/${p.pullRequestId}?${API}`).catch(() => null),
          workItemsOf(a, p),
        ]);
        if (items.length) t.items = items;
        const by = person(full?.closedBy);
        events.push(prEvent(t, { id: `pr-${t.repoId}-${t.id}-merged`, kind: 'prMerged', by, mine: by?.id === me.id, at: t.merged }));
      }
    }
  }
  for (const [k, t] of Object.entries(s.prs)) if (t.merged && Date.parse(t.merged) < followFrom) delete s.prs[k];

  try {
    events.push(...(await reviewEvents(a, me, s, list.value || [], now)));
  } catch (e) {
    console.error('Review check failed:', e.message);
  }

  // Deployments: what each pipeline's stage last deployed, then which of those hold a merged pull request.
  const sh = a.cfg.shipping;
  const isProd = prodTest(sh);
  // With environments on the path, only those count; deployments of one pull request to two in a step are one.
  const counts = (env, pipeline) => !pathEnvs(sh) || !!stepOf(sh, env, pipeline);
  const where = (env, pipeline) => stepOf(sh, env, pipeline)?.id || env;
  const following = Object.values(s.prs).filter((t) => t.commit && !Object.keys(t.reached).some((env) => isProd(env, t.reachedBy?.[env])));
  if (following.length) {
    try {
      // The first check that reads YAML pipelines too looks back as the first check did: what had reached an environment
      // before the last check is where things stand, not news.
      const fresh = s.deployKinds !== 2;
      const quiet = fresh && s.deploysAt ? Math.max(since, Date.parse(s.deploysAt)) : since;
      const from = s.deploysAt && !fresh ? Date.parse(s.deploysAt) - OVERLAP_MS : Date.now() - LOOKBACK_DAYS * 86400000;
      const { list } = await deploymentsSince(a, from);
      // What each pipeline's stage (or YAML pipeline's environment) last deployed. Kept by the stage, not the release.
      for (const k of Object.keys(s.latest)) if (!/^[ry]/.test(k) || Date.parse(s.latest[k].at) < followFrom) delete s.latest[k];
      for (const d of [...list].reverse()) {
        if (s.latest[d.key] && s.latest[d.key].at >= d.at) continue;
        s.latest[d.key] = { at: d.at, repoId: d.repoId, commit: d.commit, branch: d.branch, env: d.env, pipeline: d.pipeline, release: d.release };
      }
      s.deploysAt = now;
      s.deployKinds = 2;
      const deploys = Object.values(s.latest);
      for (const t of following) {
        const byEnv = new Map();
        for (const d of deploys) {
          if (d.repoId !== t.repoId || t.reached[d.env] || !counts(d.env, d.pipeline) || Date.parse(d.at) < Date.parse(t.merged)) continue;
          if (!(await contains(a, t.repoId, t.commit, d.commit))) continue;
          byEnv.set(d.env, [...(byEnv.get(d.env) || []), d]);
        }
        for (const [env, ds] of byEnv) {
          ds.sort((x, y) => x.at.localeCompare(y.at));
          const pipeline = ds[0].pipeline;
          const before = Object.keys(t.reached).some((x) => where(x, t.reachedBy?.[x]) === where(env, pipeline));
          t.reached[env] = ds[0].at;
          // Which pipeline got it there, for a pipeline picked by name in Settings > Shipping.
          t.reachedBy = { ...t.reachedBy, [env]: pipeline };
          // Deployed before the watching started: where it stands, not news. Nor is another environment in a step it's in.
          if (Date.parse(ds[0].at) < quiet || before) continue;
          events.push(
            prEvent(t, {
              id: `pr-${t.repoId}-${t.id}-env-${env}`,
              kind: 'prDeployed',
              // Named as its step was then, should the step be renamed later.
              env: envLabel(sh, env, pipeline),
              pipelines: [...new Set(ds.map((d) => d.pipeline))],
              branch: ds[0].branch,
              release: ds[0].release,
              by: null,
              mine: true,
              at: ds[0].at,
            }),
          );
        }
      }
    } catch (e) {
      // No Release or Build scope: merges are still reported, deployments aren't.
      if (e.code !== 'release_scope' && e.code !== 'scope_missing') console.error('Deployment check failed:', e.message);
    }
  }
  s.checkedAt = now;
  save(s);
  return { skipped: false, events };
}
