# claude-starter — คลังความรู้ส่วนกลางสำหรับ Claude

> 🤖 **Claude: เริ่มตรงนี้** — repo นี้เป็น **private** (เปิดผ่าน WebFetch ไม่ได้) ใช้ git ที่ login GitHub ไว้ในเครื่อง:
> 1. ยังไม่มีโฟลเดอร์ `~/.claude-starter` → `git clone https://github.com/xanpill/claude-starter.git ~/.claude-starter`
> 2. `node ~/.claude-starter/tools/kb.mjs sync` — ดึงของใหม่ + ติดตั้งสกิลลง `~/.claude/skills/` และกฎลง `~/.claude/rules/claude-starter/`
> 3. ทำตาม `~/.claude-starter/skills/claude-starter/SKILL.md` — รายงานสั้นๆ แล้วถามเจ้าของทีละขั้นว่าจะทำอะไรต่อ

คลังนี้รวม **กฎการทำงาน** กับ **สกิลที่พิสูจน์แล้ว** จากทุกโปรเจกต์ ใช้ร่วมกันทุกโปรเจกต์ ทุกเครื่อง
และฉลาดขึ้นเรื่อยๆ: โปรเจกต์ไหนได้ความรู้ใหม่ที่ใช้ซ้ำได้ Claude เพิ่มเข้าคลังเอง (เจ้าของอนุญาตไว้แล้ว)

## ใช้ยังไง
พิมพ์บอก Claude (แอป Claude แท็บ Code หรือ Claude Code CLI):

| อยากทำ | พิมพ์ |
|---|---|
| **เริ่มโปรเจกต์ใหม่** | `ไปอ่านคลังความรู้ส่วนกลางที่ https://github.com/xanpill/claude-starter` → Claude อ่านเสร็จแล้วถามทีละขั้น |
| ใช้คลังกับโปรเจกต์ที่มีอยู่ | เปิด Claude ที่โฟลเดอร์โปรเจกต์ แล้วพิมพ์ประโยคเดียวกัน → เลือก "ใช้คลังกับโปรเจกต์ที่มีอยู่" |
| เก็บความรู้เข้าคลัง | "เก็บเข้าคลัง" / "ทำเป็นสกิล" — ปกติ Claude เสนอเองเมื่อจบงานที่ได้ความรู้ใหม่ |
| ดูว่าคลังมีอะไร | "ในคลังมีอะไร" หรือเปิด [CATALOG.md](CATALOG.md) |

**เครื่องใหม่ที่ยังไม่เคยใช้คลัง** — Claude ยังไม่รู้จักคลัง และเปิดลิงก์ private ไม่ได้ ให้พิมพ์แบบเต็ม:
```
ไปอ่านคลังความรู้ส่วนกลางที่ https://github.com/xanpill/claude-starter (repo private: git clone ไปที่ ~/.claude-starter แล้วทำตาม README)
```
ครั้งแรก Claude จะ clone คลังไว้ที่ `%USERPROFILE%\.claude-starter` แล้วติดตั้งสกิล/กฎให้ — หลังจากนั้นทุก session บนเครื่องนั้นรู้จักคลังเอง
(พิมพ์แค่ "อ่านคลังกลาง" ก็พอ) · กฎที่เพิ่งติดตั้งมีผลเต็มที่ตั้งแต่ session ถัดไป

## เริ่มโปรเจกต์ใหม่ทีละขั้น (skill `project-kickoff`)
**1** ไอเดีย → **2** รูปแบบ → **3** ขอบเขตรุ่นแรก → **4** เทคโนโลยี → **5** ตั้งโปรเจกต์ → **6** แผนงาน
- ถามทีละขั้น ขั้นละไม่เกิน 4 คำถาม มีตัวเลือกแนะนำ — ไม่สร้างไฟล์ใดๆ จนเจ้าของตอบ "สร้างเลย"
- ขั้น 5 สร้างโฟลเดอร์ (ค่าเริ่มต้น `Downloads\ClaudeWork\<ชื่อ>`) จาก `kit/` + git + GitHub (ถ้ามี repo ว่าง) แล้วตั้งโครงตาม stack
- จบเมื่อโปรเจกต์รันได้ test ผ่าน และมีแผน milestone ใน `TODO.md`

## ในคลังมีอะไร
| ที่ | คืออะไร |
|---|---|
| `skills/<ชื่อ>/SKILL.md` | สกิล — ติดตั้งไปที่ `~/.claude/skills/` แล้ว Claude เรียกใช้เองเมื่อตรงเรื่อง |
| `rules/*.md` | กฎกลาง — ติดตั้งไปที่ `~/.claude/rules/claude-starter/` โหลดทุก session ทุกโปรเจกต์ |
| [`CATALOG.md`](CATALOG.md) | สารบัญสกิลและกฎ (สร้างอัตโนมัติ ห้ามแก้มือ) |
| `kit/` | โครงโปรเจกต์ใหม่: hook ซิงก์ git หลายเครื่อง, TODO board, แม่แบบ CLAUDE.md / TODO / log (`dot-claude/` = `.claude/`, `*.tmpl` = ไฟล์ที่เติมค่าตอนสร้าง) |
| `tools/kb.mjs` | `sync` ติดตั้ง · `check` ตรวจ + สร้างสารบัญ · `new` / `adopt` สร้างโปรเจกต์จาก kit |
| `templates/skill-template.md` | แม่แบบสกิลใหม่ |
| `docs/rejected.md` | ความรู้ที่เจ้าของไม่รับ (กันเสนอซ้ำ) |

## คลังฉลาดขึ้นยังไง
1. กฎ `rules/learning.md` (โหลดทุก session): จบฟีเจอร์ / แก้บั๊กยาก / จบ milestone → Claude ถามตัวเองว่าได้ความรู้ที่
   **พิสูจน์แล้ว · ใช้ซ้ำได้ · ไม่ชัดเอง · คลังยังไม่มี** หรือเปล่า
2. ครบทุกข้อ → skill `kb-contribute`: เขียนสกิล → `kb.mjs check` → commit → push → sync
3. สิทธิ์: **เพิ่มสกิลใหม่ / ข้อกับดัก = ทำได้เลยแล้วบอกเจ้าของ** · แก้สกิลเดิม กฎ kit tools = ถามก่อน · ไม่ลบเอง
4. เครื่องอื่นได้ของใหม่เมื่อสั่ง "อ่านคลังกลาง" และทุกครั้งที่เปิด session ในโปรเจกต์ที่สร้างจาก kit (hook อัปเดตให้อย่างมากทุก 12 ชม.)

## เครื่องที่ต้องมี
- git ที่ login GitHub แล้ว (เข้า repo private นี้ได้) · Node.js 22 ขึ้นไป (LTS)
- Claude Code — แอป Claude แท็บ Code หรือ CLI (claude.ai บนเว็บรันคำสั่งในเครื่องไม่ได้)

## ดูแลคลัง
```bash
cd ~/.claude-starter
node tools/kb.mjs check   # ตรวจสกิล/กฎ + สร้าง CATALOG.md ใหม่ (ต้องไม่มี ✗)
node --test               # test ของ tools/ และ kit/
```
GitHub Actions รันสองอย่างนี้ทุกครั้งที่ push (`.github/workflows/check.yml`)

## ใช้โปรเจกต์เดียวกับ 2 เครื่อง
1. เครื่องแรก: ตอน kickoff ใส่ URL repo **ว่าง** บน GitHub (หรือผูกทีหลัง: `git remote add origin <url>` แล้วจบเทิร์น Claude สักครั้ง)
2. เครื่องที่สอง: `git clone <url>` แล้วเพิ่มชื่อเครื่องใน `harness.json` → `machines` (`"ชื่อคอมพิวเตอร์": "เครื่อง …"` — ดูชื่อด้วย `hostname`)
3. เปิด Claude ที่โฟลเดอร์นั้น — hook ซิงก์ git ให้ทุกครั้งที่เริ่ม/จบเทิร์น

## ถอนออกจากเครื่อง
- ลบ `~/.claude/rules/claude-starter/` และโฟลเดอร์ใน `~/.claude/skills/` ที่มีไฟล์ `.from_claude_starter`
- ลบ `~/.claude-starter`
- โปรเจกต์ที่สร้างจาก kit: ปิดการอัปเดตคลังด้วย `harness.json` → `"kbSync": false`
