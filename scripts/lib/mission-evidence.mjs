import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { check } from "./thread-mission.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const nameOK = (name) =>
  typeof name === "string" && /^[a-zA-Z0-9][\w.-]{0,95}\.(png|jpe?g|json|md|txt|patch)$/.test(name);
const maxFile = 8 * 1024 * 1024;

function folder(parent, name) {
  const path = join(parent, name);
  if (!existsSync(path)) mkdirSync(path, { mode: 0o700 });
  check(lstatSync(path).isDirectory(), "unsafe evidence directory");
  return path;
}

// A settled worker can still have useful files after a provider rejects its reply.
// Keep all large bytes inside the CLI. Never print the remote payload or evaluate it.
function readWorker(a, name, boat) {
  check(a.vm?.state === "ready" && /^native-[a-z0-9-]+-a\d+$/.test(a.request));
  const root = "/tmp/" + a.request;
  const run = (command) => {
    const r = boat(
      "exec",
      a.vm.sandbox,
      `set -eu; cd ${root}; test "$(pwd -P)" = ${root}; test -f ${name}; test ! -L ${name}; ${command}`,
    );
    check(!r.exitCodeInvalid && r.exitCode === 0, "worker evidence unavailable");
    return r.stdout.trim();
  };
  const [sizeText, expected] = run(`wc -c < ${name}; sha256sum ${name}`).split(/\s+/);
  const size = Number(sizeText);
  check(Number.isInteger(size) && size > 0 && size <= maxFile && /^[a-f0-9]{64}$/.test(expected));
  const chunks = [];
  for (let offset = 0; offset < size;) {
    const count = Math.min(192 * 1024, size - offset);
    const encoded = run(
      `dd if=${name} bs=1K iflag=skip_bytes,count_bytes skip=${offset} count=${count} status=none | base64 -w0`,
    );
    const bytes = Buffer.from(encoded, "base64");
    check(bytes.length === count, "short evidence transfer, retain VM and retry collection");
    chunks.push(bytes);
    offset += count;
  }
  const bytes = Buffer.concat(chunks);
  check(hash(bytes) === expected, "evidence changed in transit");
  return bytes;
}

export function collect(dir, s, a, x, boat) {
  check(a?.state === "working" && a.task === x.task && a.generation === s.generation);
  check(
    Array.isArray(x.keep) && x.keep.length > 0 && x.keep.length <= 12 && x.keep.every(nameOK),
    "select up to 12 named captures, reports or patches",
  );
  const root = folder(folder(dir, s.card.id), a.id);
  const keep = folder(root, "kept");
  const scratch = folder(root, "qa-temp");
  const files = [];
  for (const name of new Set(x.keep)) {
    let data;
    if (a.vm) data = readWorker(a, name, boat);
    else {
      const path = join(scratch, name),
        stat = lstatSync(path);
      check(stat.isFile() && stat.size > 0 && stat.size <= maxFile);
      data = readFileSync(path);
    }
    const sha256 = hash(data);
    const file = join(keep, sha256 + "-" + name);
    if (!existsSync(file)) writeFileSync(file, data, { flag: "wx", mode: 0o600 });
    check(lstatSync(file).isFile() && hash(readFileSync(file)) === sha256, "archive mismatch");
    files.push({ name, file, sha256, bytes: data.length });
  }
  const manifest = join(keep, "receipt-" + s.revision + ".json");
  const receipt = JSON.stringify({ attempt: a.id, base: a.base, task: a.task, files }, null, 2);
  if (!existsSync(manifest)) writeFileSync(manifest, receipt, { flag: "wx", mode: 0o600 });
  check(lstatSync(manifest).isFile() && readFileSync(manifest, "utf8") === receipt);
  return manifest;
}

// Only new, managed temporary images after a verified handback. No recursion,
// symlink following, wildcards outside the attempt, or cleanup of historical runs.
export function pruneCaptures(dir, s, a) {
  if (!a?.receipts?.length || !["returned", "closed", "failed"].includes(a.state)) return;
  const root = folder(folder(dir, s.card.id), a.id);
  const scratch = folder(root, "qa-temp");
  const kept = folder(root, "kept");
  let hasImage = false;
  let cutoff = 0;
  for (const receipt of a.receipts) {
    const info = lstatSync(receipt);
    check(info.isFile());
    cutoff = Math.max(cutoff, info.mtimeMs);
    for (const f of JSON.parse(readFileSync(receipt, "utf8")).files) {
      check(nameOK(f.name) && /^[a-f0-9]{64}$/.test(f.sha256));
      const archive = join(kept, f.sha256 + "-" + f.name);
      check(lstatSync(archive).isFile() && hash(readFileSync(archive)) === f.sha256);
      if (/\.(png|jpe?g)$/.test(f.name)) hasImage = true;
    }
  }
  if (!hasImage) return;
  const removed = [];
  for (const name of readdirSync(scratch)) {
    if (!nameOK(name) || !/\.(png|jpe?g)$/.test(name)) continue;
    const path = join(scratch, name),
      stat = lstatSync(path);
    if (!stat.isFile() || stat.size > maxFile || stat.mtimeMs > cutoff) continue;
    const sha256 = hash(readFileSync(path));
    removed.push({ name, sha256, bytes: stat.size });
  }
  if (!removed.length) return;
  writeFileSync(join(root, "cleanup-" + s.revision + ".json"), JSON.stringify(removed), {
    flag: "wx",
    mode: 0o600,
  });
  for (const { name } of removed) unlinkSync(join(scratch, name));
}
