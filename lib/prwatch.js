import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

// Your pull requests from review to production, for the bell: an update when one is opened and when it's merged, then one for each
// environment its merge commit first reaches through a classic release pipeline (Dev, then UAT, then Prod). A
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
const DEFS_TTL_MS = 6 * 3600000;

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

/** Production is as far as anything goes: a pull request there is no longer followed. */
const isProd = (env) => /\bprod$/i.test(env);

let defsCache = null;
export async function definitions(a) {
  const key = `${a.cfg.org}|${a.cfg.project}`;
  if (defsCache?.key === key && Date.now() - defsCache.at < DEFS_TTL_MS) return defsCache.defs;
  const defs = await a.releaseDefinitions();
  defsCache = { key, at: Date.now(), defs };
  return defs;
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

/** Where your followed pull requests have been deployed, by pull request id: { [id]: { [env]: at } }. */
export function reachedEnvs() {
  const s = load();
  const out = {};
  for (const t of Object.values(s?.prs || {})) if (Object.keys(t.reached || {}).length) out[t.id] = t.reached;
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
  const following = Object.values(s.prs).filter((t) => t.commit && !Object.keys(t.reached).some(isProd));
  if (following.length) {
    try {
      const envOf = envNamer(await definitions(a));
      const from = s.deploysAt ? Date.parse(s.deploysAt) - OVERLAP_MS : Date.now() - LOOKBACK_DAYS * 86400000;
      const data = await a.vsrm(`deployments?minStartedTime=${new Date(from).toISOString()}&deploymentStatus=succeeded&queryOrder=descending&$top=100&${API}`);
      for (const d of [...(data.value || [])].reverse()) {
        const art = d.release?.artifacts?.find((x) => x.isPrimary) || d.release?.artifacts?.[0];
        const ref = art?.definitionReference || {};
        const commit = ref.sourceVersion?.id;
        const repoId = ref.repository?.id;
        const at = d.completedOn || d.startedOn;
        if (!commit || !repoId || !at) continue;
        const k = `${d.releaseDefinition?.id}:${d.releaseEnvironment?.id ?? d.definitionEnvironmentId}`;
        if (s.latest[k] && s.latest[k].at >= at) continue;
        s.latest[k] = {
          at,
          repoId,
          commit,
          branch: branch(ref.branch?.name || ref.branches?.name),
          env: envOf(d.releaseDefinition?.name, d.releaseEnvironment?.name),
          pipeline: d.releaseDefinition?.name || '',
          release: { id: d.release?.id, name: d.release?.name || '', url: a.releaseUrl(d.release?.id) },
        };
      }
      s.deploysAt = now;
      const deploys = Object.values(s.latest);
      for (const t of following) {
        const byEnv = new Map();
        for (const d of deploys) {
          if (d.repoId !== t.repoId || t.reached[d.env] || Date.parse(d.at) < Date.parse(t.merged)) continue;
          if (!(await contains(a, t.repoId, t.commit, d.commit))) continue;
          byEnv.set(d.env, [...(byEnv.get(d.env) || []), d]);
        }
        for (const [env, ds] of byEnv) {
          ds.sort((x, y) => x.at.localeCompare(y.at));
          t.reached[env] = ds[0].at;
          // Deployed before the watching started: where it stands, not news.
          if (Date.parse(ds[0].at) < since) continue;
          events.push(
            prEvent(t, {
              id: `pr-${t.repoId}-${t.id}-env-${env}`,
              kind: 'prDeployed',
              env,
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
      // No Release scope: merges are still reported, deployments aren't.
      if (e.code !== 'release_scope') console.error('Deployment check failed:', e.message);
    }
  }
  s.checkedAt = now;
  save(s);
  return { skipped: false, events };
}
