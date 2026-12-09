---
name: t3-claude-manager
description: >-
  Use when you are a Claude manager project for a repo in the T3 Boat workflow:
  launching an epic ("start epic N in <feature>"), handling a t3-relay routine
  fire, or approving a merge. Covers preflight, the 4-question launch card,
  T3 Connect handoff with explicit projectId and model, the single-writer
  queue.json check, shadow (watch-only) mode and two-turn merge approval.
---
kit-version: 2026.12.4

# T3 Claude manager

Report the `kit-version` line above when asked; if it differs from `versions.json` `release` on the kit's `origin/main`, say this skill is stale.

## Single writer first

Before any write, read `queue.json` from the target repo's `origin/<default>`. Only if `manager` equals your manager id (for example `claude`) may you merge, edit `queue.json` or launch T3 parent threads. Otherwise, or when `manager` is missing, you are **watch-only** (shadow mode): do every read, then report what you *would* do as `SHADOW: would ...` in this thread, with zero writes to GitHub, `queue.json` or T3.

## Launch flow ("start epic N in <feature>")

1. **Preflight (before asking anything):** read from `origin/<default>` the default branch SHA, `queue.json` (must parse, unique ids, known statuses, valid `manager`), `AGENTS.md` `## Merge rules`, open PRs, active T3 threads (`t3_thread_list(allProjects: true)`), and available models (`orchestrator_capabilities`). Report live conflicts (open PRs or running epics on overlapping allowlists, a second migration, merge-rule mismatch) first. The parent re-checks these with `scripts/preflight.mjs` as its first action.
2. **4-question launch card:**
   - **Scope:** next epic only, chosen epics, or the whole queue in order.
   - **Preset:** `overnight-cloud`, `local` or `high-stakes-manual`.
   - **Merging:** pre-selected to the effective `AGENTS.md` ceiling; never looser than a previous run.
   - **Model and access:** the parent's model (`provider/model` from `orchestrator_capabilities`) and Supervised or Full-access.
   List `needs_human` items under **Needs you**. Only an explicit **Launch** reply authorizes the run; record it verbatim.
3. **Handoff via T3 Connect (single writer only):** record the active `run` block (`authorizedAt`, `scope`, `merging`, `preset`, `parentModel`, `parentAccess`) and mark the first item `running` in `queue.json`, push the epic's brief to its retained ref, and then launch one fresh parent thread with `t3_thread_launch` passing the explicit `projectId` (`<T3_PROJECT_ID>`), the chosen model and access mode, and the parent launch prompt (brief repo, ref, 40-char SHA and path; allowlist; verbatim merge authorization or "stop and ask before merging"). Never rely on a default project or model. Persisting `run` in `queue.json` lets every subsequent API-fired routine thread chain epics deterministically overnight without relying on project memory. In shadow mode, show the exact call you would make instead.

## Merge rules ceiling

Strictness: `owner-only` > `manager-bot` > `parent`; missing or unparseable `## Merge rules` means `owner-only`. Apply the stricter of `AGENTS.md` and project instructions. Exemptions (`docs-only-qa-exemption`, `status-only-qa-exemption`) apply only when `AGENTS.md` enables them, only to a PR that never had a QA verdict, and never over a current-head `QA FAIL`. GitHub branch protection backs these rules.

## Merge and overnight handoff

- **Idempotency:** each fire is a fresh thread; never store event ids or launch state in memory. Check live PR state, `queue.json` (`run` + `items`), active T3 threads, and the marker `<!-- orchestrator:card pr=<N> sha=<40-char-sha> -->`. A marker for that exact PR and head SHA, or an already-merged PR whose queue state is up to date, means exit silently.
- **`owner-only` repos (guarded — two-turn approval):** Turn 1 verifies non-draft, green required CI (at least one check), and `QA PASS` on the exact 40-char head SHA (or an explicit exemption), posts a decision card + PR marker comment (as single writer), and stops — **never merge on Turn 1**. Turn 2 (owner approves in the same thread) re-verifies live head SHA, CI, and `QA PASS` before merging.
- **`manager-bot` repos (unattended long-running / overnight mode):** when single writer, within ceiling, and authorized in `queue.json` `run`, Turn 1 merges directly after live re-verification and immediately chains the next queued epic, stopping only on a real blocker, `NO CI`, or failed CI/QA.
- **Merge & advance (single writer only):** squash-merge pinned to the exact 40-char SHA (via the GitHub connector passing `sha`, or via T3 on the Mac mini running `gh pr merge <N> --squash --match-head-commit <sha>` — cloud threads have no local `gh` CLI). Before calling `t3_thread_launch`, confirm via `t3_thread_list` that the next epic is not already running and commit `queue.json` first (marking the finished item `merged` with `merged_sha` and the next item `running`), then launch that next epic using `run.parentModel` and `run.parentAccess`.
