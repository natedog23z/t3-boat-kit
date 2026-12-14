# Agent guide

The T3 Boat kit contains T3 Code workflows, the Claude manager, the `t3-kit-mcp` server, shared skills and operational scripts. Start with [README.md](./README.md) and [START-HERE.md](./START-HERE.md). Changes land through pull requests. Record each one in [CHANGELOG.md](./CHANGELOG.md) under Unreleased.

Only the owner may cut tags, publish releases or change repository settings, including visibility. Keep Merge rules last with only the three `- key: value` lines below so the workflows can parse them.

## Workflow authoring

Consult the [upstream T3 Workflows guide](https://github.com/pingdotgg/t3code/blob/main/skills/t3-workflows/SKILL.md). Do not vendor it into `skills/`.

- Edit shared blocks in `workflows/shared/`, then run `node scripts/sync-workflow-blocks.mjs --write` to refresh their inline copies.
- Inline helpers in top-level `workflows/*.ts` so T3 hot-reloads edits without a restart.
- Use erasable TypeScript and only `node:*` imports. T3 supplies `Effect` globally. Never import `effect`.
- Bump `version` when changing step names, order or stored schemas. Keep older versions available until their runs finish.
- Make step mutations idempotent across retries and resumes. Retain unresolved resources in `T3.store` and fail `onEnd` so T3 retries cleanup.

## Merge rules
- who: owner-only
- conditions: green required CI + QA PASS on exact 40-char head SHA, pinned squash merge
- deploy-on-merge: no
