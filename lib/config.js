import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** This copy's version (package.json; a release sets it). */
export const VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(APP_DIR, 'package.json'), 'utf8')).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
})();

// Under WSL (e.g. the MCP started by a Claude Code that runs there), a Windows install's C:\... is /mnt/c/...
const hostPath = (p) => {
  const m = process.platform === 'linux' && /^([a-z]):[\\/](.*)$/i.exec(p || '');
  return m ? `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, '/')}` : p;
};

/**
 * An installed copy (Setup on Windows, install.sh elsewhere) has install.json beside its app folder: the version, how it
 * runs (mode), its address, its port and where its data lives. A source checkout has none: null.
 */
export const INSTALL = (() => {
  try {
    const info = JSON.parse(fs.readFileSync(path.join(APP_DIR, '..', 'install.json'), 'utf8'));
    return info?.app === 'sprint-desk' ? { ...info, root: path.dirname(APP_DIR), dataDir: hostPath(info.dataDir) } : null;
  } catch {
    return null;
  }
})();

// Where everything the app saves lives: settings (config.json), the token (.env), personal data (focus.json,
// timesheet.json ...) and .cache. An install keeps it apart from the app, which updates replace; a source checkout keeps it
// in its own folder. SPRINT_DESK_DATA overrides both, so a test instance never touches real data.
export const DATA_DIR = process.env.SPRINT_DESK_DATA || INSTALL?.dataDir || APP_DIR;
export const CACHE_DIR = path.join(DATA_DIR, '.cache');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const ENV_PATH = path.join(DATA_DIR, '.env');

const DEFAULTS = {
  org: '',
  project: '',
  // Where the dashboard is reached; links from the MCP point here. Setup sets it.
  dashboardUrl: '',
  // More host names the server answers to (IIS bindings Setup kept from an earlier site, e.g. sprintdesk.local).
  allowedHosts: [],
  // Whether the team uses Priority (1 urgent to 4 nice to have). Off: Sprint Desk shows nothing about it.
  usePriority: false,
  // Whether the team uses story points (Story Points, Effort or Size, by process). Off: Sprint Desk shows nothing about them.
  useStoryPoints: false,
  // Replaced by automations.timerStart; still read until that is set.
  timerStartsWork: false,
  // Settings > Automations: the workflow column each rule moves work to ('' or missing: off). leaveNext can also be
  // '@before', the state it had before going into Up Next. claudeStart (a rule like those), claudePin and claudeTimer
  // (booleans) are what the MCP's start_work does besides linking the session.
  automations: {},
  // The state each work item type is finished in (Settings > Workflow); unset types use the last workflow column.
  finishStates: {},
  startStates: {},
  // What each state counts as in Sprint Desk (Settings > Workflow), over its ADO category: todo, doing, parked, done or
  // removed. By state name, or { type: meaning } for a name whose ADO category differs by type. null: none saved yet.
  stateMeanings: null,
  // Replaced by stateMeanings (parked); still read until that is set.
  parkedStates: [],
  // Extra states in item state menus, below the columns' (Settings > Board). null: the parked states.
  menuStates: null,
  // The parked state each type's Park moves it to (Settings > Workflow); unset types use the first parked state they have.
  parkTo: {},
  // Branches and a work log on cards, and pushes from the team's repositories (Settings > Extras). Setup asks.
  devFeatures: true,
  // Timers, logged hours and the Week page (Settings > Time tracking). Off for people who only plan and assign work.
  timeTracking: true,
  // Settings > Updates: ask GitHub for a newer release every few hours.
  updateChecks: true,
  // Extras, off until turned on in Settings.
  releaseNotes: false,
  releaseNoteProject: '',
  // An optional required field on new tasks (some processes add one), e.g. Custom.task_category, and its values.
  taskCategoryField: '',
  taskCategories: [],
  team: '',
  defaultRepo: '',
  branchFormat: '{type}/{id}-{slug}',
  branchSeparator: '-',
  branchCase: 'lower',
  branchFolder: '',
  // How far work has gone (Settings > Shipping): the path to production's steps, first to last, each the branches (a
  // name or a pattern with *) work is merged into, in every repository or one (tracked by commit, lib/stages.js), and
  // the environments pipelines deploy it to. See cleanShipping.
  shipping: null,
  branchRules: [],
  branchGuidelines: '',
  branchWiki: null,
  boardColumns: [],
  // Future sprints the sprint lists show (picker, search, Move to): the next 1, 2 or 3, or 0 for all of them.
  upcomingSprints: 0,
  // Teams whose finished sprints don't offer their open work to the next one (a banner in Focus and the Tree, on by default).
  carryOverOff: [],
  timerCheckInHours: 2,
  timerEndOfDay: '18:00',
  // The quick picks for a note's reminder (Settings > Notifications): "In ..." minutes from now, Later today's time,
  // the morning time for Tomorrow and next week, and the weekday that "next week" lands on (1 Monday ... 5 Friday).
  reminders: { soon: 60, later: '17:00', morning: '09:00', weekday: 1 },
  weekTargetHours: 40,
  notifySprintAdds: true,
  notifyMinutes: 30,
  // Which kinds of update show in the feed under the bell, and which of those also pop up a browser notification.
  notifyKinds: {
    assigned: true, added: true, backlog: true, mention: true, commentMine: true, commentSprint: false, attachment: true, own: true,
    state: true, reassigned: true, stage: true, prCreated: true, prMerged: true, prReview: true, prDeployed: true,
  },
  notifyAlerts: {
    assigned: true, added: false, backlog: true, mention: true, commentMine: true, commentSprint: false, attachment: true, own: false,
    state: false, reassigned: false, stage: false, prCreated: true, prMerged: true, prReview: true, prDeployed: true,
  },
  favoriteRepos: [],
  people: [],
  port: 5179,
};

const MEANINGS = ['todo', 'doing', 'parked', 'done', 'removed'];

export function loadConfig() {
  let fileCfg = {};
  try {
    fileCfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch {
    fileCfg = {};
  }
  // One production branch, as first saved, is now a list.
  if (typeof fileCfg.productionBranch === 'string' && !Array.isArray(fileCfg.productionBranches)) fileCfg.productionBranches = fileCfg.productionBranch ? [fileCfg.productionBranch] : [];
  // Base and production branches, as kept before Shipping, become its first two stages.
  fileCfg.shipping = fileCfg.shipping ? cleanShipping(fileCfg.shipping) : legacyShipping(fileCfg);
  return { ...DEFAULTS, ...fileCfg };
}

export const STAGE_COLORS = ['purple', 'blue', 'teal', 'green', 'yellow', 'amber', 'orange', 'red', 'grey'];
export const STAGE_ICONS = ['GitMerge', 'GitBranch', 'Layers', 'Rocket', 'Flag', 'Tag', 'Star', 'Target', 'CircleCheck', 'Zap', 'FlaskConical', 'Package'];
const branchOf = (b) => String(b || '').trim().replace(/^refs\/heads\//, '').slice(0, 250);
const cap = (name) => name.replace(/^\w/, (c) => c.toUpperCase());

function legacyShipping(c) {
  const list = (v) => [...new Set((Array.isArray(v) ? v : []).map(branchOf).filter(Boolean))];
  const base = list(c.baseBranches);
  const prod = list(c.productionBranches);
  const stages = [];
  // The ids stay 'base' and 'production', so what the feed has already seen still lines up.
  if (base.length) stages.push({ id: 'base', label: base.length === 1 ? cap(base[0]) : 'Merged', color: 'blue', icon: 'GitMerge', showBranch: base.length > 1, branches: base.map((pattern) => ({ pattern, repo: null })) });
  if (prod.length) stages.push({ id: 'production', label: 'Production', color: 'green', icon: 'Rocket', showBranch: false, branches: prod.map((pattern) => ({ pattern, repo: null })) });
  return { stages, tests: [], repos: [], moves: [] };
}

/**
 * Shipping as stored: { stages, tests, repos, moves }.
 * stages: the path to production's steps (Settings calls them steps), first to last, [{ id, label, color, icon,
 * showBranch, url, branches: [{ pattern, repo }], environments, pipelines: [{ pipeline, env }] }]: the branches work is
 * merged into, and where pipelines deploy it: whole environments (by name, as pipelines are named into them) or one
 * pipeline's stage in one (`env`). Any of those, or several.
 * tests: test environments, off the path (an item shows on one while its work is what's deployed there), as steps
 * without branches.
 * An environment, or a pipeline in one, is in one place only; a pipeline picked by name counts there, not in a place
 * that has its whole environment.
 * A branch with a repo applies there only and, for its step, in place of the ones for every repository (repo null);
 * an empty pattern there means the step isn't tracked in that repository. repos: the ones Settings lists.
 */
export function cleanShipping(v) {
  const o = v && typeof v === 'object' ? v : {};
  const str = (x, n) => (typeof x === 'string' ? x.trim().slice(0, n) : '');
  const url = (x) => (/^https?:\/\/\S+$/i.test(str(x, 500)) ? str(x, 500) : '');
  const ids = new Set();
  const envs = new Set();
  const pipes = new Set();
  const place = (st, withBranches) => {
    if (!st || typeof st !== 'object') return null;
    const id = str(st.id, 40).replace(/[^\w-]/g, '') || `step-${ids.size + 1}`;
    if (ids.has(id)) return null;
    const seen = new Set();
    const branches = !withBranches
      ? []
      : (Array.isArray(st.branches) ? st.branches : []).slice(0, 40).flatMap((b) => {
          if (!b || typeof b !== 'object') return [];
          const pattern = branchOf(b.pattern);
          const repo = str(b.repo, 200) || null;
          const key = `${(repo || '').toLowerCase()}|${pattern.toLowerCase()}`;
          if ((!pattern && !repo) || seen.has(key)) return [];
          seen.add(key);
          return [{ pattern, repo }];
        });
    // An environment or a pipeline is in the first place that has it.
    const environments = (Array.isArray(st.environments) ? st.environments : [])
      .map((e) => str(e, 60))
      .filter((e) => e && !envs.has(e.toLowerCase()) && envs.add(e.toLowerCase()))
      .slice(0, 40);
    const pipelines = (Array.isArray(st.pipelines) ? st.pipelines : [])
      .map((p) => ({ pipeline: str(p?.pipeline, 200), env: str(p?.env, 60) }))
      .filter((p) => p.pipeline && p.env && !pipes.has(`${p.pipeline}|${p.env}`.toLowerCase()) && pipes.add(`${p.pipeline}|${p.env}`.toLowerCase()))
      .slice(0, 40);
    if (!branches.length && !environments.length && !pipelines.length) return null;
    ids.add(id);
    const look = { id, label: str(st.label, 40) || (withBranches ? 'Step' : 'Test'), color: STAGE_COLORS.includes(st.color) ? st.color : 'grey', icon: STAGE_ICONS.includes(st.icon) ? st.icon : withBranches ? 'GitBranch' : 'FlaskConical', url: url(st.url) };
    return withBranches ? { ...look, showBranch: !!st.showBranch, branches, environments, pipelines } : { ...look, environments, pipelines };
  };
  // Steps of the same name are one step: the first keeps its place and look, and takes the others' branches and deployments.
  const raw = (Array.isArray(o.stages) ? o.stages : []).filter((st) => st && typeof st === 'object').slice(0, 12);
  const merged = [];
  for (const st of raw) {
    const same = merged.find((x) => str(x.label, 40).toLowerCase() === str(st.label, 40).toLowerCase() && str(st.label, 40));
    if (!same) merged.push({ ...st });
    else
      Object.assign(same, {
        branches: [...(same.branches || []), ...(Array.isArray(st.branches) ? st.branches : [])],
        environments: [...(same.environments || []), ...(Array.isArray(st.environments) ? st.environments : [])],
        pipelines: [...(same.pipelines || []), ...(Array.isArray(st.pipelines) ? st.pipelines : [])],
      });
  }
  // Steps first: what a test environment has too stays in the step.
  const stages = merged.map((st) => place(st, true)).filter(Boolean);
  const tests = (Array.isArray(o.tests) ? o.tests : []).slice(0, 12).map((t) => place(t, false)).filter(Boolean);
  const repos = [...new Set((Array.isArray(o.repos) ? o.repos : []).map((r) => str(r, 200)).filter(Boolean))].slice(0, 200);
  // Pipelines moved to another environment than the one they'd be named into: { pipeline, from, to }, one per pair.
  const moved = new Set();
  const moves = (Array.isArray(o.moves) ? o.moves : []).slice(0, 200).flatMap((m) => {
    const x = { pipeline: str(m?.pipeline, 200), from: str(m?.from, 60), to: str(m?.to, 60) };
    const k = `${x.pipeline}|${x.from}`.toLowerCase();
    if (!x.pipeline || !x.from || !x.to || x.from === x.to || moved.has(k)) return [];
    moved.add(k);
    return [x];
  });
  return { stages, tests, repos, moves };
}

export function saveConfig(patch) {
  const allowed = ['team', 'defaultRepo', 'branchFormat', 'branchSeparator', 'branchCase', 'branchFolder', 'focusFinishColumn'];
  const next = loadConfig();
  for (const key of allowed) {
    if (typeof patch[key] === 'string') next[key] = patch[key];
  }
  if (patch.shipping && typeof patch.shipping === 'object') next.shipping = cleanShipping(patch.shipping);
  // Kept before Shipping; loadConfig turns them into its stages, so once Shipping is saved they go.
  if (next.shipping) for (const k of ['baseBranches', 'productionBranches', 'productionBranch']) delete next[k];
  if (Array.isArray(patch.people)) {
    const seen = new Set();
    next.people = patch.people
      .filter((p) => p && typeof p.id === 'string' && typeof p.displayName === 'string' && !seen.has(p.id) && seen.add(p.id))
      .map((p) => ({ id: p.id, displayName: p.displayName, uniqueName: typeof p.uniqueName === 'string' ? p.uniqueName : '' }));
  }
  if (Array.isArray(patch.branchRules)) {
    next.branchRules = patch.branchRules
      .filter((r) => r && typeof r.pattern === 'string' && typeof r.folder === 'string')
      .slice(0, 20)
      .map((r) => ({ pattern: r.pattern.slice(0, 300), folder: r.folder.slice(0, 100) }));
  }
  for (const key of ['org', 'project']) {
    if (typeof patch[key] === 'string' && patch[key].trim()) next[key] = patch[key].trim().slice(0, 200);
  }
  if (typeof patch.releaseNotes === 'boolean') next.releaseNotes = patch.releaseNotes;
  if (typeof patch.devFeatures === 'boolean') next.devFeatures = patch.devFeatures;
  if (typeof patch.timeTracking === 'boolean') next.timeTracking = patch.timeTracking;
  if (typeof patch.updateChecks === 'boolean') next.updateChecks = patch.updateChecks;
  if (typeof patch.usePriority === 'boolean') next.usePriority = patch.usePriority;
  if (typeof patch.useStoryPoints === 'boolean') next.useStoryPoints = patch.useStoryPoints;
  if (typeof patch.timerStartsWork === 'boolean') next.timerStartsWork = patch.timerStartsWork;
  if (patch.automations && typeof patch.automations === 'object' && !Array.isArray(patch.automations)) {
    next.automations = { ...next.automations };
    for (const k of ['timerStart', 'intoNow', 'intoNext', 'leaveNext', 'claudeStart']) if (typeof patch.automations[k] === 'string') next.automations[k] = patch.automations[k].slice(0, 40);
    for (const k of ['claudePin', 'claudeTimer', 'finishedOff']) if (typeof patch.automations[k] === 'boolean') next.automations[k] = patch.automations[k];
  }
  // The finished state per work item type, e.g. { "User Story": "Resolved", "Task": "Closed" }.
  if (patch.finishStates && typeof patch.finishStates === 'object' && !Array.isArray(patch.finishStates)) {
    next.finishStates = Object.fromEntries(
      Object.entries(patch.finishStates)
        .filter(([t, s]) => t && typeof s === 'string' && s && t.length <= 100 && s.length <= 100)
        .slice(0, 40),
    );
  }
  // The state that starts work per type, e.g. { "User Story": "In Progress" }.
  if (patch.startStates && typeof patch.startStates === 'object' && !Array.isArray(patch.startStates)) {
    next.startStates = Object.fromEntries(
      Object.entries(patch.startStates)
        .filter(([t, s]) => t && typeof s === 'string' && s && t.length <= 100 && s.length <= 100)
        .slice(0, 40),
    );
  }
  if (patch.parkTo && typeof patch.parkTo === 'object' && !Array.isArray(patch.parkTo)) {
    next.parkTo = Object.fromEntries(
      Object.entries(patch.parkTo)
        .filter(([t, s]) => t && typeof s === 'string' && s && t.length <= 100 && s.length <= 100)
        .slice(0, 40),
    );
  }
  if (Array.isArray(patch.menuStates)) next.menuStates = [...new Set(patch.menuStates.filter((s) => typeof s === 'string' && s && s.length <= 100))].slice(0, 60);
  if (patch.stateMeanings && typeof patch.stateMeanings === 'object' && !Array.isArray(patch.stateMeanings)) {
    const ok = (m) => typeof m === 'string' && MEANINGS.includes(m);
    const out = {};
    for (const [s, m] of Object.entries(patch.stateMeanings).slice(0, 200)) {
      if (!s || s.length > 100) continue;
      if (ok(m)) out[s] = m;
      else if (m && typeof m === 'object' && !Array.isArray(m)) {
        const byType = Object.fromEntries(Object.entries(m).filter(([t, v]) => t && t.length <= 100 && ok(v)).slice(0, 40));
        if (Object.keys(byType).length) out[s] = byType;
      }
    }
    next.stateMeanings = out;
  }
  if (Array.isArray(patch.parkedStates)) next.parkedStates = [...new Set(patch.parkedStates.filter((s) => typeof s === 'string' && s && s.length <= 100))].slice(0, 40);
  if (typeof patch.releaseNoteProject === 'string') next.releaseNoteProject = patch.releaseNoteProject.slice(0, 300);
  if (typeof patch.branchGuidelines === 'string') next.branchGuidelines = patch.branchGuidelines.slice(0, 8000);
  if (patch.branchWiki === null) next.branchWiki = null;
  else if (patch.branchWiki && typeof patch.branchWiki.wiki === 'string') {
    const w = patch.branchWiki;
    next.branchWiki = { wiki: w.wiki, path: typeof w.path === 'string' ? w.path : '', id: Number.isInteger(w.id) ? w.id : null, url: typeof w.url === 'string' ? w.url : '' };
  }
  if (typeof patch.timerCheckInHours === 'number' && patch.timerCheckInHours >= 0 && patch.timerCheckInHours <= 24) next.timerCheckInHours = patch.timerCheckInHours;
  if (typeof patch.weekTargetHours === 'number' && patch.weekTargetHours > 0 && patch.weekTargetHours <= 80) next.weekTargetHours = patch.weekTargetHours;
  if (patch.reminders && typeof patch.reminders === 'object' && !Array.isArray(patch.reminders)) {
    const r = patch.reminders;
    const time = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
    next.reminders = { ...DEFAULTS.reminders, ...next.reminders };
    if ([15, 30, 60, 120, 240].includes(r.soon)) next.reminders.soon = r.soon;
    if (time(r.later)) next.reminders.later = r.later;
    if (time(r.morning)) next.reminders.morning = r.morning;
    if ([1, 2, 3, 4, 5].includes(r.weekday)) next.reminders.weekday = r.weekday;
  }
  if (typeof patch.timerEndOfDay === 'string' && /^(\d{2}:\d{2})?$/.test(patch.timerEndOfDay)) next.timerEndOfDay = patch.timerEndOfDay;
  if (typeof patch.notifySprintAdds === 'boolean') next.notifySprintAdds = patch.notifySprintAdds;
  if ([0, 1, 2, 3].includes(patch.upcomingSprints)) next.upcomingSprints = patch.upcomingSprints;
  if (Array.isArray(patch.carryOverOff)) next.carryOverOff = [...new Set(patch.carryOverOff.filter((t) => typeof t === 'string' && t && t.length <= 200))].slice(0, 50);
  if ([15, 30, 60, 120].includes(patch.notifyMinutes)) next.notifyMinutes = patch.notifyMinutes;
  if (patch.notifyKinds && typeof patch.notifyKinds === 'object') {
    next.notifyKinds = { ...DEFAULTS.notifyKinds, ...next.notifyKinds };
    for (const k of Object.keys(DEFAULTS.notifyKinds)) if (typeof patch.notifyKinds[k] === 'boolean') next.notifyKinds[k] = patch.notifyKinds[k];
  }
  if (patch.notifyAlerts && typeof patch.notifyAlerts === 'object') {
    next.notifyAlerts = { ...DEFAULTS.notifyAlerts, ...next.notifyAlerts };
    for (const k of Object.keys(DEFAULTS.notifyAlerts)) if (typeof patch.notifyAlerts[k] === 'boolean') next.notifyAlerts[k] = patch.notifyAlerts[k];
  }
  if (Array.isArray(patch.boardColumns)) {
    next.boardColumns = patch.boardColumns
      .filter((c) => c && typeof c.name === 'string' && Array.isArray(c.states))
      .slice(0, 12)
      .map((c) => ({ name: c.name.slice(0, 40), states: [...new Set(c.states.filter((s) => typeof s === 'string'))].slice(0, 30) }));
  }
  if (Array.isArray(patch.favoriteRepos)) {
    next.favoriteRepos = [...new Set(patch.favoriteRepos.filter((r) => typeof r === 'string'))];
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2) + '\n');
  return next;
}

// One KEY=value from .env text, unquoted. Node's util.parseEnv would do, but it needs Node 20.12, and Claude Code may
// start the MCP with an older system node.
function envValue(text, key) {
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*)$/);
    if (!m || m[1] !== key) continue;
    const v = m[2].trim();
    const q = v.match(/^(['"`])(.*)\1$/);
    return q ? q[2] : v.replace(/\s+#.*$/, '');
  }
  return '';
}

// Read .env on every call so a new or rotated PAT takes effect without restarting.
export function getPat() {
  let pat = '';
  try {
    pat = envValue(fs.readFileSync(ENV_PATH, 'utf8'), 'ADO_PAT');
  } catch {}
  pat = pat.trim() || (process.env.ADO_PAT || '').trim();
  if (!pat) {
    throw Object.assign(new Error('No Azure DevOps PAT is configured.'), { status: 401, code: 'pat_missing' });
  }
  return pat;
}

/** Writes ADO_PAT into .env, keeping any other lines. */
export function savePat(pat) {
  let lines = [];
  try {
    lines = fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/);
  } catch {}
  const line = `ADO_PAT=${pat}`;
  const idx = lines.findIndex((l) => /^\s*ADO_PAT\s*=/.test(l));
  if (idx >= 0) lines[idx] = line;
  else lines.unshift(line);
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(ENV_PATH, lines.join('\n').replace(/\n*$/, '\n'), { mode: 0o600 });
}

