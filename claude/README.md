# Claude orchestrator (Phase 1: shadow validation)

Phase 1 runs Claude as a manager next to Grok Bot without taking anything away from it. Grok keeps the write lock; Claude listens to the same `t3-relay` events, inspects live state and reports what it *would* do. `grokbot/` is unchanged. Push notifications (Pushover, ntfy, Gmail) are out of scope for Phase 1.

| File | What it is |
|---|---|
| [project-instructions.md](./project-instructions.md) | Project instructions for a per-repo Claude manager project (with the Chief of Staff variant) |
| [routine-prompt.md](./routine-prompt.md) | Prompt for each project's API-triggered scheduled task, plus the Chief of Staff health check |
| [skill/SKILL.md](./skill/SKILL.md) | Uploadable `t3-claude-manager` skill: launch flow, single-writer check, two-turn approval |

## Ownership: who listens, who writes

- **`routes.json` (in `t3-relay`) = who listens.** During the shadow run a project's events can route to both Grok and Claude.
- **`queue.json` `manager` (in the target repo, on `origin/<default>`) = who holds the single write lock.** Only the named manager may merge, edit `queue.json` or launch T3 parent threads. Every other manager is **watch-only**: it reads and reports, with zero writes to GitHub, `queue.json` or T3.
- `manager` is optional. Left out, the repo's existing manager (Grok) stays the writer and Claude stays watch-only. `scripts/preflight.mjs` asks for a fix (`queue-manager-invalid`) when `manager` is present but not a non-empty string. This repo's [queue.json](../queue.json) sets `"manager": "grok"`.
- Cut-over is one reviewed `queue.json` PR that changes `manager` to `claude`; rollback is the reverse PR.
- **GitHub branch protection is the structural guardrail.** `AGENTS.md` `## Merge rules` sets the ceiling; branch protection requiring owner approval makes a bad merge impossible even if a prompt is wrong.

## Project mapping

- **Chief of Staff project:** the pinned fallback for unrouted events and cross-repo questions, plus a low-frequency scheduled health check that acts as a dead-man's switch when the Mac mini or `t3-relay` is down. It never holds a repo's write lock.
- **One manager project per repo:** project instructions from [project-instructions.md](./project-instructions.md), one API-triggered scheduled task using [routine-prompt.md](./routine-prompt.md), and the [skill](./skill/SKILL.md) uploaded.

## Setup

1. **T3 Connect connector:** add the T3 Connect connector to the Claude account and allow it in each manager project.
2. **Fire token:** create the project's API-triggered scheduled task and store its per-task fire token in the macOS Keychain (one item per task, for example service `t3-relay-claude-<REPO_NAME>`). Never put the token in `routes.json`, a repo, or a thread.
3. **`t3-relay` route:** add a `claude-routine` target in `routes.json` for the project, pointing at the task's fire URL and naming the Keychain item. Keep the Grok target during the shadow run.
4. **Skill:** upload [skill/SKILL.md](./skill/SKILL.md) as a Claude skill. Its `kit-version` line must match `versions.json` `release`; re-upload after each kit release.
5. **Model pin:** pin the scheduled task's model (for example Sonnet for routine triage) so relay fires do not spend the Max plan's 5-hour and weekly quota on the largest model. Interactive launches can use a larger model.
6. **Branch protection:** on each target repo's default branch, require a pull request, the CI checks, and owner approval. Confirm with `gh api repos/<GITHUB_OWNER>/<REPO_NAME>/branches/<default>/protection`.

## Spike 5 and Spike 6 checklist (shadow mode)

Record each result with the date and the 40-char head SHA involved.

- [ ] **Two-turn approval on iOS:** a fire produces the Turn 1 decision card; approving from the Claude iOS app resumes the same thread (Turn 2), which re-verifies and stops at the merge tool confirmation without merging (watch-only).
- [ ] **Merge tool confirmation:** the merge tool asks for confirmation and the card shows the exact SHA it is pinned to.
- [ ] **Project coordinator off:** with the project coordinator turned off, each fire starts a fresh thread and idempotency holds (a repeat fire for the same PR and head SHA exits silently).
- [ ] **Supervised vs Full-access launch:** launching a T3 parent from the skill shows the access mode the owner chose; a Supervised launch asks before tool use, a Full-access launch does not.
- [ ] **Quota:** over at least three days of shadow fires, record the share of the 5-hour and weekly Max quota used per fire and per day, by model.
- [ ] **No writes:** while `manager` is `grok`, Claude made no GitHub comment, merge, `queue.json` edit or T3 launch.
