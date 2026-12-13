# Claude orchestrator

Claude is the primary outer-loop orchestrator for the kit, reachable from desktop, laptop or iPhone. Each repo gets a **Claude manager project** that sequences that repo's queue and launches epics; **T3 Code** on the always-on Mac plus **Boat.dev** do the work through durable T3 workflows; **`t3-relay`** wakes Claude when a workflow needs attention; **`t3-board`** shows everything live. Full setup: [SETUP.md](../SETUP.md) pillars 3–6. The Grok Bot orchestrator in [`grokbot/`](../grokbot/relay-routine.md) remains a legacy, optional alternative.

**Core rules:**
- **Claude never merges PRs and never pushes to a trunk.** `run-epic` merges on the Mac (**YOLO**, `who: parent`), the owner merges on GitHub (**SAFE**, `who: owner-only`), or `run-swarm` / `sync-upstream` publish with one compare-and-swap push (**SWARM**, `who: swarm`). Keep the T3 Connect **`Merge pull request`** tool on **Needs approval** (or blocked).
- **Policy stays on the protected default branch; mutable queue state lives on `t3-state`.** `AGENTS.md` changes only through reviewed PRs. `queue.json` lives on an unprotected orphan `t3-state` branch written by the T3 workflow `save-queue` (v2: every write passes `expectedQueueBlobSha`, so a stale writer stops with `stale-queue-blob` instead of clobbering a newer queue): zero queue PRs, zero CI runs, zero deploys.
- **Epics run through the T3 workflow `run-epic`**: Plan v1 (planner) → plan review (reviewer) → Plan v2 → build on a Boat VM or local worktree with a Draft PR (builder) → bookend review/QA (max 3 rounds, focused on the shipped feature and real blockers) → follow-up issues → CI wait → YOLO pinned squash-merge or SAFE owner handoff. Models come from the `local.json` profile (`multi-model` by default: Antigravity Neon planner & QA, Claude Opus 5.5 reviewer/builder; or `claude-codex` / `claude-only`).
- **SWARM waves run through `run-swarm`, oss-fork upstream syncs through `sync-upstream`**: zero PRs; parallel slices on Boat VMs → deterministic Refinery → uncached full verify → wave QA → one compare-and-swap push to trunk. Spec: [docs/plans/swarm-mode-spec.md](../docs/plans/swarm-mode-spec.md).

| File | What it is |
|---|---|
| [project-instructions.md](./project-instructions.md) | Per-repo manager project instructions: **Slim MCP Bootstrap** (recommended, with `t3-kit-mcp`), **Standalone** full instructions, and the **Chief of Staff** variant |
| [routine-prompt.md](./routine-prompt.md) | Prompt for each project's API-triggered scheduled routine, plus the Chief of Staff scheduled health check |
| [skill/SKILL.md](./skill/SKILL.md) | `t3-claude-manager` skill (`skill-rev: 10`): SWARM / YOLO / SAFE, 4-question Launch Card, discriminated `queue.json` with `save-queue` v2 CAS, launch-intent protocol, `run-epic` / `run-swarm` / `sync-upstream` dispatch and chaining |

## Always current: `t3-kit-mcp`

[`t3-kit-mcp`](../mcp/README.md) is a hosted, read-only MCP server built from this repo's `mcp/` folder. Add it to Claude as a custom connector and every project reads the kit live:

- `kit_get_skill("t3-claude-manager")` returns the current skill, so the Slim MCP Bootstrap project instructions never need re-pasting and the skill never needs re-uploading.
- `kit_get_prompt` returns `project-instructions`, `routine-prompt` and `claude-readme`; `kit_get_workflow_contract("run-epic")` (or `"run-swarm"`, `"sync-upstream"`, `"save-queue"`) returns the workflow's input schema, outcomes and model profiles from [workflows/manifest.json](../workflows/manifest.json); `kit_check_updates` compares the installed kit tag/SHA, workflow versions and companion repo SHAs (`t3boat`, `t3-relay`, `t3-board`) with the latest and returns `changedAreas` plus a one-line `syncCommand`; `kit_catalog` lists everything.
- `https://<kit-mcp-host>/mcp` serves the **`stable`** channel (newest `v*` release tag; recommended). `https://<kit-mcp-host>/mcp?channel=main` serves live `main` for kit maintainers.

Without `t3-kit-mcp`, use the **Standalone** instructions and upload [skill/SKILL.md](./skill/SKILL.md) by hand; re-upload whenever its `skill-rev` changes.

## Workflows on the Mac: `workflows/` + `scripts/sync.mjs`

`run-epic` ([run-epic.ts](../workflows/run-epic.ts), v4), `run-swarm` ([run-swarm.ts](../workflows/run-swarm.ts), v2), `sync-upstream` ([sync-upstream.ts](../workflows/sync-upstream.ts), v1) and `save-queue` ([save-queue.ts](../workflows/save-queue.ts), v2) live in this repo. `run-epic`, `run-swarm` and `sync-upstream` share one `repo-trunk` lock per repo and trunk, so they never race. `node scripts/sync.mjs` installs them into `~/.t3/workflows/` (T3 hot-reloads that folder; turn on **Settings → Labs → Workflows**) and links the shared skills, refusing to run while a Boat sandbox or workflow run is active. Claude starts and inspects them through the T3 Connect **`Workflow runs`** tool (`list`, `read`, `start`; `start` deduplicates by idempotency key, so reissuing an identical start returns the existing run). T3 releases the `repo-trunk` lock while a run is paused, so every workflow re-checks trunk and `## Merge rules` inside the lock when it resumes.

**Staying in sync is one command:** `node ~/t3-workflow/repos/t3-boat-kit/scripts/sync.mjs --channel stable --all` (or `--ref <40-char-sha> --all`) moves the kit to the newest release, syncs workflows and skills, and moves each drifted companion repo to its `versions.json` pin (install + tests, rollback on failure, `t3-relay` restart). `--check-only --json` reports what is installed without changing anything. The Chief of Staff's 07:00 check tells you when an update is out; for hands-off updates, `scripts/install-sync-agent.sh` installs an optional LaunchAgent that runs `sync.mjs --channel stable --all --if-idle` daily at 05:00 and skips any day an epic or Boat VM is active.

## SWARM, YOLO and SAFE (decided per repo in `AGENTS.md`)

One field in each repo's `AGENTS.md` (`## Merge rules` → `who:`, read from `origin/<default>`) chooses the mode, backed by GitHub branch protection:

| `AGENTS.md` `who:` | Branch protection | Mode | Who merges? | What Claude does |
|---|---|---|---|---|
| `swarm` (+ `deploy-on-merge: no`, `verify:`) | Optional trunk ruleset (Refinery-only push) | **SWARM** (solo greenfield repos and solo OSS forks) | `run-swarm` (one CAS push per wave) and `sync-upstream`; no PRs | Wakes on `workflow.run_ended` (`landed`, `synced`), records the result via `save-queue`, launches the next item (~1 fire per wave) |
| `parent` | Required CI only | **YOLO** (new repos, no customers) | `run-epic` on the Mac (`gh pr merge --squash --match-head-commit <sha>`) | Wakes on `workflow.run_ended`, updates `queue.json` via `save-queue`, launches the next epic via `run-epic` (~1 fire per epic) |
| `owner-only` *(or missing / `manager-bot`)* | Required CI + owner approval | **SAFE** (guarded / customer repos) | Owner on GitHub | Wakes on `workflow.run_ended` (`ready-for-owner`) and posts the PR card; wakes on the merge, updates `queue.json` via `save-queue`, launches the next epic (~2 fires per epic) |

The Launch Card can tighten a SWARM or YOLO repo to SAFE (`run-epic` with `mode: "safe"`), never loosen; `SWARM → YOLO` is not offered in v1. `type: "epic"` items on a SWARM repo always start `run-epic` with `mode: "safe"` (`run-epic` has no `"swarm"` mode). On SWARM repos its third question is **Workers & Budget** (`maxWorkers`, `vmSize` `small` | `medium`, `maxVmCreates`, `maxVmMinutes`) instead of Builder, and one queue can mix types: a SAFE foundation epic, SWARM waves, an upstream sync, then a SAFE risky epic. In YOLO mode, a last QA round with 0 blockers and only `major`s open files those as follow-up issues and still merges (`outcome: "merged"`, `qaPassed: false`): expected, not a failure.

## Ownership: who listens, who writes

- **`routes.json` (in `t3-relay`) = who listens.** Each repo's T3 project routes to its Claude routine target (`adapter: "claude-routine"`, **`filter: "workflow"`**: only workflow transitions, PR wakes and relay health events, never standalone thread noise) and to the `board` target (`enrich: true`). `"default"` holds the board (plus an optional Chief of Staff routine), never a per-repo routine.
- **`queue.json` on `t3-state` (falling back to `origin/<default>` before `t3-state` exists) = who writes and what the active run authorized.**
  - `manager` is the **single write lock**: only the named manager may call `save-queue`, start a workflow or post PR marker comments. Every other manager is **watch-only** (it reports `SHADOW: would ...` and writes nothing).
  - Items are typed (`"epic"` by default, `"wave"`, `"upstream-sync"`); waves and syncs carry `attempt` and `runId`, and every launch goes `launching` → start with its idempotency key → `running`, so a routine fire after a gap can reconcile an orphaned launch by reissuing the identical start (T3 returns the existing `runId`) and reading that run. Every `save-queue` write also has a deterministic key (`<repo>:save-queue:<expectedQueueBlobSha or init>:<hash of the new queue>`).
  - The optional `run` block (`authorizedAt`, `scope`, `mode`, `builderMode`, `qaModel`, frozen `authorizedItemIds`, plus the SWARM budget) records the owner's Launch authorization in git, so a fresh API-fired thread at 3:00 AM knows whether to chain the next queued epic without project memory.
- A repo has exactly one writer. To move a repo from Grok to Claude, set `manager` to your Claude manager id (for example `claude`); leaving `manager` out keeps Claude watch-only. `scripts/preflight.mjs` asks for a fix (`queue-manager-invalid`) when `manager` is present but not a non-empty string. This kit's own [queue.json](../queue.json) still names `grok`.

## Projects

- **Chief of Staff project:** watch-only fallback for unrouted events and cross-repo questions, plus a scheduled health check every 6 hours and at 07:00 (pinned to **Sonnet**) that acts as a dead-man's switch when the Mac or `t3-relay` is down and, once a day at 07:00, calls `kit_check_updates` and posts a 3-line **Kit update available** note (what changed + the one-line `sync.mjs --channel stable --all` command) only when a new tag, companion repo pin or workflow version is out. It never holds a repo's write lock.
- **One manager project per repo:** the Slim MCP Bootstrap (or Standalone) instructions from [project-instructions.md](./project-instructions.md), the T3 Connect, GitHub and `t3-kit-mcp` connectors, **Project Coordinator ON**, and one API-triggered scheduled routine created from inside a project thread with [routine-prompt.md](./routine-prompt.md), pinned to **Sonnet** so routine wakes do not burn the Max plan's 5-hour and weekly quota.

## `t3-board` Mission Control

[`t3-board`](https://github.com/natedog23z/t3-board) is a mobile-first PWA on Vercel, backed by Vercel Board. `t3-relay` posts every event to it, and with `enrich: true` the relay adds workflow step, model and Boat runtime metadata and syncs active runs every 5 seconds, so each epic's card walks through plan, review, build, PR, QA and CI live. Projects map to board channels with `T3_BOARD_PROJECT_MAP`. Install it on your phone's Home Screen. Setup: [SETUP.md](../SETUP.md) pillar 5.

## Connector permissions (T3 Connect)

- **Always allow:** read-only tools, **`Read a T3 thread`**, **`Workflow runs`**, **`T3 pending request`** (optionally **`Respond on pull request`**).
- Keep **`Interrupt a T3 thread`** and **`Force stop a T3 thread`** (T3 Code `0.1.16+`) on **Needs approval**.
- **Needs approval (or blocked):** **`Merge pull request`**.
- One T3 Connect connector per always-on T3 host; with a Mac mini plus a laptop, point the single connector at the Mac mini ([SETUP.md](../SETUP.md) pillar 3).

## Stuck standalone threads

Routines never force-stop. On `relay.stall`, Claude checks `t3_thread_read` and reports the `threadId`, active `runId` and live evidence to you. If Stop (`t3_thread_interrupt`) fails, you can explicitly ask Claude to force-stop that exact run. Only an external MCP client can call `t3_thread_force_stop(threadId, runId)`. T3 refuses if a newer run has started. Never force-stop a delegate or a hidden workflow step. Use `task_cancel` for delegates and `t3 workflow cancel` for workflows.

## Verification checklist

Record each result with the date and the 40-char head SHA involved ([SETUP.md](../SETUP.md) pillar 6 has the full 4-rung ladder).

- [ ] **`save-queue` on `t3-state`:** Claude writes `queue.json` via `save-queue` without opening a PR, triggering CI or triggering a Vercel deploy.
- [ ] **YOLO end to end (`who: parent`):** `run-epic` plans, reviews, builds on Boat, runs QA, merges Epic 1 pinned to the exact SHA, and `workflow.run_ended` wakes Claude to update `t3-state` and launch Epic 2 unattended.
- [ ] **SAFE end to end (`who: owner-only`):** `run-epic` ends `ready-for-owner`, Claude posts the PR card (zero merge attempt), the owner merges on GitHub, and Claude's next fire updates `t3-state` and launches Epic 2.
- [ ] **SWARM end to end (`who: swarm`):** `run-swarm` lands a wave with one trunk push, `workflow.run_ended` (`landed`) wakes Claude to record `publishedSha` + `compareUrl` and launch the next item; a stale `save-queue` write stops with `stale-queue-blob` and Claude rereads instead of resending.
- [ ] **Watch-only:** while `manager` names another manager, Claude makes no `save-queue` call, workflow launch or GitHub comment.
- [ ] **Quota:** over at least one real epic, record total routine fires and the share of the 5-hour and weekly Max quota used (routine pinned to Sonnet).
