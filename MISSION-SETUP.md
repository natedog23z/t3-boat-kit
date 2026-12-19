# Mission v1 for SWARM

Mission is an opt-in experiment for one trusted T3 host. Brainstorm in Claude Projects, approve a bounded objective, and let Astra choose the next wave from the previous result. Director stays available. A Mission never advances Director or writes its queue.

**Every successful wave pushes directly to the GitHub default branch.** An incomplete mission can leave working changes there. Choose an isolated repository with a non-deploying default branch for the first pilot. Check the hosting provider's actual deployment rules separately. The kit's `deploy-on-merge: no` policy cannot prevent an external service from deploying a push.

## Before enabling

1. Complete [the regular kit setup](./SETUP.md). Verify T3 0.1.16 or later, Workflows enabled, and a registered project whose Git origin matches the target repo. Check [the manifest](./workflows/manifest.json) against the installed host. `workflows/run-swarm.ts` registers standalone `run-swarm` v4 plus `run-mission` v2, `mission-wave` v2 and v1 controls and reconciliation. Leave older versions installed while runs need them.
2. Require valid `AGENTS.md` merge rules on the live default branch with `who: swarm`, `deploy-on-merge: no` and a pinned `verify` command. Boat must clone that same default branch. A staging trunk works if it is already the default. Check branch protection and existing work before submitting. For T3 forks, set `qa-isolation` to a separate `T3CODE_HOME` or `--base-dir` that cannot touch the live app. Stop if the policy, target or branch differs. Never change settings to make a launch pass.
3. Confirm access to every model below, including Opus on Boat. Mission fixes these roles independently of local model preferences. Do not use standalone SWARM's Persistent worker preset.
4. Load `t3-claude-manager` revision 19 or later and the [project bootstrap and routine](./claude/README.md) from the same kit revision. Verify that the installed relay and deployed Board understand Mission. Explicitly map the T3 project to its Claude routine and enriched Board target. Only the parent terminal wake should reach Claude. Test this with a non-spending run before the pilot.
5. Use a trusted Mac, trusted connectors and a reviewed repo. Local QA runs commands in writable worktrees. Agent instructions, Git checks and T3 questions are operational safeguards. They do not isolate local account credentials or cryptographically verify who answered a question. Anyone able to start `run-mission` can authorize VM spend and verified pushes to the default branch. Restrict workflow starts to trusted callers. T3 does not verify a Claude reply. Review connector permissions and keep **T3 pending request** under human control on the enrolled host. Do not enroll a shared or untrusted host.

| Job | Model and setting |
|---|---|
| Decide the next objective | Astra 6.3 Persistent |
| Plan the wave and corrective stages | Neon High |
| Build and repair | Claude Opus 5.5 High |
| Verify the candidate | Fresh Astra 6.3 High |
| Test the original goal across waves | Fresh Astra 6.3 High |

### Check peer links before renting a worker

Run `~/t3boat-run/run-mcp.sh doctor` on the enrolled host. Confirm that `linkedEnvironments` passes. Zero linked environments is normal when idle. On T3 Code 0.1.16 and later, check `t3 policy show` and `t3 environment list --json` against the same T3 home. If doctor still asks for the old Labs flag, check which t3boat checkout the launcher uses and compare its revision with [versions.json](./versions.json). A successful doctor check verifies local readiness. Only a live worker can confirm remote pairing and model access.

### Host enrollment

Only after the owner authorizes enabling Mission, create the empty marker on the designated Mac as its normal user.

```sh
mkdir -p ~/.config/t3-workflow
touch ~/.config/t3-workflow/mission.enabled
```

Reload the installed workflow definitions after changing the marker. With the default workflow directory, touching `~/.t3/workflows/run-swarm.ts` tells the T3 file watcher to reload it. Check the workflow list and confirm the enrolled host runs `mission-reconcile` every minute. The marker enables the feature for the host. Approve launches in Claude and controls in T3.

## Launch a Mission

Ask the repo's Claude Project to prepare a **Mission Launch Card**. Supply a committed, nonempty UTF-8 brief of at most 32,000 bytes. Include the intended user, observable goal, boundaries, examples, decisions to escalate and what to preserve. Pin it to a full commit SHA. The card's checklist must cover the entire goal. Each ID must be unique and use 1–64 letters, digits, hyphens or underscores. Use `browser` for real web interaction, `runtime` for other behavior, `check` for automated assertions, and `inspection` for directly reviewable artifacts.

Example input for `run-mission` follows. Replace all example identities, the SHA, the deadline and the budgets. The example grants no authorization.

```json
{
  "project": "example-project",
  "repo": "example/save-lab",
  "missionId": "restore-session-01",
  "trunk": "swarm-trunk",
  "briefPath": "docs/restore-session.md",
  "briefSha": "0123456789abcdef0123456789abcdef01234567",
  "goal": "Restore the last saved session after reopening. Keep the existing sign-in and account model.",
  "acceptanceCriteria": [
    { "id": "save", "text": "Saving shows a confirmation for the current session.", "proof": "browser" },
    { "id": "restore", "text": "Reopening restores the saved changes and the active view.", "proof": "browser" }
  ],
  "deadlineAt": "2027-01-12T03:00:00Z",
  "maxWaves": 3,
  "maxStages": 3,
  "maxWorkers": 1,
  "vmSize": "small",
  "maxVmCreates": 9,
  "maxVmMinutes": 270,
  "waveVmCreates": 3,
  "waveVmMinutes": 90
}
```

- Choose a unique `missionId` of 1–40 lowercase letters, digits or hyphens, starting with a letter. Use a future ISO timestamp with timezone.
- Allow 1–32 waves including repairs, 1–16 stages per wave and 1–6 workers per stage. Use `small` or `medium` within the host ceiling. Each wave reserves 1–50 VM creates and 10–1,440 aggregate VM minutes. Include verifiers. Aggregate VM minutes and elapsed wall time differ when workers run in parallel.
- Within a wave, new workers share available minutes. With later stages planned, the scheduler leaves one extra share for reuse when possible. Parked workers need their original full lifetime reservation. If they cannot fit together, T3 runs smaller batches and recalculates after parking. A worker that cannot fit alone still blocks the wave. Unreserved Mission minutes cannot override a wave limit.
- A reservation consumes the full wave allowance up front. Treat remaining counts as unreserved capacity. Never infer exact cost from them. A third slot can cover a repair, but the parent can use it earlier if needed.
- Review the goal, source, destination, models and limits in Claude. Reply **Launch** to authorize that exact card through T3 Connect. Work can start immediately without another T3 prompt. Any change requires a new card, ID and Launch.
- Keep the parent run ID. On an uncertain response, use Workflow runs `list` and `read` with the original key `<lowercase-owner/repo>:mission:<missionId>`. Reuse a key only with identical input. Never start `mission-wave` directly.

## Observe and control

T3 owns the execution record. The Board card shows progress, remaining reservations, steering revision and verified SHA as snapshots arrive. Use the parent in T3 for private details. Each published wave must pass SWARM verification at its candidate SHA. The first blocked wave stops the mission. Final QA separately exercises the original criteria in a fresh local worktree. A failed final check can use one remaining repair wave and a fresh review if authorized capacity remains.

In Board's Mission detail, choose a control and copy the request. Review it before pasting into `mission-control` on the same T3 host. Confirm in T3. A copied request has no effect by itself. Example input follows.

```json
{
  "repo": "example/save-lab",
  "missionId": "restore-session-01",
  "action": "steer",
  "expectedRevision": 3,
  "requestId": "be3492d53c854f1aae91d02becaf1d60",
  "text": "Prioritize restoring the active view before refining confirmation text."
}
```

Use a fresh request ID per operation. Retry only the identical request with its original ID. Read `accepted`, `revision` and `message`. For a stale revision refresh the parent and reconsider the action before issuing another request. Never put credentials in steering or copy a child token.

- **Steer** supplies up to 2,000 characters of direction for the next unreserved wave, within the original scope. The receipt identifies the first eligible wave. It cannot rewrite the frozen criteria.
- **Pause** lets the committed wave settle and holds the next decision. **Resume** clears the requested pause. A technical failure in a child needs separate inspection in T3.
- **Stop** requests cancellation. For immediate operator cancellation, use T3's native cancel on the parent. Check any in-flight publication and outstanding leases before reporting that work stopped. Never force-stop hidden agent threads.

## Handback and recovery

Claude reads the parent result through Workflow runs `read`. If the notification is missing, retrieve the same report directly and inspect project routing and relay delivery. Never relaunch work to redeliver a report. Record the actual receipt separately from the attempt.

1. Check `cleanupPending`, `pendingCandidate` and `childRunId` for unresolved effects. Review `history`, each wave's compare URL, its matching candidate, QA and published SHAs, and its cleanup status. Mission keeps follow-ups in the report and does not file issues.
2. Require `outcome: complete`, passing `finalQa` evidence for every original criterion and a matching remote tip before declaring the current product verified. If the tip moved, report the exact verified SHA separately.
3. On a block, cancellation, incomplete result or escalation, report the reason, any owner question, prior pushes and unverified criteria. A terminal stop requires a newly approved card to pursue additional work. No automatic revert or PR fallback occurs.
4. After an interruption, inspect the original parent and child, remote history, T3 cleanup status and actual Boat inventory. A push can succeed before its receipt returns. Resolve unknown effects before retrying. Preserve failed cleanup records and verify each pilot VM is gone. Do not clear locks or delete state to force progress. Paused and waiting runs can defer kit sync and host pruning.

**Before unattended use**, demonstrate a supervised two-wave run, continuing Astra context after interruption, working controls, observed Claude handback and zero residual pilot VMs. Verify independent provider expiry for both new and resumed VMs with explicit rental approval. The local deadline checker cannot act while the Mac is offline. Keep the pilot supervised until that evidence exists. Compare with Director at an equivalent starting SHA, scope and budget. Record achieved outcomes, interventions, elapsed time, VM minutes and failed recoveries.

**Disable** by withholding new launches, draining or cancelling active parents and checking cleanup first. Remove only the enrollment marker and reload the definitions. Verify that the periodic check is no longer scheduled. Keep the workflows and state available for any unresolved recovery.
