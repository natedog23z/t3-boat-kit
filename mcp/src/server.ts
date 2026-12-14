/**
 * The t3-kit-mcp MCP server: five read-only tools and kit:// resources over one KitSource.
 * A fresh server is created per HTTP request (stateless), bound to that request's
 * default channel/ref from the URL; tool arguments may override them per call.
 */
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ReadResourceResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  PROMPT_PATHS,
  loadCatalog,
  loadClaudeSkills,
  loadPrompts,
  loadT3Skills,
  loadVersions,
  loadWorkflowManifest,
  type Catalog,
  type SkillEntry,
  type Surface,
} from "./catalog.js";
import {
  InvalidRefError,
  SourceError,
  compareReleases,
  validateRef,
  type Channel,
  type KitSource,
  type RefSelector,
  type ResolvedRef,
} from "./source.js";

export const SERVER_NAME = "t3-kit-mcp";
export const SERVER_VERSION = "0.1.0";

export interface KitServerOptions {
  source: KitSource;
  /** Defaults from the request URL (`?channel=` / `?ref=`). */
  defaults?: RefSelector;
}

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const channelArg = z
  .enum(["stable", "main"])
  .optional()
  .describe('Release channel: "stable" (latest v* release tag) or "main" (live main branch). Defaults to the connector URL\'s channel.');
const refArg = z
  .string()
  .max(128)
  .optional()
  .describe("Exact tag, branch or commit SHA to read instead of a channel.");

const INSTRUCTIONS = `Read-only access to the t3-boat-kit: Claude skills, T3 skills, prompts/templates and workflow contracts.
Start with kit_catalog to see what exists and which release/ref is being served. Fetch a skill with kit_get_skill, a prompt or template with kit_get_prompt, and workflow input/outcome contracts with kit_get_workflow_contract. Use kit_check_updates to compare an installed release or ref, workflow versions and companion repo SHAs (t3boat, t3-relay, t3-board) against the channel.
Every result names the ref and commit SHA it was read from. Pass channel ("stable" or "main") or ref to override the connector URL's default.`;

/** Companion repos as keyed in versions.json `repos`, and their checkout directory names. */
const REPO_KEYS = ["t3boat", "t3Relay", "t3Board"] as const;
type RepoKey = (typeof REPO_KEYS)[number];
const REPO_DIRS: Record<RepoKey, string> = { t3boat: "t3boat", t3Relay: "t3-relay", t3Board: "t3-board" };
const SHA_RE = /^[0-9a-f]{40}$/;
/** A release tag (`v2026.12.6`, `v1.2`) or a bare dated release (`2026.12.6`). */
const RELEASE_LIKE_RE = /^(?:v\d+(?:\.\d+)*|\d{4}\.\d{2}\.\d+)$/;

/** The pinned companion repo SHAs from versions.json (`null` when missing or not a 40-char SHA). */
function repoPins(versions: unknown): Record<RepoKey, string | null> {
  const repos = (versions as { repos?: Record<string, { sha?: unknown } | undefined> } | null)?.repos;
  const pin = (key: RepoKey) => {
    const value = repos?.[key]?.sha;
    return typeof value === "string" && SHA_RE.test(value) ? value : null;
  };
  return { t3boat: pin("t3boat"), t3Relay: pin("t3Relay"), t3Board: pin("t3Board") };
}

/** Picks the selector for one call: a tool ref wins, then a tool channel, then the URL defaults. */
export function selectRef(defaults: RefSelector, args: { channel?: Channel | undefined; ref?: string | undefined }): RefSelector {
  if (args.ref !== undefined && args.ref !== "") return { ref: args.ref };
  if (args.channel !== undefined) return { channel: args.channel };
  return { channel: defaults.channel, ref: defaults.ref };
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function errorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function describeRef(r: { ref: string; sha: string | null; channel: string }): string {
  const sha = r.sha ? ` @ ${r.sha.slice(0, 12)}` : "";
  return `${r.channel === "ref" ? "ref" : `channel ${r.channel}`} → ${r.ref}${sha}`;
}

/** Runs a tool body, turning ref and source failures into isError results. */
async function guard(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof InvalidRefError || err instanceof SourceError) return errorResult(err.message);
    return errorResult(`Unexpected error: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function catalogSummary(c: Catalog): string {
  const names = (list: { name: string }[]) => (list.length ? list.map((x) => x.name).join(", ") : "(none)");
  return [
    `t3-boat-kit ${c.release ?? "(unknown release)"} — ${describeRef(c)} (${c.repo})`,
    `Claude skills: ${names(c.claudeSkills)}`,
    `T3 skills: ${names(c.t3Skills)}`,
    `Prompts: ${names(c.prompts)}`,
    `Workflows: ${c.workflowManifestPresent ? names(c.workflows) : "(no workflows/manifest.json at this ref)"}`,
  ].join("\n");
}

function catalogJson(c: Catalog): Record<string, unknown> {
  return {
    release: c.release,
    channel: c.channel,
    ref: c.ref,
    sha: c.sha,
    repo: c.repo,
    source: c.source,
    claudeSkills: c.claudeSkills,
    t3Skills: c.t3Skills,
    prompts: c.prompts,
    workflows: c.workflows,
    workflowManifestPresent: c.workflowManifestPresent,
  };
}

async function findSkill(
  source: KitSource,
  resolved: ResolvedRef,
  name: string,
  surface: "auto" | Surface,
): Promise<{ skill: SkillEntry | undefined; available: SkillEntry[] }> {
  // Within each surface, prefer the declared name to a directory alias.
  const match = (skills: SkillEntry[]) =>
    skills.find((s) => s.name === name) ?? skills.find((s) => s.path.split("/").at(-2) === name);
  const claude = surface === "t3" ? [] : await loadClaudeSkills(source, resolved);
  const skill = match(claude);
  if (skill || surface === "claude") return { skill, available: claude };

  const t3 = await loadT3Skills(source, resolved);
  return { skill: match(t3), available: [...claude, ...t3] };
}

export function createKitServer(options: KitServerOptions): McpServer {
  const { source } = options;
  const defaults: RefSelector = options.defaults ?? {};
  if (defaults.ref !== undefined) validateRef(defaults.ref);

  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: INSTRUCTIONS, capabilities: { tools: {}, resources: {} } },
  );

  const resolve = (args: { channel?: Channel | undefined; ref?: string | undefined } = {}) =>
    source.resolve(selectRef(defaults, args));

  // -- Tools ----------------------------------------------------------------

  server.registerTool(
    "kit_catalog",
    {
      title: "Kit catalog",
      description:
        "List the kit's release, resolved channel/ref/SHA, Claude skills, T3 skills, prompts and workflows.",
      inputSchema: { channel: channelArg, ref: refArg },
      annotations: { title: "Kit catalog", ...READ_ONLY },
    },
    (args) =>
      guard(async () => {
        const catalog = await loadCatalog(source, await resolve(args));
        const data = catalogJson(catalog);
        return {
          content: [
            { type: "text", text: catalogSummary(catalog) },
            { type: "text", text: json(data) },
          ],
          structuredContent: data,
        };
      }),
  );

  server.registerTool(
    "kit_get_skill",
    {
      title: "Get skill",
      description:
        "Return a skill's exact SKILL.md markdown and metadata. surface \"auto\" searches Claude skills first, then T3 skills.",
      inputSchema: {
        name: z.string().min(1).max(128).describe("Skill name from kit_catalog (frontmatter name)."),
        surface: z.enum(["auto", "claude", "t3"]).optional().describe('Where to look: "auto" (default), "claude" or "t3".'),
        channel: channelArg,
        ref: refArg,
      },
      annotations: { title: "Get skill", ...READ_ONLY },
    },
    (args) =>
      guard(async () => {
        const resolved = await resolve(args);
        const { skill, available } = await findSkill(source, resolved, args.name, args.surface ?? "auto");
        if (!skill) {
          const list = available.map((s) => `${s.name} (${s.surface})`).join(", ") || "(none)";
          return errorResult(`Skill "${args.name}" not found at ${describeRef(resolved)}. Available skills: ${list}`);
        }
        const markdown = await source.readFile(resolved, skill.path);
        if (markdown === null) return errorResult(`Skill file ${skill.path} disappeared at ${resolved.ref}.`);
        const meta = {
          name: skill.name,
          surface: skill.surface,
          path: skill.path,
          description: skill.description,
          kitVersion: skill.kitVersion,
          skillRev: skill.skillRev,
          channel: resolved.channel,
          ref: resolved.ref,
          sha: resolved.sha,
        };
        return {
          content: [
            { type: "text", text: json(meta) },
            { type: "text", text: markdown },
          ],
          structuredContent: { ...meta, content: markdown },
        };
      }),
  );

  server.registerTool(
    "kit_get_prompt",
    {
      title: "Get prompt or template",
      description: `Return a kit prompt or template by name: ${Object.keys(PROMPT_PATHS).join(", ")}.`,
      inputSchema: {
        name: z.string().min(1).max(128).describe("Prompt name from kit_catalog."),
        channel: channelArg,
        ref: refArg,
      },
      annotations: { title: "Get prompt or template", ...READ_ONLY },
    },
    (args) =>
      guard(async () => {
        const resolved = await resolve(args);
        const prompts = await loadPrompts(source, resolved);
        const prompt = prompts.find((p) => p.name === args.name);
        if (!prompt) {
          const list = prompts.map((p) => p.name).join(", ") || "(none)";
          return errorResult(`Prompt "${args.name}" not found at ${describeRef(resolved)}. Available prompts: ${list}`);
        }
        const text = await source.readFile(resolved, prompt.path);
        if (text === null) return errorResult(`Prompt file ${prompt.path} disappeared at ${resolved.ref}.`);
        const meta = { ...prompt, channel: resolved.channel, ref: resolved.ref, sha: resolved.sha };
        return {
          content: [
            { type: "text", text: json(meta) },
            { type: "text", text },
          ],
          structuredContent: { ...meta, content: text },
        };
      }),
  );

  server.registerTool(
    "kit_get_workflow_contract",
    {
      title: "Get workflow contract",
      description:
        "Return workflows/manifest.json (all workflows, or one by name): versions, input schemas, outcomes and model profiles. Refs that predate the manifest return { workflows: [] }.",
      inputSchema: {
        name: z.string().min(1).max(128).optional().describe("Workflow name; omit for the whole manifest."),
        channel: channelArg,
        ref: refArg,
      },
      annotations: { title: "Get workflow contract", ...READ_ONLY },
    },
    (args) =>
      guard(async () => {
        const resolved = await resolve(args);
        const wf = await loadWorkflowManifest(source, resolved);
        const where = { channel: resolved.channel, ref: resolved.ref, sha: resolved.sha, present: wf.present };
        if (args.name === undefined) {
          const data = { ...where, manifest: wf.manifest };
          const summary = wf.present
            ? `Workflow manifest at ${describeRef(resolved)}: ${wf.workflows.map((w) => `${w.name} v${w.version ?? "?"}`).join(", ") || "(empty)"}`
            : `No ${wf.path} at ${describeRef(resolved)}; returning { workflows: [] }.`;
          return {
            content: [
              { type: "text", text: summary },
              { type: "text", text: json(data) },
            ],
            structuredContent: data,
          };
        }
        const entry = wf.entries.get(args.name);
        if (entry === undefined) {
          const list = wf.workflows.map((w) => w.name).join(", ") || "(none)";
          return errorResult(`Workflow "${args.name}" not found at ${describeRef(resolved)}. Available workflows: ${list}`);
        }
        const data = { ...where, name: args.name, workflow: entry };
        return {
          content: [{ type: "text", text: json(data) }],
          structuredContent: data,
        };
      }),
  );

  server.registerTool(
    "kit_check_updates",
    {
      title: "Check for kit updates",
      description:
        "Compare an installed kit release/ref, local workflow versions and companion repo SHAs (t3boat, t3-relay, t3-board) against the channel's latest. Returns upToDate, latestRelease, latestRef, latestSha, latestRepos, outdatedWorkflows, outdatedRepos, changedAreas and a syncCommand.",
      inputSchema: {
        installedRelease: z.string().max(64).optional().describe('Installed kit release, e.g. "2026.12.4" (versions.json release).'),
        installedRef: z
          .string()
          .max(128)
          .optional()
          .describe('Installed kit tag or commit SHA, e.g. "v2026.12.6" or a 40-char SHA (git describe --tags / git rev-parse HEAD).'),
        workflowVersions: z
          .record(z.string(), z.number())
          .optional()
          .describe('Installed workflow versions by name, e.g. { "run-epic": 3 }.'),
        installedRepos: z
          .object({ t3boat: z.string().max(64).optional(), t3Relay: z.string().max(64).optional(), t3Board: z.string().max(64).optional() })
          .optional()
          .describe("Installed companion repo HEAD SHAs (40-char), keyed like versions.json repos: { t3boat, t3Relay, t3Board }."),
        channel: channelArg,
        ref: refArg,
      },
      annotations: { title: "Check for kit updates", ...READ_ONLY },
    },
    (args) =>
      guard(async () => {
        const resolved = await resolve(args);
        const [versions, wf] = await Promise.all([loadVersions(source, resolved), loadWorkflowManifest(source, resolved)]);
        const rawRelease = (versions as { release?: unknown } | null)?.release;
        const latestRelease = typeof rawRelease === "string" ? rawRelease : null;

        let releaseCurrent: boolean | null = null;
        if (args.installedRelease !== undefined && latestRelease !== null) {
          const installed = args.installedRelease.replace(/^v/, "");
          if (installed === latestRelease) releaseCurrent = true;
          // "unreleased" cannot be ordered against a dated release: treat any difference as an update.
          else if (installed === "unreleased" || latestRelease === "unreleased") releaseCurrent = false;
          else releaseCurrent = compareReleases(installed, latestRelease) >= 0;
        }

        let refCurrent: boolean | null = null;
        if (args.installedRef !== undefined) {
          const installed = args.installedRef.trim();
          if (installed === resolved.ref || (resolved.sha !== null && installed === resolved.sha)) refCurrent = true;
          else if (RELEASE_LIKE_RE.test(installed) && RELEASE_LIKE_RE.test(resolved.ref)) {
            refCurrent = compareReleases(installed, resolved.ref) >= 0;
          } else refCurrent = false;
        }

        const outdatedWorkflows: Array<{ name: string; installed: number; latest: number | string }> = [];
        const newWorkflows: Array<{ name: string; latest: number | string | null }> = [];
        if (args.workflowVersions) {
          for (const [name, installed] of Object.entries(args.workflowVersions)) {
            const latest = wf.workflows.find((w) => w.name === name)?.version;
            if (latest === undefined || latest === null) continue;
            const latestNum = typeof latest === "number" ? latest : Number(latest);
            if (Number.isFinite(latestNum) ? installed < latestNum : String(installed) !== String(latest)) {
              outdatedWorkflows.push({ name, installed, latest });
            }
          }
          for (const w of wf.workflows) {
            if (!(w.name in args.workflowVersions)) newWorkflows.push({ name: w.name, latest: w.version });
          }
        }

        const latestRepos = repoPins(versions);
        const outdatedRepos: Array<{ repo: RepoKey; installed: string; latest: string }> = [];
        for (const key of REPO_KEYS) {
          const installed = args.installedRepos?.[key];
          const latest = latestRepos[key];
          if (installed !== undefined && latest !== null && installed.trim().toLowerCase() !== latest) {
            outdatedRepos.push({ repo: key, installed, latest });
          }
        }

        const changedAreas = [
          ...(releaseCurrent === false || refCurrent === false ? ["kit"] : []),
          ...outdatedRepos.map((r) => REPO_DIRS[r.repo]),
          ...outdatedWorkflows.map((w) => w.name),
          ...newWorkflows.map((w) => w.name),
        ];

        const checked =
          args.installedRelease !== undefined ||
          args.installedRef !== undefined ||
          args.workflowVersions !== undefined ||
          args.installedRepos !== undefined;
        const upToDate = checked
          ? releaseCurrent !== false &&
            refCurrent !== false &&
            outdatedWorkflows.length === 0 &&
            newWorkflows.length === 0 &&
            outdatedRepos.length === 0
          : null;
        const target = resolved.sha ?? `<40-char SHA of ${resolved.ref}>`;
        const syncFlag = resolved.sha
          ? `--ref ${resolved.sha}`
          : resolved.channel
            ? `--channel ${resolved.channel}`
            : `--ref ${resolved.ref}`;
        const syncCommand =
          upToDate === true
            ? null
            : `node ~/t3-workflow/repos/t3-boat-kit/scripts/sync.mjs ${syncFlag} --all (or follow ~/t3-workflow/repos/t3-boat-kit/UPDATE.md to update to ${target})`;

        const data = {
          upToDate,
          installedRelease: args.installedRelease ?? null,
          installedRef: args.installedRef ?? null,
          latestRelease,
          latestRef: resolved.ref,
          latestSha: resolved.sha,
          channel: resolved.channel,
          releaseCurrent,
          refCurrent,
          latestRepos,
          outdatedRepos,
          outdatedWorkflows,
          newWorkflows,
          changedAreas,
          workflowManifestPresent: wf.present,
          syncCommand,
        };
        const summary =
          upToDate === null
            ? `Latest on ${describeRef(resolved)}: release ${latestRelease ?? "(unknown)"}. Pass installedRelease, installedRef, workflowVersions or installedRepos to compare.`
            : upToDate
              ? `Up to date with ${describeRef(resolved)} (release ${latestRelease ?? "(unknown)"}).`
              : `Update available on ${describeRef(resolved)}: release ${latestRelease ?? "(unknown)"}; changed: ${changedAreas.join(", ")}` +
                (outdatedWorkflows.length ? `; outdated workflows: ${outdatedWorkflows.map((w) => `${w.name} ${w.installed}→${w.latest}`).join(", ")}` : "") +
                (newWorkflows.length ? `; new workflows: ${newWorkflows.map((w) => w.name).join(", ")}` : "") +
                (outdatedRepos.length
                  ? `; outdated repos: ${outdatedRepos.map((r) => `${REPO_DIRS[r.repo]} ${r.installed.slice(0, 12)}→${r.latest.slice(0, 12)}`).join(", ")}`
                  : "") +
                `. ${syncCommand}`;
        return {
          content: [
            { type: "text", text: summary },
            { type: "text", text: json(data) },
          ],
          structuredContent: data,
        };
      }),
  );

  // -- Resources -------------------------------------------------------------

  const readText = (uri: URL, mimeType: string, text: string): ReadResourceResult => ({
    contents: [{ uri: uri.href, mimeType, text }],
  });

  server.registerResource(
    "catalog",
    "kit://catalog",
    { title: "Kit catalog", description: "Release, ref, skills, prompts and workflows.", mimeType: "application/json" },
    async (uri) => readText(uri, "application/json", json(catalogJson(await loadCatalog(source, await resolve())))),
  );

  server.registerResource(
    "workflow-manifest",
    "kit://workflows/manifest",
    { title: "Workflow manifest", description: "workflows/manifest.json ({ workflows: [] } before it existed).", mimeType: "application/json" },
    async (uri) => readText(uri, "application/json", json((await loadWorkflowManifest(source, await resolve())).manifest)),
  );

  for (const surface of ["claude", "t3"] as const) {
    const load = surface === "claude" ? loadClaudeSkills : loadT3Skills;
    server.registerResource(
      `${surface}-skill`,
      new ResourceTemplate(`kit://skills/${surface}/{name}`, {
        list: async () => ({
          resources: (await load(source, await resolve())).map((s) => ({
            uri: `kit://skills/${surface}/${encodeURIComponent(s.name)}`,
            name: s.name,
            description: s.description,
            mimeType: "text/markdown",
          })),
        }),
      }),
      { title: `${surface === "claude" ? "Claude" : "T3"} skill`, mimeType: "text/markdown" },
      async (uri, variables) => {
        const name = decodeURIComponent(String(variables.name ?? ""));
        const resolved = await resolve();
        const { skill } = await findSkill(source, resolved, name, surface);
        const text = skill ? await source.readFile(resolved, skill.path) : null;
        if (text === null) throw new Error(`${surface} skill "${name}" not found at ${describeRef(resolved)}`);
        return readText(uri, "text/markdown", text);
      },
    );
  }

  server.registerResource(
    "prompt",
    new ResourceTemplate("kit://prompts/{name}", {
      list: async () => ({
        resources: (await loadPrompts(source, await resolve())).map((p) => ({
          uri: `kit://prompts/${p.name}`,
          name: p.name,
          description: p.path,
          mimeType: p.mimeType,
        })),
      }),
    }),
    { title: "Prompt or template" },
    async (uri, variables) => {
      const name = decodeURIComponent(String(variables.name ?? ""));
      const resolved = await resolve();
      const prompt = (await loadPrompts(source, resolved)).find((p) => p.name === name);
      const text = prompt ? await source.readFile(resolved, prompt.path) : null;
      if (!prompt || text === null) throw new Error(`Prompt "${name}" not found at ${describeRef(resolved)}`);
      return readText(uri, prompt.mimeType, text);
    },
  );

  return server;
}
