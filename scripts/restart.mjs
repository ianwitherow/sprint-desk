// Restarts the IIS-hosted server without admin rights: IIS recycles the app when web.config changes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web.config');
if (!fs.existsSync(file)) {
  console.error('No web.config. Run scripts/setup-iis.ps1 (elevated) first.');
  process.exit(1);
}
const xml = fs.readFileSync(file, 'utf8').replace(/<!-- restarted: .*? -->/, `<!-- restarted: ${new Date().toISOString()} -->`);
fs.writeFileSync(file, xml);
console.log('IIS will restart Sprint Desk on the next request: http://sprint.localhost');
