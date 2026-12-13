// End-to-end test of the project system as a project sees it: throwaway projects that carry
// only the launcher (.claude/claude-starter.mjs), a temp copy of this kit standing in for the
// central knowledge base, a local bare "origin", and a second clone as "the other machine".
import { describe, it, before, after } from "node:test";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "../lib/expect.mjs";

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROJECT_KIT = path.join(KIT, "project");
const ID = ["-c", "user.name=test", "-c", "user.email=test@localhost.invalid"];
let tmp, kb, noKB, origin, a, b;

const git = (cwd, ...args) => execFileSync("git", [...ID, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
// CLAUDE_STARTER_HOME points the launcher at the temp KB — never this machine's real ~/.claude-starter.
const run = (cwd, cmd, { home = kb, input = "{}" } = {}) => spawnSync(process.execPath, [path.join(cwd, ".claude", "claude-starter.mjs"), cmd], {
  cwd, input, encoding: "utf8", env: { ...process.env, CLAUDE_STARTER_HOME: home },
});
const write = (cwd, f, s) => { fs.mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true }); fs.writeFileSync(path.join(cwd, f), s); };
const originLog = () => git(origin, "log", "--format=%s", "main");

/** A project as kb.mjs makes it, minus the templates the hooks don't read. */
function makeProject(dir, harness) {
  git(tmp, "init", "-q", "-b", "main", dir);
  write(dir, ".claude/claude-starter.mjs", fs.readFileSync(path.join(PROJECT_KIT, "dot-claude", "claude-starter.mjs"), "utf8"));
  write(dir, ".claude/settings.json", fs.readFileSync(path.join(PROJECT_KIT, "dot-claude", "settings.json"), "utf8"));
  write(dir, "harness.json", JSON.stringify({ project: "Test", branch: "main", autoSync: true, kbSync: false, ...harness }));
  write(dir, ".gitignore", ".env\n");
  write(dir, "log.md", "# log\n");
  write(dir, "TODO.md", "# TODO\n\n## 🔴 สำคัญ\n- [ ] first task\n");
}

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "harness-test-"));
  // The stand-in KB: this kit + a tools/kb.mjs that only reports how it was called.
  kb = path.join(tmp, "kb");
  fs.cpSync(KIT, path.join(kb, "kit"), { recursive: true });
  write(kb, "tools/kb.mjs", 'console.log("fake-kb " + process.argv.slice(2).join(" "));\n');
  noKB = path.join(tmp, "no-central-kb");
  origin = path.join(tmp, "origin.git");
  a = path.join(tmp, "a");
  b = path.join(tmp, "b");
  git(tmp, "init", "-q", "--bare", "-b", "main", origin);
  makeProject(a);
  git(a, "add", "-A");
  git(a, "commit", "-q", "-m", "init");
  git(a, "remote", "add", "origin", origin);
  git(a, "push", "-q", "-u", "origin", "main");
  git(tmp, "clone", "-q", origin, b);
  // The hooks fall back to their own identity when none is set, but the test machine may have one.
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("stop-check (auto commit + push)", () => {
  it("commits and pushes a changed file", () => {
    write(a, "src/app.txt", "hello\n");
    const r = run(a, "stop-check");
    expect(r.status, r.stderr).toBe(0);
    expect(originLog().split("\n")[0]).toMatch(/^auto\(.+\): sync 1 file\(s\) — src\/app\.txt$/);
  });

  it("HOLD_NOTES: pushes code but keeps knowledge files back", () => {
    fs.writeFileSync(path.join(a, ".git", "HOLD_NOTES"), "");
    write(a, "log.md", "# log\n- important note\n");
    write(a, "src/app.txt", "hello 2\n");
    const r = run(a, "stop-check");
    expect(r.status, r.stderr).toBe(0);
    expect(originLog().split("\n")[0]).toContain("src/app.txt");
    expect(git(a, "status", "--porcelain")).toContain("log.md");
    fs.rmSync(path.join(a, ".git", "HOLD_NOTES"));
    expect(run(a, "stop-check").status).toBe(0);
    expect(git(a, "status", "--porcelain")).toBe("");
  });

  it("refuses text that looks like a secret key", () => {
    write(a, "src/config.txt", "key = ghp_" + "a".repeat(36) + "\n");
    const r = run(a, "stop-check");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("คีย์");
    fs.rmSync(path.join(a, "src", "config.txt"));
  });

  it("rebases over the other machine's push", () => {
    git(b, "pull", "-q");
    write(b, "other.txt", "from b\n");
    git(b, "add", "-A");
    git(b, "commit", "-q", "-m", "from b");
    git(b, "push", "-q");
    write(a, "mine.txt", "from a\n");
    const r = run(a, "stop-check");
    expect(r.status, r.stderr).toBe(0);
    const log = originLog();
    expect(log).toContain("from b");
    expect(log.split("\n")[0]).toContain("mine.txt");
  });
});

describe("session-start", () => {
  it("after a compaction: rules and reminders again, but no git work", () => {
    const head = git(b, "rev-parse", "HEAD");
    const r = run(b, "session-start", { input: JSON.stringify({ source: "compact" }) });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("หลังสรุปบทสนทนา");
    expect(r.stdout).toContain("กติกาโปรเจกต์");
    expect(r.stdout).not.toContain("ดึงของใหม่");
    expect(git(b, "rev-parse", "HEAD")).toBe(head);
  });

  it("pulls new commits, reminds what to read, and prints the project rules from the KB", () => {
    const r = run(b, "session-start", { input: JSON.stringify({ source: "startup" }) });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("ดึงของใหม่");
    expect(r.stdout).toContain("log.md, TODO.md");
    expect(r.stdout).toContain("กติกาโปรเจกต์");
    expect(r.stdout).toContain("ห้ามคัดลอกสคริปต์ระบบ");
    expect(fs.existsSync(path.join(b, "mine.txt"))).toBe(true);
  });

  it("flags a project that still needs a kickoff", () => {
    write(b, "CLAUDE.md", "<!-- KICKOFF-PENDING -->\n");
    expect(run(b, "session-start").stdout).toContain("project-kickoff");
  });

  it("refreshes the central knowledge base through its own tool", () => {
    write(b, "harness.json", JSON.stringify({ project: "Test", branch: "main", kbSync: true }));
    const r = run(b, "session-start");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("- fake-kb sync --quiet --if-older 12");
  });

  it('"kbSync": false leaves the central knowledge base alone', () => {
    write(b, "harness.json", JSON.stringify({ project: "Test", branch: "main", kbSync: false }));
    const r = run(b, "session-start");
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("fake-kb");
  });
});

describe("a machine without the central knowledge base", () => {
  it("says how to get it, and blocks nothing", () => {
    const s = run(b, "session-start", { home: noKB });
    expect(s.status).toBe(0);
    expect(s.stdout).toContain("คลังความรู้ส่วนกลาง");
    expect(s.stdout).toContain("github.com/xanpill/claude-starter");
    expect(run(b, "stop-check", { home: noKB }).status).toBe(0);
  });
});

describe("check", () => {
  it("passes for a wired-up project", () => {
    const r = run(a, "check");
    expect(r.status, r.stdout).toBe(0);
    expect(r.stdout).toContain("✓ hook SessionStart → session-start");
    expect(r.stdout).toContain("✓ hook Stop → stop-check");
  });

  it("fails when the hooks are not wired", () => {
    const c = path.join(tmp, "c");
    makeProject(c);
    write(c, ".claude/settings.json", "{}");
    const r = run(c, "check");
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("✗ .claude/settings.json ยังไม่มี hook SessionStart");
  });
});

describe("todo-board", () => {
  it("serves the project's own TODO.md", async () => {
    // cwd elsewhere on purpose: the project must come from the launcher, not the current folder.
    const p = spawn(process.execPath, [path.join(a, ".claude", "claude-starter.mjs"), "todo-board"], {
      cwd: os.tmpdir(), env: { ...process.env, CLAUDE_STARTER_HOME: kb, PORT: "0" },
    });
    const exited = new Promise((ok) => p.once("exit", ok));
    try {
      const url = await new Promise((ok, fail) => {
        let text = "";
        p.stdout.on("data", (d) => {
          text += d;
          const m = /TODO board: (http:\/\/localhost:\d+)/.exec(text);
          if (m) ok(m[1]);
        });
        p.on("exit", (code) => fail(new Error(`board exited (${code}): ${text}`)));
        setTimeout(() => fail(new Error(`no URL after 10 s: ${text}`)), 10000);
      });
      const data = await (await fetch(`${url}/api/todo`)).json();
      expect(JSON.stringify(data.sections)).toContain("first task");
      expect(data.file).toBe(path.join(a, "TODO.md"));
    } finally {
      p.kill();
      await exited; // Windows keeps the temp folders locked until the board has really stopped
    }
  });
});
