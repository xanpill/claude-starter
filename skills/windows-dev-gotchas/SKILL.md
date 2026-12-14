---
name: windows-dev-gotchas
description: กับดักที่เจอจริงตอนทำโปรแกรม/สคริปต์บน Windows — ภาษาไทยในหน้าต่างดำ, PowerShell 5.1 กับ stderr และ &&, UTF-8 มี/ไม่มี BOM, .bat ต้อง CRLF, git บนเครื่องที่ยังไม่ตั้งชื่อผู้ใช้, port ชนกัน, path มีช่องว่าง. ใช้ทุกครั้งที่เขียน .ps1/.bat, ไฟล์ที่เครื่องมืออื่นต้องอ่าน, หรือสคริปต์/เซิร์ฟเวอร์ที่ต้องรันบนเครื่องคนอื่น
metadata:
  category: windows
---

# กับดัก Windows ที่เจอจริง

แต่ละข้อ: อาการ → ทำแบบนี้ → เพราะอะไร · เจอข้อใหม่ที่พิสูจน์แล้ว → เพิ่มที่นี่ (สกิล `kb-contribute`)

## หน้าต่างดำ (cmd / PowerShell console)
- **ภาษาไทยขึ้นเป็นสี่เหลี่ยม** → ข้อความและคำถามในหน้าต่างดำใช้ภาษาอังกฤษ · ภาษาไทยไว้ใน GUI หรือหน้าเว็บ
  - ฟอนต์ของหน้าต่างดำส่วนใหญ่ไม่มีตัวไทย — `chcp 65001` แก้แค่ encoding ไม่ได้แก้ฟอนต์
- **PowerShell 5.1 + `$ErrorActionPreference = 'Stop'`** → โปรแกรมภายนอก (git, node) เขียน stderr นิดเดียวก็กลายเป็น error หยุดสคริปต์
  - ครอบการเรียกด้วย `$ErrorActionPreference = 'Continue'` ชั่วคราว แล้วตัดสินจาก `$LASTEXITCODE`
- **PowerShell 5.1 ไม่มี `&&` / `||` / `??` / `?:`** → ใช้ `A; if ($?) { B }` และ `if/else`
- **`.bat` ต้องเป็น CRLF** → ใน repo ใส่ `.gitattributes`: `*.bat text eol=crlf` (และ `*.cmd`, `*.ps1`)
  - .bat ที่เป็น LF ทำงานเพี้ยน เช่น หา label ของ `goto`/`call` ไม่เจอ

## ไฟล์ข้อความ
- ไฟล์ที่ git / node / python ต้องอ่าน → **UTF-8 ไม่มี BOM**
  - PowerShell 5.1: `Set-Content` ใช้ ANSI, `Out-File` ใช้ UTF-16 → เขียนด้วย `[IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding $false))`
  - อ่าน JSON ที่อาจมี BOM: ตัด `﻿` ตัวแรกออกก่อน parse
- เครื่องมือบางตัว **ต้องมี BOM** ถึงอ่านภาษาไทยถูก (เช่น สคริปต์ Inno Setup) → เช็กเอกสารของเครื่องมือนั้นทุกครั้ง
- path มีช่องว่าง/ภาษาไทย → ครอบด้วยเครื่องหมายคำพูดทุกครั้ง · ชื่อโปรเจกต์/โฟลเดอร์ใช้ภาษาอังกฤษ

## git ในสคริปต์และ hook
- เครื่องใหม่ยังไม่ตั้ง `user.name` / `user.email` → commit ล้ม
  - สคริปต์ที่ commit เองใส่ตัวสำรอง: `git -c user.name=<tool> -c user.email=<tool>@localhost.invalid commit …`
- สคริปต์/hook ห้ามค้างรอรหัสผ่าน → ตั้ง `GIT_TERMINAL_PROMPT=0` (และ `GCM_INTERACTIVE=never` สำหรับ Git Credential Manager)
  - ใช้ login ที่ git มีอยู่แล้ว ไม่เขียน token ลงไฟล์

## เซิร์ฟเวอร์ในเครื่อง (board, dev server)
- ฟังที่ `127.0.0.1` เท่านั้น — ไม่เปิดให้เครื่องอื่นในวง LAN เข้าถึง
- port ต่อโปรเจกต์ให้คงที่ (เช่น hash ของชื่อ → ช่วง 8800–8989) และข้าม port ที่ถูกใช้ → เปิดหลายโปรเจกต์พร้อมกันได้ไม่ชนกัน

## แอป Qt (PyQt6) บน Windows
- **อีโมจิในข้อความปุ่ม/ป้ายออกมาขาวดำ** (Qt 6.12, ทั้ง GDI และ DirectWrite) → Qt วาดสีเฉพาะข้อความที่ฟอนต์เป็น `Segoe UI Emoji` เอง ไม่ใช่ตอนตกไปใช้ฟอนต์สำรองกลางประโยค และปุ่มมีได้ฟอนต์เดียว → วาดอีโมจิด้วย `QPainter` + `QFont("Segoe UI Emoji")` ลง `QPixmap` (ตั้ง `devicePixelRatio`) แล้วใช้เป็นไอคอน · อยากให้ไอคอนอยู่หลังคำ: `button.setLayoutDirection(Qt.LayoutDirection.RightToLeft)`

## ตรวจว่าทำถูก
- สคริปต์ .ps1/.bat: ลองรันบนเครื่องที่ไม่ได้ตั้ง git identity และ path ที่มีช่องว่าง
- ไฟล์ที่เขียนออก: เปิดด้วยเครื่องมือปลายทางจริง (git diff, node, ตัวสร้าง installer) แล้วดูว่าภาษาไทยไม่เพี้ยน

ที่มา: hook ซิงก์ git, ตัวสร้างโปรเจกต์ และ TODO board ของคลังนี้ + แอปเดสก์ท็อปที่มีตัวติดตั้ง · 2026-11 ถึง 2026-12
