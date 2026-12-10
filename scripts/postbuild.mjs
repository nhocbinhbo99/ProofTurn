// Ensure the CLI entry keeps its shebang and is executable on POSIX.
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';

const entry = 'dist/cli/main.js';
const src = readFileSync(entry, 'utf8');
if (!src.startsWith('#!')) {
  writeFileSync(entry, `#!/usr/bin/env node\n${src}`);
}
try {
  chmodSync(entry, 0o755);
} catch {
  // Windows: npm creates .cmd shims; file mode is not meaningful.
}
