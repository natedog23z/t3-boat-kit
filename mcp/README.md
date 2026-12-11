# t3-kit-mcp

A hosted, read-only [MCP](https://modelcontextprotocol.io) server that serves the `t3-boat-kit` on demand: Claude skills, T3 skills, prompts and templates, and workflow contracts. Every answer is pinned to one release channel, so subscribers read the latest release while kit maintainers read live `main`.

- **Transport:** Streamable HTTP, stateless. Each POST gets a fresh server and transport, so it scales on Vercel with no sticky sessions.
- **Content:** read from GitHub (`KIT_REPO`) at one resolved ref per request, or from a local checkout (`KIT_LOCAL_ROOT`) for development and tests.
- **Writes:** none. Every tool is annotated `readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false`.

## Endpoints

| Path | What |
| --- | --- |
| `POST /mcp`, `POST /api/mcp` | MCP Streamable HTTP. `GET` and `DELETE` return `405` (no sessions, no standalone SSE stream). |
| `GET /health`, `GET /api/health`, `GET /` | `200` JSON: `{ ok, server, version, repo, source, defaultChannel, authRequired }`. Always public. |

### Channels

The URL picks the default ref for every tool and resource in the connection:

| URL | Serves |
| --- | --- |
| `https://<host>/mcp` | `stable`: the latest `v*` release tag, compared by numeric segments (`v2026.12.10` > `v2026.12.4`). With no `v*` tag, it serves `KIT_DEFAULT_REF`, or `main` when that is unset. |
| `https://<host>/mcp?channel=main` | `main`: the current head of `main`. |
| `https://<host>/mcp?ref=v2026.12.4` | An exact tag, branch or commit SHA. |

Refs must match `^[A-Za-z0-9._/-]{1,128}$` and contain no `..`, `//` or leading `/`. Anything else gets `400`. Tools also take optional `channel` and `ref` arguments that override the URL for one call: a `ref` argument wins over a `channel` argument, and both win over the URL.

Each request resolves one ref and commit SHA up front, and every file in the response is read at that SHA. Results always report the `ref` and `sha` they came from.

## Tools

| Tool | Arguments | Returns |
| --- | --- | --- |
| `kit_catalog` | `channel?`, `ref?` | `release`, `channel`, `ref`, `sha`, `claudeSkills`, `t3Skills`, `prompts`, `workflows`, plus a text summary. |
| `kit_get_skill` | `name`, `surface?` (`auto` \| `claude` \| `t3`), `channel?`, `ref?` | The exact `SKILL.md` markdown and metadata: `name`, `surface`, `path`, `kitVersion`, `skillRev`, `ref`, `sha`. `auto` searches Claude skills first. An unknown name is an error that lists the available skills. |
| `kit_get_prompt` | `name`, `channel?`, `ref?` | The prompt or template text and metadata. An unknown name lists the available prompts. |
| `kit_get_workflow_contract` | `name?`, `channel?`, `ref?` | `workflows/manifest.json`, whole or one workflow: versions, input schemas, outcomes, model profiles. Refs that predate the manifest return `{ workflows: [] }`. |
| `kit_check_updates` | `installedRelease?`, `workflowVersions?` (`{ name: version }`), `channel?`, `ref?` | `upToDate`, `latestRelease`, `latestRef`, `latestSha`, `outdatedWorkflows`, `newWorkflows`, `syncCommand`. `upToDate` is `null` when there was nothing to compare. |

Claude skills come from `claude/skill/SKILL.md` and `claude/skills/*/SKILL.md`. Their frontmatter supplies `name` and `description`, and the `kit-version:` and `skill-rev:` lines in the body supply `kitVersion` and `skillRev`. T3 skills come from `skills/*/SKILL.md`.

Prompts:

| Name | File |
| --- | --- |
| `project-instructions` | `claude/project-instructions.md` |
| `routine-prompt` | `claude/routine-prompt.md` |
| `claude-readme` | `claude/README.md` |
| `launch-presets` | `grokbot/launch-presets.json` |
| `run-brief-template` | `grokbot/run-brief-template.md` |

## Resources

| URI | MIME type |
| --- | --- |
| `kit://catalog` | `application/json` |
| `kit://skills/claude/<name>` | `text/markdown` |
| `kit://skills/t3/<name>` | `text/markdown` |
| `kit://prompts/<name>` | `text/markdown` or `application/json` |
| `kit://workflows/manifest` | `application/json` |

Resources always read at the connection URL's channel or ref.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `KIT_REPO` | `natedog23z/t3-boat-kit` | GitHub repo (`owner/name`) to serve. |
| `GITHUB_TOKEN` | unset | Raises GitHub rate limits and allows a private repo. A fine-grained token with read-only **Contents** access to that one repo is enough. Recommended in production: unauthenticated API calls are limited to 60 an hour per IP. |
| `KIT_DEFAULT_REF` | `main` | What `stable` serves when the repo has no `v*` tag. |
| `KIT_DEFAULT_CHANNEL` | `stable` | Channel used when the URL names none. |
| `KIT_MCP_TOKEN` | unset | When set, `/mcp` requires `Authorization: Bearer <token>` and answers `401` otherwise; the token is compared in constant time. When unset, access is public and read-only. `/health` stays public either way. |
| `KIT_LOCAL_ROOT` | unset | Path to a local `t3-boat-kit` checkout. When set, the server reads files from it and makes no network calls; `channel` and `ref` are echoed back and `sha` is `null`. |

### Caching

Caches are in memory, per warm instance:

- The tag list, the head of `main` and other branch refs are cached for 60 seconds.
- Release tags, commit trees, file contents and catalogs are keyed by commit SHA and cached for 10 minutes.

A cold request costs about three GitHub API calls: the tag list (or the branch head), the commit lookup and the recursive tree. File contents come from `raw.githubusercontent.com`, which does not count against the API rate limit.

## Deploy to Vercel

1. Import the `t3-boat-kit` repo into Vercel as a new project.
2. Set **Root Directory** to `mcp`. Framework preset: **Other**. Leave the build and output settings at their defaults; Vercel builds `api/*.ts` as Node.js functions.
3. Add the environment variables you need, usually `GITHUB_TOKEN` and optionally `KIT_MCP_TOKEN`.
4. Deploy, then check it:

   ```bash
   curl https://<host>/health
   curl -s https://<host>/mcp \
     -H 'Content-Type: application/json' \
     -H 'Accept: application/json, text/event-stream' \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"kit_catalog","arguments":{}}}'
   ```

`vercel.json` rewrites `/mcp` to `/api/mcp`, and both `/health` and `/` to `/api/health`. Query strings pass through, so `/mcp?channel=main` works.

## Connect a client

### Claude custom connector

In Claude, open **Settings → Connectors → Add custom connector** and enter one of these URLs:

- Subscribers: `https://<host>/mcp` (the `stable` channel).
- Kit maintainers testing unreleased changes: `https://<host>/mcp?channel=main`.

To keep both, add two connectors with different names. Custom connectors authenticate with OAuth rather than a static header. If the deployment sets `KIT_MCP_TOKEN`, a client that cannot send `Authorization: Bearer` cannot connect, so serve such clients from a deployment without the token. The kit content is read-only either way.

### Claude Code

```bash
claude mcp add --transport http t3-kit https://<host>/mcp
# with KIT_MCP_TOKEN set on the server:
claude mcp add --transport http t3-kit https://<host>/mcp --header "Authorization: Bearer <token>"
```

### T3 Code

In **Settings → Tools**, add a remote (Streamable HTTP) MCP server named `t3-kit` with the URL `https://<host>/mcp`, or `https://<host>/mcp?channel=main` for `main`. If the server sets `KIT_MCP_TOKEN`, add an `Authorization: Bearer <token>` header.

## Local development

```bash
cd mcp
npm install
KIT_LOCAL_ROOT=.. PORT=8787 npm run dev   # serves this checkout, no network
npm run dev                               # serves GitHub (set GITHUB_TOKEN to raise rate limits)
```

The dev server, `src/dev-server.ts`, runs on `node:http` and routes to the same handlers as the Vercel functions.

```bash
npm run typecheck
npm test          # node --test via tsx, no network
npm run check     # both
```

The tests start real ephemeral HTTP servers. They cover:

- A full MCP JSON-RPC round trip: `initialize`, `tools/list`, all five tools, `resources/list` and `resources/read`.
- Channel and ref routing against a mocked GitHub API, including rejection of invalid refs.
- Tag ordering, TTL caching, and graceful handling of tags that predate `workflows/manifest.json`.
- Bearer-token auth, the health endpoint, CORS, and method handling.
- A smoke test against this repository's own checkout.

## Layout

```
mcp/
  api/mcp.ts          Vercel function: MCP (GET/POST/DELETE/OPTIONS)
  api/health.ts       Vercel function: health JSON
  src/http.ts         Web Standard handlers: auth, CORS, URL channel/ref, stateless transport
  src/server.ts       McpServer: 5 tools + kit:// resources
  src/catalog.ts      Skill/prompt/workflow discovery and frontmatter parsing
  src/source.ts       GitHub and local loaders, ref validation, TTL cache
  src/dev-server.ts   node:http dev server
  tests/              node --test suites
```
