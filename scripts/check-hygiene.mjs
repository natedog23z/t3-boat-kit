#!/usr/bin/env node
// Run the same repository checks locally and in CI with Node >= 23.6 and Git.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { workflowVersions } from "./lib/workflow-registrations.mjs";

process.chdir(path.resolve(import.meta.dirname, ".."));
const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);

function checkVersions() {
  const versions = JSON.parse(fs.readFileSync("versions.json", "utf8"));
  const shaRe = /^[0-9a-f]{40}$/;
  const semverRe = /^\d+\.\d+\.\d+$/;
  const releaseRe = /^(unreleased|\d{4}\.\d{2}\.\d+)$/;
  if (!releaseRe.test(versions?.release ?? "")) {
    throw new Error(`versions.json: invalid release "${versions?.release}"`);
  }
  for (const key of ["node", "t3", "bun"]) {
    if (!semverRe.test(versions?.minVersions?.[key] ?? "")) {
      throw new Error(`versions.json: invalid minVersions.${key}`);
    }
  }
  for (const key of ["t3boat", "t3Relay", "t3Board"]) {
    const entry = versions?.repos?.[key];
    if (!entry || typeof entry.repo !== "string" || !entry.repo.includes("/")) {
      throw new Error(`versions.json: invalid repos.${key}.repo`);
    }
    if (!shaRe.test(entry.sha ?? "")) {
      throw new Error(`versions.json: repos.${key}.sha must be a 40-char lowercase hex commit SHA`);
    }
  }
}

function checkManifest() {
  const manifest = JSON.parse(fs.readFileSync("workflows/manifest.json", "utf8"));
  if (manifest?.schemaVersion !== 1) {
    throw new Error(`workflows/manifest.json: schemaVersion must be 1`);
  }
  if (!Array.isArray(manifest?.workflows) || manifest.workflows.length < 1) {
    throw new Error(`workflows/manifest.json: workflows must be a non-empty array`);
  }
  const remaining = new Map();
  for (const file of files.filter((f) => /^workflows\/[^/]+\.ts$/.test(f))) {
    const src = fs.readFileSync(file, "utf8");
    const versions = workflowVersions(src, { validateFile: file });
    if (!versions.size) throw new Error(`${file}: no workflow registrations`);
    for (const [name, version] of versions) {
      if (remaining.has(name)) throw new Error(`${file}: ${name} is already registered in ${remaining.get(name).file}`);
      remaining.set(name, { file, version });
    }
  }
  for (const w of manifest.workflows) {
    if (typeof w?.name !== "string" || !w.name || !Number.isInteger(w?.version) || w.version < 1) {
      throw new Error(`workflows/manifest.json: each workflow needs a name and an integer version >= 1`);
    }
    const reg = remaining.get(w.name);
    if (!reg || reg.file !== w.file || reg.version !== w.version) {
      throw new Error(`workflows/manifest.json: duplicate or mismatched workflow ${w.name}@${w.version} in ${w.file}`);
    }
    remaining.delete(w.name);
  }
  if (remaining.size) {
    throw new Error(`workflows/manifest.json: missing workflows: ${[...remaining.keys()].join(", ")}`);
  }
}

function checkSkill(file) {
  const parts = file.split("/");
  if (parts.length !== 3) {
    throw new Error(`${file}: skills must live directly under skills/<name>/SKILL.md`);
  }
  const text = fs.readFileSync(file, "utf8");
  const frontmatter = text.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/)?.[1];
  if (!frontmatter) throw new Error(`${file}: missing YAML frontmatter`);
  const name = frontmatter.match(/^name:[ \t]*([^\s#]+)/m)?.[1];
  if (!name) throw new Error(`${file}: frontmatter missing name`);
  if (name !== parts[1]) {
    throw new Error(`${file}: frontmatter name "${name}" must match directory "${parts[1]}"`);
  }
  if (!/^description:[ \t]*\S+/m.test(frontmatter)) throw new Error(`${file}: frontmatter missing description`);
}

function checkHygiene() {
  const forbidden = [
    { label: "hardcoded macOS user path", re: /\/Users\/(?!<)[A-Za-z0-9._-]+/ },
    { label: "real email address", re: /\b(?!git@)[A-Za-z0-9._%+-]+@(?!example\.(?:com|org|net)\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/ },
    { label: "personal handle or label", re: /\b(natef|t3boat-crab|boat-t3boat-ci2|com\.natef\.)\b/i },
    { label: "UUID (project/machine id)", re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i },
  ];

  const hits = [];
  for (const rel of files) {
    if (rel === ".github/workflows/ci.yml" || rel === "scripts/check-hygiene.mjs") continue;
    const lines = fs.readFileSync(rel, "utf8").split(/\r?\n/);
    lines.forEach((line, idx) => {
      for (const rule of forbidden) {
        if (rule.re.test(line)) {
          hits.push(`${rel}:${idx + 1}: forbidden ${rule.label}`);
        }
      }
    });
  }

  if (hits.length > 0) {
    console.error("Hygiene check failed:\n" + hits.join("\n"));
    process.exit(1);
  }
}

checkVersions();
checkManifest();
execFileSync(process.execPath, ["scripts/sync-workflow-blocks.mjs", "--check"], { stdio: "inherit" });
for (const file of files) {
  if (/^skills\/.*\/SKILL\.md$/.test(file)) checkSkill(file);
}
checkHygiene();
console.log(`Checked ${files.length} tracked files: versions.json, workflows/manifest.json, skills, and hygiene OK.`);
