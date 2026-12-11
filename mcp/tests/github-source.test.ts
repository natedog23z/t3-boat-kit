/** GitHub loader against a mocked GitHub API: tag ordering, TTL caching, older-tag fallbacks. */
import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { clearCatalogCache, loadCatalog, loadWorkflowManifest, parseFrontmatter } from "../src/catalog.js";
import {
  InvalidRefError,
  LocalKitSource,
  compareReleases,
  createSourceFromEnv,
  latestReleaseTag,
  validateRef,
} from "../src/source.js";
import { fullKit, mockSource, sha } from "./helpers.js";

const MAIN = sha(1);
const V4 = sha(4);
const V10 = sha(10);
const V9 = sha(9);
const OLD = sha(2);

/** v2026.12.10 is the newest release; v2026.12.2 predates workflows/manifest.json. */
function repo() {
  const oldKit = fullKit();
  delete oldKit["workflows/manifest.json"];
  delete oldKit["claude/skills/claude-helper/SKILL.md"];
  return {
    tags: { "v2026.12.4": V4, "v2026.12.10": V10, "v2026.12.9": V9, "v2026.12.2": OLD, "not-a-release": MAIN },
    branches: { main: MAIN },
    commits: {
      [MAIN]: fullKit({ "versions.json": JSON.stringify({ release: "2026.12.11" }) }),
      [V10]: fullKit({ "versions.json": JSON.stringify({ release: "2026.12.10" }) }),
      [V9]: fullKit({ "versions.json": JSON.stringify({ release: "2026.12.9" }) }),
      [V4]: fullKit({ "versions.json": JSON.stringify({ release: "2026.12.4" }) }),
      [OLD]: oldKit,
    },
  };
}

beforeEach(() => clearCatalogCache());

describe("release ordering", () => {
  test("numeric segment comparison: v2026.12.10 > v2026.12.4", () => {
    assert.ok(compareReleases("v2026.12.10", "v2026.12.4") > 0);
    assert.ok(compareReleases("2026.12.4", "2026.12.10") < 0);
    assert.ok(compareReleases("v2027.1.1", "v2026.12.10") > 0);
    assert.equal(compareReleases("v2026.12.4", "2026.12.4"), 0);
  });

  test("latestReleaseTag ignores non-release tags", () => {
    assert.equal(latestReleaseTag(["v2026.12.4", "v2026.12.10", "v2026.12.9", "nightly", "v2026.12.5-rc1"]), "v2026.12.10");
    assert.equal(latestReleaseTag(["nightly"]), undefined);
    assert.equal(latestReleaseTag([]), undefined);
  });
});

describe("GitHubKitSource channel resolution", () => {
  test("stable resolves the latest v* tag, main the branch head", async () => {
    const { source } = mockSource(repo());
    assert.deepEqual(await source.resolve({}), { channel: "stable", ref: "v2026.12.10", sha: V10 });
    assert.deepEqual(await source.resolve({ channel: "stable" }), { channel: "stable", ref: "v2026.12.10", sha: V10 });
    assert.deepEqual(await source.resolve({ channel: "main" }), { channel: "main", ref: "main", sha: MAIN });
  });

  test("explicit refs: tags, SHAs, and a ref winning over channel", async () => {
    const { source, gh } = mockSource(repo());
    assert.deepEqual(await source.resolve({ ref: "v2026.12.4" }), { channel: "ref", ref: "v2026.12.4", sha: V4 });
    assert.deepEqual(await source.resolve({ ref: V9, channel: "main" }), { channel: "ref", ref: V9, sha: V9 });
    // A full SHA needs no lookup.
    assert.equal(gh.count(new RegExp(`/commits/${V9}`)), 0);
    await assert.rejects(source.resolve({ ref: "v9999.1.1" }), InvalidRefError);
  });

  test("stable falls back to KIT_DEFAULT_REF, then main, when there is no v* tag", async () => {
    const r = repo();
    r.tags = { "not-a-release": MAIN } as typeof r.tags;
    r.branches = { main: MAIN, release: V4 } as typeof r.branches;
    const withDefault = mockSource(r, { defaultRef: "release" }).source;
    assert.deepEqual(await withDefault.resolve({}), { channel: "stable", ref: "release", sha: V4 });
    const plain = mockSource(r).source;
    assert.deepEqual(await plain.resolve({}), { channel: "stable", ref: "main", sha: MAIN });
  });

  test("invalid refs are rejected before any network call", async () => {
    const { source, gh } = mockSource(repo());
    for (const bad of ["../etc", "a/../b", "/abs", "a//b", "has space", "x".repeat(129), "semi;colon", "trailing/"]) {
      await assert.rejects(source.resolve({ ref: bad }), InvalidRefError, bad);
    }
    assert.equal(gh.calls.length, 0);
  });
});

describe("GitHubKitSource caching", () => {
  test("tags and main expire after 60s; SHA content stays cached", async () => {
    let now = 1_000_000;
    const { source, gh } = mockSource(repo(), { now: () => now });

    const first = await source.resolve({ channel: "main" });
    await loadCatalog(source, first);
    const afterFirst = gh.calls.length;
    assert.equal(gh.count(/\/commits\/main$/), 1);
    assert.equal(gh.count(/\/git\/trees\//), 1);

    // Within the TTL nothing is fetched again.
    now += 30_000;
    clearCatalogCache();
    await loadCatalog(source, await source.resolve({ channel: "main" }));
    assert.equal(gh.calls.length, afterFirst);

    // After 60s the branch head is re-resolved, but the commit's tree and files are still cached.
    now += 31_000;
    clearCatalogCache();
    await loadCatalog(source, await source.resolve({ channel: "main" }));
    assert.equal(gh.count(/\/commits\/main$/), 2);
    assert.equal(gh.count(/\/git\/trees\//), 1);
    assert.equal(gh.calls.length, afterFirst + 1);

    // The tag list has the same 60s TTL.
    await source.resolve({});
    await source.resolve({});
    assert.equal(gh.count(/\/tags\?/), 1);
    now += 61_000;
    await source.resolve({});
    assert.equal(gh.count(/\/tags\?/), 2);

    // Immutable content expires after 10 minutes.
    now += 10 * 60_000;
    clearCatalogCache();
    await loadCatalog(source, await source.resolve({ channel: "main" }));
    assert.equal(gh.count(/\/git\/trees\//), 2);
  });

  test("a moved main branch is picked up after the TTL", async () => {
    let now = 0;
    const r = repo();
    const { source } = mockSource(r, { now: () => now });
    assert.equal((await source.resolve({ channel: "main" })).sha, MAIN);
    r.branches.main = V9;
    assert.equal((await source.resolve({ channel: "main" })).sha, MAIN);
    now += 60_001;
    assert.equal((await source.resolve({ channel: "main" })).sha, V9);
  });

  test("the catalog of a commit is cached across channels and reports the caller's ref", async () => {
    const r = repo();
    r.branches.main = V10; // main and stable point at the same commit
    const { source, gh } = mockSource(r);
    const stable = await loadCatalog(source, await source.resolve({}));
    const rawReads = gh.count(/raw\.githubusercontent/);
    const main = await loadCatalog(source, await source.resolve({ channel: "main" }));
    assert.equal(gh.count(/raw\.githubusercontent/), rawReads);
    assert.equal(stable.ref, "v2026.12.10");
    assert.equal(main.ref, "main");
    assert.equal(main.sha, V10);
  });
});

describe("older refs", () => {
  test("a tag without workflows/manifest.json returns { workflows: [] }", async () => {
    const { source, gh } = mockSource(repo());
    const resolved = await source.resolve({ ref: "v2026.12.2" });
    const wf = await loadWorkflowManifest(source, resolved);
    assert.equal(wf.present, false);
    assert.deepEqual(wf.manifest, { workflows: [] });
    assert.deepEqual(wf.workflows, []);

    const catalog = await loadCatalog(source, resolved);
    assert.equal(catalog.workflowManifestPresent, false);
    assert.deepEqual(catalog.workflows, []);
    assert.deepEqual(catalog.claudeSkills.map((s) => s.name), ["t3-claude-manager"]);
    // Missing files are known from the tree: no request for the manifest is made.
    assert.equal(gh.count(/workflows\/manifest\.json/), 0);
  });

  test("a file listed in the tree but 404 on the raw host is treated as missing", async () => {
    const r = repo();
    const { source, gh } = mockSource(r);
    const resolved = await source.resolve({ ref: "v2026.12.4" });
    // Prime the tree, then make the raw host 404 for the manifest.
    await source.listDir(resolved, "workflows");
    delete r.commits[V4]!["workflows/manifest.json"];
    const wf = await loadWorkflowManifest(source, resolved);
    assert.equal(wf.present, false);
    assert.equal(gh.count(/workflows\/manifest\.json/), 1);
  });
});

describe("frontmatter and environment", () => {
  test("parses folded, literal and quoted scalars", () => {
    const { frontmatter, body } = parseFrontmatter(
      `---\nname: demo # comment\ndescription: >-\n  line one\n  line two\n\n  para two\nliteral: |\n  a\n  b\nquoted: "x: y"\nsingle: 'it''s'\nnested:\n  - item\n---\nkit-version: 1\n# Body\n`,
    );
    assert.equal(frontmatter.name, "demo");
    assert.equal(frontmatter.description, "line one line two\npara two");
    assert.equal(frontmatter.literal, "a\nb");
    assert.equal(frontmatter.quoted, "x: y");
    assert.equal(frontmatter.single, "it's");
    assert.equal(body, "kit-version: 1\n# Body\n");
  });

  test("validateRef accepts tags, branches and SHAs", () => {
    for (const ok of ["main", "v2026.12.4", "feature/x-y_z", sha(7)]) assert.equal(validateRef(ok), ok);
  });

  test("createSourceFromEnv picks local or GitHub mode", () => {
    assert.ok(createSourceFromEnv({ KIT_LOCAL_ROOT: "." }) instanceof LocalKitSource);
    const gh = createSourceFromEnv({ KIT_REPO: "acme/other", KIT_DEFAULT_CHANNEL: "main" });
    assert.equal(gh.kind, "github");
    assert.equal(gh.repo, "acme/other");
    assert.equal(gh.defaultChannel, "main");
    assert.equal(createSourceFromEnv({}).repo, "natedog23z/t3-boat-kit");
    assert.throws(() => createSourceFromEnv({ KIT_DEFAULT_CHANNEL: "beta" }), InvalidRefError);
  });
});
