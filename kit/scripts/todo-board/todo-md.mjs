// TODO.md <-> board data. Pure functions (no file I/O) so they can be tested.
//
// TODO.md shape this understands:
//   ## Section title
//   - [ ] open item text            ← checkbox item (indent = nesting)
//         continuation line          ← more-indented lines belong to the item
//         💬 เจ้าของ (17/11 14:03): …  ← a comment left from the board
//   - [x] finished item
//   - ℹ️ plain note                   ← "- " without a checkbox = note
//
// Every edit is addressed by LINE NUMBER plus the line's exact current text,
// so if TODO.md changed in between (Claude edited it), the edit is refused
// instead of landing on the wrong line.

/** Comment lines start with this marker (Claude reads them as owner instructions). */
export const COMMENT_MARK = "💬";
/** Section the board's "message to Claude" box writes into (created on demand). */
export const INBOX_TITLE = "## 📥 ข้อความถึง Claude (จากหน้า TODO board)";

const ITEM_RE = /^(\s*)- \[( |x|X)\]\s?(.*)$/;
const NOTE_RE = /^(\s*)- (.*)$/;
const HEAD_RE = /^##\s+(.*)$/;

const indentOf = (s) => s.match(/^\s*/)[0].length;

/** Parse TODO.md into sections → items (with their extra lines and comments). */
export function parseTodo(md) {
  const lines = md.split(/\r?\n/);
  const sections = [];
  let section = null;
  let item = null;

  lines.forEach((raw, i) => {
    const head = raw.match(HEAD_RE);
    if (head) {
      section = { title: head[1].trim(), line: i, items: [] };
      sections.push(section);
      item = null;
      return;
    }
    if (!section) return; // file header (title, > notes)

    const cb = raw.match(ITEM_RE);
    if (cb) {
      item = {
        kind: "task",
        line: i,
        endLine: i,
        raw,
        indent: cb[1].length,
        checked: cb[2] !== " ",
        text: cb[3],
        extra: [],
        comments: [],
      };
      section.items.push(item);
      return;
    }
    const note = raw.match(NOTE_RE);
    if (note) {
      item = { kind: "note", line: i, endLine: i, raw, indent: note[1].length, checked: false, text: note[2], extra: [], comments: [] };
      section.items.push(item);
      return;
    }
    // Continuation: an indented, non-empty line under the current item.
    if (item && raw.trim() && indentOf(raw) > item.indent) {
      const t = raw.trim();
      if (t.startsWith(COMMENT_MARK)) item.comments.push(t.slice(COMMENT_MARK.length).trim());
      else item.extra.push(t);
      item.endLine = i;
      return;
    }
    if (raw.trim()) item = null; // any other text ends the item
  });

  return sections;
}

const eolOf = (md) => (md.includes("\r\n") ? "\r\n" : "\n");

/** Tick / untick the checkbox on `line` (must still read `expect`). */
export function toggleItem(md, line, expect, checked) {
  const eol = eolOf(md);
  const lines = md.split(/\r?\n/);
  if (lines[line] !== expect || !ITEM_RE.test(expect)) throw new StaleError();
  lines[line] = expect.replace(/- \[( |x|X)\]/, checked ? "- [x]" : "- [ ]");
  return lines.join(eol);
}

/** Add a "💬 who (date): text" line under the item on `line`. */
export function addComment(md, line, expect, text, who, when) {
  const eol = eolOf(md);
  const clean = oneLine(text);
  if (!clean) throw new Error("empty");
  const lines = md.split(/\r?\n/);
  if (lines[line] !== expect) throw new StaleError();
  // Find the item's last continuation line so the comment goes after it.
  const sections = parseTodo(md);
  const item = sections.flatMap((s) => s.items).find((it) => it.line === line);
  if (!item) throw new StaleError();
  const pad = " ".repeat(item.indent + 6);
  lines.splice(item.endLine + 1, 0, `${pad}${COMMENT_MARK} ${who} (${when}): ${clean}`);
  return lines.join(eol);
}

/** Add a new open item to the inbox section (created right after the header). */
export function addInbox(md, text, who, when) {
  const eol = eolOf(md);
  const clean = oneLine(text);
  if (!clean) throw new Error("empty");
  const lines = md.split(/\r?\n/);
  const entry = `- [ ] ${COMMENT_MARK} ${who} (${when}): ${clean}`;
  let at = lines.findIndex((l) => l.trim() === INBOX_TITLE);
  if (at === -1) {
    // New section just before the first "## " heading.
    const first = lines.findIndex((l) => HEAD_RE.test(l));
    const pos = first === -1 ? lines.length : first;
    lines.splice(pos, 0, INBOX_TITLE, "> Claude: อ่านแล้วทำ/ตอบ แล้วลบรายการที่จัดการเสร็จออก", entry, "");
    return lines.join(eol);
  }
  // Append after the last non-empty line of the existing inbox section.
  let end = at;
  for (let i = at + 1; i < lines.length && !HEAD_RE.test(lines[i]); i++) {
    if (lines[i].trim()) end = i;
  }
  lines.splice(end + 1, 0, entry);
  return lines.join(eol);
}

/** Multi-line input → one line (TODO.md items are line-based). */
function oneLine(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .join(" / ")
    .slice(0, 2000);
}

export class StaleError extends Error {
  constructor() {
    super("TODO.md changed — reload and try again");
    this.stale = true;
  }
}

// ---------------------------------------------------------------------------
// Approval flow (owner decides what the other machine gets to read).
//
//   TODO.md        shared — in git, pushed, read by Claude on BOTH machines
//   TODO.local.md  this machine only — .gitignore'd, never pushed. Two zones:
//     "## ⏳ รออนุมัติ — <section in TODO.md>"       new items waiting for the owner
//     "## 🏠 เฉพาะเครื่องนี้ — <section in TODO.md>"  owner said "don't share"
//
// The board's ✓ moves a pending item into that TODO.md section (→ pushed at the
// next sync); ✗ moves it to "🏠" (stays local). Shared items can be taken back
// to 🏠, and 🏠 items can be shared later — same move, other direction.
// ---------------------------------------------------------------------------

export const PENDING = "⏳ รออนุมัติ";
export const LOCAL = "🏠 เฉพาะเครื่องนี้";
/** TODO.md section used when a local heading names no target section. */
export const DEFAULT_TARGET = "📌 อื่นๆ (อนุมัติจากหน้า TODO board)";
export const LOCAL_HEADER = [
  "# TODO เฉพาะเครื่องนี้ (ไม่อยู่ใน git — ไม่ push)",
  "",
  "> `## ⏳ รออนุมัติ — <หัวข้อใน TODO.md>` = งานใหม่รอเจ้าของกด ✓ (ย้ายเข้า TODO.md แล้ว push) / ✗ (เก็บไว้เครื่องนี้)",
  "> `## 🏠 เฉพาะเครื่องนี้ — <หัวข้อ>` = เจ้าของไม่ให้แชร์ · ดู/กดได้ที่ TODO board (`todo-board.bat`)",
  "",
].join("\n");

const ZONE_RE = new RegExp(`^(${PENDING}|${LOCAL})\\s*(?:—\\s*(.+))?$`, "u");

/** "⏳ รออนุมัติ — 🔴 สำคัญ" → { zone: "pending", target: "🔴 สำคัญ" }; null for normal sections. */
export function zoneOf(title) {
  const m = title.trim().match(ZONE_RE);
  if (!m) return null;
  return { zone: m[1] === PENDING ? "pending" : "local", target: (m[2] || "").trim() || DEFAULT_TARGET };
}

export const localHeading = (zone, target) => `${zone === "pending" ? PENDING : LOCAL} — ${target}`;

/** Lines [from, to] of the item on `line` plus its nested (more-indented) items. */
function blockOf(md, line, expect) {
  const lines = md.split(/\r?\n/);
  if (lines[line] !== expect) throw new StaleError();
  for (const s of parseTodo(md)) {
    const i = s.items.findIndex((it) => it.line === line);
    if (i === -1) continue;
    const item = s.items[i];
    let to = item.endLine;
    for (let j = i + 1; j < s.items.length && s.items[j].indent > item.indent; j++) to = s.items[j].endLine;
    return { section: s, item, from: line, to };
  }
  throw new StaleError();
}

/** Append `block` (lines) at the end of section `title`; create the section at EOF if missing. */
function appendToSection(md, title, block) {
  const eol = eolOf(md || "\n");
  const lines = md ? md.split(/\r?\n/) : [];
  const at = lines.findIndex((l) => {
    const h = l.match(HEAD_RE);
    return h && h[1].trim() === title.trim();
  });
  if (at === -1) {
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    if (lines.length) lines.push("");
    lines.push(`## ${title}`, ...block, "");
    return lines.join(eol);
  }
  let end = at;
  for (let i = at + 1; i < lines.length && !HEAD_RE.test(lines[i]); i++) if (lines[i].trim()) end = i;
  lines.splice(end + 1, 0, ...block);
  return lines.join(eol);
}

/** Drop approval-zone headings in TODO.local.md that have nothing left under them. */
function dropEmptyZones(md) {
  const eol = eolOf(md);
  const lines = md.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const h = lines[i].match(HEAD_RE);
    if (!h || !zoneOf(h[1])) continue;
    let j = i + 1;
    while (j < lines.length && !lines[j].trim()) j++;
    if (j >= lines.length || HEAD_RE.test(lines[j])) lines.splice(i, j - i);
  }
  return lines.join(eol);
}

/**
 * Move one item (with its continuation lines and nested items) between files.
 *   "approve": pending (local) → TODO.md target section
 *   "reject":  pending (local) → 🏠 zone (local)
 *   "share":   🏠 (local)       → TODO.md target section
 *   "unshare": TODO.md section  → 🏠 zone (local)
 * Returns the new { shared, local } texts.
 */
export function moveItem({ shared, local }, action, line, expect) {
  if (!["approve", "reject", "share", "unshare"].includes(action)) throw new Error("unknown action");
  const fromLocal = action !== "unshare";
  const src = (fromLocal ? local : shared) || "";
  const { section, item, from, to } = blockOf(src, line, expect);
  const z = zoneOf(section.title);
  if (fromLocal) {
    if (!z || z.zone !== (action === "share" ? "local" : "pending")) throw new StaleError();
  } else if (z) throw new StaleError();

  const srcLines = src.split(/\r?\n/);
  // Re-base the indent so a nested item lands as a top-level item.
  const block = srcLines.slice(from, to + 1).map((l) => (l.slice(0, item.indent).trim() ? l : l.slice(item.indent)));
  srcLines.splice(from, to - from + 1);
  const rest = srcLines.join(eolOf(src));

  if (action === "approve" || action === "share") {
    return { shared: appendToSection(shared, z.target, block), local: dropEmptyZones(rest) };
  }
  if (action === "reject") {
    return { shared, local: dropEmptyZones(appendToSection(rest, localHeading("local", z.target), block)) };
  }
  // unshare
  return { shared: rest, local: appendToSection(local || LOCAL_HEADER, localHeading("local", section.title), block) };
}
