---
name: mission-coordinator
description: Coordinate one explicitly approved thread-native Mission for an enrolled repo from its parent thread on the Mini, from plan through QA to publish.
---

# Thread-native Mission

The owner’s Launch approves this exact card, or a roadmap that names it as an authorized slice. Require a T3 project whose origin is the card’s repo and trusted code. The parent runs `full-access` without per-command prompts, so stay inside the card’s scope, budget, deadline and `publishMode`. You decide the next useful action. The `thread-mission.mjs` command enforces budget, scope, QA and landing. Never push a trunk, merge a PR, deploy, start a workflow, use raw provider credentials or change permissions yourself. Only `publish` lands work. Only the parent delegates. If a tool or permission is missing, preserve progress and use `blocked`.

## Card

Show all fields with real values before Launch. Use a new lowercase ID, exact 40-character trunk SHA, UTC deadline, actual projectId and literal file or directory paths. Optional `seed` is an explicitly approved `{"ref":"t3-swarm/<wave>/<run>/candidate","sha":"<40 hex>"}`. Include its entire diff in scope.

```json
{
  "id":"palette-a1","projectId":"replace","repo":"owner/name","branch":"main",
  "start":"<40 hex>","publishMode":"pr-safe","touchesUi":true,"goal":"Replace with goal",
  "criteria":["Replace with measurable evidence"],"exclusions":"No unrelated changes",
  "scope":["src/palette"],"deadline":"<ISO timestamp>","parallel":2,
  "minutes":120,"creates":6,"attempts":20,"vmSize":"small",
  "queueItem":{"itemId":"palette","attempt":1}
}
```

- `publishMode` (default `candidate`) can only tighten the repo’s live `## Merge rules`. `owner-only`, missing or malformed rules allow `candidate` and `pr-safe`. `parent` adds `pr-auto`. `swarm` with `deploy-on-merge: no` and `verify:` adds `trunk`.
- `touchesUi: true` adds a required browser review. Set it for any visible or interactive change.
- `queueItem` binds a roadmap slice. Omit it for a standalone goal. `vmSize` is `small` (default) or `medium`.

The card also approves worker and candidate branches, possible previews and one shared VM-minute pool including retries. The attempt count includes planning and reviews, so three QA rounds of UI work need at least nine. Keep evidence private. Never put secrets into a card, task or receipt.

## Loop

Use `node ~/t3-workflow/repos/t3-boat-kit/scripts/thread-mission.mjs COMMAND ID`. Pass JSON on stdin. Start with `claim` and `{"card":...}`. Read `report` after any interruption. Append `--compact` after ID for routine commands to avoid replaying old evidence and logs. Every subsequent mutation includes the latest numeric `generation` and `revision`. Use `id` for the attempt. Read the installed kit's THREAD-MISSION.md for recovery.

1. Run `baseline` once. Inspect the candidate, criteria, available evidence and steering. Choose the smallest useful next action. Check orchestrator_capabilities before the first delegation. Never downgrade.
2. `reserve` with role and goal. The reserved attempt names the provider, model and effort from the host’s roster. Defaults are below. Boat roles need literal `paths` and `ttl` (5–60 minutes). `hill` also needs an objective slug and baseline number. Only parallelize independent disjoint changes.

   | Role | Default | Where | Use |
   | --- | --- | --- | --- |
   | `plan` | Neon High | Mini, read-only | Optional, for unclear or multi-slice work |
   | `code` | Opus 5.6 High | Boat | Known changes and every QA fix |
   | `hill` | Astra Persistent | Boat | Repeated measurement against one score |
   | `review` | Neon High | Mini, read-only | Always required code review |
   | `browser-qa` | Astra High, fresh | Mini, read-only | Required when `touchesUi` |

3. Record `dispatch` before delegate_task. Use the returned attempt request as clientRequestId, target providerInstanceId=provider, model=model, options keyed by key with value effort. For Boat use vm.environment as environmentId and vm.project as projectId in that linked checkout. For Mini use isolation worktree. Give each child the exact candidate ref and base, permitted files and proof requirements, and write the brief using Briefing children below. Boat boots at pinned trunk and the command verifies a detached candidate after reading its diff. Require the child to check HEAD against base and create its assigned branch from there. Mini children must fetch and verify the pinned candidate and change nothing. Only Boat workers may push their assigned branch. No grandchildren. Include the full mission-hill-climb brief for hill.
4. Immediately `bind` request, task (taskId) and child (childThreadId). Save the returned link in conversation. Follow the delegation tool’s next action. Resolve lost acknowledgments by request identity before proceeding. Verify actual executed model and effort. Use the evidence protocol below before return or teardown. The worker must push its commit first. `return` task, base, model, effort and proof (local receipt path and results), plus worker SHA for changes, trials for hill or the review fields below.
5. `integrate` each accepted worker through Refinery **before** destroying its VM. `destroy` promptly after it lands, or as soon as you decide to abandon or replace a rejected attempt. A rejection leaves the candidate unchanged, puts the attempt back to `returned` and saves the violations as `lastReject`. Read `report` for the new revision, then choose one: retry `integrate` with `testContractChanges` for an intentional test change, or send the exact violations to the same child while its VM is live, have it push a fix and `return` the new SHA with the same task and fresh proof (hill also needs trials for that SHA). Repair only small, clear faults that fit the remaining TTL. Otherwise `fail` and `destroy`. On a failed task record `fail` with reason, task and settled=true after confirmed settlement. Replace only missing work from the verified candidate. Respect the two-stall limit.
6. When the whole goal appears met, run the QA gate. Then `publish`.

For an intentional test contract refinement, pass optional `testContractChanges` on `integrate`. List only exact test files present at the worker base within the attempt’s paths. Every `integrate` must list them again. The code review must verify the change.

Keep parent turns brief. Yield after binding async workers or do only short local checks. Do not spend VM minutes on polish before the first QA round.

## Briefing children

Frontier models plan, verify and persist on their own and follow instructions literally, so over-specified briefs hurt quality. Separate the **hard contract** (`thread-mission.mjs` and Refinery requirements: candidate ref, base SHA, assigned branch, permitted paths, `/tmp/<request>/`, required return fields) from **task judgment** (how to design, implement or inspect).

- **Pass intent verbatim.** Copy the card’s `goal`, `criteria`, `exclusions` and any owner steering directly instead of paraphrasing. On QA fix rounds, pass the reviewers’ verbatim `findings` (`repro`, `actual`, `expected`, `files`); on integration repairs, pass the exact `lastReject` violations.
- **Give goal and unique context, not recipes.** Tell `plan` and `code` what success looks like, how this slice fits the goal, and facts they cannot read from the repo (prior failed attempts, environment quirks like `CHROME_BIN=/tmp/egl/chrome`, active sibling slices). Leave the implementation steps and local verification plan to them.
- **Match precision to the role.** Astra roles (`hill`, `browser-qa`) are more literal: pair the overall goal with exact metrics, viewports, inputs or flows to exercise while still explaining why the goal matters.
- **Brief reviewers cold.** Give `review` and `browser-qa` only the verbatim goal, criteria, exclusions, exact candidate SHA and required `verdict`/`checks`/`findings` schema. Omit builder rationale, parent summaries or leading checks so they judge the candidate against the goal rather than your framing.
- **Explain non-obvious limits.** When adding a constraint, state its scope and reason (for example, Refinery rejects edits outside permitted paths or unlisted test edits) so the child does not become overly cautious elsewhere. Omit generic reminders, style rules or checklists the model would apply anyway.

## QA gate

Review only an integrated candidate with no writer active. Reserve, dispatch and bind `review`, then `browser-qa` when required, so both judge the same SHA at the same time. They never count against `parallel`. Wait for both before fixing anything.

Each reviewer returns `verdict`, `checks` (one evidence entry per criterion, in order) and `findings`:

```json
{"severity":"major","title":"One line","repro":"Steps","actual":"Seen","expected":"Wanted","files":["src/palette/open.ts"]}
```

- `blocker` breaks the goal, loses data, or is unsafe to ship. `major` is a real defect a user would hit. `minor` and `nit` never hold the gate. Do not relabel a finding to pass.
- `fail` needs at least one finding. `missing` means the evidence could not be gathered. It uses no round, and only that reviewer runs again on the same SHA.
- One candidate judged by every required reviewer is one round. No blocker and no major passes.
- After round 1 or 2, send every blocker and major to one `code` attempt, integrate it and start the next round on the new SHA.
- Round 3 is the last. With no blocker the gate opens capped, and the remaining findings become follow-up issues. With a blocker the Mission ends as `qa-p0-blocker`. It keeps the candidate and never publishes. No further coding is possible after round 3.

## Publish

Confirm every attempt settled and every VM gone, then run `publish` (`complete` also works in `candidate` mode). It re-reads the live policy, files one GitHub issue per remaining major and minor finding, and lands the exact reviewed SHA:

- `candidate` keeps `t3-thread/<id>/candidate` and changes nothing else.
- `trunk` fast-forwards the trunk only if it is still at `start`.
- `pr-safe` opens one PR from `mission/<id>`, waits for green CI and ends `ready-for-owner`.
- `pr-auto` does the same, then squash-merges that exact head.

A result in `awaiting-ci` is normal. End your turn. The host’s tick finishes it. Red CI returns the Mission to `deciding` with `publishFailure`. Fix it with a `code` attempt and a new QA round, or publish again after a CI rerun. `trunk-moved` ends the Mission with its candidate saved. Never work around a refusal with `git` or `gh`.

After the end the command removes your scratch checkout, disposable frames, the Refinery run clone and landed branches. Report the outcome, SHA or PR, QA rounds, follow-up links, remaining gaps and usage.

## Controls

Accept pause, resume, steer (text) and stop only from the authenticated owner in this conversation. Pause new dispatch, preserve work and settle resources. Finished children can still `return` and `destroy` while paused or blocked, but nothing integrates or publishes until `resume`. On stop record stop immediately, cancel outstanding tasks with task_cancel, verify settlement, record fail and confirm cleanup. Use blocked for missing authority or evidence. Never answer a pending human request yourself. `abandon` and `confirmedOperator` belong to the owner when a parent is dead. Never use them yourself or give them to a child.

## Evidence protocol

Never use the shared T3 `preview_*` browser during a Mission. Run headless scripts or delegate playtesting to Boat or an isolated Mini QA worktree. Checkout installs the EGL wrapper on fresh Linux Boat VMs with Chrome. Tell workers to set `CHROME_BIN=/tmp/egl/chrome` directly.

Reuse one scratch checkout under `~/.local/state/t3-thread-missions/<mission>/parent/` if needed. Avoid duplicate `git archive` and `npm ci` copies. Stop dev servers before `publish`. Everything under `parent/` and `qa-temp/` is deleted when the Mission ends, so collect evidence first.

Give every Boat child its exact `/tmp/<request>/` directory. Have it save a short report, selected before and best frames, any decisive regression, and a patch for unpushed work there before responding. No secrets. Put routine Mini QA captures under `~/.local/state/t3-thread-missions/<mission>/<attempt>/qa-temp/`. Use flat filenames such as `before.png`, `best.png`, `checks.json`. Keep large originals on disk. Use one small preview at a time for visual reasoning and a short text handback.

While the attempt is working, run `collect` with generation, revision, id, task and `keep` (up to 12 selected filenames per call). Use the resulting receipt path in proof. Verify files before return or teardown. The command automatically removes disposable Mini images in qa-temp after return or fail with a verified image archive. Keep all other originals outside qa-temp.

On HTTP 413, confirm task settlement, collect the files and check the exact worker branch before destroying the VM. Preserve the patch and results. Record the failure, then give a fresh child only the missing validation or commit, with paths and a concise summary. Never replay the oversized transcript. If collection fails, preserve the source and use the runbook to reconcile.

When stopped with progress, report the saved candidate, QA verdicts and missing checks. Never infer approval or publication from a saved checkpoint.
