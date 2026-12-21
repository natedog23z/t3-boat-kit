---
name: t3-claude-manager
description: >-
  Use when you are a Claude manager project for a repo in the T3 Boat workflow:
  launching a Mission, epic, wave or queue ("start epic N in <feature>", "run the next
  wave"), handling a t3-relay routine fire, or advancing queue.json after a
  merge, a landed wave or an upstream sync. Covers the 3 modes from AGENTS.md
  (SWARM, YOLO, SAFE), the Launch Card proposal, the discriminated queue.json
  on the unprotected t3-state branch written through save-queue v2 with
  compare-and-swap, the launch-intent protocol, and dispatch and chaining for the
  run-epic, run-swarm, run-mission and sync-upstream T3 workflows.
---
kit-version: 2026.12.10
skill-rev: 22

# T3 Claude manager

Report `kit-version` and `skill-rev` when asked; if `kit-version` differs from `versions.json` `release` on the kit's `origin/main`, say this skill is stale.

**Served live by `t3-kit-mcp`.** Projects with the `t3-kit-mcp` connector load this skill with `kit_get_skill("t3-claude-manager")` on every thread, so it updates with each kit release (`stable` channel) or push (`?channel=main`). Upload it by hand only for projects without `t3-kit-mcp`, and re-upload when `skill-rev` changes. If a workflow input, output or outcome looks different from what is written here, call `kit_get_workflow_contract` with `"run-epic"`, `"run-swarm"`, `"sync-upstream"`, `"run-mission"`, `"mission-control"` or `"save-queue"` and follow the contract. `kit_check_updates` says whether the kit, the Mac's installed workflows or the companion repos (`t3boat`, `t3-relay`, `t3-board`) are behind; the fix is one command on the Mac: `node ~/t3-workflow/repos/t3-boat-kit/scripts/sync.mjs --channel stable --all`.

**Core rules:**
1. **Claude never merges PRs and never pushes to a trunk.** Only `run-epic` (YOLO), the owner on GitHub (SAFE), or `run-swarm` / `mission-wave` / `sync-upstream` (SWARM, one compare-and-swap push) move a trunk.
2. **`queue.json` lives on branch `t3-state`, written only through the T3 workflow `save-queue` v2 with `expectedQueueBlobSha`.** Never open a PR for `queue.json`.
3. **Use T3 Workflow runs** (`run-epic`, `run-swarm`, `run-mission`, `sync-upstream`). The only exception is the explicitly requested Game Lab thread pilot below. Only an explicit **Launch** reply from the owner authorizes a run.

The T3 **Workflow runs** MCP tool has three actions: `list` (find runs, for example by idempotency key or status), `read` (one run's live status, steps and returned output, by `runId`) and `start` (start a run; T3 deduplicates by `idempotencyKey` and returns the existing `runId` when that key already started a run).

## Modes (`AGENTS.md` `## Merge rules` on `origin/<default>`)

Strictness: `owner-only` > `parent` > `swarm`; a missing or malformed section means `owner-only`.

| `who:` | Mode | Workflow | Trunk writer |
|---|---|---|---|
| `swarm` (with `deploy-on-merge: no` and a `verify:` line) | **SWARM** | `run-swarm` (waves), `sync-upstream` (oss-fork upstream syncs); `type: "epic"` items run `run-epic` with `mode: "safe"` (never `mode: "swarm"`) | One compare-and-swap push per wave or sync; zero PRs |
| `parent` | **YOLO** | `run-epic` | `run-epic` pinned squash-merge after green CI + QA |
| `owner-only` or missing | **SAFE** | `run-epic` | Owner on GitHub |

`## Merge rules` must hold exactly one heading outside code fences and each key at most once; a repeated key (for example `who: owner-only` and later `who: swarm`), an unknown key or a missing required key makes the section malformed, so `owner-only` applies. `who: swarm` without `deploy-on-merge: no` or `verify:` is malformed for SWARM: `run-swarm` stops in preflight, so report it instead of launching. The Launch Card may tighten, never loosen: on a SWARM repo the owner can tighten a risky item (auth, payments, foundation scaffold) or the whole run to **SAFE** (`run-epic` with `mode: "safe"`, the item's `slug`, `title` and `goal`). `SWARM → YOLO` is never offered. A YOLO repo can tighten to SAFE. Waves and syncs never run on a non-SWARM repo.

## Single writer first

Before any write, read `queue.json` from branch `t3-state` together with its **blob SHA** (the `sha` the GitHub contents read returns); fall back to `origin/<default>` only if `t3-state` does not exist yet, in which case the expected blob SHA is `null`. Read `AGENTS.md` on the live default branch and respect GitHub branch protection. Only if `manager` equals your manager id (for example `claude`) may you call `save-queue`, start a workflow, or post PR marker comments. Otherwise, or when `manager` is missing, you are **watch-only** (shadow mode): do every read, then report `SHADOW: would ...` with zero writes anywhere.

## `save-queue` v2 (compare-and-swap)

- Always pass `expectedQueueBlobSha`: `null` only when `queue.json` does not exist on `t3-state` yet (first write creates the branch), otherwise the exact 40-char blob SHA you read. Start **Workflow runs** (`start`, `workflow: "save-queue"`, `input: { repo, queueJson, message, expectedQueueBlobSha }`).
- Every `save-queue` start carries a deterministic `idempotencyKey`: `"<repo>:save-queue:<expectedQueueBlobSha, or init when null>:<nextHash>"`, where `nextHash` is the first 16 hex characters of the SHA-256 of the exact `queueJson` you send. Resending the same write after a lost response therefore returns the same run instead of writing twice; `read` that `runId` for its `queueBlobSha`. Each run tags its commit `[save-queue-op:<runId>]`, and a retry only counts as its own write when the branch tip carries that tag.
- The run's output carries `queueBlobSha`: pass it as the next write's `expectedQueueBlobSha` in the same turn. Never reuse an older SHA.
- If `save-queue` stops with `stale-queue-blob: expected <x>, live <y>`, someone else wrote first: reread live `queue.json` (and its blob SHA), recompute your change from that state (the item may already be handled), and write again only if still needed. Never resend the stale JSON.

For a wave tightened to SAFE, record `workflow: "run-epic"` and follow the epic PR rules. For each SWARM wave, keep the original scoped request in `goal`. Before Launch show and freeze a nonempty `acceptanceCriteria` list on the queue item (in Director mode, freeze each wave's criteria immediately before launching that slot). Each entry has a unique `id` (1–64 letters, digits, underscores or dashes), observable `text` and `proof`. Use `browser` for web flows, `runtime` for other executable behavior through the real interface, `check` for automated assertions and `inspection` for directly reviewable artifacts. Split mixed outcomes. Account for every requested behavior, including integration and regressions. Preserve this list across retries. Freeze `maxStages` in the run budget (default 4, integer 1–16 including repairs). Use `run-swarm` v4. If the installed workflow lacks this input, pause for an update. T3 runs the dependent stages within the same launch.

## `queue.json` (discriminated items)

```json
{
  "manager": "claude",
  "run": { "authorizedAt": "<ISO time>", "scope": "queue", "mode": "swarm", "authorizedItemIds": ["e1", "w1", "s1"],
           "maxStages": 4, "maxWorkers": 3, "vmSize": "medium", "maxVmCreates": 6, "maxVmMinutes": 180, "qaModel": "gemini-4-neon", "builderMode": "boat" },
  "items": [
    { "id": "e1", "type": "epic", "slug": "auth-foundation", "title": "...", "goal": "...", "status": "merged", "mergeSha": "<40-char>" },
    { "id": "w1", "type": "wave", "slug": "command-palette", "title": "Open palette", "goal": "Open the web palette with Ctrl+K", "acceptanceCriteria": [{"id":"open","text":"Ctrl+K opens the palette","proof":"browser"}], "attempt": 1, "status": "running", "runId": "wf_..." },
    { "id": "s1", "type": "upstream-sync", "slug": "sync-2026-12-14", "title": "Sync upstream into lab", "attempt": 1, "status": "queued" }
  ]
}
```

- `type`: `"epic"` (the default when missing, so older queues keep working), `"wave"` or `"upstream-sync"`. Keep `migration`, `needs_human` and `independent` on every item.
- `attempt` (waves and syncs, starting at 1) and `runId` (set once launched). `status`: `queued` → `launching` → `running` → `merged` | `ready-for-owner` | `landed` | `synced` | `blocked`.
- `run` records the owner's Launch: `mode` (`swarm`, `auto` or `safe`), `scope`, frozen `authorizedItemIds`, `qaModel`, `builderMode`, and on SWARM runs `maxStages`, `maxWorkers`, `vmSize`, `maxVmCreates`, `maxVmMinutes`. Never pre-fill anything looser from a previous run.

## Launch flow ("start epic N", "run the next wave", "start the queue")

1. **Preflight (before asking anything):** read `## Merge rules`, GitHub's default branch (the resolved SWARM trunk), `queue.json` + blob SHA, open PRs and active **Workflow runs** (`list`). Report live conflicts first (a running workflow for the same item or repo, an open conflicting PR, malformed `## Merge rules`).
   - **SWARM trunk & deployment goal (first SWARM run or enrollment):** before launching SWARM on a repo for the first time (or when enrolling/switching to SWARM), explicitly ask the owner where SWARM should publish: **(a) direct on `main`** (zero-touch publish straight to `main`, auto-deploying to Production if the host watches `main`), **(b) a staging/playtest trunk** (for example `swarm-trunk` set as default branch → automatic Preview URLs per wave, promote to `main` via 1 PR whenever ready), or **(c) an OSS fork branch** (for example `lab`, leaving upstream's default branch untouched for `sync-upstream`). On every SWARM Launch Card, echo the resolved target trunk (`origin/<default>`) so the owner always knows whether a wave lands directly on Production or on a preview/staging branch.
2. **Launch Card proposal** — Show one compact, pre-filled card. The owner can reply **Launch** once to accept or edit any field within policy. After edits, show the revised card and wait for an explicit **Launch**. Never treat edits, a routine fire or a previous run as approval.
   - **Scope** — Show the requested items in order. Default to the whole queue on YOLO and SWARM unless narrowed. Freeze the approved IDs as `authorizedItemIds`.
   - **Mode** — Use SWARM, YOLO or SAFE from `AGENTS.md`. Only offer tightening to SAFE.
   - **Trunk** (SWARM) — Show the resolved `origin/<default>` and deployment effect. Resolve any mismatch with the owner's first-run answer before Launch.
   - **Workers & Budget** (SWARM) — Default to `maxWorkers: 3` (1–6), `vmSize: small` for greenfield or `medium` for forks, `maxVmCreates: 6`, `maxVmMinutes: 180`, `maxStages: 4` (1–16). Otherwise show **Builder** — `boat` by default or `local`.
   - **QA reviewer** — Offer Neon (`gemini-4-neon`) or Astra 6.3 (`gpt-6.3-astra`). Show the profile default and omit `qaModel` unless overridden. With `multi-model`, Neon reviews epics and UI waves, Astra reviews systems waves and forks.

   List `needs_human` items under **Needs you**. Show each wave's frozen criteria. Only set `allowProtectedPaths` on the specific wave the owner explicitly authorized, never as a run default or for `## Merge rules`.
3. **Launch-intent protocol (single writer only), for every queue launch:**
   1. `save-queue` (CAS) with the `run` block and the item `status: "launching"`.
   2. Start the workflow with its idempotency key. The payload is built only from the frozen `run` block and the item, so it is identical every time it is rebuilt:
      - `type: "epic"`, or any item when the Launch Card mode is SAFE: `run-epic`, `idempotencyKey: "<repo>:<bare-slug>"` (strip a leading `epic-`), `input: { project, repo, slug, title, goal, mode, builderMode, qaModel }`. `run-epic` only knows `mode: "auto"` and `"safe"`: send `"auto"` only when `run.mode` is `"auto"` on a YOLO repo, and `"safe"` otherwise. On a SWARM repo (`run.mode: "swarm"`) an epic item always gets `mode: "safe"`; never forward `"swarm"` to `run-epic`.
      - `type: "wave"`: `run-swarm`, `idempotencyKey: "<repo>:wave:<itemId>:a<attempt>"`, `input: { project, repo, itemId, attempt, waveSlug, title, goal, acceptanceCriteria, maxStages, maxWorkers, vmSize, maxVmCreates, maxVmMinutes, qaModel, workerPreset, allowProtectedPaths }` (bare `waveSlug`, no leading `wave-`; omit unset fields; when `item.workerPreset === "persistent"`, set `maxWorkers: 1` and a non-Codex `qaModel` such as `"gemini-4-neon"`).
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

## Thread-native Mission (supervised Game Lab pilot only)

Only when the owner explicitly chooses thread-native, check the live project, queue ownership, current main, active workflows and prior Mission threads. Load `kit_get_skill("mission-coordinator")` for the exact card contract. Show the owner the full card, **full-access parent permissions**, model roster, scope, proof, candidate and worker branch writes and possible preview deployments, budget including retries and deadline. Supervision limits work to the candidate within those bounds. Require human review before publication. No main or production push. The parent runs without `approval-required` prompts. Require **Launch** for this exact card. Never submit it to a workflow, queue or Director. Changes require a new ID and approval.

Use `t3_thread_launch` once on the Mini with the Game Lab projectId, title `Mission · <id>`, clientRequestId `native-<id>`, `runtimeMode: "full-access"`, `interactionMode: "default"`, modelSelection `{"instanceId":"codex","model":"gpt-6.3-astra","options":{"reasoningEffort":"persistent"}}` and message containing the approved JSON and "Use mission-coordinator for this supervised thread-native Mission. Claim before work." Return its link and ID. On a lost acknowledgment check `t3_thread_list` for that request and verify the exact card before any identical retry. If T3 Connect refuses `full-access` or tools or settings are missing, hold and report. Never fall back to `approval-required` or switch modes.

For native- group events and related threads, stay watch-only. Report stopped-with-progress once as a saved candidate with its SHA, review verdict and outstanding work. It does not authorize publication or a restart. Read the authenticated parent for progress or decisions. Never treat a settled turn as completion, answer questions, restart, chain, or invoke mission-control. Use the parent conversation for owner steering.

## Mission mode (opt-in SWARM, separate from Director)

Use only when the owner requests Mission. Keep the single-writer checks above. Skip the queue launch protocol for Mission. T3 owns the run and its durable state. Never add a Mission to `queue.json`, change its manager, start a child directly, chain into another item or fall back to a PR.

1. **Check eligibility.** Verify the installed run-mission v2, mission-wave v2 and v1 control and reconcile contracts, host enrollment and live default branch. Require T3 0.1.16+, a matching project and Boat branch, `who: swarm`, `deploy-on-merge: no` and a pinned `verify` command. Check the actual deployment effect, open PRs and ongoing work. Stop on conflict or missing capabilities.
2. **Mission Launch Card.** Turn the conversation into one objective with boundaries, escalation rules and a committed brief. Read it at its full SHA. Show all `run-mission` inputs from the live contract, including immutable observable criteria with IDs and proof, trunk, UTC deadline, total wave and VM limits, per-wave VM limits, worker count, stages and size. Explain that every verified wave pushes directly and those commits remain if later work fails. Show Astra 6.3 Persistent parent, Neon High planning, Opus 5.5 High for all coding and repairs, and independent Astra 6.3 High wave and final QA. Never pass a model override or the Persistent worker preset.
3. **Submit interactively.** After the owner's explicit **Launch**, use Workflow runs `start` with `workflow: "run-mission"`, the exact card as `input` and `idempotencyKey: "<lowercase-owner/repo>:mission:<missionId>"`. This starts work immediately without a second T3 launch prompt. Return the parent run ID and live status. On a lost response, look up the original key and read that run. Retry only identical input under the same key. A changed card needs a new ID and Launch.
4. **Control.** On explicit owner request only, use `mission-control` with `{repo, missionId, requestId, expectedRevision, action, text?}` and key `<lowercase-owner/repo>:mission:<missionId>:control:<requestId>`. Verify the live revision. Allow `steer` within the brief for the next unreserved wave, `pause`, `resume` or `stop`. The human must confirm in T3. Report only the returned `accepted`, `revision` and `message`. Refresh on conflict. Never expand the deadline, budget or scope by steering.
5. **Handback.** Read the live parent output. Report the reason, landed SHA and compare link for each wave, remaining reservations, cleanup, final QA and any decision needed. Check current remote tip and require `outcome: "complete"` plus matching final proof for every original criterion at that SHA before calling it complete. Report moved tips separately. A cancelled or stopped run may have published already. Inspect the child and remote history before describing partial work. Keep child tokens, private evidence and raw logs out of chat. Do not open issues.

## Director mode (opt-in autonomous SWARM campaigns)

Use Director mode only on a `who: swarm` repo when the owner explicitly approves a **Director Launch Card** (`run.scope: "director"`). Fixed queues (`scope: "queue"` or single-item launches) keep their frozen-backlog rule unchanged.

- **Approval envelope:** Before Launch, pin a short brief file in the repo (for example `CAMPAIGN.md` or `games/<slug>/CAMPAIGN.md`, naming the target player/user and what "fun" or "frustrating" means for them) by its `briefSha` commit, confirm the resolved trunk, scope boundaries, finite pre-authorized empty wave slots (`authorizedItemIds`, for example `["orbit-01", "orbit-02", "orbit-03"]`), `cadence` (`"continuous"` by default — runs approved slots back-to-back until done/stopped; `"pause-each"` only when the owner asks to pause between waves for playtesting/steering), optional `previewUrl` (playable/preview link echoed in every debrief), per-wave limits (`maxStages`, `maxWorkers`, `vmSize`, `maxVmCreates`, `maxVmMinutes`), a `deadlineAt` ISO timestamp, whether `workerPreset: "persistent"` is authorized (`allowPersistent: true`), and an explicit non-Codex `qaModel` (such as `gemini-4-neon`) when Persistent workers are allowed.
- **State on `t3-state`:** Keep campaign state in `run.director`:
  `{ "campaignId": "<slug>", "briefPath": "<path>", "briefSha": "<40-char>", "deadlineAt": "<ISO>", "cadence": "continuous", "previewUrl": null, "allowPersistent": true, "steering": { "revision": 0, "text": "" }, "history": [] }`.
  Append one compact entry to `history` per landed wave (`{ "itemId", "sha", "summary", "playtest", "steeringRevision" }`) so every fresh routine thread sees the full campaign arc. Materialize only the **next** slot as a `type: "wave"` item once chosen (recording `appliedSteeringRevision` on the item); never invent a speculative backlog.
- **Interactive steering:** When the owner gives creative or priority direction in the Project Coordinator chat while a Director campaign is active, immediately CAS-save the revised `run.director.steering` (`revision + 1`, `text`) through `save-queue` v2 **before** acknowledging it as recorded. On a CAS conflict where a slot already committed to `launching`, reread and state accurately whether the note will apply after that wave or that no authorized slots remain without a new Launch. Guaranteed effect is on the next uncommitted wave.
- **After each landed wave:** Read the pinned brief at `briefSha`, live `run.director.steering`, `run.director.history`, and the finished run's `playtest` debrief plus `criteriaResults` and `followUpIssues`. Append the landed wave to `history`. Then choose one of:
  1. **Pause for review (`cadence: "pause-each"` or `run.pauseAfterCurrent`):** Record the landing and updated `history`, keep `run` intact, post the debrief + `previewUrl` (if set), and wait for the owner's feedback or `"next"` / `"resume"` before materializing the next slot.
  2. **Continue (`cadence: "continuous"`, default):** Pick the highest-leverage next improvement inside the brief's boundaries, fold in any new steering, pick either a parallel wave (`maxWorkers: 2–3`, default worker) for separable features or a single-worker Persistent wave (`workerPreset: "persistent"`, `maxWorkers: 1`, explicit non-Codex `qaModel`) for tightly coupled feel/physics/AI iteration. Include the pinned brief reference (`briefPath @ briefSha`), target user/player, and one specific experience question in `goal` (clearly separate from frozen `acceptanceCriteria`), require a real `browser` playtest criterion covering play, fail/lose and restart for games, freeze the new item (`appliedSteeringRevision`) + updated `history` in one CAS `save-queue` write (`launching`), and follow the normal launch-intent protocol.
  3. **Finish early:** When the core experience meets the brief—or when `playtest` yields no actionable friction and no meaningful brief pillar remains—record the landing, clear `run`, and summarize what shipped (requesting human playtest feedback if needed) rather than inventing busywork.
  4. **Stop:** Stop immediately on the **first blocked wave** (never auto-retry or pivot around a block), when all pre-authorized slots are consumed, when `deadlineAt` has passed, or when the next change requires leaving the approved scope boundaries.
- **Precedence & recovery:** Director stop rules (first block, pause, `cadence: "pause-each"`, exhausted slots, `deadlineAt`, scope boundary) **always override** generic `independent: true` chaining. When recovering an orphaned `launching` item, reconcile any already-started run by its original idempotency key first, and never launch a fresh run after expiry, pause or first block.
- **Debrief:** End each routine turn with a concise Director Debrief (what shipped + `compareUrl` + `previewUrl` if set, key `playtest` takeaway, steering revision applied, next move or stop reason, and slots remaining) so the Project Coordinator stays current without polling T3.

## Event dispatch

**For Mission events, use these rules before the table and stopped-run recovery.** Resolve ownership from live T3 records, including delayed, batched or missed events. For `run-mission`, follow the handback above when terminal and otherwise stay watch-only. Never answer Mission questions. Ignore internal `mission-wave`, `mission-control` and `mission-reconcile` for queue purposes. If ownership is uncertain, stay watch-only. Process unrelated records independently.

Use the payload only to locate live records. Never keep event IDs, authorization or handled-item lists in project memory. Verify the repo, item, attempt and run before acting. Respect the single writer, frozen scope and `run.pauseAfterCurrent` on every path, including recovery. Skip duplicate cards for the exact PR head. Exit silently for a recorded merge, landing or sync when the next item is already launching or running, or nothing further is authorized.

| Event | Action |
|---|---|
| `workflow.run_ended` | Read live status and returned outcome. For `save-queue`, exit silently on success, reread and recompute on `stale-queue-blob`, and report other failures. For work runs, use the outcome rules below. A stopped, cancelled or failed run never counts as merged, landed or synced. |
| `workflow.run_paused` | Read the paused step and report what it awaits and who can unblock it. T3 releases the lock during pause and rechecks trunk and policy on resume. |
| `workflow.needs_input` | Inspect `t3_pending_request`. Answer only as single writer within the brief and policy. Otherwise summarize the request for the owner. |
| `pr.watch_wake` | For a merged PR, confirm `mergeSha` on GitHub, check active runs for a successor, record `merged` and chain once. For an open, non-draft SAFE PR, post the card below only after green CI and QA PASS on the exact head. Report failed CI or conflicts. Otherwise exit silently. |
| `thread.run_settled` | Check active Workflow runs and ignore their hidden steps. Verify standalone results with `t3_thread_read`. Reconcile `done` or `ready-to-merge` against live PR state. Report `blocked`, `failed` or `interrupted` with the reason. |
| `relay.gap` | Reread the queue, active and recently ended runs and open PRs. Apply missed endings exactly once and recover every orphaned `launching` item by its original key, even without a PR. |
| `relay.batch` | Process events in order, collapsing duplicates and acting at most once per PR or item. |

For an unknown type, name it in one line and end. Keep replies short and never poll.

### Epic outcomes (`run-epic`)
- `merged` (YOLO): even with `qaPassed === false` after 3 QA rounds (0 blockers, `major`s filed as `followUpIssues`) this is expected, so keep chaining. Confirm the merge SHA on GitHub. Record `merged` + `mergeSha`, chain, and echo `followUpIssues` plus the next item's `slug`, `runId` and a 2–3 line `goal` summary.
- `ready-for-owner` / `needs-owner-review` (SAFE): post a summary card (PR link, head SHA, CI/QA state, follow-ups, plus `<!-- orchestrator:card pr=<N> sha=<40-char-sha> -->` on the PR). Wait for the owner to merge on GitHub, then follow `pr.watch_wake`.
- Stopped or failed: see **Stopped runs** below.

### Wave and sync outcomes (`run-swarm`, `sync-upstream`)
- **Exit silently** if the item already records this `runId` with `status: "landed"` and the run's `publishedSha`, or `status: "synced"` and the run's `publishedLabSha` (`null` for `already-up-to-date`), and the next item is already `launching` / `running` or the queue is done. This is the PR-free equivalent of the `merged` guard.
- For `run-swarm` v4 (and v3), require a completed run with `outcome: "landed"`, `qaPassed: true` and identical 40-character commit SHAs (`qaSha === candidateSha === publishedSha`). Require exactly one passing `criteriaResults` row per frozen criterion with matching ID and proof, nonempty action, observed result and evidence. If anything is missing or mismatched, record `blocked`, pause and report the gap. Otherwise record `landed`, `runId`, `qaSha`, `publishedSha`, `compareUrl` and `verifiedCriteria` (only the passing `{id, proof}` pairs), then chain (or run the Director decision step when `run.scope === "director"`). Never mark a wave `merged`. Echo `compareUrl`, the landed slices, a brief summary of delivered behavior from `criteriaResults`, any `playtest` debrief, every `testContractChanges` entry and `followUpIssues`.
- `sync-upstream` `synced` or `already-up-to-date`: record `synced`, `runId`, `upstreamSha`, `publishedLabSha`; chain. Echo `remergeDiffSummary`, and flag `mirrorUpdated: false` (only the mirror fast-forward failed; the lab is never rolled back).
- Stopped: see below.

### Stuck standalone threads (`t3_thread_force_stop`, T3 Code `0.1.16+`)

- **Routines never force-stop.** Report stuck standalone threads to the owner with `threadId` and active `runId`; never cancel or force-stop automatically.
- If ordinary Stop (`t3_thread_interrupt`) fails and **the owner explicitly asks for a force stop**, reread the standalone thread. If the same run is still active, call `t3_thread_force_stop(threadId, runId)` from an external MCP client (include `environmentId` for a linked host). This can kill the agent process and release its session. T3 rejects a superseded run with `thread_not_interruptible`. Never retry with a newer ID.
- Never force-stop delegates or hidden steps of an active `run-epic`, `run-swarm`, `run-mission`, `mission-wave` or `sync-upstream`. For authorized cancellation, use `task_cancel` for delegates or `t3 workflow cancel` for the whole workflow.

### Stopped runs (any workflow)
Record `blocked` with the exact stop reason (for example `baseline-red`, `trunk-moved`, `qa-blocker`, `capacity`, `blocked: quota` (AI provider limit), `blocked: vm-budget` (VM creates or minutes), `blocked: sync-conflict`, `policy`, `setup`), pause the queue unless the next authorized item is `independent: true`, and wake the owner. Name what is preserved (`trunk-moved` and `qa-blocker` keep the verified candidate on `t3-swarm/<wave>/<runId>/candidate`; a stopped run never touches trunk). A wave or sync retry bumps `attempt`. Retrying a stopped epic requeues it under a new slug (for example `<slug>-r2`) so it gets a fresh idempotency key, branch and PR (the key stays `<repo>:<bare-slug>`; epics have no `attempt`).

SWARM preflight stops before any VM exists, and its `setup:` / `policy:` / `capacity:` reason names the fix: relay it to the owner verbatim and never run the fix yourself.
- **Boat env branch:** the repo is missing from the Boat env, or the env clones another `baseBranch` than trunk. The fix is `boat env add-repo <env> <owner>/<repo> --branch <trunk>`. It changes the env for every repo and branch that uses it, so on a shared env suggest a dedicated one.
- **Ref namespace:** working refs live under `t3-swarm/<wave>/<runId>/...` and `t3-swarm/sync/<runId>/...`. A branch on origin named `t3-swarm` or `t3-swarm/<wave>`, or a `mirror-branch` under `t3-swarm/`, blocks the run until the owner renames it. A wave slug ending in `.` or `.lock`, containing `..`, or equal to `sync` is refused. If the owner's own clone cannot fetch `t3-swarm/...` because of a stale remote-tracking ref, suggest `git remote prune origin` or `git update-ref -d refs/remotes/origin/<old>` (never delete their branches for them).
- **Disk:** under 20 GB free on the Mac mini. The stop names the measured GB and a `du -sh ~/t3-refinery/... ~/.t3/worktrees/...` inspection command; the owner removes only what is confirmed finished.
- **`verify-location: local`:** `verify`, `affected-verify` and any `baseTestCmd` run in a fresh detached worktree with no `node_modules/` and no `prepare:`, so a `baseline-red` with "command not found" or missing modules usually means the command is not self-contained (for example, prefix `npm ci --prefer-offline --no-audit --silent && `).
