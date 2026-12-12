# Agent rules for example-repo

Run `npm test` before every push.

## Merge rules
- who: swarm
- conditions:
- deploy-on-merge: no
- docs-only-qa-exemption: none
- verify: pnpm run check
- verify-location: local
