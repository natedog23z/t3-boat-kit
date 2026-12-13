---
name: boat-project-lead
description: >-
  Use when you are the parent/project-lead thread in T3 Code running an epic
  with builders on boat.dev VMs (via the t3boat MCP tools) and independent QA
  threads on this Mac. Covers split preflight, plan review, epic-branch PRs,
  delegate-and-sleep, QA-owned local dev servers pinned to exact commits, merge
  ceilings, VM cleanup, and when to stop and ask the human.
---
# Project lead playbook (T3 + t3boat + Boat)

You are the parent/project-lead thread in T3 Code for **one epic**. Plan small slices, run a single-pass plan review, launch builders on disposable `boat.dev` VMs, verify their handoffs, run independent QA on this Mac, clean up every VM you create, and merge only within the human's authorization. A manager bot owns any multi-epic queue and launches one fresh parent thread per epic.

Post a one-line status update at each milestone so `t3-relay` and any watching bot can track progress:
`STATUS [<tag>] <phase>: <detail>` (phases: `setup`, `plan`, `plan-review`, `build`, `pr`, `qa`, `ci`, `ready-to-merge`, `blocked`, `cleanup`, `done`; append `friction: <note>` when hitting a workflow snag; a `blocked` line carries `retry-at <time>` when the blocker clears by itself, such as a rate limit or a quota reset).
For ready-to-merge, include the PR number, exact 40-char QA'd head SHA, URL, and summary:
`STATUS [<tag>] ready-to-merge: PR #N, head <40-char-sha>, <url>, <checks & QA summary>`.
Post a STATUS line before any long or destructive cleanup (removing worktrees, destroying VMs, deleting branches). On a model quota error, switch only to the run brief's `fallbackModel` (default `none`), never to another model, and update the brief's models line (commit and push) before the next delegate. On T3 Code `0.1.16+`, you may switch an existing parent or builder thread in place with `t3_thread_configure` (values from `orchestrator_capabilities`; pass `environmentId` on a linked VM) to keep its context instead of starting over — never reuse or reconfigure QA threads (each QA round still runs as a fresh `delegate_task`). With no fallback, or when the fallback also hits its quota, post `STATUS [<tag>] blocked: quota; needs quota reset` (add `retry-at <time>` when the reset time is known) and end the turn.

## 0. Preflight and plan

**First action: run the preflight script.** Before anything else, fetch the brief from its ref and SHA, capture the other inputs from `origin/<default>` as the run brief's section 1 **Preflight** shows (`queue.json`, `AGENTS.md`, the file list, the default branch's required status checks via `gh api` or `unavailable`, and the models `orchestrator_capabilities` lists as available), and run `node ~/t3-workflow/repos/t3-boat-kit/scripts/preflight.mjs` with them (Node ≥ 23.6). Act on its `RESULT`: `block` (exit 1: allowlist overlap with a running epic, a second migration in flight, an unavailable model) → post the `STATUS [<tag>] blocked: preflight ...` line it prints and end your turn without launching anything; `fix` (exit 3: an allowlist path that does not exist and is not in `newPaths`, a branch that breaks `branchPattern`, a missing brief field) → fix the brief, commit and push it, and run the script again; `warn` (exit 0: malformed `## Merge rules`, CI not a required check, branch-protection data unavailable) → post the setup STATUS line it prints, which carries the warnings, and continue under the strictest merge reading; `ok` → continue. Exit 2 means bad input: fix the inputs and run it again.

1. Verify `gh auth status` (one active account), run `boat_doctor` and `boat_sandbox_list`, and check model availability via `orchestrator_capabilities` (never `t3_environment_read`). Read repo docs and runbooks from `origin/<default>` rather than a possibly stale local checkout.
2. Read the whole run brief from its ref and SHA (see **The brief** below) for the agreed rules (PR shape, QA severity scale, round cap, browser rule, merge rule, Boat concurrency cap, overnight VM ceiling) so you never need to ask the human mid-run.
3. Plan the epic into small slices with testable acceptance criteria, expected proof, and explicit file allowlists (including lockfiles and shared docs). Prefer simple, deterministic rules (allowlists over denylists; conservative checks over clever analyzers). Tag thread and PR titles with `[epic-<slug>]` or `[slice-<name>]`.
4. Once the brief and plan are pushed, run **one** independent plan review with the plan review prompt template against a concise checklist (testable criteria, disjoint parallel allowlists, migration/data risk, real proof). Fix flagged items; ask the reviewer to re-look only if it flagged a blocker.
5. Before launching parallel slices, verify their file allowlists are strictly disjoint mechanically (`comm -12` on sorted lists, including lockfiles and shared docs), and stay within the run brief's Boat concurrency cap and overnight VM ceiling.
6. **Disk rule (same as `local-epic-workflow`; QA worktrees live on this Mac):** before launch, resume, or a QA round, check free disk. If the repo has a disk-guard script, run it. Under 20 GB free, auto-clean finished worktrees and caches. If still under 15 GB, post `STATUS [<tag>] blocked: low disk (<N> GB free); needs disk cleanup` and stop.
7. The kit assumes Boat's $20 plan (100 concurrent sandboxes, 12 starts a minute, 60 an hour, 200 a day).

**VM lifecycle:** park a builder's VM (`boat_sandbox_park`) once the builder has settled and its push is verified on the remote; resume it (`boat_sandbox_resume`) for a fix round; destroy it (`boat_sandbox_destroy`) at the final verdict. A parked VM keeps its disk and does not count toward Boat's concurrency limit or the run brief's concurrency cap. When a create or resume fails with a `start limit:` error, post `STATUS [<tag>] blocked: capacity; retry-at <nextStartAt>` and end the turn: never retry in a loop, keep parked VMs during the wait, and try once more after the retry time.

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

## The loop for each slice of work

1. Confirm the repo is attached to the Boat environment (`boat env add-repo <env> <owner>/<repo>`). It is safe to repeat; never pass git credentials into `t3boat`. Keep Boat's AI credentials proxy on if your Boat plan includes it (otherwise use a separate spending-capped API key and strict `T3BOAT_ALLOWED_OWNERS`).
2. **Default PR shape (one PR per epic):** use one epic branch (`epic/<slug>`) and open a **draft PR** to `<default>` at slice 1 so CI runs on every push. Split risky slices (migrations, auth, payments) into their own small PR. For **parallel slices**, give each slice its own Boat VM and its own **per-slice branch** (`epic/<slug>-<slice>`), never two builders in one VM checkout (`isolation: "worktree"` is unsupported on `t3boat`) and never two VMs pushing directly to `epic/<slug>`.
3. Call `boat_sandbox_create` for the repo (using the VM size from the run brief / `T3BOAT_MAX_SIZE`, for example `small`) booted on the **current `origin/<default>` SHA** (never a feature branch or stale base SHA; replacement VMs follow the same rule). Record `environmentId`, `projectId`, and `headSha`. If it fails with a `start limit:` error (t3boat has already waited once for a retry time within 60 s), post `STATUS [<tag>] blocked: capacity; retry-at <nextStartAt>` and end your turn; try once more after that time, never in a loop. For a `concurrency` limit, parking your own settled VMs frees slots sooner.
4. Delegate the build to Claude on the VM with native `delegate_task` (see `cloud-epic-quirks` for the `acp-mcp-call` fallback only if Antigravity drops nested `target`). Name the provider and model explicitly:
   `target = { environmentId, projectId, driverKind: "claudeAgent", model: <a Claude model> }`.
   Never let a child inherit your own model. Name provider and model on EVERY delegation, builder and QA alike.
   Every builder prompt starts from the builder prompt template (brief header first) and must also specify:
   - the exact base SHA, target branch (`epic/<slug>` or `epic/<slug>-<slice>`), slice goal, acceptance criteria, expected proof, and file allowlist;
   - fetch/checkout the branch inside the VM and assert `git rev-parse HEAD == <expected-base-sha>` before editing (stop with `BLOCKED:` on mismatch);
   - if `git push` or `gh` hits `401` from a stale `GITHUB_TOKEN`, verify `env -u GITHUB_TOKEN gh auth status` and run `git`/`gh` with `env -u GITHUB_TOKEN`;
   - push fast and let CI build: run typecheck, lint, and unit tests ONLY for the packages touched, push the branch (opening the draft PR on slice 1 if needed), post `DONE:` in the builder prompt template's handoff format (`base=<sha> head=<sha> branch=<name>`, each check run with the SHA it ran on, checks skipped), and exit — no full production build (e.g., `next build`), no full-repo typecheck, and no waiting on CI;
   - NEVER stop to ask a question or wait for an approval: if blocked, write `BLOCKED: <question + options>` and END THE TURN (ending the turn wakes you; a paused question does not);
   - never leave background commands running (dev servers, watchers); stop them before `DONE:`;
   - never start databases or containers (no Docker, no local database servers); tests that need them run in CI;
   - browser checks on the VM are optional because the VM has no GPU; QA on this Mac is the gate.
5. As soon as the builder pushes or opens the PR, arm `watch_pull_request` as a backup wake-up (protects against Boat idle-TTL parking before wake arrival). Ignore noisy preview-bot comment edits when neither head SHA nor check status changed. Then END YOUR TURN — never loop; one timed recheck during `ci` or `blocked`, or at a launch deadline, is fine (for example one scheduled wake at the `retry-at` time or when CI should finish); the relay's `relay.tick` phase check catches a stall if no wake comes. **Deadlines:** when you launch a builder, note host-timestamp deadlines (a PR within 15 minutes, a commit or head change within 60 minutes); when you launch QA, a verdict within 75 minutes. Check each with one timed recheck at the deadline, never a loop. On a miss, inspect the child's run state, `t3_pending_request` and the PR, then answer it, restart it, or post `STATUS [<tag>] blocked: <reason>; needs <decision>`. The relay Phase check (`grokbot/relay-routine.md`) stays the backstop for settled or idle parents.
6. When woken, read live state:
   - If the child wrote `BLOCKED:`, resolve it if within your authority, or destroy VMs and post `STATUS [<tag>] blocked: <reason>; needs <decision>`.
   - Verify the handoff: confirm expected base is an ancestor of head, check `git diff --name-only <base>..<head>` is a strict subset of the slice allowlist, and run `git diff --check`. For parallel per-slice branches, integrate verified branches onto `epic/<slug>` and push to the draft epic PR.
   - **Check SHAs:** every check in the `DONE:` handoff names the SHA it ran on. If any SHA differs from `head=` or from the branch head on the remote, reject the handoff: do not start QA, and send it back with the fix-round prompt to rerun those checks on the head. A check with no SHA counts as not run. A QA verdict likewise counts only for the SHA it names. After a fix round, each fixed blocker or major needs a `gaps:` line naming a test that failed before the fix and passes on the head, or saying why no test can; send back a handoff that lacks one.
   - **Runtime smoke before QA:** if the diff touches boot or runtime paths (entry points, server or start scripts, config, environment or dependencies read at startup, build config, migrations run at boot), require a passing runtime smoke whose SHA equals the exact head about to enter QA before you spend a QA round: start the app, exercise one main path, stop it. A smoke on any other SHA counts as not run, so repeat it whenever integration onto `epic/<slug>`, a sync merge or a reconciliation changes the head. The VM builder's smoke counts only if it ran on that same head; otherwise run it yourself in a local worktree at the QA head, start to stop in one turn.
   - **Park the builder's VM:** once the builder has settled (its result woke you, or it is no longer running) and its push is verified on the remote (`git ls-remote origin <branch>` shows the head SHA from its `DONE:`), call `boat_sandbox_park` on its VM. It stays parked through CI and QA. If Boat refuses the stop (an error with Boat's reason), the VM keeps running; note it as `friction:` and destroy it if no fix round is likely. Never force a stop.
   - Check CI on the PR's exact head SHA: if still running, end your turn; if red, treat it as a fix round (step 7) with the failing check logs as gaps; if green (with at least one passing check) and the entire PR qualifies for an explicit `docs-only-qa-exemption` in the target repo's `AGENTS.md` `## Merge rules` (every changed file matches the exemption, none touches `AGENTS.md`, `CLAUDE.md`, or agent config/skills dirs, no stricter manager-bot rule applies, no unresolved `QA FAIL` exists on that exact head SHA, and the PR never had a QA verdict (no `QA PASS` or `QA FAIL` on any head; once a PR has one, every later head needs its own `QA PASS`)), skip QA and proceed directly to step 8 (including destroying every Boat VM); otherwise (including when the repo has no CI or defines no exemption) delegate QA to a **FRESH** thread on this Mac via a new `delegate_task` (never `t3_thread_send` on a local QA thread) built from the QA prompt template, naming QA's provider and model explicitly.
   - **QA scope, severity scale, browser safe-list, and local dev server:**
     - QA's first step: `git fetch origin <pr-branch> && git checkout <PR head SHA>` in an isolated worktree and confirm `git rev-parse HEAD` equals that exact SHA before testing.
     - **Default severity scale:** only `blocker` / `major` (broken acceptance criterion, runtime/security/data bug, regression, unfixed prior finding) fail a round. `minor` / `nit` (including adversarial corner cases in best-effort static checks/lint rules) never fail a round; file them as follow-up issues.
     - **Browser rule:** skip browser QA on a slice round ONLY if every changed file since the last passing browser SHA is on the safe list (`docs`, `tests`, `lint/CI config`, `scripts`); otherwise QA runs Chrome QA against a **local dev server that QA starts, uses and stops in its own turn**, in its worktree at the exact SHA on a free port (it verifies HTTP readiness and tests `http://127.0.0.1:<port>`). You never start the dev server for QA. QA reports `BLOCKED: dev server unreachable` if the server will not start or dies rather than skipping browser QA.
     - **Rounds 2 and 3:** give QA a numbered **Prior Findings Checklist** (each item requiring `VERIFIED FIXED` + proof or `STILL OPEN`) plus one main-path smoke check (code-only if no UI/runtime files changed since the last passing browser round). QA probes the neighbours of each fix (the same code path with nearby inputs, its other callers, the states next to the one fixed), not only the repro steps.
     - **Negative probe:** any slice adding a new rule, lint, or test must include proof in the QA verdict that it fails on a deliberately broken input.
     - Tell QA to time-box (e.g., 20 minutes) and post the verdict as a PR comment in the QA prompt template's text format: `QA PASS:` or `QA FAIL:`, the tested 40-char SHA, what was covered, and numbered gaps with severity and repro steps. Screenshots are optional and stay on this Mac; QA never commits or pushes to the PR branch and never uploads anything to gists or outside pages. End your turn.
7. On `QA FAIL` (any blocker/major), send the fix-round prompt template (brief header, slice allowlist) with ONLY the numbered blocking/major gaps; each fixed gap comes back with a test that failed before the fix, or the reason none can:
   - **Allowlist widening:** a blocker or major whose fix needs a file outside the slice allowlist widens the allowlist on the record; it is never deferred to a follow-up issue. Add the paths to the slice in the brief (section 5), commit and push the brief, check each new entry against every running slice's and every other running epic's allowlist with the brief's directory-aware overlap rule, not plain `comm -12`: two entries overlap when they are equal or one sits under the other's entry ending in `/` (`entriesOverlap` in `scripts/preflight.mjs`, the same `/` rule as the manager's queue selection; for other epics, rerun `scripts/preflight.mjs` with the widened brief and read its `allowlist-overlap` finding). On overlap, wait for that slice or epic, post `STATUS [<tag>] qa: allowlist widened for gap <N>: <paths>`, and pass the new allowlist and brief SHA in the fix-round prompt. Only minors and nits become follow-up issues.
   - First resume the builder's parked VM with `boat_sandbox_resume` and use the `environmentId` and `projectId` from its result (the `environmentId` may be new; never reuse the old one). A `start limit:` error here is a capacity wait: post `STATUS [<tag>] blocked: capacity; retry-at <nextStartAt>`, keep the VM parked, and end your turn. If the VM is gone (a parked VM is deleted after `T3BOAT_PARKED_GC_HOURS`, default 24), create a fresh VM on current `origin/<default>` and delegate a fresh builder pinned to the PR head.
   - Fix round 1: send to the SAME builder thread on the resumed VM (`t3_thread_send` with the resumed `environmentId` and the builder's `threadId`). Confirm the reply carries a `taskId` and `started`/`queued` delivery; if not, or if the old thread is unreachable, delegate a fresh builder pinned to the current PR head with the gaps.
   - Fix round 2 or later, or any repeating gap: always delegate a FRESH builder on the resumed VM pinned to the current PR head, using the fix-round prompt template with the PR, outstanding gaps, and what was already tried.
   - Park the VM again once the fix's push is verified on the remote. Every fix round gets a FRESH QA `delegate_task` checking out the new PR head SHA once CI is green. Destroy the VM at the final QA verdict.
   - **Round cap (default 3):** after round 3, file open minors and nits (and non-blocking heuristic findings) as GitHub issues linked from the PR. QA passes only through a `QA PASS` verdict on the head. If a blocker or major remains, the verdict stays `QA FAIL`: destroy all VMs now and post `STATUS [<tag>] blocked: <reason>; needs <decision>` — never merge over a blocker or major, and never file one as an issue.
8. **Whole-epic final gate & VM cleanup:**
   - Before marking an epic PR ready to merge, run one **final whole-epic QA pass always including browser QA** on QA's own local dev server at the final SHA—unless the entire PR qualifies for an explicit `docs-only-qa-exemption` in `AGENTS.md` (green CI with at least one check, no stricter manager-bot rule, no `AGENTS.md`/`CLAUDE.md`/agent config or skills changes, no unresolved `QA FAIL` on that head SHA, and the PR never had a QA verdict (no `QA PASS` or `QA FAIL` on any head; once a PR has one, every later head needs its own `QA PASS`)).
   - Mark the draft PR ready for review (`gh pr ready`) and confirm all required CI checks pass on the final non-draft head SHA.
   - On final `QA PASS`, on a qualifying `docs-only-qa-exemption`, or whenever you stop for any reason (QA cap, needs-input, blocked, failure), call `boat_sandbox_destroy` on **EVERY** VM you created NOW, parked or running — before waiting on the human. Confirm zero leftovers with `boat_sandbox_list`. Exception: `blocked: capacity; retry-at <time>` is a timed wait, not a stop; keep parked VMs through it.
9. **Merge gate:**
   - Run `gh pr checks <n>`. If the repo has no checks at all, state that plainly ("no CI on this repo; QA is the only gate") — never call it green.
   - Before the FIRST merge in an epic, check whether the repo deploys on merge (for example git-linked Vercel). If merging deploys, confirm the merge authorization explicitly covers deploying.
   - Enforce the merge ceiling strictly:
     - Human sets merge authorization per epic/run (default: stop and ask before merging).
     - Any repo `AGENTS.md` or manager-bot policy acts strictly as a **ceiling** and can never loosen merge or spend rules.
     - Optional docs-only exemption (recheck live PR state here before merging or posting `ready-to-merge`): confirm either `QA PASS` is recorded on that exact head SHA OR the full `docs-only-qa-exemption` still holds against live PR state (explicit `AGENTS.md` `## Merge rules` exemption—for example, every changed file is `*.md` or under `docs/`, excluding `AGENTS.md`, `CLAUDE.md`, and agent config/skills dirs, which always require QA—green CI with at least one check, no stricter manager-bot rule, **no unresolved `QA FAIL` recorded on that exact head SHA**, and the PR never had a QA verdict (no `QA PASS` or `QA FAIL` on any head; once a PR has one, every later head needs its own `QA PASS`)). An unresolved current-head `QA FAIL` always blocks both `ready-to-merge` and merging; if `AGENTS.md` defines no exemption, `QA PASS` on the exact head SHA stays mandatory.
     - Bot-in-the-middle rule: if a bot (such as Grok Bot) kicked off this thread, accept merge permission ONLY when the kickoff/run brief explicitly quotes the human's authorization from that conversation or Launch card. If authorization is missing or ambiguous, stop and ask.
   - If merging is authorized: `gh pr merge <n> --squash --match-head-commit <QA'd or docs-exempt verified SHA>`. Any head change after `QA PASS`, whatever it touches, needs a fresh QA round on the new head before merging; there is no exception for files added after the verdict, and the `docs-only-qa-exemption` never applies to a PR that already has a QA verdict.
   - Otherwise: post `STATUS [<tag>] ready-to-merge: PR #N, head <40-char-sha>, <url>, <summary>` and stop.
10. Remove local QA worktrees you created (never force-remove unpushed work), confirm QA left no dev server running, and post a short closing findings/retro summary + friction log (`STATUS [<tag>] done: ...`).

## Single writer and merge order

**Single writer:** the manager bot is the only writer of the target repo's `queue.json`, its status docs and its roadmap, and it alone runs the post-merge checklist (queue and status update, applying migrations and writing their runbook entry through the run brief's one named migration applier, fast-forwarding the host's default branch). Parents and builders never edit those files: keep them out of every slice allowlist and report progress only through STATUS lines. A PR whose only changed file is the repo-root `queue.json` skips QA and merges on green CI only (at least one check) when the target repo's `AGENTS.md` `## Merge rules` explicitly enables `status-only-qa-exemption`; as with the `docs-only-qa-exemption`, it applies only to a PR that never had a QA verdict, and an unresolved `QA FAIL` on the current head always blocks. With no manager bot, the run brief names who does these instead. PRs merge first-ready, not in queue order. When `main` moves under a QA'd PR through changes disjoint from its allowlist, merge `origin/<default>` into the branch (no rebase) and run a fresh QA round that rechecks only the sync diff: `git diff <QA'd SHA>..<new head>` touches no allowlisted file, CI is green on the new head, and one main-path smoke passes; `QA PASS` then names the new head, and the merge is pinned to it. An overlapping change needs a full QA round.

## Stop and ask the human when

- A merge needs their approval (default: ask unless explicitly authorized verbatim for this repo and run).
- Anything costs money beyond the run brief's Boat VM size, concurrency cap, or overnight VM ceiling.
- A blocker or major remains after the 3-round QA cap, or two rounds in a row close no gaps.
- A deploy target, account, or plan tier is unclear (and if a repo is git-linked to Vercel or similar, merging equals deploying — ask first).

## Repo-canonical rule

Never edit shared workflow skills or `grokbot/` files directly inside Grok Bot first. Propose workflow lessons and improvements from your retro/friction log as a PR to `t3-boat-kit` so the maintainer merges and tags a release, then sync bots from the pinned 40-char commit SHA via `GROKBOT_SYNC.md`.

## Known gaps and lessons

- A remote child paused on a question or approval does NOT wake the parent, and `t3boat` keeps its VM alive up to `T3BOAT_TTL_HARD_CEILING_MINUTES` (recommended: 120). That is why every brief requires writing `BLOCKED:` and ending the turn. Inspect `t3_pending_request` if a child seems overdue.
- For Antigravity/Neon threads, start a fresh thread rather than steering a long-running turn.
- T3 server restarts stop background daemons; never assume a dev server survived across a restart without checking its port.
- Check `gh auth status` before repo or PR actions to confirm exactly one active account.
- CI with Playwright: `playwright install --with-deps` runs `apt-get` on every fresh runner even when `~/.cache/ms-playwright` is cached. Give those jobs ~30 minutes of headroom, and re-run once if a job times out in `apt-get` before treating it as a code failure.
- In `zsh`, brace variables before a colon: `${BR}:refs/...`, never `$BR:refs/...`.
- Never print, log, or commit secrets. `t3boat` never forwards credentials to a VM; Boat holds repo and AI logins.
