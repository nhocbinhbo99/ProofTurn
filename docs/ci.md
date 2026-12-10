# Running AgentLens in CI

AgentLens ships a composite GitHub Action (`action.yml` at the repository root). It builds AgentLens from source,
approves the policy **only if it matches a hash pinned in your workflow**, runs `agentlens verify --ci`, writes a
Markdown summary to the job page and exposes `report.json`, `report.md` and `report.html`.

> Status: the action and the repository's own `dogfood` job are written and the commands they run were executed
> locally on Windows. The workflow itself has **NOT been run on GitHub Actions yet** (nothing has been pushed).

## 1. Get the pinned hash

```bash
node dist/cli/main.js policy show
# Portable policy hash (pin this in CI): 53055c9e…
```

The portable hash covers the policy file and the AgentLens engine version. It does not include machine paths,
so it is the same on your laptop and on a runner. See [ADR 0007](decisions/0007-ci-pinned-policy-hash.md).

## 2. Add a workflow

```yaml
name: AgentLens
on: pull_request
permissions:
  contents: read
jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0
        with:
          fetch-depth: 0            # scope checks need the base commit
          persist-credentials: false
      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0
        with:
          node-version: '24'
      - run: npm ci
      - id: agentlens
        uses: <owner>/<repo>@<full commit sha>   # pin by SHA once published
        with:
          policy-hash: 53055c9e…   # full 64-character value
          profile: full
          # task-file: .agentlens/tasks/current.yml   # optional acceptance criteria
      - if: always() && steps.agentlens.outputs.report-dir != ''
        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4.6.2
        with:
          name: agentlens-report
          path: ${{ steps.agentlens.outputs.report-dir }}
```

### Inputs

| Input | Default | Meaning |
|---|---|---|
| `policy-hash` | required | Portable hash from `policy show`. Mismatch means nothing runs and the step fails. |
| `profile` | `full` | Policy profile. |
| `base` | PR base SHA, else `HEAD~1` | Base for scope checks. |
| `task-file` | empty | Optional task contract; without it the verdict covers checks only. |
| `fail-on` | `not-verified` | `failed` fails only on FAILED/ERROR; `not-verified` fails on anything but VERIFIED. |

Outputs: `verdict`, `run-id`, `report-dir`.

## Security notes

- Use `permissions: contents: read`. The action needs no token.
- **Never** run it under `pull_request_target` or `workflow_run` against untrusted fork code: verification executes
  project code (tests, build scripts). That is the same risk as running the tests themselves.
- When you change `.agentlens/policy.yml` or upgrade AgentLens, update the pin in the same pull request. A reviewer
  then sees both changes together.
- The pin does not protect against a compromised runner image or a malicious `npm ci` dependency. AgentLens reports
  evidence about the code under test; it is not a sandbox.

## This repository's dogfood job

`.github/workflows/ci.yml` runs typecheck, build and the full test suite on Linux, Windows and macOS, then verifies
the change with the action itself using `.agentlens/policy.yml`. The dogfood job uses `fail-on: failed` and
`continue-on-error: true`, because pull requests that touch the workflow or the policy are reported as
`F-SCOPE-DENIED` / `F-SCOPE-POLICY-FILE` by design and need a human reviewer.

Local evidence (Windows 11, Node 24, 2026-12-10): with the uncommitted CI changes in the tree, `verify --ci --base HEAD
--profile full` returned **FAILED** with exactly those two findings, while `typecheck` and `unit-tests` (61 tests) were
VERIFIED. That is the expected outcome for a change that edits the policy and a workflow.
