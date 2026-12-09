# Claude orchestrator (Phase 1: shadow validation & T3 workflows)

Claude runs as the cloud outer-loop orchestrator, reachable from desktop or iPhone. T3 Code on the Mac mini + Boat.dev handle execution through durable T3 workflows (`run-epic` and `save-queue`). `grokbot/` is unchanged. Push notifications (Pushover, ntfy, Gmail) are out of scope for Phase 1.

**Core rules:**
- **Claude never merges PRs.** Merging belongs either to `run-epic` on the Mac mini (**YOLO mode**, `who: parent`) or to the owner on GitHub (**SAFE mode**, `who: owner-only`).
- **Policy stays on protected `main`; mutable queue state lives on `t3-state`.** `AGENTS.md` stays on `origin/<default>` (requires a reviewed PR). `queue.json` lives on an unprotected `t3-state` orphan branch written via the `save-queue` T3 workflow — zero queue PRs, zero wasted CI/Vercel deploys, and zero human clicks on either YOLO or SAFE repos.
- **Epics run through T3 Workflow `run-epic`** (Neon Medium Plan v1 → Opus 5.5 Plan Review → Neon Plan v2 → Opus 5.5 Boat Build + Draft PR → Codex QA max 3 rounds → follow-up issues + CI wait → YOLO pinned squash-merge or SAFE handoff).

| File | What it is |
|---|---|
| [project-instructions.md](./project-instructions.md) | Project instructions for a per-repo Claude manager project (with the Chief of Staff variant) |
| [routine-prompt.md](./routine-prompt.md) | Prompt for each project's API-triggered scheduled task, plus the Chief of Staff health check |
| [skill/SKILL.md](./skill/SKILL.md) | Uploadable `t3-claude-manager` skill: 3-question launch card, `save-queue` on `t3-state`, and `run-epic` workflow handoff |

## YOLO vs SAFE mode (decided per repo in `AGENTS.md`)

One field in each repo's `AGENTS.md` (`## Merge rules` → `who:`, read from `origin/<default>`) chooses the mode, backed by GitHub branch protection:

| `AGENTS.md` `who:` | Branch protection | Mode | Who merges? | What Claude does |
|---|---|---|---|---|
| `parent` | Required CI only | **YOLO** (new repos, no customers) | `run-epic` on the Mac mini (`gh pr merge --squash --match-head-commit <sha>`) | Wakes on `workflow.run_ended`, updates `queue.json` via `save-queue`, launches next epic via `run-epic` (~1 fire/epic) |
| `owner-only` *(or missing / `manager-bot`)* | Required CI + owner approval | **SAFE** (guarded / customer repos) | Owner on GitHub | Wakes on `workflow.run_ended` (`ready-for-owner`) → posts PR link; wakes on merge → updates `queue.json` via `save-queue`, launches next epic via `run-epic` (~2 fires/epic) |

The launch card can tighten a YOLO repo to SAFE (`mode: "safe"`) for one run, never loosen a SAFE repo.

## Ownership: who listens, who writes

- **`routes.json` (in `t3-relay`) = who listens.** During shadow validation a project's events can route to both Grok and Claude.
- **`queue.json` on `t3-state` (falling back to `origin/<default>` before `t3-state` exists) = who writes and what the active run authorized.**
  - `manager` holds the single write lock: only the named manager may call `save-queue` or start `run-epic`. Every other manager is **watch-only** (zero writes).
  - Optional `run` block (`authorizedAt`, `scope`, `mode`, `builderMode`) records the owner's Launch authorization in git so fresh API-fired threads at 3:00 AM know whether to chain the next queued epic without relying on project memory.
- `manager` is optional. Left out, the repo's existing manager (Grok) stays the writer and Claude stays watch-only. `scripts/preflight.mjs` asks for a fix (`queue-manager-invalid`) when `manager` is present but not a non-empty string. This repo's [queue.json](../queue.json) sets `"manager": "grok"`.

## Project mapping

- **Chief of Staff project:** the pinned fallback for unrouted events and cross-repo questions, plus a low-frequency scheduled health check that acts as a dead-man's switch when the Mac mini or `t3-relay` is down. It never holds a repo's write lock.
- **One manager project per repo:** project instructions from [project-instructions.md](./project-instructions.md), one API-triggered scheduled task using [routine-prompt.md](./routine-prompt.md), and the [skill](./skill/SKILL.md) uploaded.

## Setup

1. **T3 Workflows (Labs):** turn on **Settings → Labs → Workflows** in T3 Code and place `run-epic.ts` and `save-queue.ts` in `~/.t3/workflows/`.
2. **T3 Connect connector:** add T3 Connect to the Claude account and allow it in each manager project. Set Read-only tools + **`Read a T3 thread`**, **`Workflow runs`**, **`T3 pending request`** (and optionally **`Respond on pull request`**) to **Always allow**. Keep **`Merge pull request`** on **Needs approval** (or blocked).
3. **Fire token:** create the project's API-triggered scheduled task from inside a project thread (with Project Coordinator ON) and store its per-task fire token in macOS Keychain (for example service `t3-relay-claude-<REPO_NAME>`). Never put the token in `routes.json`, a repo, or a thread.
4. **`t3-relay` route:** add a `claude-routine` target in `routes.json` for the project, pointing at the task's fire URL and naming the Keychain item. Keep the Grok target during shadow validation.
5. **Skill:** upload [skill/SKILL.md](./skill/SKILL.md) as a Claude skill. Its `kit-version` line matches `versions.json` `release`; re-upload whenever the skill changes.
6. **Model pin:** pin the scheduled task's model to Sonnet so routine wakes do not burn the Max plan's 5-hour and weekly quota.
7. **Branch protection:** on each target repo's default branch, require a pull request and required CI checks; also require owner approval on SAFE (`who: owner-only`) repos. Leave `t3-state` unprotected (it holds only `queue.json`).

## Spike 5 and Spike 6 checklist

Record each result with the date and the 40-char head SHA involved.

- [ ] **`save-queue` on `t3-state`:** Claude writes `queue.json` via `save-queue` without opening a PR, triggering CI, or triggering a Vercel deploy.
- [ ] **YOLO end-to-end (`who: parent`):** `run-epic` plans, reviews, builds on Boat, runs Codex QA, merges Epic 1 pinned to the exact SHA, and `workflow.run_ended` wakes Claude to update `t3-state` and launch Epic 2 unattended.
- [ ] **SAFE end-to-end (`who: owner-only`):** `run-epic` stops with `ready-for-owner`, Claude posts the PR summary card (zero merge attempt), owner merges on GitHub, and Claude's next fire updates `t3-state` and launches Epic 2.
- [ ] **Project coordinator off:** confirm what `POST /routines/<id>/fire` returns while the project coordinator setting is off (`200` + silent skip vs `4xx`).
- [ ] **Quota:** over at least one real epic, record total API fires and the share of the 5-hour rolling and weekly Max quota used (with the scheduled task pinned to Sonnet).
- [ ] **No writes in shadow mode:** while `manager` is `grok`, Claude made no `save-queue` call, `run-epic` launch, or GitHub comment.
