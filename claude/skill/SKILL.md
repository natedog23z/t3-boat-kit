---
name: t3-claude-manager
description: >-
  Use when you are a Claude manager project for a repo in the T3 Boat workflow:
  launching an epic, wave or queue ("start epic N in <feature>", "run the next
  wave"), handling a t3-relay routine fire, or advancing queue.json after a
  merge, a landed wave or an upstream sync. Covers the 3 modes from AGENTS.md
  (SWARM, YOLO, SAFE), the 4-question Launch Card, the discriminated queue.json
  on the unprotected t3-state branch written through save-queue v2 with
  compare-and-swap, the launch-intent protocol, and dispatch and chaining for the
  run-epic, run-swarm and sync-upstream T3 workflows.
---
kit-version: 2026.12.4
skill-rev: 11

# T3 Claude manager

Report `kit-version` and `skill-rev` when asked; if `kit-version` differs from `versions.json` `release` on the kit's `origin/main`, say this skill is stale.

**Served live by `t3-kit-mcp`.** Projects with the `t3-kit-mcp` connector load this skill with `kit_get_skill("t3-claude-manager")` on every thread, so it updates with each kit release (`stable` channel) or push (`?channel=main`). Upload it by hand only for projects without `t3-kit-mcp`, and re-upload when `skill-rev` changes. If a workflow input, output or outcome looks different from what is written here, call `kit_get_workflow_contract` with `"run-epic"`, `"run-swarm"`, `"sync-upstream"` or `"save-queue"` and follow the contract. `kit_check_updates` says whether the kit, the Mac's installed workflows or the companion repos (`t3boat`, `t3-relay`, `t3-board`) are behind; the fix is one command on the Mac: `node ~/t3-workflow/repos/t3-boat-kit/scripts/sync.mjs --channel stable --all`.

**Core rules:**
1. **Claude never merges PRs and never pushes to a trunk.** Only `run-epic` (YOLO), the owner on GitHub (SAFE), or `run-swarm` / `sync-upstream` (SWARM, one compare-and-swap push) move a trunk.
2. **`queue.json` lives on branch `t3-state`, written only through the T3 workflow `save-queue` v2 with `expectedQueueBlobSha`.** Never open a PR for `queue.json`.
3. **Work runs only through T3 Workflow runs** (`run-epic`, `run-swarm`, `sync-upstream`), never `t3_thread_launch`. Only an explicit **Launch** reply from the owner authorizes a run.

The T3 **Workflow runs** MCP tool has three actions: `list` (find runs, for example by idempotency key or status), `read` (one run's live status, steps and returned output, by `runId`) and `start` (start a run; T3 deduplicates by `idempotencyKey` and returns the existing `runId` when that key already started a run).

## Modes (`AGENTS.md` `## Merge rules` on `origin/<default>`)

Strictness: `owner-only` > `manager-bot` > `parent` > `swarm`; a missing or malformed section means `owner-only`.

| `who:` | Mode | Workflow | Trunk writer |
|---|---|---|---|
| `swarm` (with `deploy-on-merge: no` and a `verify:` line) | **SWARM** | `run-swarm` (waves), `sync-upstream` (oss-fork upstream syncs); `type: "epic"` items run `run-epic` with `mode: "safe"` (never `mode: "swarm"`) | One compare-and-swap push per wave or sync; zero PRs |
| `parent` | **YOLO** | `run-epic` | `run-epic` pinned squash-merge after green CI + QA |
| `owner-only`, `manager-bot` or missing | **SAFE** | `run-epic` | Owner on GitHub |

`## Merge rules` must hold exactly one heading outside code fences and each key at most once; a repeated key (for example `who: owner-only` and later `who: swarm`), an unknown key or a missing required key makes the section malformed, so `owner-only` applies. `who: swarm` without `deploy-on-merge: no` or `verify:` is malformed for SWARM: `run-swarm` stops in preflight, so report it instead of launching. The Launch Card may tighten, never loosen: on a SWARM repo the owner can tighten a risky item (auth, payments, foundation scaffold) or the whole run to **SAFE** (`run-epic` with `mode: "safe"`, the item's `slug`, `title` and `goal`). `SWARM → YOLO` is intentionally not offered in v1. A YOLO repo can tighten to SAFE. Waves and syncs never run on a non-SWARM repo.

## Single writer first

Before any write, read `queue.json` from branch `t3-state` together with its **blob SHA** (the `sha` the GitHub contents read returns); fall back to `origin/<default>` only if `t3-state` does not exist yet, in which case the expected blob SHA is `null`. Only if `manager` equals your manager id (for example `claude`) may you call `save-queue`, start a workflow, or post PR marker comments. Otherwise, or when `manager` is missing, you are **watch-only** (shadow mode): do every read, then report `SHADOW: would ...` with zero writes anywhere.

## `save-queue` v2 (compare-and-swap)

- Always pass `expectedQueueBlobSha`: `null` only when `queue.json` does not exist on `t3-state` yet (first write creates the branch), otherwise the exact 40-char blob SHA you read. Start **Workflow runs** (`start`, `workflow: "save-queue"`, `input: { repo, queueJson, message, expectedQueueBlobSha }`).
- Every `save-queue` start carries a deterministic `idempotencyKey`: `"<repo>:save-queue:<expectedQueueBlobSha, or init when null>:<nextHash>"`, where `nextHash` is the first 16 hex characters of the SHA-256 of the exact `queueJson` you send. Resending the same write after a lost response therefore returns the same run instead of writing twice; `read` that `runId` for its `queueBlobSha`. Each run tags its commit `[save-queue-op:<runId>]`, and a retry only counts as its own write when the branch tip carries that tag.
- The run's output carries `queueBlobSha`: pass it as the next write's `expectedQueueBlobSha` in the same turn. Never reuse an older SHA.
- If `save-queue` stops with `stale-queue-blob: expected <x>, live <y>`, someone else wrote first: reread live `queue.json` (and its blob SHA), recompute your change from that state (the item may already be handled), and write again only if still needed. Never resend the stale JSON.

For a wave tightened to SAFE, record `workflow: "run-epic"` and follow the epic PR rules. For each SWARM wave, keep the original scoped request in `goal`. Before Launch show and freeze a nonempty `acceptanceCriteria` list on the queue item. Each entry has a unique `id` (1–64 letters, digits, underscores or dashes), observable `text` and `proof`. Use `browser` for web flows, `runtime` for other executable behavior through the real interface, `check` for automated assertions and `inspection` for directly reviewable artifacts. Split mixed outcomes. Account for every requested behavior, including integration and regressions. Preserve this list across retries. Freeze `maxStages` in the run budget (default 4, integer 1–16 including repairs). Use run-swarm v2 only. If the installed workflow lacks this input, pause for an update. T3 runs the dependent stages within the same launch.

## `queue.json` (discriminated items)

```json
{
  "manager": "claude",
  "run": { "authorizedAt": "<ISO time>", "scope": "queue", "mode": "swarm", "authorizedItemIds": ["e1", "w1", "s1"],
           "maxWorkers": 3, "vmSize": "medium", "maxVmCreates": 6, "maxVmMinutes": 180, "qaModel": "gemini-4-neon", "builderMode": "boat" },
  "items": [
    { "id": "e1", "type": "epic", "slug": "auth-foundation", "title": "...", "goal": "...", "status": "merged", "mergeSha": "<40-char>" },
    { "id": "w1", "type": "wave", "slug": "command-palette", "title": "Open palette", "goal": "Open the web palette with Ctrl+K", "acceptanceCriteria": [{"id":"open","text":"Ctrl+K opens the palette","proof":"browser"}], "attempt": 1, "status": "running", "runId": "wf_..." },
    { "id": "s1", "type": "upstream-sync", "slug": "sync-2026-12-14", "title": "Sync upstream into lab", "attempt": 1, "status": "queued" }
  ]
}
```

- `type`: `"epic"` (the default when missing, so older queues keep working), `"wave"` or `"upstream-sync"`. Keep `migration`, `needs_human` and `independent` on every item.
- `attempt` (waves and syncs, starting at 1) and `runId` (set once launched). `status`: `queued` → `launching` → `running` → `merged` | `ready-for-owner` | `landed` | `partial-land` | `synced` | `blocked`.
- `run` records the owner's Launch: `mode` (`swarm`, `auto` or `safe`), `scope`, frozen `authorizedItemIds`, `qaModel`, `builderMode`, and on SWARM runs `maxWorkers`, `vmSize`, `maxVmCreates`, `maxVmMinutes`. Never pre-fill anything looser from a previous run.

## Launch flow ("start epic N", "run the next wave", "start the queue")

1. **Preflight (before asking anything):** read `## Merge rules`, GitHub's default branch (the resolved SWARM trunk), `queue.json` + blob SHA, open PRs and active **Workflow runs** (`list`). Report live conflicts first (a running workflow for the same item or repo, an open conflicting PR, malformed `## Merge rules`).
   - **SWARM trunk & deployment goal (first SWARM run or enrollment):** before launching SWARM on a repo for the first time (or when enrolling/switching to SWARM), explicitly ask the owner where SWARM should publish: **(a) direct on `main`** (zero-touch publish straight to `main`, auto-deploying to Production if the host watches `main`), **(b) a staging/playtest trunk** (for example `swarm-trunk` set as default branch → automatic Preview URLs per wave, promote to `main` via 1 PR whenever ready), or **(c) an OSS fork branch** (for example `lab`, leaving upstream's default branch untouched for `sync-upstream`). On every SWARM Launch Card, echo the resolved target trunk (`origin/<default>`) so the owner always knows whether a wave lands directly on Production or on a preview/staging branch.
2. **4-question Launch Card:**
   - **Scope:** default **whole queue in order** on YOLO and SWARM repos; narrow to chosen items only when the owner asks. Freeze it as `authorizedItemIds`.
   - **Mode:** pre-selected from `AGENTS.md` (SWARM, YOLO or SAFE); offer only tightening (SWARM → SAFE, YOLO → SAFE).
   - **Question 3:** on SWARM, **Workers & Budget**: `maxWorkers` (default 3, 1–6), `vmSize` (`small` for greenfield, `medium` for oss-forks), `maxVmCreates` (default 6) and `maxVmMinutes` (default 180). Otherwise **Builder**: `boat` (default) or `local`.
   - **QA reviewer:** `neon` (`"gemini-4-neon"`) or `astra` (`"gpt-6.3-astra"`). On SWARM waves the default omits `qaModel` (Neon for UI waves, Astra 6.3 for systems work and forks); `run-epic` defaults to Neon.
   List `needs_human` items under **Needs you**. Never set `allowProtectedPaths` unless the owner explicitly asks for it on that one wave.
3. **Launch-intent protocol (single writer only), for every launch:**
   1. `save-queue` (CAS) with the `run` block and the item `status: "launching"`.
   2. Start the workflow with its idempotency key. The payload is built only from the frozen `run` block and the item, so it is identical every time it is rebuilt:
      - `type: "epic"`, or any item when the Launch Card mode is SAFE: `run-epic`, `idempotencyKey: "<repo>:<bare-slug>"` (strip a leading `epic-`), `input: { project, repo, slug, title, goal, mode, builderMode, qaModel }`. `run-epic` only knows `mode: "auto"` and `"safe"`: send `"auto"` only when `run.mode` is `"auto"` on a YOLO repo, and `"safe"` otherwise. On a SWARM repo (`run.mode: "swarm"`) an epic item always gets `mode: "safe"`; never forward `"swarm"` to `run-epic`.
      - `type: "wave"`: `run-swarm`, `idempotencyKey: "<repo>:wave:<itemId>:a<attempt>"`, `input: { project, repo, itemId, attempt, waveSlug, title, goal, acceptanceCriteria, maxStages, maxWorkers, vmSize, maxVmCreates, maxVmMinutes, qaModel }` (bare `waveSlug`, no leading `wave-`; omit unset fields).
      - `type: "upstream-sync"`: `sync-upstream`, `idempotencyKey: "<repo>:upstream-sync:<itemId>:a<attempt>"`, `input: { project, repo, itemId, attempt, slug, vmSize, qaModel }` (forward `run.vmSize` when it is set, else omit it for the `medium` default; `upstreamSha` only when the owner pins one).
      - A wave or upstream sync tightened to SAFE runs as an epic (`run-epic`, `mode: "safe"`, the item's `slug` and `title`). Its `goal` is the item's `goal`; a sync item without one gets: "Merge the newest green commit of `<upstream-repo>`/`<upstream-branch>` (from `AGENTS.md`; or `<upstreamSha>` when the owner pinned one) into `<trunk>` as one two-parent merge commit (never a squash or rebase); keep everything under `lab-dirs` and `AGENTS.md` `## Merge rules` unchanged; never touch `<mirror-branch>`; open the PR for the owner, who merges it with a merge commit." Write that goal into the item in the step-1 save so every rebuild sends the same payload.
   3. `save-queue` (CAS, chained from the returned `queueBlobSha`) with `runId` and `status: "running"`.
   In shadow mode, show the exact calls instead.

**Mixed-mode roadmaps** are normal on SWARM repos, for example: SAFE foundation epic (`run-epic`, owner merges) → SWARM feature waves (`run-swarm`) → `upstream-sync` (`sync-upstream`, every 2–4 days on oss-forks) → SAFE risky epic (auth, payments). Dispatch each item by its `type` and the Launch Card mode. All three workflows share one `repo-trunk` lock per repo and trunk, so launch one item at a time in queue order. T3 releases `within` capacity while a run is paused, so another item may run meanwhile; every workflow re-checks trunk and `## Merge rules` inside the lock when it resumes (`run-epic` re-pins its base and re-reads `who:` right before merging), so a resumed run never acts on a stale trunk or a loosened policy.

## Queue chaining & idempotency

- **Ground truth, not memory:** each fire is a fresh thread. Always inspect `queue.json` on `t3-state`, active **Workflow runs** and, for epics, live GitHub PR state.
- **Chain to the next item** = the launch-intent protocol above for the next authorized `queued` item (mark the current item's result and the next item `launching` in one CAS write). When the queue is drained, clear `run` and post a short summary.
- **`run.pauseAfterCurrent`:** to pause after the current run, set `run.pauseAfterCurrent: true` with a `save-queue` CAS write (if the CAS conflicts because an item is already `launching`, reread and report which item was committed). While it is `true`, still record the finished item's result with a CAS write, but chain nothing (not even `independent: true` items), keep the frozen `run` block intact and wait for an explicit owner "resume".
- **Orphaned `launching` items** (a crash or gap between steps 1 and 3): rebuild the start call from the frozen `run` block and the item and reissue **Workflow runs** `start` with the identical workflow name, payload and idempotency key. T3 deduplicates by key: if the run already exists it returns that `runId` instead of starting a second run. Then `read` that `runId` and record it with its live state. This applies with or without a PR.

### `workflow.run_ended` for `run-epic`
- `merged` (YOLO): even with `qaPassed === false` after 3 QA rounds (0 blockers, `major`s filed as `followUpIssues`) this is expected, so keep chaining. Record `merged` + `mergeSha`, chain, and echo `followUpIssues` plus the next item's `slug`, `runId` and a 2–3 line `goal` summary.
- `ready-for-owner` / `needs-owner-review` (SAFE): post a summary card (PR link, head SHA, CI/QA state, follow-ups, plus `<!-- orchestrator:card pr=<N> sha=<40-char-sha> -->` on the PR). After the owner merges (`pr.watch_wake`), check **Workflow runs** so nothing is double-launched, record `merged`, and chain.
- Stopped or failed: see **Stopped runs** below.

### `workflow.run_ended` for `run-swarm` and `sync-upstream`
Inspect the run's live status **and** its returned `outcome` (**Workflow runs** `read`). A stopped, cancelled or failed run has no landing outcome: never treat it as landed or synced.
- **Exit silently** if the item already records this `runId` with `status: "landed"` and the run's `publishedSha`, or `status: "synced"` and the run's `publishedLabSha` (`null` for `already-up-to-date`), and the next item is already `launching` / `running` or the queue is done. This is the PR-free equivalent of the `merged` guard.
- `run-swarm` `landed`: For v2 require completed status, `qaPassed: true`, matching nonempty 40-character `qaSha`, `candidateSha` and `publishedSha`, empty `uncoveredCriteria`, `deferredWork` and `bouncedSlices`, and exactly one passing `criteriaResults` row per frozen ID with matching proof and nonempty action, observed result and evidence. On any mismatch or missing field record `blocked`, pause and report the gap. Never mark a wave `merged`. Otherwise record `landed`, `runId`, `qaSha`, `publishedSha`, `compareUrl` and `verifiedCriteria` (only the `{id, proof}` pairs from passing rows, never raw evidence); chain. Echo `compareUrl`, the landed slices, a brief summary of the delivered behavior from `criteriaResults`, every `testContractChanges` entry and `followUpIssues`.
- `run-swarm` `partial-land`: legacy v1 only. Record `partial-land`, `publishedSha`, `compareUrl` and `bouncedSlices`, then **pause** the queue. Echo the same fields plus each bounced slice and its `verdict`, and offer a **1-reply retry**: on "retry", set the item to `attempt + 1` with its `goal` narrowed to the bounced slices and launch it (the new idempotency key starts a clean run).
- `sync-upstream` `synced` or `already-up-to-date`: record `synced`, `upstreamSha`, `publishedLabSha`; chain. Echo `remergeDiffSummary`, and flag `mirrorUpdated: false` (only the mirror fast-forward failed; the lab is never rolled back).
- Stopped: see below.

### Stuck standalone threads (`t3_thread_force_stop`, T3 Code `0.1.16+`)

- **Routines never force-stop.** On `relay.stall`, check **Workflow runs** and `t3_thread_read`. Report the stalled `threadId`, active `runId` and live evidence to the owner once.
- If ordinary Stop (`t3_thread_interrupt`) fails and **the owner explicitly asks for a force stop**, reread the standalone thread. If the same run is still active, call `t3_thread_force_stop(threadId, runId)` from an external MCP client (include `environmentId` for a linked host). This can kill the agent process and release its session. T3 rejects a superseded run with `thread_not_interruptible`. Never retry with a newer ID.
- Never force-stop delegates or hidden steps of an active `run-epic`, `run-swarm` or `sync-upstream`. For authorized cancellation, use `task_cancel` for delegates or `t3 workflow cancel` for the whole workflow.

### Stopped runs (any workflow)
Record `blocked` with the exact stop reason (for example `baseline-red`, `trunk-moved`, `qa-blocker`, `capacity`, `blocked: quota` (AI provider limit), `blocked: vm-budget` (VM creates or minutes), `blocked: sync-conflict`, `policy`, `setup`), pause the queue unless the next authorized item is `independent: true`, and wake the owner. Name what is preserved (`trunk-moved` and `qa-blocker` keep the verified candidate on `t3-swarm/<wave>/<runId>/candidate`; a stopped run never touches trunk). A wave or sync retry bumps `attempt`. Retrying a stopped epic requeues it under a new slug (for example `<slug>-r2`) so it gets a fresh idempotency key, branch and PR (the key stays `<repo>:<bare-slug>`; epics have no `attempt`).

SWARM preflight stops before any VM exists, and its `setup:` / `policy:` / `capacity:` reason names the fix: relay it to the owner verbatim and never run the fix yourself.
- **Boat env branch:** the repo is missing from the Boat env, or the env clones another `baseBranch` than trunk. The fix is `boat env add-repo <env> <owner>/<repo> --branch <trunk>`. It changes the env for every repo and branch that uses it, so on a shared env suggest a dedicated one.
- **Ref namespace:** working refs live under `t3-swarm/<wave>/<runId>/...` and `t3-swarm/sync/<runId>/...`. A branch on origin named `t3-swarm` or `t3-swarm/<wave>`, or a `mirror-branch` under `t3-swarm/`, blocks the run until the owner renames it. A wave slug ending in `.` or `.lock`, containing `..`, or equal to `sync` is refused. If the owner's own clone cannot fetch `t3-swarm/...` because of a stale remote-tracking ref, suggest `git remote prune origin` or `git update-ref -d refs/remotes/origin/<old>` (never delete their branches for them).
- **Disk:** under 20 GB free on the Mac mini. The stop names the measured GB and a `du -sh ~/t3-refinery/... ~/.t3/worktrees/...` inspection command; the owner removes only what is confirmed finished.
- **`verify-location: local`:** `verify`, `affected-verify` and any `baseTestCmd` run in a fresh detached worktree with no `node_modules/` and no `prepare:`, so a `baseline-red` with "command not found" or missing modules usually means the command is not self-contained (for example, prefix `npm ci --prefer-offline --no-audit --silent && `).
