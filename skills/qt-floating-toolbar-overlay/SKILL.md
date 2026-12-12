---
name: qt-floating-toolbar-overlay
description: สูตรทำแถบควบคุมลอย (overlay toolbar) บน Windows ด้วย PyQt6 — frameless, topmost/ไม่ topmost, ไม่แย่งโฟกัสเกม, ลากได้ทั้งแถบ, ชนขอบจอแล้วพลิกแนวนอน/ตั้ง, จุดจับอยู่ใต้เมาส์, ดูดขอบ, จำตำแหน่ง. ใช้เมื่อต้องทำวิดเจ็ตลอย/แถบเครื่องมือบนเดสก์ท็อปหรือทับเกม
metadata:
  category: ui-pyqt6
---

# แถบควบคุมลอย (PyQt6 บน Windows)

## หน้าต่าง
```python
flags = Qt.WindowType.FramelessWindowHint | Qt.WindowType.Tool
if topmost: flags |= Qt.WindowType.WindowStaysOnTopHint   # แถบคุมเกม = topmost
self.setWindowFlags(flags)                                 # วิดเจ็ต desktop = ไม่ topmost
self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground)
self.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating)
```
ใน `showEvent`: เติม `WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW` (คลิกปุ่มได้ ไม่แย่งโฟกัสเกม, ไม่โผล่ Alt-Tab)
และปลด owner `SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT=-8, 0)` → ไม่ย่อ/หายตามหน้าต่างหลัก.
**อย่าใช้** `WindowDoesNotAcceptFocus` (ปุ่มกดไม่ติดบางเครื่อง). วางตำแหน่งใน `showEvent` (รู้ขนาดจริง → ไม่กะพริบ).

## ขนาดเท่าเนื้อหา + พลิกแนว
- layout หลัก `setSizeConstraint(SetFixedSize)`; สร้างแถว `QHBoxLayout`/`QVBoxLayout` ใหม่ตอนพลิก.
- **หลัง rebuild ต้องคำนวณ layout ทันที** ไม่งั้นตำแหน่งปุ่มข้างในยังเป็นค่าเก่า:
```python
inner.show(); self.layout().activate(); self.adjustSize(); inner.layout().activate()
```
(บั๊กจริง: ไม่ทำแบบนี้ → พลิกแล้วจุดจับไปห่างเมาส์ 200–300px)

## ลาก (แยกคลิกกับลาก)
- `installEventFilter(self)` บนทุกลูก: press จำจุด, move เกิน 6px = เริ่มลาก, release ไม่ขยับ = ปล่อยให้ปุ่มทำงาน.
- ตอนพับ: คลิกตรงไหนก็กางออก (ไม่ต้องเล็งปุ่มจิ๋ว).
- เริ่มลาก: `button.setDown(False)`, `self.grabMouse()` (ลูกที่จับเมาส์จะถูกลบตอน rebuild) +
  **QTimer 10ms อ่าน `QCursor.pos()` + `GetAsyncKeyState`** (เคารพ SM_SWAPBUTTON) → ลากไม่ติด/ปล่อยไม่หลุด.
- ชนขอบ: ใช้ "ตำแหน่งที่อยากไป" ก่อนหนีบ `nx<=L / nx+w>=R / ny<=T / ny+h>=B`;
  แถบนอนสนใจซ้าย/ขวา, แถบตั้งสนใจบน/ล่าง → พลิกทันที แล้ว **ล็อกแนวจนกว่าจะออกจากขอบนั้น**
  (ไม่ล็อก = มุมจอพลิกไปมาทุก event = ลากติด).
- พลิกแล้วตั้ง offset = กึ่งกลางจุดจับ → จุดจับอยู่ใต้เมาส์. หนีบตำแหน่งให้อยู่ในจอเสมอ (ทะลุไม่ได้).
- ปล่อย: ชนขอบ → ชิดขอบ (margin 6); ใกล้ขอบ ≤28px → ชิดโดยไม่พลิก; อื่น ๆ → วางอิสระ.
- จำ `pos/orient/edge/folded` ลง config; เปิดใหม่หนีบเข้าจอที่ใกล้สุด (จอถูกถอด → ไม่หลุดจอ).

## เทสต์ที่ควรมี
ลากผ่าน mouse event จริง, พลิกตอนชนขอบ, จุดจับใต้เมาส์หลังพลิก (≤3px), มุมจอพลิก ≤1 ครั้ง,
ปล่อยกลางจอ = วางอิสระ, ทุก scaling (`QT_SCALE_FACTOR`).

ที่มา: แอปเดสก์ท็อป PyQt6 (แถบควบคุมลอยทับเกม) · 2026-11
