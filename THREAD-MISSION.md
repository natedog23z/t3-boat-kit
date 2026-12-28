# Thread-native Mission

One coding engine for every enrolled repo. A persistent parent thread on the Mini decides what to do next. A deterministic command holds the budget, scope, QA gate and landing. Review the [card and coordinator instructions](skills/mission-coordinator/SKILL.md) before saying Launch. Neon plans, Opus 5.6 codes on Boat, Neon reviews the code while Codex tests the browser, and [Astra iterates against a score](skills/mission-hill-climb/SKILL.md) when a goal is measurable.

`run-epic` and `run-swarm` stay available until Missions are validated live.

## Before enabling

- Use Node 24 or newer, the pinned launcher at `~/t3boat-run/run-mcp.sh`, and a synced kit at `~/t3-workflow/repos/t3-boat-kit`. Check the T3 client, model catalog and permissions.
- Each repo needs a T3 project whose checkout is clean, on the card’s branch, with HTTPS origin `https://github.com/<owner>/<name>`. The command finds the path through the card’s projectId. A clean checkout that is only behind catches up at claim. The repo must also be attached to the Boat environment.
- Set [`## Merge rules`](#merge-rules) on the default branch.
- Install the matching Board and relay revisions before enabling delivery. Refresh the [Claude bootstrap](claude/project-instructions.md) and [routine](claude/routine-prompt.md) with manager revision 25. Verify the connector can launch the requested model with `runtimeMode: "full-access"` and `interactionMode: "default"` and look up the same request after an interrupted response.
- Launch approves a `full-access` parent without per-command prompts. Same-user processes can reach provider and Git credentials outside the command. Only run trusted code, and keep GitHub branch protection on repos that matter. Worker and candidate branches may create previews.
- Schedule [`tick --all`](#controls-and-tick) so unattended Missions finish CI waits, wake a quiet parent and expire on time.

### Merge rules

`AGENTS.md` on the live branch decides what `publish` may do. The card can only be stricter. A missing or malformed section counts as `owner-only`, and its other keys are ignored.

| `who` | Allowed `publishMode` |
| --- | --- |
| `owner-only` | `candidate`, `pr-safe` |
| `parent` | the above and `pr-auto` |
| `swarm` with `deploy-on-merge: no` and `verify:` | the above and `trunk` |

- `verify` is the command every slice must pass. Without it the command runs `npm ci` and the `check`, `test` and `build` scripts that exist, and refuses the claim if there are none.
- `verify-location` is `boat` or `local`. The default is `boat` for PR modes and `local` otherwise. Under `boat` the command runs in its own worktree on a live worker VM, so repo code never runs on the Mini. No VM exists at `baseline`, so the first integration verifies the starting commit along with its slice.
- `prepare` installs dependencies on Boat. The default is a frozen install from the lockfile. Under `local` make `verify` self-contained.

### Models

Set `missionModels` in `~/.config/t3-workflow/local.json` to change any role. Each entry is `[provider, model, option, value]`. Omitted roles keep these defaults, and an invalid entry prints a warning and keeps its default.

```json
{
  "missionModels": {
    "parent": ["codex", "gpt-6.3-astra", "reasoningEffort", "persistent"],
    "plan": ["antigravity", "gemini-4-neon", "thought_level", "high"],
    "code": ["claudeAgent", "claude-opus-5-6", "effort", "high"],
    "hill": ["codex", "gpt-6.3-astra", "reasoningEffort", "persistent"],
    "review": ["antigravity", "gemini-4-neon", "thought_level", "high"],
    "browser-qa": ["codex", "gpt-6.3-astra", "reasoningEffort", "high"]
  }
}
```

A Mission keeps the roster it was claimed with. The command refuses a parent thread on any other model or effort. Launch the parent with the same model you configure here.

## Operation

The manager launches once with the card. The parent follows the coordinator skill. State lives outside the checkout in `~/.local/state/t3-thread-missions/missions.db`. Keep proof files under a private directory there. Store only paths and short results in handbacks. The report is private and remains readable after the parent exits.

```sh
kit="$HOME/t3-workflow/repos/t3-boat-kit"
node "$kit/scripts/thread-mission.mjs" report "$mission_id"
```

Each mutation reads one JSON object from stdin with the latest revision and generation. Claim takes the card instead. The command checks the owner thread ID and binds task identities. The parent verifies actual provider receipts and proof. One Mission runs per repo and branch, and different repos run concurrently. An active `run-epic` or `run-swarm` on the same repo blocks a Mission. Baseline runs checks on the pinned input and creates a dedicated candidate ref only if absent. Refinery checks paths and the exact expected tip, tests in isolation and updates that ref conditionally. All attempts share one approved VM-minute pool. Integrate each handback before destroying its VM, then destroy promptly once it lands or you give up on it. Round elapsed time up to the next minute through confirmed cleanup, capped at the VM's TTL because the provider parks it then. This is a conservative estimate, not a provider invoice. Use a fresh small VM for retries. There is no warm pool or separate retry allowance.

For intentional test contract changes, `integrate` accepts an optional `testContractChanges` array of exact files within the attempt’s paths at its base SHA, including tests added by earlier slices. Each `integrate` must list them again. Replay uses the saved list. The code review verifies the refinement.

When Refinery rejects a slice and the candidate has not moved, the attempt goes back to `returned`. The error and `lastReject` in the report give the verdict, violations, files and failing command. Retry `integrate` with corrected `testContractChanges`, or have the same worker push a fix on its live VM and `return` the new SHA. After its VM is gone the commit can be retried but not replaced. `return` checks that the worker commit is the pushed tip of its branch.

- Yield after binding async workers or keep parent checks brief. Once the goal appears met, start the first QA round before spending VM minutes on speculative polish.
- Never use T3’s shared `preview_*` browser during a Mission. Run headless scripts or delegate playtesting to Boat or isolated Mini QA worktrees.
- Reuse one scratch checkout under `~/.local/state/t3-thread-missions/<mission>/parent/`. Avoid duplicate `git archive` and `npm ci` copies. Stop dev servers before `publish`.

## QA and publication

`review` always judges the candidate. `browser-qa` joins it when the card has `touchesUi: true`. Both run at once on the same SHA. A candidate judged by every required reviewer is one round. A `missing` verdict repeats that reviewer without using a round.

| Result | Next |
| --- | --- |
| No blocker or major | Gate passes |
| Blocker or major in round 1 or 2 | Fix on Boat, integrate, review the new SHA |
| Round 3 without a blocker | Gate opens capped. Remaining major and minor findings become GitHub issues |
| Round 3 with a blocker | Ends as `qa-p0-blocker`. The candidate stays and nothing is published |

`publish` lands exactly the SHA that passed. It is safe to repeat after any interruption.

| `publishMode` | Effect | Ends as |
| --- | --- | --- |
| `candidate` | Keeps `t3-thread/<id>/candidate` | `complete` |
| `trunk` | Compare-and-swap push onto `start` | `landed` |
| `pr-safe` | PR from `mission/<id>`, green CI, owner merges | `ready-for-owner` |
| `pr-auto` | Same PR, then a squash merge pinned to that head | `merged` |

- Every reported check must pass, not only required ones. A PR with no checks for three minutes counts as ready in `pr-safe` and never merges in `pr-auto`.
- The policy is read again right before a merge. If it was tightened, the green PR is left as `ready-for-owner`.
- A moved trunk, a conflicting or outdated PR, or a PR head this Mission did not push ends as **Stopped with progress** with the reason in `publishFailure`. Updating the branch would land a commit QA never saw.
- `publish` waits up to four minutes for CI. After that `tick` finishes it, up to two hours past the start of publication or until the deadline, whichever is later.

When a Mission ends, the command removes its `parent/` checkout, every `qa-temp/`, and its Refinery run clone. After `landed`, `merged` or `ready-for-owner` it also deletes the `t3-thread/<id>/` branches. A `candidate` result and every stopped Mission keep theirs. Kept receipts and the record always stay.

## Checkpoints and evidence

Install the matching Board and Relay changes first. A stop or deadline after a verified integration reports **Stopped with progress** after cleanup. The record keeps the original stop reason, QA verdict and remaining criteria. A seed alone does not qualify. Existing terminal records stay unchanged.

New Boat allocations boot at the approved trunk commit. The launcher records its sandbox ID before using the provider checkout to read the diff, materialize missing Git blobs and detach at the exact candidate. Checkout installs the EGL wrapper on fresh Linux Boat VMs with Chrome. Set `CHROME_BIN=/tmp/egl/chrome` directly. Verify the worker HEAD against the attempt base. Boat metadata still identifies the boot commit. If setup fails, inspect the reported stage and destroy or reconcile that same sandbox before replacing it. Never bypass origin, branch or SHA checks.

Append `--compact` after the ID to limit output to active attempts, last attempt, checkpoint and budget. For screenshots use the [coordinator evidence protocol](skills/mission-coordinator/SKILL.md#evidence-protocol). Example stdin for `collect` during a working attempt follows.

```json
{"id":"a3","generation":1,"revision":12,"task":"<bound task ID>","keep":["before.png","best.png","checks.json","work.patch"]}
```

Select regular PNG, JPEG, JSON, Markdown, text or patch files up to 8 MiB each. The command copies the named files into private kept storage, verifies hashes and returns a receipt path and new revision. For a provider 413, collect from the settled VM before teardown and pass only receipt paths and the missing work to a fresh child. If a transfer fails, retry collection while the source still exists. No task result is inferred from files alone.

Only the current attempt's disposable qa-temp PNG and JPEG files are eligible for automatic cleanup after a verified image receipt and handback. Cleanup records filenames, sizes and hashes. Subdirectories, links, reports and retained originals stay until the Mission ends. If collection or archive verification fails, check the files manually.

## Recovery

Start with report. Never repeat an uncertain side effect blindly.

| Observed state | Action |
| --- | --- |
| Creating without a receipt | Check Boat inventory, launch receipt, creation time, trunk SHA and TTL. Only after matching the exact sandbox, use recover with id, sandbox and confirmedIdentity=true. Never infer ownership from the trunk SHA alone. If there is no matching VM, first confirm no command is running and the provider shows no orphan. |
| Dispatching | Look up the existing request. Bind its task and child. Never create a second task to check the first. |
| Returned with `lastReject` | The candidate is unchanged. Fix or retry as above, or fail the attempt and destroy its VM. |
| Integrating | Only an interrupted or unresolved landing stays here. Use replay. Refinery recognizes an already landed commit by parent, run, slice and worker trailers. After a stop or deadline only a matching remote landing can be recorded. Under `verify-location: boat` a replay needs a live worker VM. |
| Publishing or awaiting CI | Repeat publish, or let tick continue. It reads origin and GitHub before every effect. |
| Confirmed absent effect | Only after checking live records and no in-flight command, use resolve with id, confirmedAbsent=true and reason. Uncertain creates retain the full time charge. For a create, any untracked VM blocks this until 15 minutes past the TTL. |
| Destroying | Use confirm-gone after checking provider and links. It checks only this attempt's sandbox and environment, so unrelated VMs do not block it. Only if destruction actually failed and is idle, use retry-destroy with confirmedIdle=true. |
| Failed review | Wait for every required reviewer, fix only the gaps, then review the exact new SHA. Missing evidence cannot pass. |
| Parent replacement | Quiesce outstanding tasks, then have the owner parent issue takeover with the approved new parent ID. The generation changes. For an unreachable parent use [operator recovery](#operator-recovery). Never spend from a duplicate thread. |

### Operator recovery

Only the owner uses these, and only when the parent thread is dead or unreachable. They need no parent thread ID, revision or generation. First confirm in T3 that the old parent and any Mission command are not running, and cancel remaining delegated tasks.

To end the Mission and unblock the next one on that repo:

```sh
echo '{"confirmedOperator":true,"reason":"parent thread deleted"}' |
  node "$kit/scripts/thread-mission.mjs" abandon "$mission_id"
```

A publication that already landed is recorded as landed instead. Otherwise it records the stop, destroys and confirms each held VM, records a landing that already reached the candidate ref and fails the remaining attempts. The Mission ends as **Stopped with progress** when a verified integration exists, otherwise as cancelled. If a VM cannot be confirmed gone, the command names it and exits 1. Resolve it, then repeat the same command. It never guesses the owner of a VM from an unacknowledged create. Destroy a listed match yourself, or wait until 15 minutes past the TTL if only untracked VMs are listed.

To continue in a new parent thread on the same model instead, before any stop or deadline:

```sh
echo '{"confirmedOperator":true,"parent":"<new parent thread ID>"}' |
  node "$kit/scripts/thread-mission.mjs" takeover "$mission_id"
```

This works with attempts still live. The new generation fences them, so the new parent can only fail, resolve, replay or destroy them before reserving fresh work. Pushed worker branches stay on origin.

### Controls and tick

Use the authenticated parent conversation to pause, steer or stop. The parent handles task_cancel. While paused or blocked, a finished worker can still return and its VM can be destroyed. Reserve, dispatch, integrate and publish wait for resume. Pending children stay visible until settled. Run one [LaunchAgent](SETUP.md#optional-mission-tick) for the whole Mini. It never launches a replacement or rents a VM.

```sh
node "$kit/scripts/thread-mission.mjs" tick --all
```

It visits every unfinished Mission, continues past a failure and prints one JSON summary with phase or error per Mission. Use `tick "$mission_id"` for a single one.

Tick checks a settled idle parent twice before sending one wake after ten minutes. It skips pending questions, live attempts and paused work. T3 send has no atomic idle check. Tick also finishes a publication that has been quiet for five minutes. At deadline tick requests cleanup of known sandboxes and fails their attempts once each VM is gone, so an expired Mission can finish without its parent. It cannot cancel delegated tasks by itself. Mini tasks, unresolved landings and creates without a receipt still need the parent or operator `abandon`.

`sync.mjs` refuses to update the kit until every Mission in the database is terminal.

After the database exists, set the relay's `T3_NATIVE_MISSION_DB` to its absolute path and route each project explicitly to the enriched Board and its routine. Confirm one card under the right repo and one terminal notification on the phone. The Board carries only sanitized progress. A synthetic native- group ID never names a real workflow.

## Validation and rollback

Run `node scripts/fixtures/mission/native.mjs` for offline checks. They use a local bare Git origin, the real command and Refinery, and fake T3, Boat and GitHub commands. The December 19 smoke exercised a real persistent child, browser measurement and cleanup on one repo. Multi-repo claims, concurrent reviewers, verification on Boat, real PRs and overnight chaining have not run live yet. Validate each on a low-risk repo first, starting with `candidate`.

Disable new launches first. Stop or drain current work, confirm provider and link inventories, then disable ticks and relay projection. Retain candidates and private receipts. Never restart the same request in a different mode automatically. A record from the earlier single-QA kit still opens. Its passing review counts as round one.
