---
name: cloud-epic-workflow
description: >-
  Use when running a multi-slice software epic from a parent thread with cloud
  builders, independent QA, and owner decisions for merge, deploy, and spend.
---
# Cloud epic workflow

You are the parent. Plan the slices, launch builders, verify their handoffs, run independent QA, and merge within the owner's authorization.
Tag thread and PR titles with `[epic-<name>]` or `[slice-<name>]`. Record each builder session and PR under its slice tag.
If a relay is configured, wake the owner only for needs-input, ready-to-merge, blocked, failed-run, or epic-done events. The parent owns execution.

## Choosing local vs cloud

Use the cloud workflow to offload builds from a busy machine or to run parallel slices; QA still runs locally either way. Use the [local-epic-workflow](sand-workflow:local-epic-workflow) skill (`skills/local-epic-workflow/SKILL.md`; `sand-workflow:` is Grok Bot's Private Skills link scheme) when the machine has headroom, the repo needs local services, databases or migrations, or cloud providers lack the access the work requires. Pick one skill at the start of the epic and stay with it unless a blocker forces a switch.

## Preflight and plan

- Check the active git-host account. For a planned deploy, verify the target account and plan tier and record them with the deploy decision.
- Smoke-test a cloud provider's checkout and branch push when its repo access, environment, or launch path is unproven. Resolve human-only setup, such as repo grants or workspace trust, before launching slices.
- Confirm that PRs run a meaningful build or test check. If one is missing, include it in authorized setup work.
- Follow repo rules for setup changes. Assign each independently shippable slice a file allowlist. Put distinct files or separate insertion points for shared code on the approved base before launching parallel builders.
- Write testable acceptance criteria. Measure targets against references where applicable and identify invariants worth automating.
- Establish whether the parent merges on QA PASS, needs approval for each merge, or hands merges to the owner. Get explicit approval before deploying or incurring spend.
- **Bot-in-the-middle merge rule:** when a bot (such as Grok Bot) writes the kickoff prompt for a parent thread, it may pass merge permission ONLY when the human explicitly granted it in that conversation—quoting the human's grant—and within the project's merge ceiling (repo `AGENTS.md` and manager-bot rules act strictly as ceilings and never loosen merge or spend rules). Otherwise the kickoff must instruct the parent to *"stop and ask before merging"*.

Use one pending question per owner decision. Treat its direct answer as authoritative. If a relay conflicts and the discrepancy remains unresolved, pause the affected action and ask. Check live state before acting on a relay so late or repeated messages are safe.

## Launch the builder

Give each builder a short, self-contained prompt that points to repo files and specifies:

- The slice goal, acceptance criteria, file allowlist, and required checks.
- The exact base SHA. Confirm it before editing and stop on a mismatch.
- The slice tag for the PR title. Let the provider choose the branch name.
- Any test hooks or automated invariant checks QA needs to reach and verify relevant states.
- A PR comment starting `DONE:` or `BLOCKED:`. Report deviations, out-of-scope edits, and checks you could not run.
- If blocked on a question or decision, post `BLOCKED: <question>` and end the turn instead of waiting for an answer.
- Run its checks to completion before ending the turn. Never leave background commands running at turn end. A builder on a remote environment runs only the fast checks described below.
- If there is no PR, return the same status in the final message with `base=<sha> head=<sha> branch=<name>` for any pushed branch.

On a setup failure before edits, retry once, then switch to an available authorized provider with the same prompt and base.

## Builders on a linked remote environment

When the builder runs on a remote environment linked to the parent's machine, such as a disposable VM, delegate so the host wakes the parent:

- Before creating the remote environment, attach the repo to the environment provider so the provider's own authenticated clone is on the machine at boot. Do this even if it's already attached; it's safe to repeat. Let the provider own the clone, and never pass git credentials into the sandbox tooling.
- Before delegating, register the repo as a project on the remote environment and record its project id. Without it, the host can fall back to a standalone thread that never reports back.
- Launch the builder from the parent with the host's own delegation tool, targeting the remote environment, that project id, and the builder's provider and model, named explicitly. Never launch a standalone thread on the remote environment, and don't have the remote thread message the parent: links only go one way.
- Launch the builder at the highest permission mode the owner authorized, capped by the parent's mode and the link, so routine approvals don't stall it.
- After delegating, end the parent's turn. Don't poll or check task status; the host wakes the parent when the child finishes.
- On each wake, post a one-line status message matching `STATUS [<tag>] <phase>: <detail>` (phases: `setup`, `plan`, `plan-review`, `build`, `pr`, `qa`, `ci`, `ready-to-merge`, `blocked`, `cleanup`, `done`; for ready-to-merge: `STATUS [<tag>] ready-to-merge: PR #N, head <40-char-sha>, ...`), so a relay watching the parent's machine sees progress.
- Cap the remote environment's lifetime at about two hours so a stalled child can't keep it running unnoticed.

### Push fast, let CI build

Small disposable VMs are slow at full production builds, and CI already builds every push. So the remote builder does not run the full build or wait for CI:

- The builder writes the change and runs fast checks scoped to the packages it touched: typecheck, lint, and unit tests. It skips full production builds, such as `next build`, and full-repo typechecks.
- It commits, pushes the branch (opening the PR on the first round), posts `DONE:` with the head SHA and the checks it ran and skipped, and ends its turn. It never waits on CI.
- When the builder's result wakes the parent, the parent watches the required checks on that exact head. On red, it sends the failing check's log to a builder as a fix round. On green, it starts the fresh QA round on that SHA.
- Keep the remote environment alive until the final QA verdict so a red check or a QA FAIL can reuse it within its lifetime, then destroy it.
- A child blocked on a question or approval may not wake the parent. If the handoff hasn't arrived by the PR alarm, inspect the child's pending request through the remote environment, then answer it or restart.

## Verify the handoff

- Fetch the branch and confirm the expected base is an ancestor of the actual head. Resolve stale bases before QA.
- Check the changed paths against the allowlist and run `git diff --check`. Resolve deviations before QA and tell QA about any accepted change in scope.
- Open the PR if the builder handed off a branch. Build and smoke-test the slice integrated with current `main`; for a remote builder that pushed without a full build, green required checks on the head cover the build, and QA covers the smoke test.
- When `main` advances through disjoint changes, test the merge result without rewriting the branch.
- When a known overlapping sibling is due to merge first, wait for it. Reconcile the slice with current `main`, rebuild, and publish the updated head before starting QA. Use a lease tied to the old remote head if rewriting the branch.

## Run independent QA

Start a fresh QA thread for every round in an isolated worktree that checks out the exact PR head SHA. Launch it with the host's delegation tool too, naming QA's provider and model, so its verdict wakes the parent. Include:

- The SHA under test, acceptance criteria, required environments or form factors, and a time box. Use 20 minutes as a starting point for an automated run-through.
- The build and test hooks or seeded states needed for deep coverage. Use direct access to those states when a full scripted run would consume the time box.
- A PR comment starting `QA PASS:` or `QA FAIL:` with the tested SHA and coverage. For each failure, give a numbered gap with repro steps, actual behavior, and the target. Report any required check that could not be verified.
- For visual criteria, run the automated checks and score each reference against its checklist. Pass requires successful checks, every score at least 8/10, and zero major gaps. Include device or performance checks here when the builder could not run them.
- If evidence commits are authorized, make them after the verdict and write only to the evidence directory agreed for the slice.

If the PR head changes during QA, restart on the new head after verifying it. Leave active QA runs unsteered.
Put QA evidence in PR comments, not commits, unless evidence commits were agreed. When the repo has no PR checks, treat "checks green" as proving nothing: say so in the verdict and rely on QA's own build and tests.
Once the final verdict is in and no fix round is pending, destroy any remote environment the slice used.

## Watch and recover

- Watch for PR creation, head changes, and status comments. Match titles by tag and comments by prefix because cloud builders can share the owner's git-host identity.
- Resume a watcher from its last observed event with a lookback window. Compute stalls from host event timestamps so a restart preserves elapsed time.
- Set a verdict deadline when launching QA. If it passes, check the QA thread directly since the PR watcher cannot see its run state.
- If QA failed or is confirmed stalled, restart in a fresh thread on the same verified SHA if it is still current. Inspect a pending approval before deciding whether the run needs a restart.

## Fix and merge

- On QA FAIL, fix round 1 goes back to the same builder session with only the numbered gaps. For a remote builder, send it with the host's thread-send tool from the parent that delegated it, then confirm the reply carries a task id and a started or queued delivery. That confirms the wake is armed. If the task id is missing, the send fails, or the builder's last run failed or was interrupted, don't end the turn waiting; delegate a fresh builder pinned to the current PR head with the gaps.
- From fix round 2 on, or when a gap repeats, delegate a fresh builder pinned to the current PR head with the slice brief and outstanding gaps, so it doesn't anchor on a flawed first approach.
- Verify the updated handoff and run fresh QA. Continue while the fixes make measurable progress. Escalate when a round closes no gaps and shows no measurable improvement.
- Before merging, recheck required checks and the build against current `main`. If new overlap changes the integration, reconcile it and run QA again.
- Squash-merge when authorized, using the host's expected-head check against the SHA in the QA PASS verdict.
- For evidence added after PASS, confirm the tested SHA is an ancestor of the new head and every changed path is inside the agreed evidence directory. Use the verified evidence head for the merge guard. Any other head change requires fresh QA.

## Deploy and close

- Immediately before an approved deploy, recheck the account and plan tier. If either changed, get a new decision.
- Deploy the approved revision from a clean scratch worktree. Verify the live response, intended access, and relevant headers.
- Log surprises in the repo's workflow notes. Use one line for what happened, the cause if known, and the workaround.
- Clean up merged branches and QA worktrees you created where repo rules allow. Preserve unmerged evidence and worktrees owned by other threads.

## Provider quirks and repo-canonical updates

At the start of each epic, read the [cloud-epic-quirks](sand-workflow:cloud-epic-quirks) skill (`skills/cloud-epic-quirks/SKILL.md`) for the current launch commands and known provider bugs.

**Repo-canonical rule:** never edit shared workflow skills or `grokbot/relay-routine.md` directly inside Grok Bot first. Propose new dated quirks, skill promotions, or routine changes as a PR to `t3-boat-kit` so the maintainer merges and tags a release, then sync bots from the pinned 40-char commit SHA via `GROKBOT_SYNC.md`.
