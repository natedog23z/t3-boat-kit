# t3-boat-kit

Single source of truth for the **Claude Projects → T3 Code Workflows → Boat.dev** coding workflow, watched from **Vercel Board (`t3-board`)** and kept current by **`t3-kit-mcp`**. The kit holds the canonical T3 workflows (including `run-epic`, `run-swarm`, `sync-upstream`, `save-queue` and the opt-in `run-mission`), the Claude manager templates and skill, the shared T3 agent skills, setup and update runbooks, and SHA-pinned versions of [`t3boat`](https://github.com/natedog23z/t3boat), [`t3-relay`](https://github.com/natedog23z/t3-relay) and [`t3-board`](https://github.com/natedog23z/t3-board).

## Mission mode (experimental)

[Mission v1](./MISSION-SETUP.md) lets you brainstorm in Claude Projects and hand one approved brief to T3. Astra 6.3 Persistent chooses each SWARM wave, Neon High plans, and Opus 5.5 High codes both initial changes and repairs. Fresh Astra High reviewers check each wave and the complete product. The first blocked wave ends the mission. Earlier verified pushes stay on the default branch.

Mission requires an enrolled, trusted T3 host and a SWARM repository. It has its own T3 state and leaves the Claude-led Director flow and standalone model defaults intact. Start with a supervised pilot on a non-deploying default branch.

## How the queue works

![Claude launches T3 workflows on the Mac. save-queue v2 updates queue.json on t3-state by compare-and-swap. run-epic v6 builds on Boat or locally, then runs QA and checks CI before a pinned squash merge (YOLO) or owner handoff (SAFE). run-swarm v4 verifies each stage of parallel Boat work (or a single Persistent Astra worker), then requires QA evidence for every frozen criterion before one push to trunk. sync-upstream v1 validates a two-parent merge into lab. Relay wakes Claude and updates Board. The kit MCP serves the skill, prompts and contracts.](./docs/workflow-flowchart.svg)

1. You ask your repo's **Claude Project** to start an epic, a wave or a whole queue. Claude proposes a pre-filled Launch Card with scope, mode, SWARM trunk and budget or epic builder, and QA reviewer. Edit any field within repo policy or reply **Launch** to approve. Before a repo's first SWARM run, Claude confirms the trunk and deployment goal (`main` auto-deploys to prod, a staging trunk such as `swarm-trunk`, or an open-source fork's `lab`).
2. Claude writes the discriminated `queue.json` (`type: "epic" | "wave" | "upstream-sync"`) to the repo's unprotected `t3-state` branch through the T3 workflow **`save-queue`** v2, guarded by an `expectedQueueBlobSha` compare-and-swap (no PR, no CI, no deploy). It then starts the right workflow on your Mac through the T3 Connect connector (**Workflow runs** `list` / `read` / `start`). A shared `repo-trunk` lock serializes `run-epic`, `run-swarm` and `sync-upstream` on the same repo and trunk.
3. **YOLO / SAFE (PR path):** `run-epic` v6 revises the plan only if review finds issues. It builds the epic on a disposable [boat.dev](https://boat.dev) VM (or a local worktree), opens a Draft PR, runs independent QA (max 3 rounds), files follow-up issues, waits for CI, and then either squash-merges pinned to the exact head SHA (**YOLO**, `who: parent`) or hands the PR to you (**SAFE**, `who: owner-only`). Claude never merges.
4. **SWARM (direct to trunk, zero PRs, `who: swarm`):** `run-swarm` v4 carries the original acceptance criteria through sequential stages. Independent workers run in parallel (or a single Persistent Astra worker via `workerPreset: "persistent"`). Each stage runs full verification on its candidate. A failed full verification stops the wave and preserves the candidate for inspection. QA requires evidence for every requested outcome before one trunk push and returns a non-blocking `playtest` debrief for opt-in Director campaigns. Failed behavior can trigger corrective stages within the shared budget. See the [v4 contract](./workflows/manifest.json). On open-source forks, `sync-upstream` v1 merges the newest green upstream commit into `lab` as one validated two-parent merge.
5. With `filter: "workflow"`, `t3-relay` wakes the project’s Claude routine on workflow transitions and PR events. A fresh thread checks live state before starting the next item. Relay also sends enriched workflow events to **`t3-board`**, which shows six stages for epics and five for waves.
6. **`t3-kit-mcp`** serves the latest Claude skill (`t3-claude-manager`), prompts and versioned workflow contracts to Claude (and optionally to T3 agents), so released kit changes reach your projects with no re-uploads.

Default models come from the `multi-model` profile (Antigravity Neon for planning and epic QA, Claude Opus 5.5 for plan review and epic builds). Wave QA defaults to Neon for UI and Astra 6.3 for systems and forks. The Launch Card lets you choose either reviewer. Pick `claude-codex` or `claude-only` in `~/.config/t3-workflow/local.json` instead; see [workflows/manifest.json](./workflows/manifest.json).

## Install (for a first-time subscriber)

Read [START-HERE.md](./START-HERE.md) first (2 minutes: prerequisites, time estimate, which steps need your hands, and the 3-step order). Then clone this repo or open Claude Code or Codex on the always-on Mac where T3 Code runs and paste:

> Read `https://github.com/natedog23z/t3-boat-kit/blob/<RELEASE_TAG>/SETUP.md` and set this workflow up on my Mac. Stop and tell me in one clear line whenever a step needs me, and follow every LOOK-AWAY secret rule.

Replace `<RELEASE_TAG>` with the latest dated release tag in [CHANGELOG.md](./CHANGELOG.md) (for example `v2026.12.9`).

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

Each target repository declares its merge policy in one `## Merge rules` section in `AGENTS.md` on the default branch. Copy the [appendix](#appendix-agentsmd-merge-rules-template) without a code fence and choose one value per key.

- `who: owner-only` selects **SAFE**. You merge on GitHub.
- `who: parent` allows **YOLO**. `run-epic` can merge after CI and QA.
- `who: swarm` allows **SWARM**. `run-swarm`, Mission waves and `sync-upstream` publish directly to trunk and require `deploy-on-merge: no` and a pinned `verify` command.

A missing or malformed section defaults to `owner-only`. This includes fenced or duplicate headings, unknown keys and repeated keys. The manager may tighten the repo's policy for a run and can never loosen it.

## Recommended topology

- **One always-on Mac** (a Mac mini, or your primary Mac kept awake) runs T3 Code, `t3boat`, `t3-relay` and the workflows. Every Claude Project uses **one** T3 Connect connector pointed at that Mac. A second Mac (your laptop) reaches it through T3 web/desktop or `t3 environment link`, so closing the laptop never stops an overnight run. [SETUP.md](./SETUP.md) pillar 3 has the full 1-machine vs 2-machine guide.
- **One Claude Project per main repo** (the manager, holding that repo's single write lock in `queue.json` `manager`), plus one **Chief of Staff** project as the watch-only fallback and dead-man's switch.
- **One `t3-board` deployment** receives every project's events and groups them by channel.

## Single source of truth

This repository is canonical for `workflows/`, `claude/`, `skills/` and `mcp/`. Do not edit the Claude skill, workflows or shared skills in place first: open a PR here, have the maintainer merge and tag a release, then let `t3-kit-mcp` (Claude) and `scripts/sync.mjs` (local T3) pick it up.

## Layout

- [workflows/](./workflows/) — T3 workflows and their [versioned contracts](./workflows/manifest.json).
- [claude/](./claude/README.md) — Project setup, routine templates and the [manager rulebook](./claude/skill/SKILL.md).
- [MISSION-SETUP.md](./MISSION-SETUP.md) — Enroll a trusted host, launch a Mission, steer a run and verify cleanup.
- [DIRECTOR-SETUP.md](./DIRECTOR-SETUP.md) — Agent-runnable runbook for enrolling a repo in Director Mode + Persistent SWARM (`run-swarm` v4, `skill-rev: 16`).
- [mcp/](./mcp/README.md) — Read-only kit server for Claude and T3 agents.
- [skills/](./skills/) — Shared T3 skills, including [Mac browser and computer use](./skills/mac-browser-computer-use/SKILL.md).
- [scripts/](./scripts/) — [Sync](./scripts/sync.mjs), [health checks](./scripts/health-check.mjs), [host cleanup](./scripts/prune-host.mjs), [Refinery](./scripts/refinery-land.mjs) and [offline fixtures](./scripts/fixtures/).
- [docs/](./docs/) — [Workflow diagram](./docs/workflow-flowchart.svg).
- [versions.json](./versions.json) — Release, minimum tool versions and companion pins. Run `node scripts/check-hygiene.mjs` before submitting a PR.

## Appendix: `AGENTS.md` merge rules template

Copy everything from the `## Merge rules` line below to the end of this file into the target repo's `AGENTS.md` exactly as it stands, without adding a code fence, then keep one value per key.

`who: swarm` (direct-to-trunk SWARM mode, see the [workflow contracts](./workflows/manifest.json)) also requires `deploy-on-merge: no` and a `- verify: <command>` line (the pinned full verify command), or preflight blocks. SWARM repos may add these optional keys, one `- key: value` line each, after the lines below: `affected-verify` (a faster affected-only check), `verify-location` (`boat` or `local`; under `local`, `verify`, `affected-verify` and any custom base-test command run on the Mac in a fresh detached worktree with no `node_modules/` and no `prepare:` step, so make them self-contained, for example `npm ci --prefer-offline --no-audit --silent && npm test`, and never symlink `node_modules/`), `prepare` (an owner-pinned prep command, such as a frozen-lockfile install, that the Boat verifier runs in the clean checkout before `verify`), and for open-source forks `upstream-repo`, `upstream-branch`, `mirror-branch`, `lab-dirs` and `qa-isolation`. Other repos leave all of them out.

## Merge rules
- who: owner-only | parent | swarm
- conditions: green required CI + QA PASS on exact 40-char head SHA, pinned squash merge
- deploy-on-merge: yes | no

The [thread-native Mission pilot](THREAD-MISSION.md) is an optional supervised Game Lab path with an Astra parent, Opus coding and independent QA. Existing workflows remain available.
