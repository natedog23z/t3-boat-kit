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
3. **Handoff via T3 Connect (single writer only):** mark the item `running` in `queue.json`, push the epic's brief to its retained ref, and launch one fresh parent thread with `t3_thread_launch` passing the explicit `projectId` (`<T3_PROJECT_ID>`), the chosen model and access mode, and the parent launch prompt (brief repo, ref, 40-char SHA and path; allowlist; verbatim merge authorization or "stop and ask before merging"). Never rely on a default project or model. In shadow mode, show the exact call you would make instead.

## Merge rules ceiling

Strictness: `owner-only` > `manager-bot` > `parent`; missing or unparseable `## Merge rules` means `owner-only`. Apply the stricter of `AGENTS.md` and project instructions. Exemptions (`docs-only-qa-exemption`, `status-only-qa-exemption`) apply only when `AGENTS.md` enables them, only to a PR that never had a QA verdict, and never over a current-head `QA FAIL`. GitHub branch protection backs these rules.

## Two-turn approval

- **Idempotency:** each fire is a fresh thread; never store event ids in memory. Check live PR state and the marker `<!-- orchestrator:card pr=<N> sha=<40-char-sha> -->`. A marker for that exact PR and head SHA, or a merged or closed PR, means exit silently.
- **Turn 1 (routine fire):** verify non-draft, green required CI (at least one check), and `QA PASS` on the exact 40-char head SHA (or an explicit exemption). Post a decision card; as single writer also post the marker comment on the PR. **Never merge on Turn 1.**
- **Turn 2 (owner approves in the same thread):** re-verify live head SHA, green CI and `QA PASS` on that SHA. If anything moved, post a fresh card and stop. Otherwise, as single writer within the ceiling, squash-merge pinned to that SHA (`gh pr merge <N> --squash --match-head-commit <sha>`), mark the item `merged` with `merged_sha` in `queue.json`, and launch the next queued epic as one fresh parent thread if the Launch authorization allows.
