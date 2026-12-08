# Changelog

All notable changes to `t3-boat-kit` are recorded here using dated release tags (for example `v2026.12.1`).

## 2026.12.1 (2026-12-07)

First public release of the **Grok Bot → T3 Code → Boat** workflow kit:

- **First-time onboarding & runbooks:** Added [START-HERE.md](./START-HERE.md) (prerequisites, 3-step order, time estimate, human-only steps, and pilot feedback checklist), [SETUP.md](./SETUP.md) (agent-first setup with strict `LOOK-AWAY` secret rules, T3-central `t3boat` MCP registration, reversed Grok Bot sidebar webhook-key flow, and T3 Connect OAuth scope disclosure), [UPDATE.md](./UPDATE.md) (all-projects active-work gate, clean-tree check, diff preview, SHA-pinned runtime updates, service restarts, and 3-date expiry checks), and [GROKBOT_SYNC.md](./GROKBOT_SYNC.md) (SHA-pinned diff sync comparing parsed YAML frontmatter + body and editing webhook routines in place without rotating keys).
- **Shared Agent Skills (`skills/`):** Added generalized `boat-project-lead`, `cloud-epic-workflow`, `cloud-epic-quirks`, and `local-epic-workflow` skills enforcing merge ceilings, the bot-in-the-middle merge-quote rule, `STATUS [<tag>] <phase>: <detail>` milestones, and repo-canonical PR-only updates.
- **Grok Bot routines & topology (`grokbot/`):** Added dual-mode `grokbot/relay-routine.md` (works as both a per-project manager bot and a chief-of-staff fallback), `grokbot/manager-bot.md` template, and read-only weekly `grokbot/update-check-routine.md`.
- **Pinned runtime SHAs (`versions.json`):** Pinned `natedog23z/t3boat` to `v0.1.0-nate.1` (`483b470c39c8ef0ed517eabdbe9d65b481f4f35c`, RE2-safe schema & explicit `T3BOAT_ALLOWED_OWNERS`) and `natedog23z/t3-relay` to `v0.1.0` (`05697bb42e9042b12043b51f88519431c4130a5d`, parameterized LaunchAgent with double-install guard and auto-initialized `routes.json`).
- **Repository hygiene & CI:** Added `gitleaks` secret scanning, personal-info/path/email/UUID validator, `versions.json` schema check, and `SKILL.md` frontmatter parity check in `.github/workflows/ci.yml`.
