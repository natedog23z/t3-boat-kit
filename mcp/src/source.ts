/**
 * Kit content loader.
 *
 * Two implementations share one interface:
 * - GitHubKitSource reads a ref of the kit repo over the GitHub API (production).
 * - LocalKitSource reads a local checkout (dev and deterministic tests, no network).
 *
 * Every request resolves exactly one ref (and commit SHA when known) up front, and
 * all reads for that request go through that resolved ref, so a response never
 * mixes files from two versions of the kit.
 */
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";

export type Channel = "stable" | "main";
export const CHANNELS: readonly Channel[] = ["stable", "main"];

export interface RefSelector {
  channel?: Channel | undefined;
  ref?: string | undefined;
}

export interface ResolvedRef {
  /** The channel the caller asked for, or "ref" when an explicit ref was given. */
  channel: Channel | "ref";
  /** Human-readable ref: a tag, branch or SHA. */
  ref: string;
  /** 40-char commit SHA, or null when it cannot be known (local checkouts). */
  sha: string | null;
}

export interface DirEntry {
  name: string;
  type: "file" | "dir";
}

export interface KitSource {
  readonly kind: "github" | "local";
  /** Display label of the content origin: "owner/repo" or "local". */
  readonly repo: string;
  readonly defaultChannel: Channel;
  resolve(selector: RefSelector): Promise<ResolvedRef>;
  /** File contents at the resolved ref, or null when the file does not exist there. */
  readFile(resolved: ResolvedRef, filePath: string): Promise<string | null>;
  /** Directory entries at the resolved ref, or null when the directory does not exist there. */
  listDir(resolved: ResolvedRef, dirPath: string): Promise<DirEntry[] | null>;
}

export class InvalidRefError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidRefError";
  }
}

export class SourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SourceError";
  }
}

const REF_RE = /^[A-Za-z0-9._/-]{1,128}$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const RELEASE_TAG_RE = /^v\d+(?:\.\d+)*$/;

/** Throws InvalidRefError unless `ref` is a safe tag, branch or SHA name. */
export function validateRef(ref: string): string {
  if (
    !REF_RE.test(ref) ||
    ref.includes("..") ||
    ref.includes("//") ||
    ref.startsWith("/") ||
    ref.endsWith("/")
  ) {
    throw new InvalidRefError(
      `Invalid ref "${ref.slice(0, 140)}": use a tag, branch or commit SHA matching ^[A-Za-z0-9._/-]{1,128}$ without "..", "//" or a leading "/".`,
    );
  }
  return ref;
}

export function parseChannel(value: string | null | undefined): Channel | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  if (value === "stable" || value === "main") return value;
  throw new InvalidRefError(`Invalid channel "${value.slice(0, 40)}": use "stable" or "main".`);
}

/** Kit-relative file paths are fixed by this server, but guard them anyway. */
function assertSafePath(filePath: string): void {
  if (
    filePath === "" ||
    filePath.startsWith("/") ||
    filePath.split("/").some((part) => part === ".." || part === "." || part === "")
  ) {
    throw new SourceError(`Unsafe kit path "${filePath}"`);
  }
}

/** Compares release tags/versions by numeric segments: v2026.12.10 > v2026.12.4. */
export function compareReleases(a: string, b: string): number {
  const pa = a.replace(/^v/, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Latest `v*` release tag by numeric segments, or undefined when there is none. */
export function latestReleaseTag(tags: readonly string[]): string | undefined {
  return tags.filter((t) => RELEASE_TAG_RE.test(t)).sort(compareReleases).at(-1);
}

// ---------------------------------------------------------------------------
// TTL cache

export class TtlCache<V> {
  private readonly entries = new Map<string, { value: V; expires: number }>();
  private readonly inflight = new Map<string, Promise<V>>();

  constructor(
    private readonly maxEntries = 1000,
    private readonly now: () => number = Date.now,
  ) {}

  get(key: string): V | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    if (hit.expires <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return hit.value;
  }

  set(key: string, value: V, ttlMs: number): void {
    this.entries.delete(key);
    this.entries.set(key, { value, expires: this.now() + ttlMs });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  /**
   * Returns the cached value, or computes, caches and returns it. Concurrent
   * callers for the same key share one computation. Failures are not cached.
   */
  async getOrSet(key: string, ttlMs: number, compute: () => Promise<V>): Promise<V> {
    const hit = this.get(key);
    if (hit !== undefined) return hit;
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const promise = compute().then((value) => {
      this.set(key, value, ttlMs);
      return value;
    });
    this.inflight.set(key, promise);
    try {
      return await promise;
    } finally {
      this.inflight.delete(key);
    }
  }

  clear(): void {
    this.entries.clear();
    this.inflight.clear();
  }
}

export const MUTABLE_TTL_MS = 60_000;
export const IMMUTABLE_TTL_MS = 10 * 60_000;

// ---------------------------------------------------------------------------
// GitHub source

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface GitHubKitSourceOptions {
  repo?: string;
  token?: string | undefined;
  /** Fallback ref for `stable` when the repo has no `v*` tag. Defaults to "main". */
  defaultRef?: string | undefined;
  defaultChannel?: Channel;
  fetch?: FetchLike;
  apiBase?: string;
  rawBase?: string;
  now?: () => number;
}

interface TreeIndex {
  files: Set<string>;
  dirs: Map<string, DirEntry[]>;
}

export class GitHubKitSource implements KitSource {
  readonly kind = "github" as const;
  readonly repo: string;
  readonly defaultChannel: Channel;
  private readonly token: string | undefined;
  private readonly defaultRef: string;
  private readonly fetchImpl: FetchLike;
  private readonly apiBase: string;
  private readonly rawBase: string;
  private readonly cache: TtlCache<unknown>;

  constructor(options: GitHubKitSourceOptions = {}) {
    const repo = options.repo ?? "natedog23z/t3-boat-kit";
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
      throw new SourceError(`Invalid KIT_REPO "${repo}": use owner/name.`);
    }
    this.repo = repo;
    this.token = options.token || undefined;
    this.defaultRef = validateRef(options.defaultRef || "main");
    this.defaultChannel = options.defaultChannel ?? "stable";
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.apiBase = (options.apiBase ?? "https://api.github.com").replace(/\/$/, "");
    this.rawBase = (options.rawBase ?? "https://raw.githubusercontent.com").replace(/\/$/, "");
    this.cache = new TtlCache<unknown>(2000, options.now);
  }

  async resolve(selector: RefSelector): Promise<ResolvedRef> {
    if (selector.ref !== undefined) {
      const ref = validateRef(selector.ref);
      return { channel: "ref", ref, sha: await this.resolveSha(ref) };
    }
    const channel = selector.channel ?? this.defaultChannel;
    if (channel === "main") {
      return { channel, ref: "main", sha: await this.resolveSha("main") };
    }
    const tag = latestReleaseTag(await this.listTags());
    const ref = tag ?? this.defaultRef;
    return { channel, ref, sha: await this.resolveSha(ref) };
  }

  async readFile(resolved: ResolvedRef, filePath: string): Promise<string | null> {
    assertSafePath(filePath);
    const commit = resolved.sha ?? resolved.ref;
    const index = await this.tree(commit, resolved.sha !== null);
    if (!index.files.has(filePath)) return null;
    const key = `file:${commit}:${filePath}`;
    const ttl = resolved.sha ? IMMUTABLE_TTL_MS : MUTABLE_TTL_MS;
    return (await this.cache.getOrSet(key, ttl, async () => {
      // raw.githubusercontent.com does not count against the REST API rate limit.
      const url = `${this.rawBase}/${this.repo}/${encodeURIComponent(commit)}/${filePath
        .split("/")
        .map(encodeURIComponent)
        .join("/")}`;
      const res = await this.request(url, "application/vnd.github.raw");
      if (res.status === 404) return null;
      await this.assertOk(res, `read ${filePath}`);
      return await res.text();
    })) as string | null;
  }

  async listDir(resolved: ResolvedRef, dirPath: string): Promise<DirEntry[] | null> {
    assertSafePath(dirPath);
    const index = await this.tree(resolved.sha ?? resolved.ref, resolved.sha !== null);
    return index.dirs.get(dirPath) ?? null;
  }

  /** Tag names, cached for 60 seconds. */
  async listTags(): Promise<string[]> {
    return (await this.cache.getOrSet("tags", MUTABLE_TTL_MS, async () => {
      const names: string[] = [];
      for (let page = 1; page <= 5; page++) {
        const res = await this.request(
          `${this.apiBase}/repos/${this.repo}/tags?per_page=100&page=${page}`,
          "application/vnd.github+json",
        );
        await this.assertOk(res, "list tags");
        const batch = (await res.json()) as Array<{ name?: unknown }>;
        for (const t of batch) if (typeof t.name === "string") names.push(t.name);
        if (batch.length < 100) break;
      }
      return names;
    })) as string[];
  }

  private async resolveSha(ref: string): Promise<string> {
    if (SHA_RE.test(ref)) return ref;
    // Release tags are treated as immutable; branches and anything else are mutable.
    const ttl = RELEASE_TAG_RE.test(ref) ? IMMUTABLE_TTL_MS : MUTABLE_TTL_MS;
    return (await this.cache.getOrSet(`sha:${ref}`, ttl, async () => {
      const res = await this.request(
        `${this.apiBase}/repos/${this.repo}/commits/${encodeURIComponent(ref)}`,
        "application/vnd.github.sha",
      );
      if (res.status === 404 || res.status === 422) {
        throw new InvalidRefError(`Ref "${ref}" was not found in ${this.repo}.`);
      }
      await this.assertOk(res, `resolve ref ${ref}`);
      const sha = (await res.text()).trim();
      if (!SHA_RE.test(sha)) throw new SourceError(`GitHub returned an unexpected SHA for ${ref}`);
      return sha;
    })) as string;
  }

  private async tree(commit: string, immutable: boolean): Promise<TreeIndex> {
    const ttl = immutable ? IMMUTABLE_TTL_MS : MUTABLE_TTL_MS;
    return (await this.cache.getOrSet(`tree:${commit}`, ttl, async () => {
      const res = await this.request(
        `${this.apiBase}/repos/${this.repo}/git/trees/${encodeURIComponent(commit)}?recursive=1`,
        "application/vnd.github+json",
      );
      await this.assertOk(res, `read tree ${commit}`);
      const body = (await res.json()) as {
        tree?: Array<{ path?: unknown; type?: unknown }>;
        truncated?: boolean;
      };
      const files = new Set<string>();
      const dirs = new Map<string, DirEntry[]>();
      dirs.set("", []);
      for (const item of body.tree ?? []) {
        if (typeof item.path !== "string") continue;
        const type = item.type === "tree" ? "dir" : item.type === "blob" ? "file" : null;
        if (!type) continue;
        if (type === "file") files.add(item.path);
        else if (!dirs.has(item.path)) dirs.set(item.path, []);
        const slash = item.path.lastIndexOf("/");
        const parent = slash === -1 ? "" : item.path.slice(0, slash);
        const name = item.path.slice(slash + 1);
        let entries = dirs.get(parent);
        if (!entries) {
          entries = [];
          dirs.set(parent, entries);
        }
        entries.push({ name, type });
      }
      for (const entries of dirs.values()) entries.sort((a, b) => a.name.localeCompare(b.name));
      return { files, dirs } satisfies TreeIndex;
    })) as TreeIndex;
  }

  private request(url: string, accept: string): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: accept,
      "User-Agent": "t3-kit-mcp",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    return this.fetchImpl(url, { headers });
  }

  private async assertOk(res: Response, what: string): Promise<void> {
    if (res.ok) return;
    const remaining = res.headers.get("x-ratelimit-remaining");
    const hint =
      (res.status === 403 || res.status === 429) && remaining === "0"
        ? " (GitHub rate limit reached; set GITHUB_TOKEN to raise it)"
        : "";
    throw new SourceError(`GitHub ${what} failed: HTTP ${res.status}${hint}`);
  }
}

// ---------------------------------------------------------------------------
// Local filesystem source

export interface LocalKitSourceOptions {
  root: string;
  defaultChannel?: Channel;
}

export class LocalKitSource implements KitSource {
  readonly kind = "local" as const;
  readonly repo = "local";
  readonly defaultChannel: Channel;
  private readonly root: string;

  constructor(options: LocalKitSourceOptions) {
    this.root = path.resolve(options.root);
    this.defaultChannel = options.defaultChannel ?? "stable";
  }

  /** A local checkout has one version: channel and ref are echoed, never fetched. */
  async resolve(selector: RefSelector): Promise<ResolvedRef> {
    if (selector.ref !== undefined) {
      return { channel: "ref", ref: validateRef(selector.ref), sha: null };
    }
    const channel = selector.channel ?? this.defaultChannel;
    return { channel, ref: "local", sha: null };
  }

  async readFile(_resolved: ResolvedRef, filePath: string): Promise<string | null> {
    try {
      return await readFile(this.abs(filePath), "utf8");
    } catch (err) {
      if (isMissing(err)) return null;
      throw err;
    }
  }

  async listDir(_resolved: ResolvedRef, dirPath: string): Promise<DirEntry[] | null> {
    const abs = this.abs(dirPath);
    try {
      if (!(await stat(abs)).isDirectory()) return null;
      const entries = await readdir(abs, { withFileTypes: true });
      return entries
        .filter((e) => (e.isFile() || e.isDirectory()) && !e.name.startsWith("."))
        .map((e): DirEntry => ({ name: e.name, type: e.isDirectory() ? "dir" : "file" }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch (err) {
      if (isMissing(err)) return null;
      throw err;
    }
  }

  private abs(filePath: string): string {
    assertSafePath(filePath);
    const abs = path.resolve(this.root, filePath);
    if (!abs.startsWith(this.root + path.sep)) throw new SourceError(`Unsafe kit path "${filePath}"`);
    return abs;
  }
}

function isMissing(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

// ---------------------------------------------------------------------------
// Environment wiring

export interface SourceEnv {
  KIT_REPO?: string | undefined;
  GITHUB_TOKEN?: string | undefined;
  KIT_DEFAULT_REF?: string | undefined;
  KIT_LOCAL_ROOT?: string | undefined;
  KIT_DEFAULT_CHANNEL?: string | undefined;
}

export function createSourceFromEnv(env: SourceEnv = process.env): KitSource {
  const defaultChannel = parseChannel(env.KIT_DEFAULT_CHANNEL) ?? "stable";
  if (env.KIT_LOCAL_ROOT) {
    return new LocalKitSource({ root: env.KIT_LOCAL_ROOT, defaultChannel });
  }
  return new GitHubKitSource({
    repo: env.KIT_REPO || undefined,
    token: env.GITHUB_TOKEN,
    defaultRef: env.KIT_DEFAULT_REF,
    defaultChannel,
  });
}
