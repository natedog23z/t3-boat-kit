---
name: cloud-epic-quirks
description: >-
  Dated provider commands and known bugs for cloud-epic-workflow (Claude cloud,
  Codex cloud, T3 linked environments, Boat VMs, QA watchers, merge pinning).
  Read once at the start of each epic.
---
# Cloud epic quirks

These are dated, perishable notes for the cloud-epic-workflow skill. Recheck each one before relying on it, and propose additions or cleanups via a PR to `t3-boat-kit` (never edit shared skills directly inside Grok Bot first).

## Commands (verified Dec 2026)

- **Merge pinned to the QA'd SHA:** `gh pr merge <n> --squash --match-head-commit <qa-sha>`. If the head moved after `QA PASS`, the command refuses; run a fresh QA round on the new head and pin the merge to that. No push after PASS is exempt.
- **Claude cloud follow-up to the same session:** `claude -p "<fix-round prompt>" --cloud <session-id>`, where the prompt is cloud-epic-workflow's fix-round template (brief header with repo, ref, SHA and path first, then the allowlist and numbered gaps). Follow-ups run headless.
- **zsh refspecs:** write `${VAR}:refs/...`, never `$VAR:`, because `:r` and `:s` are zsh modifiers that mangle the ref.
- **`PIPESTATUS` is empty in zsh (verified zsh 5.9, Dec 8, 2026):** after `false | true`, zsh's `${PIPESTATUS[@]}` is empty; that array is bash's. Use zsh's lowercase `$pipestatus`, which is 1-indexed (`${pipestatus[1]}` is the first command's status), or `set -o pipefail` so the pipeline exits with the last nonzero status.
- **Repo search on macOS hosts:** do not assume `rg` is installed on `PATH`; `git grep -nE` is always available inside git repositories.

## QA (Dec 2026)

- Give QA deep-link test hooks such as `?level=N`, state overrides, or seeded saved progress so it can reach late states without a scripted full playthrough.
- PR watchers expire after about 30 minutes. Re-arm them with a 5-minute lookback.
- Antigravity (Neon) QA: steering a run mid-turn ended it. Relaunch a fresh thread instead of steering.
- **Local QA threads must be fresh `delegate_task` runs:** T3 Code's orchestration contract forbids reusing local delegates via `t3_thread_send`; always start a fresh QA `delegate_task` with a numbered Prior Findings Checklist on rounds 2+.
- **T3 server restarts stop background daemons (Dec 8, 2026):** a server restart stops background tasks, which is why QA now starts, uses and stops its own dev server in one turn and the parent never starts one. If the server dies mid-run, QA reports `BLOCKED: dev server unreachable` rather than silently skipping browser QA.

## Providers (Dec 2026)

- **Claude cloud:** the first launch needs a TTY and a one-time folder trust from the owner. After that, follow-ups work headless.
- **Codex cloud:** the stable CLI (0.173) can't see new-style environments (`openai/codex#50182`) and exits 0 on that error. Use the preview CLI: `npm exec --yes --package=@openai/codex@0.176.0-alpha.10 -- codex exec --cloud --env '<id>' --json '<prompt>'`. There is no command to fetch a task's diff. The workaround was `codex exec resume --cloud --json <thread_id>` with a prompt asking it to print `git diff --binary <base> HEAD` between markers, which is fragile for big or binary diffs. The task base can be stale.
- **Codex cloud workspace flakiness:** fix rounds failed with a read-only `.git/index.lock` and then with no git repo at all, under identical setup. The cause is unexplained. Retry once, then rerun on Claude cloud with the same handoff checks.

## T3 linked environments and Boat VMs (Dec 7–8, 2026)

- **Force stop (v0.1.16, Dec 12, 2026).** Only external MCP clients see `t3_thread_force_stop(threadId, runId)`. It is hidden inside T3 threads. Require explicit owner approval and the exact `runId` of a standalone run that ignored Stop. Use `task_cancel` for delegates.
- **In-place model/provider switch (v0.1.16, Dec 12, 2026):** change an existing thread's provider, model, and options without losing thread context via `t3 thread configure --provider <instanceId> --model <model> [--option id=value ...] <threadId>` (CLI) or `t3_thread_configure({ environmentId?, threadId?, modelSelection: { instanceId, model, options? } })` (MCP, using values from `orchestrator_capabilities`). Permission modes stay unchanged. Keep QA rounds as fresh `delegate_task` runs rather than reconfiguring old QA threads.
- **Model availability (Dec 8, 2026):** `t3_environment_read` lists only machine and pressure info, not models. Check available providers and model IDs with `orchestrator_capabilities` from the parent before writing model IDs into briefs.
- **Delegating to a linked VM:** from the parent inside T3, call native `delegate_task` with `target.environmentId`, `target.projectId`, `target.driverKind`, and `target.model` (never pass `isolation: "worktree"`, which is unsupported on `t3boat`). Register the project on the VM first; with no project id, T3 matches the repo's `canonicalKey`, and zero or several matches fail with `invalid_request`. The child wakes the parent when it reaches a terminal state (`pingdotgg/t3code#16719`). Outside clients (such as Grok Bot) can't call `delegate_task` or `t3boat` MCP tools; they check `t3_thread_list(allProjects: true)` + `t3_environment_links` and launch top-level threads via `t3_thread_launch`.
- **Fallback only — Antigravity dropping nested `target` on `delegate_task` (Dec 8, 2026):** prefer native `delegate_task` first. If a specific Antigravity build/wrapper serializes nested `target` as `null` (causing children to launch locally instead of on the VM or target model), cancel any stray local child immediately and fall back to `acp-mcp-call delegate_task` via `T3_ACP_MCP_NODE`.
- **Blocked remote children don't wake the parent** (`pingdotgg/t3code#26527`, still open as of v0.1.16, Dec 12, 2026). `task_status` shows `hasPendingQuestion: false`. Workaround: `t3_pending_request` with `environmentId` and `remoteChild.threadId`.
- **Other open wake bugs (still open as of v0.1.16, Dec 12, 2026):** a rare parent deadlock when the result lands during a checkpoint (`#29860`), and `#31707`: a second run on a remote child that starts without the parent's `t3_thread_send` (a human typing in the child, or the child's own background command finishing after its turn) doesn't wake the parent. Builders must not leave background commands running.
- **Reusing a remote child (rechecked v0.1.16, Dec 12, 2026):** `t3_thread_send` from the same parent to a finished remote child arms a new wake via `RemoteDelegation.followUp` (t3code PR `#26776`, v0.1.10+; queued remote follow-ups fixed by `#50237` in v0.1.15+). It returns a `taskId` only when armed; with no `taskId` (another thread sent it, delivery `steer`/`restart`, or the prior task has no result) nothing wakes the parent.
- **Steering a running remote child works (verified live on Boat, Dec 7, 2026):** a parent `t3_thread_send` to a builder mid-run (`delivery: started`) redirected it to stop a slow build, commit and push, and its result still woke the parent. Delegating fresh builders to the same live VM for later fix rounds also woke the parent each time.
- **MCP events are per machine:** a child on the VM only emits events on the VM's stream, so a relay on the parent's machine sees only the parent's milestones. Boat webhooks cover sandbox lifecycle only, not command or thread completion.
- **Remote children** are listed under the parent, not as standalone sidebar threads.
- **Boat VM boot ref (Dec 8, 2026):** `boat_sandbox_create` on a feature branch or an old base SHA fails with a promisor fetch (`exit 128`) because Boat's pre-clone tracks the default branch and `t3boat`'s guarded git carries no GitHub credentials. Always boot each VM (and every replacement VM) on the current `origin/<default>` SHA, fetch/checkout the target branch inside the VM, and assert `git rev-parse HEAD == <expected-base-sha>` before editing.
- **Stale `GITHUB_TOKEN` in Boat VMs (Dec 8, 2026):** pushes and `gh` PR comments can fail with `401` mid-run when a stale `GITHUB_TOKEN` env var shadows Boat's GitHub App / `gh` login. Verify with `env -u GITHUB_TOKEN gh auth status` and run `git` and `gh` with `env -u GITHUB_TOKEN` when that happens.
- **t3boat origin handling on VM create:** a Boat environment with a GitHub repo attached pre-clones it with an origin ending in `.git`. Older `t3boat` builds compared origins strictly (normalized on current `natedog23z/t3boat`, and passing `https://github.com/<owner>/<repo>.git` with `snapshot:false` remains safe). `t3boat`'s create also registers the T3 project on the VM and returns its id, so never reuse ids from an earlier VM.
- **Antigravity/Neon JSON Schema RE2 check:** Antigravity validates MCP tool schemas with Go's RE2 engine (which rejects Perl lookaheads like `(?!...)`). Keep `t3boat` pinned to a commit with RE2-safe parameter patterns when registering `t3boat` centrally in T3 Code for Neon sessions.
- **Vercel Ready check:** use the Vercel commit status on the post-merge SHA on `main`. The GitHub deployments API returned nothing for a Vercel-linked repo.
- **No auto-settle setting in T3 (Dec 7–12, 2026):** T3 Code `0.1.14–0.1.16` has no auto-settle toggle, and settling did not interfere with delegated-child wakes. Do not abort preflight looking for an auto-settle setting.
- **A Boat VM's lifetime can lapse before its wake arrives (Dec 7, 2026):** a builder opened its PR, then the VM's 30-minute TTL lapsed and Boat parked it before the child's result reached the parent, so the parent never woke. Backup: whenever a builder pushes or opens a PR, the parent also arms `watch_pull_request` on that PR so a new head or comment wakes it even if the child's wake is lost. If a builder has gone quiet, check the PR and the sandbox state before assuming it froze.
- **Boat VM lifetime:** set `T3BOAT_TTL_HARD_CEILING_MINUTES` to about 120; the default allowed up to 480 minutes for a stuck child.
- **Boat repo preflight:** run `boat env add-repo <env> <owner>/<repo>` before each epic on a new repo; it's safe to repeat. Boat's GitHub App needs access to that repo, either granted per repo or with all repositories allowed in the app's GitHub settings.
- **Boat key scopes and the AI proxy (Dec 8, 2026):** the kit's Boat API key is a scoped `ci` key (`boat api-key create t3boat --preset ci --ttl 365d`, SETUP.md Step 6). It gets `403` on `/ai-proxy`, so `~/t3boat-run/run-mcp.sh doctor` reports `aiProxy: unknown` as its one expected warning and cannot tell you whether the proxy is on. Check the proxy with `boat ai proxy` from your own Boat CLI login. The proxy exists only on legacy accounts or $500+ plans: turn it on there (`boat ai proxy on`) and never turn it off once on. On the free trial or the $20 plan there is no proxy: give Boat a separate Anthropic API key with a monthly spending cap and restrict repos with `T3BOAT_ALLOWED_OWNERS` (SETUP.md Step 5).
- **Free trial vs the $20 plan (Dec 8, 2026):** the kit assumes the $20 plan: 100 concurrent sandboxes, 12 starts a minute, 60 an hour, 200 a day (START-HERE.md). On the free trial (`"boatTrial": true`), uncomment the launcher's `T3BOAT_STARTS_PER_MINUTE=5`, `T3BOAT_STARTS_PER_HOUR=25` and `T3BOAT_STARTS_PER_DAY=75` (SETUP.md Step 7b) and expect more `blocked: capacity; retry-at <time>` waits. Baking a golden snapshot (`~/t3boat-run/run-mcp.sh bake --repo none`) is for $100+ plans only; skip it on the free trial and the $20 plan (SETUP.md Step 8).

## CI (Dec 2026)

- **`playwright install --with-deps` runs apt on every CI run.** A browser cache on `~/.cache/ms-playwright` skips only the browser download; the system libraries come from `apt-get` on each fresh runner. A slow Ubuntu mirror once took 9 minutes and pushed a 20-minute job past its timeout. Give jobs headroom (about 30 minutes), or run end-to-end tests in Playwright's Docker image, which has the libraries preinstalled. When CI times out in that step, re-run it before treating it as a code failure.
- **Uncapped parallel test runs flake under container contention (Dec 8, 2026):** monorepo task runners without a concurrency cap can time out untouched unit tests in CI or small VMs. Set a bounded concurrency cap in the repo's CI / `AGENTS.md` (for example matching local runner limits) and re-run once before blaming a PR for a failure outside its diff.
