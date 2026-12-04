// Bundles the MCP server (mcp-server.js) and everything it imports into dist-mcp/mcp-server.mjs, plus the list of this
// project's files that went in, so mcp.js can tell when the bundle is out of date. Run by `npm run build`. rolldown
// comes with Vite 8, so it needs no install of its own.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist-mcp');
const bundle = await rolldown({ input: path.join(root, 'mcp-server.js'), platform: 'node', logLevel: 'warn' });
const { output } = await bundle.write({
  file: path.join(out, 'mcp-server.mjs'),
  format: 'esm',
  // CommonJS dependencies call require() for Node's own modules, which an ES module doesn't have.
  banner: "import { createRequire as __sdCreateRequire } from 'node:module'; const require = __sdCreateRequire(import.meta.url);",
});
await bundle.close();
const inputs = output[0].moduleIds
  .filter((id) => path.isAbsolute(id) && !id.includes(`${path.sep}node_modules${path.sep}`))
  .map((id) => path.relative(root, id).split(path.sep).join('/'))
  .sort();
fs.writeFileSync(path.join(out, 'inputs.json'), JSON.stringify({ inputs }, null, 2));
console.log(`MCP server bundled: dist-mcp/mcp-server.mjs (${inputs.length} project files)`);
