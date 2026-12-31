import { historyAt } from './stages.js';
import { deploymentsSince, placeOf } from './deploys.js';

// Test environments (Settings > Shipping): where an item's work is deployed right now, off the path to production. A
// pipeline someone runs by hand with a feature branch, say, so testers can see on a card that it's there, and go.
//
// An item is on one while the latest deployment there, in a repository, is of one of its branches (linked to it, its
// pull requests' source branches, or saved for it in Sprint Desk), or has one of its commits in its history (its pull
// requests' merge or source commits, or commits linked to it).

// How far back a test environment's latest deployment is looked for.
const DAYS = 60;
const TTL_MS = 60000;
const cache = new Map();

/** { [id]: [{ test: its id, at, branch, pipeline, release: { name, url }, repo }] }. savedBranches(id): names kept for an item. */
export function onTest(a, ids, shipping, savedBranches = () => []) {
  const tests = (shipping?.tests || []).filter((t) => t.environments?.length || t.pipelines?.length);
  if (!ids.length || !tests.length) return Promise.resolve({});
  const key = `${a.cfg.org}|${a.proj}|${JSON.stringify(tests)}|${JSON.stringify(shipping?.moves || [])}|${[...ids].sort((x, y) => x - y).join(',')}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = (async () => {
    const { list } = await deploymentsSince(a, Date.now() - DAYS * 86400000);
    // The latest deployment to each test environment, by repository (the list is newest first).
    const latest = new Map();
    for (const d of list) {
      const t = placeOf(shipping, d.env, d.pipeline, { tests: true });
      if (!t || !tests.some((x) => x.id === t.id)) continue;
      const k = `${t.id}|${d.repoId}`;
      if (!latest.has(k)) latest.set(k, { ...d, test: t.id });
    }
    if (!latest.size) return {};
    const repos = new Set([...latest.values()].map((d) => d.repoId));

    const raws = await a.workItems(ids);
    const items = raws.map((wi) => ({ id: wi.id, links: (wi.relations || []).filter((r) => r.rel === 'ArtifactLink').map((r) => a.parseArtifact(r.url)).filter(Boolean) }));
    const prs = await a.prStatuses(items.flatMap((i) => i.links.filter((l) => l.kind === 'pr').map((l) => l.prId)), { max: 3000 });
    const lower = (x) => String(x || '').toLowerCase();
    const work = items.map((i) => {
      const mine = i.links.filter((l) => l.kind === 'pr').map((l) => prs[l.prId]).filter((p) => p && p.status !== 'abandoned' && repos.has(p.repoId));
      return {
        id: i.id,
        // [repoId or null (any), name]
        branches: [
          ...i.links.filter((l) => l.kind === 'branch').map((l) => [l.repoId, lower(l.name)]),
          ...mine.map((p) => [p.repoId, lower(p.source)]),
          ...savedBranches(i.id).map((n) => [null, lower(n)]),
        ],
        commits: [
          ...mine.flatMap((p) => [p.mergeCommit, p.sourceCommit].filter(Boolean).map((sha) => [p.repoId, sha])),
          ...i.links.filter((l) => l.kind === 'commit').map((l) => [l.repoId, l.sha]),
        ],
      };
    });
    const out = {};
    for (const d of latest.values()) {
      let history = null;
      for (const w of work) {
        let on = w.branches.some(([repo, name]) => (!repo || repo === d.repoId) && name === lower(d.branch));
        if (!on && w.commits.some(([repo]) => repo === d.repoId)) {
          history ||= await historyAt(a, d.repoId, d.commit).catch(() => new Set());
          on = w.commits.some(([repo, sha]) => repo === d.repoId && history.has(sha));
        }
        if (on) (out[w.id] ||= []).push({ test: d.test, at: d.at, branch: d.branch, pipeline: d.pipeline, release: d.release, repo: d.repo });
      }
    }
    return out;
  })().catch((e) => {
    cache.delete(key);
    throw e;
  });
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 50) cache.delete(cache.keys().next().value);
  return value;
}
