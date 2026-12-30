// Sets Sprint Desk up on macOS and Linux. install.sh runs it with the new release staged beside the app as app.next,
// on the Node.js it fetched:
//
//   - First install: asks how to run it (start at login, or only when started), then installs.
//   - Already installed: one question, Enter to update, or "a" for the same choices again.
//   - --uninstall (sprint-desk uninstall): removes it, keeping the data unless asked not to.
//
// Options: --yes (no questions: the defaults, or the current choices), --mode=login|console, --port=<n>, --no-mcp.
// Only Node's own modules here: this runs from app.next, which it moves.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..', '..');
const root = path.dirname(appDir);
const staged = path.basename(appDir) === 'app.next';
const isMac = process.platform === 'darwin';
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const option = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const yes = flag('yes') || !process.stdin.isTTY;

const LABEL = 'com.sprint-desk';
const UNIT = 'sprint-desk.service';
const DEFAULT_PORT = 5179;
const dataDir = path.join(root, 'data');
const installFile = path.join(root, 'install.json');
const nodeBin = path.join(root, 'node', 'bin', 'node');
const command = path.join(root, 'sprint-desk');
const plist = path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const unitFile = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'systemd', 'user', UNIT);
const binLink = path.join(os.homedir(), '.local', 'bin', 'sprint-desk');

const tty = process.stdout.isTTY;
const paint = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = paint(1);
const dim = paint(2);
const green = paint(32);
const yellow = paint(33);

// Whether version a is older than b (major.minor.patch).
const older = (a, b) => {
  const x = String(a).split(/[.-]/).map(Number);
  const y = String(b).split(/[.-]/).map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
  return false;
};
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};
const versionOf = (dir) => readJson(path.join(dir, 'package.json'))?.version || null;
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', ...opts });
const has = (cmd) => run('sh', ['-c', `command -v ${cmd}`]).status === 0;
const readlink = (p) => {
  try {
    return fs.readlinkSync(p);
  } catch {
    return null;
  }
};

let rl = null;
async function ask(question) {
  rl ??= readline.createInterface({ input: process.stdin, output: process.stdout });
  return (await rl.question(question)).trim();
}
async function confirm(question, def = true) {
  if (yes) return def;
  const a = (await ask(`${question} ${dim(def ? '[Y/n]' : '[y/N]')} `)).toLowerCase();
  return a ? a.startsWith('y') : def;
}
async function choose(question, options, current) {
  if (yes) return current;
  console.log(question);
  options.forEach((o, i) => console.log(`  ${i + 1}) ${o.label}${o.id === current ? dim('  (current)') : ''}`));
  const n = Number(await ask(`Choose ${dim(`[1-${options.length}, Enter for ${options.findIndex((o) => o.id === current) + 1}]`)} `)) || 0;
  return (options[n - 1] || options.find((o) => o.id === current)).id;
}

/** Starting at login: a LaunchAgent on macOS; on Linux a systemd user service, when systemd runs for this user. */
const loginPossible = () => isMac || run('systemctl', ['--user', 'show-environment']).status === 0;

const MODES = () => [
  loginPossible() && { id: 'login', label: `Start when I log in ${dim(isMac ? '(a LaunchAgent, runs in the background)' : '(a systemd user service, runs in the background)')}` },
  { id: 'console', label: `Only when I start it ${dim('(sprint-desk start, in a terminal)')}` },
].filter(Boolean);

const portFree = (port) =>
  new Promise((resolve) => {
    const s = net.createServer().once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });

async function serverUp(port, ms) {
  const until = Date.now() + ms;
  do {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/updates`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return (await r.json()).current || true;
    } catch {}
    if (Date.now() < until) await new Promise((r) => setTimeout(r, 500));
  } while (Date.now() < until);
  return false;
}

// --- the login service

function stopService() {
  if (isMac) run('launchctl', ['bootout', `gui/${process.getuid()}/${LABEL}`]);
  else if (fs.existsSync(unitFile)) run('systemctl', ['--user', 'stop', UNIT]);
}

function removeService() {
  stopService();
  if (isMac) fs.rmSync(plist, { force: true });
  else if (fs.existsSync(unitFile)) {
    run('systemctl', ['--user', 'disable', UNIT]);
    fs.rmSync(unitFile, { force: true });
    run('systemctl', ['--user', 'daemon-reload']);
  }
}

const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

function startService() {
  if (isMac) {
    fs.mkdirSync(path.dirname(plist), { recursive: true });
    fs.writeFileSync(
      plist,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Sprint Desk, started at login. Written by its installer; sprint-desk uninstall removes it. -->
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>${xml(command)}</string><string>run</string></array>
  <key>WorkingDirectory</key><string>${xml(root)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict></plist>
`,
    );
    run('launchctl', ['bootout', `gui/${process.getuid()}/${LABEL}`]);
    const r = run('launchctl', ['bootstrap', `gui/${process.getuid()}`, plist]);
    if (r.status !== 0) throw new Error(`launchctl couldn't start it: ${(r.stderr || '').trim()}`);
  } else {
    fs.mkdirSync(path.dirname(unitFile), { recursive: true });
    fs.writeFileSync(
      unitFile,
      `# Sprint Desk, started at login. Written by its installer; sprint-desk uninstall removes it.
[Unit]
Description=Sprint Desk
After=network-online.target

[Service]
ExecStart=/bin/sh "${command}" run
WorkingDirectory=${root}
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
`,
    );
    run('systemctl', ['--user', 'daemon-reload']);
    const r = run('systemctl', ['--user', 'enable', '--now', UNIT]);
    if (r.status !== 0) throw new Error(`systemd couldn't start it: ${(r.stderr || '').trim()}`);
    run('systemctl', ['--user', 'restart', UNIT]);
  }
}

// --- a copy set up from source (npm run setup) whose data can come along

/** The folder of a source checkout that the old npm run setup started at login, if that's what the service runs. */
function sourceCheckout() {
  const file = isMac ? plist : unitFile;
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const m = /([^\s"<>]+)[\\/]server\.js/.exec(text);
  const dir = m?.[1];
  return dir && !dir.startsWith(root) && fs.existsSync(path.join(dir, 'config.json')) ? dir : null;
}

const DATA_FILES = ['config.json', '.env', 'focus.json', 'timesheet.json', 'feed.json', 'notes.json', 'worklog.json', 'capabilities.json', 'prwatch.json', 'sessions', 'textures', 'backups', '.cache'];

function importData(from) {
  for (const name of DATA_FILES) {
    const src = path.join(from, name);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(dataDir, name), { recursive: true, force: false, errorOnExist: false });
  }
}

// --- Claude Code

// Claude Code's name for Sprint Desk's tools. Before 1.1 they were "ado", a name other Azure DevOps servers use too.
const MCP = 'sprint-desk';
const OLD_MCP = 'ado';
const ourMcp = () => path.join(root, 'app', 'mcp.js');

/** The mcp.js an "ado" MCP runs when it's a Sprint Desk's from before the rename (anyone else's is never touched), else null. */
function oldMcp() {
  const r = run('claude', ['mcp', 'get', OLD_MCP]);
  const file = r.status === 0 ? /(\/[^\n"]*?mcp\.js)/.exec(r.stdout || '')?.[1] : null;
  if (!file) return null;
  const dir = path.dirname(file);
  const sprintDesk = fs.existsSync(path.join(dir, 'server.js')) && (fs.existsSync(path.join(dir, '..', 'install.json')) || fs.existsSync(path.join(dir, 'lib', 'ado.js')));
  return sprintDesk || (!fs.existsSync(file) && /sprint/i.test(file)) ? file : null;
}

/** 'ours', 'old' (ours, or a copy that's gone, under the old name), 'elsewhere' (another copy), 'missing' or 'no-claude'. */
function mcpState() {
  if (!has('claude')) return 'no-claude';
  const r = run('claude', ['mcp', 'get', MCP]);
  if (r.status === 0) return (r.stdout || '').includes(ourMcp()) ? 'ours' : 'elsewhere';
  const old = oldMcp();
  return !old ? 'missing' : old === ourMcp() || !fs.existsSync(old) ? 'old' : 'elsewhere';
}

function registerMcp() {
  if (oldMcp()) run('claude', ['mcp', 'remove', OLD_MCP, '-s', 'user']);
  run('claude', ['mcp', 'remove', MCP, '-s', 'user']);
  const r = run('claude', ['mcp', 'add', MCP, '-s', 'user', '--', nodeBin, ourMcp()]);
  return r.status === 0;
}

// --- install, update, uninstall

function swapApp() {
  const app = path.join(root, 'app');
  const old = path.join(root, 'app.old');
  fs.rmSync(old, { recursive: true, force: true });
  if (fs.existsSync(app)) fs.renameSync(app, old);
  try {
    fs.renameSync(appDir, app);
  } catch (e) {
    if (fs.existsSync(old)) fs.renameSync(old, app);
    throw e;
  }
  fs.rmSync(old, { recursive: true, force: true });
  fs.copyFileSync(path.join(app, 'installer', 'posix', 'sprint-desk.sh'), `${command}.new`);
  fs.chmodSync(`${command}.new`, 0o755);
  fs.renameSync(`${command}.new`, command);
}

function writeConfig(port, url) {
  const file = path.join(dataDir, 'config.json');
  const cfg = readJson(file) || {};
  fs.writeFileSync(file, JSON.stringify({ ...cfg, port, dashboardUrl: url }, null, 2) + '\n');
}

function linkCommand() {
  try {
    fs.mkdirSync(path.dirname(binLink), { recursive: true });
    const current = readlink(binLink);
    if (current !== command) {
      fs.rmSync(binLink, { force: true });
      fs.symlinkSync(command, binLink);
    }
    return (process.env.PATH || '').split(':').includes(path.dirname(binLink));
  } catch {
    return false;
  }
}

function openPage(url) {
  if (isMac) run('open', [url]);
  else if (has('xdg-open')) spawnSync('sh', ['-c', `xdg-open '${url}' >/dev/null 2>&1 &`]);
}

async function install() {
  if (!staged) throw new Error('Run install.sh to install or update Sprint Desk.');
  const existing = readJson(installFile)?.app === 'sprint-desk' ? readJson(installFile) : null;
  const was = existing && versionOf(path.join(root, 'app'));
  const next = versionOf(appDir);
  let mode = option('mode') || existing?.mode || MODES()[0].id;
  let port = Number(option('port')) || existing?.port || DEFAULT_PORT;
  let from = null;

  console.log(`\n${bold('Sprint Desk')} ${next}`);
  let advanced = !existing || !!option('mode') || !!option('port');
  if (existing && !advanced && !yes) {
    const how = existing.mode === 'login' ? 'starts when you log in' : 'runs when you start it';
    console.log(`Sprint Desk ${was || ''} is installed here: it ${how}, at ${existing.url}.`);
    const verb = was === next ? `reinstall ${next}` : older(next, was) ? `go back to ${next}` : `update to ${next}`;
    const a = (await ask(`Press Enter to ${verb}, or type a for advanced options: `)).toLowerCase();
    if (a.startsWith('q') || a.startsWith('n')) return console.log('Nothing changed.');
    advanced = a.startsWith('a');
  }
  if (advanced && !yes) {
    mode = await choose('\nHow should it run?', MODES(), MODES().some((m) => m.id === mode) ? mode : MODES()[0].id);
    const p = Number(await ask(`Port ${dim(`[Enter for ${port}]`)} `)) || port;
    port = p;
  }
  if (!MODES().some((m) => m.id === mode)) throw new Error(`It can't start at login here (no systemd user service). Use --mode=console.`);
  if (port !== existing?.port && !(await portFree(port))) {
    const taken = port;
    while (!(await portFree(port)) && port < taken + 50) port++;
    console.log(yellow(`Port ${taken} is in use, so Sprint Desk takes ${port}.`));
  }
  if (!existing && !fs.existsSync(path.join(dataDir, 'config.json'))) {
    const src = sourceCheckout();
    if (src && (await confirm(`Sprint Desk was set up from ${src}. Bring its settings and data over?`))) from = src;
  }
  const url = `http://localhost:${port}`;

  if (existing?.mode === 'login' || (!existing && fs.existsSync(isMac ? plist : unitFile))) stopService();
  swapApp();
  fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true });
  if (from) {
    importData(from);
    console.log(`Brought settings and data over from ${from}`);
  }
  writeConfig(port, url);
  fs.writeFileSync(
    installFile,
    JSON.stringify({ app: 'sprint-desk', mode, port, url, dataDir, installedAt: existing?.installedAt || new Date().toISOString(), updatedAt: new Date().toISOString() }, null, 2) + '\n',
  );

  if (mode === 'login') {
    startService();
    const up = await serverUp(port, 30000);
    if (!up) console.log(yellow(`It didn't answer yet. See ${path.join(dataDir, 'logs', 'server.log')}.`));
  } else removeService();

  if (!flag('no-mcp')) {
    const mcp = mcpState();
    if (mcp === 'missing' || mcp === 'old' || (mcp === 'elsewhere' && (await confirm(`Claude Code's Sprint Desk MCP points at another copy. Point it at this one?`, !existing)))) {
      console.log(registerMcp() ? `Installed the Sprint Desk MCP for Claude Code ("${MCP}").` : yellow('Claude Code: installing the Sprint Desk MCP failed.'));
    } else if (mcp === 'no-claude' && !existing) {
      console.log(dim(`Claude Code not found. Once it's installed: claude mcp add ${MCP} -s user -- "${nodeBin}" "${ourMcp()}"`));
    }
  }
  const onPath = linkCommand();

  console.log(green(existing ? (was === next ? `Sprint Desk ${next} reinstalled.` : `Now on Sprint Desk ${next}.`) : `Sprint Desk ${next} is installed.`));
  if (mode === 'login') console.log(`It runs at ${bold(url)} and starts when you log in.${existing ? ' Open pages offer to reload.' : ''}`);
  else console.log(`Start it with ${bold('sprint-desk start')}, then open ${bold(url)}.${existing ? ' A copy already running picks the update up when started again.' : ''}`);
  if (!onPath) console.log(dim(`The sprint-desk command is in ${path.dirname(binLink)}, which isn't on your PATH; or run "${command}".`));
  if (!existing) {
    console.log(dim('The page asks for your Azure DevOps organization, project and a personal access token.'));
    if (mode === 'login' && !yes) openPage(url);
  }
}

async function uninstall() {
  const existing = readJson(installFile);
  if (!existing) throw new Error(`Sprint Desk isn't installed in ${root}.`);
  if (!(await confirm(`Remove Sprint Desk from ${root}?`))) return console.log('Nothing changed.');
  const dropData = !yes && (await confirm(`Also delete your settings and data (${dataDir})?`, false));
  removeService();
  if (mcpState() === 'ours') run('claude', ['mcp', 'remove', MCP, '-s', 'user']);
  if (has('claude') && oldMcp() === ourMcp()) run('claude', ['mcp', 'remove', OLD_MCP, '-s', 'user']);
  if (readlink(binLink) === command) fs.rmSync(binLink, { force: true });
  for (const name of fs.readdirSync(root)) if (name !== 'data' || dropData) fs.rmSync(path.join(root, name), { recursive: true, force: true });
  if (dropData) fs.rmSync(root, { recursive: true, force: true });
  console.log(green('Sprint Desk is removed.') + (dropData ? '' : ` Your settings and data are still in ${dataDir}.`));
}

try {
  await (flag('uninstall') ? uninstall() : install());
} catch (e) {
  console.error(`\nSprint Desk: ${e.message}`);
  process.exitCode = 1;
} finally {
  rl?.close();
}
