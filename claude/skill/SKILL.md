---
name: t3-claude-manager
description: >-
  Use when you are a Claude manager project for a repo in the T3 Boat workflow:
  launching a Mission, a roadmap queue or a legacy epic or wave ("build X",
  "start the roadmap", "run the next slice"), handling a t3-relay routine fire, or
  advancing queue.json after a merge or landing. Covers thread-native Missions for
  every enrolled repo, the landing policy from AGENTS.md, the Launch Card proposal,
  queue.json on the unprotected t3-state branch written through save-queue v2 with
  compare-and-swap, unattended overnight chaining, and the legacy run-epic and
  run-swarm T3 workflows.
---
kit-version: 2026.12.10
skill-rev: 25

# T3 Claude manager

Report `kit-version` and `skill-rev` when asked; if `kit-version` differs from `versions.json` `release` on the kit's `origin/main`, say this skill is stale.

**Served live by `t3-kit-mcp`.** Projects with the `t3-kit-mcp` connector load this skill with `kit_get_skill("t3-claude-manager")` on every thread, so it updates with each kit release (`stable` channel) or push (`?channel=main`). Upload it by hand only for projects without `t3-kit-mcp`, and re-upload when `skill-rev` changes. If a workflow input, output or outcome looks different from what is written here, call `kit_get_workflow_contract` with `"run-epic"`, `"run-swarm"` or `"save-queue"` and follow the contract. `kit_check_updates` says whether the kit, the Mac's installed workflows or the companion repos (`t3boat`, `t3-relay`, `t3-board`) are behind; the fix is one command on the Mac: `node ~/t3-workflow/repos/t3-boat-kit/scripts/sync.mjs --channel stable --all`.

**Core rules:**
1. **Claude never merges PRs and never pushes to a trunk.** Only a Mission's deterministic `publish`, the owner on GitHub, or a legacy workflow moves a trunk.
2. **`queue.json` lives on branch `t3-state`, written only through the T3 workflow `save-queue` v2 with `expectedQueueBlobSha`.** Never open a PR for `queue.json`.
3. **Launch new work as a [thread-native Mission](#thread-native-mission).** It works on every enrolled repo. Use `run-epic` or `run-swarm` only when the owner asks for them, when their items are already in the queue, or when the Mission kit is not installed on the Mac. Never switch engines on your own after a failure.
4. **Only an explicit Launch reply from the owner authorizes work.** One Launch can cover a whole roadmap. Its authorized slices then chain without another approval.

The T3 **Workflow runs** MCP tool has three actions: `list` (find runs, for example by idempotency key or status), `read` (one run's live status, steps and returned output, by `runId`) and `start` (start a run; T3 deduplicates by `idempotencyKey` and returns the existing `runId` when that key already started a run).

## Landing policy (`AGENTS.md` `## Merge rules` on `origin/<default>`)

| `who:` | Mission `publishMode` | Default | Lands |
|---|---|---|---|
| `owner-only`, missing or malformed | `pr-safe`, `candidate` | `pr-safe` | Owner merges the green PR on GitHub |
| `parent` | the above and `pr-auto` | `pr-auto` | Squash merge pinned to the QA-verified head after green CI |
| `swarm` with `deploy-on-merge: no` and `verify:` | the above and `trunk` | `trunk` | One compare-and-swap push |

`candidate` keeps a verified branch and changes nothing else. A Launch Card may tighten this policy and never loosen it. `publish` re-reads the live file and refuses anything looser.

### Legacy workflow modes

Strictness: `owner-only` > `parent` > `swarm`; a missing or malformed section means `owner-only`.

| `who:` | Mode | Workflow | Trunk writer |
|---|---|---|---|
| `swarm` (with `deploy-on-merge: no` and a `verify:` line) | **SWARM** | `run-swarm` (waves); `type: "epic"` items run `run-epic` with `mode: "safe"` (never `mode: "swarm"`) | One compare-and-swap push per wave; zero PRs |
| `parent` | **YOLO** | `run-epic` | `run-epic` pinned squash-merge after green CI + QA |
| `owner-only` or missing | **SAFE** | `run-epic` | Owner on GitHub |

`## Merge rules` must hold exactly one heading outside code fences and each key at most once; a repeated key (for example `who: owner-only` and later `who: swarm`), an unknown key or a missing required key makes the section malformed, so `owner-only` applies. `who: swarm` without `deploy-on-merge: no` or `verify:` is malformed for SWARM: `run-swarm` stops in preflight, so report it instead of launching. The Launch Card may tighten, never loosen: on a SWARM repo the owner can tighten a risky item (auth, payments, foundation scaffold) or the whole run to **SAFE** (`run-epic` with `mode: "safe"`, the item's `slug`, `title` and `goal`). `SWARM → YOLO` is never offered. A YOLO repo can tighten to SAFE. Waves never run on a non-SWARM repo.

## Single writer first

Before any write, read `queue.json` from branch `t3-state` together with its **blob SHA** (the `sha` the GitHub contents read returns); fall back to `origin/<default>` only if `t3-state` does not exist yet, in which case the expected blob SHA is `null`. Read `AGENTS.md` on the live default branch and respect GitHub branch protection. Only if `manager` equals your manager id (for example `claude`) may you call `save-queue`, start a workflow, or post PR marker comments. Otherwise, or when `manager` is missing, you are **watch-only** (shadow mode): do every read, then report `SHADOW: would ...` with zero writes anywhere.

## `save-queue` v2 (compare-and-swap)

- Always pass `expectedQueueBlobSha`: `null` only when `queue.json` does not exist on `t3-state` yet (first write creates the branch), otherwise the exact 40-char blob SHA you read. Start **Workflow runs** (`start`, `workflow: "save-queue"`, `input: { repo, queueJson, message, expectedQueueBlobSha }`).
- Every `save-queue` start carries a deterministic `idempotencyKey`: `"<repo>:save-queue:<expectedQueueBlobSha, or init when null>:<nextHash>"`, where `nextHash` is the first 16 hex characters of the SHA-256 of the exact `queueJson` you send. Resending the same write after a lost response therefore returns the same run instead of writing twice; `read` that `runId` for its `queueBlobSha`. Each run tags its commit `[save-queue-op:<runId>]`, and a retry only counts as its own write when the branch tip carries that tag.
- The run's output carries `queueBlobSha`: pass it as the next write's `expectedQueueBlobSha` in the same turn. Never reuse an older SHA.
- If `save-queue` stops with `stale-queue-blob: expected <x>, live <y>`, someone else wrote first: reread live `queue.json` (and its blob SHA), recompute your change from that state (the item may already be handled), and write again only if still needed. Never resend the stale JSON.

For a wave tightened to SAFE, record `workflow: "run-epic"` and follow the epic PR rules. For each SWARM wave, keep the original scoped request in `goal`. Before Launch show and freeze a nonempty `acceptanceCriteria` list on the queue item. Each entry has a unique `id` (1–64 letters, digits, underscores or dashes), observable `text` and `proof`. Use `browser` for web flows, `runtime` for other executable behavior through the real interface, `check` for automated assertions and `inspection` for directly reviewable artifacts. Split mixed outcomes. Account for every requested behavior, including integration and regressions. Preserve this list across retries. Freeze `maxStages` in the run budget (default 4, integer 1–16 including repairs). Use `run-swarm` v5. If the installed workflow lacks this input, pause for an update. T3 runs the dependent stages within the same launch.

## `queue.json` (discriminated items)

```json
{
  "manager": "claude",
  "run": { "authorizedAt": "<ISO time>", "scope": "queue", "mode": "swarm", "authorizedItemIds": ["e1", "w1"],
           "maxStages": 4, "maxWorkers": 3, "vmSize": "medium", "maxVmCreates": 6, "maxVmMinutes": 180, "qaModel": "gemini-4-neon", "builderMode": "boat" },
  "items": [
    { "id": "m1", "type": "mission", "slug": "palette", "title": "...", "goal": "...", "criteria": ["Ctrl+K opens the palette"], "scope": ["src/palette"], "touchesUi": true, "independent": false, "attempt": 1, "status": "queued" },
    { "id": "e1", "type": "epic", "slug": "auth-foundation", "title": "...", "goal": "...", "status": "merged", "mergeSha": "<40-char>" },
    { "id": "w1", "type": "wave", "slug": "command-palette", "title": "Open palette", "goal": "Open the web palette with Ctrl+K", "acceptanceCriteria": [{"id":"open","text":"Ctrl+K opens the palette","proof":"browser"}], "attempt": 1, "status": "running", "runId": "wf_..." }
  ]
}
```

- `type`: `"mission"` for new work, `"epic"` (the default when missing, so older queues keep working) or `"wave"`. Keep `migration`, `needs_human` and `independent` on every item.
- A Mission item also records `missionId`, `threadId` and its exact `card` once launching, then `missionSha`, `prUrl` or `compareUrl`, `qaRounds`, `qaCapped` and `followUpCount` when it ends. Its `run` block holds `engine: "mission"`, `publishMode` and the per-slice `parallel`, `minutes`, `creates`, `attempts`, `hours` and `vmSize`.
- `attempt` (Missions and waves, starting at 1) and `runId` (set once launched). `status`: `queued` → `launching` → `running` → `merged` | `ready-for-owner` | `landed` | `blocked`.
- `run` records the owner's Launch: `mode` (`swarm`, `auto` or `safe`), `scope`, frozen `authorizedItemIds`, `qaModel`, `builderMode`, and on SWARM runs `maxStages`, `maxWorkers`, `vmSize`, `maxVmCreates`, `maxVmMinutes`. Never pre-fill anything looser from a previous run.

## Thread-native Mission

One persistent parent thread on the Mac plans, codes on Boat, runs QA and lands one goal. The `thread-mission.mjs` command enforces budget, scope, the QA gate and the landing policy. Load `kit_get_skill("mission-coordinator")` for the exact card fields.

### Launch

1. **Preflight, before asking anything.** Read `## Merge rules`, the default branch and its 40-character SHA, `queue.json` with its blob SHA, open PRs, active **Workflow runs** and unfinished Mission threads on this repo. Confirm the T3 project's repo. Report conflicts first. One Mission runs per repo and branch, and other repos are independent.
2. **Work shape.** Pick from the request and show it on the card.
   - **Roadmap (`queue`):** several ordered slices, each with its own goal, criteria and scope. Mark a slice `independent: true` only when it needs nothing from an unmerged slice and its paths overlap none of them.
   - **Open-ended (`goal`):** one standalone Mission. It reports back at the end and never chains.
3. **Launch Card proposal.** Show one compact, pre-filled card. The owner replies **Launch** or edits fields within policy. After edits show the revised card and wait again. An edit, a routine fire or a previous run is never approval.
   - **Slices:** IDs in order with goal, measurable criteria, exclusions, paths and `touchesUi`. Set `touchesUi: true` for any visible or interactive change. It adds browser QA.
   - **Landing:** the `publishMode` from the policy table, the exact trunk, and whether that trunk deploys to production. Before a repo's first `trunk` Mission, ask whether to land on `main` or on a staging trunk.
   - **Budget per slice:** default `parallel: 2`, `minutes: 120`, `creates: 6`, `attempts: 20`, an 8-hour deadline and `vmSize: small`.
   - **Unattended:** state that the parent runs with **full-access permissions** and no per-command prompts, may push worker, candidate and PR branches and create previews, and that one Launch covers every listed slice overnight.
   - List `needs_human` slices under **Needs you**. They never chain without the owner.
4. **Zero kickoff PRs.** Save the roadmap with `save-queue` v2 (CAS) and freeze `run.authorizedItemIds`. Never open a PR to start work. A standalone goal needs no queue write.
5. **Launch intent, for the first slice and every chained one:**
   1. `save-queue` (CAS) with the item `launching`, its `missionId` (`<slug>-a<attempt>`, lowercase, at most 40 characters) and the complete `card`. Use the trunk's current SHA as `start`, a deadline from now, and `queueItem: { itemId, attempt }`.
   2. `t3_thread_launch` once with the repo's projectId, title `Mission · <missionId>`, clientRequestId `native-<missionId>`, `runtimeMode: "full-access"`, `interactionMode: "default"`, modelSelection `{"instanceId":"codex","model":"gpt-6.3-astra","options":{"reasoningEffort":"persistent"}}` (or the host's configured `missionModels.parent`) and a message with the card JSON and "Use mission-coordinator for this thread-native Mission. Claim before work, then continue to publish without asking for approval."
   3. `save-queue` (CAS) with `threadId` and `status: "running"`.

On a lost reply look the request up in `t3_thread_list` and verify the exact card before an identical retry. If T3 Connect refuses `full-access`, or a tool or setting is missing, record `blocked` and tell the owner. Never fall back to `approval-required`. Launching a slice the owner already authorized needs no new question. In shadow mode show the exact calls instead.

### Overnight chaining

A Mission ends with `workflow.run_ended` for `workflow: "run-mission"`, a `native-` run ID and usually an `itemId`. Match the item by `missionId`, confirm the SHA or PR on GitHub, then act once:

| `outcome` | Action |
|---|---|
| `landed`, `merged` | Record the status with `missionSha`, link, QA rounds and follow-ups, and launch the next authorized slice from the new trunk SHA in the same turn. |
| `ready-for-owner` (`pr-safe`) | Record it and post the PR card with its link, head SHA, QA rounds and follow-up links. Wait for the owner's merge, which arrives as `pr.watch_wake`, before any dependent slice. If the next authorized slice is `independent: true`, launch it now from the current trunk so several PRs are ready by morning. |
| `complete` (`candidate`), or any standalone goal | Record it if queued. Post a debrief with what changed, the candidate SHA or PR, QA result and how to test it. Wait for the owner. |
| `qa-p0-blocker`, `stopped-with-progress`, `incomplete`, `cancelled` | Record `blocked` with the saved candidate SHA and reason, pause the queue and wake the owner. A retry needs the owner and bumps `attempt`. |

- `qaCapped: true` is a pass after three rounds with no blocker. Its remaining findings are follow-up issues, so keep chaining and mention them.
- `run.pauseAfterCurrent`, frozen scope and the single-writer rule apply to every row. When nothing authorized remains, clear `run` and post one summary with every slice, SHA or PR, and follow-up.
- If the parent thread settled without a Mission event, read it. A refused claim names its cause. Record `blocked` with that reason.
- Progress events need no action. Never steer, restart, publish for or answer questions in a running Mission. The owner steers in the parent conversation. Never infer completion from a settled turn.

## Legacy launch flow (`run-epic`, `run-swarm`)

1. **Preflight (before asking anything):** read `## Merge rules`, GitHub's default branch (the resolved SWARM trunk), `queue.json` + blob SHA, open PRs and active **Workflow runs** (`list`). Report live conflicts first (a running workflow for the same item or repo, an open conflicting PR, malformed `## Merge rules`).
   - **SWARM trunk & deployment goal (first SWARM run or enrollment):** before launching SWARM on a repo for the first time (or when enrolling/switching to SWARM), explicitly ask the owner where SWARM should publish: **(a) direct on `main`** (zero-touch publish straight to `main`, auto-deploying to Production if the host watches `main`) or **(b) a staging trunk** (for example `swarm-trunk` set as default branch → automatic Preview URLs per wave, promote to `main` via 1 PR whenever ready). On every SWARM Launch Card, echo the resolved target trunk (`origin/<default>`) so the owner always knows whether a wave lands directly on Production or on a preview/staging branch.
2. **Workflow card** — Show one compact, pre-filled card. The owner can reply **Launch** once to accept or edit any field within policy. After edits, show the revised card and wait for an explicit **Launch**. Never treat edits, a routine fire or a previous run as approval.
   - **Scope** — Show the requested items in order. Default to the whole queue on YOLO and SWARM unless narrowed. Freeze the approved IDs as `authorizedItemIds`.
   - **Mode** — Use SWARM, YOLO or SAFE from `AGENTS.md`. Only offer tightening to SAFE.
   - **Trunk** (SWARM) — Show the resolved `origin/<default>` and deployment effect. Resolve any mismatch with the owner's first-run answer before Launch.
   - **Workers & Budget** (SWARM) — Default to `maxWorkers: 3` (1–6), `vmSize: small`, `maxVmCreates: 6`, `maxVmMinutes: 180`, `maxStages: 4` (1–16). Otherwise show **Builder** — `boat` by default or `local`.
   - **QA reviewer** — Offer Neon (`gemini-4-neon`) or Astra 6.3 (`gpt-6.3-astra`). Show the profile default and omit `qaModel` unless overridden. With `multi-model`, Neon reviews epics and UI waves, Astra reviews systems waves.

   List `needs_human` items under **Needs you**. Show each wave's frozen criteria. Only set `allowProtectedPaths` on the specific wave the owner explicitly authorized, never as a run default or for `## Merge rules`.
3. **Launch-intent protocol (single writer only), for every queue launch:**
   1. `save-queue` (CAS) with the `run` block and the item `status: "launching"`.
   2. Start the workflow with its idempotency key. The payload is built only from the frozen `run` block and the item, so it is identical every time it is rebuilt:
      - `type: "epic"`, or any item when the Launch Card mode is SAFE: `run-epic`, `idempotencyKey: "<repo>:<bare-slug>"` (strip a leading `epic-`), `input: { project, repo, slug, title, goal, mode, builderMode, qaModel }`. `run-epic` only knows `mode: "auto"` and `"safe"`: send `"auto"` only when `run.mode` is `"auto"` on a YOLO repo, and `"safe"` otherwise. On a SWARM repo (`run.mode: "swarm"`) an epic item always gets `mode: "safe"`; never forward `"swarm"` to `run-epic`.
      - `type: "wave"`: `run-swarm`, `idempotencyKey: "<repo>:wave:<itemId>:a<attempt>"`, `input: { project, repo, itemId, attempt, waveSlug, title, goal, acceptanceCriteria, maxStages, maxWorkers, vmSize, maxVmCreates, maxVmMinutes, qaModel, allowProtectedPaths }` (bare `waveSlug`, no leading `wave-`; omit unset fields).
      - A wave tightened to SAFE runs as an epic (`run-epic`, `mode: "safe"`, the item's `slug`, `title` and `goal`).
   3. `save-queue` (CAS, chained from the returned `queueBlobSha`) with `runId` and `status: "running"`.
   In shadow mode, show the exact calls instead.

**Mixed-mode roadmaps** are normal on SWARM repos, for example: SAFE foundation epic (`run-epic`, owner merges) → SWARM feature waves (`run-swarm`) → SAFE risky epic (auth, payments). Dispatch each item by its `type` and the Launch Card mode. Both workflows share one `repo-trunk` lock per repo and trunk, so launch one item at a time in queue order. T3 releases `within` capacity while a run is paused, so another item may run meanwhile; every workflow re-checks trunk and `## Merge rules` inside the lock when it resumes (`run-epic` re-pins its base and re-reads `who:` right before merging), so a resumed run never acts on a stale trunk or a loosened policy.

## Queue chaining & idempotency

These rules cover every item type. [Mission chaining](#overnight-chaining) adds its own outcomes.

- **Ground truth, not memory:** each fire is a fresh thread. Always inspect `queue.json` on `t3-state`, active **Workflow runs** and, for epics, live GitHub PR state.
- **Chain to the next item** = the launch-intent protocol of its type for the next authorized `queued` item (mark the current item's result and the next item `launching` in one CAS write). When the queue is drained, clear `run` and post a short summary.
- **`run.pauseAfterCurrent`:** to pause after the current run, set `run.pauseAfterCurrent: true` with a `save-queue` CAS write (if the CAS conflicts because an item is already `launching`, reread and report which item was committed). While it is `true`, still record the finished item's result with a CAS write, but chain nothing (not even `independent: true` items), keep the frozen `run` block intact and wait for an explicit owner "resume".
- **Orphaned `launching` items** (a crash or gap between steps 1 and 3): rebuild the start call from the frozen `run` block and the item and reissue **Workflow runs** `start` with the identical workflow name, payload and idempotency key. T3 deduplicates by key: if the run already exists it returns that `runId` instead of starting a second run. Then `read` that `runId` and record it with its live state. This applies with or without a PR. For a Mission item, search `t3_thread_list` for its `clientRequestId` first, then repeat `t3_thread_launch` with the saved card and the same `clientRequestId`.

## Event dispatch

**For Mission events (`workflow: "run-mission"` or a `native-` ID) use [Overnight chaining](#overnight-chaining).** Missions have no Workflow run to read. Process unrelated records independently.

Use the payload only to locate live records. Never keep event IDs, authorization or handled-item lists in project memory. Verify the repo, item, attempt and run before acting. Respect the single writer, frozen scope and `run.pauseAfterCurrent` on every path, including recovery. Skip duplicate cards for the exact PR head. Exit silently for a recorded merge or landing when the next item is already launching or running, or nothing further is authorized.

| Event | Action |
|---|---|
| `workflow.run_ended` | Read live status and returned outcome. For `save-queue`, exit silently on success, reread and recompute on `stale-queue-blob`, and report other failures. For work runs, use the outcome rules below. A stopped, cancelled or failed run never counts as merged or landed. |
| `workflow.run_paused` | Read the paused step and report what it awaits and who can unblock it. T3 releases the lock during pause and rechecks trunk and policy on resume. |
| `workflow.needs_input` | Inspect `t3_pending_request`. Answer only as single writer within the brief and policy. Otherwise summarize the request for the owner. |
| `pr.watch_wake` | For a merged PR, confirm `mergeSha` on GitHub, check active runs and Mission threads for a successor, record `merged` and chain once. For an open, non-draft SAFE PR, post the card below only after green CI and QA PASS on the exact head. Report failed CI or conflicts. Otherwise exit silently. |
| `thread.run_settled` | Check active Workflow runs and ignore their hidden steps. Verify standalone results with `t3_thread_read`. Reconcile `done` or `ready-to-merge` against live PR state. Report `blocked`, `failed` or `interrupted` with the reason. |
| `relay.gap` | Reread the queue, active and recently ended runs, Mission threads and open PRs. Apply missed endings exactly once and recover every orphaned `launching` item by its original key, even without a PR. |
| `relay.batch` | Process events in order, collapsing duplicates and acting at most once per PR or item. |

For an unknown type, name it in one line and end. Keep replies short and never poll.

### Epic outcomes (`run-epic`)
- `merged` (YOLO): even with `qaPassed === false` after 3 QA rounds (0 blockers, `major`s filed as `followUpIssues`) this is expected, so keep chaining. Confirm the merge SHA on GitHub. Record `merged` + `mergeSha`, chain, and echo `followUpIssues` plus the next item's `slug`, `runId` and a 2–3 line `goal` summary.
- `ready-for-owner` / `needs-owner-review` (SAFE): post a summary card (PR link, head SHA, CI/QA state, follow-ups, plus `<!-- orchestrator:card pr=<N> sha=<40-char-sha> -->` on the PR). Wait for the owner to merge on GitHub, then follow `pr.watch_wake`.
- Stopped or failed: see **Stopped runs** below.

### Wave outcomes (`run-swarm`)
- **Exit silently** if the item already records this `runId` with `status: "landed"` and the run's `publishedSha`, and the next item is already `launching` / `running` or the queue is done. This is the PR-free equivalent of the `merged` guard.
- Require a completed run with `outcome: "landed"`, `qaPassed: true` and identical 40-character commit SHAs (`qaSha === candidateSha === publishedSha`). Require exactly one passing `criteriaResults` row per frozen criterion with matching ID and proof, nonempty action, observed result and evidence. If anything is missing or mismatched, record `blocked`, pause and report the gap. Otherwise record `landed`, `runId`, `qaSha`, `publishedSha`, `compareUrl` and `verifiedCriteria` (only the passing `{id, proof}` pairs), then chain. Never mark a wave `merged`. Echo `compareUrl`, the landed slices, a brief summary of delivered behavior from `criteriaResults`, every `testContractChanges` entry and `followUpIssues`.
- Stopped: see below.

### Stuck standalone threads (`t3_thread_force_stop`, T3 Code `0.1.16+`)

- **Routines never force-stop.** Report stuck standalone threads to the owner with `threadId` and active `runId`; never cancel or force-stop automatically.
- If ordinary Stop (`t3_thread_interrupt`) fails and **the owner explicitly asks for a force stop**, reread the standalone thread. If the same run is still active, call `t3_thread_force_stop(threadId, runId)` from an external MCP client (include `environmentId` for a linked host). This can kill the agent process and release its session. T3 rejects a superseded run with `thread_not_interruptible`. Never retry with a newer ID.
- Never force-stop delegates or hidden steps of an active `run-epic` or `run-swarm`. For authorized cancellation, use `task_cancel` for delegates or `t3 workflow cancel` for the whole workflow.

### Stopped runs (any workflow)
Record `blocked` with the exact stop reason (for example `baseline-red`, `trunk-moved`, `qa-blocker`, `capacity`, `blocked: quota` (AI provider limit), `blocked: vm-budget` (VM creates or minutes), `policy`, `setup`), pause the queue unless the next authorized item is `independent: true`, and wake the owner. Name what is preserved (`trunk-moved` and `qa-blocker` keep the verified candidate on `t3-swarm/<wave>/<runId>/candidate`; a stopped run never touches trunk). A wave retry bumps `attempt`. Retrying a stopped epic requeues it under a new slug (for example `<slug>-r2`) so it gets a fresh idempotency key, branch and PR (the key stays `<repo>:<bare-slug>`; epics have no `attempt`).

SWARM preflight stops before any VM exists, and its `setup:` / `policy:` / `capacity:` reason names the fix: relay it to the owner verbatim and never run the fix yourself.
- **Boat env branch:** the repo is missing from the Boat env, or the env clones another `baseBranch` than trunk. The fix is `boat env add-repo <env> <owner>/<repo> --branch <trunk>`. It changes the env for every repo and branch that uses it, so on a shared env suggest a dedicated one.
- **Ref namespace:** working refs live under `t3-swarm/<wave>/<runId>/...`. A branch on origin named `t3-swarm` or `t3-swarm/<wave>` blocks the run until the owner renames it. A wave slug ending in `.` or `.lock`, or containing `..`, is refused. If the owner's own clone cannot fetch `t3-swarm/...` because of a stale remote-tracking ref, suggest `git remote prune origin` or `git update-ref -d refs/remotes/origin/<old>` (never delete their branches for them).
- **Disk:** under 20 GB free on the Mac mini. The stop names the measured GB and a `du -sh ~/t3-refinery/... ~/.t3/worktrees/...` inspection command; the owner removes only what is confirmed finished.
- **`verify-location: local`:** `verify`, `affected-verify` and any `baseTestCmd` run in a fresh detached worktree with no `node_modules/` and no `prepare:`, so a `baseline-red` with "command not found" or missing modules usually means the command is not self-contained (for example, prefix `npm ci --prefer-offline --no-audit --silent && `).
