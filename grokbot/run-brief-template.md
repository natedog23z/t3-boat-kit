# Run Brief & Epic Queue Template

The manager bot fills out this brief right after the owner clicks **Launch** on the launch card, and passes the relevant epic section plus policy block to a **fresh parent thread** for each epic in the queue. Do not commit filled-in personal or private-repo briefs to `t3-boat-kit`.

---

## Target repo `AGENTS.md` merge rules contract (read from `origin/<default>`)

Each target repository defines its standing merge ceiling in its own `AGENTS.md` using this parseable section:

```markdown
## Merge rules
- who: owner-only | manager-bot | parent
- conditions: green required CI + QA PASS on exact 40-char head SHA, pinned squash merge
- deploy-on-merge: yes | no
- docs-only-qa-exemption: none | green CI only (at least one check) when every changed file is *.md or under docs/, excluding AGENTS.md, CLAUDE.md, and agent config/skills dirs (which always require QA PASS)
```

**Preflight resolution rules (strictness order: `owner-only` > `manager-bot` > `parent`):**
1. Read `AGENTS.md` from `origin/<default>` (never a possibly stale local checkout).
2. Pre-select the repo's standing rule on the launch card.
3. If `## Merge rules` is missing or unparseable, default to `owner-only` and state that on the launch card.
4. If `AGENTS.md` and the manager bot's instructions disagree, apply the **stricter** rule and state the discrepancy on the launch card.
5. Never pre-fill anything looser from a previous run.
6. If `docs-only-qa-exemption` is omitted, set to `none`, unparseable, or disallowed by a stricter manager-bot rule, `QA PASS` on the exact current head SHA stays mandatory for all PRs. Even when enabled, `AGENTS.md`, `CLAUDE.md`, and agent config/skills dirs always require `QA PASS`, a PR with zero CI checks still wakes `"NO CI, owner decides"`, and any unresolved `QA FAIL` on the current head SHA always blocks ready-to-merge and merging.

---

## 1. Run metadata & verbatim authorization

- **Repository:** `<GITHUB_OWNER>/<REPO_NAME>` (`origin/<default>` at launch: `<40-char-sha>`)
- **T3 project ID:** `<T3_PROJECT_ID>`
- **Roadmap / plan source:** `<path-or-url>`
- **Launched at:** `<YYYY-MM-DD HH:MM TZ>`
- **Preset:** `<overnight-cloud | local | high-stakes-manual | custom>`
- **Merge ceiling source:** `AGENTS.md` `## Merge rules` (`<who>`, `deploy-on-merge: <yes|no>`) vs manager instructions (`<who>`) → effective ceiling: `<effective-who>`
- **Verbatim Launch authorization:** `Owner clicked Launch on <YYYY-MM-DD HH:MM TZ> with Merging="<exact selected merge option>" (within ceiling "<effective-who>", deploy-on-merge=<yes|no>).`

## 2. Effective policy & spend ceilings

- **Scope:** `<whole-roadmap-in-order | next-epic-only | chosen-epics>`
- **PR shape:** `<one-pr-per-epic (draft PR at slice 1; risky slices own PR) | one-pr-per-slice>`
- **QA bar:** `<default severity scale (blocker/major fail; minor/nit -> follow-up issues), max <N> rounds, negative probe required for new rules/tests>`
- **QA thread mode:** Fresh `delegate_task` per round with numbered Prior Findings Checklist on rounds 2+
- **Browser QA:** `<safe-list (docs, tests, lint/CI config, scripts) + mandatory final whole-epic browser pass | every-round | final-pass-only>` against a **local dev server** started at the exact QA'd SHA (unconditional PID kill on wake)
- **Boat VM limits (from preset / override):** size=`<vmSize>`, maxConcurrentVms=`<N>`, overnightVmCeiling=`<N>`, ttlCeilingMinutes=`<N>`, aiProxy=`<enabled-if-plan-includes-it | not-applicable>` (the kit assumes Boat's $20 plan: 100 concurrent, 12 starts/min, 60/h, 200/day)
- **VM lifecycle:** park a builder's VM once the builder has settled and its push is verified, resume it for a fix round, destroy it at the final verdict. A parked VM does not count toward maxConcurrentVms.
- **fallbackModel:** `<provider/model | none>` (default `none`). On a model quota error the parent switches only to this model; with `none` it posts `blocked: quota` and ends its turn.
- **Wake rule:** `<blockers-and-morning-summary | each-epic-end | every-pr>`
- **Queue rule on `BLOCKED`:** Stop queue immediately and wake owner once (advance only if the next epic is explicitly marked `Independent? = yes` and preset allows it). Exception: `blocked: capacity; retry-at <time>` is a self-clearing wait: keep parked VMs, no owner wake, nothing new that needs a Boat start before the retry time.

## 3. Epic queue (owned by manager bot — one fresh parent thread per epic)

| Order | Epic tag | Title | Independent? | Status | PR | Merged SHA | Notes |
|---|---|---|---|---|---|---|---|
| 1 | `[epic-<slug-1>]` | `<epic title>` | `no` | `queued` | — | — | — |
| 2 | `[epic-<slug-2>]` | `<epic title>` | `no` | `queued` | — | — | — |

Status values: `queued`, `running`, `merged`, `blocked`, `skipped`.

## 4. Findings, retro & friction log (filled at epic close)

- **Epics merged:** `<PR #N -> 40-char merge SHA>`
- **Follow-up issues filed:** `<#N list>`
- **Blockers / stopped queue:** `<none or details>`
- **Friction log:** `<1 line per snag: what happened, cause, workaround>`
- **Proposed kit PRs (repo-canonical — never edit Grok Bot skills directly):** `<list>`
