---
name: cloud-epic-quirks
description: >-
  Dated provider commands and known bugs for cloud-epic-workflow (Claude cloud,
  Codex cloud, T3 linked environments, QA watchers, merge pinning). Read once at
  the start of each epic.
---
# Cloud epic quirks

These are dated, perishable notes for the cloud-epic-workflow skill. Recheck each one before relying on it, and propose additions or cleanups via a PR to `t3-boat-kit` (never edit shared skills directly inside Grok Bot first).

## Commands (verified Dec 2026)

- **Merge pinned to the QA'd SHA:** `gh pr merge <n> --squash --match-head-commit <qa-sha>`. For evidence added after PASS, first check that `git diff --name-only <qa-sha>..<head>` shows only the evidence directory, then pin the merge to `<head>`.
- **Claude cloud follow-up to the same session:** `claude -p "<numbered gaps>" --cloud <session-id>`. Follow-ups run headless.
- **zsh refspecs:** write `${VAR}:refs/...`, never `$VAR:`, because `:r` and `:s` are zsh modifiers that mangle the ref.

## QA (Dec 2026)

- Give QA deep-link test hooks such as `?level=N`, state overrides or seeded saved progress, so it can reach late states without a scripted full playthrough.
- Alarms: no PR within 15 minutes, no commit within 60 minutes, no QA verdict within 75 minutes. Time them from host timestamps.
- PR watchers expire after about 30 minutes. Re-arm them with a 5-minute lookback.
- Antigravity (Neon) QA: steering a run mid-turn ended it. Relaunch a fresh thread instead of steering.

## Providers (Dec 2026)

- **Claude cloud:** the first launch needs a TTY and a one-time folder trust from the owner. After that, follow-ups work headless.
- **Codex cloud:** the stable CLI (0.173) can't see new-style environments (`openai/codex#50182`) and exits 0 on that error. Use the preview CLI: `npm exec --yes --package=@openai/codex@0.176.0-alpha.10 -- codex exec --cloud --env '<id>' --json '<prompt>'`. There is no command to fetch a task's diff. The workaround was `codex exec resume --cloud --json <thread_id>` with a prompt asking it to print `git diff --binary <base> HEAD` between markers, which is fragile for big or binary diffs. The task base can be stale.
- **Codex cloud workspace flakiness:** fix rounds failed with a read-only `.git/index.lock` and then with no git repo at all, under identical setup. The cause is unexplained. Retry once, then rerun on Claude cloud with the same handoff checks.

## T3 linked environments (Dec 7, 2026)

- **Delegating to a linked VM:** from the parent inside T3, call `delegate_task` with `target.environmentId`, `target.projectId`, and `target.model`. Register the project on the VM first; with no project id, T3 matches the repo's `canonicalKey`, and zero or several matches fail with `invalid_request`. The child wakes the parent when it reaches a terminal state (`pingdotgg/t3code#16719`). Outside clients can't call `delegate_task`; they use `t3_thread_launch` plus `t3_thread_wait` or `t3_thread_read`.
- **Blocked remote children don't wake the parent** (`pingdotgg/t3code#26527`, still open). `task_status` shows `hasPendingQuestion: false`. Workaround: `t3_pending_request` with `environmentId` and `remoteChild.threadId`.
- **Other open wake bugs:** a rare parent deadlock when the result lands during a checkpoint (`#29860`), and `#31707`: a second run on a remote child that starts without the parent's `t3_thread_send` (a human typing in the child, or the child's own background command finishing after its turn) doesn't wake the parent. Builders must not leave background commands running.
- **Reusing a remote child (verified from v0.1.14 source, Dec 7, 2026; see the live check below):** `t3_thread_send` from the same parent to a finished remote child arms a new wake via `RemoteDelegation.followUp` (t3code PR `#26776`, v0.1.10+). It returns a `taskId` only when armed; with no `taskId` (another thread sent it, delivery `steer`/`restart`, or the prior task has no result) nothing wakes the parent. Queuing several sends to one remote child holds them all until the queue drains (fixed on main by `#50237`, not in v0.1.14).
- **Steering a running remote child works (verified live on Boat, Dec 7, 2026):** a parent `t3_thread_send` to a builder mid-run (`delivery: started`) redirected it to stop a slow build, commit and push, and its result still woke the parent. Delegating fresh builders to the same live VM for later fix rounds also woke the parent each time.
- **MCP events are per machine:** a child on the VM only emits events on the VM's stream, so a relay on the parent's machine sees only the parent's milestones. Boat webhooks cover sandbox lifecycle only, not command or thread completion.
- **Remote children** are listed under the parent, not as standalone sidebar threads.
- **t3boat origin handling on VM create:** a Boat environment with a GitHub repo attached pre-clones it with an origin ending in `.git`. Older `t3boat` builds compared origins strictly (normalized on current `natedog23z/t3boat`, and passing `https://github.com/<owner>/<repo>.git` with `snapshot:false` remains safe). `t3boat`'s guarded git does not forward Boat's GitHub login, so it relies on Boat's pre-clone being at the right commit. `t3boat`'s create also registers the T3 project on the VM and returns its id, so never reuse ids from an earlier VM.
- **Antigravity/Neon JSON Schema RE2 check:** Antigravity validates MCP tool schemas with Go's RE2 engine (which rejects Perl lookaheads like `(?!...)`). Keep `t3boat` pinned to a commit with RE2-safe parameter patterns when registering `t3boat` centrally in T3 Code for Neon sessions.
- **Vercel Ready check:** use the Vercel commit status on the merge SHA. The GitHub deployments API returned nothing for a Vercel-linked repo.
- **No auto-settle setting in T3 (Dec 7, 2026):** settling didn't interfere with delegated-child wakes.
- **A Boat VM's lifetime can lapse before its wake arrives (Dec 7, 2026):** a builder opened its PR, then the VM's 30-minute TTL lapsed and Boat parked it before the child's result reached the parent, so the parent never woke. Backup: whenever a builder pushes or opens a PR, the parent also arms a PR watch on that PR, so a new head or comment wakes it even if the child's wake is lost. If a builder has gone quiet, check the PR and the sandbox state before assuming it froze.
- **Boat VM lifetime:** set `T3BOAT_TTL_HARD_CEILING_MINUTES` to about 120; the default allowed up to 480 minutes for a stuck child.
- **Boat repo preflight:** run `boat env add-repo <env> <owner>/<repo>` before each epic on a new repo; it's safe to repeat. Boat's GitHub App needs access to that repo, either granted per repo or with all repositories allowed in the app's GitHub settings.

## CI (Dec 2026)

- **`playwright install --with-deps` runs apt on every CI run.** A browser cache on `~/.cache/ms-playwright` skips only the browser download; the system libraries come from `apt-get` on each fresh runner. A slow Ubuntu mirror once took 9 minutes and pushed a 20-minute job past its timeout. Give jobs headroom (about 30 minutes), or run end-to-end tests in Playwright's Docker image, which has the libraries preinstalled. When CI times out in that step, re-run it before treating it as a code failure.
