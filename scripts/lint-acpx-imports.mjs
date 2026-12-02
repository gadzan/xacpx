#!/usr/bin/env node
// G13 gate (plan §61): xacpx's own source must not import the `acpx` package at
// all. The Runtime runs on the self-built ACP base in src/acp/ (client, session
// store, agent registry, model inspector), so any `acpx`, `acpx/runtime`,
// `acpx/dist/*` or `acpx/src/*` specifier — static, dynamic or require — is a
// regression: it would silently pull a second runtime back into the engine
// boundary. Fails with a file:line list.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// URL.pathname on Windows yields "/D:/..." which path.join mangles into
// "D:\D:\..." — always convert through fileURLToPath for a real platform path.
const ROOT = fileURLToPath(new URL("../src", import.meta.url));

const violations = [];

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walk(full);
    } else if (full.endsWith(".ts")) {
      const lines = readFileSync(full, "utf8").split("\n");
      lines.forEach((line, idx) => {
        // Static: from "acpx..." — dynamic: import("acpx...") / require("acpx...")
        const matches = [
          line.match(/from\s+["'](acpx(?:\/[^"']*)?)["']/),
          line.match(/import\(\s*["'](acpx(?:\/[^"']*)?)["']\s*\)/),
          line.match(/require\(\s*["'](acpx(?:\/[^"']*)?)["']\s*\)/),
        ].filter(Boolean);
        for (const match of matches) {
          violations.push(`${full}:${idx + 1}: imports "${match[1]}"`);
        }
      });
    }
  }
}

walk(ROOT);

if (violations.length > 0) {
  console.error("acpx import policy violated (src/ must use the native ACP base in src/acp/ only):");
  for (const v of violations) console.error(`  ${v}`);
  process.exit(1);
}
console.log("acpx import policy OK (src/ imports no acpx module; the Runtime uses src/acp/)");
