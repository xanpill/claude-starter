#!/usr/bin/env node
// claude-starter — tool for the central knowledge base. No dependencies, Node.js 22+.
//
//   node tools/kb.mjs sync  [--quiet] [--no-pull] [--if-older <hours>] [--copy | --link] [--hooks | --no-hooks]
//       Fast-forward this clone from GitHub (never over local edits), then link
//         ~/.claude/skills/<name>        → skills/<name>/  (Claude picks skills up live)
//         ~/.claude/rules/claude-starter → rules/          (loaded by every new session)
//       Links, not copies: everything lives in this one git clone. Only our own links and
//       old marked copies are ever replaced or removed — a skill the owner made by hand
//       under the same name is left alone and reported. --copy: copies instead (for a
//       drive without links; remembered) · --link: back to links.
//       Also keeps the two machine hooks in ~/.claude/settings.json (see `hook`):
//       --no-hooks takes them out (remembered) · --hooks puts them back.
//   node tools/kb.mjs hook session-start | stop      (run by the machine hooks; JSON on stdin)
//       session-start: pull new knowledge, at most once an hour, in every project.
//       stop: after a stretch of real work, ask Claude once to add what it learned to the KB.
//   node tools/kb.mjs check [--ci]
//       Validate every skill and rule, then rebuild CATALOG.md
//       (--ci: fail instead of rewriting when the catalog is stale).
//   node tools/kb.mjs new <Name> [--parent <dir>] [--remote <url>] [--machine <label>] [--skip-test] [--allow-parent-rules]
//       Create a project from kit/project/ (default parent: ~/Downloads/ClaudeProjects). The
//       project gets its own files only; hooks + TODO board run from kit/ via the launcher.
//       Refuses a place under another project's CLAUDE.md / .claude/rules: Claude Code would
//       load those rules into the new project too.
//   node tools/kb.mjs adopt <folder> [--name <Name>] [--machine <label>] [--skip-test]
//       Add kit/project/ to an existing project: copies only missing files, never
//       overwrites, and commits only the kit's own files (never the owner's uncommitted work).
//
// Env: CLAUDE_HOME overrides ~/.claude (tests point it at a temp folder).

import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync, closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync,
  readSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir, hostname, userInfo } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Root of this knowledge base (the folder above tools/). */
export const KB = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_URL = "https://github.com/xanpill/claude-starter";
/** Marker file: "installed by kb sync — safe to replace". */
export const MARK = ".from_claude_starter";
const OLD_MARK = ".from_knowledge_library"; // the earlier local library (adopted on sync)
const RULES_SUBDIR = "claude-starter"; // ~/.claude/rules/<this>/
const STATE_FILE = ".kb-state.json"; // last sync on this machine (gitignored)
const LOCK_FILE = ".kb-sync.lock"; // one sync at a time per clone (gitignored)
const LEARN_DIR = ".kb-learn"; // per-session counters of the learning reminder (gitignored)
const SETTINGS_FILE = "settings.json"; // <~/.claude>/settings.json — Claude Code user settings
/** Where `new` puts projects unless --parent says otherwise (rules/owner.md). */
export const DEFAULT_PARENT = join(homedir(), "Downloads", "ClaudeProjects");

const claudeHome = () => process.env.CLAUDE_HOME || join(homedir(), ".claude");

/** Category key → heading in CATALOG.md. New keys are allowed (check warns until named here). */
export const CATEGORIES = {
  meta: "ระบบคลัง — เริ่มโปรเจกต์ · เพิ่มความรู้",
  workflow: "วิธีทำงาน",
  windows: "Windows",
  "ui-pyqt6": "UI · PyQt6",
  "desktop-release": "ส่งแอปถึงผู้ใช้ — แพ็ค · ติดตั้ง · อัปเดต",
  web: "เว็บ",
  automation: "สคริปต์ · งานอัตโนมัติ",
  data: "ข้อมูล · ไฟล์",
  testing: "ทดสอบ",
};

// Frontmatter keys Claude Code acts on (anything else it ignores — check warns).
const KNOWN_KEYS = new Set([
  "name", "description", "when_to_use", "argument-hint", "arguments", "disable-model-invocation",
  "user-invocable", "allowed-tools", "disallowed-tools", "model", "effort", "context", "agent",
  "background", "hooks", "paths", "shell", "metadata", "license", "compatibility",
]);
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// Keep SECRET_TEXT in step with kit/scripts/claude/stop-check.mjs.
const SECRET_TEXT = /(-----BEGIN [A-Z ]*PRIVATE KEY-----|sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{32,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[baprs]-[A-Za-z0-9-]{10,})/;
// A real user's home folder: C:\Users\<someone>, /Users/<someone>/, /home/<someone>/.
const PERSONAL_PATH = /\b[A-Za-z]:[\\/]+Users[\\/]+(?!(?:Public|Default)\b)[^\\/\s<>%{}$"'`*]+|\/(?:Users|home)\/(?!(?:runner|shared)\b)[^/\s<>%{}$"'`*]+\//i;
const EMAIL = /\b[A-Za-z0-9._%+-]+@(?!localhost\.invalid\b|example\.(?:com|org)\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/;
const PLACEHOLDER = /\{\{[A-Z_]+\}\}/;
const TEXT_FILE = /\.(md|txt|py|mjs|cjs|js|ts|ps1|psm1|bat|cmd|json|ya?ml|toml|ini|iss|css|html|sh)$/i;

// ───────────────────────── frontmatter ─────────────────────────

/**
 * Parse the YAML subset skills use: `key: value`, quoted values, `>`/`|` blocks,
 * `[a, b]` lists and one level of nesting (metadata:). Also flags plain values a
 * real YAML parser would misread (": ", " #", a leading special character), because
 * Claude Code would then drop or mangle the skill.
 */
export function parseFrontmatter(text) {
  const src = String(text).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const m = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(src);
  if (!m) return { data: null, body: src, errors: ["ไม่มี frontmatter — บรรทัดแรกต้องเป็น --- และปิดด้วย ---"] };
  const lines = m[1].split("\n");
  const data = {};
  const errors = [];
  const at = (i) => `(frontmatter บรรทัด ${i + 2})`;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) { i++; continue; }
    const kv = /^([A-Za-z0-9_-]+):(?:[ \t]+(.*))?$/.exec(line);
    if (!kv) { errors.push(`${at(i)} อ่านไม่ออก: ${line.trim().slice(0, 60)}`); i++; continue; }
    const key = kv[1];
    const raw = (kv[2] ?? "").trim();
    i++;
    if (raw === "") {
      // One level of nesting, e.g. metadata:\n  category: windows
      const map = {};
      while (i < lines.length && (/^[ \t]/.test(lines[i]) || !lines[i].trim())) {
        if (lines[i].trim()) {
          const sub = /^[ \t]+([A-Za-z0-9_-]+):(?:[ \t]+(.*))?$/.exec(lines[i]);
          if (sub) map[sub[1]] = scalar((sub[2] ?? "").trim(), `${key}.${sub[1]}`, errors);
          else errors.push(`${at(i)} อ่านไม่ออก: ${lines[i].trim().slice(0, 60)}`);
        }
        i++;
      }
      data[key] = map;
    } else if (/^[>|][+-]?$/.test(raw)) {
      const parts = [];
      while (i < lines.length && (/^[ \t]/.test(lines[i]) || !lines[i].trim())) parts.push(lines[i++].trim());
      data[key] = raw[0] === ">" ? parts.filter(Boolean).join(" ") : parts.join("\n").trim();
    } else {
      data[key] = scalar(raw, key, errors);
    }
  }
  return { data, body: src.slice(m[0].length), errors };
}

function scalar(raw, key, errors) {
  if (raw.startsWith('"')) {
    if (!/^"(?:[^"\\]|\\.)*"$/.test(raw)) { errors.push(`${key}: เครื่องหมาย " เปิดแล้วไม่ปิด`); return raw; }
    try { return JSON.parse(raw); } catch { return raw.slice(1, -1); }
  }
  if (raw.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(raw)) { errors.push(`${key}: เครื่องหมาย ' เปิดแล้วไม่ปิด`); return raw; }
    return raw.slice(1, -1).replace(/''/g, "'");
  }
  if (/^\[.*\]$/.test(raw)) {
    return raw.slice(1, -1).split(",").map((s) => s.trim().replace(/^(["'])(.*)\1$/, "$2")).filter(Boolean);
  }
  if (/^[[\]{}>|*&!%@`#,]/.test(raw) || /^[-?:](?:\s|$)/.test(raw)) {
    errors.push(`${key}: ค่าขึ้นต้นด้วยอักขระพิเศษของ YAML — ครอบทั้งค่าด้วย "..."`);
  }
  if (/:(?:\s|$)/.test(raw)) errors.push(`${key}: มี ": " ในค่าที่ไม่ได้ครอบ "..." — YAML จะอ่านผิด`);
  if (/\s#/.test(raw)) errors.push(`${key}: มี " #" ซึ่ง YAML ถือเป็นคอมเมนต์ — ครอบทั้งค่าด้วย "..."`);
  return raw;
}

// ───────────────────────── reading the KB ─────────────────────────

/** Every file under dir as a forward-slash path relative to dir (marker files skipped). */
function walkFiles(dir, base = dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walkFiles(p, base));
    else if (e.isFile() && e.name !== MARK && e.name !== OLD_MARK) out.push(p.slice(base.length + 1).replace(/\\/g, "/"));
  }
  return out.sort();
}

export function loadSkills(kb = KB) {
  const root = join(kb, "skills");
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const dir = join(root, d.name);
      const file = join(dir, "SKILL.md");
      if (!existsSync(file)) return { folder: d.name, dir, file, missing: true, data: {}, errors: [] };
      const text = readFileSync(file, "utf8");
      const { data, body, errors } = parseFrontmatter(text);
      return { folder: d.name, dir, file, text, body, errors, data: data || {}, lines: text.split(/\r?\n/).length };
    })
    .sort((a, b) => a.folder.localeCompare(b.folder));
}

export function loadRules(kb = KB) {
  const root = join(kb, "rules");
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => {
      const text = readFileSync(join(root, f), "utf8");
      const title = (/^#\s+(.+)$/m.exec(text) || [null, f])[1].trim();
      return { file: f, text, title, lines: text.split(/\r?\n/).length };
    });
}

// ───────────────────────── check ─────────────────────────

function scanText(text, where, errors, warnings) {
  if (SECRET_TEXT.test(text)) errors.push(`${where}: มีข้อความหน้าตาเหมือนคีย์/รหัสลับ — ห้ามเก็บในคลัง`);
  const p = PERSONAL_PATH.exec(text);
  if (p) errors.push(`${where}: มี path ของเครื่องจริง (${p[0]}) — ใช้ ~ / %USERPROFILE% / <ชื่อ> แทน`);
  const e = EMAIL.exec(text);
  if (e) warnings.push(`${where}: มีอีเมล (${e[0]}) — ตรวจว่าไม่ใช่ข้อมูลส่วนตัว`);
}

/** Validate every skill and rule. Errors block a commit; warnings are advice. */
export function validate(kb = KB) {
  const errors = [];
  const warnings = [];
  const skills = loadSkills(kb);
  const rules = loadRules(kb);
  const root = join(kb, "skills");
  if (existsSync(root)) {
    for (const f of readdirSync(root, { withFileTypes: true })) {
      if (!f.isDirectory()) errors.push(`skills/${f.name}: ใน skills/ มีได้แต่โฟลเดอร์สกิล`);
    }
  }
  const seen = new Map();
  for (const s of skills) {
    const at = `skills/${s.folder}`;
    if (s.missing) { errors.push(`${at}: ไม่มี SKILL.md`); continue; }
    for (const e of s.errors) errors.push(`${at}/SKILL.md ${e}`);
    const { name, description, metadata } = s.data;
    if (typeof name !== "string" || !name) errors.push(`${at}: ไม่มี name`);
    else {
      if (name !== s.folder) errors.push(`${at}: name "${name}" ต้องตรงกับชื่อโฟลเดอร์`);
      if (!NAME_RE.test(name) || name.length > 64) errors.push(`${at}: name ต้องเป็นตัวเล็ก a-z 0-9 คั่นด้วย - ยาวไม่เกิน 64 ตัว`);
      const key = name.toLowerCase();
      if (seen.has(key)) errors.push(`${at}: ชื่อซ้ำกับ skills/${seen.get(key)}`);
      else seen.set(key, s.folder);
    }
    if (typeof description !== "string" || !description.trim()) errors.push(`${at}: ไม่มี description`);
    else {
      const len = [...description].length;
      if (len < 40) errors.push(`${at}: description สั้นไป (${len} ตัว) — บอกว่าทำอะไรและใช้เมื่อไหร่`);
      if (len > 1024) errors.push(`${at}: description ยาวเกิน 1024 ตัว (${len})`);
      else if (len > 450) warnings.push(`${at}: description ยาว ${len} ตัว — กินงบรายการสกิลทุก session ลองตัดให้เหลือ ≤450`);
      if (!/ใช้เมื่อ|ใช้ตอน|ใช้ทุกครั้ง|ใช้กับ|use when/i.test(description)) {
        warnings.push(`${at}: description ควรบอก "ใช้เมื่อ…" เพื่อให้ Claude เรียกถูกจังหวะ`);
      }
    }
    const cat = metadata && typeof metadata === "object" ? metadata.category : undefined;
    if (!cat) errors.push(`${at}: ไม่มี metadata.category (${Object.keys(CATEGORIES).join(" | ")} หรือหมวดใหม่แบบ kebab-case)`);
    else if (typeof cat !== "string" || !NAME_RE.test(cat)) errors.push(`${at}: metadata.category ต้องเป็น kebab-case`);
    else if (!CATEGORIES[cat]) warnings.push(`${at}: หมวดใหม่ "${cat}" — ถ้าตั้งใจ เพิ่มชื่อไทยใน CATEGORIES ของ tools/kb.mjs`);
    for (const k of Object.keys(s.data)) if (!KNOWN_KEYS.has(k)) warnings.push(`${at}: frontmatter มี "${k}" ที่ Claude Code ไม่ใช้`);
    if (s.lines > 500) errors.push(`${at}: SKILL.md ยาว ${s.lines} บรรทัด (เกิน 500) — แยกรายละเอียดเป็นไฟล์ในโฟลเดอร์สกิล`);
    else if (s.lines > 300) warnings.push(`${at}: SKILL.md ยาว ${s.lines} บรรทัด — ยิ่งยาวยิ่งเปลือง context ทุกครั้งที่ใช้`);
    if (!/^#\s/m.test(s.body || "")) warnings.push(`${at}: เนื้อหาไม่มีหัวข้อ #`);
    for (const f of walkFiles(s.dir)) {
      if (!TEXT_FILE.test(f)) continue;
      const text = readFileSync(join(s.dir, f), "utf8");
      if (PLACEHOLDER.test(text)) errors.push(`${at}/${f}: มีตัวแปรแม่แบบ {{...}} ค้าง`);
      scanText(text, `${at}/${f}`, errors, warnings);
    }
  }
  for (const r of rules) {
    scanText(r.text, `rules/${r.file}`, errors, warnings);
    if (r.lines > 120) warnings.push(`rules/${r.file}: ${r.lines} บรรทัด — กฎโหลดทุก session ควรสั้น`);
  }
  // Inside this repo the kit must stay inert: a real CLAUDE.md or .claude/ here would be
  // loaded as live instructions/skills by any Claude session opened on the repo.
  for (const p of ["kit/.claude", "kit/CLAUDE.md", "kit/project/.claude", "kit/project/CLAUDE.md"]) {
    if (existsSync(join(kb, p))) errors.push(`${p}: ใน kit ต้องชื่อ dot-claude/ และ CLAUDE.md.tmpl (ชื่อจริงทำให้ Claude ที่เปิด repo นี้โหลดเป็นของจริง)`);
  }
  return { errors, warnings, skills, rules };
}

const oneLine = (s) => String(s).replace(/\s+/g, " ").trim();

/** CATALOG.md: rules, then skills grouped by category. Deterministic (no dates). */
export function renderCatalog(skills, rules) {
  const ok = skills.filter((s) => !s.missing && typeof s.data.name === "string");
  const byCat = new Map();
  for (const s of ok) {
    const c = (s.data.metadata && s.data.metadata.category) || "uncategorized";
    if (!byCat.has(c)) byCat.set(c, []);
    byCat.get(c).push(s);
  }
  const order = [
    ...Object.keys(CATEGORIES).filter((c) => byCat.has(c)),
    ...[...byCat.keys()].filter((c) => !CATEGORIES[c]).sort(),
  ];
  const L = [
    "# สารบัญคลังความรู้ (CATALOG)",
    "",
    `> สร้างอัตโนมัติด้วย \`node tools/kb.mjs check\` — ห้ามแก้มือ · สกิล ${ok.length} ตัว · กฎ ${rules.length} ไฟล์`,
    "> ติดตั้งลงเครื่องด้วย `node tools/kb.mjs sync` → ทางลัด `~/.claude/skills/<ชื่อ>` และ `~/.claude/rules/claude-starter` ชี้มาที่โฟลเดอร์ในคลังนี้ (ไม่มีสำเนา)",
    "",
    "## กฎ (โหลดอัตโนมัติทุก session)",
    "",
    ...rules.map((r) => `- [${r.file}](rules/${r.file}) — ${r.title}`),
    "",
    "## สกิล (Claude เรียกใช้เองเมื่อตรงเรื่อง)",
    "",
  ];
  for (const c of order) {
    L.push(`### ${CATEGORIES[c] || c}`, "");
    for (const s of byCat.get(c).sort((a, b) => a.data.name.localeCompare(b.data.name))) {
      L.push(`- **[${s.data.name}](skills/${s.folder}/SKILL.md)** — ${oneLine(s.data.description)}`);
    }
    L.push("");
  }
  return L.join("\n").replace(/\n+$/, "\n");
}

function cmdCheck(flags) {
  const { errors, warnings, skills, rules } = validate(KB);
  const file = join(KB, "CATALOG.md");
  if (!errors.length) {
    const want = renderCatalog(skills, rules);
    const have = existsSync(file) ? readFileSync(file, "utf8").replace(/\r\n/g, "\n") : "";
    if (have !== want) {
      if (flags.ci) errors.push("CATALOG.md ไม่ตรงกับสกิล/กฎปัจจุบัน — รัน node tools/kb.mjs check แล้ว commit");
      else { writeFileSync(file, want); console.log("✎ สร้าง CATALOG.md ใหม่แล้ว (commit ไปด้วย)"); }
    }
  }
  for (const w of warnings) console.log(`  ⚠ ${w}`);
  if (errors.length) {
    console.log(`✗ ไม่ผ่าน ${errors.length} ข้อ:`);
    for (const e of errors) console.log(`  ✗ ${e}`);
    process.exitCode = 1;
  } else {
    console.log(`✓ คลังผ่านการตรวจ — สกิล ${skills.length} · กฎ ${rules.length}${warnings.length ? ` · คำแนะนำ ${warnings.length}` : ""}`);
  }
}

// ───────────────────────── sync / install ─────────────────────────

function git(dir, args, timeout = 30000) {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    timeout,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
  }).trim();
}
const firstLine = (e) => String((e && (e.stderr || e.message)) || e).trim().split("\n")[0];

export function headOf(dir) {
  try { return git(dir, ["rev-parse", "--short", "HEAD"]); } catch { return null; }
}
function logBetween(dir, from, to) {
  try { return git(dir, ["log", "--format=%h %s", `${from}..${to}`]).split("\n").filter(Boolean); } catch { return []; }
}

/** Fast-forward the clone (rebase only local-only commits); never touches local edits. */
export function pullKB(kb = KB) {
  const r = { pulled: [], notes: [] };
  if (!existsSync(join(kb, ".git"))) { r.notes.push("คลังนี้ไม่ใช่ git clone — ข้ามการดึงของใหม่"); return r; }
  try {
    const branch = git(kb, ["symbolic-ref", "--short", "HEAD"]);
    try { git(kb, ["fetch", "-q", "origin", branch], 45000); } catch (e) {
      r.notes.push(`! ดึงจาก GitHub ไม่ได้ (เน็ต/สิทธิ์) — ใช้ของในเครื่องไปก่อน: ${firstLine(e)}`);
      return r;
    }
    const [ahead, behind] = git(kb, ["rev-list", "--left-right", "--count", `HEAD...origin/${branch}`]).split(/\s+/).map(Number);
    if (ahead) r.notes.push(`! มี ${ahead} commit ในเครื่องที่ยังไม่ขึ้น GitHub — ส่งด้วย git -C "${kb}" push`);
    if (!behind) return r;
    if (git(kb, ["status", "--porcelain"])) {
      r.notes.push(`! คลังในเครื่องมีไฟล์ที่แก้ค้าง — ยังไม่ดึงของใหม่ ${behind} commit (commit หรือเก็บของค้างก่อน แล้ว sync ใหม่)`);
      return r;
    }
    const before = git(kb, ["rev-parse", "HEAD"]);
    try {
      git(kb, ahead ? ["rebase", "-q", `origin/${branch}`] : ["merge", "-q", "--ff-only", `origin/${branch}`], 60000);
    } catch (e) {
      try { git(kb, ["rebase", "--abort"]); } catch { /* not rebasing */ }
      r.notes.push(`! รวมของใหม่ไม่ได้: ${firstLine(e)} — ต้อง git pull --rebase เอง`);
      return r;
    }
    r.pulled = logBetween(kb, before, "HEAD");
  } catch (e) {
    r.notes.push(`! git: ${firstLine(e)}`);
  }
  return r;
}

function markDir(dir) {
  const f = join(dir, MARK);
  if (!existsSync(f)) {
    writeFileSync(f, `Installed by claude-starter (tools/kb.mjs sync). Edit the knowledge base, not this copy:\n${REPO_URL}\n`);
  }
}

function pruneEmptyDirs(dir, isRoot = true) {
  for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) pruneEmptyDirs(join(dir, e.name), false);
  if (!isRoot && !readdirSync(dir).length) { try { rmdirSync(dir); } catch { /* busy — harmless */ } }
}

// Update files in place instead of deleting the folder: Claude Code watches skill
// folders, and on Windows a watched folder cannot always be removed or renamed.
function mirrorDir(from, to) {
  mkdirSync(to, { recursive: true });
  const want = new Set(walkFiles(from));
  for (const f of walkFiles(to)) if (!want.has(f)) rmSync(join(to, f), { force: true });
  for (const f of want) {
    const a = join(from, f);
    const b = join(to, f);
    if (existsSync(b) && readFileSync(a).equals(readFileSync(b))) continue;
    mkdirSync(dirname(b), { recursive: true });
    copyFileSync(a, b);
  }
  pruneEmptyDirs(to);
  rmSync(join(to, OLD_MARK), { force: true });
  markDir(to);
}

function removeDir(dir) {
  try { rmSync(dir, { recursive: true, force: true }); } catch {
    // Folder held open (watcher): empty it, so no SKILL.md is left for Claude to load.
    for (const f of [...walkFiles(dir), MARK, OLD_MARK]) rmSync(join(dir, f), { force: true });
  }
}

// ── installing into ~/.claude: links, not copies ──
// ~/.claude/skills/<name> and ~/.claude/rules/claude-starter are links INTO this clone,
// so there is one copy of everything: an edit here is live in every project at once and
// shows up in git. Windows: a junction (no admin rights needed) · elsewhere: a symlink.
// Only where links are impossible (or after `sync --copy`) do we fall back to marked copies.
const LINK_TYPE = process.platform === "win32" ? "junction" : "dir";
const TRASH = ".claude-starter-old"; // <home>/<this>/: replaced copies, deleted once free

const lstatOrNull = (p) => { try { return lstatSync(p); } catch { return null; } };
/** Absolute target of a link (also a broken one), or null when p is not a link. */
function linkTarget(p) {
  const st = lstatOrNull(p);
  if (!st || !st.isSymbolicLink()) return null;
  try { return resolve(dirname(p), readlinkSync(p)); } catch { return null; }
}
const norm = (p) => {
  const r = resolve(p).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? r.toLowerCase() : r;
};
const samePath = (a, b) => norm(a) === norm(b);
/** Is p "<a claude-starter clone>/skills/<name>" (sub = "skills") or "<clone>/rules"? */
function inSomeKB(p, sub) {
  const parent = sub === "rules" ? p : dirname(p);
  return basename(parent) === sub && existsSync(join(dirname(parent), "tools", "kb.mjs"));
}
const isOurCopy = (dir) => existsSync(join(dir, MARK)) || existsSync(join(dir, OLD_MARK));

/** A link at `to` → `from` (`to` must not exist); a marked copy where links are impossible. */
function place(from, to, copy) {
  if (!copy) {
    try { symlinkSync(from, to, LINK_TYPE); return "link"; } catch { /* e.g. a drive without links */ }
  }
  mirrorDir(from, to);
  return "copy";
}

/**
 * Our old copy at `to` → a link. The copy is moved aside first (one atomic rename), so a
 * folder held open by a running Claude Code is never left half-deleted: if it cannot be
 * moved it simply stays a (refreshed) copy and the next sync tries again.
 */
function replaceCopy(from, to, home, copy) {
  if (copy) { mirrorDir(from, to); return "copy"; }
  const trash = join(home, TRASH);
  const aside = join(trash, `${basename(dirname(to))}-${basename(to)}-${Date.now()}`);
  try { mkdirSync(trash, { recursive: true }); renameSync(to, aside); } catch { mirrorDir(from, to); return "copy"; }
  try { symlinkSync(from, to, LINK_TYPE); } catch { renameSync(aside, to); mirrorDir(from, to); return "copy"; }
  try { rmSync(aside, { recursive: true, force: true }); } catch { /* emptied by a later sync */ }
  return "link";
}

function emptyTrash(home) {
  try { rmSync(join(home, TRASH), { recursive: true, force: true }); } catch { /* still in use */ }
}

/**
 * Make <home>/skills/<name> point at <kb>/skills/<name> for every skill in the KB.
 * Ours = a link into a claude-starter clone, or a copy carrying MARK / OLD_MARK:
 *   missing → linked · our copy → becomes a link · our link to another clone, or a broken
 *   link → relinked · anything else under that name is the owner's own → left alone
 *   (conflict). A skill dropped from the KB → its broken link / old copy is removed.
 *   Names in `skip` (failed the check) get no new link.
 * Links are only ever unlinked, never deleted through, so the KB's files are never touched.
 */
export function installSkills(kb, home, { skip = new Set(), copy = false } = {}) {
  const dst = join(home, "skills");
  const rep = { added: [], converted: [], relinked: [], removed: [], conflicts: [], copies: [], failed: [], total: 0 };
  mkdirSync(dst, { recursive: true });
  const names = loadSkills(kb).filter((s) => !s.missing).map((s) => s.folder);
  for (const name of names) {
    if (skip.has(name)) continue;
    const from = join(kb, "skills", name);
    const to = join(dst, name);
    try {
      const st = lstatOrNull(to);
      const target = linkTarget(to);
      let how;
      if (!st) {
        how = place(from, to, copy);
        rep.added.push(name);
      } else if (target) {
        const here = samePath(target, from);
        if (here && !copy) { rep.total++; continue; }
        if (!here && existsSync(to) && !inSomeKB(target, "skills")) { rep.conflicts.push(name); continue; }
        unlinkSync(to);
        how = place(from, to, copy);
        if (!here) rep.relinked.push(name);
      } else if (st.isDirectory() && isOurCopy(to)) {
        how = replaceCopy(from, to, home, copy);
        if (how === "link") rep.converted.push(name);
      } else {
        rep.conflicts.push(name);
        continue;
      }
      if (how === "copy") rep.copies.push(name);
      rep.total++;
    } catch (e) {
      rep.failed.push(`${name} (${firstLine(e)})`);
    }
  }
  for (const d of readdirSync(dst, { withFileTypes: true })) {
    if (names.includes(d.name)) continue;
    const p = join(dst, d.name);
    try {
      const target = linkTarget(p);
      if (target) {
        // Our link whose skill this KB no longer has → unlink (the link only).
        if (!existsSync(p) && samePath(dirname(target), join(kb, "skills"))) { unlinkSync(p); rep.removed.push(d.name); }
      } else if (d.isDirectory() && existsSync(join(p, MARK))) {
        removeDir(p);
        rep.removed.push(d.name);
      }
    } catch (e) {
      rep.failed.push(`${d.name} (${firstLine(e)})`);
    }
  }
  return rep;
}

/** Make <home>/rules/claude-starter point at <kb>/rules (ownership as for skills). */
export function installRules(kb, home, { copy = false } = {}) {
  const from = join(kb, "rules");
  const to = join(home, "rules", RULES_SUBDIR);
  const rep = { action: null, copy: false, conflict: false, failed: null };
  try {
    mkdirSync(dirname(to), { recursive: true });
    const st = lstatOrNull(to);
    const target = linkTarget(to);
    if (!st) {
      rep.copy = place(from, to, copy) === "copy";
      rep.action = "added";
    } else if (target) {
      const here = samePath(target, from);
      if (here && !copy) return rep;
      if (!here && existsSync(to) && !inSomeKB(target, "rules")) { rep.conflict = true; return rep; }
      unlinkSync(to);
      rep.copy = place(from, to, copy) === "copy";
      if (!here) rep.action = "relinked";
    } else if (st.isDirectory() && (existsSync(join(to, MARK)) || !readdirSync(to).length)) {
      rep.copy = replaceCopy(from, to, home, copy) === "copy";
      if (!rep.copy) rep.action = "converted";
    } else {
      rep.conflict = true;
    }
  } catch (e) {
    rep.failed = firstLine(e);
  }
  return rep;
}

/** What changed in skills/ and rules/ between two commits (for the sync report). */
export function kbChanges(kb, from, to) {
  const r = { skills: { added: [], updated: [], removed: [] }, rules: { added: [], updated: [], removed: [] } };
  if (!from || !to || from === to) return r;
  let lines;
  try {
    lines = git(kb, ["diff", "--name-status", "--no-renames", `${from}..${to}`, "--", "skills", "rules"]).split("\n").filter(Boolean);
  } catch {
    return r;
  }
  const kind = (s) => (s === "A" ? "added" : s === "D" ? "removed" : "updated");
  const skills = new Map(); // name → status of its SKILL.md, else "M"
  for (const line of lines) {
    const [status, file] = line.split("\t");
    let m;
    if ((m = /^skills\/([^/]+)\/(.+)$/.exec(file))) {
      if (m[2] === "SKILL.md") skills.set(m[1], status[0]);
      else if (!skills.has(m[1])) skills.set(m[1], "M");
    } else if ((m = /^rules\/([^/]+\.md)$/.exec(file))) {
      r.rules[kind(status[0])].push(m[1]);
    }
  }
  for (const [name, status] of skills) r.skills[kind(status)].push(name);
  return r;
}

/**
 * kb-contribute commits from this clone. A machine with no git identity at all gets a
 * neutral one for this clone only — never a personal e-mail (the repository is public).
 */
export function ensureIdentity(kb) {
  if (!existsSync(join(kb, ".git"))) return false;
  try { git(kb, ["config", "user.email"]); return false; } catch { /* none set */ }
  try {
    git(kb, ["config", "user.name", "claude-starter"]);
    git(kb, ["config", "user.email", "claude-starter@localhost.invalid"]);
    return true;
  } catch {
    return false;
  }
}

function readState(kb) {
  try { return JSON.parse(readFileSync(join(kb, STATE_FILE), "utf8")); } catch { return {}; }
}
function writeState(kb, st) {
  try { writeFileSync(join(kb, STATE_FILE), `${JSON.stringify(st, null, 2)}\n`); } catch { /* read-only clone */ }
}

/**
 * One sync at a time per clone — sessions start in parallel, and the machine hook and a
 * project's own hook may both sync at once. Returns null while another sync holds the lock.
 */
function takeLock(kb, staleMs = 300000) {
  const file = join(kb, LOCK_FILE);
  for (let i = 0; i < 2; i++) {
    try {
      writeFileSync(file, `${process.pid} ${new Date().toISOString()}\n`, { flag: "wx" });
      return { release: () => { try { rmSync(file, { force: true }); } catch { /* stale for the next sync */ } } };
    } catch (e) {
      if (e.code !== "EEXIST") return { release() {} }; // e.g. a read-only clone: sync without a lock
      let age;
      try { age = Date.now() - statSync(file).mtimeMs; } catch { continue; } // released meanwhile → retry
      if (age < staleMs) return null;
      try { rmSync(file, { force: true }); } catch { return null; } // left behind by a killed sync
    }
  }
  return null;
}

/**
 * Pull + link + machine hooks. Returns { skipped: "recent" } when ifOlderHours says it is too
 * soon and { skipped: "busy" } while another session is syncing this clone.
 * mode "copy" / "link" switches how this machine installs; hooks true / false turns the
 * machine hooks on / off. Both are remembered in the state file.
 */
export function sync({ kb = KB, home = claudeHome(), pull = true, ifOlderHours = null, mode = null, hooks = null } = {}) {
  const state = readState(kb);
  if (ifOlderHours != null && state.lastSync && Date.now() - Date.parse(state.lastSync) < ifOlderHours * 3600e3) return { skipped: "recent" };
  const lock = takeLock(kb);
  if (!lock) return { skipped: "busy" };
  try {
    const copy = (mode || state.mode || "link") === "copy";
    const wantHooks = hooks ?? (state.hooks !== false);
    const identity = ensureIdentity(kb);
    const fetched = pull ? pullKB(kb) : { pulled: [], notes: [] };
    const head = headOf(kb);
    const { errors } = validate(kb);
    const broken = new Set(errors.map((e) => (/^skills\/([^/\s:]+)/.exec(e) || [])[1]).filter(Boolean));
    emptyTrash(home);
    const skills = installSkills(kb, home, { skip: broken, copy });
    const rules = installRules(kb, home, { copy });
    const machine = installMachineHooks(kb, home, { remove: !wantHooks });
    const from = state.lastHead && head && state.lastHead !== head ? state.lastHead : null;
    const since = from ? logBetween(kb, from, head) : [];
    const changes = kbChanges(kb, from, head);
    writeState(kb, {
      lastSync: new Date().toISOString(), lastHead: head || state.lastHead || null, mode: copy ? "copy" : "link", hooks: wantHooks,
    });
    return { head, first: !state.lastSync, copy, hooks: wantHooks, identity, fetched, since, changes, skills, rules, machine, broken: [...broken] };
  } finally {
    lock.release();
  }
}

const names = (xs, max = 6) => (xs.length ? ` (${xs.slice(0, max).join(", ")}${xs.length > max ? ` +${xs.length - max}` : ""})` : "");

export function formatSync(r, { kb = KB, home = claudeHome(), quiet = false } = {}) {
  const s = r.skills;
  const ru = r.rules;
  const ch = r.changes;
  const notes = [...r.fetched.notes];
  if (s.conflicts.length) notes.push(`! มีสกิลชื่อเดียวกันที่เจ้าของสร้างเองใน ~/.claude/skills — ไม่ทับ: ${s.conflicts.join(", ")}`);
  if (s.failed.length) notes.push(`! ติดตั้งสกิลไม่สำเร็จ: ${s.failed.join(", ")}`);
  if (r.broken.length) notes.push(`! สกิลที่ตรวจไม่ผ่าน ยังไม่ติดตั้ง: ${r.broken.join(", ")} (รัน node tools/kb.mjs check)`);
  if (ru.conflict) notes.push(`! มีโฟลเดอร์ ~/.claude/rules/${RULES_SUBDIR} ที่ไม่ได้มาจากคลัง — ไม่ทับ`);
  if (ru.failed) notes.push(`! ติดตั้งกฎไม่สำเร็จ: ${ru.failed}`);
  const copies = [...s.copies, ...(ru.copy ? ["(กฎ)"] : [])];
  if (copies.length && !r.copy) notes.push(`! ยังเป็นสำเนา ทำทางลัดไม่ได้ (โฟลเดอร์ถูกใช้อยู่?): ${copies.join(", ")} — sync ครั้งหน้าจะลองใหม่`);
  if (r.identity) notes.push(`- ตั้งชื่อผู้ commit ของคลังในเครื่องนี้เป็น "claude-starter" (เครื่องนี้ยังไม่มีชื่อใน git)`);
  const m = r.machine || {};
  if (m.error) notes.push(`! ระบบอัตโนมัติของเครื่อง: ${m.error}`);
  const auto = {
    added: "เปิดระบบอัตโนมัติของเครื่อง (ดึงความรู้ใหม่เอง + เตือนให้เก็บความรู้เข้าคลัง) — มีผลกับ session ใหม่",
    updated: "อัปเดตระบบอัตโนมัติของเครื่อง — มีผลกับ session ใหม่",
    removed: "ปิดระบบอัตโนมัติของเครื่องแล้ว (เปิดใหม่: sync --hooks)",
  }[m.action];

  const linked = [];
  if (s.added.length) linked.push(`เพิ่มสกิล ${s.added.length}${names(s.added)}`);
  if (s.converted.length) linked.push(`เปลี่ยนสำเนาเป็นทางลัด ${s.converted.length}${names(s.converted)}`);
  if (s.relinked.length) linked.push(`ชี้ทางลัดใหม่ ${s.relinked.length}${names(s.relinked)}`);
  if (s.removed.length) linked.push(`ถอดสกิล ${s.removed.length}${names(s.removed)}`);
  const edited = [];
  if (ch.skills.updated.length) edited.push(`สกิลที่แก้${names(ch.skills.updated)}`);
  const rulesChanged = ch.rules.added.length + ch.rules.updated.length + ch.rules.removed.length > 0 || !!ru.action;
  const rulesTouched = [...ch.rules.added, ...ch.rules.updated, ...ch.rules.removed];

  if (quiet) {
    if (!r.since.length && !linked.length && !rulesChanged && !notes.length && !auto) return "";
    const parts = [];
    if (r.since.length) parts.push(`ของใหม่ ${r.since.length} commit: ${r.since.slice(0, 3).map((l) => l.replace(/^\S+ /, "")).join(" · ")}`);
    parts.push(...linked, ...edited);
    if (rulesChanged) parts.push(`กฎ${names(rulesTouched)} มีผลกับ session ใหม่`);
    if (auto) parts.push(auto);
    return [`📚 คลังกลาง${parts.length ? `อัปเดต — ${parts.join(" · ")}` : " claude-starter:"}`, ...notes].join("\n");
  }
  const how = r.copy ? "สำเนา (โหมด --copy)" : "ทางลัดชี้มาที่คลังนี้";
  const L = [`📚 คลังกลาง claude-starter @ ${r.head || "?"} · ${kb}`];
  if (r.first) L.push("- ติดตั้งครั้งแรกบนเครื่องนี้");
  if (r.since.length) {
    L.push(`- ของใหม่ตั้งแต่ sync ครั้งก่อน (${r.since.length} commit):`);
    for (const l of r.since.slice(0, 10)) L.push(`    · ${l}`);
  }
  L.push(`- สกิล ${s.total} ตัว → ${join(home, "skills")} (${how}): ${[...linked, ...edited].join(", ") || "ครบแล้ว"}`);
  const rulesAction = { added: "ติดตั้งแล้ว", converted: "เปลี่ยนสำเนาเป็นทางลัดแล้ว", relinked: "ชี้ทางลัดใหม่แล้ว" }[ru.action] || "ครบแล้ว";
  L.push(`- กฎ ${loadRules(kb).length} ไฟล์ → ${join(home, "rules", RULES_SUBDIR)} (${how}): ${rulesAction}` +
    (rulesChanged ? " ← มีผลกับ session ใหม่ (session นี้: อ่าน rules/*.md ในคลังเอง)" : ""));
  L.push(`- ระบบอัตโนมัติของเครื่อง → ${join(home, SETTINGS_FILE)}: ` +
    (auto || (r.hooks ? "เปิดอยู่ (ดึงความรู้ใหม่ตอนเริ่มคุย · เตือนให้เก็บความรู้เข้าคลังหลังทำงานพักใหญ่)" : "ปิดอยู่ (เปิด: sync --hooks)")));
  for (const n of notes) L.push(n.startsWith("- ") ? n : `- ${n}`);
  L.push(`- สารบัญ: ${join(kb, "CATALOG.md")}`);
  return L.join("\n");
}

function cmdSync(flags) {
  const mode = flags.copy ? "copy" : flags.link ? "link" : null;
  const hooks = flags["no-hooks"] ? false : flags.hooks ? true : null;
  const r = sync({ pull: !flags["no-pull"], ifOlderHours: flags["if-older"] != null ? Number(flags["if-older"]) : null, mode, hooks });
  if (r.skipped) {
    if (r.skipped === "busy" && !flags.quiet) console.log("📚 อีก session กำลังอัปเดตคลังนี้อยู่ — ข้ามรอบนี้");
    return;
  }
  const text = formatSync(r, { quiet: !!flags.quiet });
  if (text) console.log(text);
}

// ───────────────────────── machine hooks: the KB works by itself in every project ─────────────────────────
// Two hooks in ~/.claude/settings.json — user settings, so they run in EVERY project on the
// machine (new ones, old ones with systems of their own, plain folders) and no project file
// is ever touched:
//   SessionStart → `kb.mjs hook session-start`: pull new knowledge, at most once an hour, so
//                  what another machine or project added arrives without anyone asking.
//   Stop         → `kb.mjs hook stop`: after a stretch of real work, ask Claude once to check
//                  whether it learned something the KB lacks and add it (skill kb-contribute).
//                  The owner never has to say "เก็บเข้าคลัง" — not even when he moves on to
//                  another project right after.
// Our entries are recognised by their command; every other hook in the file is left alone.

const OUR_HOOK = /kb\.mjs"?\s+hook\s+(?:session-start|stop)\b/;
const isOurHook = (h) => OUR_HOOK.test(String((h && h.command) || ""));
/**
 * When the learning reminder is due, counting edits and commands since the last one:
 * `actions` spread over at least `minutes` · `burst` at once · `afterCommit` when Claude has
 * just committed a piece of work · or the owner said how things should be done from now on.
 */
export const LEARN = { actions: 10, minutes: 15, burst: 30, afterCommit: 5 };
const PULL_EVERY_HOURS = 1;
const WORK_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "Bash", "PowerShell"]);
// Runs with nobody to talk to (claude -p, SDK programs, CI): a reminder would add a turn and
// change the result a script reads, so they never get one. Set by Claude Code itself.
const AUTOMATED = new Set(["sdk-cli", "sdk-ts", "sdk-py", "mcp", "claude-code-github-action", "remote_trigger"]);
// A turn that ends on a question to the owner gets no reminder: it would bury the question.
const ASKING = /(?:[?？]|(?:ไหม|มั้ย|หรือเปล่า|หรือยัง|หรือไม่)\s*(?:ครับ|คะ|ค่ะ|นะ)?)\s*$/;
// The owner telling Claude how to work from now on — the knowledge rules/learning.md asks to keep.
const PREFERENCE = /ต่อไปให้|จากนี้ไป|ครั้งหน้า|คราวหน้า|จำไว้|\bfrom now on\b|\bnext time\b|\bremember (?:to|that)\b/i;
const COMMIT = /\bgit\b[^|;&\n]*\bcommit\b/;
const REMINDER_MARK = "[คลังกลาง claude-starter";

/** The command of one machine hook (forward slashes: works in bash, cmd and PowerShell). */
export function hookCommand(kb, event) {
  return `node "${resolve(kb, "tools", "kb.mjs").replace(/\\/g, "/")}" hook ${event}`;
}

function wantedHooks(kb) {
  return {
    SessionStart: { matcher: "startup|resume|clear", hooks: [{ type: "command", command: hookCommand(kb, "session-start"), timeout: 90 }] },
    Stop: { hooks: [{ type: "command", command: hookCommand(kb, "stop"), timeout: 20 }] },
  };
}

/**
 * Keep our two hooks in <home>/settings.json (remove: take them out). Every other setting and
 * hook stays as it is, and nothing is written when the file already matches. A file that is
 * not valid JSON is never rewritten. → { action: "added" | "updated" | "removed" | null, error }
 */
export function installMachineHooks(kb, home, { remove = false } = {}) {
  const file = join(home, SETTINGS_FILE);
  let settings = {};
  if (existsSync(file)) {
    try {
      const text = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
      settings = text.trim() ? JSON.parse(text) : {};
    } catch {
      return { action: null, error: `อ่าน ${file} ไม่ออก (JSON ผิดรูปแบบ) — ไม่แตะไฟล์นี้` };
    }
  }
  const isMap = (v) => v && typeof v === "object" && !Array.isArray(v);
  const want = wantedHooks(kb);
  const hooks = isMap(settings) ? settings.hooks || {} : null;
  if (!isMap(hooks) || Object.keys(want).some((e) => hooks[e] !== undefined && !Array.isArray(hooks[e]))) {
    return { action: null, error: `${file} มีรูปแบบที่ไม่รู้จัก — ไม่แตะไฟล์นี้` };
  }
  const ours = (event) => (Array.isArray(hooks[event]) ? hooks[event] : []).filter((g) => Array.isArray(g?.hooks) && g.hooks.some(isOurHook));
  const had = Object.keys(hooks).some((e) => ours(e).length > 0);
  const upToDate = Object.keys(hooks).every((e) => e in want || !ours(e).length) &&
    Object.keys(want).every((e) => ours(e).length === 1 && JSON.stringify(ours(e)[0]) === JSON.stringify(want[e]));
  if (remove ? !had : upToDate) return { action: null, error: null };
  for (const event of Object.keys(hooks)) {
    if (!Array.isArray(hooks[event])) continue;
    const kept = [];
    for (const g of hooks[event]) {
      const list = Array.isArray(g?.hooks) ? g.hooks : [];
      if (!list.some(isOurHook)) { kept.push(g); continue; }
      const rest = list.filter((h) => !isOurHook(h));
      if (rest.length) kept.push({ ...g, hooks: rest });
    }
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  }
  if (!remove) for (const [event, group] of Object.entries(want)) hooks[event] = [...(hooks[event] || []), group];
  if (Object.keys(hooks).length) settings.hooks = hooks;
  else delete settings.hooks;
  try {
    mkdirSync(home, { recursive: true });
    // Write aside, then swap in: Claude Code may read this file at any moment.
    const tmpFile = `${file}.${process.pid}.tmp`;
    writeFileSync(tmpFile, `${JSON.stringify(settings, null, 2)}\n`);
    try { renameSync(tmpFile, file); } catch { writeFileSync(file, readFileSync(tmpFile)); rmSync(tmpFile, { force: true }); }
  } catch (e) {
    return { action: null, error: `เขียน ${file} ไม่ได้: ${firstLine(e)}` };
  }
  return { action: remove ? "removed" : had ? "updated" : "added", error: null };
}

const insideKB = (kb, dir) => {
  const k = norm(kb);
  const d = norm(dir);
  return d === k || d.startsWith(`${k}\\`) || d.startsWith(`${k}/`);
};

/** New complete lines of a growing file from byte `offset` (a half-written last line waits). */
function readNewLines(file, offset) {
  const size = statSync(file).size;
  let from = size < offset ? 0 : offset; // the transcript was replaced → start over
  const max = from === 0 ? 8 * 1024 * 1024 : 32 * 1024 * 1024; // a long session: its recent part is enough
  let partial = false;
  if (size - from > max) { from = size - max; partial = true; }
  if (size <= from) return { lines: [], end: from };
  const buf = Buffer.alloc(size - from);
  const fd = openSync(file, "r");
  try { readSync(fd, buf, 0, buf.length, from); } finally { closeSync(fd); }
  const last = buf.lastIndexOf(0x0a);
  if (last < 0) return { lines: [], end: from };
  const lines = buf.subarray(0, last).toString("utf8").split("\n");
  return { lines: partial ? lines.slice(1) : lines, end: from + last + 1 };
}

function learnPrompt(kb, since, why) {
  const t = new Date(since);
  const hhmm = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
  return [
    `${REMINDER_MARK} · ทบทวนความรู้อัตโนมัติ] ${why} — ก่อนจบเทิร์นนี้ ดูงานใน session นี้ตั้งแต่ ${hhmm} ตามกฎ learning.md:`,
    `มีความรู้ที่ครบ 4 ข้อไหม — พิสูจน์แล้ว · โปรเจกต์อื่นจะเจออีก · ไม่จดแล้ว Claude ครั้งหน้าจะพลาดแบบเดิม · คลังยังไม่มี (ดู ${join(kb, "CATALOG.md").replace(/\\/g, "/")})`,
    "เช่น วิธีแก้บั๊กที่ยาก กับดักของเครื่องมือหรือ Windows โครงที่ใช้ซ้ำได้ วิธีทำงานที่เจ้าของขอให้ใช้กับทุกโปรเจกต์",
    "- มี → ใช้สกิล kb-contribute เดี๋ยวนี้ (สกิลใหม่ / ข้อกับดัก: ทำได้เลย แล้วบอกเจ้าของบรรทัดเดียว · แก้ของเดิม / กฎ: ถามเจ้าของก่อน)" +
      " · คลังเป็น public: ห้ามมีความลับ ชื่อโปรเจกต์/ลูกค้า หรือ path ของเครื่องจริง",
    "- ไม่มี → จบเทิร์นทันที ไม่ต้องพิมพ์อะไรเพิ่ม",
  ].join("\n");
}

/**
 * The words the owner typed in a transcript line — not tool results, loaded rules (isMeta),
 * a compaction summary, events the app writes for itself, or this hook's own reminder.
 */
function ownerText(j) {
  if (!j || j.type !== "user" || !j.message || j.isMeta || j.isCompactSummary || j.isVisibleInTranscriptOnly) return "";
  if ((j.turnOrigin && j.turnOrigin !== "human") || (j.origin && j.origin.kind && j.origin.kind !== "human")) return "";
  const c = j.message.content;
  const text = typeof c === "string" ? c
    : Array.isArray(c) ? c.filter((b) => b && b.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n") : "";
  if (text.includes(REMINDER_MARK)) return "";
  // Claude Code adds its own notes (<system-reminder>…</system-reminder>) to the owner's message.
  return text.replace(/<([A-Za-z][\w-]*)\b[^>]*>[\s\S]*?<\/\1>/g, " ");
}

/**
 * Stop hook: time to ask Claude to add what it learned to the KB? Reads the session
 * transcript from where it stopped last time (state per session in LEARN_DIR) and counts
 * edits and commands since the last reminder — see LEARN for when one is due. Never fires
 * in a run nobody talks to (AUTOMATED), inside the KB itself (contributing there is the
 * work), while Claude is already continuing because of a Stop hook (that work does not count
 * either), or when the turn ended on a question to the owner — then it waits for the next
 * turn. → { nudge, reason }
 */
export function learnCheck({ kb = KB, input = {}, now = Date.now(), env = process.env } = {}) {
  const res = { nudge: false, reason: "" };
  if (!input || env.CLAUDE_STARTER_LEARN === "0" || AUTOMATED.has(String(env.CLAUDE_CODE_ENTRYPOINT || ""))) return res;
  const sid = String(input.session_id || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
  const transcript = input.transcript_path ? String(input.transcript_path) : "";
  if (!sid || !transcript || !existsSync(transcript)) return res;
  if (input.cwd && insideKB(kb, String(input.cwd))) return res;
  const dir = join(kb, LEARN_DIR);
  const file = join(dir, `${sid}.json`);
  let st = null;
  try { st = JSON.parse(readFileSync(file, "utf8")); } catch { /* first stop of this session */ }
  if (!st || typeof st !== "object") st = {};
  st = { offset: 0, actions: 0, since: null, committed: false, preference: false, reminders: 0, ...st };
  const counting = !input.stop_hook_active;
  const { lines, end } = readNewLines(transcript, Number(st.offset) || 0);
  let lastText = null;
  for (const line of lines) {
    if (!line.trim()) continue;
    let j;
    try { j = JSON.parse(line); } catch { continue; }
    if (!st.since && j && j.timestamp) st.since = Date.parse(j.timestamp) || null;
    if (!counting) continue;
    if (PREFERENCE.test(ownerText(j))) st.preference = true;
    const content = j && j.type === "assistant" && j.message && Array.isArray(j.message.content) ? j.message.content : null;
    if (!content) continue;
    for (const b of content) {
      if (b && b.type === "tool_use" && WORK_TOOLS.has(b.name)) {
        st.actions++;
        const cmd = String((b.input && b.input.command) || "");
        if (COMMIT.test(cmd) && !/claude-starter|kb\.mjs/.test(cmd)) st.committed = true;
      } else if (b && b.type === "text" && typeof b.text === "string" && b.text.trim()) lastText = b.text.trim();
    }
  }
  st.offset = end;
  if (!st.since) st.since = now;
  const minutes = (now - st.since) / 60000;
  const why = st.preference ? "เจ้าของเพิ่งบอกวิธีทำงานที่อยากให้ใช้ต่อ"
    : st.committed && st.actions >= LEARN.afterCommit ? "เพิ่ง commit งานไปชิ้นหนึ่ง"
    : st.actions >= LEARN.burst || (st.actions >= LEARN.actions && minutes >= LEARN.minutes) ? `ทำงานไปแล้ว ${st.actions} ขั้น`
    : null;
  if (counting && why && !(lastText && ASKING.test(lastText))) {
    res.nudge = true;
    res.reason = learnPrompt(kb, st.since, why);
    Object.assign(st, { actions: 0, since: now, committed: false, preference: false, reminders: st.reminders + 1 });
  }
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, JSON.stringify(st));
  } catch { /* read-only clone: the reminder simply comes again later */ }
  return res;
}

function cleanLearnState(kb, maxDays = 14) {
  const dir = join(kb, LEARN_DIR);
  let files = [];
  try { files = readdirSync(dir); } catch { return; }
  for (const f of files) {
    try { if (Date.now() - statSync(join(dir, f)).mtimeMs > maxDays * 864e5) rmSync(join(dir, f), { force: true }); } catch { /* in use */ }
  }
}

/** SessionStart hook: new knowledge from GitHub at most once an hour; prints only what is new. */
export function hookSessionStart({ kb = KB, home = claudeHome(), input = {}, pull = true } = {}) {
  if (input && input.source === "compact") return "";
  cleanLearnState(kb);
  const r = sync({ kb, home, pull, ifOlderHours: PULL_EVERY_HOURS });
  return r.skipped ? "" : formatSync(r, { kb, home, quiet: true });
}

function readStdinJSON(ms = 3000) {
  if (process.stdin.isTTY) return Promise.resolve({});
  return new Promise((done) => {
    let data = "";
    let finished = false;
    let timer = null;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      process.stdin.removeAllListeners();
      process.stdin.destroy();
      try { done(JSON.parse(data.replace(/^\uFEFF/, "") || "{}")); } catch { done({}); }
    };
    timer = setTimeout(finish, ms);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => { data += c; });
    process.stdin.on("end", finish);
    process.stdin.on("error", finish);
  });
}

/** `kb.mjs hook <event>` — never fails the owner's session: on any error it stays silent. */
async function cmdHook(event) {
  try {
    const input = await readStdinJSON();
    if (event === "session-start") {
      const text = hookSessionStart({ input });
      if (text) console.log(text);
    } else if (event === "stop") {
      const r = learnCheck({ input });
      if (r.nudge) process.stdout.write(JSON.stringify({ decision: "block", reason: r.reason }));
    }
  } catch { /* a pull or a reminder is never worth breaking a session */ }
}

// ───────────────────────── new / adopt ─────────────────────────

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
function userName() {
  try { return process.env.USERNAME || userInfo().username; } catch { return "me"; }
}

const portFree = (port) => new Promise((ok) => {
  const s = createServer();
  s.once("error", () => ok(false));
  s.listen(port, "127.0.0.1", () => s.close(() => ok(true)));
});

/** TODO-board port: stable per project name in 8800–8989, skipping ports in use. */
export async function pickPort(name) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 100000;
  let port = 8800 + (h % 190);
  for (let n = 0; n < 200 && !(await portFree(port)); n++) port++;
  return port;
}

function mergeGitignore(from, dest) {
  const have = new Set(readFileSync(dest, "utf8").split(/\r?\n/).map((l) => l.trim()));
  const add = readFileSync(from, "utf8").split(/\r?\n/).map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#") && !have.has(l));
  if (add.length) appendFileSync(dest, `\r\n# --- claude-starter kit ---\r\n${add.join("\r\n")}\r\n`);
  return add.length > 0;
}

function gitIdentity(dir) {
  const r = spawnSync("git", ["-C", dir, "config", "user.email"], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim() ? [] : ["-c", "user.name=claude-starter", "-c", "user.email=starter@localhost.invalid"];
}

/**
 * Rule files Claude Code would also load into a project at `target`, from the folders above
 * it: another project's CLAUDE.md / CLAUDE.local.md / .claude/CLAUDE.md / .claude/rules.
 * The owner's own ~/.claude (the rules meant for every project) is not one of them.
 */
export function parentRules(target, { home = homedir() } = {}) {
  const found = [];
  let dir = dirname(resolve(target));
  for (;;) {
    const userDir = samePath(dir, home) || samePath(dir, homedir()) || samePath(join(dir, ".claude"), claudeHome());
    const files = ["CLAUDE.md", "CLAUDE.local.md", ...(userDir ? [] : [join(".claude", "CLAUDE.md"), join(".claude", "rules")])];
    for (const rel of files) if (existsSync(join(dir, rel))) found.push(join(dir, rel));
    const up = dirname(dir);
    if (up === dir) return found;
    dir = up;
  }
}

/**
 * Copy kit/project/ into a new (or, with existing: true, an existing) project folder:
 * dot-claude/ → .claude/, *.tmpl → filled in and renamed. That is only the project's own
 * files plus the launcher .claude/claude-starter.mjs — the hooks and TODO board stay in
 * the knowledge base (kit/run.mjs). Existing files are never overwritten (.gitignore gets
 * the missing lines; an existing CLAUDE.md gets an import of CLAUDE.starter.md for the
 * kickoff to merge). Then git init + commit (+ push when a remote is given) and the
 * project check (node .claude/claude-starter.mjs check).
 * A new project is never put under another project's rules (parentRules) unless
 * allowParentRules says that is intended; an adopted one only gets a note.
 */
export async function createProject(o) {
  const kb = o.kb || KB;
  let name = o.name;
  let target;
  const notes = [];
  if (o.existing) {
    if (!o.path || !existsSync(o.path) || !statSync(o.path).isDirectory()) throw new Error(`ไม่พบโฟลเดอร์: ${o.path || "(ไม่ได้ระบุ)"}`);
    target = resolve(o.path);
    name = name || basename(target);
  } else {
    if (!name) throw new Error("ต้องระบุชื่อโปรเจกต์ เช่น node tools/kb.mjs new MyApp");
    target = resolve(o.parent || DEFAULT_PARENT, name);
    if (existsSync(target) && readdirSync(target).length) {
      throw new Error(`${target} มีอยู่แล้วและไม่ว่าง — ถ้าเป็นโปรเจกต์เดิมใช้: node tools/kb.mjs adopt "${target}"`);
    }
  }
  if (/["\\/:*?<>|]/.test(name)) throw new Error('ชื่อโปรเจกต์ห้ามมี " \\ / : * ? < > |');
  const inherited = parentRules(target, o.home ? { home: o.home } : {});
  if (inherited.length) {
    const list = inherited.map((p) => `    ${p}`).join("\n");
    if (!o.existing && !o.allowParentRules) {
      throw new Error(`${dirname(target)} อยู่ใต้โฟลเดอร์ที่มีกฎของโปรเจกต์อื่น — Claude จะโหลดกฎพวกนี้เข้าโปรเจกต์ใหม่ด้วย:\n${list}\n` +
        `เลือกที่อื่นด้วย --parent <โฟลเดอร์> (ค่าเริ่มต้น ${DEFAULT_PARENT}) · ถ้าตั้งใจให้ใช้กฎร่วมกันจริง: --allow-parent-rules`);
    }
    notes.push(`! โฟลเดอร์ชั้นบนมีกฎของโปรเจกต์อื่น — Claude จะโหลดเข้าโปรเจกต์นี้ด้วย:\n${list}`);
  }

  const port = await pickPort(name);
  const vars = {
    PROJECT_NAME: name,
    DATE: today(),
    MACHINE_NAME: o.machine || `เครื่อง ${userName()}`,
    COMPUTERNAME: process.env.COMPUTERNAME || hostname(),
    BOARD_PORT: String(port),
    KB_VERSION: headOf(kb) || "local",
  };
  const fill = (s) => s.replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => (k in vars ? vars[k] : m));

  mkdirSync(target, { recursive: true });
  const kit = join(kb, "kit", "project");
  const written = [];
  const kept = [];
  for (const rel of walkFiles(kit)) {
    let out = rel.replace(/^dot-claude\//, ".claude/");
    const templated = out.endsWith(".tmpl");
    if (templated) out = out.slice(0, -".tmpl".length);
    const from = join(kit, rel);
    const dest = join(target, out);
    if (existsSync(dest)) {
      if (out === ".gitignore") {
        if (mergeGitignore(from, dest)) written.push(out);
        kept.push(".gitignore (เติมบรรทัดที่ขาด)");
      } else if (out === "CLAUDE.md") {
        if (!readFileSync(dest, "utf8").includes("@CLAUDE.starter.md")) {
          writeFileSync(join(target, "CLAUDE.starter.md"), fill(readFileSync(from, "utf8")));
          appendFileSync(dest, "\r\n\r\n<!-- KICKOFF-PENDING: merge CLAUDE.starter.md into this file, then delete it and this line (skill project-kickoff) -->\r\n@CLAUDE.starter.md\r\n");
          written.push("CLAUDE.starter.md", "CLAUDE.md");
        }
        kept.push("CLAUDE.md (เพิ่ม @CLAUDE.starter.md ให้ kickoff รวมทีหลัง)");
      } else {
        kept.push(out);
      }
      continue;
    }
    mkdirSync(dirname(dest), { recursive: true });
    if (/\.(bat|cmd)$/i.test(out)) writeFileSync(dest, readFileSync(from, "utf8").replace(/\r?\n/g, "\r\n")); // cmd.exe wants CRLF
    else if (templated) writeFileSync(dest, fill(readFileSync(from, "utf8")));
    else copyFileSync(from, dest);
    written.push(out);
  }

  // ── git ──
  const hadGit = existsSync(join(target, ".git"));
  const run = (args) => {
    const r = spawnSync("git", ["-C", target, ...gitIdentity(target), ...args], {
      encoding: "utf8",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    return { ok: r.status === 0, out: `${r.stdout || ""}${r.stderr || ""}`.trim() };
  };
  if (!hadGit) {
    const r = run(["init", "-q", "-b", "main"]);
    if (!r.ok) throw new Error(`git init ไม่สำเร็จ: ${r.out}`);
  }
  const branch = run(["symbolic-ref", "--short", "HEAD"]).out;
  if (branch && branch !== "main") notes.push(`! branch ปัจจุบันคือ '${branch}' — hook ซิงก์เฉพาะ branch ใน harness.json ("main") แก้ที่นั่นถ้าต้องการ`);
  // New project: everything here is ours. Existing project: stage only what the kit
  // wrote — never the owner's own uncommitted work.
  if (o.existing) { if (written.length) run(["add", "--", ...written]); } else run(["add", "-A"]);
  const msg = o.existing ? "Add claude-starter kit" : "Initial project from claude-starter";
  const c = run(["commit", "-q", "-m", msg]);
  const committed = c.ok ? msg : null;
  if (!c.ok && !/nothing (added )?to commit|no changes added/i.test(c.out)) notes.push(`! commit ไม่สำเร็จ: ${c.out.split("\n")[0]}`);
  let pushed = null;
  if (o.remote) {
    if (!run(["remote"]).out.split(/\r?\n/).includes("origin")) run(["remote", "add", "origin", o.remote]);
    const p = run(["push", "-q", "-u", "origin", "HEAD:main"]);
    pushed = p.ok ? true : p.out.split("\n")[0] || "push failed";
  }
  if (o.existing && !hadGit) notes.push("! โฟลเดอร์นี้เพิ่ง git init — ไฟล์เดิมของเจ้าของยังไม่ได้ commit: ตรวจ .gitignore (ความลับ/ไฟล์ใหญ่) ก่อน");
  if (o.existing && kept.includes(".claude/settings.json")) notes.push("! มี .claude/settings.json อยู่แล้ว — hook ซิงก์ของคลังยังไม่ทำงาน: รวม hooks จาก kit/project/dot-claude/settings.json ของคลังเข้าไป (ถามเจ้าของก่อน)");

  // ── is the project wired to the central system? (read-only check through the launcher) ──
  let test = "skipped";
  if (!o.skipTest) {
    const r = spawnSync(process.execPath, [join(target, ".claude", "claude-starter.mjs"), "check"], {
      cwd: target, encoding: "utf8", timeout: 60000, env: { ...process.env, CLAUDE_STARTER_HOME: kb },
    });
    test = r.status === 0 ? "passed" : `${r.stdout || ""}${r.stderr || ""}`.trim().split("\n").slice(-15).join("\n");
  }
  return { target, name, port, written, kept, committed, pushed, test, notes };
}

async function cmdNew(flags, existing, positional) {
  const r = await createProject({
    existing,
    name: existing ? flags.name : positional,
    path: existing ? positional : undefined,
    parent: flags.parent,
    remote: flags.remote,
    machine: flags.machine,
    skipTest: !!flags["skip-test"],
    allowParentRules: !!flags["allow-parent-rules"],
  });
  const L = [`✅ ${existing ? "ใส่ kit ของคลังกลางให้" : "สร้าง"}โปรเจกต์ "${r.name}" แล้ว → ${r.target}`];
  L.push(`- ไฟล์จาก kit: ${r.written.length} ไฟล์` + (r.kept.length ? ` · ไม่ทับของเดิม: ${r.kept.join(", ")}` : ""));
  L.push(`- git: ${r.committed ? `commit "${r.committed}"` : "ไม่มีอะไรให้ commit"} · push: ` +
    (r.pushed === true ? "✓ origin" : r.pushed ? `! ไม่ผ่าน — ${r.pushed} (สร้าง repo ว่างบน GitHub ก่อน / ตรวจสิทธิ์)` : "ยังไม่มี remote"));
  L.push(`- TODO board: todo-board.bat → http://localhost:${r.port}`);
  L.push(`- ระบบ hook/TODO board: อยู่ที่คลังกลาง (${join(KB, "kit")}) — โปรเจกต์มีแค่ .claude/claude-starter.mjs เรียกไป`);
  L.push(`- ตรวจการต่อระบบ (check): ${r.test === "passed" ? "ผ่าน ✓" : r.test === "skipped" ? "ข้าม" : `! ยังไม่ครบ\n${r.test}`}`);
  for (const n of r.notes) L.push(`- ${n}`);
  L.push("ต่อไป: skill project-kickoff — ย้าย session, ตั้งโครงตาม stack, เติม CLAUDE.md / docs / TODO / log");
  console.log(L.join("\n"));
  // A new project must come out complete; an adopted one may still need the owner's OK on its hooks.
  if (r.test !== "passed" && r.test !== "skipped" && !existing) process.exitCode = 1;
}

// ───────────────────────── CLI ─────────────────────────

const USAGE = `claude-starter — คลังความรู้ส่วนกลาง (${REPO_URL})

  node tools/kb.mjs sync  [--quiet] [--no-pull] [--if-older <ชม.>] [--copy | --link] [--hooks | --no-hooks]
                                ดึงของใหม่ + ทำทางลัดสกิล/กฎใน ~/.claude มาที่คลังนี้ + เปิดระบบอัตโนมัติของเครื่อง
                                (--no-hooks: ปิดระบบอัตโนมัติ · --hooks: เปิดกลับ)
  node tools/kb.mjs check [--ci]                                      ตรวจทุกสกิล/กฎ + สร้าง CATALOG.md
  node tools/kb.mjs new <Name> [--parent <dir>] [--remote <url>] [--machine <label>] [--skip-test] [--allow-parent-rules]
                                สร้างโปรเจกต์ใหม่ (ค่าเริ่มต้น: Downloads\\ClaudeProjects\\<Name>)
  node tools/kb.mjs adopt <folder> [--name <Name>] [--machine <label>] [--skip-test]
  node tools/kb.mjs hook session-start | stop                         ระบบอัตโนมัติของเครื่องเรียกเอง`;

const VALUE_FLAGS = new Set(["parent", "remote", "machine", "if-older", "name"]);

function parseArgs(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      if (VALUE_FLAGS.has(k) && i + 1 < argv.length) flags[k] = argv[++i];
      else flags[k] = true;
    } else pos.push(a);
  }
  return { flags, pos };
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { flags, pos } = parseArgs(rest);
  if (cmd === "sync") return cmdSync(flags);
  if (cmd === "check") return cmdCheck(flags);
  if (cmd === "new") return cmdNew(flags, false, pos[0]);
  if (cmd === "adopt") return cmdNew(flags, true, pos[0]);
  if (cmd === "hook" && (pos[0] === "session-start" || pos[0] === "stop")) return cmdHook(pos[0]);
  console.log(USAGE);
  if (cmd && cmd !== "help" && cmd !== "--help") process.exitCode = 1;
}

const self = fileURLToPath(import.meta.url);
const invoked = process.argv[1] ? resolve(process.argv[1]) : "";
const isMain = process.platform === "win32" ? invoked.toLowerCase() === self.toLowerCase() : invoked === self;
if (isMain) {
  main().catch((e) => {
    console.error(`✗ ${e.message}`);
    process.exitCode = 1;
  });
}
