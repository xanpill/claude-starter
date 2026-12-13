// Shared settings for the project system (hooks + TODO board), read from harness.json
// at the project root. Every field has a safe default, so a missing or broken
// harness.json never stops a session.
//
//   {
//     "project":   "My App",          // shown on the TODO board
//     "branch":    "main",            // the only branch the hooks sync
//     "boardPort": 8790,              // TODO board port (one per project, so boards can run side by side)
//     "autoSync":  true,              // Stop hook commits + pushes at the end of every turn
//     "kbSync":    true,              // SessionStart refreshes the central knowledge base
//                                     //   (~/.claude-starter → ~/.claude) at most every 12 hours
//     "machines":  { "DESKTOP-ABC": "เครื่อง Home" }   // COMPUTERNAME → friendly name
//   }

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { hostname } from "node:os";

/**
 * The project these scripts work on. They live in the central knowledge base, so the
 * project's launcher (.claude/claude-starter.mjs) passes its root in CLAUDE_STARTER_PROJECT.
 */
export const REPO = resolve(process.env.CLAUDE_STARTER_PROJECT || process.cwd());

const DEFAULTS = { project: "Project", branch: "main", boardPort: 8790, autoSync: true, kbSync: true, machines: {} };

export function loadConfig(repo = REPO) {
  const file = join(repo, "harness.json");
  let cfg = {};
  try {
    if (existsSync(file)) cfg = JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, ""));
  } catch { /* broken JSON → defaults */ }
  return { ...DEFAULTS, ...cfg, machines: { ...DEFAULTS.machines, ...(cfg.machines || {}) } };
}

/**
 * Which machine is this? → { label: "เครื่อง Home", slug: "home" }.
 * Looks up COMPUTERNAME (or hostname) in harness.json "machines"; unknown machines
 * fall back to their hostname so commits still say where they came from.
 */
export function machine(cfg = loadConfig()) {
  const host = process.env.COMPUTERNAME || hostname();
  const key = Object.keys(cfg.machines).find((k) => k.toLowerCase() === host.toLowerCase());
  const label = key ? cfg.machines[key] : `เครื่อง ${host}`;
  const slug = (label.replace(/^เครื่อง\s*/, "").match(/[A-Za-z0-9-]+/g) || [host]).join("-").toLowerCase();
  return { label, slug, host };
}
