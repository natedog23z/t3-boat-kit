# Agent rules for example-repo

Run `npm test` before every push.

## Merge rules
- who: swarm
- conditions: deterministic refinery gate + wave bookend QA (atomic trunk push)
- deploy-on-merge: yes
- docs-only-qa-exemption: none
- verify: pnpm run check
