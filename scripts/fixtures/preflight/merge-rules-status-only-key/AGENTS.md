# Agent rules for example-repo

Run `npm test` before every push.

## Merge rules
- who: parent
- conditions: green required CI + QA PASS on exact 40-char head SHA, pinned squash merge
- deploy-on-merge: no
- docs-only-qa-exemption: none
- status-only-qa-exemption: green CI only (at least one check) when the only changed file is the repo-root `queue.json`

## Style
- Keep functions small.
