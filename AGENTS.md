# Agent guide

This repo is the T3 Boat workflow kit: skills, Grok Bot templates and the preflight script. Start with [README.md](./README.md) and [START-HERE.md](./START-HERE.md). Changes land through pull requests; record each one in [CHANGELOG.md](./CHANGELOG.md) under Unreleased.

Release tags and repository visibility are the owner's: no bot or thread cuts a tag, publishes a release or changes repository settings. The Merge rules section below must stay the last section in this file, with nothing but its four `- key: value` lines, so `scripts/preflight.mjs` can parse it.

## Merge rules
- who: manager-bot
- conditions: green required CI + QA PASS on exact 40-char head SHA, pinned squash merge
- deploy-on-merge: no
- docs-only-qa-exemption: none
