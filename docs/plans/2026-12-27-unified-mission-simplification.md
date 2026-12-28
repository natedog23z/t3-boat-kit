# Unified Mission Simplification Plan

**Date:** 2026-12-27  
**Goal:** Collapse `t3-boat-kit` from four overlapping execution modes (`run-epic`, `run-swarm`, Director Mode, and Game-Lab-only Thread-native Mission + `sync-upstream`) into **one unified Thread-native Mission engine**, parameterized by two orthogonal choices: **Work Shape** and **Landing Policy**.

---

## 1. Target Mental Model

Everything starts in a repo’s **Claude Project** (brainstorming, prototyping, Launch Card approval) and runs through **one engine** on the always-on Mac:

```text
Claude Project (brainstorm / Launch Card / roadmap queue on t3-state via save-queue — zero PRs to start)
  │
  ├─ t3_thread_launch (runtimeMode: "full-access", interactionMode: "default")
  │     └──► Persistent Astra parent (Mac mini, zero per-command prompts)
  │                          │
  │                          ├─ Neon (plan, Mini read-only)
  │                          ├─ Opus 5.6 (code/fixes, Boat VM; parallel disjoint slices)
  │                          ├─ Persistent Astra (optional hill-climb, Boat VM)
  │                          ├─ Refinery (deterministic verify: Boat or local)
  │                          ├─ Parallel Review Gate (≤3 rounds on exact candidate SHA):
  │                          │     • Neon — code review (always)
  │                          │     • Fresh Codex — browser QA (when frontend/UI)
  │                          │     • Round 3 cap: 0 P0 blockers → file GitHub follow-ups & move on
  │                          │                      any P0 blocker → stop & alert owner
  │                          └─ Deterministic `publish` (gated by AGENTS.md `## Merge rules`):
  │                                • pr-safe   (customer/money) → PR + CI → owner merges
  │                                • pr-auto   (mid-tier w/ CI) → PR + CI → pinned squash-merge
  │                                • trunk     (greenfield)     → zero PRs, CAS push to main/trunk
  │                                • candidate (tighten-only)   → keep on candidate ref only
  │
  └─ t3-relay ──► t3-board (phone dashboard) + Claude Project routine wake-up
                     • Roadmap (`queue`): record result via save-queue → launch next slice
                     • Open-ended (`goal`) / pr-safe / candidate: debrief & alert owner
```

### The Only Two Axes

1. **Work Shape** *(chosen per Launch Card in Claude)*
   - **Roadmap (`queue`):** Ordered feature specs saved directly to `queue.json` on the unprotected `t3-state` branch (via `save-queue` v2 — **zero PR needed to kick off**). One upfront **Launch** approves the full `authorizedItemIds` list and `runtimeMode: "full-access"` for every slice. Relay wakes the Claude routine after each slice finishes to **automatically chain the next slice overnight** with zero human approval clicks.
   - **Open-ended (`goal`):** Single Mission with an objective, criteria, and budget (no queue chaining), also launched directly with `runtimeMode: "full-access"`. Astra can combine Neon planning, Opus coding, and Persistent Astra hill-climbing; Relay alerts you when done to test/review.

2. **Landing Policy** *(enforced by the repo’s `AGENTS.md` `## Merge rules`; Claude/Astra may tighten, never loosen)*
   - **`pr-safe` (`who: owner-only`):** Customer-facing / money repos. Opens PR with QA receipt & follow-up links, waits for green CI, hands off for owner merge on GitHub.
   - **`pr-auto` (`who: parent`):** Mid-tier repos with CI/previews. Opens PR, waits for green CI + QA gate, executes pinned squash-merge (`--match-head-commit`).
   - **`trunk` (`who: swarm`, requires `deploy-on-merge: no` + `verify:`):** Greenfield / R&D repos. Zero PRs — atomic compare-and-swap push directly to `main` (or a staging trunk like `swarm-trunk`).
   - **`candidate` (tighten-only override on any repo):** Leaves verified work on `t3-thread/<id>/candidate` with no PR and no trunk push.

### What Is Permanently Removed
- **OSS fork support:** `workflows/sync-upstream.ts`, `type: "upstream-sync"` queue items, `upstream-repo`, `upstream-branch`, `mirror-branch`, `lab-dirs`, `qa-isolation`, and Refinery fork-seam code.
- **Director Mode:** `DIRECTOR-SETUP.md`, `scope: "director"`, `run.director`, `workerPreset: "persistent"`, and `playtest` inside `run-swarm`.
- **Legacy coding workflows (Phase 3):** `workflows/run-swarm.ts` and `workflows/run-epic.ts`, leaving `workflows/save-queue.ts` as the only T3 workflow.

---

## 2. Unified Mission Engine Design (`v2`)

### 2.0 Unattended Handoff & Overnight Chaining Contract
Designed so a multi-slice roadmap runs **end-to-end overnight without human task approvals or kickoff PRs**:
- **Zero kickoff PR:** Writing/updating `queue.json` goes straight to the unprotected `t3-state` orphan branch via `save-queue` v2 (no PR, no CI, no deploy). Launching a slice calls `t3_thread_launch` directly.
- **Full-access parent on every launch:** Both the initial interactive launch (after your single **Launch** reply on the Launch Card) and every routine-chained follow-up slice call `t3_thread_launch` with `runtimeMode: "full-access"` and `interactionMode: "default"` (never falling back to `approval-required`), so Astra and its Boat/Mini children run without per-command or per-task prompts.
- **Required Claude.ai T3 Connect permissions:** In the T3 Connect connector, set **`t3_thread_launch`**, **`t3_thread_list`**, **`t3_thread_read`**, and **`Workflow runs`** (for `save-queue`) to **Always allow** so API-triggered overnight routines never pause waiting for a human click. Keep `Interrupt` / `Force stop` / `Merge pull request` on **Needs approval** (or blocked).
- **Overnight chaining by repo tier:**
  - **`trunk` (greenfield):** Slice 1 CAS-pushes straight to `main` (or `swarm-trunk`) → Relay fires `outcome: "landed"` → Claude routine records `landed` on `t3-state` and immediately launches Slice 2 (`full-access`) → repeats through the whole roadmap overnight.
  - **`pr-auto` (mid-tier w/ CI):** Slice 1 opens PR → green CI + QA gate → `publish` auto-squash-merges pinned to head SHA → Relay fires `outcome: "merged"` → Claude routine immediately launches Slice 2 (`full-access`) → repeats overnight with zero manual merges.
  - **`pr-safe` (customer / money repos):** Dependent slices wait for you to click Merge on GitHub (since human merge is the explicit safety gate for `main`), and `pr.watch_wake` chains the next slice automatically once you merge. If you mark slices `independent: true` (disjoint scopes against `main`), the routine can launch the next independent slice right after the prior PR reaches `ready-for-owner` so multiple reviewed PRs are ready in your inbox by morning—still zero manual approvals overnight while `main` stays 100% owner-merged.

### 2.1 Configurable Model Roster (`~/.config/t3-workflow/local.json`)
Replace the hardcoded `roles` map in `scripts/lib/thread-mission.mjs` with a `missionModels` block loaded from `~/.config/t3-workflow/local.json` (with safe defaults):

| Role | Default provider / model / option | Runs where |
| --- | --- | --- |
| `parent` | `codex` / `gpt-6.3-astra` / `reasoningEffort: "persistent"` | Mac mini (parent thread) |
| `plan` | `antigravity` / `gemini-4-neon` / `thought_level: "high"` | Mac mini (read-only worktree) |
| `code` | `claudeAgent` / `claude-opus-5-6` / `effort: "high"` | Boat VM (isolated) |
| `hill` | `codex` / `gpt-6.3-astra` / `reasoningEffort: "persistent"` | Boat VM (isolated, optional) |
| `review` | `antigravity` / `gemini-4-neon` / `thought_level: "high"` | Mac mini (isolated worktree) |
| `browser-qa` | `codex` / `gpt-6.3-astra` / `reasoningEffort: "high"` | Mac mini (isolated worktree, headless Chrome) |

Updating a model (e.g., `claude-opus-5-6` → future versions) becomes a one-line edit in `local.json` with zero kit code edits. Both `claim` and `bind`/`return` verify the actual executed model & effort against the resolved roster (no silent downgrades).

### 2.2 Parallel Dual Review Gate & 3-Round QA Cap
Upgrade the state machine in `scripts/lib/thread-mission.mjs`:
- **Concurrent read-only reviews:** Allow `review` (Neon) and `browser-qa` (Codex) to run in parallel against the same immutable `candidate` SHA when no `code`/`hill` attempt is active (at most one `review` and one `browser-qa` active at once).
- **UI trigger:** Card declares `touchesUi: boolean` (and Refinery can also flag frontend file changes). When `touchesUi` is `true`, both `review` and `browser-qa` are required; otherwise only `review` is required.
- **Structured findings:** Both reviewers return findings using the existing severity enum (`blocker` [P0] | `major` | `minor` | `nit`), `title`, `repro`, `actual`, `expected`, `files`, plus per-criterion checks.
- **Round accounting (`qaRound: 1..3`, tracked per Mission, not reset on fix rounds):**
  - **Protocol gap / missing evidence:** Re-run that reviewer on the same SHA without incrementing `qaRound` or burning a fix round.
  - **Rounds 1–2:**
    - `0 blockers && 0 majors` across all required reviewers on the exact `candidate` SHA → **QA PASS**.
    - Any `blocker` or `major` → Astra merges Neon + Codex findings into one fix prompt for Opus on Boat, integrates the new candidate SHA, clears prior SHA verdicts, and enters the next QA round.
  - **Round 3 (cap):**
    - `0 blockers (P0)` (only `major`/`minor`/`nit` left) → `thread-mission.mjs` deterministically files deduplicated GitHub issues (`[<mission-id>] follow-up (<severity>): ...`, reusing the `workflows/shared/follow-ups.ts` algorithm), records `qaCapped: true`, `qaRounds: 3`, `followUpIssues: [...]`, and unlocks `publish`.
    - `>= 1 blocker (P0)` → transitions to terminal `qa-p0-blocker` without publishing, preserves the candidate ref, destroys VMs, and alerts the owner.

### 2.3 Deterministic `publish` Command & Policy Enforcement
Never rely on LLM prompts to enforce merge or trunk rules. Add a deterministic `publish` subcommand to `scripts/thread-mission.mjs`:
1. Re-reads `AGENTS.md` `## Merge rules` directly from `origin/<branch>` using the strict parser (missing/malformed fails closed to `owner-only`).
2. Verifies the requested card `publishMode` (`candidate` | `pr-safe` | `pr-auto` | `trunk`) is equal to or stricter than `AGENTS.md` (`owner-only` > `parent` > `swarm`).
3. Verifies QA gate passed (clean PASS or Round-3 cap with 0 P0 blockers) on the **exact 40-char `candidate` SHA**, all Boat VMs are destroyed/settled, and all follow-up issues (if any) were filed.
4. Executes the landing action:
   - **`candidate`:** Records `outcome: "candidate-ready"`, keeps `t3-thread/<id>/candidate`.
   - **`trunk`:** Requires `who: swarm` and `deploy-on-merge: no`. Runs `refinery-land.mjs publish` with `--force-with-lease` pinned to `card.start`. Records `outcome: "landed"`, `publishedSha`, `compareUrl`. (If trunk moved, stops with `trunk-moved` and preserves candidate.)
   - **`pr-safe`:** Pushes `mission/<id>` branch, opens (or updates) a GitHub PR targeting `<branch>` with QA summary, criteria evidence, and follow-up issue links, waits for required CI checks to go green, and records `outcome: "ready-for-owner"`, `prNumber`, `prUrl`, `headSha`.
   - **`pr-auto`:** Requires `who: parent`. Same PR + green CI wait as `pr-safe`, checks branch isn't behind/conflicted (clean update + CI re-wait if behind), re-reads `who: parent` immediately before merge, runs `gh pr merge --squash --match-head-commit <verifiedSha>`, and records `outcome: "merged"`, `prNumber`, `prUrl`, `mergeSha`.

### 2.4 Generalization Beyond `game-lab`
- **Dynamic repo discovery:** Resolve local checkout path and HTTPS origin URL from `t3 project list --json` via `card.projectId` (verified against `card.repo` with strict `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$` validation before any shell interpolation in `scripts/lib/mission-checkout.mjs`).
- **Per-repo lock:** Lock in SQLite by `(repo, branch)` instead of blocking globally across all repos, so Missions on *different* repos can run concurrently while Missions on the *same* repo serialize cleanly.
- **Verification location (`verify-location: boat | local`):** Read `verify:` and `verify-location:` (plus optional `prepare:`) from `AGENTS.md`. Default to `boat` for `pr-safe` / `pr-auto` repos (isolating customer-repo builds/tests off the Mac mini) and allow `local` for trusted greenfield repos.
- **Fleet-wide `tick --all`:** Add `node scripts/thread-mission.mjs tick --all` for a single lightweight LaunchAgent on the Mac mini so expired deadlines, idle parent wakes, and VM cleanup work automatically across every repo without per-mission cron entries.
- **Automatic branch, worktree, and disk cleanup (no Mac mini disk creep):**
  - On terminal `publish` / `complete`: delete temporary parent scratch checkouts (`~/.local/state/t3-thread-missions/<mission>/parent/`), disposable `qa-temp/` frames, the Mission's Refinery run clone (`~/t3-refinery/...`), and pushed remote worker branches (`t3-thread/<id>/a*`); also delete `t3-thread/<id>/candidate` after `trunk` or `pr-auto` succeeds (preserving `candidate` only for `candidate` mode or stopped runs). Run `git worktree prune` on the local repo.
  - Extend `scripts/prune-host.mjs` (used by `install-sync-agent.sh --prune`) to safely sweep terminal Mission scratch checkouts, Refinery run clones, and merged/published Mission worktrees older than 24 hours.
- **Optional queue binding:** Card may include `queueItem: { itemId, attempt }` when launched from a Claude roadmap so Relay terminal events carry `itemId` back to Claude for idempotent chaining.

### 2.5 Simplified `AGENTS.md` `## Merge rules` Template
```markdown
## Merge rules
- who: owner-only | parent | swarm
- conditions: green required CI + QA PASS on exact 40-char head SHA, pinned squash merge
- deploy-on-merge: yes | no
```
Optional keys (only when needed):
- `verify: <command>` *(required for `who: swarm`; recommended for all Mission repos)*
- `verify-location: boat | local` *(defaults to `boat` for PR repos, `local` allowed for trusted greenfield)*
- `prepare: <command>` *(optional frozen-lockfile prep command for Boat verifier)*
- `docs-only-qa-exemption: none | ...` *(optional, kept for backward compatibility if used)*

All five OSS fork keys (`upstream-repo`, `upstream-branch`, `mirror-branch`, `lab-dirs`, `qa-isolation`) are removed.

---

## 3. Repo-by-Repo Impact Matrix

| Repo / Surface | Touched? | Exact Files & Changes |
| --- | --- | --- |
| **`t3-boat-kit`** | **Heavy** | **Phase 1:** Delete `workflows/sync-upstream.ts`, `DIRECTOR-SETUP.md`, OSS fork fixtures & keys (`workflows/shared/merge-rules.ts`, `scripts/refinery-land.mjs`, `scripts/lib/allowlist.mjs`). Strip Director Mode & `workerPreset: "persistent"` / `playtest` from `workflows/run-swarm.ts`, `workflows/manifest.json`, `claude/skill/SKILL.md`, `claude/routine-prompt.md`.<br>**Phase 2:** Generalize `scripts/thread-mission.mjs`, `scripts/lib/thread-mission.mjs`, `scripts/lib/mission-checkout.mjs`; add `scripts/lib/mission-publish.mjs` (publish + follow-ups + CI wait); add `local.json` model loader, per-repo lock, `tick --all`, parallel `review` + `browser-qa`, 3-round QA cap. Update `skills/mission-coordinator/SKILL.md`, `claude/skill/SKILL.md`, `claude/project-instructions.md`, `claude/routine-prompt.md`, `THREAD-MISSION.md` (or rename to `MISSION.md`), `scripts/fixtures/mission/native.mjs`, `scripts/health-check.mjs`, `scripts/sync.mjs`.<br>**Phase 3:** Delete `workflows/run-swarm.ts`, `workflows/run-epic.ts`, unused `workflows/shared/*` blocks & fixtures; keep `workflows/save-queue.ts`. Update `README.md`, `START-HERE.md`, `SETUP.md`, `UPDATE.md`, `docs/workflow-flowchart.svg`, `versions.json`, `CHANGELOG.md`. |
| **`t3-kit-mcp`** *(inside `t3-boat-kit/mcp/`)* | **Light** | `mcp/src/catalog.ts` already discovers skills, prompts, and `workflows/manifest.json` dynamically. Update `mcp/tests/mcp-roundtrip.test.ts` (and fixtures) as removed workflows leave `workflows/manifest.json`. Vercel deployment automatically serves the updated channel once merged/tagged. |
| **`t3-relay`** (`natedog23z/t3-relay`) | **Medium** | **`src/native.ts`:** Remove hardcoded `d.repo !== "natedog23z/game-lab"` check (accept any valid `owner/repo`); expand `native` role regex to include `review`, `browser-qa`, `publish`; add phases (`publishing`, `awaiting-ci`, `ready-for-owner`) and terminal outcomes (`merged`, `landed`, `ready-for-owner`, `candidate-ready`, `qa-p0-blocker`); pass sanitized metadata (`publishMode`, `itemId`, `prNumber`, `prUrl`, `publishedSha`, `mergeSha`, `qaRounds`, `qaCapped`, `followUpCount`).<br>**`src/relay.ts`:** Keep `nativeThread` suppression + `pr.watch_wake` (so manual merge of a `pr-safe` Mission PR wakes Claude to launch the next roadmap slice).<br>**Phase 3 (`src/enricher.ts`):** Remove dead workflow `run-mission` / `run-swarm` enricher branches. Update unit tests & pin new SHA in `t3-boat-kit/versions.json`. |
| **`t3-board`** (`natedog23z/t3-board`) | **Medium** | **`src/lib/mission.ts`:** Expand `native` role regex (`plan\|code\|hill\|review\|browser-qa\|publish\|idle`); add `publishing`, `awaiting-ci`, `ready-for-owner`, `merged`, `landed`, `qa-p0-blocker` phases/outcomes; store PR/Compare URL, `qaRounds`, `qaCapped`, `followUpCount`; delete dead `controlRequest()` (for already-retired `mission-control`).<br>**`src/components/MissionProgress.tsx`:** Delete dead `MissionActions` component; update role labels (`review` → "Code review · Neon", `browser-qa` → "Browser QA · Codex", `code` → "Coding · Opus", `publish` → "Publishing"); render QA round (`QA 2/3`), follow-ups count, and PR / Compare link.<br>**`src/lib/steps.ts` & `src/lib/ingest.ts`:** Keep read-only rendering for historical epic/swarm cards; treat Mission as primary active card. Update tests, deploy to Vercel, pin new SHA in `t3-boat-kit/versions.json`. |
| **`t3boat`** (`natedog23z/t3boat`) | **None (verify only)** | Already repo-agnostic (`--repo`, `--ref`, `--expected-sha`, `--size`, `--ttl`, `--access full-access`, `exec`, `list`, `destroy`). Verify Boat `base` env attaches each enrolled repo (`boat env info base --json`) and non-`game-lab` checkouts land at `/home/user/<repoName>`. |
| **Mac mini host config** | **Light (ops)** | 1. Add `missionModels` (Opus 5.6, Neon, Astra defaults) to `~/.config/t3-workflow/local.json`.<br>2. Ensure `T3_NATIVE_MISSION_DB` points to `~/.local/state/t3-thread-missions/missions.db` in `t3-relay/.env`.<br>3. Install one lightweight LaunchAgent running `thread-mission.mjs tick --all` every 2–3 minutes.<br>4. Run `scripts/sync.mjs --channel stable --all` after each phase ships. |
| **Claude Projects (Claude.ai)** | **Light (ops)** | Refresh Project Instructions bootstrap & API-triggered routine prompt once in Phase 2 (so routines chain roadmap slices on Mission terminal events instead of staying watch-only). Ensure T3 Connect connector has `t3_thread_launch`, `t3_thread_list`, `t3_thread_read`, and `Workflow runs` set to **Always allow** so overnight handoffs run unattended with `runtimeMode: "full-access"`. Ongoing `t3-claude-manager` skill updates arrive automatically via `t3-kit-mcp`. |
| **Target Repos** | **Light (ops)** | Ensure `AGENTS.md` has the simplified `## Merge rules` block (`owner-only`, `parent`, or `swarm` + `verify:`), remove any OSS fork keys, and keep GitHub branch protection enabled on `main` for customer/money repos. |

---

## 4. Phased Delivery & Verification Gates

### Phase 1 — Prune Director Mode & OSS Fork Support *(kit-only, low risk)*
- **Scope:**
  - Delete `workflows/sync-upstream.ts` and `DIRECTOR-SETUP.md`.
  - Remove OSS fork keys (`upstream-repo`, `upstream-branch`, `mirror-branch`, `lab-dirs`, `qa-isolation`) from `workflows/shared/merge-rules.ts`, `scripts/lib/allowlist.mjs`, `scripts/refinery-land.mjs`, `workflows/run-swarm.ts`, and docs.
  - Remove Director Mode (`scope: "director"`, `workerPreset: "persistent"`, `playtest`) from `workflows/run-swarm.ts`, `claude/skill/SKILL.md`, `claude/routine-prompt.md`, and `claude/project-instructions.md`.
  - Run `node scripts/sync-workflow-blocks.mjs --write`, update `workflows/manifest.json`, update `mcp/tests/` and offline fixtures, update `CHANGELOG.md`.
- **Exit gate:** `node scripts/check-hygiene.mjs`, `mcp` tests, and all remaining fixture suites pass in CI. Existing `run-epic` and plain `run-swarm` remain untouched and working while Phase 2 is built.

### Phase 2 — Generalized Mission `v2` + Relay, Board & Claude Chaining
- **Step 2a (`t3-boat-kit` core):**
  - Generalize `scripts/thread-mission.mjs`, `scripts/lib/thread-mission.mjs`, and `scripts/lib/mission-checkout.mjs` for any registered T3 repo.
  - Add `local.json` `missionModels` loading (Opus 5.6 / Neon / Astra defaults), per-repo SQLite locking, and `tick --all`.
  - Add parallel `review` (Neon) + `browser-qa` (Codex) roles and 3-round QA cap with deterministic follow-up issue creation (`scripts/lib/mission-publish.mjs`).
  - Add deterministic `publish` supporting `candidate`, `trunk`, `pr-safe`, and `pr-auto`, plus `verify-location: boat | local`.
  - Expand offline fixtures (`scripts/fixtures/mission/native.mjs`) to cover all 4 publish modes, dual parallel QA, 3-round cap + deduplicated follow-ups, P0 blocker stop, per-repo concurrency, and crash/timeout recovery.
- **Step 2b (`t3-relay` + `t3-board`):**
  - Ship the `t3-relay` `src/native.ts` multi-repo + dual-QA + publish-outcome PR and `t3-board` `mission.ts` / `MissionProgress.tsx` PR.
  - Deploy `t3-board` to Vercel, restart `t3-relay`, pin both SHAs in `t3-boat-kit/versions.json`.
- **Step 2c (Claude orchestration):**
  - Update `skills/mission-coordinator/SKILL.md` for dual parallel review, 3-round cap, and `publish`.
  - Update `claude/skill/SKILL.md`, `claude/project-instructions.md`, and `claude/routine-prompt.md`: single compact Launch Card (Work Shape: Roadmap vs Goal; Landing Policy from `AGENTS.md`; UI browser QA toggle; budget/deadline), launch via `t3_thread_launch`, and automatic roadmap chaining when Relay delivers `landed`, `merged`, or `pr.watch_wake` after manual merge.
- **Step 2d (Live validation ladder before retiring old workflows):**
  1. **Greenfield `trunk` + UI smoke:** 2-slice roadmap on a greenfield repo → Astra parent → Neon plan → Opus 5.6 on Boat → parallel Neon code review + Codex browser QA → CAS push to `main` → Relay wakes Claude → Slice 2 launches automatically.
  2. **3-round cap smoke:** Deliberately leave minor/major non-P0 items on round 3 → verify GitHub follow-up issues are filed, deduplicated, linked on Board/Claude, and the Mission finishes cleanly.
  3. **Customer `pr-safe` smoke:** 2-slice roadmap on a test repo with `who: owner-only` + `verify-location: boat` → opens PR → green CI → Claude posts PR card → owner merges on GitHub → `pr.watch_wake` wakes Claude → Slice 2 launches automatically.
  4. **Mid-tier `pr-auto` smoke:** `who: parent` → opens PR → green CI + QA pass → pinned squash-merge → Relay wakes Claude.

### Phase 3 — Retire `run-swarm` & `run-epic`
- **Precondition:** All Phase 2 validation rungs green and zero active `run-epic` or `run-swarm` runs.
- **Scope:**
  - Delete `workflows/run-swarm.ts`, `workflows/run-epic.ts`, their unused `workflows/shared/*` blocks, and their fixtures.
  - Keep `workflows/save-queue.ts` as the single T3 workflow (`workflows/manifest.json` shrinks to 1 entry).
  - Remove legacy `run-swarm` / workflow `run-mission` branches from `t3-relay` (`src/enricher.ts`) and simplify `t3-board` (retaining read-only rendering for historical cards).
  - Rewrite `README.md`, `START-HERE.md`, `SETUP.md`, `UPDATE.md`, and redraw `docs/workflow-flowchart.svg` around the unified Mission architecture.
  - Tag a clean release in `t3-boat-kit`.

---

## 5. Security & Reliability Guardrails

- **Customer / money repos (`pr-safe`):** GitHub branch protection on `main` + `AGENTS.md` `who: owner-only` + `verify-location: boat` (keeps untrusted build/test execution off the Mac mini) + deterministic `publish` re-checking `AGENTS.md` at `origin/<branch>` before any PR or merge action.
- **No LLM-improvised publication:** Only `thread-mission.mjs publish` pushes to trunk or merges PRs, and only after verifying exact-SHA QA verdicts (or Round-3 non-P0 cap) in SQLite.
- **No leaked Boat VMs:** Every VM create is journaled in SQLite before dispatch, TTL-bounded to remaining budget/deadline, and swept automatically by the `tick --all` LaunchAgent even if the parent thread crashes.
- **Safe rollback during Phase 2:** While Phase 2 is in rollout, `run-epic` and `run-swarm` stay available as fallback until Phase 3 explicitly retires them.
