import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const built = join(process.cwd(), 'dist', 'cli', 'main.js');

describe('end-to-end demo (examples/tiny-node)', () => {
  it.skipIf(!existsSync(built))('honest agent is VERIFIED; overclaiming agent is FAILED with a contradicted claim', () => {
    const out = mkdtempSync(join(tmpdir(), 'al-demo-test-'));
    try {
      const r = spawnSync(process.execPath, ['scripts/demo.mjs', '--out', out], { encoding: 'utf8', windowsHide: true, env: { ...process.env, NO_COLOR: '1' }, timeout: 120_000 });
      expect(r.status, r.stderr + r.stdout).toBe(0);
      const summary = JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8'));
      const by = Object.fromEntries(summary.scenarios.map((s: { scenario: string }) => [s.scenario, s]));
      expect(by['honest-agent'].verdict).toBe('VERIFIED');
      expect(by['honest-agent'].contradictedClaims).toBe(0);
      expect(by['overclaiming-agent'].verdict).toBe('FAILED');
      expect(by['overclaiming-agent'].blockingFindings).toEqual(expect.arrayContaining(['F-SCOPE-OUTSIDE', 'F-TEST-FAIL']));
      expect(by['overclaiming-agent'].contradictedClaims).toBeGreaterThan(0);
      expect(existsSync(join(out, 'overclaiming-agent.html'))).toBe(true);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 150_000);
});
