# t3-boat-kit

Single source of truth for the **Grok Bot → T3 Code → Boat** coding workflow: shared agent skills, the Grok Bot relay webhook routine prompt, setup and update runbooks, and SHA-pinned versions of [`t3boat`](https://github.com/natedog23z/t3boat) and [`t3-relay`](https://github.com/natedog23z/t3-relay).

## How it works

1. You ask your Grok Bot (or start a thread in T3 Code directly) to build a feature.
2. A **project-lead** thread in T3 Code on your Mac plans the work into small slices, boots a disposable cloud VM on [boat.dev](https://boat.dev) via `t3boat`, and delegates coding to a **builder** there.
3. Once CI is green, a **fresh QA thread** on your Mac tests the exact PR commit.
4. `t3-relay` forwards important T3 milestones to your Grok Bot's webhook routine, which filters out routine noise and only pings you when something needs your attention.

## Install (for a first-time subscriber)

Read [START-HERE.md](./START-HERE.md) first (2 minutes — prerequisites, time estimate, which steps need your hands, and the exact 3-step order), then open Codex (with browser/computer-use enabled) or Claude Code on the Mac where T3 Code runs and paste:

> Read `https://github.com/natedog23z/t3-boat-kit/blob/<RELEASE_TAG>/SETUP.md` and set this workflow up on my Mac. Stop and tell me in one clear line whenever a step needs me, and follow every LOOK-AWAY secret rule.

Replace `<RELEASE_TAG>` with the latest dated release tag in [CHANGELOG.md](./CHANGELOG.md) (for example `v2026.12.4`).

## Update

Tell your coding agent:

> Follow `~/t3-workflow/repos/t3-boat-kit/UPDATE.md` to update my workflow kit to `<40-char-commit-sha>`.

Updates refuse to run while any Boat sandbox or active T3 epic thread is running, show the diff of all skill and routine changes before applying, and never overwrite your local config or Keychain secrets.

## Customization

- **Machine and account config** lives outside this repository in `~/.config/t3-workflow/local.json` (`0600`), `~/t3boat-run/run-mcp.sh`, `~/.config/t3-relay/routes.json`, and `~/t3-workflow/repos/t3-relay/.env` (`0600`). Updates never overwrite these files.
- **Secrets** live in macOS Login Keychain (`boatKeychainService` from `local.json`, and `t3-relay-<target>` per webhook target) — never in git, chat, or screenshots.
- **Per-project rules** belong in each project repository's own `AGENTS.md`. Project rules and local settings act strictly as a ceiling and can never loosen merge or spending rules.

### Target repo `AGENTS.md` merge rules

Each target repository can declare its standing merge ceiling in `AGENTS.md` (read from `origin/<default>` at preflight by the manager bot) with one `## Merge rules` section. The template is the **Appendix** at the end of this README, shown without a code fence: paste it into `AGENTS.md` **without a code fence** (no ```` ``` ```` lines around it), once, with one value per key. A heading inside a code fence, a second heading or an unknown key makes the parent's preflight script warn, and the strictest reading applies.

If `## Merge rules` is missing or disagrees with the manager bot's ceiling, the manager bot defaults to the stricter rule (missing section = `owner-only`), notes it on the launch card, and never pre-fills anything looser from a previous run. If `docs-only-qa-exemption` is omitted or `none`, `QA PASS` on the exact head SHA remains mandatory for all PRs, except a PR whose only changed file is the repo-root `queue.json` when `status-only-qa-exemption` is explicitly enabled. Both exemptions apply only to a PR that never had a QA verdict, and an unresolved `QA FAIL` on the current head always blocks.

## Recommended topology

Start with one **chief-of-staff** Grok Bot catching all T3 Code events via `t3-relay`'s `default` route. As you add active repositories, give each main project its own **per-project manager bot** (`grokbot/manager-bot.md`) with its own webhook routine (`grokbot/relay-routine.md`) and Keychain secret, while the chief-of-staff bot stays the fallback for unmatched projects and scratch threads.

## Single source of truth

This repository is canonical for **both** `skills/` and `grokbot/`. Do not edit shared skills or Grok Bot routine prompts directly inside Grok Bot first—open a PR here, have the maintainer merge and tag a release, then sync bots from the pinned 40-char commit SHA via [GROKBOT_SYNC.md](./GROKBOT_SYNC.md).

## Layout

- [START-HERE.md](./START-HERE.md) — First-time subscriber overview (prerequisites, 3-step order, human-only steps, pilot feedback checklist)
- [SETUP.md](./SETUP.md) — Agent-first setup runbook with `LOOK-AWAY` secret rules
- [UPDATE.md](./UPDATE.md) — Safe update runbook with active-work gate, diff review, and expiry checks
- [GROKBOT_SYNC.md](./GROKBOT_SYNC.md) — SHA-pinned Grok Bot sync for skills and routines across every bot
- [versions.json](./versions.json) — Pinned 40-char commit SHAs for `t3boat` and `t3-relay` plus minimum tool versions
- `skills/` — Shared Agent Skills (`SKILL.md`):
  - [skills/boat-project-lead/SKILL.md](./skills/boat-project-lead/SKILL.md) — Mac-side T3 parent/project-lead playbook
  - [skills/cloud-epic-workflow/SKILL.md](./skills/cloud-epic-workflow/SKILL.md) — Grok-side cloud Boat epic orchestration
  - [skills/cloud-epic-quirks/SKILL.md](./skills/cloud-epic-quirks/SKILL.md) — Dated provider commands and known quirks
  - [skills/local-epic-workflow/SKILL.md](./skills/local-epic-workflow/SKILL.md) — Grok-side local worktree epic orchestration
- `grokbot/` — Grok Bot routine prompts, launch presets, and templates:
  - [grokbot/launch-presets.json](./grokbot/launch-presets.json) — Launch card presets (`overnight-cloud`, `local`, `high-stakes-manual`), QA severity scale, browser safe-list, and Boat VM ceilings
  - [grokbot/run-brief-template.md](./grokbot/run-brief-template.md) — Combined run brief (verbatim Launch authorization, policy ceilings, `AGENTS.md` `## Merge rules` contract) and multi-epic queue template
  - [grokbot/relay-routine.md](./grokbot/relay-routine.md) — Generic webhook routine prompt (works as a per-project manager bot or chief-of-staff fallback)
  - [grokbot/manager-bot.md](./grokbot/manager-bot.md) — Per-project manager bot template (split preflight, 4-question launch card, overnight multi-epic queue, morning summary)
  - [grokbot/update-check-routine.md](./grokbot/update-check-routine.md) — Weekly read-only update check routine
- `scripts/` — Tools the workflow runs:
  - [scripts/preflight.mjs](./scripts/preflight.mjs) — Epic preflight each parent runs as its first action (Node ≥ 23.6, no dependencies): blocks on an allowlist overlap with a running epic, a second migration in flight or an unavailable model; asks for a brief fix on a missing allowlist path or a branch that breaks `branchPattern`; warns on malformed `## Merge rules`, CI not required, or unavailable branch-protection data. Inputs and usage: [run brief section 1](./grokbot/run-brief-template.md) and `node scripts/preflight.mjs --help`.
  - [scripts/fixtures/preflight/](./scripts/fixtures/preflight/README.md) — One fixture per finding with its expected result; CI runs them with `node scripts/fixtures/preflight/run.mjs`

## Appendix: `AGENTS.md` merge rules template

Copy everything from the `## Merge rules` line below to the end of this file into the target repo's `AGENTS.md` exactly as it stands, without adding a code fence, then keep one value per key.

## Merge rules
- who: owner-only | manager-bot | parent
- conditions: green required CI + QA PASS on exact 40-char head SHA, pinned squash merge
- deploy-on-merge: yes | no
- docs-only-qa-exemption: none | green CI only (at least one check) when every changed file is *.md or under docs/, excluding AGENTS.md, CLAUDE.md, and agent config/skills dirs (which always require QA PASS)
- status-only-qa-exemption: none | green CI only (at least one check) when the only changed file is the repo-root `queue.json`
