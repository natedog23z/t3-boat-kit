// Interrupt the generator while its real JS promise is outstanding, then run cleanup
// from the persisted intent. No T3 runtime, network, or provider is required.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kit-recovery-"));
process.env.HOME = dir;
process.env.T3BOAT_RUN_SCRIPT = path.join(dir, "fake-boat");
fs.writeFileSync(process.env.T3BOAT_RUN_SCRIPT, `#!/bin/sh
cd "$(dirname "$0")" || exit 1
echo "$1 $2" >> calls
case "$1" in
  create) if test -f transient; then echo '[t3boat] setup failed, sandbox deleted: ECONNRESET' >&2; exit 1; fi
          echo '[t3boat] setup failed, sandbox deleted: fixture' >&2; exit 1 ;;
  list) if test -f untracked; then echo '{"sandboxes":[],"untracked":["unknown"]}'; else echo '{"sandboxes":[],"untracked":[]}'; fi ;;
  destroy) exit 0 ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });

let ledger;
function* value(x) { return x; }
globalThis.Schema = new Proxy({}, { get: () => () => {} });
globalThis.Schedule = { exponential: () => {} };
globalThis.Option = { isSome: (o) => o.value !== undefined };
globalThis.Effect = {
  gen: (fn) => fn(), fn: (fn) => fn,
  *map(task, f) { return f(yield* task); },
  *tryPromise(opts) { return yield opts.try(); },
};
globalThis.T3 = {
  workflow: () => {}, store: { entry: () => ({
    get: value({ value: ledger }),
    *update(fn) { ledger = fn({ value: ledger }); return { value: ledger }; },
  }) },
};
async function finish(task) {
  let next = task.next();
  while (!next.done) next = task.next(await next.value);
  return next.value;
}

try {
  for (const workflow of ["run-swarm", "sync-upstream"]) {
    const file = path.join(dir, workflow + ".mts");
    const source = fs.readFileSync(new URL("../../../workflows/" + workflow + ".ts", import.meta.url), "utf8");
    fs.writeFileSync(file, source + "\nexport { createVm, recordCreate, destroyAllVms, receiptFile, recoverCreate };\n");
    const { createVm, recordCreate, destroyAllVms, receiptFile, recoverCreate } = await import(pathToFileURL(file).href);
    const ctx = { runId: "fixture", ledgerKey: workflow + "/vms/fixture", limits: { maxVmCreates: 6, maxVmMinutes: 100 },
      spec: { repo: "example/app", ref: "main", expectedSha: "a".repeat(40), size: "small" }, onChange: value };
    ledger = undefined;
    fs.rmSync(path.join(dir, "transient"), { force: true });
    const calls = path.join(dir, "calls");
    fs.writeFileSync(calls, "");
    const task = createVm(ctx, "worker-0", 20, false);
    const pending = task.next();
    assert.equal(pending.done, false);
    task.return();
    await pending.value;
    const intent = ledger.leases[0];
    assert.equal(intent.state, "creating");
    assert.equal(intent.sandboxId, null);
    assert.deepEqual(await finish(destroyAllVms(ctx)), { ok: true, failures: [] });
    assert.equal(ledger.leases[0].state, "destroyed");
    assert.equal(fs.readFileSync(calls, "utf8"), "create --repo\n");
    ledger = { creates: 1, leases: [intent] };
    assert.equal((await finish(recoverCreate(ctx, ledger, intent, 20))).kind, "setup");
    assert.equal(ledger.creates, 1);

    const different = [{ slotId: "worker-1" }, { leaseGeneration: 2 }, { requestedAt: "other" }, { expectedSha: "b".repeat(40) }];
    for (const change of different) assert.notEqual(receiptFile(ctx, intent), receiptFile(ctx, { ...intent, ...change }));
    const other = { ...intent, slotId: "worker-1" };
    const deleted = "[t3boat] setup failed, sandbox deleted: fixture";
    for (const result of [{ code: -1, stderr: deleted }, { code: 1, stderr: deleted + " delete failed" },
      { code: 1, stderr: "", stdout: deleted }, { code: 1, stderr: "network error" }]) {
      await recordCreate(ctx, other, { json: null, stdout: "", ...result });
      assert(!fs.existsSync(receiptFile(ctx, other)));
    }
    fs.writeFileSync(receiptFile(ctx, other), '{"deleted":true');
    ledger = { creates: 2, leases: [other] };
    assert.equal((await finish(destroyAllVms(ctx))).ok, false);
    assert.equal(ledger.leases[0].state, "creating");
    const success = { ...intent, slotId: "worker-2" };
    await recordCreate(ctx, success, { code: 0, stderr: "", stdout: "", json: { sandboxId: "exact-vm" } });
    ledger = { creates: 3, leases: [success] };
    const missing = await finish(recoverCreate(ctx, ledger, success, 20));
    assert.equal(missing.kind, "vm-recovery-ambiguous");
    assert.equal(ledger.leases[0].sandboxId, "exact-vm");
    assert.equal((await finish(destroyAllVms(ctx))).ok, true);
    assert.equal(ledger.leases[0].state, "destroyed");
    assert.deepEqual(fs.readFileSync(calls, "utf8").trim().split("\n").map((x) => x.trim()), ["create --repo", "list", "list", "destroy exact-vm"]);
    const stale = { ...other, requestedAt: new Date(Date.now() - 46 * 60_000).toISOString() };
    ledger = { creates: 1, leases: [stale] };
    fs.writeFileSync(path.join(dir, "untracked"), "");
    assert.equal((await finish(destroyAllVms(ctx))).ok, false);
    assert.equal(ledger.leases[0].state, "creating");
    fs.unlinkSync(path.join(dir, "untracked"));
    assert.equal((await finish(destroyAllVms(ctx))).ok, true);
    ledger = { creates: 6, leases: [] };
    const exhausted = await finish(createVm(ctx, "worker-9", 20, false));
    assert.equal(exhausted.kind, "vm-budget", "VM reservation exhaustion is vm-budget, not provider quota");
    const wave = workflow === "run-swarm";
    assert.equal(exhausted.message, wave ? "maxVmCreates 6 reached (6 used, 0 reserved)" : "maxVmCreates 6 reached (6 VM creates this run)");
    fs.writeFileSync(path.join(dir, "transient"), "");
    ledger = undefined;
    assert.equal((await finish(createVm(ctx, "retry", 20, false))).kind, wave ? "transient-setup" : "setup");
    assert.equal(ledger.leases[0].state, "destroyed");
  }
  console.log("Interrupted VM creation fixtures passed");
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
