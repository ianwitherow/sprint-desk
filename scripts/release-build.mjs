// Makes a release's files from a built tree (npm run build first), in release/ (gitignored):
//
//   release/stage/app/          the app as installed: what Setup embeds (installer/windows) and install.sh unpacks
//   release/out/sprint-desk.tar.gz, install.sh, SHA256SUMS
//
// The app needs no node_modules: the server uses only Node's own modules, the MCP is bundled (dist-mcp) and the UI is
// built (web/dist). release.json in it names the Node.js it runs on: NODE_VERSION, or the newest NODE_MAJOR from
// nodejs.org. Run by the Release workflow (.github/workflows/release.yml) and tools/release.sh.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NODE_MAJOR = 24;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'release', 'out');
const stage = path.join(root, 'release', 'stage');
const app = path.join(stage, 'app');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const repo = /github:(.+)$/.exec(pkg.repository || '')?.[1] || 'ianwitherow/sprint-desk';

const die = (msg) => {
  console.error(`release-build: ${msg}`);
  process.exit(1);
};

for (const built of ['web/dist/index.html', 'dist-mcp/mcp-server.mjs']) if (!fs.existsSync(path.join(root, built))) die(`no ${built}: run npm run build first`);

async function nodeVersion() {
  if (process.env.NODE_VERSION) return process.env.NODE_VERSION.replace(/^v/, '');
  const res = await fetch('https://nodejs.org/dist/index.json', { signal: AbortSignal.timeout(20000) });
  if (!res.ok) die(`nodejs.org answered ${res.status}`);
  const newest = (await res.json()).find((r) => r.version.startsWith(`v${NODE_MAJOR}.`));
  if (!newest) die(`nodejs.org lists no Node.js ${NODE_MAJOR}`);
  return newest.version.slice(1);
}

const commit = process.env.GITHUB_SHA || spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();
const node = await nodeVersion();

fs.rmSync(path.join(root, 'release'), { recursive: true, force: true });
fs.mkdirSync(app, { recursive: true });
fs.mkdirSync(out, { recursive: true });

for (const item of ['server.js', 'mcp.js', 'mcp-server.js', 'lib', 'dist-mcp', 'web/dist', 'installer/posix', 'README.md', 'LICENSE']) {
  const from = path.join(root, item);
  if (fs.existsSync(from)) fs.cpSync(from, path.join(app, item), { recursive: true, preserveTimestamps: true });
}
// The scripts name the repository their updates come from.
for (const script of ['installer/posix/sprint-desk.sh', 'installer/posix/install.sh']) {
  const file = path.join(app, script);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll('__REPO__', repo), { mode: 0o755 });
}
const keep = ['name', 'version', 'description', 'license', 'private', 'repository', 'type'];
fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify(Object.fromEntries(keep.filter((k) => k in pkg).map((k) => [k, pkg[k]])), null, 2) + '\n');
fs.writeFileSync(path.join(app, 'release.json'), JSON.stringify({ version: pkg.version, node, repo, commit, builtAt: new Date().toISOString() }, null, 2) + '\n');
// mcp.js uses the bundle only when it's newer than its sources: make sure the copies say so.
const now = new Date();
for (const f of ['dist-mcp/mcp-server.mjs', 'dist-mcp/inputs.json']) fs.utimesSync(path.join(app, f), now, now);

const tar = spawnSync('tar', ['-czf', path.join(out, 'sprint-desk.tar.gz'), '-C', stage, 'app'], { stdio: 'inherit' });
if (tar.status !== 0) die('tar failed');
fs.copyFileSync(path.join(app, 'installer/posix/install.sh'), path.join(out, 'install.sh'));

const sums = fs
  .readdirSync(out)
  .filter((f) => f !== 'SHA256SUMS')
  .sort()
  .map((f) => `${crypto.createHash('sha256').update(fs.readFileSync(path.join(out, f))).digest('hex')}  ${f}`);
fs.writeFileSync(path.join(out, 'SHA256SUMS'), sums.join('\n') + '\n');

const size = (f) => `${(fs.statSync(path.join(out, f)).size / 1048576).toFixed(1)} MB`;
console.log(`Sprint Desk ${pkg.version} on Node.js ${node} (${commit.slice(0, 7) || 'no commit'}): release/out/sprint-desk.tar.gz ${size('sprint-desk.tar.gz')}, install.sh, SHA256SUMS`);
