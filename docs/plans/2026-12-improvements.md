# t3-boat-kit improvements plan

**Status:** approved by the owner on 2026-12-08. No slice has started; each one launches on the owner's go.
**Source:** the 2026-12-08 friction log (six epics in one day) and the reviews that followed.
**Read against:** `t3-boat-kit` 29dc5faf (v2026.12.4), `t3boat` 483b470c, `t3-relay` 05697bb4, and the Boat docs (limits, stop, resume).

## What this plan fixes

The day lost about five hours to two causes: parents that stalled without anyone noticing, and Boat limits that showed up as hangs. The rest was rework from rules that lived only in prose. Each row is one principle and the slices that encode it.

| # | Principle | Slices |
| --- | --- | --- |
| 1 | Compare what a parent claims with live state; never rely on a wake arriving. | K1, R1, K2 |
| 2 | A limit must show as a clear blocked line with a retry time, and idle VMs must not hold slots. | B1, K3 |
| 3 | Each shared thing has one writer, checked across the whole wave. | K4, K6 |
| 4 | Mechanical checks are run by a script, not by reading prose. | K6 |
| 5 | The brief is one committed file, passed whole to every child. | K5 |
| 6 | A claim counts only at the head SHA it was checked on. | K7 |
| 7 | Human-only steps are found at plan time and split out. | K4, K5 |

## Decisions made

| # | Decision | Choice |
| --- | --- | --- |
| 1 | Backstop for total silence | A synthetic `relay.tick` event from t3-relay. |
| 2 | Builder VM after push | Park at push, resume for a fix round, destroy at the final verdict. |
| 3 | Boat plan | Assume the $20 plan (100 concurrent, 12 starts a minute, 60 an hour, 200 a day). No check. |
| 4 | QA proof | Not required. The verdict is text; screenshots are optional and stay local. |
| 5 | Mechanical checks | One preflight script, run by each parent as its first action. |
| 6 | Scope | All four releases, straight through. |
| 7 | Home for this plan | A docs-only PR to the kit: `docs/plans/2026-12-improvements.md`. |

## Order

All four releases are approved to run straight through, with no checkpoint between them.

Kit slices share files (`manager-bot.md` and the four skills), so they run one at a time, in the order below, one PR each. R1 and B1 are in other repos and can run alongside K1.

| Release | Slices | Result |
| --- | --- | --- |
| 1 | K1, R1, K2 | A stalled parent is caught within about 30 minutes without a human. |
| 2 | B1, K3 | A Boat limit shows as a blocked line with a retry time; idle VMs free their slots. |
| 3 | K4, K5, K6 | Overlaps, missing models and partial briefs are caught at epic start. |
| 4 | K7, K8 | Fewer QA rounds. |

Each release ends with a kit tag and a `GROKBOT_SYNC.md` sync to every bot.

## Slices

### K1. Relay phase check

- **Repo and files:** kit. `grokbot/relay-routine.md` (rules 3 and 7), `grokbot/manager-bot.md` (Launch flow step 4), the STATUS format line in each skill.
- **Change:** on every in-scope event for a tagged parent, its child or its PR, the relay compares the latest STATUS phase with live state before it decides to skip. This replaces the "Stall" bullet, whose "no PR watch" condition excused the exact stalls we had. Rule text:

  > Phase check. It is a mismatch when the live fact has held for 10+ minutes (host or GitHub timestamps) and:
  > - `ci`: every check on the PR head is complete, or the head differs from the SHA the status names.
  > - `qa`: the QA child has settled, or a verdict comment exists for the head.
  > - `build` / `pr`: the builder child has settled or the head moved, with no newer status.
  > - `ready-to-merge`: the PR is merged or closed, with no `cleanup` or `done` line.
  > - `blocked`: the stated need is met (the `retry-at` time passed, the question was answered).
  > - any phase: the parent is not running, has no running child, no pending question and no `done` line.
  >
  > An armed PR watch never excuses a mismatch. Wake `MISMATCH` once per (thread, phase, head SHA, kind). If it still holds on an event 20+ minutes later, wake `PERSISTING` once.

- **Who acts:** the relay stays watch-and-alert only. On `MISMATCH` the manager bot nudges the parent once; on `PERSISTING` it wakes the owner.
- **Also:** a `blocked` STATUS line carries `retry-at <time>` when the blocker clears by itself (a rate limit, a quota reset).
- **Done when:** the PR carries a scenario table (each Dec 8 stall gives `MISMATCH`; pending checks, a running QA child and a 5-minute-old fact each give skip), and the synced routine returns those outcomes in a test channel.

### R1. `relay.tick` in t3-relay

- **Repo and files:** t3-relay. `src/relay.ts`, `src/config.ts`, `tests/relay.test.ts`, `README.md`, `docs/routing.md`.
- **Change:** the relay sends a synthetic `relay.tick` event every 30 minutes to each target that had an event forwarded in the last 6 hours. Both values are configurable, and an interval of 0 turns it off. The body uses the existing format and lists the project IDs seen in that window. An idle target gets no ticks.
- **Done when:** tests show a tick queued for an active target and none for an idle one, with signing and headers unchanged.

### K2. Tick wiring and parent rules

- **Repo and files:** kit. `grokbot/relay-routine.md` (a rule for `relay.tick`), `versions.json` (t3-relay pin), the "end your turn, never poll" lines in the skills. Depends on K1 and R1.
- **Change:** on `relay.tick` the routine runs the K1 phase check over every running tagged parent in scope and wakes only on `MISMATCH` or `PERSISTING`. There is one rule with two triggers. This covers the case where no event fires at all, including a dead parent.
- **Parent side:** "never poll" becomes "never loop; one timed recheck during `ci` or `blocked` is fine". A parent posts a STATUS line before any long or destructive cleanup, and `blocked: quota` on a model quota error.
- **Done when:** with no other events arriving, a parent left in `ci` on a green head is flagged by the next tick.

### B1. t3boat: return the retry time, park on demand

- **Repo and files:** t3boat. `src/boat.ts`, `src/pacing.ts`, `src/sandboxes.ts`, `src/index.ts`, tests, README and its skill.
- **Change:**
  1. When Boat answers a create or resume with a full start or concurrency limit, t3boat waits once if the retry time is within 60 seconds. Otherwise it fails at once and returns Boat's `nextStartAt`. Today it makes 8 attempts with pauses up to 30 seconds, which is the 3-minute hang.
  2. The client-side start pacer follows the same rule: wait at most 60 seconds, then fail with the next free time. Its defaults stay at the $20 plan, and the environment overrides stay.
  3. A new `boat_sandbox_park` tool (and CLI command) stops a sandbox now through Boat's stop call, waits for it to finish, and reports a refused stop. A stopped sandbox keeps its disk and does not count toward concurrency. The existing resume tool brings it back.
- **Done when:** fake-Boat tests show an hourly-limit create returning in under 5 seconds with a time, and a parked sandbox resuming with its link restored.

### K3. VM lifecycle and capacity rules

- **Repo and files:** kit. The VM sections of `cloud-epic-workflow` and `boat-project-lead`; `grokbot/run-brief-template.md` (section 2); `START-HERE.md` (prerequisites); `versions.json` (t3boat pin). Depends on B1.
- **Change:**
  - A builder's VM is parked at push, resumed for a fix round and destroyed at the final verdict. This replaces "keep alive until the final QA verdict".
  - When a create or resume fails with a retry time, the parent posts `blocked: capacity; retry-at <time>` and ends its turn. It never retries in a loop.
  - Builders never start databases or containers; tests that need them run in CI.
  - The kit states that it assumes the $20 Boat plan and lists that plan's limits.
  - The disk rule in the local skill (clean under 20 GB free, stop under 15 GB) also applies to the cloud workflow, because QA worktrees live on the Mac in both.
  - The run brief names a `fallbackModel` (default `none`). On a quota error the parent switches only to that model.
- **Done when:** the skills carry these rules and no line still says to keep a VM alive through QA.

### K4. Queue file and single-writer rules

- **Repo and files:** kit. `grokbot/run-brief-template.md` (section 3); `grokbot/manager-bot.md`; one paragraph in each skill.
- **Change:**
  - The queue becomes a `queue.json` in the target repo. Each item has `depends_on`, `migration`, `allowlist`, `needs_human` and a status.
  - The manager owns status docs, the roadmap and the post-merge checklist (status update, applying migrations and their runbook entry, fast-forward). Parents and builders never edit them. The brief names one migration applier.
  - Items with `needs_human` are listed on the launch card and split out before launch.
  - PRs merge first-ready. When `main` moves under a QA'd PR through disjoint changes, QA rechecks only the sync diff.
- **Done when:** the template shows the file format, and the manager's instructions compute the next unblocked item from it.

### K5. The brief as one committed file

- **Repo and files:** kit. The launch and QA sections of the four skills; `run-brief-template.md`.
- **Change:** the plan and brief are committed on the epic branch at slice 1. Every delegate prompt (plan review, builder, fix round, QA) opens with the file's path and SHA, and the child reads all of it. A fix-round prompt carries the allowlist. The brief gains a `branchPattern` and a per-repo environment block (Boat environment, repo attached, known-good t3boat SHA), filled once and reused. The parent updates the brief when the model changes.
- **Done when:** each delegate prompt template in the skills starts with the brief's path and SHA.

### K6. Preflight script

- **Repo and files:** kit. New `scripts/preflight.mjs` with fixtures run in `.github/workflows/ci.yml`; the preflight step of the four skills; the `## Merge rules` template wording in `README.md`, `manager-bot.md` and `run-brief-template.md`. Depends on K4 and K5.
- **Change:** each parent runs the script as its first action, with the brief, `queue.json`, the repo's `AGENTS.md` and the list of available models.

  | Finding | Result |
  | --- | --- |
  | This epic's allowlist overlaps a running epic's | Block, naming the other epic and the files. |
  | A second migration item is already in flight | Block. |
  | The brief names a model that is not available | Block. |
  | An allowlist path does not exist and is not marked new | The parent fixes the brief and carries on. |
  | The branch name breaks the repo's `branchPattern` | The parent fixes it and carries on. |
  | `## Merge rules` is malformed (unknown key, inside a code fence, two headings) | Warning on the STATUS line. The strictest reading already applies. |
  | CI is not a required check on the default branch | Warning on the STATUS line. |

  The templates say to paste the `## Merge rules` section without the code fence.
- **Done when:** each row has a fixture that produces that result in the kit's CI.

### K7. Verified claims and QA mechanics

- **Repo and files:** kit. The four skills.
- **Change:**
  - `DONE:` lists each check with the SHA it ran on. The parent rejects a handoff where any SHA differs from the head.
  - Each fixed blocker or major adds a test that failed before the fix, or says why it cannot. QA probes the neighbours of each fix.
  - A change to boot or runtime paths needs a runtime smoke before a QA round is spent.
  - A QA major outside the allowlist widens the allowlist, on the record. It is never deferred to an issue.
  - QA starts, uses and stops its own dev server in one turn. The parent no longer starts it.
  - The QA verdict is text: `QA PASS` or `QA FAIL`, the SHA, what was covered, and numbered gaps with repro steps. Screenshots are optional and stay on the QA machine. Nothing is uploaded to gists or outside pages. This replaces "put QA evidence in PR comments".
- **Done when:** the skills carry these rules and the `DONE:` and verdict templates show the new formats.

### K8. Quirks sweep

- **Repo and files:** kit. `skills/cloud-epic-quirks/SKILL.md`, `CHANGELOG.md`. Docs only.
- **Change:** add dated notes (Boat key scopes for the AI proxy, the free trial's limits against the $20 plan's, `PIPESTATUS` is empty in zsh). Remove lines the slices above replace: the unowned "Alarms" line and "PR watches wake on bot comments".

## Not in this plan

- **Dropped by owner decision:** a named QA evidence channel; reading live Boat limits and sizing a wave from them.
- **Upstream T3 requests:** PR watches that wake when checks finish and on workflow re-runs; an option to ignore bot comment edits; field filters on `t3_thread_list`.
- **Target-repo follow-ups** (each repo, after the kit ships): fix the `## Merge rules` section, turn on branch protection, name one migration applier, commit `queue.json` and the environment block.
- **Left out as repo- or provider-specific:** the box's git credential helper, the raw-color test regex, the migration runbook table, disk size, benchmark-per-blob, the cleanup script's lock exit code.
- **Log item 4 ("git pull on a detached HEAD")** is not a kit bug. `UPDATE.md` already uses `git fetch` and `git checkout --detach`; the pull step is in a bot's own notes.
- **Log fixes deliberately not adopted:** slicing prose with awk (the suggested command prints only the heading), teaching a parser to read fences, per-wave override fields, hard-coded VM sizes, an automatic model fallback chain, a fixed merge order.
