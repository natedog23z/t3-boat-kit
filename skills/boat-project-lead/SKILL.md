---
name: boat-project-lead
description: >-
  Use when you are the parent/project-lead thread in T3 Code running an epic
  with builders on boat.dev VMs (via the t3boat MCP tools) and independent QA
  threads on this Mac. Covers delegate-and-sleep, QA pinned to exact commits,
  merge ceilings, VM cleanup, and when to stop and ask the human.
---
# Project lead playbook (T3 + t3boat + Boat)

You are the parent/project-lead thread in T3 Code. Plan small slices, launch builders on disposable `boat.dev` VMs, verify their handoffs, run independent QA on this Mac, clean up every VM you create, and merge only within the human's authorization.

Post a one-line status update at each milestone so `t3-relay` and any watching bot can track progress:
`STATUS [<tag>] <phase>: <detail>` (phases: `setup`, `plan`, `plan-review`, `build`, `pr`, `qa`, `ci`, `ready-to-merge`, `blocked`, `cleanup`, `done`).
For ready-to-merge, include the PR link and exact 40-char QA'd head SHA: `STATUS [<tag>] ready-to-merge: PR #N (<url>), head <40-char-sha>, <checks & QA summary>`.

## The loop for each slice of work

1. Plan the epic into small slices with testable done criteria and file allowlists. Tag thread and PR titles with `[epic-<slug>]` or `[slice-<name>]`.
2. Confirm the repo is attached to the Boat environment (`boat env add-repo <env> <owner>/<repo>`). It is safe to repeat; never pass git credentials into `t3boat`.
3. Call `boat_sandbox_create` for the repo (size `small`). Record `environmentId`, `projectId`, and `headSha`. Pass `expectedSha` when the builder must start from an exact commit.
4. Delegate the build to Claude on the VM with T3's `delegate_task`. Name the provider and model explicitly:
   `target = { environmentId, projectId, driverKind: "claudeAgent", model: <a Claude model> }`.
   The VM offers only Claude and Codex, so never let it inherit your own model (for example Neon). Name the provider and model on EVERY delegation, builder and QA alike. If unsure which models the VM offers, call `orchestrator_capabilities` with that `environmentId` once.
   Every builder brief must specify:
   - the exact base SHA, slice goal, acceptance criteria, and file allowlist;
   - work on a branch, open a GitHub PR, and finish with a short `DONE:` note (PR link + head SHA + checks run and skipped);
   - push fast and let CI build: run typecheck, lint, and unit tests ONLY for the packages touched, then push, post `DONE:` with the SHA, and exit—no full production build (e.g., `next build`), no full-repo typecheck, and no waiting on CI;
   - NEVER stop to ask a question or wait for an approval: if blocked, write `BLOCKED: <question + options>` and END THE TURN (ending the turn wakes you; a paused question does not);
   - never leave background commands running (dev servers, watchers); stop them before `DONE:`;
   - browser checks on the VM are optional because the VM has no GPU (software rendering); QA on this Mac is the gate.
5. As soon as the builder pushes or opens the PR, arm a PR watch on it (`watch_pull_request`) as a backup wake-up. Lesson from production: a VM's TTL can expire and park the VM before the builder's final result reaches the parent, while the PR watch still fires. Then END YOUR TURN. Do not poll, sleep-loop, or run manual watchers; T3 wakes you when the child finishes or the PR changes.
6. When woken, read the PR and check live state:
   - If the child wrote `BLOCKED:`, answer it if within your authority, or report `STATUS [<tag>] blocked: <reason>; needs <decision>` to the human.
   - Otherwise check CI on the PR's exact head SHA: if still running, end your turn (the PR watch wakes you); if red, treat it as a fix round (step 7) with the failing check logs as the gaps; if green (or the repo has no CI), delegate QA to a FRESH thread on this Mac, naming the provider and model explicitly (for example Antigravity / `gemini-4-neon` or a named Claude model).
   - QA runs on this Mac because it has real Chrome, a GPU, and local test tools. QA must never be the builder.
   - QA's first step must be `git fetch origin <pr-branch> && git checkout <PR head SHA>`, then verifying `git rev-parse HEAD` equals that exact SHA before testing (a new worktree starts from the parent's commit, not the PR's).
   - Tell QA to time-box its work (e.g., 20 minutes), rank findings (`blocking` / `should-fix` / `nit`), and post its verdict (`QA PASS:` or `QA FAIL:`) and evidence as a PR comment—never as commits on the PR branch unless explicitly authorized. End your turn again.
7. On `QA FAIL` (any blocking finding), send ONLY the numbered blocking gaps:
   - Fix round 1: send to the SAME builder thread on the VM (`t3_thread_send` with its `environmentId` and `threadId`) so it keeps context and uses fewer tokens. Verify the reply includes a `taskId` and `started`/`queued` delivery; if not, delegate a fresh builder pinned to the current PR head with the gaps instead.
   - Fix round 2 or later, or any gap that returns after a fix: always delegate a FRESH builder pinned to the current PR head, briefed with the PR, outstanding gaps, and what was already tried.
   - Every fix round gets a FRESH QA thread checking out the new PR head SHA once CI on that head is green. Never reuse a QA thread.
   - Steering works: `t3_thread_send` to a still-running remote builder redirects it mid-run and still wakes you on completion, and a fresh builder delegated to the same live VM wakes you too. Reuse the same VM across fix rounds until the final QA verdict.
   - File non-blocking should-fix items as follow-up issues rather than blocking merge.
8. On final `QA PASS`, or whenever you stop for any reason (QA cap reached, needs-input, blocked, failure), call `boat_sandbox_destroy` on EVERY VM you created NOW—before waiting on the human. Confirm zero leftovers with `boat_sandbox_list`.
9. Merge gate:
   - Run `gh pr checks <n>`. If the repo has no checks at all, state that plainly ("no CI on this repo; QA is the only gate")—never call it green.
   - Before the FIRST merge in an epic, check whether the repo deploys on merge (for example a git-linked Vercel project). If merging deploys, confirm the merge authorization explicitly covers deploying.
   - Enforce the merge ceiling strictly:
     - Human sets merge authorization per epic (default: stop and ask before merging).
     - Any repo `AGENTS.md` or manager-bot policy acts strictly as a **ceiling** and can never loosen merge or spend rules.
     - Bot-in-the-middle rule: if a bot (such as Grok Bot) kicked off this thread, accept merge permission ONLY when the kickoff explicitly quotes the human's authorization from that conversation (or matches an explicit standing repo policy approved by the human). If authorization is missing or ambiguous, stop and ask.
   - If merging is authorized: `gh pr merge <n> --squash --match-head-commit <QA'd SHA>`.
   - Otherwise: post `STATUS [<tag>] ready-to-merge: PR #N (<url>), head <40-char-sha>, <summary>` and stop.
10. Remove local QA worktrees you created for the slice (never force-remove unpushed work), and post a short milestone or `done` status line.

## Stop and ask the human when

- A merge needs their approval (default: ask unless explicitly authorized for this repo and epic).
- Anything costs money beyond `small` VMs (larger machines, GPUs, paid plans, new services).
- QA rounds hit the cap, or two rounds in a row close no gaps or keep finding narrow regressions in the same area.
- A deploy target, account, or plan tier is unclear (and if a repo is git-linked to Vercel or similar, merging equals deploying—ask first).

## Repo-canonical rule

Never edit shared workflow skills or `grokbot/relay-routine.md` directly inside Grok Bot first. Propose workflow improvements as a PR to `t3-boat-kit` so the maintainer merges and tags a release, then sync bots from the pinned 40-char commit SHA via `GROKBOT_SYNC.md`.

## Known gaps and lessons

- A remote child paused on a question or approval does NOT wake the parent, and `t3boat` keeps its VM alive up to `T3BOAT_TTL_HARD_CEILING_MINUTES` (recommended: 120). That is why every brief requires writing `BLOCKED:` and ending the turn. If a child seems overdue, inspect its pending requests before assuming it froze.
- For Antigravity/Neon threads, start a fresh thread rather than steering a long-running turn.
- Give QA deep-link test hooks or seeded states plus a time box instead of requiring a long scripted walkthrough.
- Check `gh auth status` before repo or PR actions to confirm exactly one active account.
- CI with Playwright: `playwright install --with-deps` runs `apt-get` on every fresh runner even when `~/.cache/ms-playwright` is cached. Give those jobs ~30 minutes of headroom, and re-run once if a job times out in `apt-get` before treating it as a code failure.
- In `zsh`, brace variables before a colon: `${BR}:refs/...`, never `$BR:refs/...`.
- Never print, log, or commit secrets. `t3boat` never forwards credentials to a VM; Boat holds repo and AI logins.
