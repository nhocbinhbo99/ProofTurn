// Runs the built ProofTurn CLI in this process and records its own peak RSS (child test processes excluded).
// Usage: node benchmarks/measure.mjs <out.json> <cli args...>
import { writeFileSync } from 'node:fs';
import { resourceUsage } from 'node:process';

const [outFile, ...args] = process.argv.slice(2);
const { main } = await import(new URL('../dist/cli/main.js', import.meta.url).href);
const started = performance.now();
const code = await main(args);
writeFileSync(outFile, JSON.stringify({ code, wallMs: Math.round(performance.now() - started), maxRssKb: resourceUsage().maxRSS }));
process.exitCode = code;
