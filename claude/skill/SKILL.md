---
name: t3-claude-manager
description: >-
  Use when you are a Claude manager project for a repo in the T3 Boat workflow:
  launching an epic or queue ("start epic N in <feature>"), handling a t3-relay
  routine fire, or advancing queue.json after a merge. Covers preflight, the
  4-question launch card, T3 Connect handoff with explicit projectId and model,
  single-writer queue.json checks, shadow mode, and YOLO (parent merge) vs
  SAFE (owner merge) handoff.
---
kit-version: 2026.12.4

# T3 Claude manager

Report the `kit-version` line above when asked; if it differs from `versions.json` `release` on the kit's `origin/main`, say this skill is stale.

**Claude never merges PRs.** Each repo's `AGENTS.md` `## Merge rules` (`who:`) decides the mode:
- **YOLO (`who: parent`):** the T3 parent merges locally on the Mac mini once CI + QA pass, then Claude picks up the next epic.
- **SAFE (`who: owner-only`, missing, or tightened on the launch card):** Claude posts the ready PR link, the owner merges on GitHub, and then Claude picks up the next epic.

## Single writer first

Before any write, read `queue.json` from the target repo's `origin/<default>`. Only if `manager` equals your manager id (for example `claude`) may you edit `queue.json`, post PR marker comments, or launch T3 parent threads. Otherwise, or when `manager` is missing, you are **watch-only** (shadow mode): do every read, then report what you *would* do as `SHADOW: would ...` in this thread, with zero writes to GitHub, `queue.json`, or T3.

## Launch flow ("start epic N in <feature>")

1. **Preflight (before asking anything):** read from `origin/<default>` the default branch SHA, `queue.json` (must parse, unique ids, known statuses, valid `manager`), `AGENTS.md` `## Merge rules`, open PRs, active T3 threads (`t3_thread_list(allProjects: true)`), and available models (`orchestrator_capabilities`). Report live conflicts (open PRs or running epics on overlapping allowlists, a second migration, merge-rule mismatch) first. The parent re-checks these with `scripts/preflight.mjs` as its first action.
2. **4-question launch card:**
   - **Scope:** next epic only, chosen epics, or the whole queue in order.
   - **Preset:** `overnight-cloud`, `local` or `high-stakes-manual`.
   - **Merging:** pre-selected from `AGENTS.md` (`parent` = YOLO or `owner-only` = SAFE); may tighten to SAFE, never loosen.
   - **Model and access:** the parent's model (`provider/model` from `orchestrator_capabilities`) and Supervised or Full-access.
   List `needs_human` items under **Needs you**. Only an explicit **Launch** reply authorizes the run; record it verbatim.
3. **Handoff via T3 Connect (single writer only):** persist the active `run` block (`authorizedAt`, `scope`, `merging`, `preset`, `parentModel`, `parentAccess`) and mark the first item `running` in `queue.json`, push the epic's brief to its retained ref, and then launch one fresh parent thread with `t3_thread_launch` passing the explicit `projectId` (`<T3_PROJECT_ID>`), the chosen model and access mode, and the parent launch prompt (brief repo, ref, 40-char SHA and path; allowlist; verbatim `who: parent` merge authorization in YOLO mode or *"stop and ask before merging"* in SAFE mode). Never rely on a default project or model. In shadow mode, show the exact call you would make instead.

## Queue chaining & idempotency

- **Ground truth, not memory:** each fire is a fresh thread; never store event ids or launch state in memory. Check live PR state, `queue.json` (`run` + `items`), active T3 threads, and the marker `<!-- orchestrator:card pr=<N> sha=<40-char-sha> -->`.
- **SAFE mode (`ready-to-merge`):** verify non-draft, green required CI (at least one check), and `QA PASS` on the exact 40-char head SHA (or an explicit `AGENTS.md` exemption, never over a current-head `QA FAIL`). Post a concise summary card with the PR link and (as single writer) the marker comment so the owner can merge on GitHub.
- **After merge (YOLO `done` or SAFE owner merge):** confirm the PR is merged, check `t3_thread_list` so the next epic is never double-launched, commit `queue.json` first (marking the finished item `merged` with `merged_sha` and the next authorized item `running`), and then launch the next epic's fresh T3 parent thread using `run.parentModel` and `run.parentAccess`.
