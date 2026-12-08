# Run brief: [epic-search-filters]

Fixture brief for scripts/preflight.mjs. Only the fields the script reads are filled in; the rest of the template is left out.

## 0. Repo environment (filled once per repo, reused in every brief)

- **branchPattern:** `^(epic|brief|slice)/[a-z0-9-]+$`
- **boatEnvironment:** `none (local workflow only)`
- **repoAttached:** `not-applicable`
- **t3boatSha:** `not-applicable`

## 1. Run metadata & verbatim authorization

- **Repository:** `example-owner/example-repo`
- **Queue file:** `queue.json` read from `origin/main`

**Preflight inputs** (filled by the manager from this epic's `queue.json` item when it makes the brief; the parent corrects them when preflight says so).

- **epicId:** `epic-search-filters` (the `queue.json` id)
- **branches:** `epic/search-filters` (every branch this epic pushes that is known now: the brief ref and the epic or slice branches; each must match `branchPattern`)
- **allowlist:** `src/search/`, `docs/search.md`, `test/search/filters.test.ts`, `src/payments/search-refunds.ts` (the `queue.json` allowlist; an entry ending in `/` covers everything under it)
- **newPaths:** `test/search/filters.test.ts`, `src/payments/search-refunds.ts` (allowlist entries that do not exist on `origin/<default>` yet; an entry ending in `/` marks everything under it new)
- **migration:** `false` (`true` or `false`, the `queue.json` `migration` flag)

## 2. Effective policy & spend ceilings

- **Models (role: provider/model):** planReview=`codex/gpt-6.2-sol`, builder=`claudeAgent/claude-opus-5-5`, qa=`antigravity/gemini-4-neon`. The parent updates this line, commits and pushes the brief whenever a role's model changes, before the next delegate.
- **fallbackModel:** `none` (default `none`). On a model quota error the parent switches only to this model; with `none` it posts `blocked: quota` and ends its turn.
