# CV snippets and interview notes

Use only what is true at the time you send it. Replace "AgentLens" with the final name once chosen. If the repository
is not public yet, say "private, available on request" instead of linking.

## CV entry (English)

**AgentLens: verification gateway for AI coding agents** (TypeScript, Node.js, Git), personal open-source project, 2026

- Built a local-first CLI that checks AI-generated code changes against a human-approved task contract: Git scope,
  approved test runs with JUnit evidence, test-weakening detection, fail-before/pass-after regression proof, and
  comparison of the agent's claims with observed results. No LLM or API key required.
- Designed the trust model: the policy file is untrusted until a human approves a fingerprint stored outside the
  repository; commands run without a shell under a minimal environment; unknown results are reported as `UNVERIFIED`,
  never as passing.
- Integrated with Claude Code and Codex through their documented Stop hooks with a bounded, fail-open repair loop;
  added a read-only local dashboard, an MCP server and a GitHub Action with a pinned policy hash.
- Wrote 127 automated tests on real temporary Git repositories and a threat model covering 38 adversarial scenarios;
  on a 25-scenario synthetic benchmark the tool caught 14 of 14 detectable violations versus 7 of 14 for a
  tests-exit-code gate, with no false rejections.

## CV entry (tiếng Việt)

**AgentLens: cổng kiểm chứng cho AI coding agent** (TypeScript, Node.js, Git), dự án mã nguồn mở cá nhân, 2026

- Xây dựng CLI chạy cục bộ để kiểm tra thay đổi do AI tạo ra theo hợp đồng task đã được người duyệt: phạm vi file
  trên Git, chạy test đã duyệt kèm bằng chứng JUnit, phát hiện test bị làm yếu, chứng minh lỗi "fail trước / pass
  sau", và đối chiếu lời agent tự báo cáo với kết quả thực tế. Không cần LLM hay API key.
- Thiết kế mô hình tin cậy: file policy bị coi là không tin cậy cho đến khi người duyệt một fingerprint lưu ngoài
  repo; lệnh chạy không qua shell với môi trường tối thiểu; kết quả không xác định được ghi là `UNVERIFIED`.
- Tích hợp Claude Code và Codex qua Stop hook chính thức với vòng sửa lỗi có giới hạn; thêm dashboard cục bộ chỉ đọc,
  MCP server và GitHub Action.
- 127 test tự động trên Git repo tạm thật; benchmark 25 kịch bản tổng hợp: bắt được 14/14 vi phạm phát hiện được,
  so với 7/14 khi chỉ dựa vào exit code của test.

## 60–90 second demo script

Record a real run of `npm run demo` and the dashboard; do not stage results.

| Time | Show | Say |
|---|---|---|
| 0–10 s | Overclaiming scenario: agent message "All 6 tests passed" | "The agent says it is done. Should I merge?" |
| 10–25 s | `npm run demo` output for both scenarios | "AgentLens runs only the checks I approved and records what actually happened." |
| 25–40 s | HTML report: `F-SCOPE-OUTSIDE package.json`, `F-TEST-FAIL`, removed assertion, claim CONTRADICTED | "It edited a file outside the task, a test fails, and it deleted an assertion." |
| 40–55 s | Dashboard overview and requirement table | "Each acceptance criterion links to evidence. The manual one stays UNVERIFIED." |
| 55–75 s | Benchmark table in the README | "On 25 labelled cases it caught every detectable violation; plain test exit codes caught half. It cannot catch a wrong business rule, and says so." |
| 75–90 s | README: no API key, Windows tested, security boundaries | "Runs locally, no extra AI cost, works with the agent you already have." |

## Interview preparation

**Why no LLM in the core?** Verification has to be reproducible and cheap enough to run on every agent turn. A second
model's opinion is another claim, not evidence. AgentLens reports what it can observe and abstains otherwise.

**How do hooks work, and why bounded?** Claude Code and Codex call a command at Stop with JSON on stdin; returning
`{"decision":"block","reason":…}` makes the agent continue. A naive gate can loop forever and burn quota, so the budget
is persisted before the block is emitted, duplicate events are ignored, repeated findings or no progress stop the loop,
security and scope findings are never auto-repaired, and any internal error fails open.

**Why is the policy untrusted?** It lives in the repository the agent edits. Approval binds the policy, engine version
and resolved executables to a fingerprint stored outside the repo. In CI, a portable hash is pinned in the reviewed
workflow instead.

**What does fail-before/pass-after prove?** A regression test that also passes on the old code proves nothing. AgentLens
snapshots the base commit with `git archive`, adds the new test, and requires a non-environmental failure there and a
pass on the change.

**Windows trade-offs?** Since the Node fix for CVE-2024-27980, `.cmd` files need a shell. AgentLens only wraps them in
`cmd.exe` when every argument passes a strict allowlist. A failing test also revealed that a directory junction inside
the repo could point outside it; scope now resolves real paths and blocks that.

**What would you do next?** Live smoke with real agents, run the CI matrix on Linux/macOS, add pytest and Go report
adapters, then collect feedback from a handful of developers.
