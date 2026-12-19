# Thread-native Mission pilot

**Decision proposed for December 19, 2026** · One opt-in Game Lab pilot. Keep Director, standalone SWARM and workflow Mission available. “Thread-native” is a launch choice, independent of the existing run-mission v2 and mission-wave v2 version numbers.

## What Nathan experiences

Brainstorm in Claude Projects, review one card, say **Launch**, then follow the Astra parent from the phone. The card shows the objective, proof required, exclusions, repository, starting commit, publication policy and deployment effect, approved models and locations, concurrency, total VM minutes and creates, deadline and recovery limits. A material change needs a new approval. Claude returns the parent link and Mission ID. The parent handles ordinary retries. A product decision or change in authority comes back to Nathan with the work preserved.

**Pilot success** means a normal T3 parent delegates both kinds of work, survives loss of a worker without repeating verified work, and hands back independent evidence, a recoverable candidate and verified cleanup. No workflow drives the pilot. Protect the current modes throughout.

## Division of responsibility

| Role | Runs where | When and how |
|---|---|---|
| Astra 6.3 Persistent parent | Mini, regular T3 thread | Own the goal, split work, select workers, inspect evidence, replan and respond to steering. Keep the same thread while healthy. |
| Neon High | Mini, read-only child | Optional for unclear dependencies, broad changes or competing designs. Skip for straightforward work. |
| Opus 5.5 High | Boat, isolated child | Default for known changes, tests and repairs. Give it a pinned base, bounded files, acceptance tests and one return branch. |
| Astra 6.3 Persistent | Boat, isolated child | Use when success requires repeated observation, such as camera feel or visual fidelity. Give it a measurable objective, reference, constraints and iteration budget. It edits and tests directly. |
| Fresh Astra 6.3 High | Mini, isolated review checkout | Independently verify the integrated commit against the original criteria. If the required browser/device cannot be exercised, report missing evidence. |

Only the parent delegates. Workers return a request for help if they need another specialist. Parallelize disjoint work. Serialize changes that affect the same scene, files or reference baseline. Avoid a planning turn or a VM when neither adds value. Never switch models silently.

### Contract for a hill-climbing child

1. Capture the pinned baseline and reference under matching viewport, seed, input sequence and performance tier. Record the score rubric, regressions that invalidate a change and the checkpoint to beat.
2. Choose one hypothesis, edit, run the relevant checks and compare before/after evidence. Preserve every accepted best commit and its small evidence bundle outside the VM. Keep failures and lessons in the attempt log.
3. Keep a change only if the target improves and protected criteria hold. Otherwise restore the best checkpoint in the isolated workspace. Never discard unrelated work. Return to the parent when the goal is met, evidence is inconclusive, or progress stalls.
4. Proposed pilot defaults are three iterations per assignment and return after two consecutive non-improvements. The parent can change strategy within the card. Reissuing an identical instruction does not reset the no-progress count.
5. Return base, best SHA, changed files, tested environment, score deltas, evidence locations, commands and results, remaining uncertainty and suggested next move. Self-scores guide the search. Independent QA decides acceptance.

## Delivery sequence

### 1. Prove the runtime before building infrastructure

Use an isolated fixture with no production access. Replay the two local Opus handoffs and competing claims from the December 19 spike. Check the Mini and remote model catalogs, permission inheritance, worktree isolation, completion delivery and cancellation. Confirm that Claude through T3 Connect can launch the parent with the exact requested settings and recover a lost launch acknowledgment. Do not change global connector permissions to make the test pass.

With a separately approved small rental, request a linked Astra child with reasoningEffort=persistent. Verify the actual model and effective effort, test a small edit-observe-edit loop in a browser, deliver evidence to the Mini and verify teardown. Check whether the parent wakes after ending its turn. Use a disposable host for restart tests. If the mode, evidence transfer or wake behavior is unavailable, report the precise gap before expanding the pilot. No silent downgrade.

**Exit** — Evidence for actual remote Persistent execution, Opus handoff, a real completion wake and verified cleanup. Prior local simulations and the remote Opus smoke test cover only parts of this.

### 2. Build the smallest reliable Mission record and resource controls

In t3-boat-kit, add a local Mission command and tests under scripts/. Keep a durable SQLite record outside repos and VMs on the Mini. Store the approved card and digest, parent identity, current revision, owner lease, active attempts, candidate refs, artifact locations, QA verdicts, provider IDs, budget reservations, actual usage and unresolved effects. Do not store credentials. Use a read-only report command that works after the parent exits.

- Claim the approved launch once by repo, branch and Mission ID. Only the current owner generation can authorize effects. A duplicate with changed inputs is rejected. Reconcile an uncertain T3 launch by request ID and live records before retrying. Duplicate parents must be unable to spend or publish.
- Reserve total minutes, creates and concurrency atomically before dispatch. Pending and uncertain rentals count against limits. Bound TTL by the reservation and remaining deadline. Return unused minutes only after confirmed settlement. A replacement consumes a create. Never leave a stopped VM unaccounted for.
- Use a narrow t3boat integration for create, link, park, resume, replace and destroy. Check that pilot agents cannot bypass enforced limits through unrestricted provider credentials, raw Boat tools or trunk credentials. A prompt alone cannot enforce these limits. If isolation is unavailable, restrict the pilot to supervised execution and candidate-only output.
- Reuse the existing Refinery for deterministic integration and verification. Check for concurrent legacy runs before starting. A local SQLite lock cannot exclude a legacy workflow by itself. Enforce one writer across modes before allowing unattended publication. Keep the first pilot on a dedicated candidate ref.

**Exit** — Offline race and crash tests demonstrate one claim, no duplicate spend, accounting through failed cleanup and no unauthorized trunk writes. Test HC1 with 69 minutes left and 50/40-minute parked lifetimes. Serialize, settle and recalculate before the second activation.

### 3. Give the parent direct control

Add a short coordinator skill and a separate hill-climbing brief under skills/. Update the Claude manager, project bootstrap, routine exclusions and MCP contract tests. Permit ordinary thread launch only for an explicitly approved thread-native card. Keep routine fires watch-only. Never launch both execution modes for one request.

Astra uses T3 delegation for a prepared environment and project. Record the attempt and expected candidate before dispatch. Record the returned task identity and child link. Import results only for the expected attempt, base and owner generation. Integrate in a clean checkout, enforce allowed paths, run checks and save a verified checkpoint after each successful integration. Preserve the previous best until the next is proven. Separate “last verified candidate” from “publication in progress.”

**Exit** — On a fixture, Astra chooses Opus for a known change, then a Persistent child for iterative improvement and a fresh reviewer for the combined result. A late duplicate cannot replace a better candidate. A failed review causes focused repair and re-review.

### 4. Recover without restarting the whole Mission

Use a small independently scheduled reconciler on the Mini. It inspects liveness and pending effects, not the product backlog. A quiet parent waiting for a live child is healthy. A stale parent gets one wake after checking live task state. Replace a parent only after fencing its previous ownership, and restore the checkpoint before dispatching anything. Test cancellation, provider limits, disconnected hosts and late results. Explicit user stop overrides automatic recovery.

| Failure | Expected action |
|---|---|
| HC2 warm resume times out | Record lock and port checks separately. Reconcile the old VM, destroy and confirm unlink if necessary. If budget allows, create a clean worker from the verified candidate and rerun only the missing QA. |
| Lost create or dispatch response | Resolve by exact provider/task identity. Freeze affected spend while ownership is unknown. |
| Worker loses context | Restore the best durable SHA, rubric and evidence in a fresh child. Recreate missing captures and identify them as regenerated. |
| No progress | Try one materially different strategy. Return the best result and a precise decision if still stuck. |
| Base or deployment policy changes | Preserve candidate, hold publication, reassess against the new base and re-review any changed SHA. |
| Owner pauses, stops or deadline expires | Prevent new dispatch and publication. For pause, quiesce and checkpoint. For stop or expiry, cancel and clean up. Keep unresolved resources visible until confirmed gone. |

**Exit** — Inject each fault, including a restart between reservation and dispatch and between a push and its acknowledgment. Verify no duplicate effects and no need for a fresh product brief. Fix the underlying t3boat shutdown diagnostics separately.

### 5. Make it usable from the phone

In t3-relay and t3-board, project sanitized Mission state from the record. Group by Mission ID across replacement parents. Retain repo routing, deduplicate by revision and show current child, model, activity, best candidate, real usage vs reserved capacity, recovery reason and evidence availability. A settled agent turn is not a completed Mission. Deliver one terminal or owner-required update to Claude and verify receipt.

Use the authenticated T3 parent conversation for steering within scope. Bind durable pause and stop to the owner command and make stop cancel outstanding work. Never let a public Board read endpoint authorize changes. Restrict sensitive details and evidence to authenticated access. Verify with the phone disconnected and reconnected.

**Exit** — One Game Lab card survives a retry with no duplicate Claude launch or completion. Confirm correct tab, visible stage, working stop, accurate remaining budget and receipt on the phone.

## Pilot and rollout

1. Start with an offline fixture and injected failures. Then use a bounded disposable live smoke test. Obtain approval for each paid or production action through its launch scope.
2. Use a new Mission ID for Jungle Swing. Verify main still matches `1cf0e3c1a995686a9566ab30ea0df570346b9791` and the [saved candidate](https://github.com/natedog23z/game-lab/commit/783f9c8455dfef8f5d01ec1fcfe2ee801f800b4a) still exists. Check ancestry, diff scope, current tests and evidence. Do not assume the previous VM’s temporary files survived.
3. Start with the missing Stage 3 capture and independent scoring. Use the documented Chrome EGL setup, 1180×820 touch comparison, all nine scores against the 9/27 baseline, gameplay, leak, context recovery and performance checks. If needed, assign the largest visual gap to Persistent Astra and concrete implementation repairs to Opus. Avoid unnecessary edits if the candidate already passes.
4. Return the best reviewed candidate, before/after evidence and actual usage. Game Lab main has produced Vercel production deployments despite its repo declaration. Keep publication disabled for the pilot. Require aligned deployment policy, exact-SHA independent approval, shared ownership protection and conditional publication before enabling automatic pushes.
5. Compare with HC1 and HC2 on owner interventions, repeated work, successful recovery, elapsed time, VM usage, quality change, status accuracy and cleanup. Require zero orphaned resources, duplicate effects and unauthorized pushes. If normal threads cannot reliably wake, test one thin workflow wrapper that waits for the parent result while leaving delegation to Astra.

Roll back by disabling new thread-native launches, draining or explicitly stopping existing parents and confirming cleanup. Preserve records and candidates. Keep legacy modes selectable for new work. Never automatically restart a failed pilot in another mode.

## Implementation references

- [T3 delegation](https://t3.codes/docs/subagents), [external MCP clients](https://t3.codes/docs/outside-agents) and [workflow recovery and delegated waits](https://t3.codes/docs/workflows)
- [Current Mission decision loop](../../workflows/shared/mission-loop.ts), [VM accounting](../../workflows/shared/vm-ledger.ts), [Refinery](../../scripts/refinery-land.mjs) and [Claude launch policy](../../claude/skill/SKILL.md)
