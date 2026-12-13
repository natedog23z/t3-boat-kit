# t3-boat-kit

Single source of truth for the **Claude Projects → T3 Code Workflows → Boat.dev** coding workflow, watched from **Vercel Board (`t3-board`)** and kept current by **`t3-kit-mcp`**. The kit holds the canonical T3 workflows (`run-epic`, `run-swarm`, `sync-upstream`, `save-queue`), the Claude manager templates and skill, the shared T3 agent skills, setup and update runbooks, and SHA-pinned versions of [`t3boat`](https://github.com/natedog23z/t3boat), [`t3-relay`](https://github.com/natedog23z/t3-relay) and [`t3-board`](https://github.com/natedog23z/t3-board).

## How it works

![T3 Boat Kit workflow in three modes (SWARM, YOLO, SAFE): Claude Projects start four T3 workflows on an always-on Mac through T3 Connect. save-queue v2 writes queue.json to t3-state with a compare-and-swap guard; run-epic v4 (YOLO / SAFE) plans with Neon, builds with Opus 5.5 on a Boat.dev VM, runs bookend QA and merges (YOLO) or hands the PR to the owner (SAFE); run-swarm v2 (SWARM) codes disjoint slices in parallel on 1–6 Boat VMs, lands them through the deterministic Refinery, runs wave QA and publishes with one compare-and-swap push to trunk; sync-upstream v1 merges green upstream commits into an open-source fork's lab. t3-relay wakes Claude and feeds t3-board; t3-kit-mcp serves the live skill and contracts](./docs/workflow-flowchart.svg)

1. You ask your repo's **Claude Project** to start an epic, a wave or a whole queue. Claude shows a 4-question Launch Card (Scope · Mode: **SWARM**, **YOLO** or **SAFE** · Workers & Budget on SWARM repos, or Builder on YOLO / SAFE · QA reviewer: Neon or Astra 6.3) and waits for an explicit **Launch**. Before a repo's first SWARM run, Claude confirms the trunk and deployment goal (`main` auto-deploys to prod, a staging trunk such as `swarm-trunk`, or an open-source fork's `lab`).
2. Claude writes the discriminated `queue.json` (`type: "epic" | "wave" | "upstream-sync"`) to the repo's unprotected `t3-state` branch through the T3 workflow **`save-queue`** v2, guarded by an `expectedQueueBlobSha` compare-and-swap (no PR, no CI, no deploy). It then starts the right workflow on your Mac through the T3 Connect connector (**Workflow runs** `list` / `read` / `start`). A shared `repo-trunk` lock serializes `run-epic`, `run-swarm` and `sync-upstream` on the same repo and trunk.
3. **YOLO / SAFE (PR path):** `run-epic` v4 plans the epic, has it reviewed, builds it on a disposable [boat.dev](https://boat.dev) VM (or a local worktree), opens a Draft PR, runs independent QA (max 3 rounds), files follow-up issues, waits for CI, and then either squash-merges pinned to the exact head SHA (**YOLO**, `who: parent`) or hands the PR to you (**SAFE**, `who: owner-only`). Claude never merges.
4. **SWARM (direct to trunk, zero PRs, `who: swarm`):** `run-swarm` v2 carries the original acceptance criteria through sequential stages. Independent workers run in parallel. Each stage builds on the verified candidate. QA requires evidence for every requested outcome before one trunk push. Failed behavior can trigger corrective stages within the shared budget. See the [v2 contract](./workflows/manifest.json). On open-source forks, `sync-upstream` v1 merges the newest green upstream commit into `lab` as one validated two-parent merge. See [docs/plans/swarm-mode-spec.md](./docs/plans/swarm-mode-spec.md).
5. `t3-relay` forwards the workflow's end event to the project's Claude scheduled routine, which wakes a fresh thread to chain the next epic, wave or sync, and to **`t3-board`**, the Mission Control PWA that shows every stage live (a 6-stage epic bar, a 5-stage wave bar and a **Partial land** badge).
6. **`t3-kit-mcp`** serves the latest Claude skill (`t3-claude-manager`), prompts and all four workflow contracts to Claude (and optionally to T3 agents), so released kit changes reach your projects with no re-uploads.

Default models come from the `multi-model` profile (Antigravity Neon planner & bookend review/QA, Claude Opus 5.5 reviewer and builder). Pick `claude-codex` or `claude-only` in `~/.config/t3-workflow/local.json` instead; see [workflows/manifest.json](./workflows/manifest.json).

## Install (for a first-time subscriber)

Read [START-HERE.md](./START-HERE.md) first (2 minutes: prerequisites, time estimate, which steps need your hands, and the 3-step order). Then clone this repo or open Claude Code or Codex on the always-on Mac where T3 Code runs and paste:

> Read `https://github.com/natedog23z/t3-boat-kit/blob/<RELEASE_TAG>/SETUP.md` and set this workflow up on my Mac. Stop and tell me in one clear line whenever a step needs me, and follow every LOOK-AWAY secret rule.

Replace `<RELEASE_TAG>` with the latest dated release tag in [CHANGELOG.md](./CHANGELOG.md) (for example `v2026.12.4`).

## Update

- **Claude skill and prompts:** automatic through `t3-kit-mcp` (`stable` follows release tags, `?channel=main` follows `main`).
- **Local workflows, skills and companion repos:** one command on the Mac:

  ```bash
  /opt/homebrew/bin/node ~/t3-workflow/repos/t3-boat-kit/scripts/sync.mjs --channel stable --all
  ```

  (or `--ref <40-char-sha> --all` to pin an exact commit). It moves the kit to the newest release tag, installs workflows and skills, and moves `t3boat`, `t3-relay` and `t3-board` to their `versions.json` pins (install + tests, rollback on failure, `t3-relay` restart; dirty checkouts are skipped). It refuses to run while a Boat sandbox or a T3 workflow run is active, and never overwrites your local config or Keychain secrets. The Chief of Staff's 07:00 check tells you when an update ships; [scripts/install-sync-agent.sh](./scripts/install-sync-agent.sh) optionally runs the sync daily at 05:00 when nothing is active. Or tell your coding agent: *"Follow `~/t3-workflow/repos/t3-boat-kit/UPDATE.md` to update my workflow kit to `<40-char-commit-sha>`."* See [UPDATE.md](./UPDATE.md).

**Optional host cleanup (#40).** Preview with `node scripts/prune-host.mjs --dry-run`. Remove `--dry-run` to delete eligible T3 worktrees and Refinery run directories at least 24 hours old. Add `--prune` to `scripts/install-sync-agent.sh` for daily idle cleanup. See [UPDATE.md](./UPDATE.md#optional-host-cleanup) for the safety checks and limits.

## Customization

- **Machine and account config** lives outside this repository in `~/.config/t3-workflow/local.json` (`0600`, including `modelProfile`), `~/t3boat-run/run-mcp.sh`, `~/.config/t3-relay/routes.json`, `~/t3-workflow/repos/t3-relay/.env` (`0600`) and the `t3-board` project's Vercel environment variables. Updates never overwrite these.
- **Secrets** live in the macOS login Keychain (`boatKeychainService` from `local.json`, and `t3-relay-<target>` per relay target) or in Vercel's encrypted environment variables. Never in git, chat or screenshots.
- **Per-project rules** belong in each project repository's own `AGENTS.md`. Project rules and local settings act strictly as a ceiling and can never loosen merge or spending rules.

### Target repo `AGENTS.md` merge rules

Each target repository declares its standing merge ceiling in `AGENTS.md` (read from `origin/<default>` by `run-epic` and by the Claude manager) with one `## Merge rules` section. `who: swarm` makes the repo **SWARM** (`run-swarm` and `sync-upstream` publish to trunk with no PRs; needs `deploy-on-merge: no` and a `verify` command); `who: parent` makes it **YOLO** (`run-epic` merges after green CI and QA); `who: owner-only` (or a missing section) makes it **SAFE** (you merge on GitHub). The template is the **Appendix** at the end of this README, shown without a code fence: paste it into `AGENTS.md` **without a code fence** (no ```` ``` ```` lines around it), once, with one value per key. A heading inside a code fence, a second heading, an unknown key or a key written twice makes the preflight script warn, and the strictest reading applies: a repeated key never lets a later, looser line win (`who: owner-only` followed by `who: swarm` stays `owner-only`).

If `## Merge rules` is missing or disagrees with a manager's ceiling, the stricter rule wins (missing section = `owner-only`), and nothing looser is ever pre-filled from a previous run. If `docs-only-qa-exemption` is omitted or `none`, `QA PASS` on the exact head SHA remains mandatory for all PRs, except a PR whose only changed file is the repo-root `queue.json` when `status-only-qa-exemption` is explicitly enabled. Both exemptions apply only to a PR that never had a QA verdict, and an unresolved `QA FAIL` on the current head always blocks.

## Recommended topology

- **One always-on Mac** (a Mac mini, or your primary Mac kept awake) runs T3 Code, `t3boat`, `t3-relay` and the workflows. Every Claude Project uses **one** T3 Connect connector pointed at that Mac. A second Mac (your laptop) reaches it through T3 web/desktop or `t3 environment link`, so closing the laptop never stops an overnight run. [SETUP.md](./SETUP.md) pillar 3 has the full 1-machine vs 2-machine guide.
- **One Claude Project per main repo** (the manager, holding that repo's single write lock in `queue.json` `manager`), plus one **Chief of Staff** project as the watch-only fallback and dead-man's switch.
- **One `t3-board` deployment** receives every project's events and groups them by channel.

## Single source of truth

This repository is canonical for `workflows/`, `claude/`, `skills/` and `grokbot/`. Do not edit the Claude skill, workflows or shared skills in place first: open a PR here, have the maintainer merge and tag a release, then let `t3-kit-mcp` (Claude) and `scripts/sync.mjs` (local T3) pick it up.

## Layout

- [START-HERE.md](./START-HERE.md) — First-time subscriber overview (prerequisites, 3-step order, `LOOK-AWAY` steps, pilot feedback checklist)
- [SETUP.md](./SETUP.md) — Agent-first setup runbook in 6 pillars with `LOOK-AWAY` secret rules and the 4-rung dry run
- [UPDATE.md](./UPDATE.md) — Update runbook: `t3-kit-mcp` auto-updates, `scripts/sync.mjs`, companion repo pins, expiry checks
- [versions.json](./versions.json) — Kit `release`, minimum tool versions (`node`, `t3`, `bun`) and pinned 40-char SHAs for `t3boat`, `t3-relay` and `t3-board`
- `workflows/` — Canonical T3 Code workflows, installed into `~/.t3/workflows/` by `scripts/sync.mjs` (T3 hot-reloads them):
  - [workflows/run-epic.ts](./workflows/run-epic.ts) — `run-epic` v4: one epic end to end (YOLO or SAFE), models from `local.json` profiles, the shared `repo-trunk` lock after preflight, Boat VM cleanup in `onEnd`
  - [workflows/run-swarm.ts](./workflows/run-swarm.ts) — `run-swarm` v2: one SWARM wave (parallel Boat workers → Refinery → full verify → wave QA → one compare-and-swap push to trunk), returns `landed` only after all outcomes pass
  - [workflows/sync-upstream.ts](./workflows/sync-upstream.ts) — `sync-upstream` v1: two-parent merge of a green upstream commit into a SWARM open-source fork's lab, then the mirror fast-forward
  - [workflows/save-queue.ts](./workflows/save-queue.ts) — `save-queue` v2: writes `queue.json` to the orphan `t3-state` branch through the GitHub API, with an `expectedQueueBlobSha` compare-and-swap guard (`stale-queue-blob` on a lost race)
  - [workflows/manifest.json](./workflows/manifest.json) — Workflow contracts: versions, input/output schemas, outcomes, model profiles
- `claude/` — Claude orchestrator (see [claude/README.md](./claude/README.md)):
  - [claude/project-instructions.md](./claude/project-instructions.md) — Slim `t3-kit-mcp` bootstrap, standalone instructions, Chief of Staff variant
  - [claude/routine-prompt.md](./claude/routine-prompt.md) — API-triggered scheduled task prompt and the Chief of Staff health check
  - [claude/skill/SKILL.md](./claude/skill/SKILL.md) — `t3-claude-manager` skill (served live by `t3-kit-mcp`)
- `mcp/` — [`t3-kit-mcp`](./mcp/README.md): hosted, read-only Streamable HTTP MCP server (5 `kit_*` tools, `kit://` resources, `stable`/`main` channels), deployable to Vercel
- `skills/` — Shared T3 agent skills (`SKILL.md`), symlinked into `~/.agents/skills`, `~/.claude/skills` and `~/.codex/skills` by `scripts/sync.mjs`:
  - [skills/boat-project-lead/SKILL.md](./skills/boat-project-lead/SKILL.md) — Mac-side T3 parent/project-lead playbook
  - [skills/cloud-epic-workflow/SKILL.md](./skills/cloud-epic-workflow/SKILL.md) — Cloud Boat epic orchestration
  - [skills/cloud-epic-quirks/SKILL.md](./skills/cloud-epic-quirks/SKILL.md) — Dated provider commands and known quirks
  - [skills/local-epic-workflow/SKILL.md](./skills/local-epic-workflow/SKILL.md) — Local worktree epic orchestration
  - [skills/mac-browser-computer-use/SKILL.md](./skills/mac-browser-computer-use/SKILL.md) — Background browser (`OpenCode browse`) and native macOS computer use (`cua-driver`) setup, routing rules and zero-focus-steal verification
- `scripts/` — Tools the workflow runs:
  - [scripts/sync.mjs](./scripts/sync.mjs) — Installs workflows and skills locally behind an active-work gate, reports companion-repo drift and, with `--all`, updates drifted companion repos with tests and rollback (`--dry-run`, `--if-idle`, `--channel`, `--ref`, `--all`, `--no-restart`, `--check-only`, `--json`; `node scripts/sync.mjs --help`)
  - [scripts/install-sync-agent.sh](./scripts/install-sync-agent.sh) — Optional macOS LaunchAgent: `sync.mjs --channel stable --all --if-idle` daily at 05:00 (`--channel`, `--hour`, `--minute`, `--label`, `--dry-run`, `--uninstall`)
  - [scripts/health-check.mjs](./scripts/health-check.mjs) — Read-only host, expiry, sync and idle Boat checks. Use `--gate` for T3 Code scheduled tasks and `--json` for triage.
  - [scripts/fixtures/health-check/run.mjs](./scripts/fixtures/health-check/run.mjs) — Offline health check and gate fixtures with temporary homes and simulated services.
  - [scripts/prune-host.mjs](./scripts/prune-host.mjs) — Standalone host cleanup, also available through `sync.mjs --prune`. Use `--dry-run --json` for a machine-readable preview.
  - [scripts/fixtures/prune/](./scripts/fixtures/prune/run.mjs) — Offline pruning tests with temporary Git worktrees and synthetic T3 state. CI runs `node scripts/fixtures/prune/run.mjs`.
  - [scripts/fixtures/sync/](./scripts/fixtures/sync/run.mjs) — Sync fixtures; CI runs them with `node scripts/fixtures/sync/run.mjs`
  - [scripts/preflight.mjs](./scripts/preflight.mjs) — Epic preflight (Node ≥ 23.6, no dependencies): blocks on an allowlist overlap with a running epic, a second migration in flight or an unavailable model; asks for a brief fix on a missing allowlist path or a branch that breaks `branchPattern`; warns on malformed `## Merge rules`, CI not required, or unavailable branch-protection data. Inputs and usage: [run brief section 1](./grokbot/run-brief-template.md) and `node scripts/preflight.mjs --help`.
  - [scripts/fixtures/preflight/](./scripts/fixtures/preflight/README.md) — One fixture per finding with its expected result; CI runs them with `node scripts/fixtures/preflight/run.mjs`
  - [scripts/refinery-land.mjs](./scripts/refinery-land.mjs) — SWARM's deterministic Refinery (`integrate`, `publish`, `bisect`, `verify-baseline`): policy and Base-Test Replay guards, candidate squash commits, exact-commit verify, compare-and-swap publish; one JSON verdict on stdout
  - [scripts/lib/allowlist.mjs](./scripts/lib/allowlist.mjs) — Shared pure path helpers (case-folded allowlist overlap, glob rejection, `## Merge rules` block extraction) used by the preflight script and the Refinery
  - [scripts/fixtures/refinery/run.mjs](./scripts/fixtures/refinery/run.mjs) — Offline Refinery fixtures; CI runs them with `node scripts/fixtures/refinery/run.mjs`
  - [scripts/fixtures/swarm/run.mjs](./scripts/fixtures/swarm/run.mjs) — Offline SWARM preflight-guard fixtures (t3boat error classification, Boat env branch check, `t3-swarm/` ref namespace and `git check-ref-format` guards on real bare repos, disk-stop message); CI runs them with `node scripts/fixtures/swarm/run.mjs`
- `docs/` — Plans and diagrams:
  - [docs/workflow-flowchart.svg](./docs/workflow-flowchart.svg) — Self-contained workflow flowchart (no scripts, external fonts or URLs) shown under How it works: both paths (`run-epic` for YOLO / SAFE, `run-swarm` and `sync-upstream` for SWARM), `save-queue` v2, Boat.dev, GitHub policy and state, `t3-relay`, `t3-board` and local sync
  - [docs/plans/swarm-mode-spec.md](./docs/plans/swarm-mode-spec.md) — SWARM mode specification: mode ladder, owner enrollment, Refinery, `run-swarm` / `sync-upstream` contracts, Claude outer layer
- `grokbot/` — **Legacy / optional** Grok Bot orchestrator (still maintained for existing users; sync with [GROKBOT_SYNC.md](./GROKBOT_SYNC.md)):
  - [grokbot/launch-presets.json](./grokbot/launch-presets.json) — Launch card presets, QA severity scale, browser safe-list, Boat VM ceilings
  - [grokbot/run-brief-template.md](./grokbot/run-brief-template.md) — Combined run brief and multi-epic queue template
  - [grokbot/relay-routine.md](./grokbot/relay-routine.md) — Webhook routine prompt (per-project manager bot or chief-of-staff fallback)
  - [grokbot/manager-bot.md](./grokbot/manager-bot.md) — Per-project manager bot template
  - [grokbot/update-check-routine.md](./grokbot/update-check-routine.md) — Weekly read-only update check routine

## Appendix: `AGENTS.md` merge rules template

Copy everything from the `## Merge rules` line below to the end of this file into the target repo's `AGENTS.md` exactly as it stands, without adding a code fence, then keep one value per key.

`who: swarm` (direct-to-trunk SWARM mode, see [docs/plans/swarm-mode-spec.md](./docs/plans/swarm-mode-spec.md)) also requires `deploy-on-merge: no` and a `- verify: <command>` line (the pinned full verify command), or preflight blocks. SWARM repos may add these optional keys, one `- key: value` line each, after the lines below: `affected-verify` (a faster affected-only check), `verify-location` (`boat` or `local`; under `local`, `verify`, `affected-verify` and any custom base-test command run on the Mac in a fresh detached worktree with no `node_modules/` and no `prepare:` step, so make them self-contained, for example `npm ci --prefer-offline --no-audit --silent && npm test`, and never symlink `node_modules/`), `prepare` (an owner-pinned prep command, such as a frozen-lockfile install, that the Boat verifier runs in the clean checkout before `verify`), and for open-source forks `upstream-repo`, `upstream-branch`, `mirror-branch`, `lab-dirs` and `qa-isolation`. Other repos leave all of them out.

## Merge rules
- who: owner-only | manager-bot | parent | swarm
- conditions: green required CI + QA PASS on exact 40-char head SHA, pinned squash merge
- deploy-on-merge: yes | no
- docs-only-qa-exemption: none | green CI only (at least one check) when every changed file is *.md or under docs/, excluding AGENTS.md, CLAUDE.md, and agent config/skills dirs (which always require QA PASS)
- status-only-qa-exemption: none | green CI only (at least one check) when the only changed file is the repo-root `queue.json`
