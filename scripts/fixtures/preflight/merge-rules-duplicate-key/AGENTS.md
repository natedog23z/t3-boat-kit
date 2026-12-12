# Agent rules for example-repo

Run `npm test` before every push.

## Merge rules
- who: owner-only
- conditions: deterministic refinery gate + wave bookend QA (atomic trunk push)
- deploy-on-merge: no
- docs-only-qa-exemption: none
- verify: pnpm run check
- verify-location: local
- who: swarm
