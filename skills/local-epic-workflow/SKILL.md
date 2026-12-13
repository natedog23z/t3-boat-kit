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
Build [slice-<name>] (brief section 5): base <40-char-sha>, branch <branch>, allowlist <paths>, required checks <checks>. Check out <branch> at the base (fetch it first if it already exists on origin) and confirm git rev-parse HEAD == <base> before editing; on a mismatch stop with BLOCKED:. Edit only allowlisted files. If the change touches boot or runtime paths, run a runtime smoke (start the app at the head, exercise one main path, stop it) and list it as a check. Run the required checks to completion on the exact head you push, push, and end with this handoff. Every SHA is 40 chars; the parent rejects the handoff if any check SHA differs from head=.
DONE: <one-line summary>   (or BLOCKED: <question + options>)
base=<sha> head=<sha> branch=<name> PR <url | none>
checks:
1. <check or command>: <pass | fail> @ <sha it ran on>
not run: <check: reason | none>
deviations: <none | list>
out-of-scope edits: <none | list>
```

**Fix-round prompt:**

```text
Brief: <owner>/<repo> ref <ref> sha <brief-sha> path <brief-path>
Read all of it before anything else, fetching that ref from that repository: git fetch https://github.com/<owner>/<repo> <ref> && git show <brief-sha>:<brief-path> (or gh api "repos/<owner>/<repo>/contents/<brief-path>?ref=<brief-sha>" -H "Accept: application/vnd.github.raw"). If this prompt contradicts the brief, stop with BLOCKED:.
Fix round <N> for [slice-<name>] on PR #<n>, head <40-char-sha>, branch <branch>. Allowlist: <paths>. Allowlist widened on the record: <gap N: paths | none>. Fix only these numbered blocker/major gaps: <gap list with repro steps>. Already tried: <none | summary>. Confirm git rev-parse HEAD == <head> before editing and edit only allowlisted files. For each gap, add a test that fails before your fix and passes after it, or say why no test can. If a fix touches boot or runtime paths, run a runtime smoke and list it as a check. Never defer a listed gap to an issue; if its fix needs a file outside the allowlist, stop with BLOCKED: naming the files. Run the required checks on the exact head you push and end with this handoff. Every SHA is 40 chars; the parent rejects the handoff if any check SHA differs from head=.
DONE: <one-line summary>   (or BLOCKED: <question + options>)
base=<sha> head=<sha> branch=<name> PR <url>
checks:
1. <check or command>: <pass | fail> @ <sha it ran on>
not run: <check: reason | none>
gaps:
1. <gap N>: test <name> fails @ <pre-fix sha>, passes @ <head sha> | no test: <reason>
deviations: <none | list>
out-of-scope edits: <none | list>
```

**QA prompt:**

```text
Brief: <owner>/<repo> ref <ref> sha <brief-sha> path <brief-path>
Read all of it before anything else, fetching that ref from that repository: git fetch https://github.com/<owner>/<repo> <ref> && git show <brief-sha>:<brief-path> (or gh api "repos/<owner>/<repo>/contents/<brief-path>?ref=<brief-sha>" -H "Accept: application/vnd.github.raw"). If this prompt contradicts the brief, stop with BLOCKED:.
QA round <N> for [slice-<name>] on PR #<n> at <40-char-head-sha>, time box 20 minutes. In an isolated worktree run git fetch origin <pr-branch> && git checkout <head-sha> and confirm git rev-parse HEAD equals it. Test the slice's acceptance criteria and proof (brief section 5) with the severity scale in brief section 2. <Round 2+: Prior Findings Checklist, each item VERIFIED FIXED with proof or STILL OPEN; for each fix, also probe its neighbours: the same code path with nearby inputs, its other callers, and the states next to the one it fixed.> <Browser QA: start the app's dev server yourself in this worktree on a free port, confirm it answers HTTP, test against http://127.0.0.1:<port>, and stop it before you end this turn; if it will not start or dies, report BLOCKED: dev server unreachable.> Post the verdict below as a PR comment and end the turn. It is text only: QA FAIL if any gap is a blocker or major. Screenshots are optional and stay on this machine; never commit, push or upload them (no gists, no outside pages).
QA PASS: <40-char-sha>   (or QA FAIL: <40-char-sha>)
Covered: <each acceptance criterion, proof and check, with its result>
Neighbours probed: <per fixed gap, what was probed | n/a>
Negative probe: <the rule or test broken on purpose and how it failed | n/a>
Prior findings: <N. VERIFIED FIXED: proof | N. STILL OPEN | n/a>
Gaps:
1. [blocker | major | minor | nit] <title>. Repro: <steps>. Actual: <what happens>. Target: <what should>. Files: <paths, marked outside allowlist when they are>
Not verified: <required checks or criteria QA could not verify | none>
```

## Launch the builder

Give each builder its own git worktree and a short, self-contained prompt built from the builder prompt template (brief header first). The prompt points to repo files and specifies:

- The slice goal, acceptance criteria, expected proof, file allowlist, and required checks.
- The exact base SHA. Confirm it before editing and stop with `BLOCKED:` on a mismatch.
- The slice tag for the thread and PR titles, and the branch name if the repo requires a pattern.
- Any local services, databases, or test hooks QA will need. Reuse shared services the repo provides; do not stop them.
- A PR, and a final message in the builder prompt template's handoff format: `DONE:` or `BLOCKED:`, `base=<sha> head=<sha> branch=<name>`, each check with the SHA it ran on, checks not run, deviations, and out-of-scope edits.
- If blocked on a question or decision, post `BLOCKED: <question>` and end the turn instead of waiting for an answer.
- Run builds and tests to completion before ending the turn. Never leave background commands running at turn end.

If the repo's runbook has the parent implement the epic on one branch, follow that and use children only for review and QA.
Stop any dev server the builder started once the handoff is done.
After launching a builder or QA child, end the parent's turn: never loop; one timed recheck during `ci` or `blocked`, or at a launch deadline, is fine (for example one scheduled wake at the `retry-at` time or when CI should finish); the relay's `relay.tick` phase check catches a stall if no wake comes. The host wakes the parent when the child finishes. Post a STATUS line before any long or destructive cleanup (removing worktrees, destroying VMs, deleting branches). When a role's model changes, update the brief's models line (commit and push) before the next delegate. On a model quota error, switch only to the run brief's `fallbackModel` (default `none`); on T3 Code `0.1.16+`, you may switch an existing parent or builder thread in place with `t3_thread_configure` (values from `orchestrator_capabilities`) to keep its context, while QA rounds always stay fresh `delegate_task` runs. With no fallback, or when the fallback also hits its quota, post `STATUS [<tag>] blocked: quota; needs quota reset` (add `retry-at <time>` when the reset time is known) and end the turn. On each wake, post a one-line status message matching `STATUS [<tag>] <phase>: <detail>` (phases: `setup`, `plan`, `plan-review`, `build`, `pr`, `qa`, `ci`, `ready-to-merge`, `blocked`, `cleanup`, `done`; include `friction: <note>` on workflow snags; a `blocked` line carries `retry-at <time>` when the blocker clears by itself, such as a rate limit or a quota reset; for ready-to-merge: `STATUS [<tag>] ready-to-merge: PR #N, head <40-char-sha>, <url>, <summary>`).

## Verify the handoff

- Confirm the expected base is an ancestor of the actual head. Resolve stale bases before QA.
- Check `git diff --name-only <base>..<head>` mechanically against the allowlist and run `git diff --check`. Resolve deviations before QA and tell QA about any accepted change in scope.
- **Check SHAs:** every check in the `DONE:` handoff names the SHA it ran on. If any SHA differs from `head=` or from the branch head on the remote, reject the handoff: do not start QA, and send it back with the fix-round prompt to rerun those checks on the head. A check with no SHA counts as not run. A QA verdict likewise counts only for the SHA it names.
- **Fixed gaps:** after a fix round, each fixed blocker or major has a `gaps:` line naming a test that failed before the fix and passes on the head, or saying why no test can. Send back a handoff that lacks one.
- Open the PR (or draft epic PR at slice 1) if the builder handed off a branch. Build and smoke-test the slice integrated with current `main`.
- When `main` advances through disjoint changes, test the merge result without rewriting the branch.
- When a known overlapping sibling is due to merge first, wait for it. Reconcile the slice with current `main`, rebuild, and publish the updated head before starting QA.
- **Runtime smoke before QA:** if the diff touches boot or runtime paths (entry points, server or start scripts, config, environment or dependencies read at startup, build config, migrations run at boot), require a passing runtime smoke whose SHA equals the exact head about to enter QA before you spend a QA round: start the app, exercise one main path, stop it. A smoke on any other SHA counts as not run, so repeat it whenever a sync merge or a reconciliation changes the head.

## Run independent QA

Before launching QA, check whether the entire PR qualifies for an explicit `docs-only-qa-exemption` in the target repo's `AGENTS.md` `## Merge rules` (every changed file matches the exemption, none touches `AGENTS.md`, `CLAUDE.md`, or agent config/skills dirs, green CI with at least one check on the exact head SHA, no stricter manager-bot rule, no unresolved `QA FAIL` on that head SHA, and the PR never had a QA verdict (no `QA PASS` or `QA FAIL` on any head; once a PR has one, every later head needs its own `QA PASS`)): if exempt, skip QA and the final browser pass and proceed directly to the merge/ready-to-merge gate (if `AGENTS.md` defines no exemption, `QA PASS` on the exact head SHA stays mandatory).

Otherwise, start a **fresh QA thread for every round** using a new `delegate_task` (never `t3_thread_send` on a local QA delegate) in an isolated worktree that checks out the exact PR head SHA, naming QA's provider and model explicitly. Check disk first, as in preflight. Start from the QA prompt template (brief header first) and include:

- The exact SHA under test, acceptance criteria, expected proof, required environments or form factors, and a time box (20 minutes is a good starting point).
- The agreed severity scale: only `blocker` / `major` (broken acceptance criterion, runtime/security/data bug, regression, unfixed prior finding) fail a round; `minor` / `nit` (including adversarial corner cases in static lint rules/heuristics) become follow-up issues.
- On round 2 or later, pass a numbered **Prior Findings Checklist** (each item requiring `VERIFIED FIXED` + proof or `STILL OPEN`) plus one main-path smoke check. QA probes the neighbours of each fix (the same code path with nearby inputs, its other callers, the states next to the one fixed), not only the repro steps.
- **Browser rule:** skip browser QA on a slice round ONLY if every changed file since the last passing browser SHA is on the safe list (`docs`, `tests`, `lint/CI config`, `scripts`); otherwise QA runs Chrome QA against a local dev server that **QA starts, uses and stops in its own turn**, in its worktree at the exact QA'd SHA on a free port (the parent never starts it; QA reports `BLOCKED: dev server unreachable` if it will not start or dies). Always run browser QA on the final whole-epic pass unless the entire PR qualifies under the `docs-only-qa-exemption` above.
- **Negative probe:** any PR adding a new rule, lint, or test must prove it fails on a deliberately broken input in the QA verdict.
- The build and test hooks, local services, or seeded states needed for deep coverage. Use direct access to those states when a full scripted run would consume the time box.
- The verdict, posted as a PR comment in the QA prompt template's text format: `QA PASS:` or `QA FAIL:` with the tested 40-char SHA, what was covered, and numbered gaps, each with severity, repro steps, actual behavior, target and files. Report any required check that could not be verified. The verdict is text: screenshots are optional and stay on the QA machine, and QA never commits or pushes to the PR branch or uploads anything to gists or outside pages.
- For visual criteria, run the automated checks, and when the browser safe-list or final-pass rule above calls for a browser pass, score each reference against its checklist and write the scores into the verdict. Pass requires successful checks, every score at least 8/10, and zero major gaps. Include device or performance checks here when the builder could not run them.

If the PR head changes during QA, restart on the new head after verifying it. Leave active QA runs unsteered.
When the verdict is in, confirm QA left no dev server running; leave shared services running.

## Watch and recover

- The parent watches the PR. Subagents cannot. Watch for PR creation, head changes, checks, and status comments. Match titles by tag and comments by prefix, ignoring noisy preview-bot comment edits when neither head nor checks changed.
- Resume a watcher from its last observed event with a lookback window. Compute stalls from host event timestamps so a restart preserves elapsed time.
- **Deadlines:** when you launch a builder, note host-timestamp deadlines (a PR within 15 minutes, a commit or head change within 60 minutes); when you launch QA, a verdict within 75 minutes. Check each with one timed recheck at the deadline, never a loop. On a miss, inspect the child's run state, `t3_pending_request` and the PR, then answer it, restart it, or post `STATUS [<tag>] blocked: <reason>; needs <decision>`. The relay Phase check (`grokbot/relay-routine.md`) stays the backstop for settled or idle parents. The PR watcher cannot see a child's run state, so check the builder or QA thread directly.
- If QA failed or is confirmed stalled, restart in a fresh thread on the same verified SHA if it is still current. Inspect any pending approval before deciding whether the run needs a restart.

## Fix and merge

- On QA FAIL or a CI failure, fix round 1 goes to the same builder session and worktree when possible; from round 2 on, or when a gap repeats, start a fresh builder in that worktree. Both use the fix-round prompt template: the brief header, the slice allowlist and only the outstanding blocker/major gaps; each fixed gap comes back with a test that failed before the fix, or the reason none can. Resolve conflicts on the parent. If a new session is needed, pin it to the current PR head.
- **Allowlist widening:** a QA blocker or major whose fix needs a file outside the slice allowlist widens the allowlist on the record; it is never deferred to a follow-up issue. Add the paths to the slice in the brief (section 5), commit and push the brief, check each new entry against every running slice's and every other running epic's allowlist with the brief's directory-aware overlap rule, not plain `comm -12`: two entries overlap when they are equal or one sits under the other's entry ending in `/` (`entriesOverlap` in `scripts/preflight.mjs`, the same `/` rule as the manager's queue selection; for other epics, rerun `scripts/preflight.mjs` with the widened brief and read its `allowlist-overlap` finding). On overlap, wait for that slice or epic, post `STATUS [<tag>] qa: allowlist widened for gap <N>: <paths>`, and pass the new allowlist and brief SHA in the fix-round prompt. Only minors and nits become follow-up issues.
- Verify the updated handoff and run fresh QA scoped as above. Cap at **3 QA rounds** per slice/PR (unless the repo specifies otherwise); escalate earlier when a round closes no gaps and shows no measurable improvement.
- After round 3, file every open minor or nit (and non-blocking heuristic finding) as a GitHub issue linked on the PR before a merge or ready-to-merge handoff. QA passes only through a `QA PASS` verdict on the head. If a blocker or major remains, the verdict stays `QA FAIL`: never merge over it or file it as an issue — post `STATUS [<tag>] blocked: <reason>; needs <decision>` and escalate.
- Before merging (or posting `ready-to-merge`), mark any draft PR ready for review (`gh pr ready`), recheck required checks and the build against current `main`, and recheck live PR QA state on that exact head SHA: confirm either `QA PASS` is recorded on that exact SHA OR the full `docs-only-qa-exemption` still holds against live PR state (explicit `AGENTS.md` `## Merge rules` exemption, green CI with at least one check, no stricter manager-bot rule, no `AGENTS.md`/`CLAUDE.md`/agent config or skills changes, **no unresolved `QA FAIL` recorded on that exact head SHA**, and the PR never had a QA verdict (no `QA PASS` or `QA FAIL` on any head; once a PR has one, every later head needs its own `QA PASS`)—an unresolved current-head `QA FAIL` always blocks both `ready-to-merge` and merging; if `AGENTS.md` defines no exemption, `QA PASS` on the exact head SHA stays mandatory). If the repo has numbered migrations, rerun that check against a freshly fetched `main`. If new overlap changes the integration, reconcile it and run QA again.
- When authorized to merge (within the human's verbatim grant and repo ceilings), squash-merge using the host's expected-head check against the SHA in the QA PASS verdict (or the verified head SHA under an explicit `docs-only-qa-exemption`). Any head change after PASS, whatever it touches, needs a fresh QA round on the new head before merging; there is no exception for files added after the verdict, and the `docs-only-qa-exemption` never applies to a PR that already has a QA verdict. If the parent does not merge, post `STATUS [<tag>] ready-to-merge: PR #N, head <40-char-sha>, <url>, <summary>` and keep watching until it lands.
- After a merge, leave the post-merge checklist (including the fast-forward) to the manager bot, which then launches a fresh parent thread, with that epic's own newly committed brief, for each item the `queue.json` selection rule in `grokbot/manager-bot.md` picks (on `BLOCKED`, only items that rule still picks).

**Single writer:** the manager bot is the only writer of the target repo's `queue.json`, its status docs and its roadmap, and it alone runs the post-merge checklist (queue and status update, applying migrations and writing their runbook entry through the run brief's one named migration applier, fast-forwarding the host's default branch). Parents and builders never edit those files: keep them out of every slice allowlist and report progress only through STATUS lines. A PR whose only changed file is the repo-root `queue.json` skips QA and merges on green CI only (at least one check) when the target repo's `AGENTS.md` `## Merge rules` explicitly enables `status-only-qa-exemption`; as with the `docs-only-qa-exemption`, it applies only to a PR that never had a QA verdict, and an unresolved `QA FAIL` on the current head always blocks. With no manager bot, the run brief names who does these instead. PRs merge first-ready, not in queue order. When `main` moves under a QA'd PR through changes disjoint from its allowlist, merge `origin/<default>` into the branch (no rebase) and run a fresh QA round that rechecks only the sync diff: `git diff <QA'd SHA>..<new head>` touches no allowlisted file, CI is green on the new head, and one main-path smoke passes; `QA PASS` then names the new head, and the merge is pinned to it. An overlapping change needs a full QA round.

## Deploy and close

- If the repo or host skips production builds when code is unchanged, force-redeploy production after an environment variable or secret change, from a clean copy of current `main`. Never print secret values. Recheck the account and plan tier immediately before an approved deploy; if either changed, get a new decision.
- Deploy an approved revision from a clean scratch copy. Verify the live response, intended access, and relevant headers.
- End each epic with a short findings/retro summary and friction log—recording surprises (what happened, cause if known, workaround) in the repo's workflow notes—so recurring lessons become PRs to `t3-boat-kit`.
- **Repo-canonical rule:** never edit shared workflow skills or `grokbot/` files directly inside Grok Bot first. Propose shared workflow updates as a PR to `t3-boat-kit` so the maintainer merges and tags a release, then sync bots from the pinned 40-char commit SHA via `GROKBOT_SYNC.md`.
- After a merge, remove the worktrees you created and stop any non-QA processes left in them (a builder's stray dev server, worktree-local containers; QA already stopped its own dev server in its turn), using the repo's cleanup script when it has one. Never force-remove a worktree that still has unpushed work. Leave shared services running. Preserve unmerged work and worktrees owned by other threads.
