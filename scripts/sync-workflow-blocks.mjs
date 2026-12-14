#!/usr/bin/env node
// Keep installed workflows standalone. The newline before the closing marker belongs to the source.
import fs from "node:fs";
import path from "node:path";

const mode = process.argv[2] ?? "--check";
if (process.argv.length > 3 || !["--check", "--write"].includes(mode)) {
  console.error("Usage: node scripts/sync-workflow-blocks.mjs [--check|--write]");
  process.exit(2);
}

const root = path.resolve(import.meta.dirname, "../workflows");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const sources = new Map();
for (const file of fs.readdirSync(path.join(root, "shared"))) {
  if (!file.endsWith(".ts")) continue;
  const source = read("shared/" + file);
  if (!source.endsWith("\n")) throw new Error(`shared/${file} needs a final newline`);
  sources.set(file.slice(0, -3), source);
}

const unused = new Set(sources.keys());
const updates = new Map();
for (const file of fs.readdirSync(root).filter((name) => name.endsWith(".ts"))) {
  const text = read(file);
  const seen = new Set();
  let open, start;
  let offset = 0;
  let next = "";
  for (const marker of text.matchAll(/^\/\/ <(\/?)shared:([\w-]+)>\r?$/gm)) {
    const [, closing, name] = marker;
    if (!sources.has(name) || (closing ? open !== name : open || seen.has(name))) {
      throw new Error(`${file}: unexpected ${marker[0]}`);
    }
    if (!closing) {
      open = name;
      start = marker.index + marker[0].length + 1;
      seen.add(name);
      unused.delete(name);
    } else {
      next += text.slice(offset, start) + sources.get(name);
      offset = marker.index;
      open = undefined;
    }
  }
  if (open) throw new Error(`${file}: unclosed shared block ${open}`);
  next += text.slice(offset);
  if (next !== text) updates.set(file, next);
}
if (unused.size) throw new Error(`Unused workflow blocks: ${[...unused].join(", ")}`);
if (mode === "--write") {
  for (const [file, text] of updates) fs.writeFileSync(path.join(root, file), text);
} else if (updates.size) {
  console.error(`Shared workflow blocks differ in ${[...updates.keys()].join(", ")}. Run node scripts/sync-workflow-blocks.mjs --write`);
  process.exitCode = 1;
}
