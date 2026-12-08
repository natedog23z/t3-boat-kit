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

## `relay.tick` scenarios (K2)

K2 makes `relay.tick` the Phase check's second trigger. Extra line references, to [grokbot/relay-routine.md](../../grokbot/relay-routine.md) as changed by K2 (K2 edits lines in place, so the K1 references above still hold):

- L1: the `relay.tick` body (no thread; `data` is `target`, `projectIds`, `lastActivityAt`, `activeWindowHours`, `intervalMinutes`).
- L6: a tick is in scope for every bot, never wakes by itself, and runs the Phase check over every tagged epic in SCOPE.
- L17: ticks are deduped on `eventId`. L18: a tick skips classification.
- L20: one rule, two triggers; on a tick the Phase check is the only rule that runs and it wakes only with `MISMATCH` or `PERSISTING`.
- L26: `no-status` replaces `idle` for a parent with no STATUS line. L27: `PERSISTING` on a tick 20+ minutes after the `MISMATCH`.
- L42: the `no-status` key is shared with the Phase check. L52: rule 5 does not handle ticks. L53: a tick with nothing new ends silently.

Each row assumes no other event arrives between ticks, and ticks 30 minutes apart (the t3-relay default).

| # | Latest phase | Live state at the tick | Fact age | Outcome | Kind | Rule |
| --- | --- | --- | --- | --- | --- | --- |
| 27 | `ci` | Every check on the status SHA's head is complete and green; parent settled, no other events since | 12 min | `MISMATCH` | `checks-done` | L20 (tick trigger), L21 |
| 28 | `ci` | Checks still pending on the head SHA the status names; parent running | n/a | skip, run ends silently | (row not met) | L21, L53 |
| 29 | `ci` | Parent settled, no running child, checks still pending on the head SHA the status names | 45 min | skip, run ends silently | (exempt) | L26, L53 |
| 30 | `blocked` | Parent settled, no running child, `retry-at` still in the future | 45 min | skip, run ends silently | (exempt) | L26, L53 |
| 31 | `build` | Dead parent: settled, no builder child started, no pending question, no `done` line | 40 min | `MISMATCH` | `idle` | L20 (settled parents included), L26 |
| 32 | `ci` | Same key as row 27, next tick (30 min after the `MISMATCH` wake) | 42 min | `PERSISTING` once | `checks-done` | L27 |
| 33 | `ci` | Same key, third tick (after the `PERSISTING` wake) | 72 min | no wake | `checks-done` | L27, L53 |
| 34 | `ci` | Every check complete, fact only 5 min old at this tick | 5 min | skip; the next tick (fact 35 min old) sends `MISMATCH` | (under 10 min) | L20, L21 |
| 35 | `ready-to-merge` | PR open, green, `QA PASS` on the head; parent running | n/a | no `READY TO MERGE` from the tick (that comes from settle and PR-watch events only) | none | L20 (Phase check only), L53 |
| 36 | none | Parent settled 30 min ago with no STATUS line and got `MISMATCH` `no-status` on that `thread.run_settled` | 30 min | `PERSISTING` once for the same key; never a second `MISMATCH` as `idle` | `no-status` | L26, L27, L42 |
| 37 | any | Same tick `eventId` delivered twice (at-least-once retry) | n/a | second copy ignored | none | L17 |
| 38 | any | Target idle: no forwarded event delivered to it (2xx) in the last 6 hours | n/a | no tick is sent, so the routine never runs; t3-relay behaviour (R1), not a routine rule | none | t3-relay `docs/routing.md` "`relay.tick`" |

Row 31 uses phase `build` with no builder child started, so no `child-settled` row matches and `idle` applies. Row 38: a target becomes active again with its next delivered event, and the first tick follows within one interval.
