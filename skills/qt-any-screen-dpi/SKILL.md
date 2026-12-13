---
name: qt-any-screen-dpi
description: ทำแอป PyQt6 ให้ใช้ได้ทุกเครื่อง — ทุกความละเอียด, Windows scaling 125/150%, หลายจอ, จอถูกถอด. ห้ามปนพิกัด win32 กับพิกัด Qt, ขนาดหน้าต่าง/ไดอะล็อกตามจอผู้ใช้, วิธีทดสอบ scaling โดยไม่ต้องเปลี่ยนจอจริง. ใช้ทุกครั้งที่วางตำแหน่ง/ขนาดหน้าต่างหรือ overlay ใน Qt
metadata:
  category: ui-pyqt6
---

# PyQt6: ใช้ได้กับทุกจอ ไม่ใช่แค่เครื่องที่พัฒนา

## กฎ
1. **วิดเจ็ต Qt ใช้พิกัด Qt (logical) เท่านั้น**: `QScreen.availableGeometry()`, `QGuiApplication.screenAt()`,
   `QCursor.pos()`, `event.globalPosition()`.
   win32 (`GetMonitorInfo`, `GetWindowRect`) = พิกเซลจริง → ที่ scaling ≠ 100% ค่าไม่ตรงกัน
   (overlay วางผิดที่ / ชนขอบผิดที่). ใช้ win32 ได้เฉพาะกับหน้าต่าง "ของโปรแกรมอื่น" ทั้งชุด.
2. รวมไว้ในโมดูลเดียว (`screens.py`): `work_area_at(x,y)`, `work_area_of(widget)`, `clamp_into_screens(...)`
   — `screenAt` คืน None เมื่อจุดอยู่นอกจอ → เลือกจอที่ใกล้สุดเอง.
3. ขนาดเริ่มต้น = `min(ที่อยากได้, 92% ของ availableGeometry)` + เปิดกลางจอที่เมาส์อยู่;
   minimum size ห้ามเกินจอ. ไดอะล็อก: เด้งกลางหน้าต่างแม่ (ถ้าแม่ซ่อน = กลางจอ), ห่อด้วย QScrollArea.
4. ค่าที่จำไว้ (ตำแหน่ง overlay) → ตอนเปิดหนีบเข้าจอที่ใกล้สุดเสมอ.

```python
def screen_at(x, y):
    s = QGuiApplication.screenAt(QPoint(int(x), int(y)))
    if s: return s
    return min(QGuiApplication.screens(), key=lambda sc: _dist2(sc.geometry(), x, y))
def work_area_at(x, y):
    g = screen_at(x, y).availableGeometry()
    return g.x(), g.y(), g.x() + g.width(), g.y() + g.height()   # R/B แบบ exclusive
```

## ทดสอบโดยไม่ต้องเปลี่ยนจอจริง
```powershell
$env:QT_SCALE_FACTOR="1.5"; python harness/check_behavior.py; Remove-Item Env:QT_SCALE_FACTOR
```
รัน 1.0 / 1.25 / 1.5 ทุกครั้งที่แก้เรื่องตำแหน่ง. เทสต์ที่ใช้ "กลางจอ" ต้องคิดจากขนาดจอจริง
(จอ logical 1280px แถบยาว 700px วางกลางจอก็ชนขอบแล้ว).

## อื่น ๆ
- ฟอนต์ใช้ `pt` (สเกลเอง), ขนาด fixed ใน Qt เป็น logical อยู่แล้ว — ปัญหามักอยู่ที่การปนกับ win32.
- QWidget subclass ที่ใช้พื้นหลังจาก QSS ต้อง `setAttribute(WA_StyledBackground, True)`.
- **จับภาพ/ส่งออกรูปด้วย `QT_QPA_PLATFORM=offscreen` แล้วตัวอักษรกลายเป็นสี่เหลี่ยมทึบ:** platform offscreen ไม่โหลดฟอนต์ของระบบ → ภาพที่มีข้อความ (โลโก้ตัวอักษร, ปุ่ม, ตาราง) ให้รันด้วย platform ปกติของ Windows (ไม่ตั้งตัวแปรนี้ ใช้ `widget.render()`/`grab()` ได้โดยไม่ต้องโชว์หน้าต่าง) · offscreen ใช้ได้กับเทสต์ที่ไม่ได้ดูหน้าตาข้อความ

ที่มา: แอปเดสก์ท็อป PyQt6 (หน้าต่างหลัก + overlay บนหลายจอ) · 2026-11
