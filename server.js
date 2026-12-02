import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { APP_DIR, loadConfig, saveConfig, savePat } from "./lib/config.js";
import { loadFocus, saveFocus } from "./lib/focus.js";
import * as timesheet from "./lib/timesheet.js";
import { deleteNote, listNotes, saveNote } from "./lib/notes.js";
import { forgetSession, listSessions, pingSession } from "./lib/sessions.js";
import { TEXTURES_DIR, addTexture, extractUrl, listTextures, nameFromFile, removeTexture } from "./lib/textures.js";
import { Ado, AdoError } from "./lib/ado.js";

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

function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  res.writeHead(status, {
    "Content-Type": isBuf
      ? "application/octet-stream"
      : "application/json; charset=utf-8",
    "Cache-Control": "no-store",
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
        reject(new AdoError(413, "File is too large (130 MB max)."));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// The server holds the PAT, so only this machine's browser, on this exact origin, may call it.
// Rejecting other host names blocks DNS-rebinding attacks. *.localhost always resolves to this machine
// (browsers hard-wire it), so names like sprint.localhost are safe. The port varies: none behind IIS.
function isLocalHost(host) {
  const m = /^([a-z0-9.-]+)(?::\d+)?$/i.exec(host || "");
  if (!m) return false;
  const name = m[1].toLowerCase();
  return (
    name === "localhost" ||
    name === "127.0.0.1" ||
    name.startsWith("192.168.") ||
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
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
      "Cache-Control": "no-cache",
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
  if (key.startsWith("label:"))
    return {
      kind: "label",
      label: String(meta?.label || key.slice(6)).slice(0, 80),
    };
  const have = timesheet.getMeta(key);
  if (have?.group) return undefined;
  const [s] = await ado()
    .summaries([Number(key.slice(3))])
    .catch(() => []);
  if (!s)
    return have
      ? undefined
      : { kind: "item", id: Number(key.slice(3)), title: meta?.title || key };
  const chain = [...s.path, { id: s.id, type: s.type, title: s.title }];
  const group = [...chain].reverse().find((a) => a.type === "Feature") ||
    chain.find((a) => a.type === "Epic") || { id: s.id, title: s.title };
  return {
    kind: "item",
    id: s.id,
    title: s.title,
    type: s.type,
    group: { id: group.id, title: group.title },
  };
}

const BRANCH_KEYS = ['branchFormat', 'branchSeparator', 'branchCase', 'branchFolder', 'branchRules', 'branchGuidelines', 'branchWiki', 'boardColumns', 'timerCheckInHours', 'timerEndOfDay', 'weekTargetHours', 'focusFinishColumn'];
const branchSettings = (c) => Object.fromEntries(BRANCH_KEYS.map((k) => [k, c[k]]));

/**
 * When to next ask whether a timer is still running: the check-in interval from `from`, or the next end of day
 * if that comes first. Null when both are turned off.
 */
function checkInFrom(from) {
  const c = loadConfig();
  const times = [];
  if (c.timerCheckInHours > 0) times.push(from.getTime() + c.timerCheckInHours * 3600000);
  if (c.timerEndOfDay) {
    const [h, m] = c.timerEndOfDay.split(":").map(Number);
    const eod = new Date(from.getFullYear(), from.getMonth(), from.getDate(), h, m);
    if (eod <= from) eod.setDate(eod.getDate() + 1);
    times.push(eod.getTime());
  }
  return times.length ? new Date(Math.min(...times)).toISOString() : null;
}

const routes = [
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
      const c = saveConfig(body);
      return {
        team: c.team,
        defaultRepo: c.defaultRepo,
        ...branchSettings(c),
        favoriteRepos: c.favoriteRepos,
        people: c.people,
      };
    },
  ],
  [
    "POST",
    /^\/api\/pat$/,
    async (req) => {
      const { pat } = JSON.parse(
        (await readBody(req, 16 * 1024)).toString() || "{}",
      );
      const token = typeof pat === "string" ? pat.trim() : "";
      if (!token || /\s/.test(token))
        throw new AdoError(
          400,
          "Paste the token exactly as Azure DevOps showed it.",
        );
      // Validate before saving so a typo never replaces a working token.
      const me = await new Ado(loadConfig(), token).me();
      savePat(token);
      mePromise = Promise.resolve(me);
      return { ok: true, me };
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
  ["GET", /^\/api\/token\/scopes$/, () => ado().tokenScopes()],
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
    "GET",
    /^\/api\/timesheet\/entries$/,
    (req, url) => timesheet.listEntries(url.searchParams.get("week") || timesheet.weekOf(new Date())),
  ],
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
    return { timer: timer && timer.checkInAt === undefined ? { ...timer, checkInAt: checkInFrom(new Date(timer.start)) } : timer };
  }],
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
      const [pushes, updates] = await Promise.all([
        cfg.defaultRepo ? a.pushes(cfg.defaultRepo, 60).catch(() => null) : null,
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
      for (const s of listSessions()) {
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
  [
    "GET",
    /^\/api\/items$/,
    (req, url) => {
      const ids = (url.searchParams.get("ids") || "")
        .split(",")
        .map(Number)
        .filter((n) => Number.isInteger(n) && n > 0);
      return ids.length ? ado().summaries(ids.slice(0, 100)) : [];
    },
  ],
  ["GET", /^\/api\/teams$/, () => ado().teams()],
  ["GET", /^\/api\/sessions$/, () => listSessions()],
  [
    "POST",
    /^\/api\/sessions\/([\w-]+)\/ping$/,
    (req, url, m) => pingSession(m[1]),
  ],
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
  ["GET", /^\/api\/release-definitions$/, () => ado().releaseDefinitions()],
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
  [
    "GET",
    /^\/api\/sprint$/,
    (req, url) =>
      ado().sprint(
        url.searchParams.get("team"),
        url.searchParams.get("iteration"),
      ),
  ],
  [
    "GET",
    /^\/api\/workitem\/(\d+)$/,
    (req, url, m) => ado().detail(Number(m[1])),
  ],
  [
    "GET",
    /^\/api\/find$/,
    (req, url) => ado().findWork(url.searchParams.get("q") || "", 30, { team: url.searchParams.get("team") || loadConfig().team }),
  ],
  [
    "GET",
    /^\/api\/search$/,
    (req, url) => ado().search(url.searchParams.get("q") || "", 20),
  ],
  ["GET", /^\/api\/repos$/, () => ado().reposWithActivity()],
  ["GET", /^\/api\/types$/, () => ado().workItemTypes()],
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
      } else if (typeof to === "string" && to.includes("\\")) {
        path = to;
        label = to.split("\\").pop();
      } else {
        throw new AdoError(400, 'to must be "current", "backlog" or an iteration path');
      }
      return { ...(await a.setIteration(Number(m[1]), path)), label };
    },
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
      const result = await handler(req, url, m, res);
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
  console.log(`Sprint Desk listening on 127.0.0.1:${port}`);
});
