// "Messages to the other machine" waiting for the owner's approval.
//
// Since 2026-11-30 (owner changed his mind) notes are sent automatically; only notes
// Claude HOLDS (it creates .git/HOLD_NOTES for something important to the system) wait
// here. Any uncommitted knowledge change is listed; once none is left, the hold is lifted.
//
// Knowledge files (log/TODO/HOST/CLAUDE.md, rules, docs — scripts/claude/knowledge-paths.mjs)
// are never auto-committed by the Stop hook. They sit as uncommitted changes until the
// owner looks at them on the board:
//   ✓  commit just that change (one diff hunk, or one new file) → pushed right away when
//      this process can push, otherwise by the Stop hook at the end of Claude's next turn
//   ✗  throw that change away (a copy is kept in .git/rejected-notes/ just in case)
//
// The commit is built in a TEMPORARY index (HEAD + this one hunk), so whatever else is
// modified or staged in the repo is never swept into it.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { KNOWLEDGE_PATHSPECS } from "../claude/knowledge-paths.mjs";

/** Pure: split `git diff` output into one item per hunk (tested in notes.test.mjs). */
export function parseDiff(text) {
  const items = [];
  let file = null;
  let header = [];
  let hunk = null;
  const flush = () => {
    if (hunk && file) items.push({ kind: "hunk", file: file.path, deleted: file.deleted, header: header.join("\n"), ...hunk });
    hunk = null;
  };
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      flush();
      file = { path: null, deleted: false };
      header = [line];
      continue;
    }
    if (!file) continue;
    if (!hunk) {
      if (line.startsWith("deleted file mode")) file.deleted = true;
      if (line.startsWith("+++ ")) file.path = line.slice(4).replace(/^b\//, "");
      if (line.startsWith("--- ") && line.slice(4) !== "/dev/null" && !file.path) file.path = line.slice(4).replace(/^a\//, "");
      if (line.startsWith("+++ /dev/null")) file.path = null; // deleted: keep the "--- a/" path
      if (line.startsWith("@@")) {
        if (!file.path) file.path = header.find((h) => h.startsWith("--- "))?.slice(6) || "";
        hunk = { at: line, lines: [] };
        continue;
      }
      header.push(line);
      continue;
    }
    if (line.startsWith("@@")) {
      flush();
      hunk = { at: line, lines: [] };
      continue;
    }
    if (/^[ +\-\\]/.test(line)) hunk.lines.push(line);
  }
  flush();
  for (const it of items) {
    if (!it.file) it.file = (it.header.match(/^--- a\/(.*)$/m) || [])[1] || "?";
    it.patch = `${it.header}\n${it.at}\n${it.lines.join("\n")}\n`;
    it.id = crypto.createHash("sha1").update(it.file + "\0" + it.at + "\0" + it.lines.join("\n")).digest("hex").slice(0, 12);
  }
  return items;
}

/**
 * Pure: undo one hunk in the working-tree text (replace its new side by its old side).
 * Matches lines ignoring a trailing \r, so CRLF and LF files both work; keeps the file's EOL.
 */
export function revertHunk(text, hunk) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const body = hunk.lines.filter((l) => !l.startsWith("\\"));
  const newSide = body.filter((l) => l[0] !== "-").map((l) => l.slice(1));
  const oldSide = body.filter((l) => l[0] !== "+").map((l) => l.slice(1));
  const want = Number((hunk.at.match(/\+(\d+)/) || [])[1] || 1) - 1;
  const matchAt = (i) => newSide.every((l, k) => (lines[i + k] ?? null) === l);
  // Search outward from the line number the hunk header gives.
  let at = -1;
  for (let d = 0; d <= lines.length && at === -1; d++) {
    if (want - d >= 0 && matchAt(want - d)) at = want - d;
    else if (d && want + d <= lines.length && matchAt(want + d)) at = want + d;
  }
  if (at === -1 || newSide.length === 0) throw new Error("หาตำแหน่งข้อความนี้ในไฟล์ไม่เจอ (ไฟล์เพิ่งถูกแก้?) — โหลดใหม่แล้วลองอีกครั้ง");
  lines.splice(at, newSide.length, ...oldSide);
  return lines.join(eol);
}

// ---------------------------------------------------------------------------
// git side (repo = the folder that holds .git)
// ---------------------------------------------------------------------------

export function createNotes(repo, branch = "main") {
  // The board service runs as LocalSystem: trust the repo explicitly, no prompts, Thai paths as-is.
  const base = ["-c", "safe.directory=*", "-c", "core.quotepath=off"];
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
  const git = (args, opts = {}) =>
    execFileSync("git", [...base, ...args], { cwd: repo, encoding: "utf8", timeout: 30000, env: { ...env, ...(opts.env || {}) }, input: opts.input, stdio: ["pipe", "pipe", "pipe"] });

  function list() {
    const diff = git(["diff", "HEAD", "--no-color", "--no-ext-diff", "-U3", "--", ...KNOWLEDGE_PATHSPECS]);
    const items = parseDiff(diff);
    const fresh = git(["ls-files", "--others", "--exclude-standard", "--", ...KNOWLEDGE_PATHSPECS]).split("\n").filter(Boolean);
    for (const f of fresh) {
      const full = path.join(repo, f);
      const text = fs.existsSync(full) ? fs.readFileSync(full, "utf8") : "";
      items.push({
        kind: "new",
        file: f,
        at: "ไฟล์ใหม่",
        lines: text.split(/\r?\n/).slice(0, 400).map((l) => "+" + l),
        id: crypto.createHash("sha1").update("new\0" + f + "\0" + text).digest("hex").slice(0, 12),
      });
    }
    return items.map(({ patch, header, ...rest }) => rest);
  }

  const findRaw = (id) => {
    const diff = git(["diff", "HEAD", "--no-color", "--no-ext-diff", "-U3", "--", ...KNOWLEDGE_PATHSPECS]);
    const hit = parseDiff(diff).find((i) => i.id === id);
    if (hit) return hit;
    const fresh = list().find((i) => i.id === id && i.kind === "new");
    if (fresh) return fresh;
    throw Object.assign(new Error("รายการนี้เปลี่ยนไปแล้ว — โหลดใหม่"), { stale: true });
  };

  /** ✓ — commit exactly this change on top of HEAD, then try to push. */
  function approve(id) {
    const item = findRaw(id);
    const tmpIndex = path.join(os.tmpdir(), `todo-board-index-${process.pid}-${Date.now()}`);
    const ix = { env: { GIT_INDEX_FILE: tmpIndex } };
    try {
      const head = git(["rev-parse", "HEAD"]).trim();
      git(["read-tree", "HEAD"], ix);
      if (item.kind === "new") {
        const blob = git(["hash-object", "-w", "--path", item.file, path.join(repo, item.file)]).trim();
        git(["update-index", "--add", "--cacheinfo", `100644,${blob},${item.file}`], ix);
      } else {
        git(["apply", "--cached", "--recount", "-"], { ...ix, input: item.patch });
      }
      const tree = git(["write-tree"], ix).trim();
      let who = [];
      try { git(["config", "user.email"]); } catch { who = ["-c", "user.name=TODO board", "-c", "user.email=todo-board@localhost.invalid"]; }
      const first = (item.lines.find((l) => l[0] === "+" && l.slice(1).trim()) || "+").slice(1).trim().slice(0, 60);
      const msg = `notes: ${item.file} — ${first}\n\nApproved by the owner on the TODO board (${os.hostname()}).`;
      const commit = git([...who, "commit-tree", tree, "-p", head, "-F", "-"], { input: msg }).trim();
      git(["update-ref", "-m", "todo-board: approve note", "HEAD", commit, head]);
      // The real index still holds the old version of this file → point it at the new HEAD.
      git(["reset", "-q", "--", item.file]);
    } finally {
      fs.rmSync(tmpIndex, { force: true });
    }
    let pushed = false;
    try {
      git(["push", "-q", "origin", `HEAD:${branch}`]);
      pushed = true;
    } catch { /* no credentials here (service account) or behind → the Stop hook pushes it */ }
    return { pushed };
  }

  /** ✗ — drop this change from the working tree (copy kept in .git/rejected-notes/). */
  function reject(id) {
    const item = findRaw(id);
    const keep = path.join(repo, ".git", "rejected-notes");
    fs.mkdirSync(keep, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const full = path.join(repo, item.file);
    if (item.kind === "new") {
      fs.renameSync(full, path.join(keep, `${stamp}-${path.basename(item.file)}`));
      return;
    }
    fs.writeFileSync(path.join(keep, `${stamp}-${path.basename(item.file)}.patch`), item.patch);
    if (item.deleted || !fs.existsSync(full)) {
      git(["checkout", "HEAD", "--", item.file]);
      return;
    }
    fs.writeFileSync(full, revertHunk(fs.readFileSync(full, "utf8"), item));
  }

  /** Nothing left to decide → lift the hold so the Stop hook sends notes again. */
  function releaseHoldIfEmpty() {
    if (list().length === 0) fs.rmSync(path.join(repo, ".git", "HOLD_NOTES"), { force: true });
  }

  return {
    list,
    approve: (id) => { const r = approve(id); releaseHoldIfEmpty(); return r; },
    reject: (id) => { reject(id); releaseHoldIfEmpty(); },
  };
}
