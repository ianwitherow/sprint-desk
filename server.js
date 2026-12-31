import { cleanTags, spellLike } from "./lib/tags.js";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { APP_DIR, VERSION, getPat, loadConfig, saveConfig, savePat } from "./lib/config.js";
import { checkForUpdates, currentNotes, installUpdate, startUpdateChecks, updateStatus } from "./lib/updates.js";
import { capabilities, cannotWrite, rememberScopes } from "./lib/capabilities.js";
import { loadFocus, saveFocus } from "./lib/focus.js";
import * as timesheet from "./lib/timesheet.js";
import { deleteNote, listNotes, saveNote } from "./lib/notes.js";
import { addNote, editEntry, editNote, loadWorklog, logWork, removeEntry, removeNote, restoreEntry, restoreNote, setBranches, takeDueReminders } from "./lib/worklog.js";
import { forgetSession, listSessions, pingSession, restoreSession } from "./lib/sessions.js";
import { pipelineEnvironments, shippedDeployed, shippedMerged, yourPipelines } from "./lib/shipped.js";
import { activitySince, addEvents, addReminders, feedView, knownIds, lastChecked, markSeen, recordCheck, saveStagesSeen, setDismissed, stagesSeen } from "./lib/feed.js";
import { checkPullRequests, reachedEnvs } from "./lib/prwatch.js";
import { decodeEntities } from "./lib/links.js";
import { TEXTURES_DIR, addTexture, extractUrl, listTextures, nameFromFile, removeTexture, restoreTexture } from "./lib/textures.js";
import { Ado, AdoError, mapLimit } from "./lib/ado.js";
import { forget, lastSynced, markSynced, remember, searchIndex } from "./lib/searchindex.js";
import { itemStages } from "./lib/stages.js";
import { onTest } from "./lib/ontest.js";
import { itemActivity } from "./lib/itemactivity.js";
import { exportData, importData, summarize } from "./lib/backup.js";

// Which item types can be created from the Tree, and under which parent types.

const PUBLIC_DIR = path.join(APP_DIR, "web", "dist");
const MAX_UPLOAD = 130 * 1024 * 1024;
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
};

const cfg = loadConfig();
// Under IIS, HttpPlatformHandler or the ASP.NET Core Module picks the port and passes it in.
const port =
  Number(
    process.env.HTTP_PLATFORM_PORT ||
      process.env.ASPNETCORE_PORT ||
      process.env.PORT,
  ) || cfg.port;
let mePromise = null;

function ado() {
  return new Ado(loadConfig());
}

// Which build of the page is served: its hashed script's name. Every answer carries it, so a page that's been open
// across an update can offer to reload (lib/update.js). Read again when index.html changes.
let built = { at: 0, mtime: 0, id: "" };
function buildId() {
  if (Date.now() - built.at < 5000) return built.id;
  built.at = Date.now();
  try {
    const file = path.join(PUBLIC_DIR, "index.html");
    const { mtimeMs } = fs.statSync(file);
    if (mtimeMs !== built.mtime) built = { at: built.at, mtime: mtimeMs, id: fs.readFileSync(file, "utf8").match(/\/assets\/index-([\w-]+)\.js/)?.[1] || "" };
  } catch {
    built.id = "";
  }
  return built.id;
}

function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  const build = buildId();
  res.writeHead(status, {
    "Content-Type": isBuf
      ? "application/octet-stream"
      : "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...(build ? { "X-Build": build } : {}),
    ...headers,
  });
  res.end(isBuf ? body : JSON.stringify(body));
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new AdoError(413, `File is too large (${limit >= 1024 * 1024 ? `${Math.round(limit / 1024 / 1024)} MB` : `${Math.round(limit / 1024)} KB`} max).`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// The server holds the PAT, so only known host names may call it, on this exact origin.
// Rejecting other host names blocks DNS-rebinding attacks. *.localhost always resolves to this machine
// (browsers hard-wire it), so names like sprint.localhost are safe. The port varies: none behind IIS.
// Also allowed: the host name in dashboardUrl (e.g. sprintdesk.local, mapped in the hosts file), the
// names in allowedHosts (bindings Setup kept from an earlier IIS site) and 192.168.x.x addresses, so
// other devices on the LAN can reach it by IP. Only a literal address counts: a name like
// 192.168.1.6.evil.com would let DNS rebinding back in.
const dashboardHost = (() => {
  try {
    return new URL(cfg.dashboardUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
})();
const extraHosts = new Set(
  (Array.isArray(cfg.allowedHosts) ? cfg.allowedHosts : [])
    .filter((h) => typeof h === "string")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean),
);

function isLocalHost(host) {
  const m = /^([a-z0-9.-]+)(?::\d+)?$/i.exec(host || "");
  if (!m) return false;
  const name = m[1].toLowerCase();
  return (
    name === "localhost" ||
    name === "127.0.0.1" ||
    (dashboardHost !== "" && name === dashboardHost) ||
    extraHosts.has(name) ||
    /^192\.168\.\d{1,3}\.\d{1,3}$/.test(name) ||
    name.endsWith(".localhost")
  );
}

function allowed(req) {
  if (!isLocalHost(req.headers.host)) return false;
  if (req.method !== "GET") {
    const origin = req.headers.origin || "";
    if (!origin.startsWith("http://") || !isLocalHost(origin.slice(7)))
      return false;
  }
  return true;
}

function serveStatic(req, res, pathname) {
  // Textures the user added live in the data folder, not the built UI.
  const custom = pathname.startsWith("/textures-custom/");
  const root = custom ? TEXTURES_DIR : PUBLIC_DIR;
  const rel = pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(custom ? "/textures-custom/".length : 1));
  const file = path.resolve(root, rel);
  if (!file.startsWith(root + path.sep))
    return send(res, 404, { error: "Not found" });
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, { error: "Not found" });
    // The page is never cached: a restored tab would otherwise reuse an old copy whose hashed /assets/ files a
    // rebuild has since replaced, and load blank. Those files never change under their name, so they can be kept.
    const page = rel === "index.html";
    const hashed = !custom && rel.startsWith("assets/");
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
      "Cache-Control": page ? "no-store" : hashed ? "public, max-age=31536000, immutable" : "no-cache",
    });
    res.end(data);
  });
}

const json = async (req) =>
  JSON.parse((await readBody(req, 64 * 1024)).toString() || "{}");

/**
 * Snapshot of a row's title, type and nearest Feature, stored with the hours so past weeks keep their
 * names and the "by feature" summary works offline. Fetched once per work item.
 */
async function rowMeta(key, meta) {
  // A label row keeps the name it was given (the key is lowercase, so it can't stand in for it). Only a name sent with
  // the call sets one: a new row, or a rename.
  if (key.startsWith("label:")) {
    if (meta?.label && String(meta.label).trim())
      return { kind: "label", label: String(meta.label).trim().slice(0, 80) };
    return timesheet.getMeta(key) ? undefined : { kind: "label", label: key.slice(6) };
  }
  const have = timesheet.getMeta(key);
  if (have?.group) return undefined;
  const [s] = await ado()
    .summaries([Number(key.slice(3))])
    .catch(() => []);
  if (!s)
    return have
      ? undefined
      : { kind: "item", id: Number(key.slice(3)), title: meta?.title || key };
  return timesheet.itemMeta(s);
}

const BRANCH_KEYS = ['branchFormat', 'branchSeparator', 'branchCase', 'branchFolder', 'branchRules', 'branchGuidelines', 'branchWiki', 'shipping', 'boardColumns', 'timerCheckInHours', 'timerEndOfDay', 'weekTargetHours', 'focusFinishColumn', 'notifySprintAdds', 'notifyMinutes', 'notifyKinds', 'notifyAlerts', 'upcomingSprints', 'carryOverOff', 'usePriority', 'useStoryPoints', 'finishStates', 'startStates', 'stateMeanings', 'parkedStates', 'menuStates', 'parkTo', 'timerStartsWork', 'automations', 'devFeatures', 'timeTracking', 'updateChecks', 'reminders'];
const branchSettings = (c) => Object.fromEntries(BRANCH_KEYS.map((k) => [k, c[k]]));

/** When to next ask whether a timer is still running (Settings > Time tracking). */
const checkInFrom = (from) => timesheet.checkInFrom(from, loadConfig());

// Sprint checks run one at a time, so several open tabs asking together share one look at Azure DevOps.
let feedChain = Promise.resolve();
let prChain = Promise.resolve();
function checkSprint(team, force) {
  const run = feedChain.then(() => runSprintCheck(team, force));
  feedChain = run.catch(() => {});
  return run;
}

async function runSprintCheck(team, force) {
  const c = loadConfig();
  team = team || c.team;
  if (!team) throw new AdoError(400, "Choose your team first.");
  const last = lastChecked(team);
  const every = (c.notifyMinutes || 30) * 60000;
  // A minute's slack so a tab whose timer fires slightly early isn't turned away.
  if (!force && last && Date.now() - new Date(last).getTime() < every - 60000) return { skipped: true, events: [], feed: feedView() };
  const a = ado();
  const [me, sprint] = await Promise.all([a.me(), a.sprint(team, "current")]);
  const { iteration } = sprint;
  const byId = new Map(sprint.items.map((i) => [i.id, i]));
  const inSprint = sprint.items.filter((i) => i.inSprint && i.iterationPath?.toLowerCase() === iteration.path.toLowerCase());
  const known = knownIds(team, iteration.id);
  const fresh = known ? inSprint.filter((i) => !known.has(i.id)) : [];
  const stillIn = new Set(inSprint.map((i) => i.id));
  const gone = known ? [...known].filter((id) => !stillIn.has(id)) : [];
  const checkedAt = new Date().toISOString();
  const sprintPath = iteration.path.toLowerCase();
  const updatesOf = (id) => a.request(`/${a.proj}/_apis/wit/workItems/${id}/updates?$top=200&api-version=7.1`).catch(() => null);
  // Anyone's moves count, yours included, so a change made elsewhere (by Claude, say) doesn't go unnoticed.
  const sprintEvent = (kind, item, path, change, extra) => {
    const by = change.revisedBy;
    return {
      id: `${iteration.id}:${item.id}:${change.rev}${kind === "removed" ? ":out" : ""}`,
      kind,
      itemId: item.id,
      item: { id: item.id, type: item.type, title: item.title, state: item.state, assignedTo: item.assignedTo, path },
      team,
      iteration: { id: iteration.id, name: iteration.name, path: iteration.path },
      by: { id: by.id, displayName: by.displayName, uniqueName: by.uniqueName || "", imageUrl: by.imageUrl || "" },
      mine: by.id === me.id,
      forMe: by.id !== me.id && isMe(me, item.assignedTo),
      at: change.fields?.["System.ChangedDate"]?.newValue || checkedAt,
      batch: checkedAt,
      seen: false,
      dismissed: null,
      ...extra,
    };
  };
  const added = (
    await Promise.all(
      fresh.map(async (item) => {
        const updates = await updatesOf(item.id);
        // The change that brought it in: a move into this sprint, or a move into the team's area.
        const arrival = [...(updates?.value || [])]
          .reverse()
          .find((u) => u.fields?.["System.IterationPath"]?.newValue?.toLowerCase() === sprintPath || u.fields?.["System.AreaPath"]);
        if (!arrival?.revisedBy) return null;
        const path = [];
        for (let p = byId.get(item.parentId); p && path.length < 8; p = byId.get(p.parentId)) path.unshift({ id: p.id, type: p.type, title: p.title });
        return sprintEvent("added", item, path, arrival, { how: arrival.rev === 1 ? "created" : "moved" });
      }),
    )
  ).filter(Boolean);
  const goneItems = gone.length ? await a.summaries(gone).catch(() => []) : [];
  const removed = (
    await Promise.all(
      goneItems.map(async (item) => {
        const updates = await updatesOf(item.id);
        // The change that took it out: a move to another iteration, or out of the team's area.
        const exit = [...(updates?.value || [])]
          .reverse()
          .find((u) => u.fields?.["System.IterationPath"]?.oldValue?.toLowerCase() === sprintPath || u.fields?.["System.AreaPath"]);
        if (!exit?.revisedBy) return null;
        const to = exit.fields?.["System.IterationPath"]?.newValue;
        return sprintEvent("removed", item, item.path || [], exit, { to: to ? to.split("\\").pop() : null });
      }),
    )
  ).filter(Boolean);
  const kinds = { ...DEFAULT_KINDS, ...c.notifyKinds };
  // Comments and attachments are read back from Azure DevOps since the last look, so days with the app closed
  // still show up. The first look goes back a few days, quietly.
  const prevActivity = activitySince(team);
  const activityFrom = prevActivity ? new Date(Math.max(new Date(prevActivity).getTime(), Date.now() - 14 * 86400000)) : new Date(Date.now() - 3 * 86400000);
  const activity = await recentActivity(a, me, iteration, activityFrom, kinds, checkedAt).catch((e) => {
    console.error("Activity check failed:", e.message);
    return null;
  });
  const backlog = kinds.backlog === false ? [] : await backlogArrivals(a, team, me, activityFrom, checkedAt).catch((e) => {
    console.error("Backlog check failed:", e.message);
    return [];
  });
  // Each item's place in the tree, for the entries below.
  const withPath = (item) => {
    const path = [];
    for (let p = byId.get(item.parentId); p && path.length < 8; p = byId.get(p.parentId)) path.unshift({ id: p.id, type: p.type, title: p.title });
    return { ...item, path };
  };
  const changes = await sprintChanges(a, me, team, iteration, inSprint.map(withPath), activityFrom, kinds, checkedAt).catch((e) => {
    console.error("State check failed:", e.message);
    return [];
  });
  // What you (or Claude, as you) created anywhere else: the sprint and backlog checks have the rest, and the team's
  // sprint items are the sprint check's to report.
  const covered = new Set([...added, ...backlog].map((e) => e.itemId).concat(inSprint.map((i) => i.id)));
  const created = kinds.own === false ? [] : await ownCreations(a, me, team, activityFrom, checkedAt, covered).catch((e) => {
    console.error("New items check failed:", e.message);
    return [];
  });
  // Shipping's stages need a token that can read code; developer features don't matter.
  const code = await capabilities(a).then((r) => r.can?.code !== false).catch(() => true);
  const stages = kinds.stage === false || !code ? [] : await stageChanges(a, c, team, me, sprint, activityFrom, checkedAt).catch((e) => {
    console.error("Branch check failed:", e.message);
    return [];
  });
  const quiet = (e) => ({ ...e, seen: true });
  const { baseline, events } = recordCheck(
    team,
    iteration,
    inSprint,
    [
      ...[...added, ...removed].filter((e) => kinds.added || (kinds.assigned && e.forMe)),
      ...[...(activity || []), ...backlog, ...changes, ...created, ...stages].map((e) => (prevActivity ? e : quiet(e))),
    ],
    // A failed read leaves the old time, so the next check covers the gap.
    { activityAt: activity ? checkedAt : null },
  );
  // What to announce: the feed's entries holding something new, so an assignment that follows the add found by an
  // earlier check comes out as one "created and assigned you" entry.
  const unseen = new Set(events.filter((e) => !e.seen).map((e) => e.id));
  const feed = feedView();
  return { baseline, iteration: { id: iteration.id, name: iteration.name }, events: feed.events.filter((e) => (e.ids || [e.id]).some((id) => unseen.has(id))), feed };
}

const DEFAULT_KINDS = { assigned: true, added: true, backlog: true, mention: true, commentMine: true, commentSprint: false, attachment: true, own: true, state: true, reassigned: true, stage: true };

const person = (p) => ({ id: p?.id || "", displayName: p?.displayName || "Someone", uniqueName: p?.uniqueName || "", imageUrl: p?.imageUrl || "" });
/** An identity as an update has it: an object, or "Name <email>" text. */
const ident = (v) =>
  !v ? null : typeof v === "string" ? { id: "", displayName: v.replace(/\s*<[^>]*>\s*$/, ""), uniqueName: (v.match(/<([^>]+)>/) || [])[1] || "", imageUrl: "" } : person(v);
const snapOf = (item) => ({ id: item.id, type: item.type, title: item.title, state: item.state, assignedTo: item.assignedTo, path: item.path || [] });

/**
 * State changes and hand-offs on the sprint's items since `from`, by anyone (yours marked mine). Assignments to you are
 * recentActivity's. Changes in an item's first revision are its creation, which the sprint check reports.
 */
async function sprintChanges(a, me, team, iteration, items, from, kinds, batch) {
  if (kinds.state === false && kinds.reassigned === false) return [];
  const since = from.toISOString();
  const out = [];
  await mapLimit(
    items.filter((i) => (i.changedDate || "") > since),
    6,
    async (item) => {
      const updates = await a.request(`/${a.proj}/_apis/wit/workItems/${item.id}/updates?$top=200&api-version=7.1`).catch(() => null);
      for (const u of updates?.value || []) {
        const at = u.fields?.["System.ChangedDate"]?.newValue;
        if (u.rev === 1 || !at || at <= since || !u.revisedBy) continue;
        const own = isMe(me, u.revisedBy);
        const base = {
          itemId: item.id,
          item: snapOf(item),
          team,
          iteration: { id: iteration.id, name: iteration.name, path: iteration.path },
          by: person(u.revisedBy),
          mine: own,
          forMe: !own && isMe(me, item.assignedTo),
          at,
          batch,
          seen: false,
          dismissed: null,
        };
        const st = u.fields?.["System.State"];
        if (kinds.state !== false && st?.oldValue && st.newValue && st.oldValue !== st.newValue) out.push({ ...base, id: `st:${item.id}:${u.rev}`, kind: "state", from: st.oldValue, to: st.newValue });
        const as = u.fields?.["System.AssignedTo"];
        if (kinds.reassigned !== false && as && !isMe(me, as.newValue)) {
          const was = ident(as.oldValue);
          const now = ident(as.newValue);
          const key = (p) => (p ? (p.uniqueName || p.displayName).toLowerCase() : "");
          if (key(was) !== key(now)) out.push({ ...base, id: `ra:${item.id}:${u.rev}`, kind: "reassigned", from: was, to: now, fromYou: isMe(me, as.oldValue), forMe: base.forMe || isMe(me, as.oldValue) });
        }
      }
    },
  );
  return out;
}

/**
 * Work items you created since `from` (Claude, with your token, counts as you) that the sprint and backlog checks
 * didn't report (`covered`): an "added" entry marked `elsewhere`, saying where it went.
 */
async function ownCreations(a, me, team, from, batch, covered) {
  const day = new Date(from.getTime() - 86400000).toISOString().slice(0, 10);
  const res = await a.wiql(`SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.CreatedBy] = @Me AND [System.CreatedDate] >= '${day}'`, 200);
  const ids = (res.workItems || []).map((w) => w.id).filter((id) => !covered.has(id));
  if (!ids.length) return [];
  const since = from.toISOString();
  // The query goes by day: only what was created since the last look counts.
  const createdAt = new Map((await a.workItems(ids)).map((w) => [w.id, w.fields["System.CreatedDate"]]));
  const fresh = ids.filter((id) => (createdAt.get(id) || "") > since);
  if (!fresh.length) return [];
  return (await a.summaries(fresh)).map((item) => {
    const it = item.iterationPath || "";
    // An iteration path with no sprint under the project is the backlog.
    const sprint = it.includes("\\") ? it.split("\\").pop() : null;
    return {
      id: `cr:${item.id}`,
      kind: "added",
      how: "created",
      elsewhere: true,
      backlog: !sprint,
      itemId: item.id,
      item: snapOf(item),
      team,
      iteration: { id: "elsewhere", name: sprint || "the backlog", path: it },
      by: person(me),
      mine: true,
      forMe: false,
      at: createdAt.get(item.id),
      batch,
      seen: false,
      dismissed: null,
    };
  });
}

/**
 * Items whose work newly reached a tracked branch (Settings > Shipping): this sprint's, the last one's (production
 * often comes after), and your Desk's. The first look records where things stand; an item new to the watch counts only
 * if it got there since the last look. Each is dated when its work landed, when that's known.
 */
async function stageChanges(a, c, team, me, sprint, from, batch) {
  const wanted = (c.shipping?.stages || []).filter((st) => st.branches?.some((b) => b.pattern));
  if (!wanted.length) return [];
  const prev = await a.sprint(team, "previous").catch(() => null);
  const pool = new Map();
  for (const i of [...sprint.items, ...(prev?.items || [])]) if (i.inSprint && !pool.has(i.id)) pool.set(i.id, i);
  const focus = loadFocus();
  const pinned = [...(focus.now || []), ...(focus.next || [])].map((e) => e.id).filter((id) => !pool.has(id));
  if (pinned.length) for (const i of await a.summaries(pinned.slice(0, 50)).catch(() => [])) pool.set(i.id, i);
  const ids = [...pool.keys()].slice(0, 400);
  const saved = loadWorklog().items;
  const found = await itemStages(a, ids, wanted, (id) => (saved[id]?.branches || []).map((b) => b.name));
  const seen = stagesSeen(team);
  const next = { ...(seen || {}) };
  const since = from.toISOString();
  const out = [];
  for (const id of ids) {
    const s = found[id] || {};
    const now = wanted.map((st) => st.id).filter((k) => s[k]);
    const had = seen?.[id];
    delete next[id];
    next[id] = now;
    if (!seen) continue;
    for (const k of now) {
      // Only work that got there since: a stage that starts counting older work (a branch newly tracked, stages
      // combined) doesn't announce it.
      if (had?.includes(k) || (s[k].at && s[k].at <= since) || (!had && !s[k].at)) continue;
      const item = pool.get(id);
      out.push({
        id: `sg:${id}:${k}`,
        kind: "stage",
        stage: k,
        // Named as it was then, should the stage be renamed or removed later.
        label: wanted.find((st) => st.id === k)?.label || "",
        branches: s[k].branches,
        itemId: id,
        item: snapOf(item),
        team,
        // Whose work it is, for Activity's people filter; nobody "did" it.
        by: item.assignedTo ? person(item.assignedTo) : null,
        mine: false,
        forMe: isMe(me, item.assignedTo),
        at: s[k].at || batch,
        batch,
        seen: false,
        dismissed: null,
      });
    }
  }
  saveStagesSeen(team, next);
  return out;
}

/** Whether an identity (an object, or "Name <email>" text) is the signed-in user. */
function isMe(me, p) {
  if (!p) return false;
  if (typeof p === "string") return !!me.uniqueName && p.toLowerCase().includes(me.uniqueName.toLowerCase());
  return p.id === me.id || (!!p.uniqueName && p.uniqueName.toLowerCase() === me.uniqueName?.toLowerCase());
}

/** Comment HTML as plain text, with mentions as @Name. */
function commentText(html, me) {
  return decodeEntities(
    String(html || "")
      .replace(/<a [^>]*data-vss-mention[^>]*>(.*?)<\/a>/gi, "$1")
      .replace(/@<([0-9a-f-]{36})>/gi, (_, id) => (id.toLowerCase() === me.id.toLowerCase() ? "@you" : "@someone"))
      .replace(/<br\s*\/?>|<\/(div|p|li)>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Comments and attachments others added since `from` to items assigned to you, in the sprint, or mentioning you
 * (@RecentMentions covers the last 30 days, whatever the item), and items others assigned to you in any sprint.
 */
async function recentActivity(a, me, iteration, from, kinds, batch) {
  const path = iteration.path.toLowerCase();
  const scope = [];
  if (kinds.commentMine || kinds.attachment || kinds.assigned) scope.push("[System.AssignedTo] = @Me");
  if (kinds.commentSprint) scope.push(`[System.IterationPath] = '${iteration.path.replace(/'/g, "''")}'`);
  if (kinds.mention) scope.push("[System.Id] IN (@RecentMentions)");
  if (!scope.length) return [];
  // WIQL compares whole days; exact times are checked per comment below.
  const day = new Date(from.getTime() - 86400000).toISOString().slice(0, 10);
  const res = await a.wiql(`SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.ChangedDate] >= '${day}' AND (${scope.join(" OR ")})`, 200);
  const ids = (res.workItems || []).map((w) => w.id);
  if (!ids.length) return [];
  const items = await a.summaries(ids);
  const since = from.toISOString();
  const mine = (p) => isMe(me, p);
  const out = [];
  const queue = [...items];
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let item; (item = queue.shift()); ) {
        const assigned = mine(item.assignedTo);
        const inSprint = item.iterationPath?.toLowerCase() === path;
        const snap = { id: item.id, type: item.type, title: item.title, state: item.state, assignedTo: item.assignedTo, path: item.path };
        const base = { itemId: item.id, item: snap, iteration: { id: iteration.id, name: iteration.name, path: iteration.path }, batch, seen: false, dismissed: null };
        const [comments, updates] = await Promise.all([
          a.request(`/${a.proj}/_apis/wit/workItems/${item.id}/comments?$top=50&$expand=renderedText&api-version=7.1-preview.4`).catch(() => null),
          (kinds.attachment || kinds.assigned) && assigned ? a.request(`/${a.proj}/_apis/wit/workItems/${item.id}/updates?$top=200&api-version=7.1`).catch(() => null) : null,
        ]);
        for (const cm of comments?.comments || []) {
          if (cm.createdDate <= since || mine(cm.createdBy) || cm.isDeleted) continue;
          const mention = (cm.text || "").toLowerCase().includes(me.id.toLowerCase());
          const reason = mention && kinds.mention ? "mention" : assigned && kinds.commentMine ? "assigned" : inSprint && kinds.commentSprint ? "sprint" : null;
          if (!reason) continue;
          out.push({ ...base, id: `c:${item.id}:${cm.id}`, kind: reason === "mention" ? "mention" : "comment", reason, by: person(cm.createdBy), at: cm.createdDate, text: commentText(a.commentHtml(cm), me).slice(0, 600) });
        }
        for (const u of updates?.value || []) {
          const own = mine(u.revisedBy);
          const to = u.fields?.["System.AssignedTo"];
          const changed = u.fields?.["System.ChangedDate"]?.newValue;
          // Your own assignments are kept too, marked mine: Claude works with your token, so an item it makes for you
          // is on paper your own. Settings' "Your own changes" decides whether they show (lib/feed.js).
          const made = u.rev === 1;
          if (kinds.assigned && to && mine(to.newValue) && !mine(to.oldValue) && changed > since) {
            out.push({ ...base, id: `as:${item.id}:${u.rev}`, kind: "assigned", reason: "assigned", by: person(u.revisedBy), at: changed, ...(made ? { how: "created" } : {}), ...(own ? { mine: true } : {}) });
          }
          if (own || !kinds.attachment) continue;
          for (const rel of u.relations?.added || []) {
            if (rel.rel !== "AttachedFile") continue;
            const at = rel.attributes?.authorizedDate || u.fields?.["System.ChangedDate"]?.newValue;
            if (!at || at <= since) continue;
            const name = rel.attributes?.name || decodeURIComponent((rel.url.split("fileName=")[1] || "attachment").split("&")[0]);
            out.push({ ...base, id: `a:${item.id}:${u.rev}:${name}`, kind: "attachment", reason: "assigned", by: person(u.revisedBy), at, attachment: { name, url: rel.url } });
          }
        }
      }
    }),
  );
  return out;
}

/**
 * Work new on the team's backlog since `from`: created there, or moved there from outside the team (another team's
 * area or iteration, the project root). Moves back from the team's own sprints are left out: the sprint check reports
 * those as taken out. Each is an "added" event with `backlog` set, so it reads as added to the backlog.
 */
async function backlogArrivals(a, team, me, from, batch) {
  const [ts, areas, iterations, types] = await Promise.all([a.teamSettings(team), a.teamAreas(team), a.iterations(team), a.workItemTypes()]);
  const q = (v) => `'${v.replace(/'/g, "''")}'`;
  const day = new Date(from.getTime() - 86400000).toISOString().slice(0, 10);
  const res = await a.wiql(
    `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.ChangedDate] >= '${day}' AND (${ts.backlogPaths.map((p) => `[System.IterationPath] = ${q(p)}`).join(" OR ")})${await a.areaClause(team)}`,
    200,
  );
  const ids = (res.workItems || []).map((w) => w.id);
  if (!ids.length) return [];
  const since = from.toISOString();
  const lower = (p) => (p || "").toLowerCase();
  const backlogPaths = new Set(ts.backlogPaths.map(lower));
  const sprints = iterations.map((i) => lower(i.path)).filter((p) => p && !backlogPaths.has(p));
  const inSprints = (p) => sprints.some((s) => p === s || p.startsWith(`${s}\\`));
  const inArea = (p) => areas.some((v) => p === lower(v.value) || (v.includeChildren && p.startsWith(`${lower(v.value)}\\`)));
  const ended = (i) => ["Completed", "Removed"].includes(types[i.type]?.states[i.state]?.category);
  const iteration = { id: "backlog", name: "the backlog", path: ts.backlogIteration };
  const out = [];
  const queue = (await a.summaries(ids)).filter((i) => !ended(i));
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let item; (item = queue.shift()); ) {
        const updates = await a.request(`/${a.proj}/_apis/wit/workItems/${item.id}/updates?$top=200&api-version=7.1`).catch(() => null);
        // The last change to where it sits says how it got there.
        const u = [...(updates?.value || [])].reverse().find((x) => x.rev === 1 || x.fields?.["System.IterationPath"] || x.fields?.["System.AreaPath"]);
        if (!u?.revisedBy) continue;
        const at = u.fields?.["System.ChangedDate"]?.newValue || u.fields?.["System.CreatedDate"]?.newValue;
        if (!at || at <= since) continue;
        const it = u.fields?.["System.IterationPath"];
        const area = u.fields?.["System.AreaPath"];
        const created = u.rev === 1;
        const arrived = created || (it ? !backlogPaths.has(lower(it.oldValue)) && !inSprints(lower(it.oldValue)) : !inArea(lower(area?.oldValue)));
        if (!arrived) continue;
        const by = person(u.revisedBy);
        out.push({
          id: `bl:${item.id}:${u.rev}`,
          kind: "added",
          backlog: true,
          how: created ? "created" : "moved",
          itemId: item.id,
          item: { id: item.id, type: item.type, title: item.title, state: item.state, assignedTo: item.assignedTo, path: item.path },
          team,
          iteration,
          by,
          mine: by.id === me.id,
          forMe: by.id !== me.id && isMe(me, item.assignedTo),
          at,
          batch,
          seen: false,
          dismissed: null,
        });
      }
    }),
  );
  return out;
}

// Errors from trying an organization and token that aren't saved yet. Never a 401: the page treats those as the saved token failing.
function placeError(e, org) {
  if (e.status === 401)
    return Object.assign(new AdoError(400, `That token doesn't work for the "${org}" organization. Check that it was created there and has every scope listed.`), { code: "pat_invalid" });
  if (e.status === 404) return new AdoError(400, `No Azure DevOps organization named "${org}".`);
  return e;
}

// ---- Sprint cache
// A sprint, the backlog or Everything takes Azure DevOps one to several seconds (Everything: about 20 requests). Each
// answer is kept: within FRESH_MS it's reused as is; up to STALE_MS it's still answered at once while a fresh copy
// loads for the next ask (the dashboard asks every minute). A change to work made through this server (writeGen)
// drops them all, so an edit never shows its old value. Loading a team's sprint also loads its backlog and Everything in
// the background, so switching to them is instant.
const FRESH_MS = 15 * 1000;
const STALE_MS = 10 * 60 * 1000;
const sprintCache = new Map();
let writeGen = 0;
// Requests that change work items, or what a sprint answer is made from (settings, the token, the project).
const CHANGES_WORK = /^\/api\/(workitems?|config|pat|projects|backup\/import)(\/|$)/;

// The search index is per organization and project.
const indexKey = () => {
  const c = loadConfig();
  return `${c.org}|${c.project}`;
};
// Learns what was loaded, for instant search; never fails what it's given.
const learn = (list) => {
  try {
    remember(indexKey(), list);
  } catch {
    // A cache only.
  }
  return list;
};

// Sweeps the project's work into the search index, so a search finds closed or other teams' work at once too: the
// last year the first time, then what's changed since. At most every 15 minutes, as the dashboard loads sprints.
let indexSweep = null;
let indexSweepAt = 0;
function sweepIndex() {
  if (indexSweep || Date.now() - indexSweepAt < 15 * 60000) return;
  indexSweepAt = Date.now();
  const key = indexKey();
  const a = ado();
  const from = lastSynced(key);
  const started = new Date().toISOString();
  // WIQL compares whole days: a day's margin covers time zones.
  const since = from ? `'${new Date(Date.parse(from) - 86400000).toISOString().slice(0, 10)}'` : "@Today - 365";
  // Removed items too, so an item removed since is marked so (searches leave those out).
  indexSweep = a
    .wiql(`SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.ChangedDate] >= ${since} ORDER BY [System.ChangedDate] DESC`, 5000)
    .then(async (r) => {
      const items = (await a.workItems((r.workItems || []).map((w) => w.id))).map((w) => a.summarize(w, null));
      if (key !== indexKey()) return;
      remember(key, items);
      markSynced(key, started);
    })
    .catch(() => {})
    .finally(() => (indexSweep = null));
}

function loadSprint(team, sel) {
  const key = `${team}|${sel}`;
  const gen = writeGen;
  const hit = sprintCache.get(key);
  if (hit?.loading && hit.gen === gen) return hit.loading;
  const loading = ado()
    .sprint(team, sel)
    .then((value) => {
      if (writeGen === gen) sprintCache.set(key, { gen, at: Date.now(), value });
      learn(value?.items);
      return value;
    })
    .finally(() => {
      const cur = sprintCache.get(key);
      if (cur?.loading === loading) cur.loading = null;
    });
  sprintCache.set(key, { ...(hit?.gen === gen ? hit : {}), gen, loading });
  return loading;
}

async function sprintCached(team, sel) {
  const key = `${team}|${sel}`;
  const hit = sprintCache.get(key);
  const age = hit?.value && hit.gen === writeGen ? Date.now() - hit.at : Infinity;
  if (sel !== "backlog" && sel !== "everything") warmTeam(team);
  sweepIndex();
  if (age < FRESH_MS) return hit.value;
  if (age < STALE_MS) {
    if (!hit.loading) loadSprint(team, sel).catch(() => {});
    return hit.value;
  }
  return loadSprint(team, sel);
}

function warmTeam(team) {
  for (const sel of ["backlog", "everything"]) {
    const hit = sprintCache.get(`${team}|${sel}`);
    if (hit?.loading || (hit?.value && hit.gen === writeGen && Date.now() - hit.at < STALE_MS)) continue;
    loadSprint(team, sel).catch(() => {});
  }
}

const routes = [
  // Settings > Updates (lib/updates.js).
  ["GET", /^\/api\/updates$/, async () => updateStatus()],
  ["POST", /^\/api\/updates\/check$/, async () => checkForUpdates()],
  ["GET", /^\/api\/updates\/notes$/, async () => currentNotes()],
  ["POST", /^\/api\/updates\/install$/, async () => installUpdate()],
  [
    "GET",
    /^\/api\/wiki\/pages$/,
    async () => ado().wikiPages(),
  ],
  [
    "GET",
    /^\/api\/wiki\/page$/,
    async (req, url) => ado().wikiPage(JSON.parse(url.searchParams.get("ref") || "null")),
  ],
  [
    "GET",
    /^\/api\/config$/,
    async () => {
      const c = loadConfig();
      if (!c.org || !c.project) throw Object.assign(new AdoError(401, "Choose your Azure DevOps organization and project."), { code: "setup_needed" });
      mePromise ??= ado()
        .me()
        .catch((e) => {
          mePromise = null;
          throw e;
        });
      const me = await mePromise;
      return {
        org: c.org,
        project: c.project,
        team: c.team,
        defaultRepo: c.defaultRepo,
        ...branchSettings(c),
        favoriteRepos: c.favoriteRepos,
        people: c.people,
        releaseNotes: c.releaseNotes,
        releaseNoteProject: c.releaseNoteProject,
        taskCategories: c.taskCategoryField ? c.taskCategories || [] : [],
        me,
      };
    },
  ],
  [
    "POST",
    /^\/api\/config$/,
    async (req) => {
      const body = JSON.parse(
        (await readBody(req, 64 * 1024)).toString() || "{}",
      );
      // The organization and project change only through /api/pat, which checks them first.
      const { org, project, ...patch } = body;
      const c = saveConfig(patch);
      return {
        team: c.team,
        defaultRepo: c.defaultRepo,
        ...branchSettings(c),
        favoriteRepos: c.favoriteRepos,
        people: c.people,
        releaseNotes: c.releaseNotes,
        releaseNoteProject: c.releaseNoteProject,
        taskCategories: c.taskCategoryField ? c.taskCategories || [] : [],
      };
    },
  ],
  [
    "POST",
    /^\/api\/pat$/,
    async (req) => {
      const { pat, org, project } = JSON.parse(
        (await readBody(req, 16 * 1024)).toString() || "{}",
      );
      const token = typeof pat === "string" ? pat.trim() : "";
      const current = loadConfig();
      const place = {
        org: typeof org === "string" && org.trim() ? org.trim() : current.org,
        project: typeof project === "string" && project.trim() ? project.trim() : current.project,
      };
      if (!place.org || !place.project) throw new AdoError(400, "Enter your organization and project.");
      // A new token is required unless only the organization or project is changing.
      const moving = place.org !== current.org || place.project !== current.project;
      if ((!token && !moving) || /\s/.test(token))
        throw new AdoError(
          400,
          "Paste the token exactly as Azure DevOps showed it.",
        );
      // Validate before saving so a typo never replaces a working token or setup.
      const probe = new Ado({ ...current, ...place }, token || null);
      const me = await probe.me().catch((e) => {
        throw placeError(e, place.org);
      });
      await probe.request(`/_apis/projects/${encodeURIComponent(place.project)}?api-version=7.1`).catch((e) => {
        throw new AdoError(400, e.status === 404 ? `No project named "${place.project}" in ${place.org}.` : e.message);
      });
      if (token) savePat(token);
      // Teams belong to a project, so a different project starts without one.
      if (moving) saveConfig({ ...place, team: current.project === place.project && current.org === place.org ? current.team : "" });
      mePromise = Promise.resolve(me);
      return { ok: true, me, ...place };
    },
  ],
  // Readable before setup is finished, so the connect form can show what's configured.
  ["GET", /^\/api\/connection$/, () => ({ org: loadConfig().org, project: loadConfig().project })],
  // An organization's projects, for the project list on the connect form and in Settings.
  // Uses the pasted token if there is one, otherwise the saved one. Needs Project and Team (Read).
  [
    "POST",
    /^\/api\/projects$/,
    async (req) => {
      const { pat, org } = JSON.parse((await readBody(req, 16 * 1024)).toString() || "{}");
      const token = typeof pat === "string" ? pat.trim() : "";
      const name = typeof org === "string" ? org.trim() : "";
      if (!name) throw new AdoError(400, "Enter your organization.");
      if (/\s/.test(token)) throw new AdoError(400, "Paste the token exactly as Azure DevOps showed it.");
      const probe = new Ado({ ...loadConfig(), org: name }, token || null);
      const data = await probe.request(`/_apis/projects?$top=1000&api-version=7.1`).catch((e) => {
        throw placeError(e, name);
      });
      const projects = (data.value || []).map((p) => ({ id: p.id, name: p.name, description: p.description || "" }));
      return { projects: projects.sort((a, b) => a.name.localeCompare(b.name)) };
    },
  ],
  // Export and import of hours, notes, Desk lanes and settings.
  ["GET", /^\/api\/backup$/, () => exportData()],
  ["POST", /^\/api\/backup\/inspect$/, async (req) => summarize(JSON.parse((await readBody(req, 50 * 1024 * 1024)).toString() || "{}"))],
  [
    "POST",
    /^\/api\/backup\/import$/,
    async (req) => {
      const { backup, parts } = JSON.parse((await readBody(req, 50 * 1024 * 1024)).toString() || "{}");
      return importData(backup, Array.isArray(parts) ? parts : []);
    },
  ],
  ["GET", /^\/api\/focus$/, () => loadFocus()],
  [
    "PUT",
    /^\/api\/focus$/,
    async (req) =>
      saveFocus(
        JSON.parse((await readBody(req, 64 * 1024)).toString() || "{}"),
      ),
  ],
  [
    "GET",
    /^\/api\/timesheet$/,
    (req, url) =>
      timesheet.getWeek(
        url.searchParams.get("week") || timesheet.weekOf(new Date()),
      ),
  ],
  ["GET", /^\/api\/timesheet\/weeks$/, () => timesheet.listWeeks()],
  [
    "PUT",
    /^\/api\/timesheet\/cell$/,
    async (req) => {
      const b = await json(req);
      return timesheet.setCell({
        ...b,
        meta: await rowMeta(b.key || "", b.meta),
      });
    },
  ],
  [
    "POST",
    /^\/api\/timesheet\/adjust$/,
    async (req) => {
      const b = await json(req);
      return timesheet.adjust({
        ...b,
        meta: await rowMeta(b.key || "", b.meta),
      });
    },
  ],
  [
    "POST",
    /^\/api\/timesheet\/row$/,
    async (req) => {
      const b = await json(req);
      return timesheet.addRow({
        ...b,
        meta: await rowMeta(b.key || "", b.meta),
      });
    },
  ],
  ["POST", /^\/api\/timesheet\/copy-rows$/, async (req) => timesheet.copyRows(await json(req))],
  ["POST", /^\/api\/timesheet\/copy-rows\/undo$/, async (req) => timesheet.uncopyRows(await json(req))],
  ["GET", /^\/api\/feed$/, () => feedView()],
  [
    "POST",
    /^\/api\/feed\/check$/,
    async (req) => {
      const { team, force } = await json(req);
      return checkSprint(typeof team === "string" ? team : "", !!force);
    },
  ],
  // Your pull requests: merged, then each environment they reach (lib/prwatch.js). Tabs ask every minute; it looks
  // every few, and right away when forced (Check now).
  [
    "POST",
    /^\/api\/feed\/prs$/,
    async (req) => {
      const { force } = await json(req).catch(() => ({}));
      if (loadConfig().devFeatures === false) return { skipped: true, events: [], feed: feedView() };
      const run = prChain.then(() => checkPullRequests(ado(), { force: !!force }));
      prChain = run.catch(() => {});
      const { skipped, events } = await run;
      const fresh = new Set(addEvents(events).map((e) => e.id));
      const feed = feedView();
      return { skipped, events: feed.events.filter((e) => (e.ids || [e.id]).some((id) => fresh.has(id))), feed };
    },
  ],
  // What linked pull requests are (open, merged...), for the marks on rows and the card's list, with the environments
  // yours have reached.
  [
    "GET",
    /^\/api\/prs$/,
    async (req, url) => {
      const ids = (url.searchParams.get("ids") || "").split(",").map(Number).filter((n) => n > 0);
      const prs = ids.length ? await ado().prStatuses(ids) : {};
      const envs = reachedEnvs(loadConfig().shipping);
      for (const pr of Object.values(prs)) if (envs[pr.id]) pr.envs = envs[pr.id];
      return prs;
    },
  ],
  // How far items' work has gone: the Shipping stages it has reached (Settings > Shipping), by commit.
  [
    "GET",
    /^\/api\/stages$/,
    (req, url) => {
      const ids = [...new Set((url.searchParams.get("ids") || "").split(",").map(Number).filter((n) => n > 0))].slice(0, 400);
      const c = loadConfig();
      const saved = loadWorklog().items;
      return itemStages(ado(), ids, c.shipping?.stages || [], (id) => (saved[id]?.branches || []).map((b) => b.name));
    },
  ],
  // Which test environment (Settings > Shipping) items' work is deployed to right now. Without the scopes: nowhere.
  [
    "GET",
    /^\/api\/on-test$/,
    (req, url) => {
      const ids = [...new Set((url.searchParams.get("ids") || "").split(",").map(Number).filter((n) => n > 0))].slice(0, 400);
      const c = loadConfig();
      const saved = loadWorklog().items;
      return onTest(ado(), ids, c.shipping, (id) => (saved[id]?.branches || []).map((b) => b.name)).catch((e) => {
        if (e.code === "release_scope" || e.code === "scope_missing") return {};
        throw e;
      });
    },
  ],
  [
    "GET",
    /^\/api\/shipped$/,
    (req, url) => {
      // The Shipped page: work that reached a Shipping stage lately (merged), or a pipeline deployed (deployed).
      const c = loadConfig();
      const days = Math.min(90, Math.max(1, Number(url.searchParams.get("days")) || 14));
      const team = url.searchParams.get("team") || c.team;
      const worklog = loadWorklog().items;
      const extraIds = Object.entries(worklog).filter(([, v]) => v.branches?.length).map(([id]) => Number(id)).slice(-100);
      if (url.searchParams.get("mode") === "deployed") return shippedDeployed(ado(), { team, days, extraIds });
      return shippedMerged(ado(), { team, days, extraIds, stages: c.shipping?.stages || [], savedBranches: (id) => (worklog[id]?.branches || []).map((b) => b.name) });
    },
  ],
  ["GET", /^\/api\/shipping\/environments$/, () => pipelineEnvironments(ado())],
  ["POST", /^\/api\/feed\/seen$/, () => markSeen()],
  [
    "POST",
    /^\/api\/feed\/dismiss$/,
    async (req) => {
      const { ids, undo } = await json(req);
      return setDismissed(Array.isArray(ids) ? ids.filter((x) => typeof x === "string") : [], !undo);
    },
  ],
  [
    "GET",
    /^\/api\/token\/scopes$/,
    async () => {
      const a = ado();
      const r = await a.tokenScopes();
      rememberScopes(a.cfg, getPat(), r);
      return r;
    },
  ],
  // What the saved token can do, so the app hides what needs a scope it lacks (lib/capabilities.js).
  ["GET", /^\/api\/capabilities$/, () => capabilities(ado())],
  // The same check for a token that isn't saved yet, so the connect form can flag missing scopes before saving.
  // Organization and project default to the saved ones (a replacement token for the same place).
  [
    "POST",
    /^\/api\/token\/scopes$/,
    async (req) => {
      const { pat, org, project } = JSON.parse((await readBody(req, 16 * 1024)).toString() || "{}");
      const token = typeof pat === "string" ? pat.trim() : "";
      const current = loadConfig();
      const place = {
        org: typeof org === "string" && org.trim() ? org.trim() : current.org,
        project: typeof project === "string" && project.trim() ? project.trim() : current.project,
      };
      if (!place.org || !place.project) throw new AdoError(400, "Enter your organization and project.");
      if (!token || /\s/.test(token)) throw new AdoError(400, "Paste the token exactly as Azure DevOps showed it.");
      const sameProject = place.org === current.org && place.project === current.project;
      const probe = new Ado({ ...current, ...place, team: sameProject ? current.team : "" }, token);
      // A token that doesn't work at all would fail every check; say that once instead.
      await probe.me().catch((e) => {
        throw placeError(e, place.org);
      });
      const r = await probe.tokenScopes();
      // Kept for when this token is saved, so the app knows what it can do straight away.
      rememberScopes(probe.cfg, token, r);
      return r;
    },
  ],
  ["GET", /^\/api\/textures$/, () => listTextures()],
  [
    // Suggests a name for pasted CSS or a link before it's added.
    "GET",
    /^\/api\/textures\/name$/,
    (req, url) => {
      const u = extractUrl(url.searchParams.get("input"));
      return { name: nameFromFile(path.basename(u.pathname, path.extname(u.pathname))) };
    },
  ],
  [
    "POST",
    /^\/api\/textures$/,
    async (req) => {
      const { input, name } = await json(req);
      return addTexture(input, name);
    },
  ],
  ["DELETE", /^\/api\/textures\/([\w-]+)$/, (req, url, m) => removeTexture(m[1])],
  [
    "POST",
    /^\/api\/textures\/restore$/,
    async (req) => {
      const b = await json(req);
      return restoreTexture(b.id, b.name);
    },
  ],
  [
    "GET",
    /^\/api\/timesheet\/entries$/,
    (req, url) => timesheet.listEntries(url.searchParams.get("week") || timesheet.weekOf(new Date())),
  ],
  ["PATCH", /^\/api\/timesheet\/label$/, async (req) => timesheet.renameLabel(await json(req))],
  ["GET", /^\/api\/timesheet\/labels$/, () => timesheet.listLabels()],
  ["POST", /^\/api\/timesheet\/labels\/hide$/, async (req) => timesheet.hideLabel(await json(req))],
  [
    "PATCH",
    /^\/api\/timesheet\/entries\/([^/]+)$/,
    async (req, url, m) => timesheet.updateEntry(decodeURIComponent(m[1]), await json(req)),
  ],
  ["DELETE", /^\/api\/timesheet\/entries\/([^/]+)$/, (req, url, m) => timesheet.deleteEntry(decodeURIComponent(m[1]))],
  [
    "POST",
    /^\/api\/timesheet\/entries\/restore$/,
    async (req) => timesheet.restoreEntry((await json(req)).entry),
  ],
  ["POST", /^\/api\/timesheet\/rows\/order$/, async (req) => timesheet.reorderRows(await json(req))],
  ["POST", /^\/api\/timesheet\/row\/restore$/, async (req) => timesheet.restoreRow(await json(req))],
  [
    "DELETE",
    /^\/api\/timesheet\/row$/,
    (req, url) =>
      timesheet.removeRow({
        week: url.searchParams.get("week"),
        key: url.searchParams.get("key"),
      }),
  ],
  ["GET", /^\/api\/timer$/, () => {
    const timer = timesheet.getTimer();
    // Timers started before check-ins existed get one counted from their start.
    return {
      timer: timer && timer.checkInAt === undefined ? { ...timer, checkInAt: checkInFrom(new Date(timer.start)) } : timer,
      timers: timesheet.getTimers(),
      paused: timesheet.getPaused(),
    };
  }],
  ["DELETE", /^\/api\/timer\/list\/([^/]+)$/, (req, url, m) => timesheet.removeFromTimers(decodeURIComponent(m[1]))],
  [
    // Signs you were working on an item since `since`, newest first, to help pick when a timer really stopped.
    "GET",
    /^\/api\/timer\/activity$/,
    async (req, url) => {
      const id = Number(url.searchParams.get("id"));
      const since = url.searchParams.get("since") || new Date(0).toISOString();
      if (!id) throw new AdoError(400, "id is required");
      const a = ado();
      const cfg = loadConfig();
      const me = await a.me();
      const inRange = (at) => at && at >= since;
      const events = [];
      // Pushes and Claude sessions are developer features: off, the check-in offers only the item's own updates.
      const dev = cfg.devFeatures !== false;
      const [pushes, updates] = await Promise.all([
        dev && cfg.defaultRepo ? a.pushes(cfg.defaultRepo, 60).catch(() => null) : null,
        a.request(`/${a.proj}/_apis/wit/workItems/${id}/updates?$top=200&api-version=7.1`).catch(() => null),
      ]);
      for (const p of pushes?.pushes || []) {
        if (p.pushedBy?.id !== me.id || !inRange(p.date)) continue;
        const branch = p.refs.find((r) => r.name.includes(String(id))) || (p.commits.some((c) => c.message?.includes(`#${id}`)) ? p.refs[0] : null);
        if (branch) events.push({ kind: "push", at: p.date, label: `Pushed ${branch.name}` });
      }
      const changedAt = (u) => u.fields?.["System.ChangedDate"]?.newValue;
      const mine = (updates?.value || []).filter((u) => u.revisedBy?.id === me.id && inRange(changedAt(u)));
      if (mine.length) events.push({ kind: "ado", at: changedAt(mine[mine.length - 1]), label: "Updated it in Azure DevOps" });
      for (const s of dev ? listSessions() : []) {
        if (!s.items?.some((i) => i.id === id)) continue;
        const at = s.lastActivity || s.lastSeen;
        if (inRange(at)) events.push({ kind: "claude", at, label: `Claude session: ${s.note || s.title || "untitled"}` });
      }
      return events.sort((x, y) => y.at.localeCompare(x.at)).slice(0, 4);
    },
  ],
  ["POST", /^\/api\/timer\/snooze$/, () => timesheet.snoozeTimer(checkInFrom(new Date()))],
  [
    "POST",
    /^\/api\/timer\/shift$/,
    async (req) => timesheet.shiftTimer(Number((await json(req)).ms) || 0),
  ],
  [
    "POST",
    /^\/api\/timer\/start$/,
    async (req) => {
      const b = await json(req);
      return timesheet.startTimer({
        ...b,
        meta: await rowMeta(b.key || "", b.meta),
        checkInAt: checkInFrom(new Date()),
      });
    },
  ],
  [
    "POST",
    /^\/api\/timer\/stop$/,
    async (req) => timesheet.stopTimer(await json(req)),
  ],
  ["POST", /^\/api\/timer\/discard$/, () => timesheet.discardTimer()],
  ["POST", /^\/api\/timer\/restore$/, async (req) => timesheet.restoreTimer(await json(req))],
  ["POST", /^\/api\/timer\/list\/restore$/, async (req) => timesheet.restoreToTimers(await json(req))],
  [
    "POST",
    /^\/api\/timer\/start-at$/,
    async (req) => timesheet.setTimerStart(await json(req)),
  ],
  [
    "GET",
    /^\/api\/items$/,
    (req, url) => {
      const ids = (url.searchParams.get("ids") || "")
        .split(",")
        .map(Number)
        .filter((n) => Number.isInteger(n) && n > 0);
      return ids.length ? ado().summaries(ids.slice(0, 100)).then(learn) : [];
    },
  ],
  ["GET", /^\/api\/teams$/, () => ado().teams()],
  ["GET", /^\/api\/sessions$/, () => listSessions()],
  [
    "POST",
    /^\/api\/sessions\/([\w-]+)\/ping$/,
    (req, url, m) => pingSession(m[1]),
  ],
  ["POST", /^\/api\/sessions\/restore$/, async (req) => restoreSession((await json(req)).session)],
  [
    "DELETE",
    /^\/api\/sessions\/([\w-]+)$/,
    (req, url, m) => forgetSession(m[1]),
  ],
  [
    "GET",
    /^\/api\/releases$/,
    (req, url) =>
      ado().releases({ definitionId: url.searchParams.get("definitionId") }),
  ],
  [
    "GET",
    /^\/api\/release-definitions$/,
    async () => {
      // Marks the ones that deploy Your repositories, for pickers to list first.
      const a = ado();
      const [defs, yours] = await Promise.all([a.releaseDefinitions(), yourPipelines(a).catch(() => null)]);
      return yours ? defs.map((d) => ({ ...d, yours: yours.has(d.id) })) : defs;
    },
  ],
  // Branches and the work log kept per item (lib/worklog.js); Claude writes them through the MCP.
  ["GET", /^\/api\/worklog$/, () => loadWorklog()],
  ["PUT", /^\/api\/worklog\/(\d+)\/branches$/, async (req, url, m) => {
    const b = await json(req);
    return setBranches(m[1], b.branches, { title: b.title, type: b.type });
  }],
  // Moves reminders that are due into the feed; the dashboard asks every minute and at each reminder's time.
  ["POST", /^\/api\/reminders\/fire$/, () => {
    const events = addReminders(takeDueReminders());
    return { events, feed: feedView() };
  }],
  // Notes: add one ({ text, remindAt? }), or put back a deleted one ({ note }); edit its text, reminder or check it off;
  // delete it.
  ["POST", /^\/api\/worklog\/(\d+)\/notes$/, async (req, url, m) => {
    const b = await json(req);
    const meta = { title: b.title, type: b.type };
    return b.note ? restoreNote(m[1], b.note, meta) : addNote(m[1], b.text, meta, { remindAt: b.remindAt });
  }],
  ["PATCH", /^\/api\/worklog\/(\d+)\/notes\/([0-9a-f]{8})$/, async (req, url, m) => {
    const b = await json(req);
    return editNote(m[1], m[2], { text: b.text, done: typeof b.done === "boolean" ? b.done : undefined, remindAt: b.remindAt });
  }],
  ["DELETE", /^\/api\/worklog\/(\d+)\/notes\/([0-9a-f]{8})$/, (req, url, m) => removeNote(m[1], m[2])],
  ["POST", /^\/api\/worklog\/(\d+)\/log$/, async (req, url, m) => {
    const b = await json(req);
    const meta = { title: b.title, type: b.type };
    return b.entry ? restoreEntry(m[1], b.entry, meta) : logWork(m[1], { note: b.note, start: b.start, end: b.end, separate: true, by: "you", ...meta });
  }],
  ["PATCH", /^\/api\/worklog\/(\d+)\/log\/([0-9a-f]{8})$/, async (req, url, m) => editEntry(m[1], m[2], await json(req))],
  ["DELETE", /^\/api\/worklog\/(\d+)\/log\/([0-9a-f]{8})$/, (req, url, m) => removeEntry(m[1], m[2])],
  ["GET", /^\/api\/notes$/, () => listNotes()],
  ["PUT", /^\/api\/notes$/, async (req) => saveNote(await json(req))],
  ["DELETE", /^\/api\/notes\/([\w-]+)$/, (req, url, m) => deleteNote(m[1])],
  [
    "GET",
    /^\/api\/team-members$/,
    (req, url) => ado().teamMembers(url.searchParams.get("team")),
  ],
  [
    "GET",
    /^\/api\/iterations$/,
    (req, url) => ado().iterations(url.searchParams.get("team")),
  ],
  ["GET", /^\/api\/carryover$/, (req, url) => ado().leftBehind(url.searchParams.get("team"))],
  [
    "GET",
    /^\/api\/sprint$/,
    (req, url) => sprintCached(url.searchParams.get("team"), url.searchParams.get("iteration")),
  ],
  [
    "GET",
    /^\/api\/workitem\/(\d+)$/,
    (req, url, m) =>
      ado()
        .detail(Number(m[1]))
        .catch((e) => {
          // Deleted in Azure DevOps since the sprints were cached: drop them, so it's gone from the next load.
          if (e.status === 404) {
            writeGen++;
            forget(indexKey(), m[1]);
          }
          throw e;
        }),
  ],
  // The item's history for its card's Activity section (lib/itemactivity.js): Azure DevOps' revisions, and for developers
  // its pull requests, deployments, tracked-branch stages and saved branches.
  [
    "GET",
    /^\/api\/workitem\/(\d+)\/activity$/,
    async (req, url, m) => {
      const c = loadConfig();
      const a = ado();
      const id = Number(m[1]);
      const code = await capabilities(a).then((r) => r.can?.code !== false).catch(() => true);
      const dev = c.devFeatures !== false && code;
      return itemActivity(a, id, {
        dev,
        shipping: code,
        stages: c.shipping?.stages || [],
        saved: loadWorklog().items[id]?.branches || [],
        reached: dev ? reachedEnvs(c.shipping) : {},
        itemStages,
        // So a move to the team's backlog reads as one.
        backlogPaths: c.team ? await a.teamSettings(c.team).then((ts) => ts.backlogPaths || []).catch(() => []) : [],
      });
    },
  ],
  // Which team and sprint show the item, for "View in tree".
  ["GET", /^\/api\/workitem\/(\d+)\/place$/, (req, url, m) => ado().placeOf(m[1], url.searchParams.get("team") || loadConfig().team)],
  [
    "GET",
    /^\/api\/find$/,
    // team=* searches the whole project, every team's area. quick=1 answers at once from the items this server has
    // seen; without it Azure DevOps is searched, and what it finds goes into that index.
    async (req, url) => {
      const q = url.searchParams.get("q") || "";
      const team = url.searchParams.get("team") === "*" ? null : url.searchParams.get("team") || loadConfig().team;
      if (url.searchParams.get("quick")) {
        const areas = team ? await ado().teamAreas(team).catch(() => []) : [];
        return { matches: searchIndex(indexKey(), q, { areas }), roots: [], quick: true };
      }
      const found = await ado().findWork(q, 30, { team });
      learn(found.matches);
      return found;
    },
  ],
  [
    // Open items of the given types in the team's area: the parents a new item can go under.
    "GET",
    /^\/api\/open-items$/,
    (req, url) => {
      const types = (url.searchParams.get("types") || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 10);
      return types.length ? ado().openOfTypes(url.searchParams.get("team"), types) : [];
    },
  ],
  [
    "GET",
    /^\/api\/search$/,
    (req, url) => {
      const q = url.searchParams.get("q") || "";
      return q.trim() ? ado().search(q, 20) : [];
    },
  ],
  ["GET", /^\/api\/repos$/, () => ado().reposWithActivity()],
  ["GET", /^\/api\/types$/, () => ado().workItemTypes()],
  // Reads the process again after changes in Azure DevOps (Settings > Azure DevOps). Under /api/config, so the cached
  // sprint answers, which carry state categories, are dropped as well.
  [
    "POST",
    /^\/api\/config\/reload$/,
    async () => {
      await ado().reloadProcess();
      return { ok: true };
    },
  ],
  [
    "GET",
    /^\/api\/pushes$/,
    (req, url) =>
      ado().pushes(
        url.searchParams.get("repo"),
        Math.min(Number(url.searchParams.get("top")) || 30, 100),
      ),
  ],
  [
    "GET",
    /^\/api\/attachment$/,
    async (req, url, m, res) => {
      const { buffer, contentType } = await ado().downloadAttachment(
        url.searchParams.get("url") || "",
      );
      const name = url.searchParams.get("name");
      res.writeHead(200, {
        "Content-Type": contentType || "application/octet-stream",
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy":
          "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
        ...(name
          ? {
              "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
            }
          : {}),
      });
      res.end(buffer);
    },
  ],
  // What can go directly under each work item type in the team's backlog (for Add child).
  ["GET", /^\/api\/child-types$/, async (req, url) => ado().childTypes(url.searchParams.get("team") || loadConfig().team)],
  [
    // Creates a work item, under an existing parent or on its own, in a sprint (by path) or the team's backlog.
    "POST",
    /^\/api\/workitems$/,
    async (req) => {
      const b = await json(req);
      const c = loadConfig();
      const a = ado();
      const t = b.team || c.team;
      const title = String(b.title || "").trim().slice(0, 255);
      const parentId = Number(b.parentId) || null;
      if (!title) throw new AdoError(400, "A title is required");
      let parent = null;
      if (parentId) {
        [parent] = await a.summaries([parentId]);
        if (!parent) throw new AdoError(404, `Parent #${parentId} was not found`);
        const problem = await a.childTypeProblem(t, parent.type, b.type);
        if (problem) throw new AdoError(400, problem);
      } else if (!(await a.backlogTypes(t)).includes(b.type)) {
        throw new AdoError(400, `${b.type} isn't on ${t}'s backlog`);
      }
      const ts = await a.teamSettings(t);
      const iterationPath = b.iteration === "backlog" || !b.iteration ? ts.backlogIteration : String(b.iteration);
      const fields = {};
      if (b.type === "Task") {
        fields["Microsoft.VSTS.Scheduling.OriginalEstimate"] = Math.max(0, Number(b.estimate) || 0);
        if (b.estimate) fields["Microsoft.VSTS.Scheduling.RemainingWork"] = Math.max(0, Number(b.estimate) || 0);
        if (c.taskCategoryField && c.taskCategories?.length) {
          fields[c.taskCategoryField] = c.taskCategories.includes(b.category) ? b.category : c.taskCategories[0];
        }
      }
      // You, or someone picked (their unique name, as Azure DevOps takes for Assigned To), or nobody.
      const me = b.assignToMe ? await a.me() : null;
      const assignee = me?.uniqueName || (typeof b.assignTo === "string" && b.assignTo.trim() ? b.assignTo.trim().slice(0, 256) : undefined);
      return a.createWorkItem({
        type: b.type,
        title,
        description: b.description ? String(b.description).slice(0, 20000) : undefined,
        parentId,
        areaPath: parent?.areaPath || ts.defaultArea,
        iterationPath,
        assignedTo: assignee,
        fields,
      });
    },
  ],
  [
    // Moves an item into the team's current sprint or out to its backlog; an iteration path is accepted for Undo.
    "POST",
    /^\/api\/workitem\/(\d+)\/iteration$/,
    async (req, url, m) => {
      const { to, team } = await json(req);
      const a = ado();
      const t = team || loadConfig().team;
      let path;
      let label;
      if (to === "current") {
        const { iteration } = await a.resolveIteration(t, "current");
        path = iteration.path;
        label = iteration.name;
      } else if (to === "backlog") {
        path = (await a.teamSettings(t)).backlogIteration;
        label = "the backlog";
      } else if (typeof to === "string" && to.trim()) {
        // Any other iteration path, including the project root ("Project") that Undo moves items back to.
        // Azure DevOps rejects one that doesn't exist.
        path = to.trim();
        label = path.split("\\").pop();
      } else {
        throw new AdoError(400, 'to must be "current", "backlog" or an iteration path');
      }
      return { ...(await a.setIteration(Number(m[1]), path)), label };
    },
  ],
  [
    // Assigns an item to someone (their uniqueName, i.e. sign-in email) or unassigns it ("").
    "POST",
    /^\/api\/workitem\/(\d+)\/assignee$/,
    async (req, url, m) => {
      const { to } = await json(req);
      if (typeof to !== "string") throw new AdoError(400, 'to must be a uniqueName, or "" to unassign');
      return ado().setAssignee(Number(m[1]), to.trim().slice(0, 256));
    },
  ],
  [
    // Changes an item's type in place (Bug to Task, say). parent: an id or null to move it at the same time.
    "POST",
    /^\/api\/workitem\/(\d+)\/type$/,
    async (req, url, m) => {
      const { type, state, parent, team } = await json(req);
      if (typeof type !== "string" || !type.trim()) throw new AdoError(400, "type is required");
      if (parent !== undefined && parent !== null && !Number.isInteger(parent)) throw new AdoError(400, "parent must be a work item id or null");
      return ado().changeType(Number(m[1]), type.trim(), {
        state: typeof state === "string" ? state : undefined,
        parent,
        team: typeof team === "string" ? team : "",
      });
    },
  ],
  [
    // Splits an item into a sprint: a copy there, its children copied, moved or left, originals finished as asked.
    "POST",
    /^\/api\/workitem\/(\d+)\/split$/,
    async (req, url, m) => {
      const b = await json(req);
      const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
      const children = (Array.isArray(b.children) ? b.children : []).slice(0, 200).map((c) => ({
        id: Number(c?.id),
        action: str(c?.action),
        title: str(c?.title),
        close: str(c?.close),
      }));
      return ado().split(Number(m[1]), {
        team: str(b.team) || loadConfig().team,
        iteration: str(b.iteration),
        title: str(b.title),
        close: str(b.close),
        tags: b.tags !== false,
        note: b.note !== false,
        children,
      });
    },
  ],
  [
    // Undoes a split, from what the split returned.
    "POST",
    /^\/api\/workitems\/split\/undo$/,
    async (req) => {
      const b = await json(req);
      const ids = (list) => (Array.isArray(list) ? list : []).map(Number).filter(Number.isInteger);
      const rows = (list) => (Array.isArray(list) ? list : []).filter((r) => Number.isInteger(r?.id));
      return ado().undoSplit({
        id: Number(b.id),
        created: ids(b.created),
        moved: rows(b.moved).map((r) => ({ id: r.id, parentId: Number(r.parentId) || null, iterationPath: typeof r.iterationPath === "string" ? r.iterationPath : null })),
        retimed: rows(b.retimed).filter((r) => typeof r.iterationPath === "string").map((r) => ({ id: r.id, iterationPath: r.iterationPath })),
        renamed: rows(b.renamed).filter((r) => typeof r.title === "string" && r.title.trim()).map((r) => ({ id: r.id, title: r.title })),
        closed: rows(b.closed).filter((r) => typeof r.state === "string").map((r) => ({ id: r.id, state: r.state, remaining: Number(r.remaining) || 0 })),
        noted: rows(b.noted).filter((r) => Number.isInteger(r.commentId)).map((r) => ({ id: r.id, commentId: r.commentId })),
      });
    },
  ],
  [
    "POST",
    /^\/api\/workitem\/(\d+)\/parent$/,
    async (req, url, m) => {
      const { to, team } = await json(req);
      if (to !== null && !Number.isInteger(to)) throw new AdoError(400, "to must be a work item id, or null to take it out from under its parent");
      return ado().setParent(Number(m[1]), to, typeof team === "string" ? team : "");
    },
  ],
  [
    "POST",
    /^\/api\/workitems\/reorder$/,
    async (req) => {
      const { ids, previousId = 0, nextId = 0, parentId = 0, iteration, iterationPath, team } = await json(req);
      const id = (v) => Number.isInteger(v) && v >= 0;
      if (!Array.isArray(ids) || !ids.length || ids.length > 200 || !ids.every((v) => id(v) && v > 0)) throw new AdoError(400, "ids must be 1 to 200 work item ids");
      if (![previousId, nextId, parentId].every(id)) throw new AdoError(400, "previousId, nextId and parentId must be work item ids, or 0");
      // A sprint's own order, or the team backlog's (the Backlog and Everything views).
      const sprint = typeof iteration === "string" && iteration && iteration !== "backlog" && iteration !== "everything";
      return ado().reorder(typeof team === "string" ? team : "", {
        ids,
        previousId,
        nextId,
        parentId,
        iterationId: sprint ? iteration : null,
        iterationPath: sprint && typeof iterationPath === "string" ? iterationPath : null,
      });
    },
  ],
  [
    "POST",
    /^\/api\/workitem\/(\d+)\/points$/,
    async (req, url, m) => {
      const { points } = await json(req);
      if (points !== null && !(typeof points === "number" && points >= 0 && points <= 1000)) throw new AdoError(400, "points must be a number from 0 to 1000, or null to clear");
      return ado().setPoints(Number(m[1]), points);
    },
  ],
  [
    "POST",
    /^\/api\/workitem\/(\d+)\/priority$/,
    async (req, url, m) => {
      const { priority } = await json(req);
      if (![1, 2, 3, 4].includes(priority)) throw new AdoError(400, "priority must be 1, 2, 3 or 4");
      return ado().setPriority(Number(m[1]), priority);
    },
  ],
  [
    "POST",
    /^\/api\/workitem\/(\d+)\/tags$/,
    async (req, url, m) => {
      const { tags } = await json(req);
      if (!Array.isArray(tags)) throw new AdoError(400, "tags must be a list");
      const a = ado();
      return a.setTags(Number(m[1]), spellLike(cleanTags(tags), await a.projectTags().catch(() => [])));
    },
  ],
  [
    // A title and/or description edited on the card. rev (the revision it was based on) guards the description.
    "POST",
    /^\/api\/workitem\/(\d+)\/text$/,
    async (req, url, m) => {
      const b = await json(req);
      const edit = {};
      if (b.title !== undefined) {
        const t = typeof b.title === "string" ? b.title.replace(/\s+/g, " ").trim() : "";
        if (!t) throw new AdoError(400, "A title can't be empty.");
        if (t.length > 255) throw new AdoError(400, "Titles are 255 characters at most.");
        edit.title = t;
      }
      if (b.description !== undefined) {
        if (typeof b.description !== "string") throw new AdoError(400, "description must be text");
        if (b.description.length > 1000000) throw new AdoError(413, "That description is too long.");
        edit.description = b.description;
        edit.markdown = b.format === "markdown";
        // Repro Steps, where a type's form shows that in place of Description (a Bug, usually).
        if (b.field !== undefined) edit.field = b.field;
      }
      if (edit.title == null && edit.description == null) throw new AdoError(400, "Send a title or a description.");
      return ado().setText(Number(m[1]), edit, { rev: Number.isInteger(b.rev) ? b.rev : null });
    },
  ],
  ["GET", /^\/api\/tags$/, () => ado().projectTags()],
  // Every branch name across the project's repos, with the repos it's in and is the default of (Settings > Shipping).
  ["GET", /^\/api\/branch-names$/, () => ado().branchNames()],
  [
    // Into the Recycle Bin; restore brings it back.
    "DELETE",
    /^\/api\/workitem\/(\d+)$/,
    async (req, url, m) => ado().deleteWorkItem(Number(m[1])),
  ],
  [
    "POST",
    /^\/api\/workitem\/(\d+)\/restore$/,
    async (req, url, m) => ado().restoreWorkItem(Number(m[1])),
  ],
  [
    "POST",
    /^\/api\/workitem\/(\d+)\/state$/,
    async (req, url, m) => {
      const { state } = JSON.parse(
        (await readBody(req, 16 * 1024)).toString() || "{}",
      );
      if (typeof state !== "string" || !state.trim())
        throw new AdoError(400, "state is required");
      return ado().setState(Number(m[1]), state.trim());
    },
  ],
  [
    // A picture for a description: stored in the project's attachments, not linked to an item, as Azure DevOps does
    // with an image pasted into its editor. The description then points at it.
    "POST",
    /^\/api\/workitems\/upload$/,
    async (req, url) => {
      const fileName = url.searchParams.get("fileName");
      if (!fileName) throw new AdoError(400, "fileName is required");
      const buf = await readBody(req, MAX_UPLOAD);
      if (!buf.length) throw new AdoError(400, "Empty file");
      const up = await ado().uploadFile(fileName, buf);
      return { url: up.url, name: fileName };
    },
  ],
  [
    "POST",
    /^\/api\/workitem\/(\d+)\/attach$/,
    async (req, url, m) => {
      const fileName = url.searchParams.get("fileName");
      if (!fileName) throw new AdoError(400, "fileName is required");
      const buf = await readBody(req, MAX_UPLOAD);
      if (!buf.length) throw new AdoError(400, "Empty file");
      const a = ado();
      const driveId = url.searchParams.get("driveId");
      if (driveId)
        await a.attachDriveFile(
          Number(m[1]),
          fileName,
          buf,
          driveId,
          url.searchParams.get("driveUrl") || "",
        );
      else
        await a.uploadAttachment(
          Number(m[1]),
          fileName,
          buf,
          url.searchParams.get("comment") || "",
        );
      return a.detail(Number(m[1]));
    },
  ],
];

const server = http.createServer(async (req, res) => {
  if (!allowed(req)) return send(res, 403, { error: "Forbidden" });
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (!url.pathname.startsWith("/api/"))
    return serveStatic(req, res, url.pathname);

  for (const [method, re, handler] of routes) {
    const m = url.pathname.match(re);
    if (!m || method !== req.method) continue;
    try {
      // A token that can only read work items: say why here, rather than with Azure DevOps' own error.
      if (method !== "GET" && /^\/api\/workitems?(\/|$)/.test(url.pathname) && cannotWrite())
        throw new AdoError(403, "Your token can't change work items. It needs the Work Items (Read & Write) scope.");
      const changesWork = method !== "GET" && CHANGES_WORK.test(url.pathname);
      if (changesWork) writeGen++;
      const result = await handler(req, url, m, res);
      // Again once it's done: a load that started while the change was on its way may hold the old value.
      if (changesWork) writeGen++;
      if (!res.headersSent) send(res, 200, result);
    } catch (e) {
      const status = e.status || 500;
      if (status === 500) console.error(e);
      if (status === 401) mePromise = null;
      if (!res.headersSent)
        send(res, status, { error: e.message, code: e.code });
    }
    return;
  }
  send(res, 404, { error: "Not found" });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Sprint Desk ${VERSION} listening on 127.0.0.1:${port}`);
  startUpdateChecks();
});
