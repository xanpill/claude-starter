#!/usr/bin/env node
// SessionStart hook of every kit project (.claude/settings.json → .claude/claude-starter.mjs
// → here, in the central knowledge base). On a new session, /clear, and after a compaction:
//   1. git fetch + fast-forward (or rebase local-only commits) onto origin/<branch>,
//      so a second machine's notes/code arrive before Claude reads anything.
//   2. Warn about knowledge notes held for the owner's ✓ on the TODO board.
//   3. Remind Claude what to read first, and whether the project still needs a kickoff.
//   4. Refresh the central knowledge base itself (git pull + its links in ~/.claude) at
//      most every 12 hours, so skills/rules another machine added reach this one too.
//   5. Print the project rules (kit/shared-knowledge.md). They live centrally, not in each
//      project, so this is how Claude gets them — again after every compaction.
// After a compaction only 2, 3 and 5 run. stdout is added to Claude's context.
// It must never block a session: every failure is reported as text and we exit 0.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { REPO, loadConfig, machine } from "./config.mjs";
import { isKnowledge } from "./knowledge-paths.mjs";

/** Root of the central knowledge base this script belongs to (kit/scripts/claude → up 3). */
const KB = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const RULES = join(KB, "kit", "shared-knowledge.md");
const started = Date.now();
const cfg = loadConfig();
const me = machine(cfg);
const BR = cfg.branch;
const out = [];

const git = (args, timeout = 20000) =>
  execFileSync("git", args, { cwd: REPO, encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"] }).trim();

/** What started this session: startup | resume | clear | compact (hook input on stdin). */
async function source() {
  if (process.stdin.isTTY) return "startup";
  try {
    const raw = await new Promise((ok) => {
      let s = "";
      process.stdin.on("data", (d) => (s += d));
      process.stdin.on("end", () => ok(s));
      setTimeout(() => ok(s), 2000);
    });
    return (raw && JSON.parse(raw).source) || "startup";
  } catch {
    return "startup";
  }
}

function hasRemote() {
  try { return git(["remote"]).split("\n").includes("origin"); } catch { return false; }
}

// ── 1. sync with the remote ──
function sync() {
  if (!hasRemote()) {
    out.push("- ยังไม่มี remote `origin` — ทำงานแบบเครื่องเดียว (ผูก GitHub: สร้าง repo ว่าง → `git remote add origin <url>` แล้วจบเทิร์นสักครั้ง hook จะ push ให้)");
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
      out.push("- 🆕 โปรเจกต์นี้ยังไม่ได้ kickoff (CLAUDE.md ยังเป็นแบบร่าง) — ถ้าผู้ใช้เริ่มคุยเรื่องโปรเจกต์ ให้ใช้ skill `project-kickoff` ก่อน (ทำต่อจากขั้นที่ค้าง)");
    }
  } catch { /* no CLAUDE.md */ }
  const local = existsSync(join(REPO, "TODO.local.md")) ? ", TODO.local.md" : "";
  out.push(`- ก่อนเริ่มงานอ่าน: log.md, TODO.md${local}`);
}

// ── 4. the central knowledge base (shared by every project on this machine) ──
// kb.mjs pulls the KB and keeps ~/.claude/skills/<name> and ~/.claude/rules/claude-starter
// linked into it (skills are picked up live, rules from the next session).
// --if-older keeps this to one network round-trip per 12 hours per machine.
function centralKB() {
  if (cfg.kbSync === false) return;
  const tool = join(KB, "tools", "kb.mjs");
  if (!existsSync(tool)) return;
  // The hook has 90 s in total; never let the KB refresh push it past that.
  if (Date.now() - started > 45000) { out.push("- 📚 ข้ามการอัปเดตคลังกลางรอบนี้ (git ช้า)"); return; }
  try {
    const text = execFileSync(process.execPath, [tool, "sync", "--quiet", "--if-older", "12"], {
      cwd: KB, encoding: "utf8", timeout: 35000, stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    for (const line of text.split("\n").filter(Boolean)) out.push(`- ${line.trim()}`);
  } catch (e) {
    out.push(`- ! อัปเดตคลังกลางไม่สำเร็จ (ใช้สกิลที่มีอยู่ไปก่อน): ${String(e.message).split("\n")[0]}`);
  }
}

// ── 5. the project rules, from the central knowledge base ──
function projectRules() {
  try {
    out.push("", readFileSync(RULES, "utf8").replace(/^﻿/, "").trim());
  } catch {
    out.push(`- ! อ่านกติกาโปรเจกต์จากคลังกลางไม่ได้ (${RULES})`);
  }
}

const src = await source();
if (src !== "compact") {
  try { sync(); } catch (e) { out.push(`! sync ผิดพลาด: ${String(e.message).split("\n")[0]}`); }
}
pendingNotes();
reminders();
if (src !== "compact") centralKB();
projectRules();
console.log(`[claude-starter · ${me.label} · ${cfg.project}]${src === "compact" ? " (หลังสรุปบทสนทนา)" : ""}`);
console.log(out.join("\n"));
process.exit(0);
