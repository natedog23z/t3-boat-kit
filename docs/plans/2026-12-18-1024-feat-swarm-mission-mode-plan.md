---
title: "Mission v1 for SWARM - Plan"
type: feat
date: 2026-12-18
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Mission v1 for SWARM - Plan

## Implementation notes

The [Mission runbook](../../MISSION-SETUP.md) and [workflow contracts](../../workflows/manifest.json) supersede the original design below where they differ.

- The target must already be the GitHub default branch with matching Boat configuration, valid SWARM rules, pinned verification and `deploy-on-merge: no`. Check the actual hosting configuration before launch.
- T3 requires a workflow handle for child invocation. The kit registers all four Mission v1 workflows alongside `run-swarm` v4 in `workflows/run-swarm.ts` using shared blocks. Sync and manifest checks now track each registration. The opt-in host marker enables the one-minute deadline check after workflow reload.
- Claude submits the card. The owner confirms the exact request in T3 on a trusted host. Board prepares control JSON for T3 confirmation. These prompts provide an operator checkpoint without cryptographic identity attestation. Local QA needs a writable disposable worktree and a trusted account.
- Stop at the first blocked wave or a question outside the brief. Final QA can trigger one budgeted repair wave. The parent result is the handback. Relay delivers the terminal wake and Claude reads the report. Validate actual receipt during the pilot.
- Confirm provider expiry across VM resumes before running unattended. The host deadline check cannot enforce limits through a host outage.

---

## Goal Capsule

Nathan can shape a large goal in Claude Projects, approve it once, close Claude, and return to a working result or a precise explanation of what stopped. Test whether an Astra 6.3 Persistent parent can do this with fewer interventions than Director.

**First milestone.** Prove one Astra thread can choose two successive waves around a restart with zero Boat rentals and no remote writes. Only then connect real SWARM execution.

**Delivery.** Three repository PRs for relay, Board and kit. The kit remains owner-merged under `AGENTS.md`. This plan authorizes no implementation, rentals, pushes, deployments or configuration changes. Nathan chooses the pilot repo, destination, limits and launch. A blocked mission stays stopped until its specific cause is resolved.

---

## Product Contract

### Summary

Offer Mission alongside Director. Claude prepares the brief. Astra decides the next objective after seeing each result. Neon plans each wave, Opus 5.5 codes it, and a fresh Astra reviewer tests it. SWARM alone publishes verified changes. A separate final review checks the original goal end to end.

### Problem Frame

Director already adapts between waves. Its Claude routine reconstructs context on each wake. Nathan wants to keep product discussions in Claude Projects while testing whether one T3 parent can carry engineering judgment across a long run. Replacing Director now would remove the working comparison.

### Requirements

**Launch and authority**

- R1. Claude presents an explicit Mission card with the pinned brief, intended user, observable outcomes and proof, exclusions, repo, trunk, deploy implications, escalation rules, finite wave slots, deadline, per-wave limits and total VM creation and minute caps. Show the exact models. Only launch after owner approval. Include decision and final-review limits on the card.
- R2. Accept only a live `who: swarm` policy and the approved destination. Honor stricter machine and repository limits. Support an approved staging trunk or direct `main`, including explicit acknowledgement of auto-deploy where applicable. No PR fallback, promotion, force push or policy edits.
- R3. Keep Director and standalone SWARM behavior intact. Claude can inspect status and deliver steering. No routine Claude decision or wake is required between waves.

**Execution and evidence**

- R4. Astra 6.3 Persistent chooses one bounded objective at a time. Freeze its criteria before launch and map each to the original brief. Neon plans and replans. Claude Opus 5.5 High performs every coding pass, including first attempts, corrections and integration repairs. Fresh Astra 6.3 reviewers own wave and final QA. Never substitute a model silently.
- R5. Preserve SWARM stage verification and exact-commit evidence. Each successful wave may publish once. Mark the mission complete only when the integrated product passes every original criterion at the current approved tip, with cleanup confirmed.
- R6. After interruption, reconcile the original child, spend, remote SHA and outstanding resources before advancing. No duplicate wave, spend reservation or publication. Retain enough state to recover even if the parent thread becomes unavailable.

**Operator experience**

- R7. Show progress, remaining limits, current wave, latest verified SHA, steering receipt and stop reason on Board. Provide steer, pause, resume and stop through authenticated T3 controls reachable from Board. Report which decision will see a change.
- R8. Deliver a concise Claude handback on completion, an unresolved block or a decision outside the brief. Include evidence, changes already published, decisions, gaps, budget usage or reservations, cleanup and next action. Track receipt separately from delivery attempts.

### Key Decisions

- Separate experiment (session-settled: user-directed — chosen over replacing Director to preserve the comparison). Governs R3.
- SWARM only (session-settled: user-directed — chosen over adding SAFE and YOLO at launch to focus the pilot). Governs R2.
- Opus for all coding (session-settled: user-directed — chosen over Sonnet on first pass to evaluate the requested team consistently). Governs R4.

### Scope Boundaries

No Director migration, global model change, new hosted write API, automatic brief expansion, automatic production rollback or automatic edits to Claude Project knowledge. Keep optional GitHub follow-ups in the report. A failed final review can leave earlier verified waves on the approved branch. Start on a non-deploying trunk.

### Acceptance example

A brief asks for saved progress that survives reopening. Wave one saves correctly. Wave two changes onboarding and breaks restoration. Even if both wave reviews passed, final QA must reopen the product with saved data. With a follow-up review reserved, Astra may spend one remaining slot on the regression and repeat final QA. With no slots left, report the exact failed behavior and the landed commits as incomplete.

---

## Planning Contract

### Key Technical Decisions

- KTD1. **Let T3 schedule and Astra decide.** Use a durable `run-mission` v1 workflow. Continue the thread returned by the first structured Astra agent step. Between turns, use native `invoke` to wait for one child. The [upstream T3 guide](https://github.com/pingdotgg/t3code/blob/main/skills/t3-workflows/SKILL.md) documents both primitives. This avoids dependence on a chat agent having workflow-start tools or staying active during a rental. The local CLI reports 0.1.16. Prove installed behavior in U1 before advertising compatibility.
- KTD2. **Share the SWARM implementation.** Register `mission-wave` v1 and its parent together in `workflows/run-mission.ts` because invocation needs a definition handle. Generate the child from the same canonical SWARM body through the kit block sync mechanism. Keep `run-swarm` v4 registered unchanged and test parity. Separate names isolate routing, versioning and model choices. Only the child acquires the existing `repo-trunk` lock. Holding it in the waiting parent would deadlock.
- KTD3. **Keep one execution record.** Use transactional `T3.store` entries on one designated host, keyed by repository, trunk and mission ID. Keep the immutable brief at its approved commit. No second queue writer on `t3-state`. Store an active-owner claim, parent run and thread, revision, control requests, reserved budgets, child keys and IDs, evidence and receipts. Reject stale writes and conflicting launches. Loss of host storage requires manual reconciliation.
- KTD4. **Keep actions out of agent prose.** Astra returns a typed proposal to run a wave, request final QA, escalate or finish incomplete. Validate it against the immutable card. Use read-only parent and reviewer workspaces with no publication credentials. The trusted workflow controls spending and publishing. Use the existing SWARM model adapters with explicit Mission bindings, never the Persistent worker preset, which assigns coding to Astra and disallows Codex QA.
- KTD5. **Keep Board read-only.** The pinned Board and public kit MCP provide information. Board actions should open an authenticated T3 surface for the selected mission with the action ready for confirmation. If direct action links are unavailable, offer the exact non-secret control request to copy into T3 and show the resulting receipt. Confirm this interaction during the pilot. No credentials or mutation links in events.

### High-Level Technical Design

```mermaid
sequenceDiagram
  participant C as Claude Projects
  participant M as T3 Mission
  participant A as Astra parent
  participant W as SWARM child
  participant Q as Fresh final QA
  C->>M: Approved card and keyed launch
  loop While authorized
    M->>A: Brief, steering, evidence, remaining limits
    A-->>M: Next objective or final review
    alt Wave
      M->>W: Reserved slot and frozen criteria
      W-->>M: Verified publication or block
    else Final review
      M->>Q: Original criteria and pinned tip
      Q-->>M: Observations and verdict
    end
    M->>M: Commit result and check controls
  end
  M-->>C: Terminal report or escalation
```

**Control and recovery rules**

| Event | Durable action | Operator sees |
|---|---|---|
| Duplicate launch | Match ID and approved payload digest, return original run or reject mismatch | One run link |
| Steer | Compare revision and apply to next unreserved slot only, refuse if none remain | Revision and first affected slot |
| Escalate | Persist a question ID and await an authenticated in-scope answer before expiry. Changed authority needs a new approved card | Waiting for owner |
| Pause | Freeze new decisions and reservations, let committed wave settle | Pausing, then paused |
| Resume | Recheck owner, policy, time and spend, wake original run | Continuing or specific refusal |
| Child technically paused | Inspect child directly, retain claim and reconcile live VMs | Child ID, reason and recovery action |
| Stop or expiry | Deny new effects, cancel active tree, reconcile any in-flight push and cleanup | Stopping until reconciled |
| Unknown publish outcome | Inspect original run, candidate and remote history, never issue a second blind push | Landed, unlanded or needs inspection |
| Lost parent context | Rehydrate a new decision thread only after fencing the old one and reconciling the slot | Replacement recorded |
| Final review fails | Return failed criteria to Astra only with a spare wave and follow-up review reserved, otherwise close incomplete | Exact unmet outcomes |

A separate authenticated `mission-control` workflow writes commands while the parent is waiting. Check revision inside the reservation transaction, discard stale proposals and re-read controls inside retried side effects. A scheduled local reconciliation pass checks deadlines, stalled children and unresolved VM leases even when the parent is paused. It can stop or clean up, never choose work. Require a provider-enforced rental lifetime or equivalent verified independent limit before unattended use. A host outage can disable local timers.

---

## Implementation Units

### PR1: Relay routing for Mission in t3-relay

Waits on: No other PR. This companion ships independently. Exercise against captured fixture events before enabling the pilot.

### U1. Prove the lifecycle and isolate events

**Goal and dependencies.** R1, R3, R6, R8. Start here. Establish the native contract before building on it.

**Files.** In `t3-relay` use `src/relay.ts`, `src/enricher.ts`, `src/routing.ts`, `tests/relay.test.ts` and `tests/enricher.test.ts`. Keep the disposable probe outside installed production workflows.

**Approach.** In an isolated T3 environment use a no-op child and an Astra decision twice. Record sanitized identifiers and envelopes. Verify Claude Connect can start the parent by key and read its result. Verify the owner approval channel in U3 and show that the parent, planner and QA cannot write to source, publish or approve their own requests. Block enrollment if isolation fails. Check registration, structured returns, continuation, restart, cancellation and store transactions. Use resulting event identities in relay filtering before fan-out. Keep ordinary workflow routing unchanged. Route Mission progress only to Board, with deduplicated terminal and escalation notices to Claude. Resolve missing identity against live run metadata before dispatch. Treat unclassified Mission events as watch-only.

**Tests and exit evidence**

- Interrupt after child start. Recover the same run and thread, then reach decision two without a Claude wake. Confirm zero VM creates and pushes.
- Pause a child and cancel its parent. Confirm propagation, cleanup callback and visible terminal state.
- Replay delayed child events and duplicate completion. Observe one logical handback, no Claude chaining and normal Director wake behavior.
- Withhold a capability or identity. Block enrollment and record the incompatible host combination. Fixtures prove routing only. Preserve real host evidence separately.

### PR2: Mission progress in t3-board

Waits on: PR1 event contract for integration. This separate repository can develop against its fixtures.

### U2. Show operators what happened

**Goal and dependencies.** R7, R8. U1 event contract.

**Files.** In `t3-board` adapt `src/lib/ingest.ts`, `src/lib/relay-types.ts`, `src/components/MissionControl.tsx` and `src/components/EpicDetailSheet.tsx`. Add `src/__tests__/mission.test.ts` alongside `src/__tests__/swarm.test.ts`.

**Approach.** Project a parent card with child links and revisioned status. Apply KTD5. Exclude private briefs, raw prompts, credentials and logs. Distinguish requested controls from committed changes and show the last update time.

**Tests and exit evidence**

- Deliver events out of order and twice. One card retains the newest revision and correct child.
- Disconnect Board. The workflow can continue. Restore connectivity and verify a current snapshot corrects the display.
- Verify action targets preserve mission identity without conveying authority. Check on the real Board with U6, since ingestion fixtures cannot prove the operator flow.

### PR3: Mission in t3-boat-kit

Waits on: PR1 and PR2 reviewed companion SHAs for pinning. Kit work can proceed against U1 fixtures. Enable launch only with compatible installed companions and verified routing.

### U3. Freeze approval and enforce single ownership

**Goal and dependencies.** R1–R3, R6. U1. Define the Mission state and approval contract once.

**Files.** Add `workflows/shared/mission-state.ts`, `workflows/run-mission.ts` and `scripts/fixtures/mission/state.mjs`. Update `workflows/manifest.json`. Follow `workflows/save-queue.ts` conflict handling and the SWARM VM ledger.

**Approach.** Derive a stable launch key from repo, trunk and mission ID. Persist the digest of all approved inputs. Require a verifiable owner receipt bound to that digest, mission ID, destination and expiry before granting authority. Use a single owner confirmation in authenticated T3 if Connect cannot attest the approving human. A Claude message, payload flag or agent-issued signal cannot serve as proof. In that flow Claude submits a pending request and Nathan approves it once in T3. Consume the receipt atomically with the claim. Only an identical retry may recover the existing run. Validate the pinned brief, allowlist, model access, workflow versions, trunk, deployment policy, deadline and positive finite limits before any rental. Atomically claim the mission and record the authorized slots. Compare the expected tip at the child lock. If an unrelated run moved it, reassess the objective against the new tip before committing work. An owner claim across waves excludes a second Mission, while the existing trunk lock serializes individual publishes.

**Tests and exit evidence**

- Direct submission without approval, a modified card with a reused receipt or an agent answering for Nathan grants no authority and creates no VM.
- Concurrent duplicate requests return one owner. A changed digest, stale revision or conflicting mission cannot advance.
- An owner-only repo, missing provider, mismatched brief, unapproved destination, expired card or excessive cap yields zero rentals and writes to trunk.
- Restart between reservation and invocation. Reuse the same slot, key and reservation. A foreign key collision blocks for inspection.

### U4. Run the existing SWARM pipeline with Mission models

**Goal and dependencies.** R2, R4–R6. U3. Preserve the publication guarantees at kit baseline `71b3fa4`.

**Files.** `workflows/run-swarm.ts`, `workflows/shared/swarm-models.ts`, `workflows/shared/swarm-preflight.ts`, `workflows/shared/vm-ledger.ts`, `workflows/run-mission.ts`, `scripts/sync-workflow-blocks.mjs` and new `scripts/fixtures/mission/wave.mjs`. Retain `scripts/fixtures/swarm/completion.mjs` and `scripts/fixtures/swarm/recovery.mjs` as regression coverage.

**Approach**

1. Extract reusable SWARM sections as flat shared blocks. The sync parser forbids nested markers. Keep registration wrappers separate, preserve v4 names, steps and stored schemas, and retain prior versions if any change requires a bump. Follow `AGENTS.md` for inline code and sync.
2. Require an active matching reservation before a child can run, including direct starts. Bind its run ID before spend. Reserve full per-wave VM limits once, with no credit for unverified savings. Check live ownership, deadline, limits and cancellation inside each rental, restart and publication attempt.
3. Route `gemini-4-neon` to planning, `claude-opus-5-5` High to both worker roles, and `gpt-6.3-astra` High to fresh QA. Validate resolved selections even under local overrides. Preserve the non-Codex QA rule for standalone Persistent workers. Disable issue filing in Mission. Replace the legacy full-access QA checkout instructions for Mission. The trusted runner prepares an isolated pinned source tree without publish credentials and provides writable scratch space for builds and test data. Verify HEAD and clean source before and after. Apply equivalent isolation to planning and final QA.
4. Keep Refinery, full stage checks, bounded behavioral corrections and the single compare-and-swap push. Require `landed`, `qaPassed`, identical 40-character candidate, QA and published SHAs, plus exactly one valid observation and proof per criterion. Save publication evidence independently of `cleanupOk`. Retain unresolved VM IDs and fail `onEnd` for retry.

**Tests and exit evidence**

- Exercise initial, bounced and corrective slices, UI and systems QA with incompatible local defaults. Assert exact effective models and independent thread IDs. Confirm actual Boat provider selection in the pilot.
- Reject an unbound child, policy change, duplicate evidence, failed stage, stale SHA or moved trunk without a new push. Optional findings create no issues.
- Lose the push response, then fail VM destruction. Reconcile one published commit and retry cleanup only. Run the unchanged v4 fixtures and verify generated block parity.

### U5. Continue Astra and evaluate the whole goal

**Goal and dependencies.** R3–R6, R8. U3–U4.

**Files.** `workflows/run-mission.ts`, new `workflows/shared/mission-decisions.ts` and `scripts/fixtures/mission/loop.mjs`. Follow SWARM criterion validation and T3 continuation from KTD1.

**Approach.** Give the parent the original brief, steering applicable to the next unreserved wave, compact history, last debrief, remaining allowances and uncovered outcomes. Journal each decision and invocation under deterministic distinct names. Bound decision attempts and final reviews on the card, including repeated stale results. Reserve a final review before each repair and keep a review available after the last wave. Steering cannot change a frozen review or the final rubric. Rehydrate only when the prior thread cannot continue and its active work is accounted for.

Run final QA in a clean checkout at the verified remote SHA. Exercise original user paths, cross-wave interactions and regressions using the required browser, runtime, check or inspection proof. Re-read the tip before accepting evidence. A fresh reviewer can reject a product even if all wave checks passed. Store a terminal report once and retry only its delivery.

**Tests and exit evidence**

- Two waves show one parent thread, separate QA threads and a changed second objective justified by the first debrief.
- Reproduce the saved-progress example with and without a spare slot. Confirm passing wave tests alone cannot close the mission.
- Change tip mid-review, exhaust decisions, omit a proof or lose handback delivery. Never claim stale success or rerun code for a notification failure.

### U6. Make pause, recovery and cancellation reliable

**Goal and dependencies.** R6–R8. U3–U5 and U2 for end-to-end confirmation.

**Files.** `workflows/run-mission.ts`, `workflows/shared/mission-state.ts` and new `scripts/fixtures/mission/recovery.mjs`. Reuse the SWARM snapshot, VM ledger and cleanup paths.

**Approach.** Own the scheduled reconciliation workflow and verify independent rental expiry in this unit. Use the existing atomic VM ledger to include all concurrent leases and verifier reservations. Before create or restart, bind external lifetime to the smaller of the granted minutes and remaining deadline. If unsupported, block unattended operation. Implement the control table with authenticated owner commands, request IDs and expected revisions. Use durable waits with a fresh store read after wake. Bind controls to the original mission and reject scope, destination or spend changes. Record in-flight cancellation outcomes even if the parent has ended. Release the active claim only after every child, push and lease has a known disposition. Keep an actionable recovery record if automatic retries run out.

**Tests and exit evidence**

- Restart while waiting for an owner decision. Accept the matching authenticated answer once, reject stale or expired answers, and require fresh approval for increased authority.
- Simulate host loss immediately after parallel allocations. Independent lease expiry must keep aggregate runtime within the reservation.
- Race steering against reservation. Acknowledge the exact affected slot or report no remaining slot. Reject replayed, unauthorized and stale commands.
- Pause during build and restart T3. The current wave settles once and the next waits for explicit resume. A technical retry cannot override the pause.
- Stop during publication or expire while a child is paused. Check the remote SHA and provider inventory. Cleanup failure stays visible until independently verified. No orphan or double spend.
- Simulate unavailable state or a lost thread. Never start a competing owner. Confirm recovery with an actual interrupted pilot before unattended use.

### U7. Ship the opt-in launch and handback

**Goal and dependencies.** R1–R8. U1–U6.

**Files.** `claude/skill/SKILL.md`, `claude/project-instructions.md`, `claude/routine-prompt.md`, `mcp/src/catalog.ts`, `mcp/tests/mcp-roundtrip.test.ts`, `versions.json`, `scripts/fixtures/sync/workflows.mjs`, `.github/workflows/ci.yml`, `README.md`, `CHANGELOG.md` and new `MISSION-SETUP.md`.

**Approach.** Publish the card, read-only capability checks, control instructions and terminal report through the existing kit distribution path. Install the reconciliation workflow with the other definitions and verify scheduled execution against a paused fixture before enabling unattended launch. Pin compatible companions, update skill revision and record each change under Unreleased. Exclude Mission from generic queue recovery, even on delayed events. Leave existing routes available. The runbook must describe budget exhaustion, escalation, recovery, rollback and the pilot below.

**Tests and exit evidence**

- Round-trip the contract through MCP. A stale host refuses Mission with an upgrade explanation. Existing Director cards and recovery still work.
- In Claude Projects, approve once, close the chat and confirm no routine advances a Mission wave. Verify the actual handback can be read after reopening.
- Disable new Mission launches, drain or cancel active work, reconcile resources and retain workflow versions until all runs settle. Confirm Director remains usable.

---

## Verification Contract

Use the existing `.github/workflows/ci.yml` hygiene, sync, health, prune, Refinery, SWARM and MCP checks. Add the four Mission fixtures and companion suites. Require generated-block checks and exact-head QA under each repository's rules. Automated fixtures cannot establish provider access, real wake delivery or unattended recovery.

### Pilot sequence

1. **Zero rentals.** U1 on the target host. Record version, thread continuity, child ownership, cancellation and restart evidence. If unsupported, stop rollout and identify the minimum working version.
2. **Supervised staging.** With explicit spend approval, run two small waves on a disposable non-deploying SWARM trunk. Exercise steering, pause and restart. Verify the model actually used for every role, the visible Board and Claude receipts, remote history and zero remaining pilot VMs.
3. **Overnight trial.** Only after recovery and independent rental expiry are proven, approve a bounded mission with an absolute deadline and a morning report. Leave Claude closed. Confirm each original criterion from the resulting product.
4. **Compare with Director.** Use the same starting commit, brief, acceptance checks and budget on isolated equivalent targets. Compare completed outcomes, regressions, owner interventions, elapsed time, VM minutes, available provider usage and recovery. Count required owner decisions and recovery actions separately from scripted controls and voluntary steering. Compare interventions only for equivalent verified outcomes. Report stalled and incomplete attempts separately. Record missing measurements as unknown. The different model mix means this compares the two configurations as a whole.

---

## Definition of Done

Mission is opt-in and can be disabled independently. A successful pilot demonstrates two adaptive waves, recovery without duplicate effects, full-goal QA, an acknowledged handback and verified cleanup. A blocked pilot names its last safe commit and unresolved work. Keep Director available regardless of the outcome. Nathan decides whether to expand the experiment.
