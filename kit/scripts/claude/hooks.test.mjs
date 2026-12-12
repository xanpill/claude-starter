// End-to-end test of the git hooks in throwaway repos (temp folder + a local bare
// "origin"), so the auto-sync can be trusted before a project relies on it.
import { describe, it, before, after } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "../lib/expect.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ID = ["-c", "user.name=test", "-c", "user.email=test@localhost.invalid"];
let tmp, origin, a, b, noKB;

const git = (cwd, ...args) => execFileSync("git", [...ID, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
// CLAUDE_STARTER_HOME keeps the hooks away from this machine's real ~/.claude-starter.
const hook = (cwd, name, kb = noKB) => spawnSync("node", [path.join(cwd, "scripts", "claude", name)], {
  cwd, input: "{}", encoding: "utf8", env: { ...process.env, CLAUDE_STARTER_HOME: kb },
});
const write = (cwd, f, s) => { fs.mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true }); fs.writeFileSync(path.join(cwd, f), s); };
const originLog = () => git(origin, "log", "--format=%s", "main");

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "harness-test-"));
  noKB = path.join(tmp, "no-central-kb");
  origin = path.join(tmp, "origin.git");
  a = path.join(tmp, "a");
  b = path.join(tmp, "b");
  git(tmp, "init", "-q", "--bare", "-b", "main", origin);
  git(tmp, "init", "-q", "-b", "main", a);
  fs.cpSync(path.join(ROOT, "scripts"), path.join(a, "scripts"), { recursive: true });
  write(a, "harness.json", JSON.stringify({ project: "Test", branch: "main", autoSync: true }));
  write(a, ".gitignore", ".env\n");
  write(a, "log.md", "# log\n");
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
    const r = hook(a, "stop-check.mjs");
    expect(r.status, r.stderr).toBe(0);
    expect(originLog().split("\n")[0]).toMatch(/^auto\(.+\): sync 1 file\(s\) — src\/app\.txt$/);
  });

  it("HOLD_NOTES: pushes code but keeps knowledge files back", () => {
    fs.writeFileSync(path.join(a, ".git", "HOLD_NOTES"), "");
    write(a, "log.md", "# log\n- important note\n");
    write(a, "src/app.txt", "hello 2\n");
    const r = hook(a, "stop-check.mjs");
    expect(r.status, r.stderr).toBe(0);
    expect(originLog().split("\n")[0]).toContain("src/app.txt");
    expect(git(a, "status", "--porcelain")).toContain("log.md");
    fs.rmSync(path.join(a, ".git", "HOLD_NOTES"));
    expect(hook(a, "stop-check.mjs").status).toBe(0);
    expect(git(a, "status", "--porcelain")).toBe("");
  });

  it("refuses text that looks like a secret key", () => {
    write(a, "src/config.txt", "key = ghp_" + "a".repeat(36) + "\n");
    const r = hook(a, "stop-check.mjs");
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
    const r = hook(a, "stop-check.mjs");
    expect(r.status, r.stderr).toBe(0);
    const log = originLog();
    expect(log).toContain("from b");
    expect(log.split("\n")[0]).toContain("mine.txt");
  });
});

describe("session-start", () => {
  it("pulls new commits and reminds what to read", () => {
    const r = hook(b, "session-start.mjs");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("ดึงของใหม่");
    expect(r.stdout).toContain("log.md, TODO.md");
    expect(fs.existsSync(path.join(b, "mine.txt"))).toBe(true);
  });

  it("flags a project that still needs a kickoff", () => {
    write(b, "CLAUDE.md", "<!-- KICKOFF-PENDING -->\n");
    expect(hook(b, "session-start.mjs").stdout).toContain("project-kickoff");
  });

  it("points to the central knowledge base when this machine has none", () => {
    const r = hook(b, "session-start.mjs");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("คลังความรู้ส่วนกลาง");
    expect(r.stdout).toContain("github.com/xanpill/claude-starter");
  });

  it("refreshes the central knowledge base through its own tool", () => {
    const kb = path.join(tmp, "fake-kb");
    write(kb, "tools/kb.mjs", 'console.log("fake-kb " + process.argv.slice(2).join(" "));\n');
    const r = hook(b, "session-start.mjs", kb);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("- fake-kb sync --quiet --if-older 12");
  });

  it('"kbSync": false leaves the central knowledge base alone', () => {
    const kb = path.join(tmp, "fake-kb");
    write(b, "harness.json", JSON.stringify({ project: "Test", branch: "main", kbSync: false }));
    const r = hook(b, "session-start.mjs", kb);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("fake-kb");
    expect(r.stdout).not.toContain("คลังความรู้ส่วนกลาง");
  });
});
