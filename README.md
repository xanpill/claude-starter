# ClaudeStarter — ชุดตั้งต้นโปรเจกต์สำหรับทำงานกับ Claude Code

ยกระบบที่ใช้กับ Automade มาทำเป็นแบบกลางที่ใช้กับโปรแกรมอะไรก็ได้ (เว็บ, แอปเดสก์ท็อป, สคริปต์, บอท ฯลฯ)
สร้างโปรเจกต์ใหม่แล้ว Claude จะรู้กติกาการทำงานทันที จดความรู้ลง git เอง และซิงก์ข้ามเครื่องได้

**ที่เก็บส่วนกลาง:** https://github.com/xanpill/claude-starter (Private) — ไม่ผูกกับโปรเจกต์ไหน
- เครื่องอื่น: `git clone https://github.com/xanpill/claude-starter.git` แล้วใช้ได้เลย · อัปเดตตัวแม่แบบ: `git pull`
- แก้ตัวแม่แบบแล้ว: รัน test (ข้างล่าง) → commit → `git push` (repo นี้ไม่มี hook ซิงก์อัตโนมัติ)

## วิธีใช้
| ต้องการ | ทำ |
|---|---|
| **เริ่มโปรเจกต์ใหม่** | ดับเบิลคลิก `new-project.bat` → ใส่ชื่อ, โฟลเดอร์ (ค่าเริ่มต้น `Downloads\ClaudeWork`), URL GitHub (เว้นว่างได้) |
| **ใส่ระบบนี้ให้โปรเจกต์เดิม** | ดับเบิลคลิก `add-to-existing.bat` → ใส่ path โฟลเดอร์ (ไม่เขียนทับไฟล์ที่มีอยู่, เติม `.gitignore` ให้) |
| จากนั้น | เปิด Claude Code ที่โฟลเดอร์โปรเจกต์ แล้วพิมพ์ **"เริ่มโปรเจกต์"** → Claude ใช้ skill `kickoff` ถามว่าจะทำอะไร เลือก stack ตั้ง test แล้วเติมเอกสารให้ครบ |

> หน้าต่างดำถามเป็นภาษาอังกฤษ (cmd แสดงภาษาไทยไม่ได้ ขึ้นเป็นสี่เหลี่ยม): `Project name` → `Create it inside folder` → `Short name for this PC` → `Git remote URL`
> กด Enter = ใช้ค่าในวงเล็บ [ ] · **ชื่อโปรเจกต์ใช้ภาษาอังกฤษ** (เป็นชื่อโฟลเดอร์ด้วย)

ใช้แบบไม่ถามก็ได้:
```powershell
powershell -ExecutionPolicy Bypass -File tools\new-project.ps1 -Name MyApp -Parent D:\Work -Remote https://github.com/xanpill/myapp.git -NoPrompt
```
> ถ้าใส่ URL GitHub: ต้องสร้าง repo **ว่าง** บน GitHub ก่อน (ไม่ติ๊ก README) ไม่งั้น push ครั้งแรกไม่ผ่าน — ผูกทีหลังได้ด้วย
> `git remote add origin <url>` แล้วจบเทิร์นของ Claude สักครั้ง (hook push ให้เอง)

## ในโปรเจกต์ที่สร้างได้อะไรบ้าง
| ไฟล์ | หน้าที่ |
|---|---|
| `CLAUDE.md` | กติกาการทำงาน (ตอบไทย, test ก่อน commit, กฎเหล็ก TODO, ห้ามแก้นอกเรื่อง, ความลับอยู่ใน .env) + ช่องให้ kickoff เติมข้อมูลโปรเจกต์ |
| `.claude/rules/shared-knowledge.md` | ความรู้ต้องอยู่ใน git · ส่งเองได้ ยกเว้นเรื่องสำคัญถามก่อน (`.git/HOLD_NOTES`) |
| `.claude/skills/kickoff/` | ขั้นตอนเริ่มโปรเจกต์: สัมภาษณ์ → เลือก stack → ตั้ง test/dev → เติม CLAUDE.md, docs, TODO |
| `.claude/skills/desktop-release-updater/` | แอปเดสก์ท็อป Windows: แพ็ค PyInstaller one-dir + ตัวติดตั้ง Inno (รายผู้ใช้), ปล่อยเวอร์ชันขึ้น GitHub Releases (latest.json เซ็น Ed25519), อัปเดตในแอปพร้อมหน้าต่างแถบ %, เครื่องหมาย DEV ให้ตัวที่รันจากโค้ด (จาก Xanwiz SystemCare 2026-12) |
| `.claude/settings.json` | hook **SessionStart** (ดึงของใหม่ + เตือนให้อ่าน log/TODO) และ **Stop** (commit + push อัตโนมัติ กันไฟล์/ข้อความลับ) |
| `.claude/launch.json` | ให้แอป Claude เปิด TODO board / dev server ได้ (kickoff เพิ่ม dev server ให้) |
| `harness.json` | ชื่อโปรเจกต์, branch, port ของ board (ต่างกันทุกโปรเจกต์ เปิดพร้อมกันได้), `autoSync`, รายชื่อเครื่อง |
| `log.md` / `TODO.md` / `docs/ARCHITECTURE.md` | บันทึกเรื่องสำคัญ / งานค้างทั้งหมด / ภาพรวมระบบ |
| `todo-board.bat` + `scripts/todo-board/` | หน้าเว็บติ๊ก/คอมเมนต์ TODO, สั่งงาน Claude, อนุมัติข้อความสำคัญ (ใช้ Node อย่างเดียว) |
| `.gitignore`, `.gitattributes`, `.env.example`, `CLAUDE.local.md.example` | กันความลับหลุด, line ending, ตัวอย่างค่าที่ต้องตั้ง, โน้ตเฉพาะเครื่อง |

test ของ harness: `node --test "scripts/**/*.test.mjs"` (24 ข้อ รวมทดสอบ commit/push จริงกับ repo จำลอง) — สคริปต์สร้างโปรเจกต์รันให้ทุกครั้ง

## ใช้ 2 เครื่อง
1. เครื่องแรก: สร้างโปรเจกต์พร้อม URL GitHub
2. เครื่องที่สอง: `git clone <url>` แล้วเพิ่มชื่อเครื่องใน `harness.json` → `machines` (`"ชื่อคอมพิวเตอร์": "เครื่อง …"` — ดูชื่อคอมด้วย `hostname`)
3. เปิด Claude ที่โฟลเดอร์นั้น — hook ซิงก์กันเองทุกครั้งที่เริ่ม/จบเทิร์น

## แก้ตัวแม่แบบ
ทุกอย่างอยู่ใน `template\` — แก้ที่นั่นแล้วโปรเจกต์ใหม่จะได้ของใหม่ (โปรเจกต์เก่าไม่เปลี่ยนตาม)
ตัวแปรที่สคริปต์เติมให้: `{{PROJECT_NAME}}`, `{{DATE}}`, `{{MACHINE_NAME}}`, `{{COMPUTERNAME}}`, `{{BOARD_PORT}}`
(เฉพาะ `CLAUDE.md`, `harness.json`, `log.md`, `TODO.md`, `docs/ARCHITECTURE.md`, `.claude/launch.json`)
ก่อนใช้ตัวที่แก้: `cd template` แล้ว `node --test "scripts/**/*.test.mjs"`

ที่มา: ระบบใน Automade (`automade(phone)` — hook ซิงก์, TODO board, กฎใน CLAUDE.md) ณ 2026-12-01
