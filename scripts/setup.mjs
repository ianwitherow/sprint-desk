// One-step setup: install, build, register the Claude Code MCP, and optionally host in IIS.
// Usage: npm run setup [-- --yes] [-- --mode=login|iis|console]
//        npm run setup -- --remove-startup   (undo "start at login")
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const yes = args.has('--yes') || args.has('-y');
const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const isWsl = process.platform === 'linux' && /microsoft/i.test(safeRead('/proc/version'));
const PORT = 5179;
const modeArg = [...args].find((a) => a.startsWith('--mode='))?.slice(7);
const NAME = 'Sprint Desk';
const LABEL = 'sprint-desk';

const c = (code) => (s) => (process.stdout.isTTY ? `\x1b[${code}m${s}\x1b[0m` : s);
const cyan = c(36);
const green = c(32);
const yellow = c(33);
const dim = c(2);
const step = (msg) => console.log(`\n${cyan('->')} ${msg}`);

function run(cmd, cmdArgs, opts = {}) {
  const r = spawnSync(cmd, cmdArgs, { cwd: APP, stdio: 'inherit', shell: isWin, ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${cmdArgs.join(' ')} failed`);
}

function has(cmd) {
  const r = spawnSync(isWin ? 'where' : 'which', [cmd], { stdio: 'ignore' });
  return r.status === 0;
}

async function ask(question, def = true) {
  if (yes || !process.stdin.isTTY) return def;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(`${question} ${dim(def ? '[Y/n]' : '[y/N]')} `)).trim().toLowerCase();
  rl.close();
  return a ? a.startsWith('y') : def;
}

function safeRead(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

async function choose(options) {
  if (yes || !process.stdin.isTTY) return options[0].id;
  options.forEach((o, i) => console.log(`  ${cyan(i + 1)}) ${o.label}`));
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const a = Number((await rl.question(`Choose ${dim(`[1-${options.length}, default 1]`)} `)).trim() || 1);
  rl.close();
  return (options[a - 1] || options[0]).id;
}

const winPath = (p) => (isWsl ? execFileSync('wslpath', ['-w', p], { encoding: 'utf8' }).trim() : p);
const ps = (command) => execFileSync(isWsl ? 'powershell.exe' : 'powershell', ['-NoProfile', '-Command', command], { encoding: 'utf8' }).replace(/\r/g, '').trim();
const vbsQuote = (s) => s.replaceAll('"', '""');

/** Where each OS keeps its "run at login" entry. */
function loginTarget() {
  if (isWin || isWsl) {
    const startup = ps(`[Environment]::GetFolderPath('Startup')`);
    return { kind: 'windows', file: isWsl ? execFileSync('wslpath', ['-u', startup], { encoding: 'utf8' }).trim() + `/${NAME}.vbs` : path.join(startup, `${NAME}.vbs`) };
  }
  if (isMac) return { kind: 'mac', file: path.join(os.homedir(), 'Library', 'LaunchAgents', `com.${LABEL}.plist`) };
  return { kind: 'linux', file: path.join(os.homedir(), '.config', 'systemd', 'user', `${LABEL}.service`) };
}

async function startAtLogin() {
  const t = loginTarget();
  fs.mkdirSync(path.dirname(t.file), { recursive: true });
  const log = path.join(APP, '.cache', 'server.log');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  if (t.kind === 'windows') {
    // Prefer Windows Node so the server doesn't depend on WSL; fall back to running it inside WSL.
    let winNode = '';
    try {
      winNode = ps('(Get-Command node.exe -ErrorAction Stop).Source');
    } catch {}
    const cmd = winNode
      ? `"${winNode}" "${winPath(path.join(APP, 'server.js'))}"`
      : `wsl.exe -d ${process.env.WSL_DISTRO_NAME} --cd "${APP}" node server.js`;
    fs.writeFileSync(t.file, `' Starts ${NAME} hidden at login. Created by npm run setup.\r\nCreateObject("WScript.Shell").Run "${vbsQuote(cmd)}", 0, False\r\n`);
    if (!(await serverUp())) execFileSync(isWsl ? 'wscript.exe' : 'wscript', [winPath(t.file)]);
    console.log(`Added ${t.file}`);
  } else if (t.kind === 'mac') {
    fs.writeFileSync(
      t.file,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.${LABEL}</string>
  <key>ProgramArguments</key><array><string>${process.execPath}</string><string>${path.join(APP, 'server.js')}</string></array>
  <key>WorkingDirectory</key><string>${APP}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${log}</string>
  <key>StandardErrorPath</key><string>${log}</string>
</dict></plist>
`,
    );
    spawnSync('launchctl', ['unload', t.file], { stdio: 'ignore' });
    run('launchctl', ['load', '-w', t.file]);
    console.log(`Added ${t.file}`);
  } else {
    fs.writeFileSync(
      t.file,
      `[Unit]
Description=${NAME}

[Service]
ExecStart=${process.execPath} ${path.join(APP, 'server.js')}
WorkingDirectory=${APP}
Restart=on-failure

[Install]
WantedBy=default.target
`,
    );
    run('systemctl', ['--user', 'daemon-reload']);
    run('systemctl', ['--user', 'enable', '--now', `${LABEL}.service`]);
    console.log(`Added ${t.file}`);
  }
}

function removeLogin() {
  let t;
  try {
    t = loginTarget();
  } catch {
    return;
  }
  if (!fs.existsSync(t.file)) return;
  if (t.kind === 'mac') spawnSync('launchctl', ['unload', '-w', t.file], { stdio: 'ignore' });
  if (t.kind === 'linux') spawnSync('systemctl', ['--user', 'disable', '--now', `${LABEL}.service`], { stdio: 'ignore' });
  fs.rmSync(t.file);
  console.log(`Removed ${t.file}${t.kind === 'windows' ? ' (a server already running keeps running until you log out)' : ''}`);
}

async function serverUp() {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/config`, { signal: AbortSignal.timeout(1500) });
    return r.status < 500;
  } catch {
    return false;
  }
}

if (args.has('--remove-startup')) {
  removeLogin();
  process.exit(0);
}

const [major] = process.versions.node.split('.').map(Number);
if (major < 20) {
  console.error(`Sprint Desk needs Node 20 or newer (found ${process.version}).`);
  process.exit(1);
}

console.log(green('Sprint Desk setup'));

step('Installing packages');
run('npm', ['install', '--no-fund', '--no-audit']);

step('Building the UI');
run('npm', ['run', 'build', '--silent']);

step('Claude Code MCP');
const mcpPath = path.join(APP, 'mcp.js');
// Claude Code's name for Sprint Desk's tools. Before 1.1 they were "ado", a name other Azure DevOps servers use too, so
// an "ado" MCP is renamed only when it runs this checkout.
const MCP = 'sprint-desk';
const claude = (args) => spawnSync('claude', args, { encoding: 'utf8', shell: isWin });
if (!has('claude')) {
  console.log(yellow('Claude Code CLI not found.'), 'Once it is installed, run:');
  console.log(`  claude mcp add ${MCP} -s user -- node "${mcpPath}"`);
} else {
  const old = claude(['mcp', 'get', 'ado']);
  const renaming = old.status === 0 && old.stdout.includes(mcpPath);
  const current = claude(['mcp', 'get', MCP]);
  if (current.status === 0 && current.stdout.includes(mcpPath)) {
    console.log(`Already registered as "${MCP}".`);
  } else if (renaming || (await ask(current.status === 0 ? `A "${MCP}" MCP exists with another path. Point it here?` : `Register the "${MCP}" MCP for all your Claude Code projects?`))) {
    if (current.status === 0) claude(['mcp', 'remove', MCP, '-s', 'user']);
    run('claude', ['mcp', 'add', MCP, '-s', 'user', '--', 'node', mcpPath]);
    console.log('Registered. Open Claude sessions pick it up after /mcp, new ones right away.');
  }
  if (renaming) {
    claude(['mcp', 'remove', 'ado', '-s', 'user']);
    console.log(`Renamed the "ado" MCP to "${MCP}".`);
  }
}

step('How to run it');
const iisPossible = isWin || isWsl;
const modes = [
  { id: 'login', label: `Start automatically when you log in (${isWin || isWsl ? 'Windows Startup, runs hidden' : isMac ? 'macOS LaunchAgent' : 'systemd user service'})` },
  iisPossible && { id: 'iis', label: 'IIS at http://sprint.localhost, starts with Windows (one admin prompt; needs HttpPlatformHandler or the .NET Hosting Bundle)' },
  { id: 'console', label: 'From a console when I want it (npm start)' },
].filter(Boolean);
const chosen = modeArg || (await choose(modes));
if (chosen === 'iis' && !iisPossible) throw new Error('IIS is only available on Windows.');
if (chosen === 'login') await startAtLogin();
if (chosen === 'iis') {
  removeLogin();
  const script = winPath(path.join(APP, 'scripts', 'setup-iis.ps1'));
  const inner = `-NoProfile -ExecutionPolicy Bypass -File "${script}" -Pause`;
  run(isWsl ? 'powershell.exe' : 'powershell', ['-NoProfile', '-Command', `Start-Process powershell -Verb RunAs -Wait -ArgumentList '${inner}'`], { shell: false });
}
if (chosen === 'console') removeLogin();

const url = chosen === 'iis' ? 'http://sprint.localhost' : `http://sprint.localhost:${PORT}`;
// The MCP links to items on the dashboard, so it needs to know where the dashboard runs.
const configPath = path.join(APP, 'config.json');
let config = {};
try {
  config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
} catch {}
if (config.dashboardUrl !== url) fs.writeFileSync(configPath, JSON.stringify({ ...config, dashboardUrl: url }, null, 2) + '\n');

console.log(`\n${green('Done.')}`);
if (chosen === 'console') console.log(`Start it with ${cyan('npm start')}, then open ${url}`);
else console.log(`Sprint Desk is running at ${url}`);
console.log('The page asks for your Azure DevOps organization, project and a personal access token.');
console.log(dim('Token scopes: Work Items (Read & Write), Code (Read), Project and Team (Read), Release (Read), Wiki (Read).'));
