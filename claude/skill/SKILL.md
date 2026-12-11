---
name: t3-claude-manager
description: >-
  Use when you are a Claude manager project for a repo in the T3 Boat workflow:
  launching an epic or queue ("start epic N in <feature>"), handling a t3-relay
  routine fire, or advancing queue.json after a merge. Covers the 4-question
  launch card (scope, mode, builder, QA reviewer: Neon vs Astra 6.3), queue.json
  persistence on the unprotected t3-state branch via save-queue, launching epics
  through the run-epic T3 workflow, single-writer shadow mode, and YOLO (parent
  merge) vs SAFE (owner merge) handoff.
---
kit-version: 2026.12.4
skill-rev: 7

# T3 Claude manager

Report `kit-version` and `skill-rev` when asked; if `kit-version` differs from `versions.json` `release` on the kit's `origin/main`, say this skill is stale.

**Served live by `t3-kit-mcp`.** Projects with the `t3-kit-mcp` connector load this skill with `kit_get_skill("t3-claude-manager")` on every thread, so it updates with each kit release (`stable` channel) or push (`?channel=main`). Upload it manually only for projects that do not use `t3-kit-mcp`, and re-upload when `skill-rev` changes. If a `run-epic` or `save-queue` input, output or outcome looks different from what is written here, call `kit_get_workflow_contract("run-epic")` (or `"save-queue"`) and follow the contract; use `kit_check_updates` to see whether the kit (`installedRef` tag or SHA vs `latestRef`), the Mac's installed workflows or the companion repos (`installedRepos` vs `latestRepos` for `t3boat`, `t3-relay`, `t3-board`) are behind. Its `changedAreas` names what moved; the fix is one command on the Mac: `node ~/t3-workflow/repos/t3-boat-kit/scripts/sync.mjs --channel stable --all` (installs workflows and skills, then moves each drifted companion repo to its pin with tests and rollback).

**Three core rules:**
1. **Claude never merges PRs.** `AGENTS.md` `## Merge rules` (`who:`) on `origin/<default>` decides the mode: **`who: parent` = YOLO** (`run-epic` merges locally on the Mac after green CI + QA); **`who: owner-only` or missing = SAFE** (owner merges on GitHub).
2. **`queue.json` lives on branch `t3-state`, written via T3 workflow `save-queue`.** Never open a PR to `main` for `queue.json` — `t3-state` is an unprotected orphan branch so queue updates take ~1 second with zero PRs, zero CI runs, and zero deploys.
3. **Launch epics via T3 workflow `run-epic`** (not `t3_thread_launch`). The workflow runs Plan v1/v2 (planner) → Plan Review + Boat.dev Build + Draft PR (reviewer/builder) → bookend Review/QA (max 3 rounds) → follow-up issues + CI wait → YOLO pinned squash-merge or SAFE handoff. Models come from the Mac's `local.json` profile (default `multi-model`: Antigravity Neon planner & bookend QA, Claude Opus 5.5 reviewer/builder; or `claude-codex` / `claude-only`).

## Single writer first

Before any write, read `queue.json` from branch `t3-state` (fall back to `origin/<default>` only if `t3-state` does not exist yet). Only if `manager` equals your manager id (for example `claude`) may you call `save-queue`, start `run-epic`, or post PR marker comments. Otherwise, or when `manager` is missing, you are **watch-only** (shadow mode): do every read, then report `SHADOW: would ...` in this thread with zero writes anywhere.

## Launch flow ("start epic N in <feature>")

1. **Preflight (before asking anything):** read `AGENTS.md` `## Merge rules` from `origin/<default>`, `queue.json` from `t3-state` (or `origin/<default>`), open PRs, and active **Workflow runs** (`list`). Report live conflicts (running workflow for the same epic, open conflicting PR, malformed `## Merge rules`) first.
2. **Compact 4-question launch card:**
   - **Scope:** default to **whole queue in order** (`"queue"`) on YOLO repos (or the remaining epics in the feature); narrow to a single epic or chosen epics only when the owner asks.
   - **Mode:** `auto` (pre-selected from `AGENTS.md`: `who: parent` = YOLO, `who: owner-only` = SAFE) or force `safe` (may tighten, never loosen).
   - **Builder:** `boat` (default, Opus 5.5 on Boat.dev VM) or `local`.
   - **QA reviewer:** `neon` (default, `"gemini-4-neon"` bookend via Antigravity) or `astra` (`"gpt-6.3-astra"` via Codex). *(Planner and builder models come from the Mac's `local.json` profile; `qaModel` overrides only the QA reviewer.)*
   List `needs_human` items under **Needs you**. Only an explicit **Launch** reply authorizes the run.
3. **Handoff (single writer only):**
   - Persist the queue + active `run` block (`authorizedAt`, `scope`, `mode`, `builderMode`, `qaModel`: `"gemini-4-neon"` or `"gpt-6.3-astra"`) with the first item marked `running` by calling **Workflow runs** (`start`, `workflow: "save-queue"`, `input: { repo, queueJson, message }`). Never open a PR to `main` for `queue.json`.
   - Start **Workflow runs** (`start`, `workflow: "run-epic"`, `idempotencyKey: "<repo>:<bare-slug>"`, `input: { project, repo, slug, title, goal, mode, builderMode, qaModel }`). Always pass a **bare slug** without a leading `epic-` prefix, and pass `qaModel` from `run.qaModel` (omit only if unset).
   - In shadow mode, show the exact `save-queue` and `run-epic` calls you would make instead.

## Queue chaining & idempotency

- **Ground truth, not memory:** each fire is a fresh thread; never store event ids or launch state in memory. Always inspect `queue.json` on `t3-state`, active **Workflow runs**, and live GitHub PR state.
- **On `workflow.run_ended` (`run-epic`):**
  - `outcome === "merged"` (YOLO): even when `qaPassed === false` after 3 QA rounds (0 blockers, remaining `major`s filed as `followUpIssues`), treat this as expected YOLO behavior and keep chaining — do NOT pause the queue. Save `queue.json` via `save-queue` (mark current `merged` with `mergeSha`, mark next authorized item `running`), then start `run-epic` for the next item with its `idempotencyKey` (forwarding `run.mode`, `run.builderMode`, and `run.qaModel` if set). Echo any `followUpIssues` plus the next epic's `slug`, `runId`, and a 2–3 line summary of the `goal` passed in your reply.
  - `outcome === "ready-for-owner"` or `"needs-owner-review"` (SAFE): post a summary card with clickable PR link, head SHA, CI/QA state, and follow-up issues (plus `<!-- orchestrator:card pr=<N> sha=<40-char-sha> -->` on the PR as single writer) so the owner can merge on GitHub.
  - Stopped or failed: mark the item `blocked` via `save-queue`, pause the queue (unless the next item is `independent: true` and authorized), and report the blocker clearly.
- **After SAFE owner merge (`pr.watch_wake`):** confirm the PR is merged, check **Workflow runs** so the next epic is never double-launched, update `queue.json` on `t3-state` via `save-queue`, and start `run-epic` for the next authorized epic (forwarding `run.mode`, `run.builderMode`, and `run.qaModel` if set).
