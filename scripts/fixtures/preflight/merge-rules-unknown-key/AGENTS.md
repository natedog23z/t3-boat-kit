# Agent rules for example-repo

Run `npm test` before every push.

## Merge rules
- who: parent
- conditions: green required CI + QA PASS on exact 40-char head SHA, pinned squash merge
- deploy-on-merge: no
- merger: parent
- docs-only-qa-exemption: none

## Style
- Keep functions small.
