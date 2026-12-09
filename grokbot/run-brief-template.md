# Run Brief & Epic Queue Template

After the owner clicks **Launch** on the launch card, the manager bot fills out one brief per epic, each at the moment the `queue.json` selection rule (section 3) picks that epic, from current `origin/<default>`. Every brief in the run carries the same verbatim Launch authorization, ceilings and repo environment block, plus the `origin/<default>` and `queue.json` SHAs current when it was made; an epic never gets another epic's brief. The brief is **one committed file**: the manager commits it and pushes it to a retained ref in the target repo before launching the epic's **fresh parent thread**, and passes the parent the brief's repository, ref, commit SHA and path (see **Brief location** below), never a pasted excerpt. The parent adds its epic plan (section 5) to the same file and pushes it before its first delegate. Do not commit filled-in personal or private-repo briefs to `t3-boat-kit`.

**Brief location and updates:**
- **Ref:** the epic branch `epic/<slug>` (one PR per epic; the brief commit is the branch's first commit and the draft PR opens from it at slice 1) or a brief branch `brief/<slug>` (one PR per slice; never merged). The branch name must match `branchPattern` (section 0). Keep the ref until the epic ends and never force-push it, so every SHA handed to a child stays fetchable.
- **Path:** `briefs/<epic-id>.md` in the target repo, or the kit repo for a kit epic (any repo-relative path works; it stays the same for the whole epic). Builders never edit it; keep it out of every slice allowlist.
- **SHA:** a file cannot hold its own commit SHA, so it is never written here. Every launch and delegate prompt carries `<owner>/<repo>`, ref, the 40-char commit SHA and the path, and the child reads the whole file with `git fetch https://github.com/<owner>/<repo> <ref> && git show <sha>:<path>` (or `gh api "repos/<owner>/<repo>/contents/<path>?ref=<sha>" -H "Accept: application/vnd.github.raw"`).
- **Updates:** the parent commits and pushes to the same ref when the plan changes (after plan review) or a role's model changes (a `fallbackModel` switch, a provider swap after a setup failure), before the next delegate; later prompts carry the new SHA. On an epic branch, push a brief update only while no builder is working on that branch.

---

## Target repo `AGENTS.md` merge rules contract (read from `origin/<default>`)

Each target repository defines its standing merge ceiling in its own `AGENTS.md` with one parseable `## Merge rules` section: the template is the **Appendix** at the end of this file, shown without a code fence. Paste it into `AGENTS.md` **without a code fence** (no ```` ``` ```` lines around it), once, keeping only the keys `who`, `conditions`, `deploy-on-merge`, `docs-only-qa-exemption` and `status-only-qa-exemption`, with one value picked for each (the two exemption keys are optional; omitting one means `none`). `scripts/preflight.mjs` warns when the heading sits inside a code fence, appears twice, or has an unknown key; the strictest reading applies until it is fixed.

**Preflight resolution rules (strictness order: `owner-only` > `manager-bot` > `parent`):**
1. Read `AGENTS.md` from `origin/<default>` (never a possibly stale local checkout).
2. Pre-select the repo's standing rule on the launch card.
3. If `## Merge rules` is missing or unparseable, default to `owner-only` and state that on the launch card.
4. If `AGENTS.md` and the manager bot's instructions disagree, apply the **stricter** rule and state the discrepancy on the launch card.
5. Never pre-fill anything looser from a previous run.
6. If `docs-only-qa-exemption` is omitted, set to `none`, unparseable, or disallowed by a stricter manager-bot rule, `QA PASS` on the exact current head SHA stays mandatory for all PRs. Even when enabled, `AGENTS.md`, `CLAUDE.md`, and agent config/skills dirs always require `QA PASS`, a PR with zero CI checks still wakes `"NO CI, owner decides"`, and any unresolved `QA FAIL` on the current head SHA always blocks ready-to-merge and merging. The exemption applies only to a PR that never had a QA verdict: once a PR has a `QA PASS` or `QA FAIL` on any head, every later head needs its own `QA PASS`.
7. Optional `status-only-qa-exemption`: when it is explicitly enabled (not omitted, not `none`) and no stricter manager-bot rule disallows it, a PR whose only changed file is the repo-root `queue.json` (the manager bot's queue file) needs green CI only (at least one check) and no `QA PASS`. The same limits as rule 6 apply: a PR with zero CI checks still wakes `"NO CI, owner decides"`, any unresolved `QA FAIL` on the current head SHA always blocks, and it applies only to a PR that never had a QA verdict. Any other changed file in the PR ends the exemption.

---

## 0. Repo environment (filled once per repo, reused in every brief)

The manager fills this block on the first launch for a repository, keeps it in its own instructions, and copies it unchanged into every later brief for that repository. Re-fill a field only when it changes (a new Boat environment, a newly verified t3boat SHA). Keep the field names as written; tooling reads them.

- **branchPattern:** `<regex every branch name in this repo must match, for example ^(epic|brief|slice)/[a-z0-9-]+$>`
- **boatEnvironment:** `<Boat environment name | none (local workflow only)>`
- **repoAttached:** `<yes (boat env add-repo <env> <owner>/<repo> confirmed YYYY-MM-DD) | no | not-applicable>`
- **t3boatSha:** `<40-char t3boat commit SHA last known to create, park and resume VMs for this repo | not-applicable>`

## 1. Run metadata & verbatim authorization

- **Repository:** `<GITHUB_OWNER>/<REPO_NAME>` (`origin/<default>` at launch: `<40-char-sha>`)
- **Brief location:** this file at `<path>` on ref `<epic/<slug> | brief/<slug>>` in `<GITHUB_OWNER>/<REPO_NAME>` (commit SHA passed in every prompt, not written here)
- **T3 project ID:** `<T3_PROJECT_ID>`
- **Roadmap / plan source:** `<path-or-url>`
- **Queue file:** `queue.json` read from `origin/<default>` at `<40-char-sha>` (section 3)
- **Launched at:** `<YYYY-MM-DD HH:MM TZ>`
- **Preset:** `<overnight-cloud | local | high-stakes-manual | custom>`
- **Merge ceiling source:** `AGENTS.md` `## Merge rules` (`<who>`, `deploy-on-merge: <yes|no>`) vs manager instructions (`<who>`) → effective ceiling: `<effective-who>`
- **Verbatim Launch authorization:** `Owner clicked Launch on <YYYY-MM-DD HH:MM TZ> with Merging="<exact selected merge option>" (within ceiling "<effective-who>", deploy-on-merge=<yes|no>).`

**Preflight inputs** (filled by the manager from this epic's `queue.json` item when it makes the brief; the parent corrects them when preflight says so). `scripts/preflight.mjs` reads these five lines, section 0's `branchPattern`, and section 2's Models and `fallbackModel` lines. Keep the field names and the `- **name:** value` shape; write each value in backticks, a list as comma-separated backticked entries, and `none` for an empty list. A value still holding `<...>` counts as missing.

- **epicId:** `epic-<slug>` (the `queue.json` id)
- **branches:** `epic/<slug>` (every branch this epic pushes that is known now: the brief ref and the epic or slice branches; each must match `branchPattern`)
- **allowlist:** `src/<area>/`, `docs/<area>.md` (the `queue.json` allowlist; an entry ending in `/` covers everything under it)
- **newPaths:** `none` (allowlist entries that do not exist on `origin/<default>` yet; an entry ending in `/` marks everything under it new)
- **migration:** `false` (`true` or `false`, the `queue.json` `migration` flag)

**Preflight (the parent's first action):** capture the inputs from `origin/<default>` into a scratch directory and run the kit's script (Node ≥ 23.6, no dependencies; for example `/opt/homebrew/bin/node`):

```sh
PF=$(mktemp -d)
git fetch https://github.com/<owner>/<repo> <brief-ref> && git show <brief-sha>:<brief-path> > "$PF/brief.md"
git fetch origin && git show origin/<default>:queue.json > "$PF/queue.json"
git show origin/<default>:AGENTS.md > "$PF/AGENTS.md" || echo "no AGENTS.md: pass --agents none"
git ls-tree -r --name-only origin/<default> > "$PF/tree.txt"
gh api repos/<owner>/<repo>/branches/<default>/protection/required_status_checks > "$PF/protection.json" 2>/dev/null
gh api repos/<owner>/<repo>/rules/branches/<default> > "$PF/rules.json" 2>/dev/null
# models.txt: one provider/model per line, every model orchestrator_capabilities lists as available
node ~/t3-workflow/repos/t3-boat-kit/scripts/preflight.mjs --brief "$PF/brief.md" --queue "$PF/queue.json" \
  --agents "$PF/AGENTS.md" --models "$PF/models.txt" --tree "$PF/tree.txt" \
  --protection "$PF/protection.json" --protection "$PF/rules.json"
```

Keep the `gh api` output even when the command fails: GitHub's "Branch not protected" body means no required check (warning `ci-not-required`), while an empty file, a permission error or `--protection unavailable` means the data is unavailable (a distinct warning, `protection-unavailable`). Add `--running <file>` (a JSON array of `{"id", "allowlist", "migration"}`) for running epics that are not in `queue.json`; in-flight `queue.json` items are always included. The script prints one line per finding, `RESULT <ok|warn|fix|block>` and a ready STATUS line, and exits 0 (ok or warn), 1 (block), 3 (fix) or 2 (bad input):

| Finding | Result |
|---|---|
| `allowlist-overlap`: this epic's allowlist overlaps a running epic's (equal entries, or one under the other's `/` entry, existing on disk or not) | block, naming the other epic and the files |
| `second-migration`: this epic is a migration and another migration is in flight | block |
| `model-unavailable`: a Models or `fallbackModel` entry is not in the available list | block |
| `allowlist-path-missing`: an allowlist entry is not on `origin/<default>` and not in `newPaths` | fix the brief, push it, run again |
| `branch-pattern`: a `branches` entry breaks `branchPattern` | fix the name, push the brief, run again |
| `brief-incomplete`: a preflight field above is missing or still a placeholder | fix the brief, push it, run again |
| `merge-rules-unknown-key`, `merge-rules-in-fence`, `merge-rules-duplicate` (and `-missing`, `-missing-key`, `-bad-value`, `-malformed-line`): `## Merge rules` is malformed | warning on the setup STATUS line; the strictest reading already applies |
| `ci-not-required`: the default branch has no required status check | warning on the setup STATUS line |
| `protection-unavailable`: branch-protection data could not be read | a distinct warning on the setup STATUS line |

On block, post the printed `STATUS [<epic-id>] blocked: preflight ...` line and end the turn without launching anything.

## 2. Effective policy & spend ceilings

- **Scope:** `<whole-roadmap-in-order | next-epic-only | chosen-epics>`
- **PR shape:** `<one-pr-per-epic (draft PR at slice 1; risky slices own PR) | one-pr-per-slice>`
- **QA bar:** `<default severity scale (blocker/major fail; minor/nit -> follow-up issues), max <N> rounds, negative probe required for new rules/tests>`. A blocker or major needing a file outside the allowlist widens the allowlist on the record (section 5), never a follow-up issue, after a directory-aware overlap check against running work (section 3's rule, not plain `comm -12`); at the round cap an open blocker or major keeps `QA FAIL` and escalates; each fixed gap adds a test that failed before the fix or says why it cannot. The verdict is text (`QA PASS`/`QA FAIL`, 40-char SHA, coverage, numbered gaps with repro steps); screenshots stay on the QA machine and nothing is uploaded to gists or outside pages. The merge is pinned to the QA'd head; any head change after PASS needs fresh QA.
- **QA thread mode:** Fresh `delegate_task` per round with numbered Prior Findings Checklist on rounds 2+
- **Browser QA:** `<safe-list (docs, tests, lint/CI config, scripts) + mandatory final whole-epic browser pass | every-round | final-pass-only>` against a **local dev server that QA starts, uses and stops in its own turn** at the exact QA'd SHA (the parent never starts it)
- **Boat VM limits (from preset / override):** size=`<vmSize>`, maxConcurrentVms=`<N>`, overnightVmCeiling=`<N>`, ttlCeilingMinutes=`<N>`, aiProxy=`<enabled-if-plan-includes-it | not-applicable>` (the kit assumes Boat's $20 plan: 100 concurrent, 12 starts/min, 60/h, 200/day)
- **VM lifecycle:** park a builder's VM once the builder has settled and its push is verified, resume it for a fix round, destroy it at the final verdict. A parked VM does not count toward maxConcurrentVms.
- **Models (role: provider/model):** planReview=`<provider/model>`, builder=`<provider/model>`, qa=`<provider/model>`. The parent updates this line, commits and pushes the brief whenever a role's model changes, before the next delegate.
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

## 5. Epic plan (the parent adds this before its first delegate)

The parent writes its slice plan here, commits and pushes it to the brief's ref before launching plan review, and folds plan-review changes in with a new commit before the first builder.

- **Slice `<slice-name>`:** goal `<one line>`; acceptance criteria `<numbered, testable>`; proof `<what shows it works>`; allowlist `<repo-relative paths, lockfiles and shared docs included>`; branch `<name matching branchPattern>`; base `<40-char-sha, filled at launch>`; required checks `<commands and CI job names>`.

## Appendix: `AGENTS.md` merge rules template (not part of a filled brief)

Copy everything from the `## Merge rules` line below to the end of this file into the target repo's `AGENTS.md` exactly as it stands, without adding a code fence, then keep one value per key.

## Merge rules
- who: owner-only | manager-bot | parent
- conditions: green required CI + QA PASS on exact 40-char head SHA, pinned squash merge
- deploy-on-merge: yes | no
- docs-only-qa-exemption: none | green CI only (at least one check) when every changed file is *.md or under docs/, excluding AGENTS.md, CLAUDE.md, and agent config/skills dirs (which always require QA PASS)
- status-only-qa-exemption: none | green CI only (at least one check) when the only changed file is the repo-root `queue.json`
