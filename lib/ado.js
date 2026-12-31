import { loadConfig, getPat } from './config.js';
import { findDriveLinks, driveIdFromComment, driveAttachmentComment, decodeEntities } from './links.js';
import { joinTags, splitTags } from './tags.js';

/** WIQL for a title holding every word of `text`, in any order ("save services duplicate"), not just as one phrase. */
function titleHasWords(text) {
  const words = [...new Set(String(text).trim().split(/\s+/).filter(Boolean))].slice(0, 8);
  return `(${words.map((w) => `[System.Title] CONTAINS '${w.replace(/'/g, "''")}'`).join(' AND ')})`;
}

const API = 'api-version=7.1';
const BATCH = 200;
const BACKLOG_MAX = 1000;
// Carry-over looks back this many finished sprints, so a missed sprint change is caught but long-abandoned work isn't.
const CARRY_LOOKBACK = 3;
const CARRY_MAX = 500;
// Children looked up per load to tell when everything under a parent is finished.
const OUTSIDE_MAX = 400;

export class AdoError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const pushCache = new Map();
// The most children markAway looks up for one backlog load.
const AWAY_MAX = 800;
// The most items each of those lists carries, for the hover list.
const AWAY_LIST = 12;
const wikiCache = new Map();
const areaCache = new Map();
const ACTIVITY_TTL_MS = 10 * 60 * 1000;
const ACTIVE_DAYS = 14;
export const ALL_REPOS = '*';
export const FAVORITE_REPOS = '*favorites';
let activityCache = null;
// prStatuses: the project's open pull requests (a minute), and closed ones, which don't change.
let openPrs = null;
const closedPrs = new Map();
let branchNameCache = null;
// The process (types, states, fields) per org and project. It expires so changes made in Azure DevOps reach every
// process, Claude sessions' MCP servers included; Settings > Azure DevOps > Reload picks them up at once.
let typesCache = null;
let typesLoading = null;
const TYPES_TTL_MS = 10 * 60 * 1000;

const MEANING_CATEGORY = { todo: 'Proposed', doing: 'InProgress', parked: 'InProgress', removed: 'Removed' };

/**
 * Applies Settings > Workflow's state meanings to the ADO types: each state keeps its ADO category as `adoCategory`
 * and gets the category its meaning maps to. Done keeps a Resolved or Completed ADO category (Completed otherwise);
 * parked states count as in progress and carry `parked`. A meaning is a string for every type with that state name,
 * or { type: meaning } where the types disagree in ADO. With no meanings saved yet, the older parkedStates list
 * applies, parking any of those states that isn't a not-started one.
 */
export function applyStateMeanings(types, meanings, legacyParked) {
  const park = new Set(meanings ? [] : legacyParked || []);
  const meaningOf = (type, s, ado) => {
    if (!meanings) return park.has(s) && ado !== 'Proposed' ? 'parked' : null;
    const m = meanings[s];
    return (typeof m === 'string' ? m : m?.[type]) || null;
  };
  const state = (type, s, v) => {
    const m = meaningOf(type, s, v.category);
    const out = { ...v, adoCategory: v.category };
    if (m === 'done') out.category = v.category === 'Resolved' || v.category === 'Completed' ? v.category : 'Completed';
    else if (MEANING_CATEGORY[m]) out.category = MEANING_CATEGORY[m];
    if (m === 'parked') out.parked = true;
    return out;
  };
  return Object.fromEntries(Object.entries(types).map(([n, t]) => [n, { ...t, states: Object.fromEntries(Object.entries(t.states).map(([s, v]) => [s, state(n, s, v)])) }]));
}
const typeFieldsCache = new Map();
// Per team; short-lived so a changed "Working with bugs" setting shows up without a restart.
const childTypesCache = new Map();
const CHILD_TYPES_TTL_MS = 5 * 60 * 1000;
const backlogConfigCache = new Map();
export const FINISH_DATE = 'Microsoft.VSTS.Scheduling.FinishDate';
export const REPRO_STEPS = 'Microsoft.VSTS.TCM.ReproSteps';
const DESCRIPTION = 'System.Description';
/** The rich text fields a type's form shows, in order, from the form in its definition (null when it has none). */
const formTexts = (xml) => (xml ? [...new Set([...xml.matchAll(/<Control\b[^>]*\bType="HtmlFieldControl"[^>]*>/g)].map((m) => m[0].match(/\bFieldName="([^"]+)"/)?.[1]).filter(Boolean))] : null);
/**
 * Where a type keeps its main text: Repro Steps when its form shows that and not Description, or Repro Steps first (a
 * Bug, usually); else Description. `t`: the type, from workItemTypes().
 */
export function mainTextField(t) {
  const texts = t?.texts;
  if (!texts?.includes(REPRO_STEPS)) return DESCRIPTION;
  return !texts.includes(DESCRIPTION) || texts.indexOf(REPRO_STEPS) < texts.indexOf(DESCRIPTION) ? REPRO_STEPS : DESCRIPTION;
}
export const PRIORITY = 'Microsoft.VSTS.Common.Priority';
const REMAINING = 'Microsoft.VSTS.Scheduling.RemainingWork';
const ORIGINAL_ESTIMATE = 'Microsoft.VSTS.Scheduling.OriginalEstimate';
// What a split's copy takes from its original, besides the title, area, description, repro steps, tags and the fields
// its type insists on (as the Split! extension does). Not the state, story points or history: those start over.
const COPY_FIELDS = [
  'System.AssignedTo',
  'Microsoft.VSTS.Common.AcceptanceCriteria',
  'Microsoft.VSTS.TCM.SystemInfo',
  PRIORITY,
  'Microsoft.VSTS.Common.Severity',
  'Microsoft.VSTS.Common.ValueArea',
  'Microsoft.VSTS.Common.Activity',
];
const PARENT_LINK = 'System.LinkTypes.Hierarchy-Reverse';
const CHILD_LINK = 'System.LinkTypes.Hierarchy-Forward';
const childOf = (wi) => (wi.relations || []).filter((r) => r.rel === CHILD_LINK).map((r) => Number(r.url.split('/').pop()));

/** Rich text with something in it: words or a picture, not a placeholder ("." where a process requires the field). */
const hasText = (html) => /[\p{L}\p{N}]/u.test(String(html || '').replace(/<[^>]*>/g, ' ').replace(/&\w+;/g, ' ')) || /<img/i.test(html || '');

/**
 * The state an item takes when its type changes: the same name when the new type has it, else the new type's first in
 * the same category (a usual name first, as In Progress over Resolved), else its first.
 */
function sameState(types, from, state, to) {
  const target = types[to].states;
  if (target[state]) return state;
  const cat = types[from]?.states?.[state]?.category;
  const names = Object.keys(target).filter((s) => target[s].category === cat);
  const usual = ['new', 'to do', 'active', 'in progress', 'doing', 'closed', 'done'];
  return names.find((s) => usual.includes(s.toLowerCase())) || names[0] || Object.keys(target)[0];
}
// Story points by process: Story Points (Agile), Effort (Scrum, Basic), Size (CMMI). A type has at most one of them.
export const POINTS_FIELDS = ['Microsoft.VSTS.Scheduling.StoryPoints', 'Microsoft.VSTS.Scheduling.Effort', 'Microsoft.VSTS.Scheduling.Size'];
let tokenCheck = { key: '', ok: false, at: 0 };

/** The token scope a call needs, named as Azure DevOps' token page shows it (see tokenScopes below). */
function scopeFor(url, method) {
  if (/vsrm\.dev\.azure\.com|\/_apis\/release\//i.test(url)) return 'Release (Read)';
  if (/\/_apis\/git\//i.test(url)) return 'Code (Read)';
  if (/\/_apis\/(wiki\/|search\/wikisearchresults)/i.test(url)) return 'Wiki (Read)';
  if (/\/_apis\/wit\//i.test(url)) return method === 'GET' || /\/_apis\/wit\/wiql/i.test(url) ? 'Work Items (Read)' : 'Work Items (Read & Write)';
  if (/\/_apis\/work\//i.test(url)) return 'Work Items (Read)';
  if (/\/_apis\/projects\b/i.test(url)) return 'Project and Team (Read)';
  return '';
}

export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

export class Ado {
  constructor(cfg = loadConfig(), pat = null) {
    this.cfg = cfg;
    this.pat = pat;
    this.base = `https://dev.azure.com/${encodeURIComponent(cfg.org)}`;
    this.proj = encodeURIComponent(cfg.project);
  }

  async request(pathOrUrl, { method = 'GET', body, headers = {}, raw = false } = {}) {
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : this.base + pathOrUrl;
    const auth = 'Basic ' + Buffer.from(':' + (this.pat || getPat())).toString('base64');
    const res = await fetch(url, {
      method,
      body,
      redirect: 'manual',
      headers: {
        Authorization: auth,
        Accept: raw ? '*/*' : 'application/json',
        ...headers,
      },
    });
    // An expired or invalid PAT gets a 203 / 302 to the sign-in page rather than a 401.
    if (res.status === 203 || (res.status >= 300 && res.status < 400) || res.status === 401) {
      // A token missing one scope gets the same answer. Only call it rejected if it fails everywhere,
      // or the page asks for a new token when the fix is adding a scope to this one.
      if (!/\/_apis\/connectionData\b/i.test(url) && (await this.tokenWorks(auth))) {
        const scope = scopeFor(url, method);
        throw Object.assign(
          new AdoError(403, `Your token is missing ${scope ? `the ${scope} scope` : 'a scope this needs'}, or you don't have access. Settings > Azure DevOps shows which scopes it has.`),
          { code: 'scope_missing' },
        );
      }
      throw Object.assign(new AdoError(401, 'Azure DevOps rejected the PAT. It may be expired or revoked.'), { code: 'pat_rejected' });
    }
    if (!res.ok) {
      let msg = `${res.status} ${res.statusText}`;
      try {
        const j = await res.json();
        if (j.message) msg = j.message;
      } catch {}
      throw new AdoError(res.status, msg);
    }
    if (raw) return res;
    return res.json();
  }

  /** Whether the token works at all: connectionData needs no scope. Remembered for a minute per organization and token. */
  async tokenWorks(auth) {
    const key = this.base + ' ' + auth;
    if (tokenCheck.key === key && Date.now() - tokenCheck.at < 60 * 1000) return tokenCheck.ok;
    let ok = false;
    try {
      const res = await fetch(`${this.base}/_apis/connectionData`, { redirect: 'manual', headers: { Authorization: auth, Accept: 'application/json' } });
      ok = res.status === 200;
    } catch {}
    tokenCheck = { key, ok, at: Date.now() };
    return ok;
  }

  teamPath(team) {
    return `/${this.proj}/${encodeURIComponent(team || this.cfg.team)}`;
  }

  webUrl(id) {
    return `${this.base}/${this.proj}/_workitems/edit/${id}`;
  }

  async me() {
    const data = await this.request('/_apis/connectionData');
    const u = data.authenticatedUser || {};
    return {
      id: u.id,
      displayName: u.providerDisplayName,
      uniqueName: u.properties?.Account?.$value || '',
    };
  }

  async teams() {
    const mine = await this.request(`/_apis/projects/${this.proj}/teams?$mine=true&$top=500&${API}`);
    if (mine.value?.length) return mine.value.map((t) => ({ id: t.id, name: t.name, mine: true }));
    const all = await this.request(`/_apis/projects/${this.proj}/teams?$top=500&${API}`);
    return all.value.map((t) => ({ id: t.id, name: t.name, mine: false }));
  }

  vsrm(pathAndQuery) {
    return this.request(`https://vsrm.dev.azure.com/${encodeURIComponent(this.cfg.org)}/${this.proj}/_apis/release/${pathAndQuery}`).catch((e) => {
      // The same token works everywhere else, so a 401 here means the scope is missing, not that the token died.
      if (e.status === 401 || e.status === 403) {
        throw Object.assign(new AdoError(403, 'Your token cannot read release pipelines. Add the "Release (Read)" scope to it in Azure DevOps.'), { code: 'release_scope' });
      }
      throw e;
    });
  }

  async releaseDefinitions() {
    const data = await this.vsrm(`definitions?$top=1000&${API}`);
    return (data.value || []).map((d) => ({ id: d.id, name: d.name, path: d.path || '\\' })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Recent classic release pipeline runs, optionally for one pipeline. Needs the PAT's "Release (Read)" scope. */
  async releases({ definitionId, top = 60 } = {}) {
    const def = Number(definitionId) > 0 ? `definitionId=${Number(definitionId)}&` : '';
    const data = await this.vsrm(`releases?${def}$top=${top}&$expand=environments&${API}`);
    return (data.value || []).map((r) => ({
      id: r.id,
      name: r.name,
      number: (r.name.match(/(\d+)\s*$/) || [])[1] || r.name,
      definition: r.releaseDefinition?.name || '',
      createdOn: r.createdOn,
      environments: (r.environments || []).map((e) => ({ name: e.name, status: e.status })),
    }));
  }

  releaseUrl(id) {
    return `${this.base}/${this.proj}/_releaseProgress?releaseId=${id}&_a=release-pipeline-progress`;
  }

  /**
   * WIQL condition limiting results to a team's area paths (its "team field values"), or '' when the team
   * has none or isn't known. Cached for 10 minutes.
   */
  async areaClause(team) {
    if (!team) return '';
    const parts = (await this.teamAreas(team)).map((v) => `[System.AreaPath] ${v.includeChildren ? 'UNDER' : '='} '${v.value.replace(/'/g, "''")}'`);
    return parts.length ? ` AND (${parts.join(' OR ')})` : '';
  }

  /** The team's area paths ([{ value, includeChildren }]), or [] when it doesn't go by area. Cached for 10 minutes. */
  async teamAreas(team) {
    const hit = areaCache.get(team);
    if (hit && hit.at > Date.now() - ACTIVITY_TTL_MS) return hit.values;
    const res = await this.request(`/${this.proj}/${encodeURIComponent(team)}/_apis/work/teamsettings/teamfieldvalues?${API}`).catch(() => null);
    const values = res?.field?.referenceName === 'System.AreaPath' ? res.values || [] : [];
    areaCache.set(team, { at: Date.now(), values });
    return values;
  }

  /**
   * Where an item shows in the Tree: the team (of the ones the team picker offers) whose area holds it most closely,
   * `current` when that's a tie, and that team's sprint it's in, or 'backlog'. { team, iteration }.
   */
  async placeOf(id, current) {
    const [wi] = await this.workItems([Number(id)]);
    if (!wi) throw new AdoError(404, `Work item ${id} not found.`);
    const area = (wi.fields['System.AreaPath'] || '').toLowerCase();
    const path = (wi.fields['System.IterationPath'] || '').toLowerCase();
    const teams = (await this.teams()).map((t) => t.name).sort((a, b) => (b === current) - (a === current));
    let best = { team: current, score: -1 };
    for (const team of teams) {
      for (const v of await this.teamAreas(team)) {
        const val = v.value.toLowerCase();
        const holds = area === val || (v.includeChildren && area.startsWith(`${val}\\`));
        if (holds && val.length > best.score) best = { team, score: val.length };
      }
    }
    const its = best.team ? await this.iterations(best.team).catch(() => []) : [];
    return { team: best.team, iteration: its.find((i) => i.path?.toLowerCase() === path)?.id || 'backlog' };
  }

  /** The team's backlog iteration (where unscheduled work sits) and default area. */
  async teamSettings(team) {
    const t = encodeURIComponent(team || this.cfg.team);
    const [settings, areas] = await Promise.all([
      this.request(`/${this.proj}/${t}/_apis/work/teamsettings?${API}`),
      this.request(`/${this.proj}/${t}/_apis/work/teamsettings/teamfieldvalues?${API}`).catch(() => null),
    ]);
    // The settings give the path below the project ("\YourTeam" for YourProject\YourTeam), and an empty one for the project root.
    const rel = settings.backlogIteration?.path;
    const configured = rel ? (rel.startsWith('\\') ? `${this.cfg.project}${rel}` : rel) : settings.backlogIteration?.name || this.cfg.project;
    let backlogIteration = configured;
    // Teams often leave the backlog at the project root even though their unscheduled work sits in the team's
    // own iteration node (e.g. Project\Team above Project\Team\Sprints\...), so prefer that node for new and moved
    // work. Other teams keep their unscheduled work at the root and only their sprints in a folder (Project vs
    // Project\Team\Sprint 1), so the backlog view reads both: backlogPaths.
    if (!backlogIteration.includes('\\')) {
      const its = await this.iterations(team).catch(() => []);
      const root = its.find((i) => i.path?.includes('\\'))?.path.split('\\').slice(0, 2).join('\\');
      if (root) backlogIteration = root;
    }
    return { backlogIteration, backlogPaths: [...new Set([backlogIteration, configured])], defaultArea: areas?.defaultValue || this.cfg.project };
  }

  /**
   * The types the team's backlogs let go directly under each type, the usual one first: each backlog level takes the
   * level below it (Epics > Features > Stories > Tasks), as the + on a backlog row offers. Where Bugs sit follows the
   * team's "Working with bugs" setting (Team configuration): beside stories, beside tasks, or nowhere when it's off.
   */
  async childTypes(team) {
    const t = team || this.cfg.team;
    const key = `${this.cfg.org}|${this.proj}|${t}`;
    const hit = childTypesCache.get(key);
    if (hit && Date.now() - hit.at < CHILD_TYPES_TTL_MS) return hit.value;
    const cfg = await this.backlogConfiguration(t);
    const names = (level) => {
      const all = (level?.workItemTypes || []).map((w) => w.name);
      const first = level?.defaultWorkItemType?.name;
      return first && all.includes(first) ? [first, ...all.filter((n) => n !== first)] : all;
    };
    const levels = [...(cfg.portfolioBacklogs || [])].sort((a, b) => b.rank - a.rank).map(names);
    levels.push(names(cfg.requirementBacklog), names(cfg.taskBacklog));
    const value = {};
    levels.forEach((types, i) => {
      const below = levels[i + 1];
      if (below?.length) for (const type of types) value[type] = below;
    });
    childTypesCache.set(key, { at: Date.now(), value });
    return value;
  }

  /** The team's backlog levels (Epics, Features, Stories, Tasks) and their types, cached for a few minutes. */
  async backlogConfiguration(team) {
    const t = team || this.cfg.team;
    const key = `${this.cfg.org}|${this.proj}|${t}`;
    const hit = backlogConfigCache.get(key);
    if (hit && Date.now() - hit.at < CHILD_TYPES_TTL_MS) return hit.value;
    const value = await this.request(`/${this.proj}/${encodeURIComponent(t)}/_apis/work/backlogconfiguration?${API}`);
    backlogConfigCache.set(key, { at: Date.now(), value });
    return value;
  }

  /**
   * The team's Stories backlog (the requirement level) in its order, as the backlog's Order column numbers it. Azure
   * DevOps orders it itself: most items have no Stack Rank value to sort by.
   */
  async backlogOrder(team) {
    const t = team || this.cfg.team;
    const level = (await this.backlogConfiguration(t)).requirementBacklog;
    if (!level) return { name: '', ids: [] };
    const r = await this.request(`/${this.proj}/${encodeURIComponent(t)}/_apis/work/backlogs/${encodeURIComponent(level.id)}/workItems?${API}`);
    return { name: level.name, ids: (r.workItems || []).map((w) => w.target?.id).filter(Boolean) };
  }

  /** Why `type` can't go under `parentType` in the team's backlog, or null when it can. */
  async childTypeProblem(team, parentType, type) {
    const allowed = (await this.childTypes(team))[parentType] || [];
    if (allowed.includes(type)) return null;
    const a = (word) => `${/^[aeio]/i.test(word) ? 'an' : 'a'} ${word}`; // "a User Story", "an Epic"
    const instead = allowed.length ? ` Under ${a(parentType)} it takes ${allowed.join(' or ')}.` : ` Nothing goes under ${a(parentType)} there.`;
    const bugs = type === 'Bug' ? ' Where Bugs go is the team\'s "Working with bugs" setting (Team configuration).' : '';
    const sentence = a(type);
    return `${sentence[0].toUpperCase()}${sentence.slice(1)} can't go under ${a(parentType)} in ${team || this.cfg.team}'s backlog.${instead}${bugs}`;
  }

  /** Every type on the team's backlog levels (Epics down to Tasks), for an item made without a parent. */
  async backlogTypes(team) {
    const levels = await this.childTypes(team);
    return [...new Set([...Object.keys(levels), ...Object.values(levels).flat()])];
  }

  /**
   * The open items of these types in the team's area, most recently changed first, with their parents' path: the
   * parents a new item can go under.
   */
  async openOfTypes(team, typeNames, top = 300) {
    const types = await this.workItemTypes();
    const want = typeNames.filter((n) => types[n]);
    if (!want.length) return [];
    const ended = (c) => c === 'Completed' || c === 'Removed';
    // State names mean different things per type: WIQL drops only those closed for every one of these types.
    const cats = new Map();
    for (const n of want) for (const [name, st] of Object.entries(types[n].states)) cats.set(name, [...(cats.get(name) || []), st.category]);
    const q = (v) => `'${v.replace(/'/g, "''")}'`;
    const closed = [...cats].filter(([, c]) => c.every(ended)).map(([name]) => q(name));
    const res = await this.wiql(
      `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.WorkItemType] IN (${want.map(q).join(', ')})${closed.length ? ` AND [System.State] NOT IN (${closed.join(', ')})` : ''}${await this.areaClause(team || this.cfg.team)} ORDER BY [System.ChangedDate] DESC`,
      top,
    );
    const ids = (res.workItems || []).map((w) => w.id).slice(0, top);
    if (!ids.length) return [];
    return (await this.summaries(ids))
      .filter((i) => !ended(types[i.type]?.states[i.state]?.category))
      .map((i) => ({ id: i.id, type: i.type, title: i.title, state: i.state, path: i.path }));
  }

  /**
   * Creates (or with validateOnly, only checks) one work item. parentId links it under an existing item.
   * fields: extra { referenceName: value } pairs, e.g. Task estimate and category. relations: more links to add (a
   * copy's attachments, say). formats: { referenceName: 'Markdown' } for multiline fields written in Markdown.
   */
  async createWorkItem({ type, title, description, reproSteps, parentId, areaPath, iterationPath, assignedTo, fields = {}, relations = [], formats = {} }, { validateOnly = false } = {}) {
    const ops = [
      { op: 'add', path: '/fields/System.Title', value: title },
      { op: 'add', path: '/fields/System.AreaPath', value: areaPath },
      { op: 'add', path: '/fields/System.IterationPath', value: iterationPath },
    ];
    // The text goes where the type's form shows it: Repro Steps on a Bug whose form has no Description, say.
    const t = (await this.workItemTypes())[type];
    const intoRepro = description && !reproSteps && mainTextField(t) === REPRO_STEPS && !t?.required?.includes(DESCRIPTION);
    if (description && !intoRepro) ops.push({ op: 'add', path: '/fields/System.Description', value: description });
    // Repro Steps is its own field, never a copy of the description: real steps when there are some, else "." where the
    // process insists on it (Bugs, often), else left empty.
    if (reproSteps || intoRepro) ops.push({ op: 'add', path: `/fields/${REPRO_STEPS}`, value: reproSteps || description });
    else if (t?.required?.includes(REPRO_STEPS)) ops.push({ op: 'add', path: `/fields/${REPRO_STEPS}`, value: '.' });
    if (assignedTo) ops.push({ op: 'add', path: '/fields/System.AssignedTo', value: assignedTo });
    for (const [k, v] of Object.entries(fields)) ops.push({ op: 'add', path: `/fields/${k}`, value: v });
    for (const [k, v] of Object.entries(formats)) ops.push({ op: 'add', path: `/multilineFieldsFormat/${k}`, value: v });
    if (parentId) {
      ops.push({ op: 'add', path: '/relations/-', value: { rel: 'System.LinkTypes.Hierarchy-Reverse', url: `${this.base}/${this.proj}/_apis/wit/workItems/${parentId}` } });
    }
    for (const r of relations) ops.push({ op: 'add', path: '/relations/-', value: r });
    const wi = await this.request(`/${this.proj}/_apis/wit/workitems/$${encodeURIComponent(type)}?${validateOnly ? 'validateOnly=true&' : ''}${API}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json-patch+json' },
      body: JSON.stringify(ops),
    });
    return validateOnly ? { valid: true } : this.summarize(wi, null);
  }

  /**
   * Sets fields ({ referenceName: value }) on one work item, or with validateOnly only checks the change.
   * parent: { from: relationIndex | null, to: id } swaps the item's parent link.
   */
  async updateWorkItem(id, fields, { validateOnly = false, parent } = {}) {
    const ops = Object.entries(fields).map(([k, v]) => ({ op: 'add', path: `/fields/${k}`, value: v }));
    if (parent) {
      if (parent.from != null) ops.push({ op: 'remove', path: `/relations/${parent.from}` });
      ops.push({ op: 'add', path: '/relations/-', value: { rel: 'System.LinkTypes.Hierarchy-Reverse', url: `${this.base}/${this.proj}/_apis/wit/workItems/${parent.to}` } });
    }
    const wi = await this.request(`/${this.proj}/_apis/wit/workitems/${id}?${validateOnly ? 'validateOnly=true&' : ''}${API}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json-patch+json' },
      body: JSON.stringify(ops),
    });
    return this.summarize(wi, null);
  }

  /**
   * Sets an item's title and/or description. With rev, refused (409) when the item changed since that revision, so
   * an edit never overwrites someone else's. A Markdown description is saved as Markdown, anything else as HTML.
   */
  /** A title and/or a text (`field`: Description, or Repro Steps), guarded by the revision it was based on. */
  async setText(id, { title, description, field = DESCRIPTION, markdown = false }, { rev } = {}) {
    if (field !== DESCRIPTION && field !== REPRO_STEPS) throw new AdoError(400, 'That field is not text that can be edited here.');
    const ops = [];
    if (rev != null) ops.push({ op: 'test', path: '/rev', value: rev });
    if (title != null) ops.push({ op: 'add', path: '/fields/System.Title', value: title });
    if (description != null) {
      ops.push({ op: 'add', path: `/fields/${field}`, value: description });
      if (markdown) ops.push({ op: 'add', path: `/multilineFieldsFormat/${field}`, value: 'Markdown' });
    }
    let wi;
    try {
      wi = await this.request(`/${this.proj}/_apis/wit/workitems/${id}?${API}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json-patch+json' },
        body: JSON.stringify(ops),
      });
    } catch (e) {
      // A failed test comes back as a precondition failure (412) or a 400 naming the revision (TF401289).
      if (rev != null && (e.status === 412 || /TF401289|\brev(ision)?\b|test operation/i.test(e.message || ''))) throw new AdoError(409, 'Someone changed this item in Azure DevOps since you opened it.');
      throw e;
    }
    return {
      ...this.summarize(wi, null),
      rev: wi.rev,
      description: wi.fields[DESCRIPTION] || '',
      descriptionFormat: String(wi.multilineFieldsFormat?.[DESCRIPTION] || 'html').toLowerCase(),
      reproSteps: wi.fields[REPRO_STEPS] || '',
      reproFormat: String(wi.multilineFieldsFormat?.[REPRO_STEPS] || 'html').toLowerCase(),
    };
  }

  async addComment(id, html) {
    return this.request(`/${this.proj}/_apis/wit/workItems/${id}/comments?api-version=7.1-preview.4`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: html }),
    });
  }

  async setIteration(id, iterationPath) {
    const wi = await this.request(`/${this.proj}/_apis/wit/workitems/${id}?${API}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json-patch+json' },
      body: JSON.stringify([{ op: 'add', path: '/fields/System.IterationPath', value: iterationPath }]),
    });
    return this.summarize(wi, null);
  }

  /** Assigns to a person by uniqueName (their sign-in email), or unassigns with an empty value. */
  async setAssignee(id, uniqueName) {
    const wi = await this.request(`/${this.proj}/_apis/wit/workitems/${id}?${API}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json-patch+json' },
      body: JSON.stringify([{ op: 'add', path: '/fields/System.AssignedTo', value: uniqueName || '' }]),
    });
    return this.summarize(wi, null);
  }

  /** Sets Priority (1 urgent to 4 nice to have). Types without the field get a clear error rather than Azure DevOps'. */
  async setPriority(id, priority) {
    const [cur] = await this.workItems([id]);
    if (!cur) throw new AdoError(404, `#${id} not found`);
    const type = cur.fields['System.WorkItemType'];
    if (!(await this.typeFields(type)).has(PRIORITY)) throw new AdoError(400, `A ${type} has no Priority field`);
    const wi = await this.request(`/${this.proj}/_apis/wit/workitems/${id}?${API}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json-patch+json' },
      body: JSON.stringify([{ op: 'add', path: `/fields/${PRIORITY}`, value: priority }]),
    });
    return { id: wi.id, priority: wi.fields[PRIORITY] ?? null, changedDate: wi.fields['System.ChangedDate'] };
  }

  /**
   * Moves an item under another (`to`), or out from under its parent with null. The new parent must be a type the
   * team's backlog takes directly above this one.
   */
  async setParent(id, to, team) {
    const [wi] = await this.workItems([id]);
    if (!wi) throw new AdoError(404, `#${id} not found`);
    const type = wi.fields['System.WorkItemType'];
    const at = (wi.relations || []).findIndex((r) => r.rel === 'System.LinkTypes.Hierarchy-Reverse');
    const current = at >= 0 ? Number(wi.relations[at].url.split('/').pop()) : null;
    if (current === (to || null)) return this.summarize(wi, null);
    if (to) {
      if (to === id) throw new AdoError(400, "An item can't go under itself");
      const [p] = await this.workItems([to]);
      if (!p) throw new AdoError(404, `#${to} not found`);
      const problem = await this.childTypeProblem(team, p.fields['System.WorkItemType'], type);
      if (problem) throw new AdoError(400, problem);
    }
    const ops = [];
    if (at >= 0) ops.push({ op: 'remove', path: `/relations/${at}` });
    if (to) ops.push({ op: 'add', path: '/relations/-', value: { rel: 'System.LinkTypes.Hierarchy-Reverse', url: `${this.base}/${this.proj}/_apis/wit/workItems/${to}` } });
    const updated = await this.request(`/${this.proj}/_apis/wit/workitems/${id}?${API}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json-patch+json' },
      body: JSON.stringify(ops),
    });
    return this.summarize(updated, null);
  }

  /**
   * Changes an item's type in place (a Bug into a Task, say), keeping its number. state: one the new type has, else it
   * keeps its state's name or category (sameState). parent: an id, or null for none, when its parent can't take the new
   * type; left out, the parent stays. Fields the new type insists on and the item lacks are filled as creating one
   * would, and Repro Steps become the description when it has none, so the text stays on the new type's form. Azure
   * DevOps Services only: Server refuses the change.
   */
  async changeType(id, to, { state, parent, team } = {}) {
    const types = await this.adoTypes();
    if (!types[to]) throw new AdoError(400, `There's no ${to} type in this project`);
    const [wi] = await this.workItems([id]);
    if (!wi) throw new AdoError(404, `#${id} not found`);
    const f = wi.fields;
    const from = f['System.WorkItemType'];
    const ops = [];
    const set = (k, v) => ops.push({ op: 'add', path: `/fields/${k}`, value: v });
    if (from !== to) set('System.WorkItemType', to);
    set('System.State', state && types[to].states[state] ? state : sameState(types, from, f['System.State'], to));
    const required = types[to].required || [];
    // The text follows to where the new type's form shows it.
    const toRepro = mainTextField(types[to]) === REPRO_STEPS;
    if (!f['System.Description'] && hasText(f[REPRO_STEPS]) && !toRepro) set('System.Description', f[REPRO_STEPS]);
    else if (!f['System.Description'] && required.includes('System.Description')) set('System.Description', '.');
    if (!hasText(f[REPRO_STEPS]) && toRepro && hasText(f['System.Description'])) set(REPRO_STEPS, f['System.Description']);
    else if (!f[REPRO_STEPS] && required.includes(REPRO_STEPS)) set(REPRO_STEPS, '.');
    const cat = this.cfg.taskCategoryField;
    if (cat && required.includes(cat) && !f[cat] && this.cfg.taskCategories?.length) set(cat, this.cfg.taskCategories[0]);
    if (parent !== undefined) {
      const at = (wi.relations || []).findIndex((r) => r.rel === PARENT_LINK);
      const current = at >= 0 ? Number(wi.relations[at].url.split('/').pop()) : null;
      if (parent) {
        if (parent === id) throw new AdoError(400, "An item can't go under itself");
        const [p] = await this.workItems([parent]);
        if (!p) throw new AdoError(404, `#${parent} not found`);
        const problem = await this.childTypeProblem(team, p.fields['System.WorkItemType'], to);
        if (problem) throw new AdoError(400, problem);
      }
      if ((parent || null) !== current) {
        if (at >= 0) ops.push({ op: 'remove', path: `/relations/${at}` });
        if (parent) ops.push({ op: 'add', path: '/relations/-', value: { rel: PARENT_LINK, url: `${this.base}/${this.proj}/_apis/wit/workItems/${parent}` } });
      }
    }
    const updated = await this.request(`/${this.proj}/_apis/wit/workitems/${id}?${API}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json-patch+json' },
      body: JSON.stringify(ops),
    });
    return this.summarize(updated, null);
  }

  /** Puts an item under `parentId` (out from under its old parent) and, with iterationPath, into that sprint, in one change. */
  async moveUnder(id, parentId, iterationPath) {
    const [wi] = await this.workItems([id]);
    if (!wi) throw new AdoError(404, `#${id} not found`);
    const at = (wi.relations || []).findIndex((r) => r.rel === PARENT_LINK);
    const ops = [];
    if (at >= 0) ops.push({ op: 'remove', path: `/relations/${at}` });
    if (parentId) ops.push({ op: 'add', path: '/relations/-', value: { rel: PARENT_LINK, url: `${this.base}/${this.proj}/_apis/wit/workItems/${parentId}` } });
    if (iterationPath) ops.push({ op: 'add', path: '/fields/System.IterationPath', value: iterationPath });
    await this.request(`/${this.proj}/_apis/wit/workitems/${id}?${API}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json-patch+json' },
      body: JSON.stringify(ops),
    });
  }

  /**
   * A new item like `wi` (what COPY_FIELDS lists, its attachments, the fields its type insists on, tags unless
   * tags is false) titled `title`, in iterationPath, under parentId, and linked as Related to `related` when given.
   * An open Task's remaining work comes along as the copy's estimate.
   */
  async copyItem(wi, { title, iterationPath, parentId, related, tags = true }) {
    const f = wi.fields;
    const type = f['System.WorkItemType'];
    const types = await this.adoTypes();
    const keep = new Set([...COPY_FIELDS, ...(types[type]?.required || []).filter((k) => !k.startsWith('System.') && k !== REPRO_STEPS), this.cfg.taskCategoryField].filter(Boolean));
    if (tags) keep.add('System.Tags');
    const fields = {};
    for (const k of keep) {
      const v = f[k];
      if (v == null || v === '') continue;
      // A person comes back as an identity; it's written as their sign-in name.
      fields[k] = typeof v === 'object' ? v.uniqueName || v.displayName : v;
    }
    const left = Number(f[REMAINING]) || 0;
    const open = !['Completed', 'Removed'].includes(types[type]?.states?.[f['System.State']]?.category);
    if (open && left > 0) {
      fields[REMAINING] = left;
      fields[ORIGINAL_ESTIMATE] = left;
    }
    const relations = (wi.relations || []).filter((r) => r.rel === 'AttachedFile').map((r) => ({ rel: 'AttachedFile', url: r.url, attributes: { comment: r.attributes?.comment || '' } }));
    if (related) relations.push({ rel: 'System.LinkTypes.Related', url: `${this.base}/${this.proj}/_apis/wit/workItems/${related}` });
    const markdown = String(wi.multilineFieldsFormat?.['System.Description'] || '').toLowerCase() === 'markdown';
    return this.createWorkItem({
      type,
      title: String(title || f['System.Title']).trim().slice(0, 255),
      description: f['System.Description'] || undefined,
      reproSteps: f[REPRO_STEPS] || undefined,
      parentId,
      areaPath: f['System.AreaPath'],
      iterationPath,
      fields,
      relations,
      formats: markdown && f['System.Description'] ? { 'System.Description': 'Markdown' } : {},
    });
  }

  /**
   * Splits an item into a sprint, as the Split! extension does: a copy of it (titled `title`) lands in `iteration` (a
   * path, or "backlog") under the same parent, linked to it as Related. Each of its children, by `children` ([{ id,
   * action: 'copy' | 'move' | 'leave', title, close }]), is copied under the copy (titled `title`), moved there
   * (keeping its number, into the sprint too, with its open work: bringAlong) or left; a moved or left child given a
   * different `title` is renamed. `close` (a state, or null) finishes the original; a child's `close` finishes it,
   * unless it was moved. `note` comments on both: "split from" on the copy, "split into" on the original. Returns what
   * was done, for undoSplit. A failure part way undoes what was done, then fails (a comment failing doesn't).
   */
  async split(id, { team, iteration, title, close, tags = true, note = true, children = [] }) {
    const t = team || this.cfg.team;
    const [src] = await this.workItems([id]);
    if (!src) throw new AdoError(404, `#${id} not found`);
    const path = !iteration || iteration === 'backlog' ? (await this.teamSettings(t)).backlogIteration : String(iteration);
    const kidIds = new Set(childOf(src));
    const plan = children.filter((c) => kidIds.has(Number(c.id)) && ['copy', 'move', 'leave'].includes(c.action));
    const kids = new Map((plan.length ? await this.workItems(plan.map((c) => Number(c.id))) : []).map((w) => [w.id, w]));
    const types = await this.adoTypes();
    const finished = (w) => ['Completed', 'Removed'].includes(types[w.fields['System.WorkItemType']]?.states?.[w.fields['System.State']]?.category);
    const done = { id, created: [], moved: [], retimed: [], renamed: [], closed: [] };
    let copy;
    try {
      copy = await this.copyItem(src, { title, iterationPath: path, parentId: src.fields['System.Parent'] || null, related: id, tags });
      done.created.push(copy.id);
      for (const c of plan) {
        const w = kids.get(Number(c.id));
        if (!w) continue;
        if (c.action === 'copy') done.created.push((await this.copyItem(w, { title: c.title, iterationPath: path, parentId: copy.id, tags })).id);
        // A moved or left child keeps its number; a title given for it renames it.
        const was = w.fields['System.Title'];
        if (c.action !== 'copy' && c.title && c.title !== was) {
          await this.updateWorkItem(w.id, { 'System.Title': String(c.title).slice(0, 255) });
          done.renamed.push({ id: w.id, title: was });
        }
        if (c.action === 'move') {
          await this.moveUnder(w.id, copy.id, path);
          done.moved.push({ id: w.id, parentId: id, iterationPath: w.fields['System.IterationPath'] });
          await this.bringAlong(w, path, finished, done.retimed);
        } else if (c.close && !finished(w)) {
          await this.setState(w.id, String(c.close));
          // A copy took over its remaining work: the closed original no longer counts it.
          const left = c.action === 'copy' ? Number(w.fields[REMAINING]) || 0 : 0;
          if (left > 0) await this.updateWorkItem(w.id, { [REMAINING]: 0 });
          done.closed.push({ id: w.id, state: w.fields['System.State'], ...(left > 0 ? { remaining: left } : {}) });
        }
      }
      if (close && !finished(src)) {
        await this.setState(id, String(close));
        done.closed.push({ id, state: src.fields['System.State'] });
      }
    } catch (e) {
      const { errors } = await this.undoSplit(done);
      const left = errors.length ? ` Some of it couldn't be undone: ${errors[0]}` : ' Nothing was changed.';
      throw new AdoError(e.status || 500, `${e.message}${left}`);
    }
    if (note) {
      const link = (n) => `<a href="${this.webUrl(n)}">#${n}</a>`;
      try {
        await this.addComment(copy.id, `This work item was split from ${link(id)}`);
        const c = await this.addComment(id, `This work item was split into ${link(copy.id)}`);
        if (c?.id) done.noted = [{ id, commentId: c.id }];
      } catch (e) {
        done.noteError = e.message;
      }
    }
    return { ...done, copy, path };
  }

  async deleteComment(id, commentId) {
    // It answers with no body.
    await this.request(`/${this.proj}/_apis/wit/workItems/${id}/comments/${commentId}?api-version=7.1-preview.4`, { method: 'DELETE', raw: true });
  }

  /**
   * A moved item's open work in its old sprint (a story's tasks) goes into `path` with it, and theirs in turn; finished
   * work stays in the sprint it was done in. Each one moved is added to `retimed` ({ id, iterationPath it had }).
   */
  async bringAlong(w, path, finished, retimed) {
    const was = w.fields['System.IterationPath'];
    if (!was || was.toLowerCase() === path.toLowerCase()) return;
    let level = childOf(w);
    while (level.length && retimed.length < 500) {
      const next = [];
      for (const g of await this.workItems(level)) {
        if (finished(g) || String(g.fields['System.IterationPath']).toLowerCase() !== was.toLowerCase()) continue;
        await this.updateWorkItem(g.id, { 'System.IterationPath': path });
        retimed.push({ id: g.id, iterationPath: was });
        next.push(...childOf(g));
      }
      level = next;
    }
  }

  /**
   * Undoes a split: reopens what it finished, moves moved children (and their work) back, deletes its comment on the
   * original, and deletes the copies (to the Recycle Bin).
   */
  async undoSplit({ id, created = [], moved = [], retimed = [], renamed = [], closed = [], noted = [] }) {
    const errors = [];
    const attempt = (p) => p.catch((e) => errors.push(e.message));
    for (const n of noted) await attempt(this.deleteComment(n.id, n.commentId));
    for (const r of renamed) await attempt(this.updateWorkItem(r.id, { 'System.Title': r.title }));
    for (const c of [...closed].reverse()) await attempt(this.setState(c.id, c.state).then(() => c.remaining > 0 && this.updateWorkItem(c.id, { [REMAINING]: c.remaining })));
    for (const r of retimed) await attempt(this.updateWorkItem(r.id, { 'System.IterationPath': r.iterationPath }));
    for (const m of moved) await attempt(this.moveUnder(m.id, m.parentId || id, m.iterationPath));
    for (const c of [...created].reverse()) await attempt(this.deleteWorkItem(c));
    return { errors };
  }

  /**
   * Moves `ids` (in that order) between previousId and nextId in Azure DevOps' Order, as dragging on a sprint backlog
   * does (iterationId) or the team's backlog (no iterationId). 0 for previousId is the start, for nextId the end.
   * parentId: the item they're listed under (0 at the top level). Returns [{ id, order }] for each item Azure DevOps
   * renumbered, which can include items around them.
   */
  async reorder(team, { ids, previousId = 0, nextId = 0, parentId = 0, iterationId = null, iterationPath = null }) {
    const t = encodeURIComponent(team || this.cfg.team);
    const parents = async () => {
      const r = await this.request(`/${this.proj}/_apis/wit/workitems?ids=${ids.join(',')}&fields=System.Parent&errorPolicy=omit&${API}`);
      return new Map((r.value || []).filter(Boolean).map((w) => [w.id, w.fields['System.Parent'] ?? null]));
    };
    const before = await parents();
    const url = iterationId
      ? `/${this.proj}/${t}/_apis/work/iterations/${encodeURIComponent(iterationId)}/workitemsorder?${API}`
      : `/${this.proj}/${t}/_apis/work/workitemsorder?${API}`;
    const res = await this.request(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids, previousId, nextId, parentId, ...(iterationId && iterationPath ? { iterationPath } : {}) }),
    });
    // The API doesn't say whether parentId can change an item's parent, and a reorder never should: put back any that moved.
    const after = await parents();
    for (const [id, was] of before) {
      if (after.get(id) !== was) await this.setParent(id, was, team).catch((e) => console.error(`Reorder changed #${id}'s parent and it couldn't be put back:`, e.message));
    }
    return (res.value || []).map((r) => ({ id: r.id, order: r.order }));
  }

  /** Sets an item's story points (its type's points field), or clears them with null. */
  async setPoints(id, points) {
    const [cur] = await this.workItems([id]);
    if (!cur) throw new AdoError(404, `#${id} not found`);
    const type = cur.fields['System.WorkItemType'];
    const fields = await this.typeFields(type);
    const field = POINTS_FIELDS.find((k) => fields.has(k));
    if (!field) throw new AdoError(400, `A ${type} has no story points field`);
    if (points == null && cur.fields[field] == null) return { id, effort: null };
    const op = points == null ? { op: 'remove', path: `/fields/${field}` } : { op: 'add', path: `/fields/${field}`, value: points };
    const wi = await this.request(`/${this.proj}/_apis/wit/workitems/${id}?${API}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json-patch+json' },
      body: JSON.stringify([op]),
    });
    return { id: wi.id, effort: wi.fields[field] ?? null, changedDate: wi.fields['System.ChangedDate'] };
  }

  async teamMembers(team) {
    const data = await this.request(`/_apis/projects/${this.proj}/teams/${encodeURIComponent(team || this.cfg.team)}/members?$top=500&${API}`);
    return (data.value || [])
      .map((m) => m.identity)
      .filter((i) => i && !i.isContainer)
      .map((i) => ({ id: i.id, displayName: i.displayName, uniqueName: i.uniqueName || '' }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  async iterations(team) {
    const data = await this.request(`${this.teamPath(team)}/_apis/work/teamsettings/iterations?${API}`);
    return data.value.map((it) => ({
      id: it.id,
      name: it.name,
      path: it.path,
      startDate: it.attributes?.startDate || null,
      finishDate: it.attributes?.finishDate || null,
      timeFrame: it.attributes?.timeFrame || null,
    }));
  }

  /** sel: undefined | 'current' | 'previous' | 'next' | iteration id | iteration name */
  async resolveIteration(team, sel) {
    const its = await this.iterations(team);
    if (!its.length) throw new AdoError(404, `Team "${team || this.cfg.team}" has no iterations.`);
    const curIdx = its.findIndex((i) => i.timeFrame === 'current');
    const s = (sel || 'current').toString().toLowerCase();
    let it;
    if (s === 'current') it = its[curIdx];
    else if (s === 'previous') it = its[curIdx - 1];
    else if (s === 'next') it = its[curIdx + 1];
    else it = its.find((i) => i.id.toLowerCase() === s || i.name.toLowerCase() === s || i.path.toLowerCase() === s);
    if (!it) throw new AdoError(404, `Iteration "${sel || 'current'}" not found for this team.`);
    return { iteration: it, iterations: its };
  }

  async workItems(ids) {
    const out = [];
    const unique = [...new Set(ids)];
    for (let i = 0; i < unique.length; i += BATCH) {
      const chunk = unique.slice(i, i + BATCH);
      const data = await this.request(
        `/${this.proj}/_apis/wit/workitems?ids=${chunk.join(',')}&$expand=relations&errorPolicy=omit&${API}`,
      );
      out.push(...data.value.filter(Boolean));
    }
    return out;
  }

  async workItem(id) {
    return this.request(`/${this.proj}/_apis/wit/workitems/${id}?$expand=all&${API}`);
  }

  /**
   * A comment as HTML. One written in Markdown keeps its source in text (mentions as @<id>), so it comes from
   * renderedText, where Azure DevOps leaves a control character (U+0006) in place of the attachments address in image
   * links: that's put back. Other comments are HTML in text already, with whole links.
   */
  commentHtml(c) {
    if (c.format !== 'markdown' || !c.renderedText) return c.text || c.renderedText || '';
    return c.renderedText.replace(/\u0006(?=\/)/g, `${this.base}/${this.proj}/_apis/wit/attachments`);
  }

  async comments(id) {
    try {
      const data = await this.request(`/${this.proj}/_apis/wit/workItems/${id}/comments?$top=200&$expand=renderedText&api-version=7.1-preview.4`);
      return (data.comments || []).map((c) => ({
        id: c.id,
        html: this.commentHtml(c),
        author: c.createdBy?.displayName || '',
        date: c.createdDate,
      }));
    } catch {
      return [];
    }
  }

  summarize(wi, inSprint) {
    const f = wi.fields;
    return {
      id: wi.id,
      type: f['System.WorkItemType'],
      title: f['System.Title'],
      state: f['System.State'],
      assignedTo: f['System.AssignedTo']
        ? {
            displayName: f['System.AssignedTo'].displayName,
            uniqueName: f['System.AssignedTo'].uniqueName,
            id: f['System.AssignedTo'].id,
            imageUrl: f['System.AssignedTo'].imageUrl,
          }
        : null,
      parentId: f['System.Parent'] || null,
      childIds: (wi.relations || []).filter((r) => r.rel === 'System.LinkTypes.Hierarchy-Forward').map((r) => Number(r.url.split('/').pop())),
      // Linked pull requests, by id (prStatuses has what they are).
      prIds: (wi.relations || []).filter((r) => r.rel === 'ArtifactLink').map((r) => this.parseArtifact(r.url)).filter((l) => l?.kind === 'pr').map((l) => l.prId),
      iterationPath: f['System.IterationPath'],
      areaPath: f['System.AreaPath'],
      tags: splitTags(f['System.Tags']),
      priority: f['Microsoft.VSTS.Common.Priority'] ?? null,
      order: f['Microsoft.VSTS.Common.BacklogPriority'] ?? f['Microsoft.VSTS.Common.StackRank'] ?? null,
      effort: POINTS_FIELDS.map((k) => f[k]).find((v) => v != null) ?? null,
      remainingWork: f['Microsoft.VSTS.Scheduling.RemainingWork'] ?? null,
      changedDate: f['System.ChangedDate'],
      inSprint,
      url: this.webUrl(wi.id),
      driveLinks: this.driveLinks(wi, []),
    };
  }

  attachments(wi) {
    return (wi.relations || [])
      .filter((r) => r.rel === 'AttachedFile')
      .map((r) => ({
        url: r.url,
        name: r.attributes?.name || r.url.split('fileName=')[1] || 'attachment',
        size: r.attributes?.resourceSize ?? null,
        created: r.attributes?.resourceCreatedDate || r.attributes?.authorizedDate || null,
        comment: r.attributes?.comment || '',
        driveFileId: driveIdFromComment(r.attributes?.comment),
      }));
  }

  driveLinks(wi, comments) {
    const f = wi.fields;
    const sources = [
      { html: f['System.Description'], source: 'Description' },
      { html: f['Microsoft.VSTS.Common.AcceptanceCriteria'], source: 'Acceptance Criteria' },
      { html: f['Microsoft.VSTS.TCM.ReproSteps'], source: 'Repro Steps' },
      ...comments.map((c) => ({ html: c.html, source: `Comment by ${c.author}` })),
    ];
    const atts = this.attachments(wi);
    return findDriveLinks(sources).map((l) => ({
      ...l,
      attachments: atts.filter((a) => a.driveFileId === l.fileId),
    }));
  }

  /** Sprint items plus every ancestor (ancestors outside the sprint come back with inSprint=false). */
  /**
   * The team's backlog as a pseudo-sprint: open items in the team's areas that are not scheduled into a sprint
   * (at the backlog iteration itself, or under an undated iteration such as "Backlog" or "Next Sprint Planning"),
   * with their parents for context. With `everything`, the open items in every sprint too.
   */
  async backlog(team, { everything = false } = {}) {
    const ordered = this.backlogOrder(team).catch(() => null);
    const [ts, types, iterations] = await Promise.all([this.teamSettings(team), this.workItemTypes(), this.iterations(team)]);
    // State names mean different things per type, so WIQL only drops names that are closed for every type using them.
    const ended = (c) => c === 'Completed' || c === 'Removed';
    const cats = new Map();
    for (const t of Object.values(types)) for (const [name, st] of Object.entries(t.states)) cats.set(name, [...(cats.get(name) || []), st.category]);
    const closed = new Set([...cats].filter(([, c]) => c.every(ended)).map(([n]) => n));
    const notIn = [...closed].map((s) => `'${s.replace(/'/g, "''")}'`).join(', ');
    const q = (v) => `'${v.replace(/'/g, "''")}'`;
    // Everything: open work anywhere in the team's iterations, the backlog and every sprint (as Azure DevOps' backlog
    // shows it with in-progress items on).
    const where = everything
      ? [...new Set([...ts.backlogPaths, ...iterations.map((i) => i.path)])].map((p) => `[System.IterationPath] UNDER ${q(p)}`).join(' OR ')
      : [...ts.backlogPaths.map((p) => `[System.IterationPath] = ${q(p)}`), ...iterations.filter((i) => !i.startDate).map((i) => `[System.IterationPath] UNDER ${q(i.path)}`)].join(' OR ');
    const res = await this.wiql(
      `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND (${where})${notIn ? ` AND [System.State] NOT IN (${notIn})` : ''}${await this.areaClause(team)} ORDER BY [Microsoft.VSTS.Common.StackRank] ASC`,
      BACKLOG_MAX,
    );
    const ids = (res.workItems || []).map((w) => w.id).slice(0, BACKLOG_MAX);
    const byId = new Map();
    for (const wi of await this.workItems(ids)) {
      const it = this.summarize(wi, true);
      if (!ended(types[it.type]?.states[it.state]?.category)) byId.set(wi.id, it);
    }
    for (let depth = 0; depth < 10; depth++) {
      const missing = [...byId.values()].map((i) => i?.parentId).filter((pid) => pid && !byId.has(pid));
      if (!missing.length) break;
      for (const wi of await this.workItems(missing)) byId.set(wi.id, this.summarize(wi, false));
      for (const pid of missing) if (!byId.has(pid)) byId.set(pid, null);
    }
    const items = [...byId.values()].filter(Boolean);
    for (const it of items) if (it.parentId && !byId.get(it.parentId)) it.parentId = null;
    // In Everything, the children of Epics and Features are here wherever they're scheduled. The query left closed
    // children out: looked up for the work under them (as in a sprint), so a parent with everything done can say so.
    await Promise.all([
      everything ? null : this.markAway(items, byId, types, iterations),
      this.markOutsideKids(
        items.filter((i) => i.inSprint || (i.type !== 'Epic' && i.type !== 'Feature')),
        byId,
      ),
    ]);
    // The Iteration column says Backlog for these rather than the path's last part.
    const backlogPaths = new Set(ts.backlogPaths.map((p) => p.toLowerCase()));
    for (const it of items) if (backlogPaths.has(it.iterationPath?.toLowerCase())) it.inBacklog = true;
    const iteration = everything
      ? { id: 'everything', name: 'Everything', path: ts.backlogIteration, timeFrame: 'everything', startDate: null, finishDate: null }
      : { id: 'backlog', name: 'Team backlog', path: ts.backlogIteration, timeFrame: 'backlog', startDate: null, finishDate: null };
    return { iteration, iterations, items, truncated: ids.length >= BACKLOG_MAX, ordered: await ordered };
  }

  /**
   * For backlog items with children (Epics, Features, and stories whose tasks were planned without them), where the
   * children that aren't in the backlog went: `away` = { here, sprints: [{ id, name, start, finish, n, items }],
   * closed, closedItems, other, otherItems }, so the tree can say "2 in Sprint 2 · 1 closed" under a parent that looks
   * empty and list them on hover. `here`: its children that are in the backlog too. Each list holds up to AWAY_LIST items ({ id, type, title,
   * state, iterationPath }); the counts are complete. Looks the missing children up by field only, at most AWAY_MAX.
   */
  async markAway(items, byId, types, iterations) {
    const parents = items.filter((i) => i.inSprint && i.childIds?.length);
    const missing = [...new Set(parents.flatMap((p) => p.childIds.filter((c) => !byId.get(c))))].slice(0, AWAY_MAX);
    if (!missing.length) return;
    const found = new Map();
    for (let k = 0; k < missing.length; k += 200) {
      const chunk = missing.slice(k, k + 200);
      const res = await this.request(
        `/${this.proj}/_apis/wit/workitems?ids=${chunk.join(',')}&fields=System.IterationPath,System.State,System.WorkItemType,System.Title&errorPolicy=omit&${API}`,
      ).catch(() => null);
      for (const wi of res?.value || []) if (wi) found.set(wi.id, { id: wi.id, ...wi.fields });
    }
    const sprints = new Map(iterations.filter((i) => i.startDate).map((i) => [i.path, i]));
    for (const p of parents) {
      const away = { here: p.childIds.filter((c) => byId.get(c)).length, sprints: new Map(), closed: 0, closedItems: [], other: 0, otherItems: [] };
      const add = (list, f) =>
        list.length < AWAY_LIST && list.push({ id: f.id, type: f['System.WorkItemType'], title: f['System.Title'], state: f['System.State'], iterationPath: f['System.IterationPath'] });
      for (const c of p.childIds) {
        const f = found.get(c);
        if (!f || byId.get(c)) continue;
        const cat = types[f['System.WorkItemType']]?.states[f['System.State']]?.category;
        const sprint = sprints.get(f['System.IterationPath']);
        if (cat === 'Removed') continue;
        if (cat === 'Completed') {
          away.closed++;
          add(away.closedItems, f);
        } else if (sprint) {
          if (!away.sprints.has(sprint.id)) away.sprints.set(sprint.id, { id: sprint.id, name: sprint.name, start: sprint.startDate, finish: sprint.finishDate, n: 0, items: [] });
          const s = away.sprints.get(sprint.id);
          s.n++;
          add(s.items, f);
        } else {
          away.other++;
          add(away.otherItems, f);
        }
      }
      if (away.closed || away.other || away.sprints.size) p.away = { ...away, sprints: [...away.sprints.values()].sort((a, b) => a.start.localeCompare(b.start)) };
    }
  }

  /**
   * Open work left in the team's last few finished sprints, for carrying over: { target, sprints: [{ id, name, path, n }],
   * items }. target is the sprint it would go to (the current one, or the next between sprints); null means nowhere.
   * Done and removed work stays behind, so the old sprint keeps its record.
   */
  async leftBehind(team) {
    const [types, iterations] = await Promise.all([this.workItemTypes(), this.iterations(team)]);
    const dated = iterations.filter((i) => i.startDate).sort((a, b) => a.startDate.localeCompare(b.startDate));
    const target = dated.find((i) => i.timeFrame === 'current') || dated.find((i) => i.timeFrame === 'future') || null;
    const past = dated.filter((i) => i.timeFrame === 'past').slice(-CARRY_LOOKBACK).reverse();
    if (!target || !past.length) return { target, sprints: [], items: [] };
    const ended = (c) => c === 'Completed' || c === 'Removed';
    const cats = new Map();
    for (const t of Object.values(types)) for (const [name, st] of Object.entries(t.states)) cats.set(name, [...(cats.get(name) || []), st.category]);
    const notIn = [...cats].filter(([, c]) => c.every(ended)).map(([n]) => `'${n.replace(/'/g, "''")}'`).join(', ');
    const paths = past.map((i) => `'${i.path.replace(/'/g, "''")}'`).join(', ');
    const res = await this.wiql(
      `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.IterationPath] IN (${paths})${notIn ? ` AND [System.State] NOT IN (${notIn})` : ''}${await this.areaClause(team)}`,
      CARRY_MAX,
    );
    const ids = (res.workItems || []).map((w) => w.id).slice(0, CARRY_MAX);
    const items = (await this.workItems(ids)).map((wi) => this.summarize(wi, true)).filter((it) => !ended(types[it.type]?.states[it.state]?.category));
    await this.markOutsideKids(items, new Map(items.map((i) => [i.id, i])));
    const byPath = new Map(past.map((i) => [i.path.toLowerCase(), { id: i.id, name: i.name, path: i.path, n: 0 }]));
    for (const it of items) {
      const s = byPath.get(it.iterationPath?.toLowerCase());
      if (s) s.n++;
    }
    return {
      target: { id: target.id, name: target.name, path: target.path },
      sprints: [...byPath.values()].filter((s) => s.n),
      items,
    };
  }

  /**
   * For parents whose children aren't all loaded (tasks in another sprint, or closed ones a query left out): those
   * children's type and state as `outsideKids` ({ id, type, state }), so the client can tell when everything under a
   * parent is finished. Looks children up by field only, at most OUTSIDE_MAX.
   */
  async markOutsideKids(parents, byId) {
    const want = parents.filter((p) => p.childIds?.some((c) => !byId.has(c)));
    const missing = [...new Set(want.flatMap((p) => p.childIds.filter((c) => !byId.has(c))))].slice(0, OUTSIDE_MAX);
    if (!missing.length) return;
    const found = new Map();
    for (let k = 0; k < missing.length; k += BATCH) {
      const chunk = missing.slice(k, k + BATCH);
      const res = await this.request(`/${this.proj}/_apis/wit/workitems?ids=${chunk.join(',')}&fields=System.State,System.WorkItemType&errorPolicy=omit&${API}`).catch(() => null);
      for (const wi of res?.value || []) if (wi) found.set(wi.id, { id: wi.id, type: wi.fields['System.WorkItemType'], state: wi.fields['System.State'] });
    }
    for (const p of want) p.outsideKids = p.childIds.map((c) => found.get(c)).filter(Boolean);
  }

  async sprint(team, iterationSel) {
    if (String(iterationSel).toLowerCase() === 'backlog') return this.backlog(team);
    if (String(iterationSel).toLowerCase() === 'everything') return this.backlog(team, { everything: true });
    const { iteration, iterations } = await this.resolveIteration(team, iterationSel);
    // The sprint backlog only lists stories, bugs and tasks; Epics and Features scheduled into the sprint come from a
    // query on the sprint field (same team areas), or they'd vanish from both the backlog and the sprint once moved.
    const [rels, scheduled, ts, levels] = await Promise.all([
      this.request(`${this.teamPath(team)}/_apis/work/teamsettings/iterations/${iteration.id}/workitems?${API}`),
      iteration.path
        ? this.areaClause(team).then((area) =>
            this.wiql(`SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.IterationPath] = '${iteration.path.replace(/'/g, "''")}'${area}`, 1000),
          ).catch(() => null)
        : null,
      this.teamSettings(team).catch(() => null),
      this.backlogConfiguration(team).catch(() => null),
    ]);
    const sprintIds = new Set();
    for (const r of rels.workItemRelations || []) {
      if (r.target) sprintIds.add(r.target.id);
      if (r.source) sprintIds.add(r.source.id);
    }
    for (const w of scheduled?.workItems || []) sprintIds.add(w.id);

    // The sprint backlog also lists a task's parent story when the story itself is scheduled elsewhere (Azure DevOps
    // shows it on the taskboard for context), so what's in the sprint goes by each item's own iteration.
    const path = iteration.path?.toLowerCase();
    const inIteration = (it) => !path || it.iterationPath?.toLowerCase() === path || !!it.iterationPath?.toLowerCase().startsWith(`${path}\\`);
    const byId = new Map();
    for (const wi of await this.workItems([...sprintIds])) {
      const it = this.summarize(wi, true);
      it.inSprint = inIteration(it);
      byId.set(wi.id, it);
    }

    for (let depth = 0; depth < 10; depth++) {
      const missing = [...byId.values()].map((i) => i.parentId).filter((pid) => pid && !byId.has(pid));
      if (!missing.length) break;
      for (const wi of await this.workItems(missing)) byId.set(wi.id, this.summarize(wi, false));
      // Parents that could not be read (permissions, deleted) would otherwise be requested forever.
      for (const pid of missing) if (!byId.has(pid)) byId.set(pid, null);
    }

    const items = [...byId.values()].filter(Boolean);
    for (const it of items) if (it.parentId && !byId.get(it.parentId)) it.parentId = null;
    // Sprint work and the stories above it, not the Epics and Features shown for context (they span many sprints).
    await this.markOutsideKids(
      items.filter((i) => i.inSprint || (i.type !== 'Epic' && i.type !== 'Feature')),
      byId,
    );
    // Parents shown for context that sit in the team backlog rather than a sprint (the same paths the backlog view
    // reads), so the tree can say so: a story whose tasks were planned without it.
    const backlogPaths = new Set((ts?.backlogPaths || []).map((p) => p.toLowerCase()));
    const undated = iterations.filter((i) => !i.startDate).map((i) => i.path.toLowerCase());
    for (const it of items) {
      const p = it.iterationPath?.toLowerCase();
      if (!it.inSprint && p && (backlogPaths.has(p) || undated.some((u) => p === u || p.startsWith(`${u}\\`)))) it.inBacklog = true;
    }
    // The sprint backlog's stories and bugs in its order, as its Order column numbers them, including a story that's
    // only there for its tasks. A task with no parent is a top row there too, but has no number.
    const stories = new Set((levels?.requirementBacklog?.workItemTypes || []).map((w) => w.name));
    const ordered = {
      name: null,
      ids: (rels.workItemRelations || []).filter((r) => !r.rel && r.target && (!stories.size || stories.has(byId.get(r.target.id)?.type))).map((r) => r.target.id),
    };
    return { iteration, iterations, items, ordered };
  }

  async detail(id) {
    const [wi, comments] = await Promise.all([this.workItem(id), this.comments(id)]);
    const f = wi.fields;

    const ancestors = [];
    let pid = f['System.Parent'];
    while (pid && ancestors.length < 10) {
      const [p] = await this.workItems([pid]);
      if (!p) break;
      ancestors.unshift(this.summarize(p, null));
      pid = p.fields['System.Parent'];
    }

    const childIds = (wi.relations || [])
      .filter((r) => r.rel === 'System.LinkTypes.Hierarchy-Forward')
      .map((r) => Number(r.url.split('/').pop()));
    const children = childIds.length ? (await this.workItems(childIds)).map((c) => this.summarize(c, null)) : [];

    const related = (wi.relations || [])
      .filter((r) => r.rel === 'ArtifactLink' || r.rel === 'Hyperlink')
      .map((r) => ({ rel: r.attributes?.name || r.rel, url: r.url, comment: r.attributes?.comment || '' }));

    return {
      ...this.summarize(wi, null),
      // The revision a text edit is based on, so saving over a change made meanwhile is refused (setText).
      rev: wi.rev,
      description: f['System.Description'] || '',
      // 'html' or 'markdown': Azure DevOps keeps the format per field.
      descriptionFormat: String(wi.multilineFieldsFormat?.['System.Description'] || 'html').toLowerCase(),
      acceptanceCriteria: f['Microsoft.VSTS.Common.AcceptanceCriteria'] || '',
      reproSteps: f['Microsoft.VSTS.TCM.ReproSteps'] || '',
      reproFormat: String(wi.multilineFieldsFormat?.[REPRO_STEPS] || 'html').toLowerCase(),
      createdBy: f['System.CreatedBy']?.displayName || '',
      createdDate: f['System.CreatedDate'],
      changedBy: f['System.ChangedBy']?.displayName || '',
      comments,
      ancestors,
      children,
      related,
      attachments: this.attachments(wi),
      driveLinks: this.driveLinks(wi, comments),
    };
  }

  /** Uploads a file to the project's attachment store without linking it to an item (an inline image's home). */
  async uploadFile(fileName, buffer) {
    return this.request(`/${this.proj}/_apis/wit/attachments?fileName=${encodeURIComponent(fileName)}&${API}`, {
      method: 'POST',
      body: buffer,
      headers: { 'Content-Type': 'application/octet-stream' },
    });
  }

  async uploadAttachment(id, fileName, buffer, comment) {
    const up = await this.uploadFile(fileName, buffer);
    await this.request(`/${this.proj}/_apis/wit/workitems/${id}?${API}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json-patch+json' },
      body: JSON.stringify([
        {
          op: 'add',
          path: '/relations/-',
          value: { rel: 'AttachedFile', url: up.url, attributes: { comment: comment || '' } },
        },
      ]),
    });
    return up;
  }

  /** Replaces an item's tags (a list). */
  async setTags(id, tags) {
    await this.updateWorkItem(id, { 'System.Tags': joinTags(tags) });
    return { id, tags };
  }

  /** Every tag used in the project, for suggestions. */
  async projectTags() {
    const data = await this.request(`/${this.proj}/_apis/wit/tags?api-version=7.1-preview.1`);
    return (data.value || []).map((t) => t.name).sort((a, b) => a.localeCompare(b));
  }

  /** Deletes an item into the project's Recycle Bin, from where restoreWorkItem brings it back. */
  async deleteWorkItem(id) {
    await this.request(`/${this.proj}/_apis/wit/workitems/${id}?${API}`, { method: 'DELETE' });
    return { id };
  }

  async restoreWorkItem(id) {
    await this.request(`/${this.proj}/_apis/wit/recyclebin/${id}?${API}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ IsDeleted: false }),
    });
    return { id };
  }

  async setState(id, state, { validateOnly = false } = {}) {
    const fields = { 'System.State': state, ...(await this.finishFields(id, state)) };
    const wi = await this.request(
      `/${this.proj}/_apis/wit/workitems/${id}?${validateOnly ? 'validateOnly=true&' : ''}${API}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json-patch+json' },
        body: JSON.stringify(Object.entries(fields).map(([k, v]) => ({ op: 'add', path: `/fields/${k}`, value: v }))),
      },
    );
    return { id: wi.id, state: wi.fields['System.State'], changedDate: wi.fields['System.ChangedDate'] };
  }

  attachDriveFile(id, fileName, buffer, driveFileId, driveUrl) {
    return this.uploadAttachment(id, fileName, buffer, driveAttachmentComment(driveFileId, driveUrl));
  }

  /** Only Azure DevOps work item attachment URLs in this org may be fetched with the PAT. */
  isAttachmentUrl(url) {
    try {
      const u = new URL(url);
      const orgPrefix = `/${this.cfg.org.toLowerCase()}/`;
      return (
        u.protocol === 'https:' &&
        u.hostname === 'dev.azure.com' &&
        u.pathname.toLowerCase().startsWith(orgPrefix) &&
        /\/_apis\/wit\/attachments\//i.test(u.pathname)
      );
    } catch {
      return false;
    }
  }

  async downloadAttachment(url) {
    if (!this.isAttachmentUrl(url)) throw new AdoError(400, 'Not an Azure DevOps attachment URL for this organization.');
    const res = await this.request(url, { raw: true });
    return { buffer: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get('content-type') };
  }

  async repos() {
    const data = await this.request(`/${this.proj}/_apis/git/repositories?${API}`);
    return data.value
      .filter((r) => !r.isDisabled)
      .map((r) => ({ id: r.id, name: r.name, defaultBranch: r.defaultBranch, webUrl: r.webUrl }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Repos with the date and pusher of their most recent push, most recently active first. */
  async reposWithActivity() {
    if (activityCache && Date.now() - activityCache.at < ACTIVITY_TTL_MS) return activityCache.repos;
    const repos = await this.repos();
    await mapLimit(repos, 12, async (r) => {
      try {
        const d = await this.request(`/${this.proj}/_apis/git/repositories/${r.id}/pushes?$top=1&${API}`);
        const p = d.value?.[0];
        r.lastPush = p ? p.date : null;
        r.lastPushedBy = p?.pushedBy?.displayName || null;
      } catch {
        r.lastPush = null;
      }
    });
    repos.sort((a, b) => (b.lastPush || '').localeCompare(a.lastPush || '') || a.name.localeCompare(b.name));
    activityCache = { at: Date.now(), repos };
    return repos;
  }

  async findRepo(nameOrId) {
    const repos = await this.repos();
    const key = (nameOrId || this.cfg.defaultRepo || '').toLowerCase();
    const repo = repos.find((r) => r.name.toLowerCase() === key || r.id === key);
    if (!repo) throw new AdoError(404, `Repository "${nameOrId || this.cfg.defaultRepo || '(none set)'}" not found.`);
    return repo;
  }

  /**
   * Recent pushes on any branch, each with its commits.
   * repo "*" merges pushes from every repo pushed to within the last ACTIVE_DAYS days; "a|b" merges the repos named.
   */
  async pushes(repoNameOrId, top = 30) {
    const key = repoNameOrId || this.cfg.defaultRepo || ALL_REPOS;
    if (key === FAVORITE_REPOS) {
      const favs = new Set((this.cfg.favoriteRepos || []).map((n) => n.toLowerCase()));
      const repos = (await this.repos()).filter((r) => favs.has(r.name.toLowerCase()));
      const lists = await mapLimit(repos, 8, (r) => this.repoPushes(r, 15).catch(() => []));
      const pushes = lists.flat().sort((a, b) => b.date.localeCompare(a.date)).slice(0, top);
      return { repo: { name: 'Your repositories', all: true, count: repos.length }, pushes };
    }
    // Several repos picked together: their names joined with "|", which can't appear in a repo name.
    if (key.includes('|')) {
      const wanted = new Set(key.split('|').map((n) => n.trim().toLowerCase()).filter(Boolean));
      const repos = (await this.repos()).filter((r) => wanted.has(r.name.toLowerCase()) || wanted.has(r.id));
      if (!repos.length) throw new AdoError(404, `None of these repositories were found: ${[...wanted].join(', ')}.`);
      // Each repo can fill its share of the list, and a quiet one leaves room for the others.
      const each = Math.min(top, Math.max(15, Math.ceil(top / repos.length)));
      const lists = await mapLimit(repos, 8, (r) => this.repoPushes(r, each).catch(() => []));
      const pushes = lists.flat().sort((a, b) => b.date.localeCompare(a.date)).slice(0, top);
      return { repo: { name: repos.map((r) => r.name).join(', '), all: true, count: repos.length }, pushes };
    }
    if (key === ALL_REPOS) {
      const cutoff = new Date(Date.now() - ACTIVE_DAYS * 86400000).toISOString();
      const active = (await this.reposWithActivity()).filter((r) => r.lastPush && r.lastPush >= cutoff);
      const lists = await mapLimit(active, 8, (r) => this.repoPushes(r, 10).catch(() => []));
      const pushes = lists.flat().sort((a, b) => b.date.localeCompare(a.date)).slice(0, top);
      return { repo: { name: `All repos active in the last ${ACTIVE_DAYS} days`, all: true, count: active.length }, pushes };
    }
    const repo = await this.findRepo(key);
    return { repo, pushes: await this.repoPushes(repo, top) };
  }

  async repoPushes(repo, top) {
    const list = await this.request(
      `/${this.proj}/_apis/git/repositories/${repo.id}/pushes?$top=${top * 2}&searchCriteria.includeRefUpdates=true&${API}`,
    );
    // Filter before fetching commit details so only pushes that will be shown cost a request.
    const kept = [];
    for (const p of list.value) {
      // refs/pull/*/merge are Azure's internal PR preview merges, not something anyone pushed.
      const refs = (p.refUpdates || [])
        .filter((r) => !r.name.startsWith('refs/pull/'))
        .map((r) => ({
          name: r.name.replace(/^refs\/heads\//, '').replace(/^refs\/tags\//, 'tag: '),
          created: /^0+$/.test(r.oldObjectId),
          deleted: /^0+$/.test(r.newObjectId),
          oldId: r.oldObjectId,
          newId: r.newObjectId,
        }));
      if (refs.length) kept.push({ p, refs });
      if (kept.length === top) break;
    }
    return mapLimit(kept, 10, async ({ p, refs }) => {
      const key = `${repo.id}:${p.pushId}`;
      let cached = pushCache.get(key);
      if (!cached) {
        try {
          const d = await this.request(
            `/${this.proj}/_apis/git/repositories/${repo.id}/pushes/${p.pushId}?includeCommits=30&${API}`,
          );
          const commits = (d.commits || []).map((c) => this.commitSummary(repo, c));
          const ref = refs.find((r) => !r.deleted);
          const movement = !commits.length && ref ? await this.refMovement(repo, ref).catch(() => null) : null;
          cached = { commits, movement };
          pushCache.set(key, cached);
        } catch {
          cached = { commits: [], movement: null };
        }
      }
      return {
        id: key,
        date: p.date,
        repo: { name: repo.name, webUrl: repo.webUrl },
        pushedBy: { displayName: p.pushedBy?.displayName, uniqueName: p.pushedBy?.uniqueName, id: p.pushedBy?.id },
        refs: refs.map(({ oldId, newId, ...r }) => r),
        commits: cached.commits,
        movement: cached.movement,
      };
    });
  }

  commitSummary(repo, c) {
    return {
      id: c.commitId,
      // Some commits (e.g. merges made in the web UI) store their message HTML-encoded.
      message: decodeEntities(c.comment || ''),
      author: c.author?.name,
      authorEmail: c.author?.email,
      date: c.author?.date,
      url: `${repo.webUrl}/commit/${c.commitId}`,
    };
  }

  /**
   * A push with no new commits still moved a branch: usually a fast-forward onto commits that were
   * already pushed on another branch. Work out what the branch now includes that it did not before.
   */
  async refMovement(repo, ref) {
    const R = `/${this.proj}/_apis/git/repositories/${repo.id}`;
    const log = (sha, top) =>
      this.request(`${R}/commits?searchCriteria.itemVersion.version=${sha}&searchCriteria.itemVersion.versionType=commit&searchCriteria.$top=${top}&${API}`);
    if (ref.created) {
      const head = await this.request(`${R}/commits/${ref.newId}?${API}`);
      return { kind: 'created', head: this.commitSummary(repo, head) };
    }
    const diff = await this.request(
      `${R}/diffs/commits?baseVersion=${ref.oldId}&baseVersionType=commit&targetVersion=${ref.newId}&targetVersionType=commit&$top=1&${API}`,
    );
    const ahead = diff.aheadCount || 0;
    const behind = diff.behindCount || 0;
    const files = Object.values(diff.changeCounts || {}).reduce((a, b) => a + b, 0);
    let commits = [];
    if (ahead) {
      // The log is date-ordered, so drop anything the branch already had before this push.
      const window = Math.min(ahead + 40, 200);
      const [after, before] = await Promise.all([log(ref.newId, window), log(ref.oldId, window)]);
      const had = new Set(before.value.map((c) => c.commitId));
      commits = after.value.filter((c) => !had.has(c.commitId)).slice(0, Math.min(ahead, 30)).map((c) => this.commitSummary(repo, c));
    }
    const kind = ahead && behind ? 'force' : ahead ? 'forward' : behind ? 'reset' : 'same';
    return { kind, ahead, behind, files, commits, to: ref.newId };
  }

  /**
   * Work item type colors and each state's ADO color and category (Proposed, InProgress, Resolved, Completed, Removed),
   * with the state meanings from Settings > Workflow applied: the category Sprint Desk uses, ADO's as `adoCategory`.
   */
  async workItemTypes() {
    return applyStateMeanings(await this.adoTypes(), this.cfg.stateMeanings, this.cfg.parkedStates);
  }

  /**
   * The process's types and states, cached for TYPES_TTL_MS. `fresh` reads them again now and fails when Azure
   * DevOps can't be reached; otherwise an expired copy is kept until a read works.
   */
  async adoTypes({ fresh = false } = {}) {
    const key = `${this.cfg.org}|${this.proj}`;
    const hit = typesCache?.key === key ? typesCache : null;
    if (!fresh && hit && Date.now() - hit.at < TYPES_TTL_MS) return hit.value;
    if (!fresh && typesLoading?.key === key) return typesLoading.promise;
    const promise = this.readTypes().then(
      (value) => ((typesCache = { key, at: Date.now(), value }), value),
      (e) => {
        if (fresh || !hit) throw e;
        return hit.value;
      },
    );
    typesLoading = { key, promise };
    promise.finally(() => typesLoading?.promise === promise && (typesLoading = null)).catch(() => {});
    return promise;
  }

  async readTypes() {
    const data = await this.request(`/${this.proj}/_apis/wit/workitemtypes?${API}`);
    const out = {};
    for (const t of data.value) {
      out[t.name] = {
        color: t.color ? `#${t.color.slice(-6)}` : null,
        states: Object.fromEntries((t.states || []).map((s) => [s.name, { color: `#${(s.color || '888888').slice(-6)}`, category: s.category }])),
        // Fields the process insists on (e.g. Description on a Task here, Repro Steps on a Bug), so forms can ask first.
        required: (t.fieldInstances || t.fields || []).filter((f) => f.alwaysRequired).map((f) => f.referenceName),
        // The rich text fields its form shows (a Bug may show Repro Steps and no Description), in order; null: unknown.
        texts: formTexts(t.xmlForm),
      };
    }
    return out;
  }

  /**
   * Reads the process again for changes made in Azure DevOps since: types, states, required fields, backlog levels
   * and team areas. Throws, keeping what it had, when Azure DevOps can't be reached.
   */
  async reloadProcess() {
    await this.adoTypes({ fresh: true });
    for (const c of [typeFieldsCache, childTypesCache, backlogConfigCache, areaCache]) c.clear();
  }

  /** Reference names of the fields a work item type has. */
  async typeFields(type) {
    const key = `${this.cfg.org}|${this.proj}|${type}`;
    if (!typeFieldsCache.has(key)) {
      const data = await this.request(`/${this.proj}/_apis/wit/workitemtypes/${encodeURIComponent(type)}/fields?${API}`);
      typeFieldsCache.set(key, new Set(data.value.map((f) => f.referenceName)));
    }
    return typeFieldsCache.get(key);
  }

  /**
   * Extra fields for moving an item into state: today's Finish Date when the state is a completed one, the type has
   * that field and it is empty. Some processes refuse to close a Task or Story without it. wi: the item, if already read.
   */
  async finishFields(id, state, wi) {
    // ADO's own categories: its rule follows the process, whatever Sprint Desk counts a state as.
    const types = await this.adoTypes();
    if (!Object.values(types).some((t) => t.states[state]?.category === 'Completed')) return {};
    const f = wi?.fields || (await this.request(`/${this.proj}/_apis/wit/workitems/${id}?fields=System.WorkItemType,${FINISH_DATE}&${API}`)).fields;
    const type = f['System.WorkItemType'];
    if (types[type]?.states[state]?.category !== 'Completed' || f[FINISH_DATE]) return {};
    if (!(await this.typeFields(type)).has(FINISH_DATE)) return {};
    return { [FINISH_DATE]: new Date().toISOString() };
  }

  async wiql(query, top) {
    const res = await this.request(`/${this.proj}/_apis/wit/wiql?${top ? `$top=${top}&` : ''}${API}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
    });
    return res;
  }

  /** Walks parents level by level (one batch request per level) and returns a Map of id -> summarized item. */
  async withAncestors(items) {
    const byId = new Map(items.map((i) => [i.id, i]));
    for (let depth = 0; depth < 8; depth++) {
      const missing = [...new Set([...byId.values()].map((i) => i.parentId).filter((pid) => pid && !byId.has(pid)))];
      if (!missing.length) break;
      const fetched = await this.workItems(missing);
      for (const wi of fetched) byId.set(wi.id, this.summarize(wi, null));
      for (const pid of missing) if (!byId.has(pid)) byId.set(pid, { id: pid, missing: true });
    }
    return byId;
  }

  /** Summaries (with parent path) for arbitrary ids, e.g. pinned items outside the current sprint. */
  async summaries(ids) {
    const items = (await this.workItems(ids)).map((w) => this.summarize(w, null));
    const byId = await this.withAncestors(items);
    return items.map((i) => ({ ...i, path: this.pathOf(byId, i).map((a) => ({ id: a.id, type: a.type, title: a.title })) }));
  }

  pathOf(byId, item) {
    const path = [];
    for (let cur = byId.get(item.parentId); cur && !cur.missing && path.length < 8; cur = byId.get(cur.parentId)) path.unshift(cur);
    return path;
  }

  /**
   * Title search across all sprints and states (Removed excluded). Falls back to description words.
   * Returns every match plus the "roots": matches that are not descendants of another match.
   */
  /** `team` limits title/description matches to that team's area paths; an exact id is always found. */
  async findWork(text, top = 60, { team } = {}) {
    const q = String(text).trim().replace(/'/g, "''");
    // Work item ids are 5+ digits; shorter numbers ("28") are more likely part of a title like "Step 28".
    if (/^\d{5,}$/.test(q)) {
      const items = (await this.workItems([Number(q)])).map((w) => this.summarize(w, null));
      const byId = await this.withAncestors(items);
      const matches = items.map((i) => ({ ...i, path: this.pathOf(byId, i) }));
      return { matches, roots: matches };
    }
    const base = `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.State] <> 'Removed'${await this.areaClause(team)}`;
    let res = await this.wiql(`${base} AND ${titleHasWords(text)} ORDER BY [System.ChangedDate] DESC`, top);
    if (!res.workItems?.length) {
      res = await this.wiql(`${base} AND [System.Description] CONTAINS WORDS '${q}' ORDER BY [System.ChangedDate] DESC`, top);
    }
    const ids = (res.workItems || []).map((w) => w.id).slice(0, top);
    if (!ids.length) return { matches: [], roots: [] };
    const items = (await this.workItems(ids)).map((w) => this.summarize(w, null));
    const byId = await this.withAncestors(items);
    const matchIds = new Set(ids);
    const matches = items.map((i) => ({ ...i, path: this.pathOf(byId, i) })).sort((a, b) => (b.changedDate || '').localeCompare(a.changedDate || ''));
    const roots = matches.filter((m) => !m.path.some((a) => matchIds.has(a.id)));
    const rank = { Epic: 0, Feature: 1 };
    roots.sort((a, b) => (rank[a.type] ?? 2) - (rank[b.type] ?? 2) || b.changedDate.localeCompare(a.changedDate));
    return { matches, roots };
  }

  /**
   * Open items whose titles share the distinctive words of `title` (generic words like "fix" or "update" ignored),
   * to catch duplicates before creating something new.
   */
  async similarOpen(title, top = 5) {
    const generic = new Set(['fix', 'fixes', 'update', 'updates', 'change', 'changes', 'error', 'issue', 'issues', 'task', 'story', 'investigate', 'and', 'the', 'for', 'with', 'from', 'when', 'into']);
    const words = [...new Set(title.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/))]
      .filter((w) => w.length > 2 && !generic.has(w))
      .sort((a, b) => b.length - a.length);
    for (const n of [3, 2]) {
      const pick = words.slice(0, n);
      if (pick.length < n) continue;
      const res = await this.wiql(
        `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.State] NOT IN ('Closed', 'Done', 'Removed', 'Cancelled') AND [System.Title] CONTAINS WORDS '${pick.join(' ').replace(/'/g, "''")}' ORDER BY [System.ChangedDate] DESC`,
        top,
      );
      const ids = (res.workItems || []).map((w) => w.id).slice(0, top);
      if (ids.length) return (await this.workItems(ids)).map((w) => this.summarize(w, null));
    }
    return [];
  }

  async descendantIds(rootId) {
    const res = await this.wiql(
      `SELECT [System.Id] FROM WorkItemLinks WHERE ([Source].[System.Id] = ${Number(rootId)}) AND ([System.Links.LinkType] = 'System.LinkTypes.Hierarchy-Forward') MODE (Recursive)`,
    );
    const ids = new Set([Number(rootId)]);
    for (const r of res.workItemRelations || []) if (r.target) ids.add(r.target.id);
    return [...ids];
  }

  /** vstfs:///Git/{PullRequestId|Ref|Commit}/{project}%2F{repo}%2F{value} */
  parseArtifact(url) {
    const m = (url || '').match(/^vstfs:\/\/\/Git\/(PullRequestId|Ref|Commit)\/(.+)$/i);
    if (!m) return null;
    const [, repoId, ...rest] = decodeURIComponent(m[2]).split('/');
    const tail = rest.join('/');
    const kind = m[1].toLowerCase();
    if (kind === 'pullrequestid') return { kind: 'pr', repoId, prId: Number(tail) };
    if (kind === 'ref') return tail.startsWith('GB') ? { kind: 'branch', repoId, name: tail.slice(2) } : null;
    return { kind: 'commit', repoId, sha: tail };
  }

  /** Everything needed to answer "where are we with X": the full descendant tree, progress, dev links and recent discussion. */
  async status(rootId) {
    const [ids, types, repos] = await Promise.all([this.descendantIds(rootId), this.workItemTypes(), this.repos()]);
    const raw = await this.workItems(ids);
    const CAT = { Proposed: 'todo', InProgress: 'doing', Resolved: 'done', Completed: 'done', Removed: 'removed' };
    const items = raw.map((wi) => {
      const sum = this.summarize(wi, null);
      const cat = CAT[types[sum.type]?.states?.[sum.state]?.category] || (/^(done|closed|resolved)$/i.test(sum.state) ? 'done' : 'todo');
      return {
        ...sum,
        category: cat,
        commentCount: wi.fields['System.CommentCount'] || 0,
        closedDate: wi.fields['Microsoft.VSTS.Common.ClosedDate'] || null,
        devLinks: (wi.relations || []).filter((r) => r.rel === 'ArtifactLink').map((r) => this.parseArtifact(r.url)).filter(Boolean),
      };
    });
    const root = items.find((i) => i.id === Number(rootId));
    if (!root) throw new AdoError(404, `Work item ${rootId} not found.`);
    const byId = await this.withAncestors([root]);
    const ancestors = this.pathOf(byId, root);

    const repoName = (id) => repos.find((r) => r.id.toLowerCase() === String(id).toLowerCase())?.name || id;
    const prRefs = new Map();
    const branches = new Map();
    let commits = 0;
    for (const i of items) {
      for (const l of i.devLinks) {
        if (l.kind === 'pr') prRefs.set(l.prId, [...(prRefs.get(l.prId) || []), i.id]);
        else if (l.kind === 'branch') branches.set(`${repoName(l.repoId)}:${l.name}`, { repo: repoName(l.repoId), name: l.name });
        else commits++;
      }
    }
    const prs = (
      await mapLimit([...prRefs.keys()].slice(0, 25), 6, async (prId) => {
        try {
          const pr = await this.request(`/${this.proj}/_apis/git/pullrequests/${prId}?${API}`);
          return {
            id: prId,
            title: pr.title,
            status: pr.isDraft && pr.status === 'active' ? 'draft' : pr.status,
            repo: pr.repository?.name,
            source: pr.sourceRefName?.replace(/^refs\/heads\//, ''),
            target: pr.targetRefName?.replace(/^refs\/heads\//, ''),
            author: pr.createdBy?.displayName,
            created: pr.creationDate,
            closed: pr.closedDate || null,
            items: prRefs.get(prId),
            url: `${repos.find((r) => r.id === pr.repository?.id)?.webUrl || ''}/pullrequest/${prId}`,
          };
        } catch {
          return { id: prId, status: 'unknown', items: prRefs.get(prId) };
        }
      })
    ).sort((a, b) => (b.created || '').localeCompare(a.created || ''));

    const discussed = items
      .filter((i) => i.commentCount > 0)
      .sort((a, b) => b.changedDate.localeCompare(a.changedDate))
      .slice(0, 8);
    const comments = (
      await mapLimit(discussed, 6, async (i) => (await this.comments(i.id)).slice(0, 2).map((c) => ({ ...c, itemId: i.id, itemTitle: i.title })))
    )
      .flat()
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
      .slice(0, 8);

    return { root, ancestors, items, prs, branches: [...branches.values()], commitLinks: commits, comments };
  }

  /** By title or description words, and/or a tag (`tag`); a number also matches that id. */
  async search(text, top = 25, { team, tag } = {}) {
    const t = String(text || '').trim();
    const esc = (v) => String(v).replace(/'/g, "''");
    const area = await this.areaClause(team);
    const idClause = /^\d+$/.test(t) ? ` OR [System.Id] = ${Number(t)}` : '';
    const terms = [
      t && `(${titleHasWords(t)} OR [System.Description] CONTAINS WORDS '${esc(t)}')`,
      tag?.trim() && `[System.Tags] CONTAINS '${esc(tag.trim())}'`,
    ].filter(Boolean);
    if (!terms.length) throw new AdoError(400, 'Give text to search for, a tag, or both');
    const wiql = {
      query: `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND (((${terms.join(' AND ')})${area})${idClause}) ORDER BY [System.ChangedDate] DESC`,
    };
    const res = await this.request(`/${this.proj}/_apis/wit/wiql?$top=${top}&${API}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(wiql),
    });
    const ids = (res.workItems || []).map((w) => w.id).slice(0, top);
    if (!ids.length) return [];
    const items = await this.workItems(ids);
    return items.map((w) => this.summarize(w, null));
  }

  /** Every page of every wiki in the project, flattened, for the guidelines picker. Cached 10 minutes. */
  async wikiPages() {
    const hit = wikiCache.get(this.proj);
    if (hit && hit.at > Date.now() - ACTIVITY_TTL_MS) return hit.pages;
    const wikis = (await this.request(`/${this.proj}/_apis/wiki/wikis?${API}`)).value || [];
    const lists = await mapLimit(wikis, 4, async (w) => {
      const root = await this.request(`/${this.proj}/_apis/wiki/wikis/${w.id}/pages?path=/&recursionLevel=full&${API}`).catch(() => null);
      const out = [];
      const walk = (p) => {
        if (p.path && p.path !== '/') out.push({ wiki: w.name, path: p.path, url: p.remoteUrl || '' });
        (p.subPages || []).forEach(walk);
      };
      if (root) walk(root);
      return out;
    });
    const pages = lists.flat();
    wikiCache.set(this.proj, { at: Date.now(), pages });
    return pages;
  }

  /**
   * One wiki page's markdown. ref is { wiki, path } from the picker, { wiki, id } from a pasted link,
   * or { url } with a wiki link like .../_wiki/wikis/YourProject.wiki/9284/Page-Title.
   */
  async wikiPage(ref) {
    if (!ref) throw new AdoError(400, 'No wiki page given');
    if (!ref.wiki && ref.url) ref = parseWikiUrl(ref.url) || {};
    const { wiki, path: pagePath, id } = ref;
    if (!wiki) throw new AdoError(400, 'That does not look like an Azure DevOps wiki link');
    const w = encodeURIComponent(wiki);
    const page = id
      ? await this.request(`/${this.proj}/_apis/wiki/wikis/${w}/pages/${id}?includeContent=true&${API}`)
      : await this.request(`/${this.proj}/_apis/wiki/wikis/${w}/pages?path=${encodeURIComponent(pagePath || '/')}&includeContent=true&${API}`);
    return { wiki, path: page.path, id: page.id ?? id ?? null, url: page.remoteUrl || ref.url || '', content: page.content || '' };
  }

  /**
   * What linked pull requests are, by id: open (or draft), merged or abandoned, with title, repo and branches. Open ones
   * come from one list of the project's open pull requests, kept a minute; a closed one doesn't change, so it's kept.
   */
  async prStatuses(ids, { max = 200 } = {}) {
    const key = `${this.cfg.org}|${this.proj}`;
    if (openPrs?.key !== key || Date.now() - openPrs.at > 60000) {
      const list = await this.pullRequests({ status: 'active', top: 500 }).catch(() => null);
      if (list) openPrs = { key, at: Date.now(), byId: new Map(list.map((p) => [p.pullRequestId, p])) };
    }
    const out = {};
    await mapLimit([...new Set(ids.map(Number))].filter(Boolean).slice(0, max), 6, async (id) => {
      let pr = openPrs?.key === key ? openPrs.byId.get(id) : null;
      const done = closedPrs.get(`${key}|${id}`);
      pr ||= done;
      if (!pr) {
        pr = await this.request(`/${this.proj}/_apis/git/pullrequests/${id}?${API}`).catch(() => null);
        if (pr && pr.status !== 'active') closedPrs.set(`${key}|${id}`, pr);
      }
      if (!pr) return;
      out[id] = {
        id,
        status: pr.status === 'active' ? (pr.isDraft ? 'draft' : 'open') : pr.status === 'completed' ? 'merged' : pr.status,
        title: pr.title,
        repo: pr.repository?.name,
        repoId: pr.repository?.id,
        // The commit a completed pull request left on its target, for following it into other branches.
        mergeCommit: pr.status === 'completed' ? pr.lastMergeCommit?.commitId || null : null,
        source: pr.sourceRefName?.replace(/^refs\/heads\//, ''),
        // The source branch's commit it last took, for finding the branch where it was deployed (a test environment).
        sourceCommit: pr.lastMergeSourceCommit?.commitId || null,
        target: pr.targetRefName?.replace(/^refs\/heads\//, ''),
        author: pr.createdBy ? { id: pr.createdBy.id, displayName: pr.createdBy.displayName, uniqueName: pr.createdBy.uniqueName || '', imageUrl: pr.createdBy.imageUrl || '' } : null,
        created: pr.creationDate,
        closed: pr.closedDate || null,
        // Only a pull request read on its own says who completed it (the list leaves it out).
        closedBy: pr.closedBy ? { id: pr.closedBy.id, displayName: pr.closedBy.displayName, uniqueName: pr.closedBy.uniqueName || '', imageUrl: pr.closedBy.imageUrl || '' } : null,
        url: `${this.base}/${this.proj}/_git/${encodeURIComponent(pr.repository?.name || '')}/pullrequest/${id}`,
      };
    });
    return out;
  }

  /** Pull requests in the project, newest first. status: active | completed | abandoned | all. */
  async pullRequests({ status = 'active', top = 100 } = {}) {
    const data = await this.request(`/${this.proj}/_apis/git/pullrequests?searchCriteria.status=${status}&$top=${top}&${API}`);
    return data.value || [];
  }

  /** One pull request with its latest iteration's changed files, comment threads, reviewers and linked work items. */
  async pullRequest(id) {
    const pr = await this.request(`/${this.proj}/_apis/git/pullrequests/${Number(id)}?${API}`);
    const repo = pr.repository.id;
    const base = `/${this.proj}/_apis/git/repositories/${repo}/pullRequests/${pr.pullRequestId}`;
    const [iterations, threads, workItems] = await Promise.all([
      this.request(`${base}/iterations?${API}`).then((d) => d.value || []),
      this.request(`${base}/threads?${API}`).then((d) => d.value || []).catch(() => []),
      this.request(`${base}/workitems?${API}`).then((d) => d.value || []).catch(() => []),
    ]);
    const last = iterations.at(-1);
    const changes = last
      ? ((await this.request(`${base}/iterations/${last.id}/changes?$top=2000&$compareTo=0&${API}`)).changeEntries || [])
      : [];
    return {
      pr,
      repo,
      sourceCommit: last?.sourceRefCommit?.commitId || pr.lastMergeSourceCommit?.commitId,
      baseCommit: last?.commonRefCommit?.commitId || last?.targetRefCommit?.commitId || pr.lastMergeTargetCommit?.commitId,
      iterations: iterations.length,
      changes: changes
        .filter((c) => c.item?.path && !c.item.isFolder)
        .map((c) => ({ path: c.item.path, originalPath: c.originalPath || c.sourceServerItem || null, changeType: c.changeType })),
      threads: threads.filter((t) => !t.isDeleted && (t.comments || []).some((c) => c.commentType !== 'system')),
      workItemIds: workItems.map((w) => Number(w.id)),
    };
  }

  /** A text file's content at a commit, or null when the file is not there (added/deleted) or is binary. */
  async fileAt(repoId, filePath, commit) {
    if (!commit) return null;
    try {
      const res = await this.request(
        `/${this.proj}/_apis/git/repositories/${repoId}/items?path=${encodeURIComponent(filePath)}&versionDescriptor.version=${commit}&versionDescriptor.versionType=commit&$format=octetStream&${API}`,
        { raw: true },
      );
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.subarray(0, 8000).includes(0)) return { binary: true, text: '' };
      return { binary: false, text: buf.toString('utf8') };
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }

  /** Full-text wiki search (titles and content). Returns [] when the search service is unavailable. */
  async searchWiki(text, top = 15) {
    const url = `${this.base.replace('://dev.azure.com', '://almsearch.dev.azure.com')}/${this.proj}/_apis/search/wikisearchresults?${API}`;
    try {
      const data = await this.request(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ searchText: text, $top: top, $skip: 0 }),
      });
      return (data.results || []).map((r) => ({
        wiki: r.wiki?.name,
        path: r.path?.replace(/\.md$/, '').replace(/-/g, ' '),
        rawPath: r.path,
        hits: (r.hits || []).flatMap((h) => h.highlights || []).slice(0, 2).map((s) => s.replace(/<\/?highlighthit>/g, '')),
      }));
    } catch {
      return [];
    }
  }

  /**
   * Every branch name across the project's repos ([{ name, repos, defaultIn }]), the ones most repos share first:
   * Your repositories' (My team), when any are picked. defaultIn: the repos where it's the default branch. Kept 10 minutes.
   */
  async branchNames() {
    const yours = new Set((this.cfg.favoriteRepos || []).map((n) => n.toLowerCase()));
    const key = `${this.cfg.org}|${this.proj}|${[...yours].sort().join(',')}`;
    if (branchNameCache?.key === key && Date.now() - branchNameCache.at < 10 * 60000) return branchNameCache.names;
    const byName = new Map();
    const defaults = new Map();
    await mapLimit((await this.repos()).filter((r) => !yours.size || yours.has(r.name.toLowerCase())), 6, async (r) => {
      const d = (r.defaultBranch || '').replace(/^refs\/heads\//, '');
      if (d) defaults.set(d, [...(defaults.get(d) || []), r.name]);
      for (const n of await this.branches(r.id).catch(() => [])) byName.set(n, [...(byName.get(n) || []), r.name]);
    });
    const names = [...byName]
      .map(([name, repos]) => ({ name, repos: repos.sort(), defaultIn: (defaults.get(name) || []).sort() }))
      .sort((a, b) => b.repos.length - a.repos.length || a.name.localeCompare(b.name));
    branchNameCache = { key, at: Date.now(), names };
    return names;
  }

  /** Branch names in a repo (heads only). */
  async branches(repoNameOrId) {
    const repo = encodeURIComponent(repoNameOrId || this.cfg.defaultRepo);
    const data = await this.request(`/${this.proj}/_apis/git/repositories/${repo}/refs?filter=heads/&$top=2000&${API}`);
    return (data.value || []).map((r) => r.name.replace(/^refs\/heads\//, ''));
  }

  /**
   * Checks each scope Sprint Desk uses by making one harmless call that needs it. A token can't list its own scopes,
   * so this is the reliable way to tell. Work Items (Write) uses a validate-only create, which saves nothing.
   */
  async tokenScopes() {
    const probe = async (fn) => {
      try {
        await fn();
        return { ok: true };
      } catch (e) {
        // A 400 from the validate-only create means the token was allowed to try; the scope is there.
        if (e.status === 400) return { ok: true };
        return { ok: false, error: e.status === 401 || e.status === 403 ? 'Missing from your token, or no access' : e.message };
      }
    };
    const settings = await this.teamSettings().catch(() => null);
    const checks = [
      { id: 'work-read', name: 'Work Items', access: 'Read', usedFor: 'Sprint, items and search', run: () => this.request(`/${this.proj}/_apis/wit/workitemtypes?${API}`) },
      {
        id: 'work-write',
        name: 'Work Items',
        access: 'Read & Write',
        usedFor: 'Changing state and sprint, attaching files, Claude creating items',
        run: () =>
          this.createWorkItem({ type: 'Task', title: 'Sprint Desk scope check (not saved)', areaPath: settings?.defaultArea || this.cfg.project, iterationPath: settings?.backlogIteration || this.cfg.project }, { validateOnly: true }),
      },
      { id: 'code', name: 'Code', access: 'Read', usedFor: 'Pushes feed, branches and pull requests', run: () => this.request(`/${this.proj}/_apis/git/repositories?${API}`) },
      { id: 'project', name: 'Project and Team', access: 'Read', usedFor: 'Teams, sprints and team members', run: () => this.request(`/_apis/projects/${this.proj}/teams?$top=1&${API}`) },
      { id: 'release', name: 'Release', access: 'Read', usedFor: 'Classic release pipelines: Shipped, deploy updates, release notes', run: () => this.vsrm(`definitions?$top=1&${API}`) },
      { id: 'build', name: 'Build', access: 'Read', usedFor: 'YAML pipelines: Shipped and deploy updates', run: () => this.request(`/${this.proj}/_apis/build/definitions?$top=1&${API}`) },
      { id: 'environment', name: 'Environment', access: 'Read & manage', usedFor: "YAML pipelines' environments", run: () => this.request(`/${this.proj}/_apis/distributedtask/environments?$top=1&${API}`) },
      { id: 'wiki', name: 'Wiki', access: 'Read', usedFor: 'Branch guidelines from a wiki page', run: () => this.request(`/${this.proj}/_apis/wiki/wikis?${API}`) },
    ];
    const results = await Promise.all(checks.map(async ({ run, ...c }) => ({ ...c, ...(await probe(run)) })));
    return { checkedAt: new Date().toISOString(), tokensUrl: `${this.base}/_usersSettings/tokens`, scopes: results };
  }
}

export { branchName } from './branch.js';

/** .../_wiki/wikis/<wiki>/<id>/<slug> or .../_wiki/wikis/<wiki>?pagePath=/A/B */
export function parseWikiUrl(url) {
  try {
    const u = new URL(url);
    const m = u.pathname.match(/\/_wiki\/wikis\/([^/]+)(?:\/(\d+))?/);
    if (!m) return null;
    const wiki = decodeURIComponent(m[1]);
    if (m[2]) return { wiki, id: Number(m[2]), url };
    const pagePath = u.searchParams.get('pagePath');
    return pagePath ? { wiki, path: pagePath, url } : null;
  } catch {
    return null;
  }
}
