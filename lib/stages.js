import fs from 'node:fs';
import path from 'node:path';
import { CACHE_DIR } from './config.js';
import { mapLimit } from './ado.js';

// How far items' work has gone: which of the stages in Settings > Shipping (develop, then production, say) it has
// reached. Tracked by commit, so a merge without a pull request counts, and so does work that reached production
// through another branch (a pull request into staging, then staging merged into prod).
//
// For each tracked branch in each repo, the set of commits in its history (kept on disk, then grown by what each
// push adds) and, from its push log, when each commit landed. An item's work is its merged pull requests' merge
// commits, the commits and branches linked to it, and the branches Sprint Desk saved for it: the item is in a branch
// once any of that is in the branch's history.

const API = 'api-version=7.1';
const FILE = path.join(CACHE_DIR, 'branch-history.json');
// History is read again in full once a day (a force push can take commits away); in between, pushes add to it.
const FULL_MS = 24 * 3600000;
const CHECK_MS = 2 * 60000;
// The push log first read: this far back, at most this many pushes.
const PUSH_DAYS = 180;
const PUSH_MAX = 400;
const ZERO = /^0+$/;

let store = null; // { key, branches: { [repoId|branch]: { repo, branch, head, commits: Set, landed: {}, lastPush, lastPushAt, fullAt, checkedAt } } }
let saveTimer = null;
const syncing = new Map();
const dating = new Map();
const refsCache = new Map();

function load(key) {
  if (store?.key === key) return store;
  const branches = {};
  try {
    const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (d.key === key)
      for (const [k, b] of Object.entries(d.branches || {})) branches[k] = { ...b, commits: new Set(b.commits || []), checkedAt: 0 };
  } catch {
    // None yet: built on first use.
  }
  store = { key, branches };
  return store;
}

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      const out = { key: store.key, branches: {} };
      for (const [k, b] of Object.entries(store.branches)) out.branches[k] = { ...b, commits: [...b.commits], checkedAt: undefined };
      fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(out));
      fs.renameSync(`${FILE}.tmp`, FILE);
    } catch {
      // A cache: written again on the next change.
    }
  }, 3000);
}

/** A repo's branch heads (name -> commit), kept a minute. */
async function refsOf(a, repoId) {
  const hit = refsCache.get(repoId);
  if (hit && Date.now() - hit.at < 60000) return hit.heads;
  const d = await a.request(`/${a.proj}/_apis/git/repositories/${repoId}/refs?filter=heads/&$top=5000&${API}`);
  const heads = new Map((d.value || []).map((r) => [r.name.replace(/^refs\/heads\//, ''), r.objectId]));
  refsCache.set(repoId, { at: Date.now(), heads });
  return heads;
}
const headOf = (heads, name) => heads.get(name) ?? [...heads].find(([n]) => n.toLowerCase() === name.toLowerCase())?.[1];

const commitsQuery = (a, repoId, q) => a.request(`/${a.proj}/_apis/git/repositories/${repoId}/commits?${q}&searchCriteria.$top=20000&${API}`).then((d) => (d.value || []).map((c) => c.commitId));
/** Every commit in a branch's history. */
const history = (a, repoId, branch) =>
  commitsQuery(a, repoId, `searchCriteria.itemVersion.version=${encodeURIComponent(branch)}&searchCriteria.itemVersion.versionType=branch`);
const atCache = new Map();
/** Every commit in a commit's history (what was deployed, say), kept for the last few asked about. */
export function historyAt(a, repoId, commit) {
  const k = `${repoId}:${commit}`;
  if (!atCache.has(k)) {
    if (atCache.size > 30) atCache.delete(atCache.keys().next().value);
    atCache.set(
      k,
      commitsQuery(a, repoId, `searchCriteria.itemVersion.version=${commit}&searchCriteria.itemVersion.versionType=commit`)
        .then((list) => new Set(list))
        .catch((e) => (atCache.delete(k), Promise.reject(e))),
    );
  }
  return atCache.get(k);
}
/** The commits `to` has that `from` hasn't: what a push from one to the other added. */
export const added = (a, repoId, from, to) =>
  commitsQuery(
    a,
    repoId,
    `searchCriteria.itemVersion.version=${from}&searchCriteria.itemVersion.versionType=commit&searchCriteria.compareVersion.version=${to}&searchCriteria.compareVersion.versionType=commit`,
  );

/** Brings a branch's history up to date with its head (at most every 2 minutes); its landing dates follow in the background. */
function sync(a, repo, branch, head) {
  const k = `${repo.id}|${branch}`;
  const st = store.branches[k];
  if (st && st.head === head && Date.now() - st.checkedAt < CHECK_MS && Date.now() - st.fullAt < FULL_MS) return Promise.resolve(st);
  if (syncing.has(k)) return syncing.get(k);
  const run = (async () => {
    let cur = store.branches[k];
    if (!cur || Date.now() - cur.fullAt > FULL_MS) {
      cur = { repo: repo.name, branch, landed: {}, lastPush: 0, lastPushAt: null, ...cur, commits: new Set(await history(a, repo.id, branch)), fullAt: Date.now() };
    } else if (cur.head !== head) {
      const more = await added(a, repo.id, cur.head, head).catch(() => null);
      if (more) for (const c of more) cur.commits.add(c);
      else cur = { ...cur, commits: new Set(await history(a, repo.id, branch)), fullAt: Date.now() };
    }
    cur.head = head;
    cur.checkedAt = Date.now();
    store.branches[k] = cur;
    save();
    datePushes(a, repo, branch, cur);
    return cur;
  })().finally(() => syncing.delete(k));
  syncing.set(k, run);
  return run;
}

/** Reads the branch's new pushes and dates the commits each one added. In the background: the first time is ~a few seconds. */
function datePushes(a, repo, branch, st) {
  const k = `${repo.id}|${branch}`;
  if (dating.has(k)) return;
  const run = (async () => {
    const since = st.lastPushAt ? new Date(Date.parse(st.lastPushAt) - 86400000) : new Date(Date.now() - PUSH_DAYS * 86400000);
    const d = await a.request(
      `/${a.proj}/_apis/git/repositories/${repo.id}/pushes?searchCriteria.refName=${encodeURIComponent(`refs/heads/${branch}`)}&searchCriteria.includeRefUpdates=true&searchCriteria.fromDate=${since.toISOString()}&$top=1000&${API}`,
    );
    const pushes = (d.value || [])
      .filter((p) => p.pushId > (st.lastPush || 0))
      .sort((x, y) => x.pushId - y.pushId)
      .slice(-PUSH_MAX);
    if (!pushes.length) return;
    await mapLimit(pushes, 6, async (p) => {
      const u = (p.refUpdates || []).find((r) => r.name?.toLowerCase() === `refs/heads/${branch}`.toLowerCase()) || p.refUpdates?.[0];
      if (!u || ZERO.test(u.oldObjectId || '') || ZERO.test(u.newObjectId || '')) return;
      for (const c of await added(a, repo.id, u.oldObjectId, u.newObjectId).catch(() => [])) {
        st.commits.add(c);
        if (!st.landed[c] || st.landed[c] > p.date) st.landed[c] = p.date;
      }
    });
    const last = pushes.at(-1);
    st.lastPush = last.pushId;
    st.lastPushAt = last.date;
    save();
  })()
    .catch(() => {})
    .finally(() => dating.delete(k));
  dating.set(k, run);
}

// A pattern like release/* can match a long tail of old branches: each is followed, so only this many per repo.
const MAX_PER_PATTERN = 30;

/** Whether a branch name fits a pattern: the name itself, or with * for any text. Case doesn't matter. */
export function branchMatches(pattern, name) {
  if (!pattern || !name) return false;
  if (!pattern.includes('*')) return pattern.toLowerCase() === name.toLowerCase();
  const re = new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
  return re.test(name);
}

/** The patterns a stage follows in a repo: the repo's own for it, if it has any (an empty one: none), else every repo's. */
export function patternsFor(stage, repoName) {
  const own = (stage.branches || []).filter((b) => b.repo && b.repo.toLowerCase() === String(repoName).toLowerCase());
  return (own.length ? own : (stage.branches || []).filter((b) => !b.repo)).map((b) => b.pattern).filter(Boolean);
}

/**
 * The tracked branches by stage, as found in the project's repos: [{ stage, repo, branch, head }]. stages: Shipping's.
 * With Your repositories set (My team), only those and any a stage names.
 */
async function tracked(a, stages) {
  const out = [];
  const yours = new Set((a.cfg.favoriteRepos || []).map((n) => n.toLowerCase()));
  if (yours.size) for (const st of stages) for (const b of st.branches || []) if (b.repo) yours.add(b.repo.toLowerCase());
  const repos = (await a.repos()).filter((r) => !yours.size || yours.has(r.name.toLowerCase()));
  await mapLimit(repos, 6, async (repo) => {
    const heads = await refsOf(a, repo.id).catch(() => null);
    if (!heads) return;
    for (const stage of stages) {
      const names = new Set();
      for (const pattern of patternsFor(stage, repo.name))
        [...heads.keys()]
          .filter((n) => branchMatches(pattern, n))
          .slice(0, MAX_PER_PATTERN)
          .forEach((n) => names.add(n));
      for (const branch of names) out.push({ stage: stage.id, repo, branch, head: heads.get(branch), heads });
    }
  });
  return out;
}

/**
 * For each item whose work has reached a tracked branch: { [id]: { [stage id]: { at, branches, repos, missing, via, prs } } }.
 * at: the latest known landing (a pull request into the branch: when it closed). via: what got it there (a pull
 * request, a commit, a branch). prs: pull request id -> branch it reached. missing: repos with that stage's branch
 * where the item has merged pull requests but none of its work is there yet ("partly").
 * `stages`: Shipping's ([{ id, branches }]). `savedBranches(id)`: branch names Sprint Desk keeps for an item.
 */
export async function itemStages(a, ids, stages, savedBranches = () => []) {
  const wanted = Object.fromEntries((stages || []).filter((st) => st.branches?.some((b) => b.pattern)).map((st) => [st.id, st]));
  if (!ids.length || !Object.keys(wanted).length) return {};
  load(`${a.cfg.org}|${a.proj}`);
  const [where, raw] = await Promise.all([tracked(a, Object.values(wanted)), a.workItems(ids)]);
  if (!where.length) return {};
  // Repos answer in any order: sorted, so an item reads the same wherever it's asked about.
  where.sort((x, y) => x.repo.name.localeCompare(y.repo.name) || x.branch.localeCompare(y.branch));
  const states = new Map();
  await mapLimit(where, 4, async (w) => states.set(w, await sync(a, w.repo, w.branch, w.head).catch(() => null)));

  const items = raw.map((wi) => {
    const links = (wi.relations || []).filter((r) => r.rel === 'ArtifactLink').map((r) => a.parseArtifact(r.url)).filter(Boolean);
    return { id: wi.id, links, saved: savedBranches(wi.id) };
  });
  // Every linked pull request (closed ones are kept once read), not the 200 a list of marks asks for.
  const prs = await a.prStatuses(items.flatMap((i) => i.links.filter((l) => l.kind === 'pr').map((l) => l.prId)), { max: 3000 });
  const same = (x, y) => String(x || '').toLowerCase() === String(y || '').toLowerCase();

  const out = {};
  for (const item of items) {
    const merged = item.links.filter((l) => l.kind === 'pr').map((l) => prs[l.prId]).filter((p) => p?.status === 'merged');
    const open = item.links.filter((l) => l.kind === 'pr').map((l) => prs[l.prId]).filter((p) => p && (p.status === 'open' || p.status === 'draft'));
    for (const stage of Object.keys(wanted)) {
      const hits = [];
      const reposWithBranch = new Set();
      for (const w of where.filter((x) => x.stage === stage)) {
        const st = states.get(w);
        if (!st) continue;
        reposWithBranch.add(w.repo.name);
        const inIt = (sha) => sha && st.commits.has(sha);
        for (const p of merged.filter((x) => same(x.repoId, w.repo.id))) {
          if (same(p.target, w.branch)) hits.push({ repo: w.repo.name, branch: w.branch, at: p.closed, via: { kind: 'pr', id: p.id } });
          else if (inIt(p.mergeCommit)) hits.push({ repo: w.repo.name, branch: w.branch, at: st.landed[p.mergeCommit] || null, via: { kind: 'pr', id: p.id } });
        }
        for (const l of item.links.filter((x) => x.kind === 'commit' && same(x.repoId, w.repo.id)))
          if (inIt(l.sha)) hits.push({ repo: w.repo.name, branch: w.branch, at: st.landed[l.sha] || null, via: { kind: 'commit', sha: l.sha } });
        const branches = new Set([...item.links.filter((x) => x.kind === 'branch' && same(x.repoId, w.repo.id)).map((x) => x.name), ...item.saved]);
        for (const name of branches) {
          const head = headOf(w.heads, name);
          if (head && !same(name, w.branch) && inIt(head)) hits.push({ repo: w.repo.name, branch: w.branch, at: st.landed[head] || null, via: { kind: 'branch', name } });
        }
      }
      if (!hits.length) continue;
      const repos = [...new Set(hits.map((h) => h.repo))];
      const viaKey = (v) => `${v.kind}:${v.id || v.sha || v.name}`;
      // Pull requests first, newest landing first.
      const rank = { pr: 0, branch: 1, commit: 2 };
      const via = [...new Map(hits.map((h) => [viaKey(h.via), { ...h.via, repo: h.repo, branch: h.branch, at: h.at }])).values()].sort(
        (x, y) => rank[x.kind] - rank[y.kind] || (y.at || '').localeCompare(x.at || '') || (y.id || 0) - (x.id || 0) || viaKey(x).localeCompare(viaKey(y)),
      );
      out[item.id] ||= {};
      out[item.id][stage] = {
        at: hits.map((h) => h.at).filter(Boolean).sort().at(-1) || null,
        branches: [...new Set(hits.map((h) => h.branch))],
        repos,
        missing: [...new Set(merged.map((p) => p.repo))].filter((r) => reposWithBranch.has(r) && !repos.includes(r)),
        open: open.length,
        via: via.slice(0, 8),
        prs: Object.fromEntries(via.filter((v) => v.kind === 'pr').map((v) => [v.id, v.branch])),
      };
    }
  }
  return out;
}
