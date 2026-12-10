import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { packageRoot } from '../cli/io.js';

/** Static dashboard files shipped in the package (assets/dashboard). Loaded once, lazily. */
function load(name: string): string {
  return readFileSync(join(packageRoot(), 'assets', 'dashboard', name), 'utf8');
}

let cache: { html: string; js: string; css: string } | null = null;
export function dashboardAssets(): { html: string; js: string; css: string } {
  cache ??= { html: load('index.html'), js: load('app.js'), css: load('app.css') };
  return cache;
}
