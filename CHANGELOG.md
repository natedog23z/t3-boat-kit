# Changelog

All notable changes to `t3-boat-kit` are recorded here using dated release tags (for example `v2026.12.1`).

## Unreleased

- **Relay phase check (K1):** [grokbot/relay-routine.md](./grokbot/relay-routine.md) rule 3 replaces the "Stall" bullet with a Phase check that compares each unfinished tagged epic's latest STATUS phase with live state and wakes `MISMATCH` once per (thread, phase, head SHA, kind), then `PERSISTING` once at 20+ minutes; an armed PR watch no longer excuses a stall. [grokbot/manager-bot.md](./grokbot/manager-bot.md) nudges the parent on `MISMATCH` and wakes the owner on `PERSISTING`; `blocked` STATUS lines carry `retry-at <time>` when the blocker clears by itself. Scenarios: [docs/plans/k1-phase-check-scenarios.md](./docs/plans/k1-phase-check-scenarios.md).
- **`relay.tick` wiring (K2):** [grokbot/relay-routine.md](./grokbot/relay-routine.md) runs the Phase check on two triggers, in-scope events and t3-relay's `relay.tick` heartbeat, which re-checks every unfinished tagged epic in scope (settled and dead parents included) and wakes only on `MISMATCH` / `PERSISTING`; a parent with no STATUS line keeps one `no-status` key. Parents in the three workflow skills never loop but may do one timed recheck during `ci` or `blocked`, post a STATUS line before long or destructive cleanup, and post `blocked: quota` on a model quota error. `versions.json` pins t3-relay to `03ebd4681421526e6b21c5e2c3fb4e74246e9639` (`unreleased`). Tick scenarios appended to [docs/plans/k1-phase-check-scenarios.md](./docs/plans/k1-phase-check-scenarios.md).

## 2026.12.4 (2026-12-08)

Restored remaining generic QA/handoff lines and added optional repo-defined docs-only QA exemption:

- **Skills (`cloud-epic-workflow`, `local-epic-workflow`, `boat-project-lead`):** Restored direct-access guidance for seeded QA states when a full scripted run would consume the time box (`cloud-epic-workflow` and `local-epic-workflow`), post-verdict evidence-commit scoping (`cloud-epic-workflow`), keeping watch until a ready-to-merge PR lands (`local-epic-workflow`), and logging surprises (what happened, cause if known, workaround) inside the single retro/friction log (`cloud-epic-workflow` and `local-epic-workflow`).
- **Optional `docs-only-qa-exemption` (`AGENTS.md` `## Merge rules`, relay & skills):** Added optional `docs-only-qa-exemption` field to the `## Merge rules` template ([grokbot/run-brief-template.md](./grokbot/run-brief-template.md), [grokbot/manager-bot.md](./grokbot/manager-bot.md), [grokbot/launch-presets.json](./grokbot/launch-presets.json), [README.md](./README.md)), updated [grokbot/relay-routine.md](./grokbot/relay-routine.md) and skills to honor it only when explicitly declared in the target repo's `AGENTS.md` (never exempting `AGENTS.md`, `CLAUDE.md`, or agent config/skills dirs, keeping zero-CI PRs on `"NO CI, owner decides"`, and failing closed to mandatory `QA PASS` when omitted or stricter in manager instructions).
- **Release pin:** Stamped `versions.json` to `2026.12.4` (keeping `t3boat` `v0.1.0-nate.1` / `483b470c` and `t3-relay` `v0.1.0` / `05697bb4`).

## 2026.12.3 (2026-12-08)

Restored generic preflight, planning, and visual-QA criteria and tightened relay routine guards:

- **Skills (`cloud-epic-workflow`, `local-epic-workflow`):** Restored active git-host account and deploy target/plan-tier preflight check (`cloud-epic-workflow`), measurable reference/invariant acceptance criteria guidance (both skills), and full visual-QA checklist scoring (≥ 8/10, zero major gaps, plus device/performance checks when the builder could not run them) integrated with the browser safe-list and final-pass rules.
- **Relay routine (`grokbot/relay-routine.md`):** Added three merge-rule-neutral guards: (a) never send `READY TO MERGE` unless `QA PASS` is recorded on the exact current head SHA, (b) wake with `"NO CI, owner decides"` when a PR has zero CI checks instead of treating it as green, and (c) keep watching follow-up and docs PRs opened by an epic after the main epic PR merges.
- **Release pin:** Stamped `versions.json` to `2026.12.3` (keeping `t3boat` `v0.1.0-nate.1` / `483b470c` and `t3-relay` `v0.1.0` / `05697bb4`).

## 2026.12.2 (2026-12-08)

Overnight multi-epic workflow defaults, launch presets, and Dec 8 retro backport:

- **Shared skills backport (`skills/`):** Backported Dec 8 retro workflow rules and quirks into `cloud-epic-workflow`, `cloud-epic-quirks`, `boat-project-lead`, and `local-epic-workflow` — split preflight, single-pass plan review, mechanical disjoint allowlist checks (`comm -12`), default one-PR-per-epic draft PR with per-slice parallel branches, booting Boat VMs on current `origin/<default>` with builder base-SHA assert and `env -u GITHUB_TOKEN` quirk, generic AI-proxy wording, fresh QA `delegate_task` per round with Prior Findings Checklist, default severity scale & 3-round cap, browser safe-list + local dev server lifecycle + mandatory whole-epic final browser pass, negative probes for new rules/tests, `gh pr ready` gate, manager-owned multi-epic queue launching one fresh parent per epic, and removal of the non-existent T3 auto-settle check.
- **Launch flow, presets & run brief (`grokbot/`):** Added [grokbot/launch-presets.json](./grokbot/launch-presets.json) (`overnight-cloud`, `local`, `high-stakes-manual` presets with Boat VM concurrency & overnight ceilings) and [grokbot/run-brief-template.md](./grokbot/run-brief-template.md) (verbatim Launch authorization, policy ceilings, epic queue table, retro stub, and parseable target-repo `AGENTS.md` `## Merge rules` contract). Updated [grokbot/manager-bot.md](./grokbot/manager-bot.md) with split preflight, compact 4-question launch card (+ Edit details), strict `AGENTS.md` merge-ceiling resolution, overnight multi-epic queue loop, and morning summary.
- **Sync, docs & CI:** Updated [GROKBOT_SYNC.md](./GROKBOT_SYNC.md) to sync `launch-presets.json` and `run-brief-template.md`, documented the `AGENTS.md` `## Merge rules` contract in [README.md](./README.md), added schema validation for `grokbot/launch-presets.json` in `.github/workflows/ci.yml`, and stamped `versions.json` to `2026.12.2` (keeping `t3boat` `v0.1.0-nate.1` / `483b470c` and `t3-relay` `v0.1.0` / `05697bb4`).

## 2026.12.1 (2026-12-07)

First public release of the **Grok Bot → T3 Code → Boat** workflow kit:

- **First-time onboarding & runbooks:** Added [START-HERE.md](./START-HERE.md) (prerequisites, 3-step order, time estimate, human-only steps, and pilot feedback checklist), [SETUP.md](./SETUP.md) (agent-first setup with strict `LOOK-AWAY` secret rules, T3-central `t3boat` MCP registration, reversed Grok Bot sidebar webhook-key flow, and T3 Connect OAuth scope disclosure), [UPDATE.md](./UPDATE.md) (all-projects active-work gate, clean-tree check, diff preview, SHA-pinned runtime updates, service restarts, and 3-date expiry checks), and [GROKBOT_SYNC.md](./GROKBOT_SYNC.md) (SHA-pinned diff sync comparing parsed YAML frontmatter + body and editing webhook routines in place without rotating keys).
- **Shared Agent Skills (`skills/`):** Added generalized `boat-project-lead`, `cloud-epic-workflow`, `cloud-epic-quirks`, and `local-epic-workflow` skills enforcing merge ceilings, the bot-in-the-middle merge-quote rule, `STATUS [<tag>] <phase>: <detail>` milestones, and repo-canonical PR-only updates.
- **Grok Bot routines & topology (`grokbot/`):** Added dual-mode `grokbot/relay-routine.md` (works as both a per-project manager bot and a chief-of-staff fallback), `grokbot/manager-bot.md` template, and read-only weekly `grokbot/update-check-routine.md`.
- **Pinned runtime SHAs (`versions.json`):** Pinned `natedog23z/t3boat` to `v0.1.0-nate.1` (`483b470c39c8ef0ed517eabdbe9d65b481f4f35c`, RE2-safe schema & explicit `T3BOAT_ALLOWED_OWNERS`) and `natedog23z/t3-relay` to `v0.1.0` (`05697bb42e9042b12043b51f88519431c4130a5d`, parameterized LaunchAgent with double-install guard and auto-initialized `routes.json`).
- **Repository hygiene & CI:** Added `gitleaks` secret scanning, personal-info/path/email/UUID validator, `versions.json` schema check, and `SKILL.md` frontmatter parity check in `.github/workflows/ci.yml`.
