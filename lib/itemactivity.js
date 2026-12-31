import { mapLimit } from './ado.js';

// One work item's history for its card's Activity section: Azure DevOps' revisions (created, each change, links added
// and taken away), the Shipping stages its work reached and, for developers, its pull requests, where they were
// deployed and the branches saved for it in Sprint Desk. Comments are on the card already; the card adds them in.

const API = 'api-version=7.1';
const PAGE = 200;
const MAX_REVISIONS = 1000;
const FIELDS_TTL_MS = 6 * 3600000;

// Fields that change alongside others or only for bookkeeping: they'd only repeat what another line says.
const SKIP = new Set([
  'System.Id',
  'System.Rev',
  'System.AuthorizedDate',
  'System.RevisedDate',
  'System.ChangedDate',
  'System.ChangedBy',
  'System.AuthorizedAs',
  'System.PersonId',
  'System.Watermark',
  'System.CommentCount',
  'System.IterationId',
  'System.AreaId',
  'System.NodeName',
  'System.TeamProject',
  'System.History',
  'System.Reason',
  'System.BoardColumn',
  'System.BoardColumnDone',
  'System.BoardLane',
  'System.CreatedDate',
  'System.CreatedBy',
  'System.Parent',
  'System.ExternalLinkCount',
  'System.HyperLinkCount',
  'System.AttachedFileCount',
  'System.RelatedLinkCount',
  'System.RemoteLinkCount',
  'System.IsDeleted',
  'Microsoft.VSTS.Common.StateChangeDate',
  'Microsoft.VSTS.Common.ActivatedDate',
  'Microsoft.VSTS.Common.ActivatedBy',
  'Microsoft.VSTS.Common.ResolvedDate',
  'Microsoft.VSTS.Common.ResolvedBy',
  'Microsoft.VSTS.Common.ClosedDate',
  'Microsoft.VSTS.Common.ClosedBy',
  // Reordering the backlog.
  'Microsoft.VSTS.Common.StackRank',
  'Microsoft.VSTS.Common.BacklogPriority',
]);
const skipped = (ref) => SKIP.has(ref) || /^System\.(Area|Iteration)Level\d+$/.test(ref) || ref.startsWith('WEF_');
// Rich text: a change says it was edited, not what changed.
const TEXT = { 'System.Description': 'description', 'Microsoft.VSTS.Common.AcceptanceCriteria': 'acceptance criteria', 'Microsoft.VSTS.TCM.ReproSteps': 'repro steps' };

const person = (p) => (p ? { id: p.id || '', displayName: p.displayName || 'Someone', uniqueName: p.uniqueName || '', imageUrl: p.imageUrl || p._links?.avatar?.href || '' } : null);
/** An identity as a field holds it: an object, or "Name <email>" text. */
const ident = (v) => (!v ? null : typeof v === 'string' ? { id: '', displayName: v.replace(/\s*<[^>]*>\s*$/, ''), uniqueName: (v.match(/<([^>]+)>/) || [])[1] || '', imageUrl: '' } : person(v));
const leaf = (path) => (path ? String(path).split('\\').pop() : null);
// The project's root iteration, or the team's backlog iteration (`backlog`, lower case), is no sprint at all: the backlog.
const sprintOf = (path, backlog) => (!path ? null : !String(path).includes('\\') || backlog?.has(String(path).toLowerCase()) ? 'the backlog' : leaf(path));
const tagList = (v) => (v ? String(v).split(';').map((t) => t.trim()).filter(Boolean) : []);
const idOfUrl = (url) => Number((url || '').match(/workItems\/(\d+)$/i)?.[1]) || null;
/** A plain value for a field line: text is cut short, identities become names, rich text is null (just "edited"). */
function plain(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'object') return v.displayName || null;
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  const s = String(v);
  if (/<[a-z][^>]*>/i.test(s)) return undefined;
  return s.length > 80 ? `${s.slice(0, 79)}…` : s;
}

/** An artifact link (vstfs:///Git/Ref/<project>%2F<repo>%2FGB<branch>) as { kind, repoId, name }. */
function artifact(url) {
  const m = (url || '').match(/^vstfs:\/\/\/Git\/(Ref|PullRequestId|Commit)\/(.+)$/i);
  if (!m) return null;
  const parts = decodeURIComponent(m[2]).split('/');
  const [, repoId, ...rest] = parts;
  const value = rest.join('/');
  if (m[1].toLowerCase() === 'ref') return { kind: 'branch', repoId, name: value.replace(/^GB/, '') };
  if (m[1].toLowerCase() === 'pullrequestid') return { kind: 'pr', repoId, id: Number(value) };
  return { kind: 'commit', repoId, sha: value };
}

let fieldNames = null;
/** Field display names by reference name ("Microsoft.VSTS.Scheduling.RemainingWork" is "Remaining Work"). */
async function namesOf(a) {
  const key = `${a.cfg.org}|${a.proj}`;
  if (fieldNames?.key === key && Date.now() - fieldNames.at < FIELDS_TTL_MS) return fieldNames.map;
  const data = await a.request(`/${a.proj}/_apis/wit/fields?${API}`).catch(() => null);
  const map = new Map((data?.value || []).map((f) => [f.referenceName, f.name]));
  if (data) fieldNames = { key, at: Date.now(), map };
  return map;
}

/** Every revision, oldest first. */
async function revisions(a, id) {
  const out = [];
  for (let skip = 0; skip < MAX_REVISIONS; skip += PAGE) {
    const page = await a.request(`/${a.proj}/_apis/wit/workItems/${id}/updates?$top=${PAGE}&$skip=${skip}&${API}`);
    out.push(...(page.value || []));
    if ((page.value || []).length < PAGE) break;
  }
  return out;
}

/** What one revision changed, as lines for its entry. */
function changesOf(u, names, backlog) {
  const out = [];
  for (const [ref, ch] of Object.entries(u.fields || {})) {
    if (skipped(ref)) continue;
    const { oldValue: was, newValue: now } = ch;
    if (ref === 'System.State') out.push({ f: 'state', from: was ?? null, to: now ?? null });
    else if (ref === 'System.AssignedTo') out.push({ f: 'assigned', from: ident(was), to: ident(now) });
    else if (ref === 'System.IterationPath') out.push({ f: 'iteration', from: sprintOf(was, backlog), to: sprintOf(now, backlog) });
    else if (ref === 'System.AreaPath') out.push({ f: 'area', from: leaf(was), to: leaf(now) });
    else if (ref === 'System.Title') out.push({ f: 'title', from: was ?? null, to: now ?? null });
    else if (ref === 'System.WorkItemType') out.push({ f: 'type', from: was ?? null, to: now ?? null });
    else if (ref === 'System.Tags') {
      const before = new Set(tagList(was).map((t) => t.toLowerCase()));
      const after = new Set(tagList(now).map((t) => t.toLowerCase()));
      const added = tagList(now).filter((t) => !before.has(t.toLowerCase()));
      const removed = tagList(was).filter((t) => !after.has(t.toLowerCase()));
      if (added.length || removed.length) out.push({ f: 'tags', added, removed });
    } else if (TEXT[ref]) out.push({ f: 'text', name: TEXT[ref], cleared: !now });
    else {
      const from = plain(was);
      const to = plain(now);
      const name = names.get(ref) || ref.split('.').pop();
      if (from === undefined || to === undefined) out.push({ f: 'text', name: name.toLowerCase(), cleared: !now });
      else if (from !== to) out.push({ f: 'field', name, from, to });
    }
  }
  const rel = u.relations || {};
  const commits = { added: [], removed: [] };
  for (const [list, removed] of [
    [rel.added, false],
    [rel.removed, true],
  ]) {
    for (const r of list || []) {
      const wid = idOfUrl(r.url);
      if (r.rel === 'System.LinkTypes.Hierarchy-Reverse' && wid) out.push({ f: 'parent', id: wid, removed });
      else if (r.rel === 'System.LinkTypes.Hierarchy-Forward' && wid) out.push({ f: 'child', id: wid, removed });
      else if (wid) out.push({ f: 'link', id: wid, name: r.attributes?.name || 'Related', removed });
      else if (r.rel === 'AttachedFile') out.push({ f: 'attachment', name: r.attributes?.name || 'a file', removed });
      else if (r.rel === 'Hyperlink') out.push({ f: 'hyperlink', url: r.url, removed });
      else if (r.rel === 'ArtifactLink') {
        const art = artifact(r.url);
        if (art?.kind === 'branch') out.push({ f: 'branch', name: art.name, repoId: art.repoId, removed });
        else if (art?.kind === 'pr') out.push({ f: 'prLink', prId: art.id, removed });
        else if (art?.kind === 'commit') commits[removed ? 'removed' : 'added'].push({ sha: art.sha, repoId: art.repoId });
        else out.push({ f: 'artifact', name: r.attributes?.name || 'a link', removed });
      }
    }
  }
  if (commits.added.length) out.push({ f: 'commits', n: commits.added.length, list: commits.added, removed: false });
  if (commits.removed.length) out.push({ f: 'commits', n: commits.removed.length, list: commits.removed, removed: true });
  return out;
}

const MIN = 60000;
const MAX_COMMITS = 20;

/** The commits linked by hand (the ones quietLinks left): each one's short message and a link to it. */
async function commitDetails(a, events, repoName) {
  const list = events.flatMap((e) => (e.changes || []).filter((c) => c.f === 'commits').flatMap((c) => c.list || []));
  await mapLimit(list.slice(0, MAX_COMMITS), 4, async (c) => {
    const d = await a.request(`/${a.proj}/_apis/git/repositories/${c.repoId}/commits/${c.sha}?${API}`).catch(() => null);
    c.message = (d?.comment || '').split('\n')[0].slice(0, 120) || null;
    c.repo = repoName.get(c.repoId) || null;
    c.url = d?.remoteUrl || (c.repo ? `${a.base}/${a.proj}/_git/${encodeURIComponent(c.repo)}/commit/${c.sha}` : null);
  });
}
/**
 * Azure DevOps links a pull request's commits and its merge commit, and its source branch until a completed pull request
 * deletes it, all by itself. The pull request's own entries say as much, so those lines go: a pull request's link, a
 * commit linked as one opens or merges, and a branch linked and taken away again within minutes.
 */
function quietLinks(events, prs) {
  const merges = events.filter((e) => e.kind === 'prMerged' || e.kind === 'prOpened').map((e) => Date.parse(e.at));
  const near = (at) => merges.some((m) => Math.abs(Date.parse(at) - m) <= 5 * MIN);
  const branchAt = new Map();
  for (const e of events)
    for (const c of e.changes || []) if (c.f === 'branch') branchAt.set(`${c.name}|${c.removed}`, [...(branchAt.get(`${c.name}|${c.removed}`) || []), Date.parse(e.at)]);
  const brief = (c, at) => (branchAt.get(`${c.name}|${!c.removed}`) || []).some((t) => Math.abs(t - Date.parse(at)) <= 15 * MIN);
  for (const e of events) {
    if (!e.changes) continue;
    e.changes = e.changes.filter((c) => !(c.f === 'prLink' && prs[c.prId]) && !(c.f === 'commits' && !c.removed && near(e.at)) && !(c.f === 'branch' && brief(c, e.at)));
  }
}

/**
 * The item's history, newest first. dev: include pull requests, deployments, tracked-branch stages and saved branches.
 * stages: { base, production } branch names (Settings > Branches); saved: the item's saved branches; reached: where your
 * pull requests have been deployed (lib/prwatch.js reachedEnvs); itemStages: lib/stages.js.
 */
export async function itemActivity(a, id, { dev = false, shipping = dev, stages = null, saved = [], reached = {}, itemStages = null, backlogPaths = [] } = {}) {
  const [revs, names] = await Promise.all([revisions(a, id), namesOf(a)]);
  const backlog = new Set(backlogPaths.map((p) => p.toLowerCase()));
  const events = [];
  const prIds = new Set();
  // An update that only adds or removes links keeps the revision number it follows, so updates go by their own id, and
  // only the first one is the item being created.
  for (const [i, u] of revs.entries()) {
    const at = u.fields?.['System.ChangedDate']?.newValue || u.revisedDate;
    if (!at || at.startsWith('9999')) continue;
    const by = person(u.revisedBy);
    if (i === 0) {
      const f = u.fields || {};
      events.push({
        kind: 'created',
        key: `u${u.id}`,
        at: f['System.CreatedDate']?.newValue || at,
        by,
        type: f['System.WorkItemType']?.newValue || null,
        state: f['System.State']?.newValue || null,
        iteration: sprintOf(f['System.IterationPath']?.newValue, backlog),
        assignedTo: ident(f['System.AssignedTo']?.newValue),
      });
      // Links made with the item (its parent, say) are part of creating it.
      const links = changesOf({ relations: u.relations }, names, backlog);
      if (links.length) events.push({ kind: 'update', key: `u${u.id}l`, at, by, changes: links });
    } else {
      const changes = changesOf(u, names, backlog);
      if (changes.length) events.push({ kind: 'update', key: `u${u.id}`, at, by, changes });
    }
    for (const r of u.relations?.added || []) {
      const art = r.rel === 'ArtifactLink' && artifact(r.url);
      if (art?.kind === 'pr') prIds.add(art.id);
    }
  }

  // Titles for the items linked along the way, and names for the repos branches are in.
  const linked = [...new Set(events.flatMap((e) => (e.changes || []).filter((c) => c.id).map((c) => c.id)))];
  const [titles, repos] = await Promise.all([
    linked.length
      ? mapLimit(
          Array.from({ length: Math.ceil(linked.length / 200) }, (_, i) => linked.slice(i * 200, i * 200 + 200)),
          2,
          (chunk) => a.request(`/${a.proj}/_apis/wit/workitems?ids=${chunk.join(',')}&fields=System.Title,System.WorkItemType,System.State&errorPolicy=omit&${API}`).catch(() => null),
        ).then((pages) => new Map(pages.flatMap((p) => (p?.value || []).filter(Boolean)).map((w) => [w.id, { id: w.id, title: w.fields['System.Title'], type: w.fields['System.WorkItemType'], state: w.fields['System.State'] }])))
      : new Map(),
    dev && events.some((e) => (e.changes || []).some((c) => c.f === 'branch' || c.f === 'commits')) ? a.repos().catch(() => []) : [],
  ]);
  const repoName = new Map(repos.map((r) => [r.id, r.name]));
  for (const e of events)
    for (const c of e.changes || []) {
      if (c.id) c.item = titles.get(c.id) || { id: c.id, title: `#${c.id}`, type: null };
      if (c.repoId) c.repo = repoName.get(c.repoId) || null;
    }

  if (dev) {
    // Pull requests: opened, then merged or abandoned (and by whom), then each environment yours reached.
    const prs = prIds.size ? await a.prStatuses([...prIds], { max: 40 }).catch(() => ({})) : {};
    for (const p of Object.values(prs)) {
      const pr = { id: p.id, title: p.title, repo: p.repo, url: p.url, source: p.source, target: p.target };
      if (p.created) events.push({ kind: 'prOpened', key: `pr${p.id}o`, at: p.created, by: p.author, pr });
      if (p.closed && (p.status === 'merged' || p.status === 'abandoned'))
        events.push({ kind: p.status === 'merged' ? 'prMerged' : 'prAbandoned', key: `pr${p.id}c`, at: p.closed, by: p.closedBy || null, pr });
      for (const [env, at] of Object.entries(reached[p.id] || {})) events.push({ kind: 'deployed', key: `pr${p.id}d${env}`, at, env, pr });
    }
    for (const b of saved) if (b.at) events.push({ kind: 'saved', key: `sb${b.label || ''}:${b.name}`, at: b.at, name: b.name, label: b.label || null, claude: b.by === 'claude' });
    quietLinks(events, prs);
    await commitDetails(a, events, repoName);
  } else {
    // Branches, commits and pull requests are developer features.
    for (const e of events) if (e.changes) e.changes = e.changes.filter((c) => !['branch', 'prLink', 'commits', 'artifact'].includes(c.f));
  }
  // How far its work has gone (Settings > Shipping), for anyone who can read code, developer or not; dated when it
  // landed (undated ones are shown on the card's badge instead).
  if (shipping && itemStages && stages?.length) {
    const found = (await itemStages(a, [id], stages, () => saved.map((b) => b.name)).catch(() => ({})))[id] || {};
    for (const st of stages) if (found[st.id]?.at) events.push({ kind: 'stage', key: `sg${st.id}`, at: found[st.id].at, stage: st.id, label: st.label, branches: found[st.id].branches || [] });
  }
  return { events: events.filter((e) => !e.changes || e.changes.length).sort((x, y) => y.at.localeCompare(x.at) || y.key.localeCompare(x.key)) };
}
