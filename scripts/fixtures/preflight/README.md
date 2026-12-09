# Preflight fixtures

Each directory is one case for [`scripts/preflight.mjs`](../../preflight.mjs): its inputs plus `expected.json` (the finding-table row it covers, the expected result, exit code, every finding code, and text the findings must mention). CI's `hygiene` job runs them all with:

```sh
node scripts/fixtures/preflight/run.mjs
```

The runner passes `brief.md`, `queue.json`, `AGENTS.md`, `models.txt`, `tree.txt`, every `protection*.json` and every `running*.json` as flags (no `AGENTS.md`: `--agents none`; no `protection*.json`: `--protection unavailable`) and fails on any mismatch. The briefs use the run brief format from [`grokbot/run-brief-template.md`](../../../grokbot/run-brief-template.md) (section 0, the Preflight inputs block, the Models and `fallbackModel` lines). All names are placeholders.

| Fixture | Row | Expected |
|---|---|---|
| `clean` | Nothing wrong (near misses: a running migration while this epic is not one, a blocked epic on `src/searchbar/`, a queued epic on `src/search/`) | ok, exit 0 |
| `allowlist-overlap` | This epic's allowlist overlaps a running epic's | block `allowlist-overlap`, names the epic and files, exit 1 |
| `allowlist-overlap-new-path` | A not-yet-existing path under a running epic's directory entry | block `allowlist-overlap`, exit 1 |
| `second-migration` | A second migration item is already in flight | block `second-migration`, exit 1 |
| `model-unavailable` | The brief names a model that is not available | block `model-unavailable`, exit 1 |
| `allowlist-path-missing` | An allowlist path does not exist and is not marked new | fix `allowlist-path-missing`, exit 3 |
| `branch-pattern` | The branch name breaks `branchPattern` | fix `branch-pattern`, exit 3 |
| `merge-rules-unknown-key` | `## Merge rules` has an unknown key | warn `merge-rules-unknown-key`, exit 0 |
| `merge-rules-status-only-key` | `## Merge rules` has the optional `status-only-qa-exemption` key | ok, no findings, exit 0 |
| `merge-rules-in-fence` | `## Merge rules` is inside a code fence | warn `merge-rules-in-fence`, exit 0 |
| `merge-rules-two-headings` | `## Merge rules` appears twice | warn `merge-rules-duplicate`, exit 0 |
| `ci-not-required` | CI is not a required check (branch not protected, no rulesets) | warn `ci-not-required`, exit 0 |
| `protection-unavailable` | Branch-protection data unavailable (`--protection unavailable`) | warn `protection-unavailable`, exit 0 |
| `protection-forbidden` | Branch-protection data unavailable (API refused) | warn `protection-unavailable`, exit 0 |
| `queue-manager-set` | `queue.json` names its single writer (`"manager": "claude"`) | ok, no findings, exit 0 |
| `queue-manager-invalid` | `queue.json` has a blank `manager` | fix `queue-manager-invalid`, exit 3 |
