# Agent rules for example-fork (lab branch)

Run `pnpm run check` before every push.

## Merge rules
- who: swarm
- conditions: deterministic refinery gate + wave bookend QA (atomic trunk push)
- deploy-on-merge: no
- docs-only-qa-exemption: none
- verify: pnpm run check
- affected-verify: pnpm turbo run typecheck test --filter=...[HEAD^]
- verify-location: boat
- upstream-repo: example-upstream/example-app
- upstream-branch: main
- mirror-branch: main
- lab-dirs: src/lab/
- qa-isolation: T3CODE_HOME=/tmp/t3-lab-qa PORT=3999 APP_ID=dev.example.lab
