/** Shared test fixtures: a synthetic kit, a mocked GitHub API, and an MCP client. */
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { GitHubKitSource, type KitSource } from "../src/source.js";
import { startDevServer } from "../src/dev-server.js";

export const CLAUDE_SKILL = `---
name: t3-claude-manager
description: >-
  Use when you are a Claude manager project
  for a repo in the T3 Boat workflow.
---
kit-version: 2026.12.4
skill-rev: 11

# T3 Claude manager

Body text.
`;

export const EXTRA_CLAUDE_SKILL = `---
name: claude-helper
description: "A second Claude skill"
---
kit-version: 2026.12.4
skill-rev: 1

# Helper
`;

export const t3Skill = (name: string, description = `T3 skill ${name}`) => `---
name: ${name}
description: >-
  ${description}
---
# ${name}

Steps for ${name}.
`;

export const MANIFEST = {
  schemaVersion: 1,
  workflows: [
    {
      name: "run-epic",
      version: 3,
      description: "Launch an epic",
      inputSchema: { type: "object", properties: { epic: { type: "string" } }, required: ["epic"] },
      outcomes: ["merged", "blocked"],
      modelProfiles: { builder: "default" },
    },
    { name: "save-queue", version: 2, description: "Write queue.json to t3-state" },
  ],
};

export const REPO_PINS = { t3boat: "b".repeat(40), t3Relay: "c".repeat(40), t3Board: "d".repeat(40) };

export const VERSIONS = {
  release: "2026.12.5",
  minVersions: { node: "23.6.0" },
  repos: {
    t3boat: { repo: "acme/t3boat", tag: "unreleased", sha: REPO_PINS.t3boat },
    t3Relay: { repo: "acme/t3-relay", tag: "unreleased", sha: REPO_PINS.t3Relay },
    // Not a 40-char SHA: reported as null and never compared.
    t3Board: { repo: "acme/t3-board", tag: "unreleased", sha: "pending" },
  },
};

/** A kit tree as path → contents. */
export type KitFiles = Record<string, string>;

export function fullKit(overrides: KitFiles = {}): KitFiles {
  return {
    "versions.json": JSON.stringify(VERSIONS),
    "claude/skill/SKILL.md": CLAUDE_SKILL,
    "claude/skills/claude-helper/SKILL.md": EXTRA_CLAUDE_SKILL,
    "claude/project-instructions.md": "# Project instructions\n",
    "claude/routine-prompt.md": "# Routine prompt\n",
    "claude/README.md": "# Claude kit\n",
    "grokbot/launch-presets.json": JSON.stringify({ schemaVersion: 1, presets: {} }),
    "grokbot/run-brief-template.md": "# Run brief\n",
    "skills/local-epic-workflow/SKILL.md": t3Skill("local-epic-workflow"),
    "skills/cloud-epic-workflow/SKILL.md": t3Skill("cloud-epic-workflow"),
    "workflows/manifest.json": JSON.stringify(MANIFEST),
    ...overrides,
  };
}

/** Writes a kit to a temp directory; returns its root and a cleanup function. */
export async function writeKit(files: KitFiles): Promise<{ root: string; cleanup: () => Promise<void> }> {
  const root = await mkdtemp(path.join(tmpdir(), "t3-kit-mcp-"));
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, text);
  }
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

export const sha = (n: number) => n.toString(16).padStart(2, "0").repeat(20);

export interface MockRepo {
  /** tag name → commit SHA */
  tags: Record<string, string>;
  /** branch name → commit SHA */
  branches: Record<string, string>;
  /** commit SHA → files */
  commits: Record<string, KitFiles>;
}

export interface MockGitHub {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  calls: string[];
  count: (pattern: RegExp) => number;
}

/** A fake api.github.com + raw.githubusercontent.com serving `repo`. */
export function mockGitHub(repo: MockRepo, fullName = "acme/kit"): MockGitHub {
  const calls: string[] = [];
  const api = `https://api.github.com/repos/${fullName}`;
  const raw = `https://raw.githubusercontent.com/${fullName}/`;
  const notFound = () => new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
  const resolveRef = (ref: string): string | undefined =>
    repo.commits[ref] ? ref : (repo.tags[ref] ?? repo.branches[ref]);

  const fetchImpl = async (input: string): Promise<Response> => {
    calls.push(input);
    const url = new URL(input);
    if (input.startsWith(`${api}/tags`)) {
      const page = Number(url.searchParams.get("page") ?? "1");
      const all = Object.entries(repo.tags).map(([name, commit]) => ({ name, commit: { sha: commit } }));
      return Response.json(page === 1 ? all : []);
    }
    if (input.startsWith(`${api}/commits/`)) {
      const ref = decodeURIComponent(url.pathname.split("/commits/")[1] ?? "");
      const commit = resolveRef(ref);
      return commit ? new Response(commit) : new Response("{}", { status: 422 });
    }
    if (input.startsWith(`${api}/git/trees/`)) {
      const commit = decodeURIComponent(url.pathname.split("/git/trees/")[1] ?? "");
      const files = repo.commits[commit];
      if (!files) return notFound();
      const tree = new Map<string, "blob" | "tree">();
      for (const file of Object.keys(files)) {
        const parts = file.split("/");
        for (let i = 1; i < parts.length; i++) tree.set(parts.slice(0, i).join("/"), "tree");
        tree.set(file, "blob");
      }
      return Response.json({ sha: commit, truncated: false, tree: [...tree].map(([p, type]) => ({ path: p, type })) });
    }
    if (input.startsWith(raw)) {
      const rest = url.pathname.slice(`/${fullName}/`.length);
      const slash = rest.indexOf("/");
      const commit = decodeURIComponent(rest.slice(0, slash));
      const file = rest.slice(slash + 1).split("/").map(decodeURIComponent).join("/");
      const text = repo.commits[commit]?.[file];
      return text === undefined ? new Response("404: Not Found", { status: 404 }) : new Response(text);
    }
    return notFound();
  };
  return { fetch: fetchImpl, calls, count: (re) => calls.filter((c) => re.test(c)).length };
}

export function mockSource(repo: MockRepo, extra: { now?: () => number; defaultRef?: string } = {}) {
  const gh = mockGitHub(repo);
  const source = new GitHubKitSource({ repo: "acme/kit", fetch: gh.fetch, ...extra });
  return { source, gh };
}

export async function withServer<T>(
  source: KitSource,
  fn: (url: string) => Promise<T>,
  token?: string,
): Promise<T> {
  const dev = await startDevServer({ source, token });
  try {
    return await fn(dev.url);
  } finally {
    await dev.close();
  }
}

export async function connectClient(url: string, headers: Record<string, string> = {}): Promise<Client> {
  const client = new Client({ name: "t3-kit-mcp-tests", version: "0.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  return client;
}

/** POSTs one raw JSON-RPC message. */
export function rpc(url: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(body),
  });
}

export const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw", version: "0" } },
};

export function textOf(result: unknown, index = 0): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  return content[index]?.text ?? "";
}
