// TODO board — a live, editable view of a project's TODO.md for the owner.
//
//   node .claude/claude-starter.mjs todo-board [--open]   (in the project; todo-board.bat does this)
//     → http://localhost:<boardPort in harness.json> · --open also opens it in the browser
// Lives in the central knowledge base; the project comes from CLAUDE_STARTER_PROJECT.
//
// - TODO.md is the ONLY source of truth: the page re-reads it every 2 s, so
//   whatever Claude writes there shows up by itself.
// - Ticking a box writes "- [x]" into TODO.md; a comment becomes a
//   "💬 เจ้าของ (date): …" line under the item; the top box adds an item to the
//   "📥 ข้อความถึง Claude" section. Claude reads those on the next request.
// - Listens on 127.0.0.1 only (this PC). Writes need a custom header, which a
//   foreign web page can't send without a CORS preflight we never answer.
//
// Env: TODO_FILE (default <project>/TODO.md), PORT (default harness.json boardPort, else 8790; 0 = any free port).

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseTodo, toggleItem, addComment, addInbox, moveItem, zoneOf } from "./todo-md.mjs";
import { createNotes } from "./notes.mjs";
import { REPO, loadConfig } from "../claude/config.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const TODO_FILE = process.env.TODO_FILE || path.join(REPO, "TODO.md");
// This machine's own list (gitignored): items waiting for approval + "don't share" items.
const LOCAL_FILE = process.env.TODO_LOCAL_FILE || path.join(path.dirname(TODO_FILE), "TODO.local.md");
const CFG = loadConfig(REPO);
const PORT = process.env.PORT ? Number(process.env.PORT) : Number(CFG.boardPort || 8790);
const OPEN = process.argv.includes("--open");
// Project name goes into the page title (escaped: it is plain text, not HTML).
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const PAGE = fs.readFileSync(path.join(here, "page.html"), "utf8").replaceAll("{{BOARD_TITLE}}", esc(CFG.project));

// Knowledge-file changes waiting for the owner's ✓ before they reach the other machine.
const notes = createNotes(process.env.REPO_DIR || REPO, CFG.branch);

const FILES = { shared: TODO_FILE, local: LOCAL_FILE };
const fileOf = (which) => FILES[which === "local" ? "local" : "shared"];
const read = (file = TODO_FILE) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
const mtime = (file) => (fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0);
const version = () => `${mtime(TODO_FILE)}-${mtime(LOCAL_FILE)}`;

/** Both files as one list: pending first, then TODO.md, then this-machine-only. */
function allSections() {
  const tag = (file) => (s) => ({ ...s, file, zone: zoneOf(s.title)?.zone || "shared", target: zoneOf(s.title)?.target || null });
  const local = parseTodo(read(LOCAL_FILE)).map(tag("local"));
  const shared = parseTodo(read(TODO_FILE)).map(tag("shared"));
  return [...local.filter((s) => s.zone === "pending"), ...shared, ...local.filter((s) => s.zone !== "pending")];
}

// Write via a temp file + rename so a half-written file is never seen.
function write(md, file = TODO_FILE) {
  const tmp = file + ".board-tmp";
  fs.writeFileSync(tmp, md, "utf8");
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.writeFileSync(file, md, "utf8"); // e.g. file open in an editor
    fs.rmSync(tmp, { force: true });
  }
}

const stamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

function send(res, code, body, type = "application/json; charset=utf-8") {
  res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > 100_000) reject(new Error("too big"));
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(data || "{}"));
      } catch (e) {
        reject(e);
      }
    });
  });
}

const server = http.createServer(async (req, res) => {
  // Only this PC's browser, by name (blocks DNS-rebinding tricks).
  const host = (req.headers.host || "").replace(/:\d+$/, "");
  if (!["localhost", "127.0.0.1"].includes(host)) return send(res, 403, { error: "forbidden" });
  const url = new URL(req.url, "http://localhost");

  try {
    if (req.method === "GET" && url.pathname === "/") return send(res, 200, PAGE, "text/html; charset=utf-8");

    if (req.method === "GET" && url.pathname === "/api/todo") {
      const v = version();
      if (url.searchParams.get("v") === v) return send(res, 200, { unchanged: true, version: v });
      return send(res, 200, { version: v, file: TODO_FILE, localFile: LOCAL_FILE, sections: allSections() });
    }

    if (req.method === "GET" && url.pathname === "/api/notes") return send(res, 200, { items: notes.list() });

    if (req.method === "POST" && url.pathname.startsWith("/api/")) {
      if (req.headers["x-todo-board"] !== "1") return send(res, 403, { error: "forbidden" });
      const b = await readBody(req);
      if (url.pathname === "/api/notes/approve") {
        const r = notes.approve(String(b.id));
        return send(res, 200, { ok: true, pushed: r.pushed, items: notes.list(), version: version(), sections: allSections() });
      }
      if (url.pathname === "/api/notes/reject") {
        notes.reject(String(b.id));
        return send(res, 200, { ok: true, items: notes.list(), version: version(), sections: allSections() });
      }
      if (url.pathname === "/api/move") {
        // Approve / reject / share / unshare: moves an item between the two files.
        // Destination is written first, so a crash in between duplicates rather than loses it.
        const out = moveItem({ shared: read(TODO_FILE), local: read(LOCAL_FILE) }, b.action, b.line, b.expect);
        const toShared = b.action === "approve" || b.action === "share";
        write(toShared ? out.shared : out.local, toShared ? TODO_FILE : LOCAL_FILE);
        if (b.action !== "reject") write(toShared ? out.local : out.shared, toShared ? LOCAL_FILE : TODO_FILE);
        return send(res, 200, { ok: true, version: version(), sections: allSections() });
      }
      const file = url.pathname === "/api/inbox" ? TODO_FILE : fileOf(b.file);
      const md = read(file);
      let next;
      if (url.pathname === "/api/toggle") next = toggleItem(md, b.line, b.expect, !!b.checked);
      else if (url.pathname === "/api/comment") next = addComment(md, b.line, b.expect, b.text, "เจ้าของ", stamp());
      else if (url.pathname === "/api/inbox") next = addInbox(md, b.text, "เจ้าของ", stamp());
      else return send(res, 404, { error: "not found" });
      write(next, file);
      return send(res, 200, { ok: true, version: version(), sections: allSections() });
    }

    send(res, 404, { error: "not found" });
  } catch (e) {
    if (e?.stale) return send(res, 409, { error: e.message });
    send(res, 400, { error: String(e?.message || e) });
  }
});

function openBrowser(url) {
  const [cmd, args] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
    : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  try { spawn(cmd, args, { detached: true, stdio: "ignore" }).unref(); } catch { /* the URL is printed */ }
}

server.on("error", (e) => {
  // Already running (e.g. double-clicked twice): just show the board that is up.
  if (e.code === "EADDRINUSE") {
    console.log(`TODO board เปิดอยู่แล้วที่ http://localhost:${PORT}`);
    if (OPEN) openBrowser(`http://localhost:${PORT}`);
    process.exit(0);
  }
  throw e;
});

server.listen(PORT, "127.0.0.1", () => {
  const url = `http://localhost:${server.address().port}`;
  console.log(`TODO board: ${url}  (file: ${TODO_FILE})`);
  if (OPEN) openBrowser(url);
});
