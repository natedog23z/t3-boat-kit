/** Full MCP Streamable HTTP round trip against a real ephemeral HTTP server (local kit source). */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { startDevServer } from "../src/dev-server.js";
import { LocalKitSource } from "../src/source.js";
import { CLAUDE_SKILL, MANIFEST, REPO_PINS, connectClient, fullKit, textOf, writeKit } from "./helpers.js";

const resourceText = (r: { contents: object[] }) => String((r.contents[0] as { text?: unknown } | undefined)?.text ?? "");

const PROMPTS = {
  "claude-readme": "# Claude kit\n",
  "project-instructions": "# Project instructions\n",
  "routine-prompt": "# Routine prompt\n",
};

const TOOL_NAMES = ["kit_catalog", "kit_check_updates", "kit_get_prompt", "kit_get_skill", "kit_get_workflow_contract"];

describe("MCP round trip (local kit)", () => {
  let cleanup: () => Promise<void>;
  let close: () => Promise<void>;
  let client: Client;
  let source: LocalKitSource;

  before(async () => {
    const kit = await writeKit(fullKit());
    cleanup = kit.cleanup;
    source = new LocalKitSource({ root: kit.root });
    const dev = await startDevServer({ source });
    close = dev.close;
    client = await connectClient(`${dev.url}/mcp`);
  });

  after(async () => {
    await client?.close();
    await close?.();
    await cleanup?.();
  });

  test("initialize reports server info and capabilities", () => {
    assert.deepEqual(client.getServerVersion(), { name: "t3-kit-mcp", version: "0.1.0" });
    const caps = client.getServerCapabilities();
    assert.ok(caps?.tools);
    assert.ok(caps?.resources);
    assert.match(client.getInstructions() ?? "", /kit_catalog/);
  });

  test("tools/list returns the five read-only tools", async () => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), TOOL_NAMES);
    for (const tool of tools) {
      assert.equal(tool.annotations?.readOnlyHint, true, tool.name);
      assert.equal(tool.annotations?.destructiveHint, false, tool.name);
      assert.equal(tool.annotations?.idempotentHint, true, tool.name);
      assert.equal(tool.annotations?.openWorldHint, false, tool.name);
    }
  });

  test("kit_catalog lists skills, prompts and workflows", async () => {
    const result = await client.callTool({ name: "kit_catalog", arguments: {} });
    assert.notEqual(result.isError, true);
    assert.match(textOf(result, 0), /2026\.12\.5/);
    const data = JSON.parse(textOf(result, 1));
    assert.equal(data.release, "2026.12.5");
    assert.equal(data.channel, "stable");
    assert.deepEqual(data.claudeSkills.map((s: { name: string }) => s.name), ["t3-claude-manager", "claude-helper"]);
    assert.equal(data.claudeSkills[0].kitVersion, "2026.12.4");
    assert.equal(data.claudeSkills[0].skillRev, "13");
    assert.equal(data.claudeSkills[0].description, "Use when you are a Claude manager project for a repo in the T3 Boat workflow.");
    assert.deepEqual(data.t3Skills.map((s: { name: string }) => s.name).sort(), ["mac-browser-computer-use"]);
    assert.deepEqual(
      data.prompts.map((p: { name: string }) => p.name).sort(),
      Object.keys(PROMPTS),
    );
    assert.deepEqual(data.workflows.map((w: { name: string; version: number }) => [w.name, w.version]), [
      ["run-epic", 6],
      ["run-swarm", 3],
      ["save-queue", 2],
    ]);
    assert.deepEqual(result.structuredContent, data);
  });

  test("kit_get_skill returns exact markdown and metadata", async () => {
    const result = await client.callTool({ name: "kit_get_skill", arguments: { name: "t3-claude-manager" } });
    assert.notEqual(result.isError, true);
    const meta = JSON.parse(textOf(result, 0));
    assert.equal(meta.surface, "claude");
    assert.equal(meta.path, "claude/skill/SKILL.md");
    assert.equal(meta.kitVersion, "2026.12.4");
    assert.equal(meta.skillRev, "13");
    assert.equal(meta.ref, "local");
    assert.equal(textOf(result, 1), CLAUDE_SKILL);

    const t3 = await client.callTool({ name: "kit_get_skill", arguments: { name: "mac-browser-computer-use", surface: "t3" } });
    assert.equal(JSON.parse(textOf(t3, 0)).surface, "t3");
    assert.match(textOf(t3, 1), /Steps for mac-browser-computer-use/);

    // surface "claude" does not search T3 skills.
    const wrongSurface = await client.callTool({ name: "kit_get_skill", arguments: { name: "mac-browser-computer-use", surface: "claude" } });
    assert.equal(wrongSurface.isError, true);
  });

  test("auto only reads T3 skills after a Claude miss", async (t) => {
    const lists = t.mock.method(source, "listDir");
    const reads = t.mock.method(source, "readFile");
    const lookup = (name: string) => client.callTool({ name: "kit_get_skill", arguments: { name, surface: "auto" } });
    const manager = await lookup("t3-claude-manager");
    assert.equal(textOf(manager, 1), CLAUDE_SKILL);
    assert.ok(!lists.mock.calls.some(({ arguments: [, dir] }) => dir === "skills"));
    assert.ok(!reads.mock.calls.some(({ arguments: [, file] }) => file.startsWith("skills/")));

    const t3 = await lookup("mac-browser-computer-use");
    assert.equal(JSON.parse(textOf(t3, 0)).surface, "t3");
    assert.ok(lists.mock.calls.some(({ arguments: [, dir] }) => dir === "skills"));
  });

  test("kit_get_skill on an unknown name lists available skills", async () => {
    const result = await client.callTool({ name: "kit_get_skill", arguments: { name: "no-such-skill" } });
    assert.equal(result.isError, true);
    const text = textOf(result);
    assert.match(text, /not found/);
    for (const name of ["t3-claude-manager", "claude-helper", "mac-browser-computer-use"]) {
      assert.ok(text.includes(name), `error lists ${name}`);
    }
  });

  test("kit_get_prompt returns all three Claude prompts as Markdown", async () => {
    for (const [name, text] of Object.entries(PROMPTS)) {
      const result = await client.callTool({ name: "kit_get_prompt", arguments: { name } });
      assert.equal(JSON.parse(textOf(result, 0)).mimeType, "text/markdown");
      assert.equal(textOf(result, 1), text);
    }

    const missing = await client.callTool({ name: "kit_get_prompt", arguments: { name: "nope" } });
    assert.equal(missing.isError, true);
    for (const name of Object.keys(PROMPTS)) assert.ok(textOf(missing).includes(name), name);
  });

  test("kit_get_workflow_contract returns the manifest or one workflow", async () => {
    const all = await client.callTool({ name: "kit_get_workflow_contract", arguments: {} });
    const data = JSON.parse(textOf(all, 1));
    assert.equal(data.present, true);
    assert.deepEqual(data.manifest, MANIFEST);

    const one = await client.callTool({ name: "kit_get_workflow_contract", arguments: { name: "run-epic" } });
    const wf = JSON.parse(textOf(one, 0));
    assert.deepEqual(wf.workflow, MANIFEST.workflows[0]);
    assert.deepEqual(wf.workflow.inputSchema.required, ["epic"]);

    const missing = await client.callTool({ name: "kit_get_workflow_contract", arguments: { name: "nope" } });
    assert.equal(missing.isError, true);
    assert.match(textOf(missing), /run-epic, run-swarm, save-queue/);
  });

  test("kit_check_updates compares release and workflow versions", async () => {
    const stale = await client.callTool({
      name: "kit_check_updates",
      arguments: { installedRelease: "2026.12.4", workflowVersions: { "run-epic": 5, "run-swarm": 2, "save-queue": 2 } },
    });
    const s = stale.structuredContent as Record<string, unknown>;
    assert.equal(s.upToDate, false);
    assert.equal(s.latestRelease, "2026.12.5");
    assert.equal(s.latestRef, "local");
    assert.deepEqual(s.outdatedWorkflows, [
      { name: "run-epic", installed: 5, latest: 6 },
      { name: "run-swarm", installed: 2, latest: 3 },
    ]);
    assert.match(String(s.syncCommand), /UPDATE\.md/);

    const current = await client.callTool({
      name: "kit_check_updates",
      arguments: { installedRelease: "2026.12.5", workflowVersions: { "run-epic": 6, "run-swarm": 3, "save-queue": 2 } },
    });
    const c = current.structuredContent as Record<string, unknown>;
    assert.equal(c.upToDate, true);
    assert.deepEqual(c.outdatedWorkflows, []);
    assert.equal(c.syncCommand, null);

    const missingWorkflow = await client.callTool({
      name: "kit_check_updates",
      arguments: { installedRelease: "2026.12.5", workflowVersions: { "run-epic": 6, "run-swarm": 3 } },
    });
    const m = missingWorkflow.structuredContent as Record<string, unknown>;
    assert.equal(m.upToDate, false);
    assert.deepEqual(m.newWorkflows, [{ name: "save-queue", latest: 2 }]);

    const nothing = await client.callTool({ name: "kit_check_updates", arguments: {} });
    assert.equal((nothing.structuredContent as Record<string, unknown>).upToDate, null);
  });

  test("kit_check_updates tracks companion repos, the installed ref and changed areas", async () => {
    const base = await client.callTool({ name: "kit_check_updates", arguments: {} });
    const b = base.structuredContent as Record<string, unknown>;
    assert.deepEqual(b.latestRepos, { t3boat: REPO_PINS.t3boat, t3Relay: REPO_PINS.t3Relay, t3Board: null });
    assert.equal(b.refCurrent, null);
    assert.deepEqual(b.outdatedRepos, []);
    assert.deepEqual(b.changedAreas, []);
    assert.equal(b.upToDate, null);
    assert.match(String(b.syncCommand), /sync\.mjs .* --all \(or follow/);

    const oldRelay = "e".repeat(40);
    const drifted = await client.callTool({
      name: "kit_check_updates",
      arguments: {
        installedRef: "local",
        installedRepos: { t3boat: REPO_PINS.t3boat, t3Relay: oldRelay, t3Board: "f".repeat(40) },
        workflowVersions: { "run-epic": 2 },
      },
    });
    const d = drifted.structuredContent as Record<string, unknown>;
    assert.equal(d.refCurrent, true, "installedRef equal to the served ref is current");
    // t3Board has no valid pin, so it is never reported as outdated.
    assert.deepEqual(d.outdatedRepos, [{ repo: "t3Relay", installed: oldRelay, latest: REPO_PINS.t3Relay }]);
    assert.deepEqual(d.changedAreas, ["t3-relay", "run-epic", "run-swarm", "save-queue"]);
    assert.equal(d.upToDate, false);
    assert.match(textOf(drifted), /outdated repos: t3-relay eeeeeeeeeeee→cccccccccccc/);
    assert.match(String(d.syncCommand), /--all/);

    const reposOnly = await client.callTool({
      name: "kit_check_updates",
      arguments: { installedRepos: { t3boat: REPO_PINS.t3boat, t3Relay: REPO_PINS.t3Relay } },
    });
    const r = reposOnly.structuredContent as Record<string, unknown>;
    assert.equal(r.upToDate, true, "installedRepos alone is enough to compare");
    assert.equal(r.syncCommand, null);

    const otherRef = await client.callTool({ name: "kit_check_updates", arguments: { installedRef: "a".repeat(40) } });
    const o = otherRef.structuredContent as Record<string, unknown>;
    assert.equal(o.refCurrent, false);
    assert.deepEqual(o.changedAreas, ["kit"]);
    assert.equal(o.upToDate, false);
  });

  test("resources/list and resources/read serve every kit:// resource", async () => {
    const { resources } = await client.listResources();
    const uris = resources.map((r) => r.uri).sort();
    assert.deepEqual(uris, [
      "kit://catalog",
      "kit://prompts/claude-readme",
      "kit://prompts/project-instructions",
      "kit://prompts/routine-prompt",
      "kit://skills/claude/claude-helper",
      "kit://skills/claude/t3-claude-manager",
      "kit://skills/t3/mac-browser-computer-use",
      "kit://workflows/manifest",
    ]);

    const catalog = await client.readResource({ uri: "kit://catalog" });
    assert.equal(catalog.contents[0]?.mimeType, "application/json");
    assert.equal(JSON.parse(resourceText(catalog)).release, "2026.12.5");

    const skill = await client.readResource({ uri: "kit://skills/claude/t3-claude-manager" });
    assert.equal(skill.contents[0]?.mimeType, "text/markdown");
    assert.equal(resourceText(skill), CLAUDE_SKILL);

    const t3 = await client.readResource({ uri: "kit://skills/t3/mac-browser-computer-use" });
    assert.match(resourceText(t3), /Steps for mac-browser-computer-use/);

    for (const [name, text] of Object.entries(PROMPTS)) {
      const prompt = await client.readResource({ uri: `kit://prompts/${name}` });
      assert.equal(prompt.contents[0]?.mimeType, "text/markdown");
      assert.equal(resourceText(prompt), text);
    }

    const manifest = await client.readResource({ uri: "kit://workflows/manifest" });
    assert.deepEqual(JSON.parse(resourceText(manifest)), MANIFEST);

    await assert.rejects(client.readResource({ uri: "kit://skills/t3/no-such-skill" }), /not found/);
  });
});

describe("MCP round trip against this repository's own checkout", () => {
  test("Mission shares the SWARM file but every contract is addressable and versioned separately", async () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
    const dev = await startDevServer({ source: new LocalKitSource({ root: repoRoot }) });
    const client = await connectClient(`${dev.url}/mcp`);
    try {
      const names = ["run-mission", "mission-wave", "mission-control", "mission-reconcile"];
      const contracts = await Promise.all(names.map(async (name) => {
        const response = await client.callTool({ name: "kit_get_workflow_contract", arguments: { name } });
        const { workflow } = JSON.parse(textOf(response, 0));
        assert.equal(workflow.name, name);
        assert.equal(workflow.version, name === "run-mission" || name === "mission-wave" ? 2 : 1);
        assert.equal(workflow.file, "workflows/run-swarm.ts");
        return workflow;
      }));
      const [mission, wave, control] = contracts;
      assert.deepEqual(mission.output.outcome.enum, ["complete", "blocked", "incomplete", "cancelled"]);
      for (const field of ["missionId", "briefSha", "deadlineAt", "maxVmMinutes", "acceptanceCriteria"]) {
        assert.equal(mission.input[field]?.required, true, field);
      }
      assert.equal(mission.modelConfig.worker, "claude-opus-5-5 (high)");
      assert.equal(mission.modelConfig.workerEscalation, mission.modelConfig.worker);
      assert.equal(wave.input.token.required, true);
      assert.equal(control.input.expectedRevision.required, true);
      const check = await client.callTool({
        name: "kit_check_updates",
        arguments: { workflowVersions: { "run-epic": 6, "run-swarm": 4, "save-queue": 2, "sync-upstream": 1 } },
      });
      const { newWorkflows: added } = check.structuredContent as { newWorkflows: { name: string; latest: number }[] };
      for (const name of names) assert.ok(added.some((w) => w.name === name && w.latest === (name === "run-mission" || name === "mission-wave" ? 2 : 1)), name);
    } finally {
      await client.close();
      await dev.close();
    }
  });

  test("serves the real kit without network access", async () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
    const dev = await startDevServer({ source: new LocalKitSource({ root: repoRoot }) });
    const client = await connectClient(`${dev.url}/mcp`);
    try {
      const data = JSON.parse(textOf(await client.callTool({ name: "kit_catalog", arguments: {} }), 1));
      assert.match(data.release, /^(unreleased|\d{4}\.\d{2}\.\d+)$/);
      assert.deepEqual(data.t3Skills.map((s: { name: string }) => s.name).sort(), ["mac-browser-computer-use", "mission-coordinator", "mission-hill-climb"]);
      assert.deepEqual(data.prompts.map((p: { name: string }) => p.name).sort(), Object.keys(PROMPTS));
      const manager = data.claudeSkills.find((s: { name: string }) => s.name === "t3-claude-manager");
      assert.equal(manager?.skillRev, "22");
      const skill = textOf(await client.callTool({ name: "kit_get_skill", arguments: { name: manager.name } }), 1);
      assert.match(skill, /Launch Card proposal/);
      assert.match(skill, /Director mode/);
      assert.match(skill, /Thread-native Mission/);
      assert.match(skill, /runtimeMode: "full-access"/);
      assert.match(skill, /interactionMode: "default"/);
      assert.doesNotMatch(skill, /Inherit permissions/i);
      assert.match(skill, /run-mission/);
      assert.match(skill, /"cadence": "continuous"/);
      assert.match(skill, /verifiedCriteria/);
      assert.doesNotMatch(skill, /partial-land|bouncedSlices|uncoveredCriteria|deferredWork|relay\.stall/);
      assert.match(skill, /t3_thread_force_stop/);
      const events = [
        "workflow.run_ended", "workflow.run_paused", "workflow.needs_input", "pr.watch_wake",
        "thread.run_settled", "relay.gap", "relay.batch",
      ];
      for (const event of events) assert.ok(skill.includes(`| \`${event}\` |`), event);
      for (const name of Object.keys(PROMPTS)) {
        const prompt = textOf(await client.callTool({ name: "kit_get_prompt", arguments: { name } }), 1);
        if (name === "claude-readme") {
          assert.ok(prompt.includes("./skill/SKILL.md"));
          continue;
        }
        assert.ok(prompt.includes('kit_get_skill("t3-claude-manager")'), name);
        assert.match(prompt, /watch-only/, name);
        assert.match(prompt, /expectedQueueBlobSha/, name);
        assert.match(prompt, /force.stop/, name);
        for (const event of events) assert.ok(!prompt.includes(event), `${name} duplicates ${event}`);
        if (name === "routine-prompt") {
          assert.match(prompt, /<routine-fire-payload>/);
          assert.match(prompt, /kitCheckUpdates/);
        } else {
          assert.match(prompt, /Standalone/);
          assert.match(prompt, /explicit owner "Launch"/);
        }
      }
      const versions = new Map(data.workflows.map((w: { name: string; version: number }) => [w.name, w.version]));
      assert.equal(versions.get("run-epic"), 6, "run-epic v6 present in real manifest");
      assert.equal(versions.get("run-swarm"), 4, "run-swarm v4 present in real manifest");
      assert.equal(versions.get("save-queue"), 2, "save-queue v2 present in real manifest");
      assert.equal(versions.get("sync-upstream"), 1, "sync-upstream v1 present in real manifest");

      const swarm = JSON.parse(textOf(await client.callTool({ name: "kit_get_workflow_contract", arguments: { name: "run-swarm" } }), 0));
      assert.equal(swarm.workflow.name, "run-swarm");
      assert.equal(swarm.workflow.version, 4);
      assert.equal(swarm.workflow.file, "workflows/run-swarm.ts");
      assert.deepEqual(swarm.workflow.output.outcome.enum, ["landed"]);
      assert.equal(swarm.workflow.output.playtest?.type, "string");
      for (const key of ["bouncedSlices", "uncoveredCriteria", "deferredWork"]) {
        assert.equal(key in swarm.workflow.output, false);
      }
      for (const key of ["project", "repo", "itemId", "attempt", "waveSlug", "title", "goal", "acceptanceCriteria"]) {
        assert.equal(swarm.workflow.input[key]?.required, true, `run-swarm input ${key} is required`);
      }
      for (const key of ["maxStages", "maxWorkers", "vmSize", "maxVmCreates", "maxVmMinutes", "qaModel", "workerPreset", "allowProtectedPaths", "baseTestCmd"]) {
        assert.equal(swarm.workflow.input[key]?.required, false, `run-swarm input ${key} is optional`);
      }
      assert.equal(swarm.workflow.output.publishedSha.nullable, true);

      const syncUp = JSON.parse(textOf(await client.callTool({ name: "kit_get_workflow_contract", arguments: { name: "sync-upstream" } }), 0));
      assert.equal(syncUp.workflow.name, "sync-upstream");
      assert.equal(syncUp.workflow.version, 1);
      assert.equal(syncUp.workflow.file, "workflows/sync-upstream.ts");
      assert.deepEqual(syncUp.workflow.output.outcome.enum, ["synced", "already-up-to-date"]);
      for (const key of ["project", "repo", "itemId", "attempt", "slug"]) {
        assert.equal(syncUp.workflow.input[key]?.required, true, `sync-upstream input ${key} is required`);
      }
      assert.equal(syncUp.workflow.output.publishedLabSha.nullable, true);
      assert.ok(!JSON.stringify(syncUp.workflow.modelConfig?.precedence ?? []).includes("workerPreset"));
      for (const skill of [...data.claudeSkills, ...data.t3Skills]) {
        assert.ok(skill.name && skill.description, `${skill.path} has name and description`);
        const got = await client.callTool({ name: "kit_get_skill", arguments: { name: skill.name, surface: skill.surface } });
        assert.notEqual(got.isError, true, skill.name);
      }
    } finally {
      await client.close();
      await dev.close();
    }
  });
});
