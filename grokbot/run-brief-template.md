# Run Brief & Epic Queue Template

The manager bot fills out this brief right after the owner clicks **Launch** on the launch card, and passes the relevant epic section plus policy block to a **fresh parent thread** for each epic it selects from the target repo's `queue.json` (section 3). Do not commit filled-in personal or private-repo briefs to `t3-boat-kit`.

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
- **Queue file:** `queue.json` read from `origin/<default>` at `<40-char-sha>` (section 3)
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
- **Migration applier:** `<exactly one: manager-bot | owner | <named agent or host>>`. Only this one applies merged migrations to shared databases and writes their runbook entry, as part of the manager's post-merge checklist. Parents and builders never apply them.
- **Queue rule on `BLOCKED`:** Mark the item `blocked` in `queue.json` and wake owner once. If the preset forbids advancing after a block (`allowNextEpicIfMarkedIndependent: false`), stop the queue; otherwise launch only items the `queue.json` selection rule still picks (a `blocked` item counts as in flight, so its dependents, allowlist overlaps and, if it is a migration, other migration items wait). Exception: `blocked: capacity; retry-at <time>` is a self-clearing wait: keep parked VMs, no owner wake, nothing new that needs a Boat start before the retry time. The item stays `running` during that wait.

## 3. Epic queue: `queue.json` (in the target repo; the manager bot is its only writer)

The queue lives in the target repository as `queue.json` at the repo root, read from `origin/<default>`. The manager bot is its only writer: it updates statuses as part of its post-merge checklist and commits them per the repo's rules. Parents and builders never edit it. Record the commit SHA it was read at in section 1.

```json
{
  "version": 1,
  "repo": "<GITHUB_OWNER>/<REPO_NAME>",
  "items": [
    {
      "id": "epic-<slug-1>",
      "title": "<epic title>",
      "depends_on": [],
      "migration": false,
      "allowlist": ["src/<area-1>/", "docs/<area-1>.md"],
      "needs_human": false,
      "status": "merged",
      "pr": 12,
      "merged_sha": "<40-char-sha>"
    },
    {
      "id": "epic-<slug-2>",
      "title": "<epic title>",
      "depends_on": ["epic-<slug-1>"],
      "migration": true,
      "allowlist": ["db/migrations/", "src/<area-2>/"],
      "needs_human": false,
      "status": "queued",
      "pr": null,
      "merged_sha": null
    },
    {
      "id": "epic-<slug-3>",
      "title": "<human-only step, for example rotating a provider key>",
      "depends_on": [],
      "migration": false,
      "allowlist": [],
      "needs_human": true,
      "status": "queued",
      "pr": null,
      "merged_sha": null
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `id` | Epic tag without brackets (`epic-<slug>`); threads and PRs are tagged `[<id>]`. Unique in the file. |
| `title` | Short epic title. |
| `depends_on` | Ids that must be `merged` before this item can start. An id missing from the file counts as unmet. |
| `migration` | `true` if the epic adds or changes a database migration. |
| `allowlist` | Repo-relative files the epic may change; an entry ending in `/` covers everything under that directory. Two allowlists overlap when an entry equals, or sits under a directory entry of, the other. |
| `needs_human` | `true` for work only a human can do (accounts, keys, approvals, manual setup). Listed on the launch card and split out before launch; never given to a parent. |
| `status` | One of `queued`, `running`, `blocked`, `merged`, `skipped`. `running` and `blocked` items are **in flight**. |
| `pr`, `merged_sha` | PR number and 40-char squash-merge SHA, filled by the manager (`null` until known). |

**Selection rule** (full text in `grokbot/manager-bot.md`): the next item is the first one in file order with status `queued`, every `depends_on` id `merged`, `needs_human` false, an allowlist disjoint from every in-flight item's, and, only when the candidate itself has `migration: true`, no other in-flight item with `migration: true`. A running migration never holds back a non-migration candidate.

## 4. Findings, retro & friction log (filled at epic close)

- **Epics merged:** `<PR #N -> 40-char merge SHA>`
- **Follow-up issues filed:** `<#N list>`
- **Blockers / stopped queue:** `<none or details>`
- **Friction log:** `<1 line per snag: what happened, cause, workaround>`
- **Proposed kit PRs (repo-canonical — never edit Grok Bot skills directly):** `<list>`
