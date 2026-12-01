#!/usr/bin/env node
// Claude Code SessionStart hook (.claude/settings.json). Every new session in this repo:
//   1. git fetch + fast-forward (or rebase local-only commits) onto origin/<branch>,
//      so a second machine's notes/code arrive before Claude reads anything.
//   2. Warn about knowledge notes held for the owner's ✓ on the TODO board.
//   3. Remind Claude what to read first, and whether the project still needs /kickoff.
// stdout of a SessionStart hook is added to Claude's context.
// It must never block a session: every failure is reported as text and we exit 0.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO, loadConfig, machine } from "./config.mjs";
import { isKnowledge } from "./knowledge-paths.mjs";

const cfg = loadConfig();
const me = machine(cfg);
const BR = cfg.branch;
const out = [];

const git = (args, timeout = 20000) =>
  execFileSync("git", args, { cwd: REPO, encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"] }).trim();

function hasRemote() {
  try { return git(["remote"]).split("\n").includes("origin"); } catch { return false; }
}

// ── 1. sync with the remote ──
function sync() {
  if (!hasRemote()) {
    out.push("- ยังไม่มี remote `origin` — ทำงานแบบเครื่องเดียว (ผูก GitHub ทีหลังได้: ดู README ของ ClaudeStarter)");
    return;
  }
  try {
    git(["fetch", "--quiet", "origin", BR]);
  } catch (e) {
    out.push(`! ต่อ remote ไม่ได้ (เน็ต/สิทธิ์) — ความรู้อาจไม่ใช่ล่าสุด: ${String(e.message).split("\n")[0]}`);
    return;
  }
  let ahead, behind;
  try {
    [ahead, behind] = git(["rev-list", "--left-right", "--count", `HEAD...origin/${BR}`]).split(/\s+/).map(Number);
  } catch {
    out.push(`- remote ยังไม่มี branch ${BR} (ยังไม่เคย push) — hook Stop จะ push ให้ตอนจบเทิร์น`);
    return;
  }
  if (behind === 0) {
    out.push(`- โค้ด/ความรู้เป็นล่าสุดแล้ว (${git(["rev-parse", "--short", "HEAD"])})` + (ahead ? ` · มี ${ahead} commit ที่ยังไม่ push` : ""));
    return;
  }
  const before = git(["rev-parse", "HEAD"]);
  try {
    // --autostash carries uncommitted work (e.g. notes held for approval) over the pull.
    if (ahead > 0) {
      try { git(["rebase", "--quiet", "--autostash", `origin/${BR}`], 60000); }
      catch {
        try { git(["rebase", "--abort"]); } catch {}
        out.push(`! เครื่องนี้มี ${ahead} commit ที่ยังไม่ push และตามหลัง ${behind} commit — rebase อัตโนมัติชนกัน ต้อง \`git pull --rebase\` เอง (บอกผู้ใช้ก่อน)`);
        return;
      }
    } else git(["merge", "--ff-only", "--quiet", "--autostash", `origin/${BR}`], 60000);
  } catch {
    out.push(`! ตามหลัง ${behind} commit แต่ดึงอัตโนมัติไม่ได้ (ไฟล์ที่แก้บนเครื่องนี้ชนกับของใหม่) — ต้อง pull เองก่อนแก้ไฟล์`);
    return;
  }
  out.push(`- ดึงของใหม่ ${behind} commit แล้ว:`);
  for (const line of git(["log", "--format=  · %h %ad %s", "--date=format:%d/%m %H:%M", `${before}..HEAD`]).split("\n").slice(0, 15)) out.push(line);
  const files = git(["diff", "--name-only", `${before}..HEAD`]).split("\n").filter(Boolean);
  const knowledge = files.filter(isKnowledge);
  if (knowledge.length) out.push(`  ไฟล์ความรู้ที่เปลี่ยน (อ่านก่อนเริ่มงาน): ${knowledge.join(", ")}`);
}

// ── 2. notes waiting for the owner's ✓ ──
function pendingNotes() {
  try {
    if (!existsSync(join(REPO, ".git", "HOLD_NOTES"))) return;
    const dirty = git(["status", "--porcelain", "-uall"]).split("\n").filter(Boolean)
      .map((l) => l.slice(3).replace(/^"|"$/g, "")).filter(isKnowledge);
    if (dirty.length) out.push(`- 📤 ข้อความสำคัญที่พักไว้รอเจ้าของอนุมัติ: ${dirty.join(", ")} — เตือนเจ้าของให้กด ✓/✗ ที่ TODO board http://localhost:${cfg.boardPort}`);
  } catch { /* informational only */ }
}

// ── 3. what to read / whether the project is set up ──
function reminders() {
  try {
    const claude = readFileSync(join(REPO, "CLAUDE.md"), "utf8");
    if (claude.includes("KICKOFF-PENDING")) {
      out.push("- 🆕 โปรเจกต์นี้ยังไม่ได้ kickoff (CLAUDE.md ยังเป็นแบบร่าง) — ถ้าผู้ใช้เริ่มคุยเรื่องโปรเจกต์ ให้ใช้ skill `kickoff` ก่อน");
    }
  } catch { /* no CLAUDE.md */ }
  const local = existsSync(join(REPO, "TODO.local.md")) ? ", TODO.local.md" : "";
  out.push(`- ก่อนเริ่มงานอ่าน: log.md, TODO.md${local}`);
}

try { sync(); } catch (e) { out.push(`! sync ผิดพลาด: ${String(e.message).split("\n")[0]}`); }
pendingNotes();
reminders();
console.log(`[session-start · ${me.label} · ${cfg.project}] (กติกา: .claude/rules/shared-knowledge.md)`);
console.log(out.join("\n"));
process.exit(0);
