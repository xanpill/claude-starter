// Tests for tools/kb.mjs — run from the repo root: node --test
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  KB, MARK, createProject, installRules, installSkills, parseFrontmatter, renderCatalog, validate,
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

describe("install into ~/.claude", () => {
  it("adds, adopts the old library, removes what the KB dropped, never touches the owner's own skills", () => {
    const kb = makeKB(path.join(tmp, "kb-inst"), {
      fresh: skillText({ name: "fresh" }),
      legacy: skillText({ name: "legacy" }),
      mine: skillText({ name: "mine" }),
    });
    const home = path.join(tmp, "home-inst");
    const sk = (...p) => path.join(home, "skills", ...p);
    write(sk("legacy", "SKILL.md"), "old copy");
    write(sk("legacy", ".from_knowledge_library"), "installed from the old library");
    write(sk("mine", "SKILL.md"), "the owner's own skill");
    write(sk("gone", "SKILL.md"), "dropped from the KB");
    write(sk("gone", MARK), "");
    write(sk("unrelated", "SKILL.md"), "not ours, not in the KB");

    let r = installSkills(kb, home);
    assert.deepEqual(r.added, ["fresh"]);
    assert.deepEqual(r.adopted, ["legacy"]);
    assert.deepEqual(r.conflicts, ["mine"]);
    assert.deepEqual(r.removed, ["gone"]);
    assert.equal(read(sk("legacy", "SKILL.md")), read(path.join(kb, "skills", "legacy", "SKILL.md")));
    assert.ok(fs.existsSync(sk("legacy", MARK)));
    assert.ok(!fs.existsSync(sk("legacy", ".from_knowledge_library")));
    assert.equal(read(sk("mine", "SKILL.md")), "the owner's own skill");
    assert.ok(fs.existsSync(sk("unrelated", "SKILL.md")));
    assert.ok(!fs.existsSync(sk("gone", "SKILL.md")));

    r = installSkills(kb, home);
    assert.deepEqual([...r.added, ...r.updated, ...r.adopted, ...r.removed], [], "second run changes nothing");

    write(path.join(kb, "skills", "fresh", "SKILL.md"), skillText({ name: "fresh", body: "# ใหม่\n" }));
    write(path.join(kb, "skills", "fresh", "reference.md"), "extra file");
    r = installSkills(kb, home);
    assert.deepEqual(r.updated, ["fresh"]);
    assert.equal(read(sk("fresh", "reference.md")), "extra file");
    fs.rmSync(path.join(kb, "skills", "fresh", "reference.md"));
    installSkills(kb, home);
    assert.ok(!fs.existsSync(sk("fresh", "reference.md")), "files the KB dropped are removed too");
  });

  it("leaves skills that failed the check untouched", () => {
    const kb = makeKB(path.join(tmp, "kb-skip"), { half: skillText({ name: "half" }) });
    const home = path.join(tmp, "home-skip");
    const r = installSkills(kb, home, new Set(["half"]));
    assert.deepEqual(r.added, []);
    assert.ok(!fs.existsSync(path.join(home, "skills", "half")));
  });

  it("mirrors rules into rules/claude-starter", () => {
    const kb = makeKB(path.join(tmp, "kb-rules"), {}, { "a.md": "# A\n", "b.md": "# B\n" });
    const home = path.join(tmp, "home-rules");
    let r = installRules(kb, home);
    assert.deepEqual(r.added, ["a.md", "b.md"]);
    fs.rmSync(path.join(kb, "rules", "b.md"));
    write(path.join(kb, "rules", "a.md"), "# A2\n");
    r = installRules(kb, home);
    assert.deepEqual(r.updated, ["a.md"]);
    assert.deepEqual(r.removed, ["b.md"]);
    const left = fs.readdirSync(path.join(home, "rules", "claude-starter")).filter((f) => f.endsWith(".md"));
    assert.deepEqual(left, ["a.md"]);
  });

  it("does not take over a rules/claude-starter folder it did not create", () => {
    const home = path.join(tmp, "home-rules-owned");
    write(path.join(home, "rules", "claude-starter", "mine.md"), "# mine\n");
    const r = installRules(makeKB(path.join(tmp, "kb-rules2"), {}, { "a.md": "# A\n" }), home);
    assert.equal(r.conflict, true);
    assert.ok(!fs.existsSync(path.join(home, "rules", "claude-starter", "a.md")));
  });
});

describe("createProject (real kit/)", () => {
  it("creates a new project: real .claude/, filled templates, one clean commit", async () => {
    const r = await createProject({ name: "DemoApp", parent: path.join(tmp, "work"), machine: "เครื่อง Test", skipTest: true });
    const p = (f) => path.join(r.target, f);
    for (const f of [".claude/settings.json", ".claude/launch.json", ".claude/rules/shared-knowledge.md", "CLAUDE.md",
      "harness.json", "TODO.md", "log.md", "docs/ARCHITECTURE.md", "scripts/claude/session-start.mjs", "todo-board.bat"]) {
      assert.ok(fs.existsSync(p(f)), `missing ${f}`);
    }
    assert.ok(!fs.existsSync(p("dot-claude")));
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

    await createProject({ existing: true, path: dir, skipTest: true });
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
