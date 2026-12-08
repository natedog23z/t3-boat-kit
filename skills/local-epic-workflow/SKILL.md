---
name: local-epic-workflow
description: >-
  Use when running a multi-slice software epic from a parent thread with local
  worktree builders, independent QA, and owner decisions for merge, deploy, and
  spend.
---
# Local epic workflow

You are the parent for one epic. Plan the slices, launch builders in local worktrees, run independent QA, watch each PR yourself, and merge within the owner's authorization.
Tag thread and PR titles with `[epic-<slug>]` or `[slice-<name>]`. Record each builder session and PR under its slice tag.
If a relay is configured, wake the owner only for needs-input, ready-to-merge, blocked, failed-run, or epic-done events. The parent owns execution for this epic; a manager bot owns any multi-epic queue and launches one fresh parent thread per epic.

## Choosing local vs cloud

Use the local workflow when the machine has headroom, the repo needs local services, databases or migrations, or cloud providers lack the access the work requires. Use the [cloud-epic-workflow](sand-workflow:cloud-epic-workflow) skill (`skills/cloud-epic-workflow/SKILL.md`; `sand-workflow:` is Grok Bot's Private Skills link scheme) to offload builds from a busy machine or to run parallel slices; QA still runs locally either way. Pick one skill at the start of the epic and stay with it unless a blocker forces a switch.

## Preflight and plan

- **First action: run the preflight script.** Before anything else, fetch the brief from its ref and SHA, capture the other inputs from `origin/<default>` as the run brief's section 1 **Preflight** shows (`queue.json`, `AGENTS.md`, the file list, the default branch's required status checks via `gh api` or `unavailable`, and the models `orchestrator_capabilities` lists as available), and run `node ~/t3-workflow/repos/t3-boat-kit/scripts/preflight.mjs` with them (Node ≥ 23.6). Act on its `RESULT`: `block` (exit 1: allowlist overlap with a running epic, a second migration in flight, an unavailable model) → post the `STATUS [<tag>] blocked: preflight ...` line it prints and end your turn without launching anything; `fix` (exit 3: an allowlist path that does not exist and is not in `newPaths`, a branch that breaks `branchPattern`, a missing brief field) → fix the brief, commit and push it, and run the script again; `warn` (exit 0: malformed `## Merge rules`, CI not a required check, branch-protection data unavailable) → post the setup STATUS line it prints, which carries the warnings, and continue under the strictest merge reading; `ok` → continue. Exit 2 means bad input: fix the inputs and run it again.
- Before launch, resume, or a QA round, check free disk. If the repo has a disk-guard script, run it. Under 20 GB free, auto-clean finished worktrees and caches. If still under 15 GB, post `STATUS [<tag>] blocked: low disk (<N> GB free); needs disk cleanup` and stop.
- Check model availability via `orchestrator_capabilities` (never `t3_environment_read`) and read repo docs and runbooks from `origin/<default>`, not a possibly stale local checkout.
- Confirm that PRs run a meaningful build or test check. If one is missing, include it in authorized setup work.
- Follow repo rules for setup changes. Assign each independently shippable slice the expected proof and a file allowlist (including lockfiles and shared docs). Prefer simple, deterministic checks (allowlists over denylists; conservative rules over clever analyzers). Start the next slice after the previous merge unless the repo allows disjoint parallel work — if parallel, verify allowlists are disjoint mechanically (`comm -12` on sorted lists) first.
- Write testable acceptance criteria. Measure targets against references where applicable and identify invariants worth automating.
- Once the brief and plan are pushed (see **The brief** below), run one independent plan review with the plan review prompt template against a concise checklist (testable criteria, disjoint parallel allowlists, migration/data risk, real proof), asking for a re-look only if it flags a blocker.
- If the repo has numbered migrations or allows only one migration-bearing change in flight, plan around that: defer the migration, or wait for the earlier PR before a ready-to-merge handoff, then rebase and renumber against current `main`.
- Settle all owner decisions before launch in the run brief (QA severity scale, round cap, browser rule, merge authority, spend, wake rule) so the parent never asks the owner mid-run. Get explicit approval before deploying or incurring spend. If the repo forbids the parent from merging, stop at a ready-to-merge handoff naming the QA'd SHA.
- **Bot-in-the-middle merge rule:** when a bot (such as Grok Bot) writes the kickoff prompt or run brief for a parent thread, it may pass merge permission ONLY when the human explicitly granted it in that conversation or Launch card—quoting the human's grant verbatim—and within the project's merge ceiling (repo `AGENTS.md` and manager-bot rules act strictly as ceilings and never loosen merge or spend rules). Otherwise the kickoff must instruct the parent to *"stop and ask before merging"*.

Use one pending question per owner decision. Treat its direct answer as authoritative. If a relay conflicts and the discrepancy remains unresolved, pause the affected action and ask. Check live state before acting on a relay so late or repeated messages are safe.

## The brief: one committed file

- The run brief (`grokbot/run-brief-template.md`) and your epic plan are **one committed file**. Commit it and push it to a retained ref **before you launch the first delegate, plan review included**: the epic branch `epic/<slug>` at slice 1 (one PR per epic), or a brief branch `brief/<slug>` (one PR per slice), in the target repo (the kit repo for a kit epic), named to match the brief's `branchPattern`. Keep that ref until the epic ends and never force-push it. If the manager bot already pushed the brief, add your plan (section 5) to that file on that ref.
- Record the brief's `<owner>/<repo>`, ref, path and the 40-char commit SHA of each push. Every delegate prompt opens with the brief header below, carrying the SHA current at that launch, and the child reads the whole file from that ref, so it works from any worktree, VM or other repo. Never hand a child the brief as a local path, a pasted excerpt or a summary.
- Update the brief with a new commit on the same ref when plan review changes the plan or a role's model changes (a `fallbackModel` switch, a provider swap after a setup failure), before the next delegate; later prompts carry the new SHA. On an epic branch, push a brief update only while no builder is working on that branch.
- Builders never edit the brief; keep its path out of every slice allowlist. Fill the brief's repo environment block (`branchPattern`, `boatEnvironment`, `repoAttached`, `t3boatSha`) once per repo and reuse it.

### Delegate prompt templates

Each template opens with the brief header; fill every `<placeholder>`. The lists elsewhere in this skill add to these templates, never replace them.

**Plan review prompt:**

```text
Brief: <owner>/<repo> ref <ref> sha <brief-sha> path <brief-path>
Read all of it before anything else, fetching that ref from that repository: git fetch https://github.com/<owner>/<repo> <ref> && git show <brief-sha>:<brief-path> (or gh api "repos/<owner>/<repo>/contents/<brief-path>?ref=<brief-sha>" -H "Accept: application/vnd.github.raw"). If this prompt contradicts the brief, stop with BLOCKED:.
Plan review for [epic-<slug>]: review the epic plan (brief section 5) once against this checklist: testable acceptance criteria, disjoint parallel allowlists, migration/data risk, real proof. Reply with numbered findings, each marked blocker or non-blocker. Do not edit files. End the turn.
```

**Builder prompt:**

```text
Brief: <owner>/<repo> ref <ref> sha <brief-sha> path <brief-path>
Read all of it before anything else, fetching that ref from that repository: git fetch https://github.com/<owner>/<repo> <ref> && git show <brief-sha>:<brief-path> (or gh api "repos/<owner>/<repo>/contents/<brief-path>?ref=<brief-sha>" -H "Accept: application/vnd.github.raw"). If this prompt contradicts the brief, stop with BLOCKED:.
Build [slice-<name>] (brief section 5): base <40-char-sha>, branch <branch>, allowlist <paths>, required checks <checks>. Check out <branch> at the base (fetch it first if it already exists on origin) and confirm git rev-parse HEAD == <base> before editing; on a mismatch stop with BLOCKED:. Edit only allowlisted files. Run the required checks to completion, push, and end with DONE: or BLOCKED: plus base=<sha> head=<sha> branch=<name>, deviations, out-of-scope edits and checks not run.
```

**Fix-round prompt:**

```text
Brief: <owner>/<repo> ref <ref> sha <brief-sha> path <brief-path>
Read all of it before anything else, fetching that ref from that repository: git fetch https://github.com/<owner>/<repo> <ref> && git show <brief-sha>:<brief-path> (or gh api "repos/<owner>/<repo>/contents/<brief-path>?ref=<brief-sha>" -H "Accept: application/vnd.github.raw"). If this prompt contradicts the brief, stop with BLOCKED:.
Fix round <N> for [slice-<name>] on PR #<n>, head <40-char-sha>, branch <branch>. Allowlist: <paths>. Fix only these numbered blocker/major gaps: <gap list with repro steps>. Already tried: <none | summary>. Confirm git rev-parse HEAD == <head> before editing and edit only allowlisted files. End with DONE: or BLOCKED: plus base=<sha> head=<sha> branch=<name>.
```

**QA prompt:**

```text
Brief: <owner>/<repo> ref <ref> sha <brief-sha> path <brief-path>
Read all of it before anything else, fetching that ref from that repository: git fetch https://github.com/<owner>/<repo> <ref> && git show <brief-sha>:<brief-path> (or gh api "repos/<owner>/<repo>/contents/<brief-path>?ref=<brief-sha>" -H "Accept: application/vnd.github.raw"). If this prompt contradicts the brief, stop with BLOCKED:.
QA round <N> for [slice-<name>] on PR #<n> at <40-char-head-sha>, time box 20 minutes. In an isolated worktree run git fetch origin <pr-branch> && git checkout <head-sha> and confirm git rev-parse HEAD equals it. Test the slice's acceptance criteria and proof (brief section 5) with the severity scale in brief section 2. <Round 2+: Prior Findings Checklist, each item VERIFIED FIXED with proof or STILL OPEN.> Post a PR comment starting QA PASS: or QA FAIL: with the tested SHA, coverage and numbered gaps with repro steps. End the turn.
```

## Launch the builder

Give each builder its own git worktree and a short, self-contained prompt built from the builder prompt template (brief header first). The prompt points to repo files and specifies:

- The slice goal, acceptance criteria, expected proof, file allowlist, and required checks.
- The exact base SHA. Confirm it before editing and stop with `BLOCKED:` on a mismatch.
- The slice tag for the thread and PR titles, and the branch name if the repo requires a pattern.
- Any local services, databases, or test hooks QA will need. Reuse shared services the repo provides; do not stop them.
- A PR, or a final message starting `DONE:` or `BLOCKED:` with `base=<sha> head=<sha> branch=<name>`. Report deviations, out-of-scope edits, and checks you could not run.
- If blocked on a question or decision, post `BLOCKED: <question>` and end the turn instead of waiting for an answer.
- Run builds and tests to completion before ending the turn. Never leave background commands running at turn end.

If the repo's runbook has the parent implement the epic on one branch, follow that and use children only for review and QA.
Stop any dev server the builder started once the handoff is done.
After launching a builder or QA child, end the parent's turn: never loop; one timed recheck during `ci` or `blocked` is fine (for example one scheduled wake at the `retry-at` time or when CI should finish); the relay's `relay.tick` phase check catches a stall if no wake comes. The host wakes the parent when the child finishes. Post a STATUS line before any long or destructive cleanup (removing worktrees, destroying VMs, deleting branches). When a role's model changes, update the brief's models line (commit and push) before the next delegate. On a model quota error, post `STATUS [<tag>] blocked: quota; needs quota reset` (add `retry-at <time>` when the reset time is known) and end the turn. On each wake, post a one-line status message matching `STATUS [<tag>] <phase>: <detail>` (phases: `setup`, `plan`, `plan-review`, `build`, `pr`, `qa`, `ci`, `ready-to-merge`, `blocked`, `cleanup`, `done`; include `friction: <note>` on workflow snags; a `blocked` line carries `retry-at <time>` when the blocker clears by itself, such as a rate limit or a quota reset; for ready-to-merge: `STATUS [<tag>] ready-to-merge: PR #N, head <40-char-sha>, <url>, <summary>`).

## Verify the handoff

- Confirm the expected base is an ancestor of the actual head. Resolve stale bases before QA.
- Check `git diff --name-only <base>..<head>` mechanically against the allowlist and run `git diff --check`. Resolve deviations before QA and tell QA about any accepted change in scope.
- Open the PR (or draft epic PR at slice 1) if the builder handed off a branch. Build and smoke-test the slice integrated with current `main`.
- When `main` advances through disjoint changes, test the merge result without rewriting the branch.
- When a known overlapping sibling is due to merge first, wait for it. Reconcile the slice with current `main`, rebuild, and publish the updated head before starting QA.

## Run independent QA

Before launching QA, check whether the entire PR qualifies for an explicit `docs-only-qa-exemption` in the target repo's `AGENTS.md` `## Merge rules` (every changed file matches the exemption, none touches `AGENTS.md`, `CLAUDE.md`, or agent config/skills dirs, green CI with at least one check on the exact head SHA, no stricter manager-bot rule, and no unresolved `QA FAIL` on that head SHA): if exempt, skip QA and the final browser pass and proceed directly to the merge/ready-to-merge gate (if `AGENTS.md` defines no exemption, `QA PASS` on the exact head SHA stays mandatory).

Otherwise, start a **fresh QA thread for every round** using a new `delegate_task` (never `t3_thread_send` on a local QA delegate) in an isolated worktree that checks out the exact PR head SHA, naming QA's provider and model explicitly. Check disk first, as in preflight. Start from the QA prompt template (brief header first) and include:

- The exact SHA under test, acceptance criteria, expected proof, required environments or form factors, and a time box (20 minutes is a good starting point).
- The agreed severity scale: only `blocker` / `major` (broken acceptance criterion, runtime/security/data bug, regression, unfixed prior finding) fail a round; `minor` / `nit` (including adversarial corner cases in static lint rules/heuristics) become follow-up issues.
- On round 2 or later, pass a numbered **Prior Findings Checklist** (each item requiring `VERIFIED FIXED` + proof or `STILL OPEN`) plus one main-path smoke check.
- **Browser rule:** skip browser QA on a slice round ONLY if every changed file since the last passing browser SHA is on the safe list (`docs`, `tests`, `lint/CI config`, `scripts`); otherwise run Chrome QA against a local dev server started on a free port at the exact QA'd SHA (**unconditionally kill the dev server PID as your first action on wake**; instruct QA to report `BLOCKED: dev server unreachable` if the port dies). Always run browser QA on the final whole-epic pass unless the entire PR qualifies under the `docs-only-qa-exemption` above.
- **Negative probe:** any PR adding a new rule, lint, or test must prove it fails on a deliberately broken input in the QA verdict.
- The build and test hooks, local services, or seeded states needed for deep coverage. Use direct access to those states when a full scripted run would consume the time box.
- A PR comment starting `QA PASS:` or `QA FAIL:` with the tested SHA and coverage. For each failure, give a numbered gap with repro steps, actual behavior, and target. Report any required check that could not be verified.
- For visual criteria, run the automated checks, and when the browser safe-list or final-pass rule above calls for a browser pass, score each reference against its checklist. Pass requires successful checks, every score at least 8/10, and zero major gaps. Include device or performance checks here when the builder could not run them.

If the PR head changes during QA, restart on the new head after verifying it. Leave active QA runs unsteered.
Stop QA's dev servers when the verdict is in; leave shared services running.

## Watch and recover

- The parent watches the PR. Subagents cannot. Watch for PR creation, head changes, checks, and status comments. Match titles by tag and comments by prefix, ignoring noisy preview-bot comment edits when neither head nor checks changed.
- Resume a watcher from its last observed event with a lookback window. Compute stalls from host event timestamps so a restart preserves elapsed time.
- Set a verdict deadline when launching QA. If it passes, check the QA thread directly since the PR watcher cannot see its run state.
- If QA failed or is confirmed stalled, restart in a fresh thread on the same verified SHA if it is still current. Inspect any pending approval before deciding whether the run needs a restart.

## Fix and merge

- On QA FAIL or a CI failure, fix round 1 goes to the same builder session and worktree when possible; from round 2 on, or when a gap repeats, start a fresh builder in that worktree. Both use the fix-round prompt template: the brief header, the slice allowlist and only the outstanding blocker/major gaps. Resolve conflicts on the parent. If a new session is needed, pin it to the current PR head.
- Verify the updated handoff and run fresh QA scoped as above. Cap at **3 QA rounds** per slice/PR (unless the repo specifies otherwise); escalate earlier when a round closes no gaps and shows no measurable improvement.
- After round 3, file every open minor (and non-blocking heuristic finding) as a GitHub issue linked on the PR before a merge or ready-to-merge handoff. Never merge over a real blocker — post `STATUS [<tag>] blocked: <reason>; needs <decision>` and escalate.
- Before merging (or posting `ready-to-merge`), mark any draft PR ready for review (`gh pr ready`), recheck required checks and the build against current `main`, and recheck live PR QA state on that exact head SHA: confirm either `QA PASS` is recorded on that exact SHA OR the full `docs-only-qa-exemption` still holds against live PR state (explicit `AGENTS.md` `## Merge rules` exemption, green CI with at least one check, no stricter manager-bot rule, no `AGENTS.md`/`CLAUDE.md`/agent config or skills changes, and **no unresolved `QA FAIL` recorded on that exact head SHA**—an unresolved current-head `QA FAIL` always blocks both `ready-to-merge` and merging; if `AGENTS.md` defines no exemption, `QA PASS` on the exact head SHA stays mandatory). If the repo has numbered migrations, rerun that check against a freshly fetched `main`. If new overlap changes the integration, reconcile it and run QA again.
- When authorized to merge (within the human's verbatim grant and repo ceilings), squash-merge using the host's expected-head check against the SHA in the QA PASS verdict (or the verified head SHA under an explicit `docs-only-qa-exemption`). If the parent does not merge, post `STATUS [<tag>] ready-to-merge: PR #N, head <40-char-sha>, <url>, <summary>` and keep watching until it lands.
- After a merge, leave the post-merge checklist (including the fast-forward) to the manager bot, which then launches a fresh parent thread, with that epic's own newly committed brief, for each item the `queue.json` selection rule in `grokbot/manager-bot.md` picks (on `BLOCKED`, only items that rule still picks).

**Single writer:** the manager bot is the only writer of the target repo's `queue.json`, its status docs and its roadmap, and it alone runs the post-merge checklist (queue and status update, applying migrations and writing their runbook entry through the run brief's one named migration applier, fast-forwarding the host's default branch). Parents and builders never edit those files: keep them out of every slice allowlist and report progress only through STATUS lines. With no manager bot, the run brief names who does these instead. PRs merge first-ready, not in queue order. When `main` moves under a QA'd PR through changes disjoint from its allowlist, merge `origin/<default>` into the branch (no rebase) and run a fresh QA round that rechecks only the sync diff: `git diff <QA'd SHA>..<new head>` touches no allowlisted file, CI is green on the new head, and one main-path smoke passes; `QA PASS` then names the new head, and the merge is pinned to it. An overlapping change needs a full QA round.

## Deploy and close

- If the repo or host skips production builds when code is unchanged, force-redeploy production after an environment variable or secret change, from a clean copy of current `main`. Never print secret values. Recheck the account and plan tier immediately before an approved deploy; if either changed, get a new decision.
- Deploy an approved revision from a clean scratch copy. Verify the live response, intended access, and relevant headers.
- End each epic with a short findings/retro summary and friction log—recording surprises (what happened, cause if known, workaround) in the repo's workflow notes—so recurring lessons become PRs to `t3-boat-kit`.
- **Repo-canonical rule:** never edit shared workflow skills or `grokbot/` files directly inside Grok Bot first. Propose shared workflow updates as a PR to `t3-boat-kit` so the maintainer merges and tags a release, then sync bots from the pinned 40-char commit SHA via `GROKBOT_SYNC.md`.
- After a merge, remove the worktrees you created and stop their dev servers and worktree-local containers, using the repo's cleanup script when it has one. Never force-remove a worktree that still has unpushed work. Leave shared services running. Preserve unmerged evidence and worktrees owned by other threads.
