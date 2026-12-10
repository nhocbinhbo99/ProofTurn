import { describe, it, expect, afterEach } from 'vitest';
import { tempRepo, yaml, basePolicy, type TempRepo } from '../helpers.js';
import { cli } from '../cli-helper.js';

let repo: TempRepo;
afterEach(() => repo?.cleanup());

describe('CI pinned approval (--policy-hash)', () => {
  it('approves only when the policy matches the pinned portable hash', async () => {
    repo = tempRepo({ '.proofturn/policy.yml': yaml(basePolicy()), 'runner.mjs': 'process.exit(0)\n', 'src/a.js': '1\n' });
    repo.commit('baseline');
    const show = JSON.parse((await cli(repo, 'policy', 'show', '--json')).stdout);
    expect(show.policyHash).toMatch(/^[a-f0-9]{64}$/);
    expect(show.policyHash).not.toBe(show.fingerprint);

    // Wrong pin: nothing approved, policy stays unapproved.
    const bad = await cli(repo, 'policy', 'approve', '--policy-hash', 'f'.repeat(64));
    expect(bad.code).toBe(1);
    expect(JSON.parse((await cli(repo, 'policy', 'show', '--json')).stdout).approval).toBe('unapproved');

    // A pull request that edits the policy changes the portable hash, so the old pin no longer approves.
    repo.write('.proofturn/policy.yml', yaml(basePolicy({ scope: { allow: ['**'], deny: [] } })));
    expect((await cli(repo, 'policy', 'approve', '--policy-hash', show.policyHash)).code).toBe(1);

    repo.write('.proofturn/policy.yml', yaml(basePolicy()));
    const ok = await cli(repo, 'policy', 'approve', '--policy-hash', show.policyHash);
    expect(ok.code).toBe(0);
    expect(JSON.parse((await cli(repo, 'policy', 'show', '--json')).stdout).approval).toBe('approved');
  });
});
