---
name: cloud-epic-workflow
description: >-
  Use when running a multi-slice software epic from a parent thread with cloud
  builders, independent QA, and owner decisions for merge, deploy, and spend.
---
# Cloud epic workflow

You are the parent for one epic. Plan the slices, launch builders, verify their handoffs, run independent QA, clean up every VM you create, and merge within the owner's authorization.
Tag thread and PR titles with `[epic-<slug>]` or `[slice-<name>]`. Record each builder session and PR under its slice tag.
If a relay is configured, wake the owner only for needs-input, ready-to-merge, blocked, failed-run, or epic-done events. The parent owns execution for this epic; a manager bot owns any multi-epic queue and launches one fresh parent thread per epic.

## Choosing local vs cloud

Use the cloud workflow to offload builds from a busy machine or to run parallel slices; QA still runs locally either way. Use the [local-epic-workflow](sand-workflow:local-epic-workflow) skill (`skills/local-epic-workflow/SKILL.md`; `sand-workflow:` is Grok Bot's Private Skills link scheme) when the machine has headroom, the repo needs local services, databases or migrations, or cloud providers lack the access the work requires. Pick one skill at the start of the epic and stay with it unless a blocker forces a switch.

## Preflight and plan

- **First action: run the preflight script.** Before anything else, fetch the brief from its ref and SHA, capture the other inputs from `origin/<default>` as the run brief's section 1 **Preflight** shows (`queue.json`, `AGENTS.md`, the file list, the default branch's required status checks via `gh api` or `unavailable`, and the models `orchestrator_capabilities` lists as available), and run `node ~/t3-workflow/repos/t3-boat-kit/scripts/preflight.mjs` with them (Node ≥ 23.6). Act on its `RESULT`: `block` (exit 1: allowlist overlap with a running epic, a second migration in flight, an unavailable model) → post the `STATUS [<tag>] blocked: preflight ...` line it prints and end your turn without launching anything; `fix` (exit 3: an allowlist path that does not exist and is not in `newPaths`, a branch that breaks `branchPattern`, a missing brief field) → fix the brief, commit and push it, and run the script again; `warn` (exit 0: malformed `## Merge rules`, CI not a required check, branch-protection data unavailable) → post the setup STATUS line it prints, which carries the warnings, and continue under the strictest merge reading; `ok` → continue. Exit 2 means bad input: fix the inputs and run it again.
- **Split preflight:** before launch, the manager bot verifies live T3 threads/links, open PRs, `origin/<default>` SHA, and roadmap readability, and settles all owner decisions in the run brief. At epic start, the parent checks model availability via `orchestrator_capabilities` (never `t3_environment_read`), checks local `boat_doctor` / `boat_sandbox_list`, and reads repo docs and runbooks from `origin/<default>` rather than a possibly stale local checkout.
- **Disk rule (same as [local-epic-workflow](sand-workflow:local-epic-workflow), because QA worktrees live on this machine in both workflows):** before launch, resume, or a QA round, check free disk. If the repo has a disk-guard script, run it. Under 20 GB free, auto-clean finished worktrees and caches. If still under 15 GB, post `STATUS [<tag>] blocked: low disk (<N> GB free); needs disk cleanup` and stop.
- The kit assumes Boat's $20 plan (100 concurrent sandboxes, 12 starts a minute, 60 an hour, 200 a day). t3boat paces creates and resumes to those start limits.
- Check the active git-host account. For a planned deploy, verify the target account and plan tier and record them with the deploy decision.
- Smoke-test a cloud provider's checkout and branch push when its repo access, environment, or launch path is unproven. Resolve human-only setup, such as repo grants or workspace trust, before launching slices.
- Confirm that PRs run a meaningful build or test check. If one is missing, include it in authorized setup work.
- Follow repo rules for setup changes. Assign each independently shippable slice the expected proof and a file allowlist (including lockfiles and shared docs). Put distinct files or separate insertion points for shared code on the approved base before launching parallel builders.
- Write testable acceptance criteria. Measure targets against references where applicable and identify invariants worth automating.
- **Prefer simple, deterministic checks:** allowlists over denylists, conservative rules over clever analyzers. Clever heuristics invite endless QA edge cases.
- **Disjoint parallel allowlists (checked mechanically):** keep parallel slices' file allowlists strictly disjoint, including lockfiles and shared docs. Check pairwise overlap mechanically (for example `comm -12` on sorted allowlists) before launching parallel builders.
- **Plan review gate:** once the brief and plan are pushed (see **The brief** below), run one independent plan review with the plan review prompt template against a concise checklist (testable acceptance criteria, disjoint parallel allowlists, migration/data risk, real proof). Fix flagged items; ask the reviewer for a re-look only if it raised a blocker.
- **Settle owner decisions before launch:** confirm the QA severity scale, round cap, browser QA rule, PR shape, merge authority, Boat VM concurrency/overnight ceilings, and wake rule in the run brief so the parent never asks the owner mid-run. Get explicit approval before deploying or incurring spend beyond the brief.
- **Bot-in-the-middle merge rule:** when a bot (such as Grok Bot) writes the kickoff prompt or run brief for a parent thread, it may pass merge permission ONLY when the human explicitly granted it in that conversation or on the Launch card—quoting the human's grant verbatim—and within the project's merge ceiling (repo `AGENTS.md` and manager-bot rules act strictly as ceilings and never loosen merge or spend rules). Otherwise the kickoff must instruct the parent to *"stop and ask before merging"*.

Use one pending question per owner decision. Treat its direct answer as authoritative. If a relay conflicts and the discrepancy remains unresolved, pause the affected action and ask. Check live state before acting on a relay so late or repeated messages are safe.

## PR shape and parallel slices

- **Default PR shape (one PR per epic):** create one epic branch (`epic/<slug>`) and open a **draft PR** to the default branch at slice 1 so CI runs on every push. Land each slice on `epic/<slug>`. Split risky slices (migrations, auth, payments) into their own small PR instead of bundling them into the epic PR. (If the run brief selects one PR per slice, open one PR per slice instead.)
- **Parallel Boat slices on an epic branch:** never run two concurrent builders in the same VM working tree (`isolation: "worktree"` is unsupported on `t3boat`), and never have two VMs push directly to the same `epic/<slug>` branch. Run each parallel slice in its own Boat VM (within the run brief's Boat concurrency cap and overnight VM ceiling) on its own **per-slice branch** (`epic/<slug>-<slice>`). When each slice returns, verify `git diff --name-only <base>..<head>` is a strict subset of its allowlist plus `git diff --check`, then integrate it onto `epic/<slug>` and push to the draft epic PR.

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

Start each builder from the builder prompt template (brief header first) and keep it short and self-contained. It points to repo files and specifies:

- The slice goal, acceptance criteria, expected proof, file allowlist (including lockfiles if needed), and required checks.
- The exact base SHA and target branch name (`epic/<slug>` for sequential slices or `epic/<slug>-<slice>` for parallel slices). Require the builder to fetch/checkout that branch and assert `git rev-parse HEAD == <expected-base-sha>` before editing, stopping with `BLOCKED:` on any mismatch.
- The slice tag for the PR title (or commit/handoff note when targeting the epic branch).
- Any test hooks or automated invariant checks QA needs to reach and verify relevant states.
- A PR comment (or final handoff message when pushing a per-slice branch) in the builder prompt template's handoff format: `DONE:` or `BLOCKED:`, `base=<sha> head=<sha> branch=<name>`, each check with the SHA it ran on, checks not run, deviations, and out-of-scope edits.
- If blocked on a question or decision, post `BLOCKED: <question>` and end the turn instead of waiting for an answer.
- Run its checks to completion before ending the turn. Never leave background commands running at turn end. A builder on a remote environment runs only the fast checks described below.
- Never start databases or containers (no Docker, no local database servers). Tests that need them run in CI.

On a setup failure before edits, retry once, then switch to an available authorized provider with the same prompt and base; update the brief's models line first and pass the new brief SHA.

## Builders on a linked remote environment

When the builder runs on a remote environment linked to the parent's machine, such as a disposable Boat VM, delegate so the host wakes the parent:

- Before creating the remote environment, attach the repo to the environment provider so the provider's own authenticated clone is on the machine at boot. Do this even if it's already attached; it's safe to repeat. Let the provider own the clone, never pass git credentials into the sandbox tooling, and keep Boat's AI credentials proxy on if your Boat plan includes it (otherwise use a separate spending-capped API key and strict `T3BOAT_ALLOWED_OWNERS`).
- **Boot on current `origin/<default>`:** always create each VM (including replacement VMs) on the current `origin/<default>` SHA and fetch/checkout the epic or slice branch inside the VM; booting on a feature branch or stale base SHA can fail once the default branch moves.
- Before delegating, confirm the repo is registered as a project on the remote environment and record its `projectId`. Without it, the host can fall back to a standalone thread that never reports back.
- Launch the builder from the parent with the host's native `delegate_task` tool, targeting `{ environmentId, projectId, driverKind, model }` named explicitly. Never launch a standalone thread on the remote environment, and don't have the remote thread message the parent: links only go one way. *(If an Antigravity build drops nested `target`, see `cloud-epic-quirks` for the `acp-mcp-call` fallback.)*
- Launch the builder at the highest permission mode the owner authorized, capped by the parent's mode and the link, so routine approvals don't stall it.
- Respect the run brief's Boat VM concurrency cap and overnight VM ceiling. Cap each VM's lifetime at about two hours (`T3BOAT_TTL_HARD_CEILING_MINUTES=120`) so a stalled child can't keep it running unnoticed.
- After delegating, end the parent's turn. Don't check task status in a loop: never loop; one timed recheck during `ci` or `blocked`, or at a launch deadline, is fine (for example one scheduled wake at the `retry-at` time or when CI should finish); the relay's `relay.tick` phase check catches a stall if no wake comes. The host wakes the parent when the child finishes.
- Post a STATUS line before any long or destructive cleanup (removing worktrees, destroying VMs, deleting branches). On a model quota error, switch only to the run brief's `fallbackModel` (default `none`), never to another model, and update the brief's models line (commit and push) before the next delegate. On T3 Code `0.1.16+`, you may switch an existing parent or builder thread in place with `t3_thread_configure` (values from `orchestrator_capabilities`; pass `environmentId` on a linked VM) to keep its context instead of starting over — never reuse or reconfigure QA threads (each QA round still runs as a fresh `delegate_task`). With no fallback, or when the fallback also hits its quota, post `STATUS [<tag>] blocked: quota; needs quota reset` (add `retry-at <time>` when the reset time is known) and end the turn.
- On each wake, post a one-line status message matching `STATUS [<tag>] <phase>: <detail>` (phases: `setup`, `plan`, `plan-review`, `build`, `pr`, `qa`, `ci`, `ready-to-merge`, `blocked`, `cleanup`, `done`; include `friction: <note>` when hitting a workflow snag; a `blocked` line carries `retry-at <time>` when the blocker clears by itself, such as a rate limit or a quota reset; for ready-to-merge: `STATUS [<tag>] ready-to-merge: PR #N, head <40-char-sha>, <url>, <summary>`), so a relay watching the parent's machine sees progress.

### VM lifecycle: park at push, resume for a fix round, destroy at the final verdict

- **Park:** once the builder has settled (its result woke the parent, or it is no longer running) and its push is verified on the remote (`git ls-remote origin <branch>` shows the head SHA from its `DONE:`), call `boat_sandbox_park` on its VM. Parking stops the VM through Boat, keeps its disk, and frees its slot: a parked VM does not count toward Boat's concurrency limit or the run brief's concurrency cap. If Boat refuses the stop, the result is an error with Boat's reason and the VM keeps running; report it in a `friction:` note and destroy the VM if no fix round is likely. Never force a stop.
- **Resume for a fix round:** when CI is red or QA fails, call `boat_sandbox_resume` on the parked VM and use the `environmentId` and `projectId` from its result (the `environmentId` may be new; never reuse the old one). Send fix round 1 (using the fix-round prompt template) to the old builder thread on that environment; if that thread is unreachable or the send arms no wake (no `taskId`), delegate a fresh builder pinned to the current PR head on the resumed VM. Park the VM again once the fix's push is verified. A parked VM is deleted after `T3BOAT_PARKED_GC_HOURS` (default 24); if it is gone, create a fresh VM on current `origin/<default>` and delegate a fresh builder pinned to the PR head.
- **Destroy:** at the final QA verdict (or a verified `docs-only-qa-exemption`), and whenever the slice stops for good, call `boat_sandbox_destroy` on every VM the slice used, parked or running, and confirm `boat_sandbox_list` is empty.
- **Capacity limits:** when `boat_sandbox_create` or `boat_sandbox_resume` fails with a `start limit:` error, t3boat has already waited once for a retry time within 60 s. Post `STATUS [<tag>] blocked: capacity; retry-at <nextStartAt>` and end the turn; never retry in a loop (one scheduled wake at the `retry-at` time is the one timed recheck). Keep parked VMs during this wait: a timed capacity wait is not a stop, so never destroy them for it. For a `concurrency` limit, parking your own settled VMs frees slots sooner. After the retry time, try the create or resume once more.

### Push fast, let CI build

Small disposable VMs are slow at full production builds, and CI already builds every push. So the remote builder does not run the full build or wait for CI:

- The builder writes the change and runs fast checks scoped to the packages it touched: typecheck, lint, and unit tests. It skips full production builds, such as `next build`, and full-repo typechecks. It never starts databases or containers; tests that need them run in CI.
- It commits, pushes the branch (opening the draft PR on slice 1 if needed; using `env -u GITHUB_TOKEN` if Boat's env injects a stale token causing `401`), posts `DONE:` with the head SHA, each check it ran with the SHA it ran on, and the checks it skipped, and ends its turn. It never waits on CI.
- When the builder's result wakes the parent, the parent verifies the push on the remote and parks the builder's VM (see the VM lifecycle above), arms `watch_pull_request` as a backup wake, and watches the required checks on that exact head. On red, it sends the failing check's log to a builder as a fix round (using the fix-round prompt template). On green (with at least one passing check), check whether the PR qualifies for an explicit `docs-only-qa-exemption` in the target repo's `AGENTS.md` `## Merge rules` (every changed file matches the exemption, none touches `AGENTS.md`, `CLAUDE.md`, or agent config/skills dirs, no stricter manager-bot rule applies, no unresolved `QA FAIL` exists on that exact head SHA, and the PR never had a QA verdict (no `QA PASS` or `QA FAIL` on any head; once a PR has one, every later head needs its own `QA PASS`)): if exempt, skip QA, destroy the remote environment, and proceed to the ready-to-merge gate; otherwise start the fresh QA round on that SHA.
- Leave the builder's VM parked while CI and QA run. A red check or a QA FAIL resumes it for the fix round; the final QA verdict (or a verified `docs-only-qa-exemption`) destroys it.
- A child blocked on a question or approval may not wake the parent. If the builder misses its PR or commit milestone (no PR by +15 minutes, or no commit or head change by +60 minutes; see **Deadlines** under Watch and recover), inspect the child's pending request through the remote environment (`t3_pending_request`), then answer it or restart. A builder that met its milestone keeps running; wait for its handoff or wake.

## Verify the handoff

- Fetch the branch and confirm the expected base is an ancestor of the actual head. Resolve stale bases before QA.
- Check `git diff --name-only <base>..<head>` mechanically against the slice allowlist and run `git diff --check`. Resolve deviations before QA and tell QA about any accepted change in scope.
- **Check SHAs:** every check in the `DONE:` handoff names the SHA it ran on. If any SHA differs from `head=` or from the branch head on the remote, reject the handoff: do not start QA, and send it back with the fix-round prompt to rerun those checks on the head. A check with no SHA counts as not run. A QA verdict likewise counts only for the SHA it names.
- **Fixed gaps:** after a fix round, each fixed blocker or major has a `gaps:` line naming a test that failed before the fix and passes on the head, or saying why no test can. Send back a handoff that lacks one.
- For parallel slices targeting per-slice branches, integrate verified branches onto `epic/<slug>` and push to the draft epic PR before starting slice QA.
- Build and smoke-test the slice integrated with current `main`; for a remote builder that pushed without a full build, green required checks on the head cover the build; the runtime smoke rule below covers a boot or runtime change on the integrated head, and QA covers the rest.
- When `main` advances through disjoint changes, test the merge result without rewriting the branch.
- When a known overlapping sibling is due to merge first, wait for it. Reconcile the slice with current `main`, rebuild, and publish the updated head before starting QA. Use `--force-with-lease` if rewriting a branch.
- **Runtime smoke before QA:** if the diff touches boot or runtime paths (entry points, server or start scripts, config, environment or dependencies read at startup, build config, migrations run at boot), require a passing runtime smoke whose SHA equals the exact head about to enter QA before you spend a QA round: start the app, exercise one main path, stop it. A smoke on any other SHA counts as not run, so repeat it whenever integration onto `epic/<slug>`, a sync merge or a reconciliation changes the head. A remote builder that cannot run one, or whose smoke ran on a per-slice head, leaves it to you; run it in a local worktree at the QA head, start to stop in one turn.

## Run independent QA

Start a **fresh QA thread for every round** using a new `delegate_task` (never `t3_thread_send` on a local QA delegate) in an isolated worktree that checks out the exact PR head SHA, naming QA's provider and model explicitly. Start from the QA prompt template (brief header first) and include:

- The exact SHA under test, acceptance criteria, expected proof, required environments or form factors, and a time box (20 minutes is a good starting point).
- The agreed severity scale (see below). On round 2 or later, pass a numbered **Prior Findings Checklist** from the previous round and require QA to mark every item `VERIFIED FIXED` (with proof) or `STILL OPEN`.
- The build and test hooks or seeded states needed for deep coverage. Use direct access to those states when a full scripted run would consume the time box.
- For browser QA: QA runs against a **local dev server in its own worktree at the exact QA'd SHA** (not Vercel preview by default, which adds auth-bypass friction and bot-comment wake noise). **QA starts, uses and stops its own dev server in one turn**: it starts the server on a free port, confirms HTTP readiness, tests against `http://127.0.0.1:<port>`, and stops it before ending its turn. The parent never starts a dev server for QA. QA reports `BLOCKED: dev server unreachable` if the server will not start or dies, rather than silently skipping browser QA.
- On rounds 2 and 3, QA probes the neighbours of each fix (the same code path with nearby inputs, its other callers, the states next to the one fixed), not only the repro steps.
- The verdict, posted as a PR comment in the QA prompt template's text format: `QA PASS:` or `QA FAIL:` with the tested 40-char SHA, what was covered, and numbered gaps, each with severity, repro steps, actual behavior, target and files. Report any required check that could not be verified.
- For visual criteria, run the automated checks, and when the browser safe-list or final-pass rule below calls for a browser pass, score each reference against its checklist and write the scores into the verdict. Pass requires successful checks, every score at least 8/10, and zero major gaps. Include device or performance checks here when the builder could not run them.
- The verdict is text. Screenshots are optional and stay on the QA machine: QA never commits or pushes to the PR branch and never uploads anything to gists or outside pages.

### Severity scale, browser rule, negative probes, and round cap

Default severity scale (confirmed in the run brief before launch):
- **Blocker or major:** a broken acceptance criterion, a runtime/security/data bug, a regression, or a prior finding that was not fixed. Only these fail a round.
- **Minor or nit:** everything else, including adversarial or far-fetched edge cases in best-effort static checks such as lint rules and static tests. Minors never fail a round; they become follow-up issues.

Scope each QA round to the change:
- **Browser safe-list rule:** skip browser QA on a slice round ONLY if every changed file in the diff since the last passing browser SHA is on the safe list (`docs`, `tests`, `lint and CI config`, `scripts`); otherwise QA runs browser QA on its own local dev server.
- **Rounds 2 and 3:** scope to the diff since the last tested SHA — recheck every item on the Prior Findings Checklist plus one main-path smoke check (code-only if no UI/runtime files changed since the last passing browser round).
- **Mandatory negative probe:** any slice or PR that adds a new rule, lint, or test MUST demonstrate it failing on a deliberately broken input in the QA verdict.
- **Whole-epic final pass:** before marking an epic PR ready to merge, run one final whole-epic QA pass **always including browser QA** on QA's own local dev server at the final SHA—unless the entire PR qualifies for an explicit `docs-only-qa-exemption` in `AGENTS.md` (green CI with at least one check, no stricter manager-bot rule, no `AGENTS.md`/`CLAUDE.md`/agent config or skills changes, no unresolved `QA FAIL` on that head SHA, and the PR never had a QA verdict (no `QA PASS` or `QA FAIL` on any head; once a PR has one, every later head needs its own `QA PASS`)).

**Allowlist widening:** a QA blocker or major whose fix needs a file outside the slice allowlist widens the allowlist on the record; it is never deferred to a follow-up issue. Add the paths to the slice in the brief (section 5), commit and push the brief, check each new entry against every running slice's and every other running epic's allowlist with the brief's directory-aware overlap rule, not plain `comm -12`: two entries overlap when they are equal or one sits under the other's entry ending in `/` (`entriesOverlap` in `scripts/preflight.mjs`, the same `/` rule as the manager's queue selection; for other epics, rerun `scripts/preflight.mjs` with the widened brief and read its `allowlist-overlap` finding). On overlap, wait for that slice or epic, post `STATUS [<tag>] qa: allowlist widened for gap <N>: <paths>`, and pass the new allowlist and brief SHA in the fix-round prompt. Only minors and nits become follow-up issues.

**Round cap:** at most **3 QA rounds** per slice/PR. After round 3, file every open minor or nit (or non-blocking heuristic finding) as a GitHub issue linked from the PR. QA passes only through a `QA PASS` verdict on the head. If a blocker or major is still open, the verdict stays `QA FAIL`: destroy every Boat VM immediately, post `STATUS [<tag>] blocked: <reason>; needs <decision>`, and escalate — never merge over a blocker or major, and never file one as an issue.

If the PR head changes during QA, restart on the new head after verifying it. Leave active QA runs unsteered. When the repo has no PR checks, state that plainly in the verdict and rely on QA's own build and tests. Once the final verdict is in (or a qualifying `docs-only-qa-exemption` applies) and no fix round is pending, destroy every remote environment the slice used and confirm `boat_sandbox_list` is empty.

## Watch and recover

- Watch for PR creation, head changes, and status comments (`watch_pull_request`). Match titles by tag and comments by prefix because cloud builders can share the owner's git-host identity. Ignore noisy preview-bot comment edits if neither head SHA nor check status changed.
- Resume a watcher from its last observed event with a lookback window. Compute stalls from host event timestamps so a restart preserves elapsed time.
- **Deadlines:** when you launch a builder, note host-timestamp deadlines (a PR within 15 minutes, a commit or head change within 60 minutes); when you launch QA, a verdict within 75 minutes. Check each with one timed recheck at the deadline, never a loop. On a miss, inspect the child's run state, `t3_pending_request` and the PR, then answer it, restart it, or post `STATUS [<tag>] blocked: <reason>; needs <decision>`. The relay Phase check (`grokbot/relay-routine.md`) stays the backstop for settled or idle parents. The PR watcher cannot see a child's run state, so check the builder or QA thread directly.
- If QA failed or is confirmed stalled, restart in a fresh thread on the same verified SHA if it is still current. Inspect any pending approval before deciding whether the run needs a restart.

## Fix and merge

- On QA FAIL, fix round 1 goes back to the same builder session with the fix-round prompt template: the brief header, the slice allowlist (widened on the record if a gap needs it, see **Allowlist widening**) and only the numbered blocking/major gaps; each fixed gap comes back with a test that failed before the fix, or the reason none can. For a remote builder, first resume its parked VM (`boat_sandbox_resume`; use the `environmentId` and `projectId` it returns), send the gaps with `t3_thread_send` from the parent that delegated it, then confirm the reply carries a `taskId` and `started` or `queued` delivery. If `taskId` is missing, the send fails, or the builder's last run failed/was interrupted, delegate a fresh builder pinned to the current PR head with the gaps.
- From fix round 2 on, or when a gap repeats, delegate a fresh builder (on the resumed VM) pinned to the current PR head with the fix-round prompt template (brief header, allowlist, outstanding gaps, what was tried) so it doesn't anchor on a flawed first approach.
- Verify the updated handoff and run fresh QA scoped as above. Stop at the round cap. Escalate earlier when a round closes no gaps and shows no measurable improvement.
- **Ready-to-merge gate:** for a draft epic PR, mark it ready for review (`gh pr ready`), confirm all required CI checks pass on the final non-draft head SHA, confirm either whole-epic browser QA passed on that exact SHA or the entire PR qualifies under an explicit `docs-only-qa-exemption` in `AGENTS.md` `## Merge rules` (green CI with at least one check, no stricter manager-bot rule, no `AGENTS.md`/`CLAUDE.md`/agent config or skills changes, no unresolved `QA FAIL` on that head SHA, and the PR never had a QA verdict (no `QA PASS` or `QA FAIL` on any head; once a PR has one, every later head needs its own `QA PASS`); if `AGENTS.md` defines no exemption, `QA PASS` on the exact head SHA stays mandatory), and destroy all Boat VMs.
- Before merging, recheck required checks and integration against current `main`. If new overlap changes the integration, reconcile it and run QA again; if `main` moved only through disjoint changes, QA rechecks only the sync diff (see **Single writer** below).
- Squash-merge when authorized (within the human's verbatim Launch/conversation grant and repo ceilings), pinned to the QA'd SHA (or the verified head SHA under an explicit `docs-only-qa-exemption`): `gh pr merge <n> --squash --match-head-commit <verified-sha>`. Otherwise post `STATUS [<tag>] ready-to-merge: PR #N, head <40-char-sha>, <url>, <summary>` and end the turn.
- The merge is pinned to the head named in the `QA PASS` line. Any head change after PASS, whatever it touches, needs a fresh QA round on the new head before merging; there is no exception for files added after the verdict, and the `docs-only-qa-exemption` never applies to a PR that already has a QA verdict.

## Manager after merge and multi-epic queues

**Single writer:** the manager bot is the only writer of the target repo's `queue.json`, its status docs and its roadmap, and it alone runs the post-merge checklist (queue and status update, applying migrations and writing their runbook entry through the run brief's one named migration applier, fast-forwarding the host's default branch). Parents and builders never edit those files: keep them out of every slice allowlist and report progress only through STATUS lines. A PR whose only changed file is the repo-root `queue.json` skips QA and merges on green CI only (at least one check) when the target repo's `AGENTS.md` `## Merge rules` explicitly enables `status-only-qa-exemption`; as with the `docs-only-qa-exemption`, it applies only to a PR that never had a QA verdict, and an unresolved `QA FAIL` on the current head always blocks. With no manager bot, the run brief names who does these instead. PRs merge first-ready, not in queue order. When `main` moves under a QA'd PR through changes disjoint from its allowlist, merge `origin/<default>` into the branch (no rebase) and run a fresh QA round that rechecks only the sync diff: `git diff <QA'd SHA>..<new head>` touches no allowlisted file, CI is green on the new head, and one main-path smoke passes; `QA PASS` then names the new head, and the merge is pinned to it. An overlapping change needs a full QA round.

- Parents and the manager read repo docs and runbooks from `origin/<default>`, never a possibly stale local copy.
- For a multi-epic roadmap, the manager bot owns the queue in the target repo's `queue.json`: after verifying a merge and running the post-merge checklist, it launches a **fresh parent thread** for each item the `queue.json` selection rule in `grokbot/manager-bot.md` picks. Each picked epic gets its own brief, filled from current `origin/<default>` when it is picked (the run's verbatim Launch authorization, ceilings and repo environment block; current `origin/<default>` and `queue.json` SHAs), committed as `briefs/<id>.md`, pushed to that epic's own retained ref, and passed to the fresh parent as repo, ref, commit SHA and path.
- If any epic posts `BLOCKED`, mark it `blocked` (destroy its VMs, wake the owner once), stop the queue if the preset forbids advancing after a block, and otherwise launch only items the `queue.json` selection rule still picks: the blocked item stays in flight, so its dependents, allowlist overlaps and, if it is a migration, other migration items wait. Exception: `blocked: capacity; retry-at <time>` is a self-clearing wait, not a stop. Keep its parked VMs, do not wake the owner, and start nothing else that needs a Boat start before the retry time; the parent tries again after it.

## Audit-style epics

For an audit or hardening epic, the first slice commits a findings doc (for example `docs/audits/<topic>-<yyyy-mm>.md`) with, per section: current state, gaps, ranked fixes, and out-of-scope notes. Fixes then follow as normal slices. End the doc with a Friction log section, and add `friction: <note>` to `STATUS` lines when hitting workflow snags.

## Deploy and close

- Immediately before an approved deploy, recheck the account and plan tier. If either changed, get a new decision.
- Deploy the approved revision from a clean scratch worktree (or verify the post-merge Vercel commit status on the merge SHA for git-linked deploys). Verify the live response, intended access, and relevant headers.
- End each epic with a concise findings/retro summary and friction log—recording surprises (what happened, cause if known, workaround) in the repo's workflow notes—so recurring lessons can be proposed as kit PRs.
- Clean up merged branches and QA worktrees where repo rules allow, and confirm QA left no dev server running. Preserve unmerged work and worktrees owned by other threads.

## Provider quirks and repo-canonical updates

At the start of each epic, read the [cloud-epic-quirks](sand-workflow:cloud-epic-quirks) skill (`skills/cloud-epic-quirks/SKILL.md`; `sand-workflow:` is Grok Bot's Private Skills link scheme) for current launch commands and known provider bugs.

**Repo-canonical rule:** never edit shared workflow skills or `grokbot/` files directly inside Grok Bot first. Propose new dated quirks, skill promotions, or routine changes as a PR to `t3-boat-kit` so the maintainer merges and tags a release, then sync bots from the pinned 40-char commit SHA via `GROKBOT_SYNC.md`.
