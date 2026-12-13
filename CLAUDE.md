# claude-starter — กติกาเมื่อแก้ repo นี้

repo นี้คือคลังความรู้ส่วนกลาง ไม่ใช่โปรเจกต์โปรแกรม — ภาพรวมอยู่ใน `README.md` · วิธีเพิ่มความรู้: skill `kb-contribute`

- ก่อน commit: `node tools/kb.mjs check` (ต้องไม่มี ✗ และ commit `CATALOG.md` ที่สร้างใหม่ไปด้วย) · แก้ `tools/` หรือ `kit/` → `node --test` ต้องผ่าน
- `kit/project/` = ไฟล์ที่โปรเจกต์ใหม่ได้ (ของโปรเจกต์เอง + launcher `.claude/claude-starter.mjs`) · ระบบจริง (hook ซิงก์, TODO board,
  check) อยู่ที่ `kit/run.mjs` + `kit/scripts/` และทุกโปรเจกต์บนทุกเครื่องเรียกผ่าน launcher → ห้ามเปลี่ยนคำสั่ง/ตำแหน่งของ
  `kit/run.mjs` แบบที่โปรเจกต์เดิมพัง · กติกาโปรเจกต์ `kit/shared-knowledge.md` ถูก hook พิมพ์ให้ Claude ทุก session
- `kit/` ต้อง "ไม่มีผล" ใน repo นี้: ใช้ `dot-claude/` แทน `.claude/` และ `*.tmpl` แทน `CLAUDE.md` ฯลฯ —
  ถ้าใช้ชื่อจริง Claude ที่เปิด repo นี้จะโหลดเป็นกฎ/สกิลจริง (`check` จับให้)
- `~/.claude/skills/<ชื่อ>` และ `~/.claude/rules/claude-starter` เป็นทางลัดมาที่ clone นี้ — แก้ไฟล์ = มีผลทันทีทุกโปรเจกต์
- `~/.claude/settings.json` ของทุกเครื่องเรียก `node "<clone>/tools/kb.mjs" hook session-start|stop` (ใส่โดย `sync`) → ห้ามเปลี่ยนชื่อ/ตำแหน่ง
  `tools/kb.mjs` หรือคำสั่ง `hook` แบบที่เครื่องเดิมพัง · hook ต้องไม่ทำให้ session ของเจ้าของพัง (ผิดพลาด = เงียบ) และไม่แตะไฟล์ของโปรเจกต์
- ไฟล์และระบบที่โปรเจกต์ทำไว้แล้วคงไว้ตามเดิม (เจ้าของสั่ง 2026-12-13) — คลังห้ามแนะนำให้ย้าย/ลบ/เปลี่ยนของในโปรเจกต์ เว้นแต่เจ้าของขอ
- repo เป็น public — ทุกอย่างที่ commit ใครก็อ่านได้
- ตัวแปรใน `*.tmpl` (เติมโดย `kb.mjs new` / `adopt`): `{{PROJECT_NAME}}` `{{DATE}}` `{{MACHINE_NAME}}` `{{COMPUTERNAME}}` `{{BOARD_PORT}}` `{{KB_VERSION}}`
- สกิล/กฎห้ามมี: ความลับ, path ของเครื่องจริง, อีเมลหรือข้อมูลส่วนตัว, ชื่อโปรเจกต์/ลูกค้า — ใช้ `~`, `%USERPROFILE%`, `<ชื่อ>` แทน
- แก้ `rules/*.md` = เปลี่ยนพฤติกรรม Claude ทุกโปรเจกต์ทุกเครื่อง → ถามเจ้าของก่อน (เว้นแต่เจ้าของสั่งเอง) · กฎโหลดทุก session ต้องสั้น
- ข้อความ commit: `skill: <ชื่อ> — …` (สกิลใหม่) · `skill(<ชื่อ>): …` (แก้สกิล) · `rules: …` · `kit: …` · `tools: …` · `docs: …`
- push แล้ว → `node ~/.claude-starter/tools/kb.mjs sync` (ทำทางลัดให้สกิลใหม่ · ของที่แก้มีผลอยู่แล้ว)
  (แก้จาก clone อื่นที่ไม่ใช่ `~/.claude-starter` → sync จะดึงของที่ push แล้วมาเอง)
