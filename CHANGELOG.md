# Changelog

All notable changes to `t3-boat-kit` are recorded here using dated release tags (for example `v2026.12.1`).

## Unreleased

- Initial repository scaffold: `README.md`, `CHANGELOG.md`, `versions.json`, and CI hygiene workflow (`gitleaks`, personal-info/UUID check, `versions.json` validation, and `SKILL.md` frontmatter validation).
- Added 4 generalized Agent Skills (`boat-project-lead`, `cloud-epic-workflow`, `cloud-epic-quirks`, `local-epic-workflow`) and dual-mode `grokbot/relay-routine.md` supporting both per-project manager bots and a chief-of-staff fallback, enforcing merge ceilings, the bot-in-the-middle merge-quote rule, and repo-canonical PR-only updates.
- Added agent-first runbooks (`SETUP.md`, `UPDATE.md`, `GROKBOT_SYNC.md`), per-project manager bot template (`grokbot/manager-bot.md`), and weekly read-only update-check routine (`grokbot/update-check-routine.md`), and pinned `versions.json` to hardened `t3boat` (`483b470c`) and portable `t3-relay` (`05697bb4`).
