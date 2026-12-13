#!/usr/bin/env node
// Bridge to the central knowledge base "claude-starter" (github.com/xanpill/claude-starter).
// This project's git-sync hooks, TODO board and checks live there, in ~/.claude-starter/kit,
// so one fix reaches every project. This file only finds it: keep project logic out of here.
//   node .claude/claude-starter.mjs session-start | stop-check | todo-board [--open] | check
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const kb = process.env.CLAUDE_STARTER_HOME || join(homedir(), ".claude-starter");
const run = join(kb, "kit", "run.mjs");
if (existsSync(run)) {
  process.env.CLAUDE_STARTER_PROJECT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  await import(pathToFileURL(run).href);
} else {
  // Never block a session: say what is missing and how to get it.
  const tool = join(kb, "tools", "kb.mjs");
  console.log(existsSync(tool)
    ? `[claude-starter] คลังความรู้ส่วนกลางในเครื่องนี้ (${kb}) เก่าเกินไป — อัปเดต: node "${tool}" sync`
    : `[claude-starter] เครื่องนี้ยังไม่มีคลังความรู้ส่วนกลาง (${kb}) — hook ซิงก์ git และ TODO board ของโปรเจกต์นี้ยังไม่ทำงาน\n` +
      '- ติดตั้ง: บอก Claude ว่า "ไปอ่านคลังความรู้ส่วนกลางที่ https://github.com/xanpill/claude-starter"');
}
