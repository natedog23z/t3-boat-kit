/** HTTP layer: channel/ref query routing, auth, health, CORS and method handling. */
import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { clearCatalogCache } from "../src/catalog.js";
import { isAuthorized } from "../src/http.js";
import { LocalKitSource } from "../src/source.js";
import { INITIALIZE, connectClient, fullKit, mockSource, rpc, sha, textOf, withServer, writeKit } from "./helpers.js";

const MAIN = sha(1);
const V4 = sha(4);
const V5 = sha(5);

function repo() {
  return {
    tags: { "v2026.12.4": V4, "v2026.12.5": V5 },
    branches: { main: MAIN },
    commits: {
      [MAIN]: fullKit({ "versions.json": JSON.stringify({ release: "2026.12.6" }) }),
      [V5]: fullKit({ "versions.json": JSON.stringify({ release: "2026.12.5" }) }),
      [V4]: fullKit({ "versions.json": JSON.stringify({ release: "2026.12.4" }) }),
    },
  };
}

beforeEach(() => clearCatalogCache());

async function catalogAt(url: string, args: Record<string, unknown> = {}) {
  const client = await connectClient(url);
  try {
    const result = await client.callTool({ name: "kit_catalog", arguments: args });
    assert.notEqual(result.isError, true, textOf(result));
    return JSON.parse(textOf(result, 1)) as { channel: string; ref: string; sha: string; release: string };
  } finally {
    await client.close();
  }
}

describe("channel query routing", () => {
  test("?channel=, ?ref= and tool arguments pick the served ref", async () => {
    const { source } = mockSource(repo());
    await withServer(source, async (base) => {
      const stable = await catalogAt(`${base}/mcp`);
      assert.deepEqual([stable.channel, stable.ref, stable.sha, stable.release], ["stable", "v2026.12.5", V5, "2026.12.5"]);

      const explicitStable = await catalogAt(`${base}/mcp?channel=stable`);
      assert.equal(explicitStable.ref, "v2026.12.5");

      const main = await catalogAt(`${base}/api/mcp?channel=main`);
      assert.deepEqual([main.channel, main.ref, main.sha, main.release], ["main", "main", MAIN, "2026.12.6"]);

      const pinned = await catalogAt(`${base}/mcp?ref=v2026.12.4`);
      assert.deepEqual([pinned.channel, pinned.ref, pinned.sha, pinned.release], ["ref", "v2026.12.4", V4, "2026.12.4"]);

      const bySha = await catalogAt(`${base}/mcp?ref=${V4}`);
      assert.equal(bySha.release, "2026.12.4");

      // Tool arguments override the URL default.
      const override = await catalogAt(`${base}/mcp?channel=main`, { channel: "stable" });
      assert.equal(override.ref, "v2026.12.5");
      const refOverride = await catalogAt(`${base}/mcp?ref=v2026.12.4`, { ref: "main" });
      assert.equal(refOverride.sha, MAIN);
    });
  });

  test("invalid ?ref= and ?channel= are rejected with 400", async () => {
    const { source, gh } = mockSource(repo());
    await withServer(source, async (base) => {
      for (const query of ["ref=../etc", "ref=..%2Fetc", "ref=%2Fetc", "ref=a%2F%2Fb", "ref=a%20b", "channel=beta"]) {
        const res = await rpc(`${base}/mcp?${query}`, INITIALIZE);
        assert.equal(res.status, 400, query);
        const body = (await res.json()) as { error: { message: string } };
        assert.match(body.error.message, /Invalid (ref|channel)/, query);
      }
    });
    assert.equal(gh.calls.length, 0);
  });

  test("an invalid ref passed as a tool argument is an isError result", async () => {
    const { source } = mockSource(repo());
    await withServer(source, async (base) => {
      const client = await connectClient(`${base}/mcp`);
      try {
        const result = await client.callTool({ name: "kit_get_skill", arguments: { name: "x", ref: "../etc" } });
        assert.equal(result.isError, true);
        assert.match(textOf(result), /Invalid ref/);
        const unknown = await client.callTool({ name: "kit_catalog", arguments: { ref: "v1999.1.1" } });
        assert.equal(unknown.isError, true);
        assert.match(textOf(unknown), /not found/);
      } finally {
        await client.close();
      }
    });
  });

  test("kit_check_updates reports the channel's latest release and SHA", async () => {
    const { source } = mockSource(repo());
    await withServer(source, async (base) => {
      const client = await connectClient(`${base}/mcp`);
      try {
        const result = await client.callTool({ name: "kit_check_updates", arguments: { installedRelease: "2026.12.4" } });
        const data = result.structuredContent as Record<string, unknown>;
        assert.equal(data.upToDate, false);
        assert.equal(data.latestRelease, "2026.12.5");
        assert.equal(data.latestRef, "v2026.12.5");
        assert.equal(data.latestSha, V5);
        assert.equal(
          data.syncCommand,
          `node ~/t3-workflow/repos/t3-boat-kit/scripts/sync.mjs --ref ${V5} --all (or follow ~/t3-workflow/repos/t3-boat-kit/UPDATE.md to update to ${V5})`,
        );

        const main = await client.callTool({ name: "kit_check_updates", arguments: { installedRelease: "v2026.12.5", channel: "main" } });
        assert.equal((main.structuredContent as Record<string, unknown>).latestRelease, "2026.12.6");
        assert.equal((main.structuredContent as Record<string, unknown>).upToDate, false);

        // installedRef: equal tag or SHA is current, an older tag is behind, a newer tag is ahead (current).
        const refCheck = async (installedRef: string, channel?: string) =>
          (await client.callTool({ name: "kit_check_updates", arguments: { installedRef, ...(channel ? { channel } : {}) } }))
            .structuredContent as Record<string, unknown>;
        assert.equal((await refCheck("v2026.12.5")).refCurrent, true);
        assert.equal((await refCheck(V5)).refCurrent, true);
        assert.equal((await refCheck("v2026.12.6")).refCurrent, true);
        assert.equal((await refCheck("2026.12.6")).refCurrent, true);
        const behind = await refCheck("v2026.12.4");
        assert.equal(behind.refCurrent, false);
        assert.equal(behind.upToDate, false);
        assert.deepEqual(behind.changedAreas, ["kit"]);
        assert.equal(behind.syncCommand, `node ~/t3-workflow/repos/t3-boat-kit/scripts/sync.mjs --ref ${V5} --all (or follow ~/t3-workflow/repos/t3-boat-kit/UPDATE.md to update to ${V5})`);
        // A tag cannot be ordered against a branch: only an exact SHA match counts on main.
        assert.equal((await refCheck("v2026.12.5", "main")).refCurrent, false);
        assert.equal((await refCheck(MAIN, "main")).refCurrent, true);
        // These versions.json files have no repos block.
        assert.deepEqual(behind.latestRepos, { t3boat: null, t3Relay: null, t3Board: null });
      } finally {
        await client.close();
      }
    });
  });
});

describe("bearer token auth", () => {
  test("KIT_MCP_TOKEN requires a matching bearer token", async () => {
    const kit = await writeKit(fullKit());
    try {
      await withServer(
        new LocalKitSource({ root: kit.root }),
        async (base) => {
          const missing = await rpc(`${base}/mcp`, INITIALIZE);
          assert.equal(missing.status, 401);
          assert.match(missing.headers.get("www-authenticate") ?? "", /^Bearer/);

          const wrong = await rpc(`${base}/mcp`, INITIALIZE, { Authorization: "Bearer wrong-token" });
          assert.equal(wrong.status, 401);

          const prefix = await rpc(`${base}/mcp`, INITIALIZE, { Authorization: "Bearer s3cret-tok" });
          assert.equal(prefix.status, 401);

          const ok = await rpc(`${base}/mcp`, INITIALIZE, { Authorization: "Bearer s3cret-token" });
          assert.equal(ok.status, 200);
          const body = (await ok.json()) as { result: { serverInfo: { name: string } } };
          assert.equal(body.result.serverInfo.name, "t3-kit-mcp");

          const client = await connectClient(`${base}/mcp`, { Authorization: "Bearer s3cret-token" });
          const { tools } = await client.listTools();
          assert.equal(tools.length, 5);
          await client.close();

          // Health stays public and reports that auth is required.
          const health = await fetch(`${base}/health`);
          assert.equal(health.status, 200);
          assert.equal(((await health.json()) as { authRequired: boolean }).authRequired, true);
        },
        "s3cret-token",
      );
    } finally {
      await kit.cleanup();
    }
  });

  test("without KIT_MCP_TOKEN access is public", async () => {
    const kit = await writeKit(fullKit());
    try {
      await withServer(new LocalKitSource({ root: kit.root }), async (base) => {
        const res = await rpc(`${base}/mcp`, INITIALIZE);
        assert.equal(res.status, 200);
      });
    } finally {
      await kit.cleanup();
    }
  });

  test("isAuthorized edge cases", () => {
    const req = (auth?: string) => new Request("http://x/mcp", { headers: auth ? { Authorization: auth } : {} });
    assert.equal(isAuthorized(req(), undefined), true);
    assert.equal(isAuthorized(req(), "t"), false);
    assert.equal(isAuthorized(req("Bearer "), "t"), false);
    assert.equal(isAuthorized(req("Basic t"), "t"), false);
    assert.equal(isAuthorized(req("bearer t"), "t"), true);
  });
});

describe("health, CORS and methods", () => {
  test("GET /health and /api/health return the expected JSON", async () => {
    const { source } = mockSource(repo());
    await withServer(source, async (base) => {
      for (const p of ["/health", "/api/health"]) {
        const res = await fetch(`${base}${p}`);
        assert.equal(res.status, 200, p);
        assert.equal(res.headers.get("access-control-allow-origin"), "*");
        const body = (await res.json()) as Record<string, unknown>;
        assert.deepEqual(
          { ok: body.ok, server: body.server, repo: body.repo, defaultChannel: body.defaultChannel, authRequired: body.authRequired },
          { ok: true, server: "t3-kit-mcp", repo: "acme/kit", defaultChannel: "stable", authRequired: false },
        );
      }
    });
  });

  test("OPTIONS preflight returns CORS headers; GET and DELETE on /mcp are 405", async () => {
    const { source } = mockSource(repo());
    await withServer(
      source,
      async (base) => {
        // Preflight is answered without a token.
        const pre = await fetch(`${base}/mcp`, { method: "OPTIONS" });
        assert.equal(pre.status, 204);
        assert.equal(pre.headers.get("access-control-allow-origin"), "*");
        const allowHeaders = pre.headers.get("access-control-allow-headers") ?? "";
        for (const h of ["Content-Type", "Authorization", "Mcp-Session-Id", "Mcp-Protocol-Version"]) {
          assert.ok(allowHeaders.includes(h), h);
        }
        assert.equal(pre.headers.get("access-control-expose-headers"), "Mcp-Session-Id");

        for (const method of ["GET", "DELETE"]) {
          const res = await fetch(`${base}/mcp`, { method, headers: { Authorization: "Bearer tok" } });
          assert.equal(res.status, 405, method);
          assert.equal(res.headers.get("allow"), "POST, OPTIONS");
        }

        // MCP responses carry CORS headers too.
        const res = await rpc(`${base}/mcp`, INITIALIZE, { Authorization: "Bearer tok" });
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("access-control-allow-origin"), "*");
      },
      "tok",
    );
  });
});
