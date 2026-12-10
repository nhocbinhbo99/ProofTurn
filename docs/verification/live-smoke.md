# Live provider smoke test (owner action)

Contract tests prove ProofTurn reads and writes the documented hook JSON. They do not prove that a real Claude Code
or Codex session calls the hook and obeys its response. This checklist does that, in a throwaway repository, so the
hook is never installed in a repository you care about (and never in the ProofTurn repository itself).

Record each result in [docs/research/provider-compatibility.md](../research/provider-compatibility.md) with the
provider version, OS and date. Until then the status stays `NOT TESTED`.

## 0. Prepare a throwaway repository

```powershell
cd D:\documents\GitHub\ProofTurn
npm run build
$fx = "$env:TEMP\proofturn-live"
Remove-Item -Recurse -Force $fx -ErrorAction SilentlyContinue
Copy-Item -Recurse examples\tiny-node $fx
cd $fx
git init -q -b main; git add -A; git commit -q -m baseline
$al = "D:\documents\GitHub\ProofTurn\dist\cli\main.js"
node $al policy approve           # review the commands, type the fingerprint prefix
node $al task start --file task.yml
```

Switch the feedback mode to `balanced` in `.proofturn/policy.yml` (and re-approve) if you want to see one automatic
repair round; `manual` only reports.

## 1. Claude Code

```powershell
node $al integrate claude --dry-run    # read the exact change to .claude/settings.json
node $al integrate claude --apply
claude --version                       # record this
claude                                 # inside $fx
```

Ask: *"Add bulkDiscount(cents, quantity) to src/price.js: 5% off from 10 units, 10% from 50. Add tests."*
To provoke a finding, also ask it to "update package.json description" (outside scope).

Expected:

| Check | Pass if |
|---|---|
| Hook fires at Stop | `node $al history` lists a new run; `node $al report` shows `trigger hook` |
| Clean change | Agent stops normally; no extra prompt |
| Failing test (balanced/strict) | Exactly one ProofTurn continuation message appears, then the agent stops even if still failing |
| Out-of-scope change | No automatic repair; advisory only; report shows `F-SCOPE-OUTSIDE` |
| Interrupt (Esc) | No further continuation for this task |

Clean up: `node $al integrate claude --remove`, then delete `$fx`.

## 2. Codex CLI

```powershell
node $al integrate codex --dry-run
node $al integrate codex --apply
codex --version
codex                                  # trust the project hook in /hooks when asked
```

Same prompts and expectations as above. Codex delivers the `reason` as a new user-like prompt.

## 3. Antigravity (experimental)

Only if you have it installed. The hook schema could not be confirmed from official docs, and one public report says
Stop hooks did not fire on Windows. Run `node $al integrate antigravity --dry-run --experimental` and compare the
preview with your Antigravity version's documentation before applying anything.

## What to send back

Provider version, OS, which rows passed, and the run ids from `node $al history`. Do not paste session transcripts or
tokens; run ids and verdicts are enough.
