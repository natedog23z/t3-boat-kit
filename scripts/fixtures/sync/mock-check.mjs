#!/usr/bin/env node
// Stand-in for the sync gate's check commands in scripts/fixtures/sync/run.mjs.
//
//   node mock-check.mjs boat                              prints $MOCK_BOAT_JSON or {"sandboxes":[]}
//   node mock-check.mjs workflows --status <s> --json     prints $MOCK_WF_<S> (S upper-cased) or []
//   MOCK_FAIL=1                                           exits 7 with an error instead
const [kind, , status] = process.argv.slice(2);
if (process.env.MOCK_FAIL === "1") {
  console.error("mock check failure");
  process.exit(7);
}
if (kind === "boat") {
  console.log(process.env.MOCK_BOAT_JSON || JSON.stringify({ sandboxes: [], untracked: [] }));
} else if (kind === "workflows") {
  console.log(process.env[`MOCK_WF_${String(status).toUpperCase()}`] ?? "[]");
} else {
  console.error(`unknown mock kind ${kind}`);
  process.exit(2);
}
