# Claude orchestrator (Phase 1: shadow validation)

Phase 1 runs Claude as a manager next to Grok Bot without taking anything away from it. Grok keeps the write lock; Claude listens to the same `t3-relay` events, inspects live state and reports what it *would* do. `grokbot/` is unchanged. Push notifications (Pushover, ntfy, Gmail) are out of scope for Phase 1.

| File | What it is |
|---|---|
| [project-instructions.md](./project-instructions.md) | Project instructions for a per-repo Claude manager project (with the Chief of Staff variant) |
| [routine-prompt.md](./routine-prompt.md) | Prompt for each project's API-triggered scheduled task, plus the Chief of Staff health check |
| [skill/SKILL.md](./skill/SKILL.md) | Uploadable `t3-claude-manager` skill: launch flow, single-writer check, two-turn approval |

## Ownership: who listens, who writes

- **`routes.json` (in `t3-relay`) = who listens.** During the shadow run a project's events can route to both Grok and Claude.
- **`queue.json` `manager` and `run` (in the target repo, on `origin/<default>`) = who writes and what the active overnight run authorized.**
  - `manager` holds the single write lock: only the named manager may merge, edit `queue.json`, or launch T3 parent threads. Every other manager is **watch-only** (zero writes).
  - Optional `run` block (`authorizedAt`, `scope`, `merging`, `preset`, `parentModel`, `parentAccess`) records the owner's Launch authorization in git so fresh API-fired threads at 3:00 AM know whether to auto-merge and chain the next queued epic without relying on project memory.
- `manager` is optional. Left out, the repo's existing manager (Grok) stays the writer and Claude stays watch-only. `scripts/preflight.mjs` asks for a fix (`queue-manager-invalid`) when `manager` is present but not a non-empty string. This repo's [queue.json](../queue.json) sets `"manager": "grok"`.
- Cut-over is one reviewed `queue.json` PR that changes `manager` to `claude`; rollback is the reverse PR.
- **GitHub branch protection is the structural guardrail.** `AGENTS.md` `## Merge rules` sets the ceiling; branch protection enforces the boundary between high-stakes repos (`who: owner-only` + required owner approval -> Turn 1 posts a decision card and waits for Turn 2) and new/pre-customer overnight repos (`who: manager-bot` + required CI without human approval -> Turn 1 can auto-merge pinned to the exact SHA and launch the next epic unattended).

## Project mapping

- **Chief of Staff project:** the pinned fallback for unrouted events and cross-repo questions, plus a low-frequency scheduled health check that acts as a dead-man's switch when the Mac mini or `t3-relay` is down. It never holds a repo's write lock.
- **One manager project per repo:** project instructions from [project-instructions.md](./project-instructions.md), one API-triggered scheduled task using [routine-prompt.md](./routine-prompt.md), and the [skill](./skill/SKILL.md) uploaded.

## Setup

1. **T3 Connect connector:** add the T3 Connect connector to the Claude account and allow it in each manager project.
2. **Fire token:** create the project's API-triggered scheduled task and store its per-task fire token in the macOS Keychain (one item per task, for example service `t3-relay-claude-<REPO_NAME>`). Never put the token in `routes.json`, a repo, or a thread.
3. **`t3-relay` route:** add a `claude-routine` target in `routes.json` for the project, pointing at the task's fire URL and naming the Keychain item. Keep the Grok target during the shadow run.
4. **Skill:** upload [skill/SKILL.md](./skill/SKILL.md) as a Claude skill. Its `kit-version` line must match `versions.json` `release`; re-upload after each kit release.
5. **Model pin:** pin the scheduled task's model (for example Sonnet for routine triage) so relay fires do not spend the Max plan's 5-hour and weekly quota on the largest model. Interactive launches can use a larger model.
6. **Branch protection:** on each target repo's default branch, require a pull request and the required CI checks; also require owner approval on customer/high-stakes (`who: owner-only`) repos. Confirm with `gh api repos/<GITHUB_OWNER>/<REPO_NAME>/branches/<default>/protection`.

## Spike 5 and Spike 6 checklist (shadow mode)

Record each result with the date and the 40-char head SHA involved.

- [ ] **Two-turn approval on iOS (`who: owner-only`):** a fire produces the Turn 1 decision card; approving from the Claude iOS app resumes the same thread (Turn 2) with write connectors intact and re-verifies the head SHA.
- [ ] **Cloud merge & queue write path:** confirm which tool executes the SHA-pinned squash merge and `queue.json` update from a cloud thread (GitHub connector with `sha`, or delegating to T3 on the Mac mini — cloud threads have no local `gh` CLI).
- [ ] **Unattended overnight chaining (`who: manager-bot`):** on a throwaway repo with CI-only branch protection and `manager: "claude"`, confirm Turn 1 auto-merges pinned to the exact 40-char SHA, updates `queue.json`, and launches the next epic's fresh parent thread without human input.
- [ ] **Project coordinator off:** cloud scheduled tasks skip runs while the project coordinator setting is off; confirm what `POST /routines/<id>/fire` returns (`200` + silent skip vs `4xx`) so we know whether `t3-relay` can detect it.
- [ ] **Supervised vs Full-access launch:** confirm whether Supervised T3 Connect access can launch the Full-access overnight parent thread without a prompt on the Mac.
- [ ] **Quota:** over at least one real epic in shadow mode, record total API fires and the share of the 5-hour rolling and weekly Max quota used (with the scheduled task pinned to Sonnet).
- [ ] **No writes in shadow mode:** while `manager` is `grok`, Claude made no GitHub comment, merge, `queue.json` edit or T3 launch.
