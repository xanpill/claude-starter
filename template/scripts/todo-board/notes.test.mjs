import { describe, it } from "node:test";
import { expect } from "../lib/expect.mjs";
import { parseDiff, revertHunk } from "./notes.mjs";
import { isKnowledge, EXCLUDE_KNOWLEDGE } from "../claude/knowledge-paths.mjs";

const DIFF = [
  "diff --git a/log.md b/log.md",
  "index 111..222 100644",
  "--- a/log.md",
  "+++ b/log.md",
  "@@ -1,3 +1,4 @@",
  " # Log",
  " ",
  " old entry",
  "+new entry",
  "@@ -20,3 +21,3 @@",
  " a",
  "-b",
  "+B",
  " c",
  "diff --git a/HOST.md b/HOST.md",
  "deleted file mode 100644",
  "index 333..000",
  "--- a/HOST.md",
  "+++ /dev/null",
  "@@ -1 +0,0 @@",
  "-gone",
  "",
].join("\n");

describe("parseDiff", () => {
  it("splits into one item per hunk with file, patch and stable id", () => {
    const items = parseDiff(DIFF);
    expect(items.map((i) => [i.file, i.at])).toEqual([
      ["log.md", "@@ -1,3 +1,4 @@"],
      ["log.md", "@@ -20,3 +21,3 @@"],
      ["HOST.md", "@@ -1 +0,0 @@"],
    ]);
    expect(items[0].patch).toBe("diff --git a/log.md b/log.md\nindex 111..222 100644\n--- a/log.md\n+++ b/log.md\n@@ -1,3 +1,4 @@\n # Log\n \n old entry\n+new entry\n");
    expect(items[2].deleted).toBe(true);
    expect(parseDiff(DIFF)[1].id).toBe(items[1].id);
  });
});

describe("revertHunk", () => {
  it("removes an added block and keeps CRLF", () => {
    const text = "# Log\r\n\r\nold entry\r\nnew entry\r\n";
    const [h] = parseDiff(DIFF);
    expect(revertHunk(text, h)).toBe("# Log\r\n\r\nold entry\r\n");
  });

  it("restores a changed line even if the hunk moved a few lines", () => {
    const text = ["x", "x", ...Array(20).fill("pad"), "a", "B", "c"].join("\n");
    const h = parseDiff(DIFF)[1];
    expect(revertHunk(text, h).split("\n").slice(-3)).toEqual(["a", "b", "c"]);
  });

  it("refuses when the text is not there any more", () => {
    expect(() => revertHunk("nothing here", parseDiff(DIFF)[0])).toThrow();
  });
});

describe("knowledge paths", () => {
  it("knows which files are messages, not code", () => {
    for (const f of ["log.md", "TODO.md", "HOST.md", "CLAUDE.md", "app/log.md", "app/CLAUDE.md", ".claude/rules/x.md", ".claude/skills/s/SKILL.md", "docs/ARCHITECTURE.md"])
      expect(isKnowledge(f), f).toBe(true);
    for (const f of ["src/app/page.tsx", ".claude/settings.json", "scripts/todo-board/README.md", "app/docs.ts", "TODO.local.md", "CLAUDE.local.md"])
      expect(isKnowledge(f), f).toBe(false);
    expect(EXCLUDE_KNOWLEDGE[0]).toBe(":(exclude,glob)**/CLAUDE.md");
  });
});
