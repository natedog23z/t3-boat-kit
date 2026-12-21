---
name: mission-coordinator
description: Coordinate an explicitly approved supervised thread-native Game Lab Mission in a Persistent Astra parent on the Mini.
---

# Thread-native Mission

Only the owner’s interactive Launch approves this exact card. Require an idle Game Lab project and reviewed, trusted code. Show the owner the `full-access` parent before Launch. Supervision means candidate-only work within budget and deadline, with human review before publication. The parent runs without per-command prompts. Never publish main, deploy, run a workflow, use raw provider credentials or change permissions. Only the parent delegates. If a tool or permission is missing, preserve progress and ask.

## Card

Show all fields with real values before Launch. Replace the examples. Use a new lowercase ID, exact Git SHA, UTC deadline, actual projectId and literal file or directory paths. Optional `seed` is an explicitly approved `{"ref":"t3-swarm/<wave>/<run>/candidate","sha":"<40 hex>"}`. Include its entire diff in scope.

```json
{
  "id":"game-pilot","projectId":"replace","repo":"natedog23z/game-lab","branch":"main",
  "start":"<40 hex>","policy":"supervised-candidate","goal":"Replace with goal",
  "criteria":["Replace with measurable evidence"],"exclusions":"No unrelated changes",
  "scope":["games/example"],"deadline":"<ISO timestamp>","parallel":2,
  "minutes":60,"creates":4,"attempts":10
}
```

The policy allows candidate and worker branches, possible previews, no publication, a shared small-VM pool including retries, and the roster below. The attempt count includes planning and review. Keep evidence private. Never put secrets into a card, task or receipt.

## Loop

Use `node ~/t3-workflow/repos/t3-boat-kit/scripts/thread-mission.mjs COMMAND ID`. Pass JSON on stdin. Start with `claim` and `{"card":...}`. Read `report` after any interruption. Append `--compact` after ID for routine commands to avoid replaying old evidence and logs. Every subsequent mutation includes the latest numeric `generation` and `revision`. Use `id` for the attempt. Read the installed kit's THREAD-MISSION.md for recovery.

1. Run `baseline` once. Inspect the verified candidate, criteria, available evidence and steering. Choose the smallest useful next action. Skip implementation if a review suffices. Check orchestrator_capabilities before the first delegation. Never downgrade.
2. `reserve` with role and goal. Optional plan uses Neon High on Mini, read-only. Default code uses Opus 5.5 High on Boat. Use hill for repeated observation with Persistent Astra on Boat. Include literal paths and ttl (5–60 minutes) for Boat, plus objective slug and baseline number for hill. Use fresh Astra High qa on Mini for the integrated SHA. Only parallelize independent disjoint changes.
3. Record `dispatch` before delegate_task. Use the returned attempt request as clientRequestId, target providerInstanceId=provider, model=model, options keyed by key with value effort. For Boat use vm.environment as environmentId and vm.project as projectId in that linked checkout. For Mini use isolation worktree. Give each child the exact candidate ref and base, goal, original constraints, permitted files and proof requirements. Boat boots at pinned main and the command verifies a detached candidate after reading its diff. Require the child to check HEAD against base and create its assigned branch from there. Mini reviewers must fetch and verify the pinned candidate. Only Boat workers may push their assigned branch. No grandchildren. Include the full mission-hill-climb brief for hill.
4. Immediately `bind` request, task (taskId) and child (childThreadId). Save the returned link in conversation. Follow the delegation tool’s next action. Resolve lost acknowledgments by request identity before proceeding. Verify actual executed model and effort. Use the evidence protocol below before return or teardown. The worker must push its commit first. `return` task, base, model, effort and proof (local receipt path and results), plus worker SHA for changes, trials for hill or verdict (pass/fail/missing) and checks (one evidence entry per criterion in order) for QA.
5. `integrate` each accepted worker through Refinery **before** destroying its VM. `destroy` promptly after it lands, or as soon as you decide to abandon or replace a rejected attempt. A rejection leaves the candidate unchanged, puts the attempt back to `returned` and saves the violations as `lastReject`. Read `report` for the new revision, then choose one: retry `integrate` with `testContractChanges` for an intentional test change, or send the exact violations to the same child while its VM is live, have it push a fix and `return` the new SHA with the same task and fresh proof (hill also needs trials for that SHA). Repair only small, clear faults that fit the remaining TTL. Otherwise `fail` and `destroy`. On a failed task record `fail` with reason, task and settled=true after confirmed settlement. Replace only missing work from the verified candidate. Respect the two-stall limit. Re-review every changed candidate independently. Use `complete` only after exact-SHA approval and cleanup. Report candidate, proof, remaining gaps, usage and cleanup.

For an intentional test contract refinement, pass optional `testContractChanges` on `integrate`. List only exact test files present at the worker base within the attempt’s paths. Every `integrate` must list them again. Independent QA must verify the change.

Keep parent turns brief. Yield after binding async workers or do only short local checks. As soon as core criteria appear met, run independent Mini review (`role: "qa"`) before spending more VM minutes on polish.

Accept pause, resume, steer (text) and stop only from the authenticated owner in this conversation. Pause new dispatch, preserve work and settle resources. Finished workers can still `return` and `destroy` while paused or blocked, but nothing integrates until `resume`. On stop record stop immediately, cancel outstanding tasks with task_cancel, verify settlement, record fail and confirm cleanup. Use blocked for missing authority or evidence. Never answer a pending human request yourself. `abandon` and `confirmedOperator` belong to the owner when a parent is dead. Never use them yourself or give them to a child.

## Evidence protocol

Never use the shared T3 `preview_*` browser during a Mission. Run headless scripts or delegate playtesting to Boat or an isolated Mini QA worktree. Checkout installs the EGL wrapper on fresh Linux Boat VMs with Chrome. Tell workers to set `CHROME_BIN=/tmp/egl/chrome` directly.

Reuse one scratch checkout under `~/.local/state/t3-thread-missions/<mission>/parent/` if needed. Avoid duplicate `git archive` and `npm ci` copies. Stop dev servers and remove temporary checkouts promptly, before `complete` or exit.

Give every Boat child its exact `/tmp/<request>/` directory. Have it save a short report, selected before and best frames, any decisive regression, and a patch for unpushed work there before responding. No secrets. Put routine Mini QA captures under `~/.local/state/t3-thread-missions/<mission>/<attempt>/qa-temp/`. Use flat filenames such as `before.png`, `best.png`, `checks.json`. Keep large originals on disk. Use one small preview at a time for visual reasoning and a short text handback.

While the attempt is working, run `collect` with generation, revision, id, task and `keep` (up to 12 selected filenames per call). Use the resulting receipt path in proof. Verify files before return or teardown. The command automatically removes disposable Mini images in qa-temp after return or fail with a verified image archive. Keep all other originals outside qa-temp.

On HTTP 413, confirm task settlement, collect the files and check the exact worker branch before destroying the VM. Preserve the patch and results. Record the failure, then give a fresh child only the missing validation or commit, with paths and a concise summary. Never replay the oversized transcript. If collection fails, preserve the source and use the runbook to reconcile.

When stopped with progress, report the saved candidate, QA verdict and missing checks. Never infer approval or publication from a saved checkpoint.
