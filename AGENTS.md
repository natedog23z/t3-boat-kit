# Agent guide

This repo is the T3 Boat workflow kit: skills, Grok Bot templates and the preflight script. Start with [README.md](./README.md) and [START-HERE.md](./START-HERE.md). Changes land through pull requests; record each one in [CHANGELOG.md](./CHANGELOG.md) under Unreleased.

Release tags and repository visibility are the owner's: no bot or thread cuts a tag, publishes a release or changes repository settings. The Merge rules section below must stay the last section in this file, with nothing but its four `- key: value` lines, so `scripts/preflight.mjs` can parse it.

## Workflow authoring

Consult the [upstream T3 Workflows guide](https://github.com/pingdotgg/t3code/blob/main/skills/t3-workflows/SKILL.md). Do not vendor it into `skills/`.

- Inline helpers in top-level `workflows/*.ts` so T3 hot-reloads edits without a restart.
- Use erasable TypeScript and only `node:*` imports. T3 supplies `Effect` globally. Never import `effect`.
- Bump `version` when changing step names, order or stored schemas. Keep older versions available until their runs finish.
- Make step mutations idempotent across retries and resumes. Retain unresolved resources in `T3.store` and fail `onEnd` so T3 retries cleanup.

## Merge rules
- who: manager-bot
- conditions: green required CI + QA PASS on exact 40-char head SHA, pinned squash merge
- deploy-on-merge: no
- docs-only-qa-exemption: none
