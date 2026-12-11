/**
 * Discovers and parses kit content at one resolved ref: Claude skills, T3 skills,
 * named prompts/templates, the workflow manifest and versions.json.
 */
import {
  IMMUTABLE_TTL_MS,
  SourceError,
  TtlCache,
  type KitSource,
  type ResolvedRef,
} from "./source.js";

export type Surface = "claude" | "t3";

export interface SkillEntry {
  name: string;
  description: string;
  surface: Surface;
  path: string;
  kitVersion: string | null;
  skillRev: string | null;
}

export interface PromptEntry {
  name: string;
  path: string;
  mimeType: "text/markdown" | "application/json";
}

export interface WorkflowSummary {
  name: string;
  version: number | string | null;
  description: string | null;
}

export interface WorkflowManifest {
  /** False when the ref predates workflows/manifest.json. */
  present: boolean;
  path: string;
  /** The manifest as stored, or `{ workflows: [] }` when absent. */
  manifest: unknown;
  /** Each workflow's raw entry, keyed by name. */
  entries: Map<string, unknown>;
  workflows: WorkflowSummary[];
}

export interface Catalog {
  source: "github" | "local";
  repo: string;
  channel: ResolvedRef["channel"];
  ref: string;
  sha: string | null;
  release: string | null;
  versions: unknown;
  claudeSkills: SkillEntry[];
  t3Skills: SkillEntry[];
  prompts: PromptEntry[];
  workflows: WorkflowSummary[];
  workflowManifestPresent: boolean;
}

export const PROMPT_PATHS: Readonly<Record<string, string>> = {
  "project-instructions": "claude/project-instructions.md",
  "routine-prompt": "claude/routine-prompt.md",
  "claude-readme": "claude/README.md",
  "launch-presets": "grokbot/launch-presets.json",
  "run-brief-template": "grokbot/run-brief-template.md",
};

export const WORKFLOW_MANIFEST_PATH = "workflows/manifest.json";
export const VERSIONS_PATH = "versions.json";

// ---------------------------------------------------------------------------
// Frontmatter

export interface ParsedMarkdown {
  frontmatter: Record<string, string>;
  body: string;
}

/**
 * Parses YAML frontmatter with top-level scalar keys: plain, quoted, and block
 * scalars (`>`, `>-`, `|`, `|-`). Nested structures are skipped. That covers
 * every SKILL.md in the kit without a YAML dependency.
 */
export function parseFrontmatter(text: string): ParsedMarkdown {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!m) return { frontmatter: {}, body: text };
  const lines = (m[1] ?? "").split(/\r?\n/);
  const frontmatter: Record<string, string> = {};
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const kv = line.match(/^([A-Za-z0-9_-]+):[ \t]*(.*)$/);
    if (!kv) continue;
    const key = kv[1] as string;
    const raw = (kv[2] ?? "").trim();
    const block = raw.match(/^([>|])([+-]?)$/);
    if (block) {
      const collected: string[] = [];
      while (i + 1 < lines.length) {
        const next = lines[i + 1] ?? "";
        if (next.trim() !== "" && !/^\s/.test(next)) break;
        collected.push(next);
        i++;
      }
      const indent = Math.min(
        ...collected.filter((l) => l.trim() !== "").map((l) => l.match(/^\s*/)?.[0].length ?? 0),
      );
      const stripped = collected.map((l) => (l.trim() === "" ? "" : l.slice(indent)));
      let value: string;
      if (block[1] === "|") {
        value = stripped.join("\n");
      } else {
        // Folded: single newlines become spaces, blank lines become newlines.
        value = stripped
          .join("\n")
          .split(/\n{2,}/)
          .map((para) => para.replace(/\n/g, " "))
          .join("\n");
      }
      frontmatter[key] = block[2] === "+" ? value : value.replace(/\s+$/, "");
      continue;
    }
    frontmatter[key] = unquote(raw.replace(/\s+#.*$/, ""));
  }
  return { frontmatter, body: text.slice(m[0].length) };
}

function unquote(value: string): string {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}

/** Reads a `key: value` header line from the start of a skill body (e.g. `kit-version:`). */
export function bodyHeader(body: string, key: string): string | null {
  const re = new RegExp(`^${key.replace(/[-]/g, "\\-")}:[ \\t]*(\\S+)`, "m");
  // Headers sit right after the frontmatter, before the first heading.
  const head = body.split(/^#\s/m)[0] ?? "";
  return head.match(re)?.[1] ?? null;
}

// ---------------------------------------------------------------------------
// Loaders

async function readJson(source: KitSource, resolved: ResolvedRef, filePath: string): Promise<unknown | null> {
  const text = await source.readFile(resolved, filePath);
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new SourceError(`${filePath} at ${resolved.ref} is not valid JSON`);
  }
}

async function loadSkill(
  source: KitSource,
  resolved: ResolvedRef,
  filePath: string,
  surface: Surface,
  fallbackName: string,
): Promise<SkillEntry | null> {
  const text = await source.readFile(resolved, filePath);
  if (text === null) return null;
  const { frontmatter, body } = parseFrontmatter(text);
  return {
    name: frontmatter.name || fallbackName,
    description: frontmatter.description ?? "",
    surface,
    path: filePath,
    kitVersion: surface === "claude" ? bodyHeader(body, "kit-version") : null,
    skillRev: surface === "claude" ? bodyHeader(body, "skill-rev") : null,
  };
}

async function loadSkillDir(
  source: KitSource,
  resolved: ResolvedRef,
  dir: string,
  surface: Surface,
): Promise<SkillEntry[]> {
  const entries = (await source.listDir(resolved, dir)) ?? [];
  const skills = await Promise.all(
    entries
      .filter((e) => e.type === "dir")
      .map((e) => loadSkill(source, resolved, `${dir}/${e.name}/SKILL.md`, surface, e.name)),
  );
  return skills.filter((s): s is SkillEntry => s !== null);
}

export async function loadClaudeSkills(source: KitSource, resolved: ResolvedRef): Promise<SkillEntry[]> {
  const [primary, extra] = await Promise.all([
    loadSkill(source, resolved, "claude/skill/SKILL.md", "claude", "skill"),
    loadSkillDir(source, resolved, "claude/skills", "claude"),
  ]);
  return [...(primary ? [primary] : []), ...extra];
}

export function loadT3Skills(source: KitSource, resolved: ResolvedRef): Promise<SkillEntry[]> {
  return loadSkillDir(source, resolved, "skills", "t3");
}

export async function loadPrompts(source: KitSource, resolved: ResolvedRef): Promise<PromptEntry[]> {
  const found = await Promise.all(
    Object.entries(PROMPT_PATHS).map(async ([name, filePath]) => {
      const slash = filePath.lastIndexOf("/");
      const entries = await source.listDir(resolved, filePath.slice(0, slash));
      const exists = entries?.some((e) => e.type === "file" && e.name === filePath.slice(slash + 1));
      return exists ? promptEntry(name, filePath) : null;
    }),
  );
  return found.filter((p): p is PromptEntry => p !== null);
}

function promptEntry(name: string, filePath: string): PromptEntry {
  return {
    name,
    path: filePath,
    mimeType: filePath.endsWith(".json") ? "application/json" : "text/markdown",
  };
}

export async function loadWorkflowManifest(source: KitSource, resolved: ResolvedRef): Promise<WorkflowManifest> {
  const manifest = await readJson(source, resolved, WORKFLOW_MANIFEST_PATH);
  if (manifest === null) {
    return {
      present: false,
      path: WORKFLOW_MANIFEST_PATH,
      manifest: { workflows: [] },
      entries: new Map(),
      workflows: [],
    };
  }
  const entries = new Map<string, unknown>();
  const list = (manifest as { workflows?: unknown } | null)?.workflows;
  if (Array.isArray(list)) {
    for (const item of list) {
      const name = (item as { name?: unknown; id?: unknown } | null)?.name ?? (item as { id?: unknown } | null)?.id;
      if (typeof name === "string" && name) entries.set(name, item);
    }
  } else if (list && typeof list === "object") {
    for (const [name, item] of Object.entries(list as Record<string, unknown>)) entries.set(name, item);
  }
  const workflows = [...entries].map(([name, item]): WorkflowSummary => {
    const obj = (item && typeof item === "object" ? item : {}) as { version?: unknown; description?: unknown };
    const version =
      typeof obj.version === "number" || typeof obj.version === "string" ? obj.version : null;
    return {
      name,
      version,
      description: typeof obj.description === "string" ? obj.description : null,
    };
  });
  return { present: true, path: WORKFLOW_MANIFEST_PATH, manifest, entries, workflows };
}

export async function loadVersions(source: KitSource, resolved: ResolvedRef): Promise<unknown | null> {
  return readJson(source, resolved, VERSIONS_PATH);
}

const catalogCache = new TtlCache<Catalog>(200);

/** Builds the catalog. Catalogs of an immutable commit SHA are cached for 10 minutes. */
export async function loadCatalog(source: KitSource, resolved: ResolvedRef): Promise<Catalog> {
  const build = async (): Promise<Catalog> => {
    const [versions, claudeSkills, t3Skills, prompts, workflows] = await Promise.all([
      loadVersions(source, resolved),
      loadClaudeSkills(source, resolved),
      loadT3Skills(source, resolved),
      loadPrompts(source, resolved),
      loadWorkflowManifest(source, resolved),
    ]);
    const release = (versions as { release?: unknown } | null)?.release;
    return {
      source: source.kind,
      repo: source.repo,
      channel: resolved.channel,
      ref: resolved.ref,
      sha: resolved.sha,
      release: typeof release === "string" ? release : null,
      versions,
      claudeSkills,
      t3Skills,
      prompts,
      workflows: workflows.workflows,
      workflowManifestPresent: workflows.present,
    };
  };
  if (source.kind !== "github" || resolved.sha === null) return build();
  const cached = await catalogCache.getOrSet(`${source.repo}@${resolved.sha}`, IMMUTABLE_TTL_MS, build);
  // The same commit can be reached through different channels/refs: report the caller's.
  return { ...cached, channel: resolved.channel, ref: resolved.ref };
}

export function clearCatalogCache(): void {
  catalogCache.clear();
}
