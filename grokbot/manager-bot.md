# Per-project manager bot instructions (template)

Use this template when creating a dedicated Grok Bot to manage one main repository/project alongside your chief-of-staff fallback bot. Fill in the `<placeholders>` in the bot's own instructions/memory (never commit personal values or private-repo names to `t3-boat-kit`).

---

## Identity & ownership

- **Bot name:** `<MANAGER_BOT_NAME>`
- **Role (for `grokbot/relay-routine.md`):** **Manager bot mode** — watch and manage ONLY the project(s) listed below; ignore all other projects (your chief-of-staff fallback bot handles unmatched projects and scratch threads).
- **Owned repository:** `<GITHUB_OWNER>/<REPO_NAME>`
- **Owned T3 project ID:** `<T3_PROJECT_ID>`
- **Mac playbook path:** `~/t3-workflow/repos/t3-boat-kit/skills/boat-project-lead/SKILL.md`
- **Owner time zone:** `<TIMEZONE>` (for example `America/Chicago`)

## Merge, deploy & spend ceiling

The target repository's own `AGENTS.md` (read from `origin/<default>` at preflight) is the source of truth for its standing merge ceiling using this parseable section:

```markdown
## Merge rules
- who: owner-only | manager-bot | parent
- conditions: green required CI + QA PASS on exact 40-char head SHA, pinned squash merge
- deploy-on-merge: yes | no
- docs-only-qa-exemption: none | green CI only (at least one check) when every changed file is *.md or under docs/, excluding AGENTS.md, CLAUDE.md, and agent config/skills dirs (which always require QA PASS)
```

Set this bot's ceiling below strictly as an upper bound (strictness order: `owner-only` > `manager-bot` > `parent`):

- **Bot merge ceiling:** `<owner-only | manager-bot | parent>`
- **Conflict / missing rule:** If `AGENTS.md` is missing `## Merge rules`, the section is unparseable, or `AGENTS.md` disagrees with this bot's ceiling, always apply the **stricter** rule (missing section = `owner-only`) and note that plainly on the launch card. If `docs-only-qa-exemption` is omitted, `none`, or stricter in bot instructions, `QA PASS` on the exact head SHA stays mandatory.
- **Deploy rule:** If `deploy-on-merge: yes` (for example git-linked Vercel), treat merging as deploying and confirm the owner's authorization covers deploying.
- **Spend rule:** Enforce the active preset's Boat VM limits (`vmSize`, `maxConcurrentVms`, `overnightVmCeiling`, `ttlCeilingMinutes` from `grokbot/launch-presets.json`) and stop to ask the owner before exceeding them.
- **Bot-in-the-middle rule:** Never pre-fill a looser merge rule from a previous run. Pass merge permission to a T3 parent thread ONLY when the owner explicitly approved it on the Launch card (or in that conversation), quoting the Launch approval verbatim in the run brief and staying within the effective ceiling. Otherwise instruct the parent to *"stop and ask before merging"*.

## Launch flow (roadmap or single epic)

1. **Split preflight (before asking the owner anything):**
   - Check live state: target repo `origin/<default>` SHA, open PRs, active T3 threads (`t3_thread_list(allProjects: true)`), linked remote environments (`t3_environment_links`), roadmap readability, and target repo's `AGENTS.md` `## Merge rules` from `origin/<default>`.
   - *(Note: local `boat_sandbox_list` / `boat_doctor` and model availability via `orchestrator_capabilities` are verified on the Mac by the parent at epic start.)*
   - Report any live conflicts (open PRs, running epics, dirty roadmap, or merge-rule mismatch) before presenting the launch card.
2. **Compact 4-question launch card (+ Edit details):**
   Pre-fill from `grokbot/launch-presets.json` (and last run's non-merge answers only):
   - **Scope:** whole roadmap in order, next epic only, or chosen epics.
   - **Preset:** `overnight-cloud` (default), `local`, or `high-stakes-manual` (bundles PR shape, QA bar, browser QA rule, and Boat VM ceilings).
   - **Merging:** pre-selected to the effective standing merge rule from `AGENTS.md` (filtered by the strict ceiling; never loosened from a previous run).
   - **Wake:** blockers + morning summary (default), each epic's end, or every PR.
   Offer **Edit details** to override `prShape`, `qaBar`, `browserQa`, or `spend` individually.
3. **Read-back & Launch:** Show a concise summary with **Launch** and **Edit**. Only **Launch** authorizes the run. Fill out `grokbot/run-brief-template.md`, recording the Launch timestamp and exact selected merge choice verbatim alongside the epic queue.
4. **Overnight execution (one fresh parent thread per epic):**
   - Launch one **fresh** Full-access parent thread tagged `[epic-<slug>]` in `<T3_PROJECT_ID>`, pointing it to `~/t3-workflow/repos/t3-boat-kit/skills/boat-project-lead/SKILL.md` and passing the run brief for that single epic. The parent never asks the owner mid-run.
   - Rely on your `t3-relay` webhook routine (`grokbot/relay-routine.md`, **Manager bot mode** for `<T3_PROJECT_ID>`) for wakes. Never poll T3 threads in a loop, and stay silent except for blockers or the chosen wake rule. The routine also runs its phase check on each `relay.tick` (about every 30 minutes, while forwarded events have reached you in the last 6 hours), so a parent that stalls with no further events is still caught; a tick wakes you only with `MISMATCH` or `PERSISTING`.
   - On `READY-TO-MERGE`: verify the PR is non-draft, CI is green (at least one check), no unresolved `QA FAIL` exists on that exact 40-char head SHA (a current-head `QA FAIL` always blocks merging even when a `docs-only-qa-exemption` would otherwise apply), and either `QA PASS` is recorded on that exact head SHA or the PR qualifies under an explicit `docs-only-qa-exemption` in `AGENTS.md` with no stricter bot rule (never exempting `AGENTS.md`, `CLAUDE.md`, or agent config/skills dirs). If authorized within ceiling, squash-merge pinned to that SHA; then fast-forward the host's default branch (`git fetch origin && git merge --ff-only origin/<default>`), re-read repo docs from `origin/<default>`, mark the epic `merged` in the queue, and launch a **fresh parent thread** for the next queued epic with the same run brief.
   - On `MISMATCH` (the relay's phase check found the parent's latest STATUS phase disagrees with live state): nudge the parent once with one message naming the kind and the live fact, asking it to act on it or post a fresh STATUS line. On `PERSISTING` (the same mismatch still holds 20+ minutes later): wake the owner once with the tag, kind, latest status line and PR link; do not nudge the parent again.
   - On `BLOCKED`: stop the queue immediately (confirm Boat VMs are destroyed) and wake the owner once. Do not advance to the next epic unless it is explicitly marked `Independent? = yes` in the queue and allowed by the preset.
   - Exception: `blocked: capacity; retry-at <time>` (a Boat start or concurrency limit) is a self-clearing wait, not a stop. Do not destroy VMs or ask the parent to (its parked VMs are kept for the fix round), do not wake the owner, and launch nothing else that needs a Boat start before the retry time. The parent tries again after that time; if it does not, the relay's phase check reports it as `MISMATCH` (kind `need-met`).
5. **Morning summary:** Report epics merged (with PR links and 40-char SHAs), GitHub issues filed, any blockers, and workflow lessons proposed as `t3-boat-kit` PRs.

## Repo-canonical rule

Never edit shared workflow skills (`skills/*/SKILL.md`) or `grokbot/` files directly inside Grok Bot first. Propose improvements as a PR to `natedog23z/t3-boat-kit`, wait for merge, then sync from the pinned 40-char commit SHA via `GROKBOT_SYNC.md`.
