#!/usr/bin/env node
// Stop hook of every kit project (.claude/settings.json → .claude/claude-starter.mjs → here,
// in the central knowledge base) — when a turn ends, anything left uncommitted / unpushed
// is committed and pushed, so the next session (or the other machine) sees it. The
// *writing* of notes is still Claude's job; this only ships them.
//
//   1. git add -A (respects .gitignore) + secret guard
//      — knowledge files (knowledge-paths.mjs) included UNLESS .git/HOLD_NOTES exists:
//        then they wait for the owner's ✓ / ✗ on the TODO board.
//   2. commit "auto(<machine>): ..." if anything changed
//   3. git pull --rebase, then push (skipped when there is no `origin` yet)
// Any failure → exit 2 once (stderr goes back to Claude, which must fix it or tell
// the user). `stop_hook_active` = already blocked this turn → let it end (no loop).
// harness.json "autoSync": false turns all of this off.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { REPO, loadConfig, machine } from "./config.mjs";
import { isKnowledge, EXCLUDE_KNOWLEDGE } from "./knowledge-paths.mjs";

const cfg = loadConfig();
if (!cfg.autoSync) process.exit(0);
const me = machine(cfg);
const BR = cfg.branch;
const git = (args, timeout = 60000) =>
  execFileSync("git", args, { cwd: REPO, encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"] }).trimEnd();

// Never auto-commit these even if .gitignore misses them.
const SECRET_FILE = /(^|\/)(\.env(\..*)?|.*\.(pem|key|p12|pfx|keystore|jks)|client_secret.*\.json|credentials.*\.json|service-account.*\.json|id_rsa.*|wifi.*\.txt)$/i;
const SECRET_TEXT = /(-----BEGIN [A-Z ]*PRIVATE KEY-----|sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{32,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[baprs]-[A-Za-z0-9-]{10,})/;

let input = {};
try {
  const raw = await new Promise((ok) => { let s = ""; process.stdin.on("data", (d) => (s += d)); process.stdin.on("end", () => ok(s)); setTimeout(() => ok(s), 3000); });
  input = raw ? JSON.parse(raw) : {};
} catch { /* treat as first stop */ }
const blockedBefore = !!input.stop_hook_active;

function fail(msg) {
  if (blockedBefore) process.exit(0); // already told Claude once this turn
  process.stderr.write(`🔴 auto-sync (กติกา: ข้อความตอนเริ่ม session · ~/.claude-starter/kit/shared-knowledge.md): ${msg}\n` +
    "แก้ให้ขึ้น git ได้ หรือบอกผู้ใช้ตรงๆ ในคำตอบว่าอะไรยังไม่ขึ้น git และทำไม\n");
  process.exit(2);
}

try {
  try { git(["rev-parse", "--git-dir"]); } catch { process.exit(0); } // not a git repo (yet)
  // A machine without git user.name/email still gets to commit/rebase.
  let who = [];
  try { git(["config", "user.email"]); } catch { who = ["-c", `user.name=${cfg.project} auto-sync`, "-c", "user.email=auto-sync@localhost.invalid"]; }
  if (git(["rev-parse", "--abbrev-ref", "HEAD"]) !== BR) process.exit(0); // only sync the main branch
  // Don't touch a repo in the middle of a merge/rebase someone is doing by hand.
  if (/rebase in progress|You have unmerged paths|All conflicts fixed/.test(git(["status"]))) fail("repo อยู่ระหว่าง merge/rebase — ไม่ได้ commit อัตโนมัติ");

  const hold = existsSync(join(REPO, ".git", "HOLD_NOTES"));
  const changed = git(["status", "--porcelain"]).split("\n").filter(Boolean)
    .map((l) => l.slice(3).replace(/^.* -> /, "").replace(/^"|"$/g, ""))
    .filter((f) => !hold || !isKnowledge(f));
  if (changed.length) {
    const bad = changed.filter((f) => SECRET_FILE.test(f));
    if (bad.length) fail(`เจอไฟล์ที่อาจเป็นความลับ ไม่ commit ให้: ${bad.join(", ")} — ใส่ .gitignore หรือย้ายออก`);
    git(["add", "-A", "--", ".", ...(hold ? EXCLUDE_KNOWLEDGE : [])]);
    if (SECRET_TEXT.test(git(["diff", "--cached"], 60000))) {
      git(["reset", "-q"]);
      fail("ในไฟล์ที่แก้มีข้อความหน้าตาเหมือนคีย์/รหัสลับ — ไม่ commit ให้ ตรวจแล้วเอาออกก่อน");
    }
    const names = git(["diff", "--cached", "--name-only"]).split("\n").filter(Boolean);
    if (names.length) {
      const list = names.slice(0, 6).join(", ") + (names.length > 6 ? ` +${names.length - 6}` : "");
      git([...who, "commit", "-q", "-m", `auto(${me.slug}): sync ${names.length} file(s) — ${list}`, "-m", `Auto-committed by the Stop hook on ${me.host}.`]);
    }
  }

  if (!git(["remote"]).split("\n").includes("origin")) process.exit(0); // local-only project
  git(["fetch", "-q", "origin"]);
  let remoteHas = true;
  try { git(["rev-parse", "--verify", "-q", `origin/${BR}`]); } catch { remoteHas = false; }
  if (remoteHas) {
    if (Number(git(["rev-list", "--count", `origin/${BR}..HEAD`]) || 0) === 0) process.exit(0);
    if (Number(git(["rev-list", "--count", `HEAD..origin/${BR}`]) || 0) > 0) {
      try { git([...who, "rebase", "-q", "--autostash", `origin/${BR}`], 120000); }
      catch { try { git(["rebase", "--abort"]); } catch {} fail("commit แล้วแต่ rebase ชนกับของจากอีกเครื่อง — ต้องแก้ conflict เองแล้ว push"); }
    }
  }
  try { git(["push", "-q", "-u", "origin", `HEAD:${BR}`], 120000); }
  catch (e) { fail(`commit แล้วแต่ push ไม่ได้ (เน็ต/สิทธิ์): ${String(e.stderr || e.message).split("\n")[0]}`); }
  process.exit(0);
} catch (e) {
  fail(`sync ไม่สำเร็จ: ${String(e.stderr || e.message).split("\n")[0]}`);
}
