# K1 phase check scenarios

Expected outcomes of the Phase check in [grokbot/relay-routine.md](../../grokbot/relay-routine.md) (rule 3). Line references are to that file as changed by K1:

- L20: scope (every unfinished tagged epic, settled parents included), the identifiers read, and the 10+ minute threshold.
- L21–L25: the phase rows (`ci`, `qa`, `build` / `pr`, `ready-to-merge`, `blocked`).
- L26: the `any phase` row (kind `idle`) and its two exemptions.
- L27: PR watch, row precedence, `MISMATCH` / `PERSISTING` dedupe and its separation from the other dedupe.
- L42: no status line (kind `no-status`).
- L44: the status-line dedupe, which never suppresses a phase check wake.

"Fact age" is how long the live fact has held, from host or GitHub timestamps. "Key" is (thread, phase, head SHA, kind). Each row is evaluated on an in-scope event for a tagged parent, its child or its PR.

## Dec 8 stall kinds

| # | Latest phase | Live state | Fact age | Outcome | Kind | Rule |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `ci` | Every check on the PR head is complete (green); parent settled | 12 min | `MISMATCH` | `checks-done` | L21, L27 (phase row wins over `idle`) |
| 2 | `ci` | PR head differs from the SHA the status names | 15 min | `MISMATCH` | `head-moved` | L21 |
| 3 | `qa` | QA child settled, no newer status | 11 min | `MISMATCH` | `child-settled` | L22 |
| 4 | `qa` | `QA PASS:` / `QA FAIL:` comment exists for the head | 10 min | `MISMATCH` | `verdict-posted` | L22 |
| 5 | `build` | Builder child settled, no newer status | 14 min | `MISMATCH` | `child-settled` | L23 |
| 6 | `pr` | PR head moved, no newer status | 10 min | `MISMATCH` | `head-moved` | L23 |
| 7 | `ready-to-merge` | PR merged, no `cleanup` or `done` line | 30 min | `MISMATCH` | `pr-closed` | L24 |
| 8 | `ready-to-merge` | PR closed without merging, no `cleanup` or `done` line | 10 min | `MISMATCH` | `pr-closed` | L24 |
| 9 | `blocked` | `retry-at` time has passed | 10 min | `MISMATCH` | `need-met` | L25 |
| 10 | `blocked` | The question was answered | 12 min | `MISMATCH` | `need-met` | L25 |
| 11 | any (e.g. `plan`) | Parent not running, no running child, no pending question, no `done` line | 25 min | `MISMATCH` | `idle` | L26 |
| 12 | `ci` | Parent settled, no running child, checks still pending on the head SHA the status names | 40 min | skip | (exempt) | L26 |
| 13 | `blocked` | Parent settled, no running child, `retry-at` still in the future | 40 min | skip | (exempt) | L26 |
| 14 | none | Parent settled with no status line after its first few runs | n/a | `MISMATCH` | `no-status` | L42 |

## Skip, watch and repeat rows

| # | Latest phase | Live state | Fact age | Outcome | Rule |
| --- | --- | --- | --- | --- | --- |
| 15 | `ci` | Checks still pending on the status SHA's head; parent running | n/a | skip | L21 (row not met), L26 (exempt) |
| 16 | `qa` | QA child still running, no verdict comment | n/a | skip | L22 (row not met), L26 (has running child) |
| 17 | `ci` | Every check complete | 5 min | skip | L20 (under 10 minutes) |
| 18 | `ci` | Every check complete; PR watch armed | 12 min | `MISMATCH` `checks-done` | L27 (watch never excuses) |
| 19 | `ci` | Same key as an earlier `MISMATCH`, event 8 min after that wake | 20 min | no second wake | L27 |
| 20 | `ci` | Same key, event 22 min after the `MISMATCH` wake | 34 min | `PERSISTING` once | L27 |
| 21 | `ci` | Same key, event after the `PERSISTING` wake | 50 min | no wake | L27 |
| 22 | `blocked` | Same status line already woke as "Latest phase blocked"; `need-met` still holds 20+ min after its `MISMATCH` | 35 min | `PERSISTING` (status-line dedupe does not suppress it) | L27, L44 |
| 23 | `ci` | After a `MISMATCH`, the head moves to a new SHA and the new fact holds 10+ min | 10 min | new `MISMATCH` `head-moved` (new key) | L21, L27 |
| 24 | `build` (epic B) | Event is for epic A; epic B's parent is settled with no running child and no `done` line | 15 min | `MISMATCH` `idle` for epic B | L20 (all unfinished epics), L26 |
| 25 | `done` | Epic finished | n/a | not evaluated | L20 (latest phase not `done`) |
| 26 | `ready-to-merge` | PR open, green, waiting on the owner to merge; parent settled, no running child | 15 min | `MISMATCH` `idle` | L26 |

Row 26 follows the rule as written: the `idle` row has exactly two exemptions (`ci` with pending checks, `blocked` with a future `retry-at`), so a parent waiting on an owner merge, or `blocked` on an owner decision without `retry-at`, is flagged once and then `PERSISTING` once. The normal `READY TO MERGE` or blocked wake for that event still goes out (L27).

## Not covered here

The source plan's live check ("the synced routine returns those outcomes in a test channel") needs a bot sync. The owner runs it after the kit is tagged and synced per `GROKBOT_SYNC.md`. K2 adds the `relay.tick` scenarios to this file.
