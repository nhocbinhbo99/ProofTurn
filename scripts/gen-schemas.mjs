// Generates JSON Schemas for policy and task files from the zod definitions in the build output.
// Usage: npm run build && node scripts/gen-schemas.mjs [--check]
import { writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { policySchema, taskSchema } = await import(new URL('../dist/policy/schema.js', import.meta.url).href);
const check = process.argv.includes('--check');

const targets = [
  ['policy.schema.json', policySchema, 'AgentLens policy (.agentlens/policy.yml)'],
  ['task.schema.json', taskSchema, 'AgentLens task contract'],
];

let stale = 0;
mkdirSync(join(root, 'schemas'), { recursive: true });
for (const [file, schema, title] of targets) {
  const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });
  const doc = { $id: `https://agentlens.invalid/schemas/${file}`, title, ...json };
  const text = JSON.stringify(doc, null, 2) + '\n';
  const p = join(root, 'schemas', file);
  if (check) {
    if (!existsSync(p) || readFileSync(p, 'utf8') !== text) {
      console.error(`stale: schemas/${file}`);
      stale++;
    }
  } else {
    writeFileSync(p, text);
    console.log(`wrote schemas/${file}`);
  }
}
process.exit(stale ? 1 : 0);
