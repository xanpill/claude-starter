// Which repo files are the shared knowledge base ("notes to the other machine /
// the next session"), as opposed to code. Normally both are committed + pushed by
// the Stop hook; while .git/HOLD_NOTES exists, knowledge files wait for the owner's
// ✓ / ✗ on the TODO board instead (see .claude/rules/shared-knowledge.md).
//
// Used by: scripts/claude/stop-check.mjs, scripts/claude/session-start.mjs,
//          scripts/todo-board/notes.mjs.
// Add a folder here if the project keeps knowledge somewhere else.

/** Git pathspecs for the knowledge files (repo-relative, forward slashes). */
export const KNOWLEDGE_PATHSPECS = [
  ":(glob)**/CLAUDE.md",
  ":(glob)**/HOST.md",
  ":(glob)**/log.md",
  ":(glob)**/TODO.md",
  ".claude/rules",
  ".claude/skills",
  "docs",
];

/** Same set as a test on a repo-relative path. */
export const isKnowledge = (f) =>
  /(^|\/)(CLAUDE|HOST|log|TODO)\.md$/.test(f) || /^(\.claude\/(rules|skills)|docs)\//.test(f);

/** Pathspecs that EXCLUDE the knowledge files (for `git add -A -- . <these>`). */
export const EXCLUDE_KNOWLEDGE = KNOWLEDGE_PATHSPECS.map((p) =>
  p.startsWith(":(glob)") ? `:(exclude,glob)${p.slice(7)}` : `:(exclude)${p}`,
);
