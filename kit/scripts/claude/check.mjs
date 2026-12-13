#!/usr/bin/env node
// `node .claude/claude-starter.mjs check` — is this project wired up to the central system?
// Read-only. Prints one line per item and exits 1 when something the hooks need is missing.
// kb.mjs runs it right after creating or adopting a project.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { REPO, loadConfig } from "./config.mjs";

const KB = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const ok = [];
const bad = [];
const note = [];
const git = (cwd, args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tryGit = (cwd, args) => { try { return git(cwd, args); } catch { return null; } };

ok.push(`คลังกลาง: ${KB} @ ${tryGit(KB, ["rev-parse", "--short", "HEAD"]) || "?"}`);

if (!existsSync(join(REPO, "harness.json"))) bad.push("ไม่มี harness.json (ค่าของโปรเจกต์: ชื่อ, branch, port ของ TODO board)");
else {
  try {
    JSON.parse(readFileSync(join(REPO, "harness.json"), "utf8").replace(/^﻿/, ""));
    const c = loadConfig();
    ok.push(`harness.json: ${c.project} · branch ${c.branch} · TODO board :${c.boardPort}` +
      (c.autoSync ? "" : " · autoSync ปิด") + (c.kbSync === false ? " · kbSync ปิด" : ""));
  } catch {
    bad.push("harness.json อ่านไม่ออก (JSON ผิดรูปแบบ)");
  }
}

let hooks = {};
try { hooks = JSON.parse(readFileSync(join(REPO, ".claude", "settings.json"), "utf8").replace(/^﻿/, "")).hooks || {}; } catch { /* reported below */ }
for (const [event, cmd] of [["SessionStart", "session-start"], ["Stop", "stop-check"]]) {
  const wired = (hooks[event] || []).some((e) => (e.hooks || []).some((h) => String(h.command || "").includes(`claude-starter.mjs ${cmd}`)));
  if (wired) ok.push(`hook ${event} → ${cmd}`);
  else bad.push(`.claude/settings.json ยังไม่มี hook ${event} → node .claude/claude-starter.mjs ${cmd} (ดู kit/project/dot-claude/settings.json ในคลังกลาง)`);
}

const branch = tryGit(REPO, ["symbolic-ref", "--short", "HEAD"]);
if (!branch) bad.push("ยังไม่เป็น git repo — hook ซิงก์ทำงานไม่ได้");
else {
  const origin = tryGit(REPO, ["remote", "get-url", "origin"]);
  ok.push(`git: branch ${branch} · origin: ${origin || "ยังไม่มี (ทำงานเครื่องเดียว)"}`);
  const want = loadConfig().branch;
  if (branch !== want) note.push(`branch ปัจจุบัน '${branch}' ไม่ใช่ '${want}' ใน harness.json — hook ซิงก์เฉพาะ '${want}'`);
}

if (existsSync(join(REPO, "scripts", "claude", "session-start.mjs"))) {
  // The owner's rule: what a project already has stays as it is — the knowledge base adds
  // knowledge, it does not move or delete a project's own system.
  note.push("โปรเจกต์มีระบบชุดของตัวเอง (scripts/claude/, scripts/todo-board/) — ใช้ต่อได้ตามเดิม ไม่ต้องย้ายหรือลบ (ความรู้/กฎ/สกิลของคลังใช้ได้อยู่แล้ว) · เปลี่ยนไปใช้ระบบของคลังเฉพาะเมื่อเจ้าของขอ");
}

for (const l of ok) console.log(`✓ ${l}`);
for (const l of note) console.log(`! ${l}`);
for (const l of bad) console.log(`✗ ${l}`);
process.exitCode = bad.length ? 1 : 0;
