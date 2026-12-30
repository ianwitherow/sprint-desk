// Starts the Sprint Desk MCP server (`sprint-desk`) for Claude Code. The server's code (mcp-server.js) pulls in a few
// hundred files from node_modules, and under WSL each read from the Windows drive is slow: about 10 seconds before it
// can answer. `npm run build` bundles it into one file (dist-mcp/), so it starts in about a second. The bundle is used
// only when it's newer than every source file that went into it; otherwise this starts from the source, slow but never
// stale.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const bundle = path.join(here, 'dist-mcp', 'mcp-server.mjs');

function bundleIsCurrent() {
  try {
    const built = fs.statSync(bundle).mtimeMs;
    const { inputs } = JSON.parse(fs.readFileSync(path.join(here, 'dist-mcp', 'inputs.json'), 'utf8'));
    return [...inputs, 'package-lock.json'].every((f) => (fs.statSync(path.join(here, f), { throwIfNoEntry: false })?.mtimeMs ?? Infinity) <= built);
  } catch {
    return false;
  }
}

// An installed copy ships the bundle and no node_modules, so the bundle is all there is.
const installed = !fs.existsSync(path.join(here, 'node_modules'));
if (installed || bundleIsCurrent()) await import(pathToFileURL(bundle).href);
else {
  process.stderr.write('Sprint Desk MCP: starting from source (run npm run build for a faster start)\n');
  await import('./mcp-server.js');
}
