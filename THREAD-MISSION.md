# Supervised thread-native Game Lab pilot

Choose **thread-native** explicitly in Claude. The existing workflow Mission, Director and SWARM still work. Review the [card and coordinator instructions](skills/mission-coordinator/SKILL.md) before saying Launch. A normal Persistent Astra parent on the Mini chooses optional Neon planning, Opus 5.5 High for known changes and [Persistent Astra for measurable iterations](skills/mission-hill-climb/SKILL.md). Fresh Astra High reviews the resulting SHA.

## Before enabling

- Use Node 24 or newer, a trusted clean checkout at `~/Projects/game-lab` on `main` at the exact approved `start` SHA with HTTPS origin, the pinned launcher at `~/t3boat-run/run-mcp.sh`, and a synced kit at `~/t3-workflow/repos/t3-boat-kit`. Check the T3 client, model catalog, permissions and project identity. Confirm the approved project has no concurrent writers. The command conservatively holds while writer workflows are active on the host.
- Install the matching Board and relay revisions before enabling delivery. Refresh the [Claude bootstrap](claude/project-instructions.md) and [routine](claude/routine-prompt.md) with manager revision 22. Verify the connector can launch the requested model with `runtimeMode: "full-access"` and `interactionMode: "default"` and look up the same request after an interrupted response. If unavailable, hold the pilot.
- Launch approves a `full-access` parent without per-command prompts. Supervision means candidate-only work within budget and deadline, no main or production push and human review before publication. Same-user processes can reach provider and Git credentials outside the command. Only run trusted code. Worker and candidate branches may create previews. Main can deploy to Vercel.
- For Jungle Swing, recheck the [saved candidate and original comparison](docs/plans/2026-12-19-thread-native-mission.md#pilot-and-rollout). Use a new ID. Regenerate missing Stage 3 evidence first. Include the reference, seed, viewport and all nine original scores in the review. Never assume a VM file survived.

## Operation

The manager launches once with the card. The parent follows the coordinator skill. State lives outside the checkout in `~/.local/state/t3-thread-missions/missions.db`. Keep proof files under a private directory there. Store only paths and short results in handbacks. The report is private and remains readable after the parent exits.

```sh
kit="$HOME/t3-workflow/repos/t3-boat-kit"
node "$kit/scripts/thread-mission.mjs" report "$mission_id"
```

Each mutation reads one JSON object from stdin with the latest revision and generation. Claim takes the card instead. The command checks the owner thread ID and binds task identities. The parent verifies actual provider receipts and proof. Baseline runs checks on the pinned input and creates a dedicated candidate ref only if absent. Refinery checks paths and the exact expected tip, tests in isolation and updates that ref conditionally. All attempts share one approved VM-minute pool. Destroy after each handback. Round elapsed time up to the next minute through confirmed cleanup. This is a conservative estimate, not a provider invoice. Use a fresh small VM for retries. There is no warm pool or separate retry allowance.

For intentional test contract changes, `integrate` accepts an optional `testContractChanges` array of exact files within the attempt’s paths at its base SHA, including tests added by earlier slices. Replay uses the saved list. Independent QA verifies the refinement.

- Yield after binding async workers or keep parent checks brief. Once core criteria appear met, run independent Mini QA (`role: "qa"`) before spending VM minutes on speculative polish.
- Never use T3’s shared `preview_*` browser during a Mission. Run headless scripts or delegate playtesting to Boat or isolated Mini QA worktrees.
- Reuse one scratch checkout under `~/.local/state/t3-thread-missions/<mission>/parent/`. Avoid duplicate `git archive` and `npm ci` copies. Stop dev servers and remove temporary checkouts promptly, before `complete` or exit.

## Checkpoints and evidence

Install the matching Board and Relay changes first. A stop or deadline after a verified integration reports **Stopped with progress** after cleanup. The record keeps the original stop reason, QA verdict and remaining criteria. A seed alone does not qualify. Existing terminal records stay unchanged.

New Boat allocations boot at approved main. The launcher records its sandbox ID before using the provider checkout to read the diff, materialize missing Git blobs and detach at the exact candidate. Checkout installs the EGL wrapper on fresh Linux Boat VMs with Chrome. Set `CHROME_BIN=/tmp/egl/chrome` directly. Verify the worker HEAD against the attempt base. Boat metadata still identifies the boot commit. If setup fails, inspect the reported stage and destroy or reconcile that same sandbox before replacing it. Never bypass origin, branch or SHA checks.

Append `--compact` after the ID to limit output to active attempts, last attempt, checkpoint and budget. For screenshots use the [coordinator evidence protocol](skills/mission-coordinator/SKILL.md#evidence-protocol). Example stdin for `collect` during a working attempt follows.

```json
{"id":"a3","generation":1,"revision":12,"task":"<bound task ID>","keep":["before.png","best.png","checks.json","work.patch"]}
```

Select regular PNG, JPEG, JSON, Markdown, text or patch files up to 8 MiB each. The command copies the named files into private kept storage, verifies hashes and returns a receipt path and new revision. For a provider 413, collect from the settled VM before teardown and pass only receipt paths and the missing work to a fresh child. If a transfer fails, retry collection while the source still exists. No task result is inferred from files alone.

Only the current attempt's disposable qa-temp PNG and JPEG files are eligible for automatic cleanup after a verified image receipt and handback. Cleanup records filenames, sizes and hashes. Subdirectories, links, historical captures, reports and retained originals stay untouched. If collection or archive verification fails, check the files manually.

## Recovery

Start with report. Never repeat an uncertain side effect blindly.

| Observed state | Action |
| --- | --- |
| Creating without a receipt | Check Boat inventory, launch receipt, creation time, main SHA and TTL. Only after matching the exact sandbox, use recover with id, sandbox and confirmedIdentity=true. Never infer ownership from main alone. If there is no matching VM, first confirm no command is running and the provider shows no orphan. |
| Dispatching | Look up the existing request. Bind its task and child. Never create a second task to check the first. |
| Integrating | Use replay. Refinery recognizes an already landed commit by parent, run, slice and worker trailers. After a stop or deadline only a matching remote landing can be recorded. |
| Confirmed absent effect | Only after checking live records and no in-flight command, use resolve with id, confirmedAbsent=true and reason. Uncertain creates retain the full time charge. |
| Destroying | Use confirm-gone after checking provider and links. Only if destruction actually failed and is idle, use retry-destroy with confirmedIdle=true. |
| Failed review | Fix only the gap, then repeat independent QA for the exact new SHA. Missing evidence cannot pass. |
| Parent replacement | Quiesce outstanding tasks, then have the owner parent issue takeover with the approved new parent ID. The generation changes. An unreachable parent needs operator recovery. Never spend from a duplicate thread. |

Use the authenticated parent conversation to pause, steer or stop. The parent handles task_cancel. Pending children stay visible until settled. An optional independent scheduler can run the following command every few minutes on the Mini with the same user and PATH, discarding private stdout. It never launches a replacement or rents a VM.

```sh
node "$kit/scripts/thread-mission.mjs" tick "$mission_id" >/dev/null
```

Tick checks a settled idle parent twice before sending one wake after ten minutes. It skips pending questions, live attempts and paused work. T3 send has no atomic idle check, so enable only under supervision. At deadline tick requests cleanup of known sandboxes. It cannot cancel delegated tasks by itself. Reconcile the remaining task receipts from the parent.

After the database exists, set the relay's `T3_NATIVE_MISSION_DB` to its absolute path and route the Game Lab project explicitly to the enriched Board and routine. Confirm one card under Game Lab and one terminal notification on the phone. The Board carries only sanitized progress. A synthetic native- group ID never names a real workflow.

## Validation and rollback

Run `node scripts/fixtures/mission/native.mjs` for offline checks including a local bare Git origin with fake provider commands. The December 19 bounded smoke exercised a real remote Persistent child, Chrome DOM measurement, synchronous result and cleanup. It did not exercise a full launch through Claude, async wake after parent exit, provider cancellation, service restart or phone delivery. Keep these as supervised rollout checks.

Disable new launches first. Stop or drain current work, confirm provider and link inventories, then disable ticks and relay projection. Retain candidates and private receipts. Never restart the same request in a different mode automatically.
