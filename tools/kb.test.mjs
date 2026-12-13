// Tests for tools/kb.mjs — run from the repo root: node --test
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_PARENT, KB, LEARN, MARK, createProject, ensureIdentity, hookCommand, installMachineHooks, installRules, installSkills,
  kbChanges, learnCheck, parentRules, parseFrontmatter, renderCatalog, sync, validate,
} from "./kb.mjs";

let tmp;
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kb-test-")); });
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const read = (file) => fs.readFileSync(file, "utf8");
const gitOut = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();

const DESC = "ทำเรื่องหนึ่งที่ใช้ซ้ำได้หลายโปรเจกต์ ใช้เมื่อเจ้าของขอเรื่องนี้";
const skillText = ({ name, description = DESC, category = "workflow", body = "# หัวข้อ\n\nเนื้อหา\n" }) =>
  `---\nname: ${name}\ndescription: ${description}\nmetadata:\n  category: ${category}\n---\n\n${body}`;

function makeKB(dir, skills = {}, rules = {}) {
  for (const [name, text] of Object.entries(skills)) write(path.join(dir, "skills", name, "SKILL.md"), text);
  for (const [file, text] of Object.entries(rules)) write(path.join(dir, "rules", file), text);
  return dir;
}

describe("parseFrontmatter", () => {
  it("reads plain, quoted and folded values plus the metadata map (CRLF too)", () => {
    const { data, body, errors } = parseFrontmatter([
      "---", "name: demo", 'description: "a: quoted # value"', "when_to_use: >", "  first line", "  second line",
      "metadata:", "  category: ui-pyqt6", "  tags: [pyqt6, 'dpi']", "---", "# Body", "",
    ].join("\r\n"));
    assert.deepEqual(errors, []);
    assert.equal(data.name, "demo");
    assert.equal(data.description, "a: quoted # value");
    assert.equal(data.when_to_use, "first line second line");
    assert.deepEqual(data.metadata, { category: "ui-pyqt6", tags: ["pyqt6", "dpi"] });
    assert.match(body, /^# Body/);
  });

  it("flags plain values that real YAML would misread", () => {
    const { errors } = parseFrontmatter("---\nname: x\ndescription: ใช้เมื่อ: อะไรก็ได้\ntitle: เรื่อง #1\nother: [ok]\n---\n");
    assert.equal(errors.length, 2, errors.join("\n")); // ": " in a plain value, " #" starting a comment
  });

  it("reports a file without frontmatter", () => {
    assert.equal(parseFrontmatter("# no frontmatter").data, null);
  });
});

describe("validate + catalog", () => {
  it("accepts good skills and groups the catalog by category (meta first)", () => {
    const kb = makeKB(path.join(tmp, "kb-good"), {
      "b-skill": skillText({ name: "b-skill", category: "windows" }),
      "a-skill": skillText({ name: "a-skill", category: "meta" }),
    }, { "working.md": "# วิธีทำงาน\n- ข้อหนึ่ง\n" });
    const { errors, skills, rules } = validate(kb);
    assert.deepEqual(errors, []);
    const cat = renderCatalog(skills, rules);
    assert.match(cat, /\[working\.md\]\(rules\/working\.md\) — วิธีทำงาน/);
    assert.ok(cat.indexOf("a-skill") < cat.indexOf("b-skill"), "meta before windows");
  });

  it("rejects wrong names, missing category, secrets, personal paths and leftover placeholders", () => {
    const kb = makeKB(path.join(tmp, "kb-bad"), {
      "right-name": skillText({ name: "wrong-name" }),
      "no-cat": `---\nname: no-cat\ndescription: ${DESC}\n---\n# x\n`,
      leaky: skillText({ name: "leaky", body: `# x\nkey ghp_${"a".repeat(36)}\nC:\\Users\\Somebody\\file.txt\n{{PROJECT_NAME}}\n` }),
      Bad_Name: skillText({ name: "Bad_Name" }),
    });
    const { errors } = validate(kb);
    const has = (re) => assert.ok(errors.some((e) => re.test(e)), `no error matching ${re}:\n${errors.join("\n")}`);
    has(/^skills\/right-name: name "wrong-name"/);
    has(/^skills\/no-cat: ไม่มี metadata\.category/);
    has(/^skills\/leaky\/SKILL\.md: มีข้อความหน้าตาเหมือนคีย์/);
    has(/^skills\/leaky\/SKILL\.md: มี path ของเครื่องจริง/);
    has(/^skills\/leaky\/SKILL\.md: มีตัวแปรแม่แบบ/);
    has(/^skills\/Bad_Name: name ต้องเป็น/);
  });

  it("allows placeholder paths like %USERPROFILE% and C:\\Users\\<name>", () => {
    const kb = makeKB(path.join(tmp, "kb-paths"), {
      ok: skillText({ name: "ok", body: "# x\n%USERPROFILE%\\Downloads · C:\\Users\\<name>\\x · ~/.claude-starter\n" }),
    });
    assert.deepEqual(validate(kb).errors, []);
  });
});

describe("the real knowledge base", () => {
  it("passes check and CATALOG.md is up to date", () => {
    const { errors, skills, rules } = validate(KB);
    assert.deepEqual(errors, []);
    const onDisk = read(path.join(KB, "CATALOG.md")).replace(/\r\n/g, "\n");
    assert.equal(onDisk, renderCatalog(skills, rules), "CATALOG.md is stale: run node tools/kb.mjs check");
  });
});

describe("install into ~/.claude (links into the KB, no copies)", () => {
  const LINK = process.platform === "win32" ? "junction" : "dir";
  const real = (p) => fs.realpathSync(p).toLowerCase();
  const isLinkTo = (link, target) => fs.lstatSync(link).isSymbolicLink() && real(link) === real(target);
  const exists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };

  it("links new skills, turns our old copies into links, never touches the owner's own", () => {
    const kb = makeKB(path.join(tmp, "kb-inst"), {
      fresh: skillText({ name: "fresh" }),
      legacy: skillText({ name: "legacy" }),
      copied: skillText({ name: "copied" }),
      mine: skillText({ name: "mine" }),
    });
    const home = path.join(tmp, "home-inst");
    const sk = (...p) => path.join(home, "skills", ...p);
    write(sk("legacy", "SKILL.md"), "old copy");
    write(sk("legacy", ".from_knowledge_library"), "installed from the old library");
    write(sk("copied", "SKILL.md"), "old copy");
    write(sk("copied", MARK), "");
    write(sk("mine", "SKILL.md"), "the owner's own skill");
    write(sk("gone", "SKILL.md"), "dropped from the KB");
    write(sk("gone", MARK), "");
    write(sk("unrelated", "SKILL.md"), "not ours, not in the KB");

    let r = installSkills(kb, home);
    assert.deepEqual(r.added, ["fresh"]);
    assert.deepEqual(r.converted.sort(), ["copied", "legacy"]);
    assert.deepEqual(r.conflicts, ["mine"]);
    assert.deepEqual(r.removed, ["gone"]);
    assert.deepEqual([...r.copies, ...r.failed], []);
    for (const n of ["fresh", "legacy", "copied"]) assert.ok(isLinkTo(sk(n), path.join(kb, "skills", n)), `${n} is a link into the KB`);
    assert.equal(read(sk("legacy", "SKILL.md")), read(path.join(kb, "skills", "legacy", "SKILL.md")));
    assert.ok(!fs.existsSync(path.join(kb, "skills", "legacy", MARK)), "no marker is written into the KB");
    assert.equal(read(sk("mine", "SKILL.md")), "the owner's own skill");
    assert.ok(fs.existsSync(sk("unrelated", "SKILL.md")));
    assert.ok(!exists(sk("gone")));
    assert.deepEqual(fs.readdirSync(path.join(home, ".claude-starter-old")), [], "replaced copies are deleted");

    r = installSkills(kb, home);
    assert.deepEqual([...r.added, ...r.converted, ...r.relinked, ...r.removed], [], "second run changes nothing");
    assert.equal(r.total, 3);

    // An edit in the KB is live through the link: nothing to install.
    write(path.join(kb, "skills", "fresh", "reference.md"), "extra file");
    assert.equal(read(sk("fresh", "reference.md")), "extra file");
  });

  it("unlinks a skill the KB dropped without deleting anything in the KB", () => {
    const kb = makeKB(path.join(tmp, "kb-drop"), { keep: skillText({ name: "keep" }), drop: skillText({ name: "drop" }) });
    const home = path.join(tmp, "home-drop");
    installSkills(kb, home);
    fs.rmSync(path.join(kb, "skills", "drop"), { recursive: true }); // what `git pull` does
    const r = installSkills(kb, home);
    assert.deepEqual(r.removed, ["drop"]);
    assert.ok(!exists(path.join(home, "skills", "drop")));
    assert.ok(fs.existsSync(path.join(kb, "skills", "keep", "SKILL.md")));
    assert.ok(isLinkTo(path.join(home, "skills", "keep"), path.join(kb, "skills", "keep")));
  });

  it("relinks links into another clone and broken ones, leaves the owner's own links alone", () => {
    const kb = makeKB(path.join(tmp, "kb-main"), {
      a: skillText({ name: "a" }), b: skillText({ name: "b" }), c: skillText({ name: "c" }),
    });
    const other = makeKB(path.join(tmp, "kb-other"), { a: skillText({ name: "a" }) });
    write(path.join(other, "tools", "kb.mjs"), "// another clone of the knowledge base\n");
    const mine = path.join(tmp, "my-own-skills", "c");
    write(path.join(mine, "SKILL.md"), "mine");
    const home = path.join(tmp, "home-relink");
    const sk = (...p) => path.join(home, "skills", ...p);
    fs.mkdirSync(sk(), { recursive: true });
    fs.symlinkSync(path.join(other, "skills", "a"), sk("a"), LINK);
    fs.symlinkSync(path.join(tmp, "deleted-clone", "skills", "b"), sk("b"), LINK); // broken
    fs.symlinkSync(mine, sk("c"), LINK);
    const r = installSkills(kb, home);
    assert.deepEqual(r.relinked.sort(), ["a", "b"]);
    assert.deepEqual(r.conflicts, ["c"]);
    assert.ok(isLinkTo(sk("a"), path.join(kb, "skills", "a")));
    assert.ok(isLinkTo(sk("b"), path.join(kb, "skills", "b")));
    assert.equal(read(sk("c", "SKILL.md")), "mine");
    assert.ok(fs.existsSync(path.join(other, "skills", "a", "SKILL.md")), "the other clone is untouched");
  });

  it("--copy keeps marked copies up to date; back to links afterwards", () => {
    const kb = makeKB(path.join(tmp, "kb-copy"), { x: skillText({ name: "x" }) });
    const home = path.join(tmp, "home-copy");
    const sk = (...p) => path.join(home, "skills", ...p);
    let r = installSkills(kb, home, { copy: true });
    assert.deepEqual(r.copies, ["x"]);
    assert.ok(!fs.lstatSync(sk("x")).isSymbolicLink());
    assert.ok(fs.existsSync(sk("x", MARK)));
    write(path.join(kb, "skills", "x", "SKILL.md"), skillText({ name: "x", body: "# ใหม่\n" }));
    installSkills(kb, home, { copy: true });
    assert.equal(read(sk("x", "SKILL.md")), read(path.join(kb, "skills", "x", "SKILL.md")));
    r = installSkills(kb, home);
    assert.deepEqual(r.converted, ["x"]);
    assert.ok(isLinkTo(sk("x"), path.join(kb, "skills", "x")));
  });

  it("gives skills that failed the check no link", () => {
    const kb = makeKB(path.join(tmp, "kb-skip"), { half: skillText({ name: "half" }) });
    const home = path.join(tmp, "home-skip");
    const r = installSkills(kb, home, { skip: new Set(["half"]) });
    assert.deepEqual(r.added, []);
    assert.ok(!exists(path.join(home, "skills", "half")));
  });

  it("links rules/claude-starter, replacing our old copied folder", () => {
    const kb = makeKB(path.join(tmp, "kb-rules"), {}, { "a.md": "# A\n" });
    const home = path.join(tmp, "home-rules");
    const dst = path.join(home, "rules", "claude-starter");
    write(path.join(dst, "a.md"), "# old copy\n");
    write(path.join(dst, "b.md"), "# a rule the KB dropped\n");
    write(path.join(dst, MARK), "");
    let r = installRules(kb, home);
    assert.equal(r.action, "converted");
    assert.ok(isLinkTo(dst, path.join(kb, "rules")));
    assert.deepEqual(fs.readdirSync(dst), ["a.md"]);
    r = installRules(kb, home);
    assert.equal(r.action, null);
    write(path.join(kb, "rules", "c.md"), "# C\n"); // a new rule arrives with no install step
    assert.ok(fs.existsSync(path.join(dst, "c.md")));
    fs.unlinkSync(dst);
    assert.ok(fs.existsSync(path.join(kb, "rules", "a.md")), "removing the link leaves the KB alone");
  });

  it("does not take over a rules/claude-starter folder it did not create", () => {
    const home = path.join(tmp, "home-rules-owned");
    write(path.join(home, "rules", "claude-starter", "mine.md"), "# mine\n");
    const r = installRules(makeKB(path.join(tmp, "kb-rules2"), {}, { "a.md": "# A\n" }), home);
    assert.equal(r.conflict, true);
    assert.ok(!fs.existsSync(path.join(home, "rules", "claude-starter", "a.md")));
    assert.equal(read(path.join(home, "rules", "claude-starter", "mine.md")), "# mine\n");
  });
});

describe("sync report helpers", () => {
  it("kbChanges lists skills and rules added, edited and removed between two commits", () => {
    const kb = makeKB(path.join(tmp, "kb-git"), {
      kept: skillText({ name: "kept" }), edited: skillText({ name: "edited" }), dropped: skillText({ name: "dropped" }),
    }, { "old.md": "# old\n", "same.md": "# same\n" });
    const id = ["-c", "user.name=t", "-c", "user.email=t@localhost.invalid"];
    const g = (...a) => execFileSync("git", ["-C", kb, ...id, ...a], { encoding: "utf8" }).trim();
    execFileSync("git", ["init", "-q", "-b", "main", kb]);
    g("add", "-A");
    g("commit", "-q", "-m", "one");
    const from = g("rev-parse", "HEAD");
    write(path.join(kb, "skills", "edited", "notes.md"), "more\n");
    fs.rmSync(path.join(kb, "skills", "dropped"), { recursive: true });
    write(path.join(kb, "skills", "brand-new", "SKILL.md"), skillText({ name: "brand-new" }));
    write(path.join(kb, "rules", "old.md"), "# old, edited\n");
    write(path.join(kb, "rules", "new.md"), "# new\n");
    g("add", "-A");
    g("commit", "-q", "-m", "two");
    const ch = kbChanges(kb, from, g("rev-parse", "HEAD"));
    assert.deepEqual(ch.skills, { added: ["brand-new"], updated: ["edited"], removed: ["dropped"] });
    assert.deepEqual(ch.rules, { added: ["new.md"], updated: ["old.md"], removed: [] });
  });

  it("ensureIdentity gives a clone without any git identity a neutral one, and keeps an existing one", () => {
    const repo = path.join(tmp, "kb-identity");
    execFileSync("git", ["init", "-q", repo]);
    const emptyGlobal = path.join(tmp, "empty-gitconfig");
    write(emptyGlobal, "");
    const saved = { g: process.env.GIT_CONFIG_GLOBAL, s: process.env.GIT_CONFIG_NOSYSTEM };
    process.env.GIT_CONFIG_GLOBAL = emptyGlobal;
    process.env.GIT_CONFIG_NOSYSTEM = "1";
    try {
      assert.equal(ensureIdentity(repo), true);
      assert.equal(gitOut(repo, "config", "user.email"), "claude-starter@localhost.invalid");
      assert.equal(ensureIdentity(repo), false, "second call leaves it alone");
    } finally {
      for (const [k, v] of [["GIT_CONFIG_GLOBAL", saved.g], ["GIT_CONFIG_NOSYSTEM", saved.s]]) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

describe("createProject (real kit/project)", () => {
  it("creates a new project: own files + launcher only, filled templates, one clean commit, check passes", async () => {
    const r = await createProject({ name: "DemoApp", parent: path.join(tmp, "work"), machine: "เครื่อง Test" });
    const p = (f) => path.join(r.target, f);
    for (const f of [".claude/settings.json", ".claude/launch.json", ".claude/claude-starter.mjs", "CLAUDE.md",
      "harness.json", "TODO.md", "log.md", "docs/ARCHITECTURE.md", "todo-board.bat"]) {
      assert.ok(fs.existsSync(p(f)), `missing ${f}`);
    }
    // The system itself stays in the knowledge base: no copied scripts or rules.
    for (const f of ["dot-claude", "scripts", ".claude/rules"]) assert.ok(!fs.existsSync(p(f)), `${f} should not be in the project`);
    assert.equal(r.test, "passed", r.test);
    assert.match(read(p("todo-board.bat")), /claude-starter\.mjs todo-board --open\r\n/);
    assert.doesNotMatch(read(p("todo-board.bat")).replace(/\r\n/g, ""), /\n/, "todo-board.bat has CRLF line endings only");
    assert.deepEqual(gitOut(r.target, "ls-files").split("\n").filter((f) => f.endsWith(".tmpl")), []);
    for (const f of ["CLAUDE.md", "harness.json", "TODO.md", "log.md", "docs/ARCHITECTURE.md", ".claude/launch.json"]) {
      assert.doesNotMatch(read(p(f)), /\{\{[A-Z_]+\}\}/, `placeholder left in ${f}`);
    }
    const cfg = JSON.parse(read(p("harness.json")));
    assert.equal(cfg.project, "DemoApp");
    assert.equal(cfg.boardPort, r.port);
    assert.match(read(p("CLAUDE.md")), /KICKOFF-PENDING/);
    assert.equal(gitOut(r.target, "log", "--format=%s"), "Initial project from claude-starter");
    assert.equal(gitOut(r.target, "status", "--porcelain"), "");
  });

  it("refuses a folder that already has files", async () => {
    await assert.rejects(createProject({ name: "DemoApp", parent: path.join(tmp, "work"), skipTest: true }), /ไม่ว่าง/);
  });

  it("adopts an existing repo: never overwrites, commits only the kit's own files", async () => {
    const dir = path.join(tmp, "old-app");
    write(path.join(dir, "CLAUDE.md"), "# My rules\n");
    write(path.join(dir, ".gitignore"), "dist/\n");
    write(path.join(dir, "TODO.md"), "# my todo\n");
    const id = ["-c", "user.name=t", "-c", "user.email=t@localhost.invalid"];
    execFileSync("git", ["init", "-q", "-b", "main", dir]);
    execFileSync("git", ["-C", dir, ...id, "add", "-A"]);
    execFileSync("git", ["-C", dir, ...id, "commit", "-q", "-m", "mine"]);
    write(path.join(dir, "work-in-progress.txt"), "the owner's uncommitted work\n");

    const r = await createProject({ existing: true, path: dir });
    assert.equal(r.test, "passed", r.test);
    assert.match(read(path.join(dir, "CLAUDE.md")), /^# My rules[\s\S]*@CLAUDE\.starter\.md/);
    assert.ok(fs.existsSync(path.join(dir, "CLAUDE.starter.md")));
    assert.equal(read(path.join(dir, "TODO.md")), "# my todo\n");
    const gi = read(path.join(dir, ".gitignore"));
    assert.match(gi, /^dist\//);
    assert.match(gi, /^\.env$/m);
    assert.equal(gitOut(dir, "log", "-1", "--format=%s"), "Add claude-starter kit");
    assert.match(gitOut(dir, "status", "--porcelain"), /\?\? work-in-progress\.txt/);
  });
});

describe("where new projects go", () => {
  it("defaults to Downloads/ClaudeProjects", () => {
    assert.match(DEFAULT_PARENT.replace(/\\/g, "/"), /\/Downloads\/ClaudeProjects$/);
  });

  it("parentRules finds another project's rules above, not the owner's own ~/.claude", () => {
    const home = path.join(tmp, "pr-home");
    write(path.join(home, ".claude", "rules", "x.md"), "# rules for every project\n");
    write(path.join(home, "Work", "CLAUDE.md"), "# another project\n");
    write(path.join(home, "Work", "Inner", ".claude", "rules", "r.md"), "# its rules\n");
    const mine = (target) => parentRules(target, { home }).filter((p) => p.startsWith(home));
    assert.deepEqual(mine(path.join(home, "Downloads", "ClaudeProjects", "App")), []);
    assert.deepEqual(mine(path.join(home, "Work", "Inner", "App")).sort(),
      [path.join(home, "Work", "CLAUDE.md"), path.join(home, "Work", "Inner", ".claude", "rules")].sort());
  });

  it("refuses a new project under another project's rules unless that is intended", async () => {
    const parent = path.join(tmp, "pr-shared");
    write(path.join(parent, "CLAUDE.md"), "# managed by another project\n");
    await assert.rejects(createProject({ name: "Leaky", parent, skipTest: true }), /กฎของโปรเจกต์อื่น[\s\S]*--allow-parent-rules/);
    assert.ok(!fs.existsSync(path.join(parent, "Leaky")), "nothing created");
    const r = await createProject({ name: "Shared", parent, skipTest: true, allowParentRules: true });
    assert.ok(fs.existsSync(path.join(r.target, "CLAUDE.md")));
    assert.ok(r.notes.some((n) => n.includes(path.join(parent, "CLAUDE.md"))), r.notes.join("\n"));
  });
});

describe("machine hooks (~/.claude/settings.json)", () => {
  const kb = () => path.join(tmp, "mh-kb");
  const settingsOf = (home) => JSON.parse(read(path.join(home, "settings.json")));
  const commands = (s, event) => (s.hooks?.[event] || []).flatMap((g) => g.hooks.map((h) => h.command));

  it("adds both hooks and keeps every other setting and hook", () => {
    const home = path.join(tmp, "mh-home");
    const other = { matcher: "Bash", hooks: [{ type: "command", command: "echo mine" }] };
    write(path.join(home, "settings.json"), JSON.stringify({ theme: "dark", hooks: { PreToolUse: [other], Stop: [{ hooks: [{ type: "command", command: "echo stop" }] }] } }));
    assert.deepEqual(installMachineHooks(kb(), home), { action: "added", error: null });
    const s = settingsOf(home);
    assert.equal(s.theme, "dark");
    assert.deepEqual(s.hooks.PreToolUse, [other]);
    assert.deepEqual(commands(s, "Stop"), ["echo stop", hookCommand(kb(), "stop")]);
    assert.deepEqual(commands(s, "SessionStart"), [hookCommand(kb(), "session-start")]);
    assert.doesNotMatch(hookCommand(kb(), "stop"), /\\/, "forward slashes work in every shell");
    const before = read(path.join(home, "settings.json"));
    assert.deepEqual(installMachineHooks(kb(), home), { action: null, error: null }, "second run changes nothing");
    assert.equal(read(path.join(home, "settings.json")), before);
  });

  it("follows a moved knowledge base, then comes out cleanly", () => {
    const home = path.join(tmp, "mh-home");
    const moved = path.join(tmp, "mh-kb-moved");
    assert.equal(installMachineHooks(moved, home).action, "updated");
    const s = settingsOf(home);
    assert.deepEqual(commands(s, "Stop"), ["echo stop", hookCommand(moved, "stop")]);
    assert.deepEqual(commands(s, "SessionStart"), [hookCommand(moved, "session-start")]);
    assert.equal(installMachineHooks(moved, home, { remove: true }).action, "removed");
    const after = settingsOf(home);
    assert.deepEqual(commands(after, "Stop"), ["echo stop"]);
    assert.equal(after.hooks.SessionStart, undefined);
    assert.equal(after.hooks.PreToolUse.length, 1);
    assert.equal(after.theme, "dark");
    assert.equal(installMachineHooks(moved, home, { remove: true }).action, null);
  });

  it("creates the file when there is none, and never rewrites one it cannot read", () => {
    const fresh = path.join(tmp, "mh-fresh");
    assert.equal(installMachineHooks(kb(), fresh).action, "added");
    assert.equal(commands(settingsOf(fresh), "Stop").length, 1);
    const bad = path.join(tmp, "mh-bad");
    write(path.join(bad, "settings.json"), "{ not json");
    const r = installMachineHooks(kb(), bad);
    assert.equal(r.action, null);
    assert.match(r.error, /JSON/);
    assert.equal(read(path.join(bad, "settings.json")), "{ not json");
  });
});

describe("sync: lock + machine hooks switch", () => {
  const kbDir = () => makeKB(path.join(tmp, "sy-kb"), { "one-skill": skillText({ name: "one-skill" }) }, { "working.md": "# กฎ\n- ข้อ\n" });

  it("skips while another sync holds the lock; a lock left by a killed sync expires", () => {
    const kb = kbDir();
    const home = path.join(tmp, "sy-home");
    const lock = path.join(kb, ".kb-sync.lock");
    write(lock, "123 busy\n");
    assert.deepEqual(sync({ kb, home, pull: false }), { skipped: "busy" });
    const old = new Date(Date.now() - 3600e3);
    fs.utimesSync(lock, old, old);
    const r = sync({ kb, home, pull: false });
    assert.equal(r.skipped, undefined);
    assert.ok(!fs.existsSync(lock), "lock released");
    assert.equal(r.machine.action, "added");
    assert.deepEqual(sync({ kb, home, pull: false, ifOlderHours: 1 }), { skipped: "recent" });
  });

  it("--no-hooks takes the hooks out and is remembered; --hooks puts them back", () => {
    const kb = kbDir();
    const home = path.join(tmp, "sy-home");
    const hooksIn = () => JSON.stringify(JSON.parse(read(path.join(home, "settings.json"))).hooks || {}).includes("kb.mjs");
    assert.equal(sync({ kb, home, pull: false, hooks: false }).machine.action, "removed");
    assert.equal(hooksIn(), false);
    assert.equal(sync({ kb, home, pull: false }).machine.action, null, "stays off");
    assert.equal(hooksIn(), false);
    assert.equal(sync({ kb, home, pull: false, hooks: true }).machine.action, "added");
    assert.equal(hooksIn(), true);
  });
});

describe("learnCheck (Stop hook: keep what was learned)", () => {
  const kb = () => path.join(tmp, "lc-kb");
  const T0 = Date.parse("2026-12-13T09:00:00Z");
  const at = (min) => new Date(T0 + min * 60000).toISOString();
  const tool = (name, min, input = {}) => JSON.stringify({ type: "assistant", timestamp: at(min), message: { role: "assistant", content: [{ type: "tool_use", id: "t", name, input }] } });
  const say = (text, min) => JSON.stringify({ type: "assistant", timestamp: at(min), message: { role: "assistant", content: [{ type: "text", text }] } });
  const owner = (text, min) => JSON.stringify({ type: "user", timestamp: at(min), message: { role: "user", content: text } });
  let n = 0;
  const session = () => {
    const id = `s${++n}`;
    const file = path.join(tmp, "lc", `${id}.jsonl`);
    write(file, "");
    return { file, add: (...lines) => fs.appendFileSync(file, lines.map((l) => `${l}\n`).join("")), input: (extra = {}) => ({ session_id: id, transcript_path: file, cwd: path.join(tmp, "some-project"), ...extra }) };
  };
  const check = (s, min, extra = {}, env = {}) => learnCheck({ kb: kb(), input: s.input(extra), now: T0 + min * 60000, env });
  const edits = (count, min) => Array.from({ length: count }, () => tool("Edit", min));

  it("waits for a real stretch of work, reminds once, then counts afresh", () => {
    const s = session();
    s.add(owner("ช่วยแก้หน้าตั้งค่า", 0), tool("Read", 0), ...edits(3, 1), say("แก้แล้ว", 2));
    assert.equal(check(s, 2).nudge, false, "3 edits: too little");
    s.add(...edits(LEARN.actions - 3, 10), say("เสร็จแล้วครับ", 10));
    assert.equal(check(s, 10).nudge, false, "enough edits but only 10 minutes");
    const r = check(s, LEARN.minutes + 1);
    assert.equal(r.nudge, true);
    assert.match(r.reason, /^\[คลังกลาง claude-starter/);
    assert.match(r.reason, /kb-contribute/);
    assert.match(r.reason, /CATALOG\.md/);
    assert.equal(check(s, LEARN.minutes + 2).nudge, false, "counters reset after a reminder");
  });

  it("does not count the reminder's own follow-up work", () => {
    const s = session();
    s.add(...edits(LEARN.burst, 0));
    assert.equal(check(s, 1).nudge, true, "a burst reminds at once");
    s.add(...edits(LEARN.burst, 2), say("เพิ่มสกิลเข้าคลังแล้ว", 3));
    assert.equal(check(s, 3, { stop_hook_active: true }).nudge, false);
    s.add(tool("Edit", 4), say("ok", 4));
    assert.equal(check(s, 60).nudge, false, "only 1 action counted since the reminder");
  });

  it("reminds after a commit of real work, not after a commit to the knowledge base", () => {
    const s = session();
    s.add(...edits(LEARN.afterCommit - 2, 0), tool("Bash", 1, { command: "git -C ~/.claude-starter commit -m x" }), tool("Bash", 1, { command: "ls" }), say("ok", 1));
    assert.equal(check(s, 1).nudge, false);
    s.add(tool("Bash", 2, { command: "git add -A && git commit -m \"Fix export\"" }), say("commit แล้ว", 2));
    const r = check(s, 2);
    assert.equal(r.nudge, true);
    assert.match(r.reason, /commit/);
  });

  it("reminds when the owner says how to work from now on — but not on its own reminder text", () => {
    const s = session();
    s.add(owner("ต่อไปให้ทำตัวติดตั้งแบบนี้ทุกโปรเจกต์", 0), say("รับทราบครับ", 0));
    assert.equal(check(s, 1).nudge, true);
    s.add(owner("[คลังกลาง claude-starter · ทบทวนความรู้อัตโนมัติ] ... ต่อไปให้ ...", 2), say("ok", 2));
    assert.equal(check(s, 2).nudge, false);
    s.add(JSON.stringify({ type: "user", timestamp: at(3), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "ต่อไปให้ (in a file)" }] } }));
    assert.equal(check(s, 3).nudge, false, "tool output is not the owner speaking");
    const line = (extra, content) => JSON.stringify({ type: "user", timestamp: at(4), ...extra, message: { role: "user", content } });
    s.add(
      line({ isMeta: true }, "# กฎ: เจ้าของบอก \"ต่อไปให้ทำแบบนี้\""),
      line({ isCompactSummary: true, isVisibleInTranscriptOnly: true, turnOrigin: "human" }, "สรุป: ไม่จดแล้ว Claude ครั้งหน้าจะพลาด"),
      line({ turnOrigin: "host_synthetic" }, "event: จำไว้"),
      line({ origin: { kind: "human" }, turnOrigin: "human" }, [{ type: "text", text: "<system-reminder>ต่อไปให้ทำตามกฎ</system-reminder>\nช่วยแก้ปุ่มหน่อย" }]),
      say("แก้แล้ว", 4),
    );
    assert.equal(check(s, 4).nudge, false, "loaded rules, summaries, app events and app notes are not the owner speaking");
    s.add(line({ origin: { kind: "human" }, turnOrigin: "human" }, [{ type: "text", text: "<system-reminder>x</system-reminder>\nจำไว้ว่าเครื่องนี้ใช้ Python 3.12" }]), say("รับทราบ", 5));
    assert.equal(check(s, 5).nudge, true);
  });

  it("never buries a question to the owner — it waits for the next turn", () => {
    const s = session();
    s.add(...edits(LEARN.burst, 0), say("ให้ผมลบไฟล์เก่าด้วยไหมครับ", 1));
    assert.equal(check(s, 1).nudge, false);
    s.add(owner("ไม่ต้อง", 2), say("โอเค ไม่ลบครับ", 2));
    assert.equal(check(s, 2).nudge, true, "the work still counts");
  });

  it("stays quiet in runs nobody talks to, when switched off, and inside the knowledge base", () => {
    const s = session();
    s.add(...edits(LEARN.burst, 0));
    assert.equal(check(s, 1, {}, { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }).nudge, false);
    assert.equal(check(s, 1, {}, { CLAUDE_STARTER_LEARN: "0" }).nudge, false);
    assert.equal(check(s, 1, { cwd: path.join(kb(), "skills") }).nudge, false);
    assert.equal(check(s, 1, {}, { CLAUDE_CODE_ENTRYPOINT: "claude-desktop" }).nudge, true);
  });

  it("leaves a half-written last line for the next time", () => {
    const s = session();
    s.add(...edits(LEARN.burst - 1, 0));
    fs.appendFileSync(s.file, tool("Edit", 0).slice(0, 20));
    assert.equal(check(s, 1).nudge, false);
    fs.appendFileSync(s.file, `${tool("Edit", 0).slice(20)}\n`);
    assert.equal(check(s, 1).nudge, true);
  });
});

describe("kb.mjs hook (as Claude Code runs it)", () => {
  // A copy of the tool in its own knowledge base, so its state never lands in the real clone.
  const cliKB = () => {
    const kb = makeKB(path.join(tmp, "cli-kb"), { "one-skill": skillText({ name: "one-skill" }) }, { "working.md": "# กฎ\n- ข้อ\n" });
    fs.mkdirSync(path.join(kb, "tools"), { recursive: true });
    fs.copyFileSync(path.join(KB, "tools", "kb.mjs"), path.join(kb, "tools", "kb.mjs"));
    return kb;
  };
  const env = { ...process.env, CLAUDE_HOME: path.join(tmp, "cli-home"), CLAUDE_CODE_ENTRYPOINT: "", CLAUDE_STARTER_LEARN: "" };
  const runHook = (kb, event, input) => execFileSync(process.execPath, [path.join(kb, "tools", "kb.mjs"), "hook", event],
    { input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8", env, timeout: 30000 });

  it("stop: prints a block decision once enough work was done, nothing otherwise", () => {
    const kb = cliKB();
    const file = path.join(tmp, "cli-transcript.jsonl");
    write(file, `${Array.from({ length: LEARN.burst }, () => JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), message: { content: [{ type: "tool_use", name: "Write", input: {} }] } })).join("\n")}\n`);
    const input = { session_id: "cli1", transcript_path: file, cwd: tmp, hook_event_name: "Stop" };
    assert.equal(runHook(kb, "stop", { ...input, stop_hook_active: true }), "");
    const out = JSON.parse(runHook(kb, "stop", { ...input, session_id: "cli2" }));
    assert.equal(out.decision, "block");
    assert.match(out.reason, /kb-contribute/);
    assert.ok(fs.existsSync(path.join(kb, ".kb-learn", "cli2.json")));
    assert.equal(runHook(kb, "stop", "not json"), "", "bad input never breaks the session");
  });

  it("session-start: syncs at most once an hour and skips after a compact", () => {
    const kb = cliKB();
    assert.equal(runHook(kb, "session-start", { source: "compact" }), "");
    assert.ok(!fs.existsSync(path.join(kb, ".kb-state.json")), "compact: no sync");
    runHook(kb, "session-start", { source: "startup" });
    assert.ok(fs.existsSync(path.join(kb, ".kb-state.json")), "synced");
    const settings = JSON.parse(read(path.join(tmp, "cli-home", "settings.json")));
    assert.equal(settings.hooks.Stop[0].hooks[0].command, hookCommand(kb, "stop"));
    const stamp = read(path.join(kb, ".kb-state.json"));
    assert.equal(runHook(kb, "session-start", { source: "startup" }), "", "within the hour: nothing to do");
    assert.equal(read(path.join(kb, ".kb-state.json")), stamp);
  });
});
