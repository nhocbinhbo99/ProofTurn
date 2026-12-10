// Remove a build output directory that lives inside this repository only.
import { rmSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';

const root = process.cwd();
for (const arg of process.argv.slice(2)) {
  const target = resolve(root, arg);
  const rel = relative(root, target);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    console.error(`clean: refusing to remove path outside repository: ${arg}`);
    process.exit(1);
  }
  rmSync(target, { recursive: true, force: true });
}
