import { describe, it } from "node:test";
import { expect } from "../lib/expect.mjs";
import {
  parseTodo, toggleItem, addComment, addInbox, INBOX_TITLE,
  moveItem, zoneOf, DEFAULT_TARGET, LOCAL as LOCAL_ZONE,
} from "./todo-md.mjs";

describe("approval flow (TODO.local.md ↔ TODO.md)", () => {
  const SHARED = ["# TODO", "", "## 🔴 Urgent", "- [ ] old item", "", "## Later", "- [ ] later item", "      detail"].join("\r\n");
  const LOCAL = [
    "# local",
    "",
    "## ⏳ รออนุมัติ — 🔴 Urgent",
    "- [ ] new item",
    "      why: because",
    "  - [ ] nested child",
    "- [ ] junk item",
    "",
    "## ⏳ รออนุมัติ — Brand new section",
    "- [ ] lonely",
  ].join("\r\n");

  it("reads zone + target from local headings", () => {
    expect(zoneOf("⏳ รออนุมัติ — 🔴 Urgent")).toEqual({ zone: "pending", target: "🔴 Urgent" });
    expect(zoneOf("🏠 เฉพาะเครื่องนี้")).toEqual({ zone: "local", target: DEFAULT_TARGET });
    expect(zoneOf("🔴 Urgent")).toBeNull();
  });

  it("approve moves the item (with its lines + nested items) into the TODO.md section", () => {
    const out = moveItem({ shared: SHARED, local: LOCAL }, "approve", 3, "- [ ] new item");
    const urgent = parseTodo(out.shared).find((s) => s.title === "🔴 Urgent");
    expect(urgent.items.map((i) => i.text)).toEqual(["old item", "new item", "nested child"]);
    expect(urgent.items[1].extra).toEqual(["why: because"]);
    expect(parseTodo(out.local)[0].items.map((i) => i.text)).toEqual(["junk item"]);
  });

  it("approve into a missing section creates it; the emptied pending heading disappears", () => {
    const out = moveItem({ shared: SHARED, local: LOCAL }, "approve", 9, "- [ ] lonely");
    expect(parseTodo(out.shared).map((s) => s.title)).toContain("Brand new section");
    expect(out.local).not.toContain("Brand new section");
  });

  it("reject keeps it local under 🏠, shared file untouched", () => {
    const out = moveItem({ shared: SHARED, local: LOCAL }, "reject", 6, "- [ ] junk item");
    expect(out.shared).toBe(SHARED);
    const home = parseTodo(out.local).find((s) => s.title === `${LOCAL_ZONE} — 🔴 Urgent`);
    expect(home.items.map((i) => i.text)).toEqual(["junk item"]);
  });

  it("unshare takes a TODO.md item to 🏠, share brings it back", () => {
    const a = moveItem({ shared: SHARED, local: "" }, "unshare", 6, "- [ ] later item");
    expect(parseTodo(a.shared).find((s) => s.title === "Later").items).toEqual([]);
    const sec = parseTodo(a.local).find((s) => s.title === `${LOCAL_ZONE} — Later`);
    expect(sec.items[0].extra).toEqual(["detail"]);
    const b = moveItem(a, "share", sec.items[0].line, sec.items[0].raw);
    expect(parseTodo(b.shared).find((s) => s.title === "Later").items.map((i) => i.text)).toEqual(["later item"]);
    expect(b.local).not.toContain("later item");
  });

  it("refuses stale or wrong-zone moves", () => {
    expect(() => moveItem({ shared: SHARED, local: LOCAL }, "approve", 3, "- [ ] changed")).toThrow(/changed/);
    expect(() => moveItem({ shared: SHARED, local: LOCAL }, "share", 3, "- [ ] new item")).toThrow(/changed/);
  });
});

const MD = [
  "# TODO",
  "> header note",
  "",
  "## 🔴 Urgent",
  "- [ ] (เจ้าของ) fix backup",
  "      check `Task Scheduler`",
  "- [x] done thing",
  "- ℹ️ just a note",
  "",
  "## Later",
  "- [ ] (Claude) theme",
].join("\r\n");

describe("parseTodo", () => {
  it("reads sections, tasks, notes and continuation lines", () => {
    const s = parseTodo(MD);
    expect(s.map((x) => x.title)).toEqual(["🔴 Urgent", "Later"]);
    const [a, b, c] = s[0].items;
    expect(a).toMatchObject({ kind: "task", line: 4, endLine: 5, checked: false, text: "(เจ้าของ) fix backup", extra: ["check `Task Scheduler`"] });
    expect(b).toMatchObject({ kind: "task", checked: true });
    expect(c).toMatchObject({ kind: "note", text: "ℹ️ just a note" });
  });
});

describe("edits", () => {
  it("ticks a box in place and keeps CRLF", () => {
    const out = toggleItem(MD, 4, "- [ ] (เจ้าของ) fix backup", true);
    expect(out.split("\r\n")[4]).toBe("- [x] (เจ้าของ) fix backup");
    expect(out.split("\r\n").length).toBe(MD.split("\r\n").length);
  });

  it("refuses an edit when the line changed meanwhile", () => {
    expect(() => toggleItem(MD, 4, "- [ ] something else", true)).toThrow(/changed/);
  });

  it("adds a comment after the item's last continuation line", () => {
    const out = addComment(MD, 4, "- [ ] (เจ้าของ) fix backup", "line one\nline two", "เจ้าของ", "17/11 14:03");
    const lines = out.split("\r\n");
    expect(lines[6]).toBe("      💬 เจ้าของ (17/11 14:03): line one / line two");
    expect(parseTodo(out)[0].items[0].comments).toEqual(["เจ้าของ (17/11 14:03): line one / line two"]);
  });

  it("creates the inbox section before the first heading, then appends to it", () => {
    const one = addInbox(MD, "please check", "เจ้าของ", "17/11 14:05");
    const two = addInbox(one, "and this", "เจ้าของ", "17/11 14:06");
    const s = parseTodo(two);
    expect(s[0].title).toBe(INBOX_TITLE.slice(3));
    expect(s[0].items.map((i) => i.text)).toEqual([
      "💬 เจ้าของ (17/11 14:05): please check",
      "💬 เจ้าของ (17/11 14:06): and this",
    ]);
    expect(s[1].title).toBe("🔴 Urgent");
  });
});
