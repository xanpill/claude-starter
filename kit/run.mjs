#!/usr/bin/env node
// The project system of the central knowledge base: git auto-sync hooks, TODO board and
// the project check. It lives ONLY here. A project made from the kit carries just a small
// launcher, .claude/claude-starter.mjs (kit/project/dot-claude/), which finds this file
// (~/.claude-starter/kit/run.mjs) and imports it with CLAUDE_STARTER_PROJECT set to the
// project root — so a fix made here reaches every project on every machine at the next sync.
//
// Keep this interface stable: launchers in existing projects call it as
//   node .claude/claude-starter.mjs session-start    SessionStart hook (startup | clear | compact)
//   node .claude/claude-starter.mjs stop-check       Stop hook
//   node .claude/claude-starter.mjs todo-board [--open]
//   node .claude/claude-starter.mjs check            is this project wired up right?

const COMMANDS = {
  "session-start": "./scripts/claude/session-start.mjs",
  "stop-check": "./scripts/claude/stop-check.mjs",
  "todo-board": "./scripts/todo-board/server.mjs",
  check: "./scripts/claude/check.mjs",
};

const cmd = process.argv[2];
if (!process.env.CLAUDE_STARTER_PROJECT) process.env.CLAUDE_STARTER_PROJECT = process.cwd();
if (COMMANDS[cmd]) {
  await import(COMMANDS[cmd]);
} else {
  console.log(`claude-starter — node .claude/claude-starter.mjs <${Object.keys(COMMANDS).join(" | ")}>`);
  if (cmd) process.exitCode = 1;
}
