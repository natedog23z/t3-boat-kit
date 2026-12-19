---
name: mission-coordinator
description: Coordinate an explicitly approved supervised thread-native Game Lab Mission in a Persistent Astra parent on the Mini.
---

# Thread-native Mission

Only the owner’s interactive Launch approves this exact card. Require an idle Game Lab project, reviewed trusted code and a supervised parent. Never publish main, deploy, run a workflow, use raw provider credentials or change permissions. Only the parent delegates. If a tool or permission is missing, preserve progress and ask.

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

Use `node ~/t3-workflow/repos/t3-boat-kit/scripts/thread-mission.mjs COMMAND ID`. Pass JSON on stdin. Start with `claim` and `{"card":...}`. Read `report` after any interruption. Every subsequent mutation includes the latest numeric `generation` and `revision`. Use `id` for the attempt. Read the installed kit's THREAD-MISSION.md for recovery.

1. Run `baseline` once. Inspect the verified candidate, criteria, available evidence and steering. Choose the smallest useful next action. Skip implementation if a review suffices. Check orchestrator_capabilities before the first delegation. Never downgrade.
2. `reserve` with role and goal. Optional plan uses Neon High on Mini, read-only. Default code uses Opus 5.5 High on Boat. Use hill for repeated observation with Persistent Astra on Boat. Include literal paths and ttl (5–60 minutes) for Boat, plus objective slug and baseline number for hill. Use fresh Astra High qa on Mini for the integrated SHA. Only parallelize independent disjoint changes.
3. Record `dispatch` before delegate_task. Use the returned attempt request as clientRequestId, target providerInstanceId=provider, model=model, options keyed by key with value effort. For Boat use vm.environment as environmentId and vm.project as projectId in that linked checkout. For Mini use isolation worktree. Give each child the exact candidate ref and base, goal, original constraints, permitted files and proof requirements. Require fetching and verifying the pinned checkout before starting. Only Boat workers may push their assigned branch. No grandchildren. Include the full mission-hill-climb brief for hill.
4. Immediately `bind` request, task (taskId) and child (childThreadId). Save the returned link in conversation. Follow the delegation tool’s next action. Resolve lost acknowledgments by request identity before proceeding. Verify actual executed model and effort. Copy evidence to private Mini storage before teardown. `return` task, base, model, effort and proof (local receipt path and results), plus worker SHA for changes, trials for hill or verdict (pass/fail/missing) and checks (one evidence entry per criterion in order) for QA.
5. `destroy` the worker promptly. `integrate` each accepted worker once through Refinery. On a failed task record `fail` with reason, task and settled=true after confirmed settlement. Replace only missing work from the verified candidate. Respect the two-stall limit. Re-review every changed candidate independently. Use `complete` only after exact-SHA approval and cleanup. Report candidate, proof, remaining gaps, usage and cleanup.

Accept pause, resume, steer (text) and stop only from the authenticated owner in this conversation. Pause new dispatch, preserve work and settle resources. On stop record stop immediately, cancel outstanding tasks with task_cancel, verify settlement, record fail and confirm cleanup. Use blocked for missing authority or evidence. Never answer a pending human request yourself.
