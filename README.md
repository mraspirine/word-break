# Word break ตัดคำ

skill ของ Claude Code ที่ทำให้ข้อความภาษาไทยใน Figma ขึ้นบรรทัดตรงรอยต่อคำ สั่งจากแชตได้ทั้ง flow ในคำสั่งเดียว
ทำงานแบบเดียวกับปลั๊กอิน Tudkum ตัดคำ คือใส่ตัวอักษรที่มองไม่เห็นตรงจุดที่ขึ้นบรรทัดได้ ตัวอักษรที่มองเห็น ตัวหนา สี
และลิงก์ไม่เปลี่ยน รองรับไทย พม่า และเกาหลี

A Claude Code skill that makes Thai, Burmese and Korean text in Figma wrap at word boundaries, for a whole flow
in one command. It inserts invisible break characters with the same rules as the Tudkum plugin.

## ใช้ยังไง

| พิมพ์ในแชต | ตัดตรงไหน |
|---|---|
| `/word-break` | สิ่งที่เลือกอยู่ใน Figma |
| `/word-break flow` | Section ที่ครอบสิ่งที่เลือกอยู่ |
| `/word-break flow 'ชื่อ Section'` | Section ชื่อนั้นในหน้าที่เปิดอยู่ ไม่ต้องเลือกอะไร |
| `/word-break page` | ทั้งหน้า |
| `/word-break` ตามด้วยลิงก์ Figma | Section หรือ frame ที่ลิงก์ชี้ |
| เติม `restore` | เอาตัวตัดคำออก ข้อความกลับเป็นเหมือนก่อนตัด |
| เติม `dry` | บอกว่าจะตัดกี่ข้อความ โดยยังไม่เขียนอะไร |

พิมพ์เป็นประโยคธรรมดาก็ได้ เช่น "ตัดคำ flow Login ให้หน่อย" ผลตอบกลับเป็นบรรทัดเดียว เช่น
`ตัดคำแล้ว 279 ข้อความ · ถูกอยู่แล้ว 21 · Login · ชื่อไฟล์`

## ต้องมีอะไร

- Claude Code บน Mac (แอป Claude แท็บ Code) และ Figma Desktop
- Node 20 ขึ้นไป ไม่บังคับ ถ้าไม่มี ใช้ได้เฉพาะสั่งด้วยลิงก์ Figma (โหมด MCP) บน macOS 13 ขึ้นไป
  skill ใช้ตัวแบ่งคำที่ติดมากับ macOS ไม่ต้องติดตั้งอะไร ส่วน `sel` `flow` `page` และโหมด Bridge ต้องมี Node
- **โหมด Bridge (ตัวหลัก):** MCP ชื่อ figma-console ที่เคยใช้ใน Claude อย่างน้อยหนึ่งครั้ง และเปิดปลั๊กอิน
  Figma Desktop Bridge ในไฟล์ที่จะตัดคำ สคริปต์อ่านและเขียน Figma เอง ข้อความในดีไซน์ไม่ผ่าน AI
- **โหมด MCP (สำรอง):** Figma connector ใน Claude ล็อกอินด้วยบัญชีที่แก้ไฟล์นั้นได้ ใช้เมื่อสั่งด้วยลิงก์
  แต่ไฟล์ไม่ได้เปิด Desktop Bridge

skill เลือกโหมดเอง

## ติดตั้ง

เลือกทางใดทางหนึ่ง

**แบบ plugin** พิมพ์ใน Claude Code

```text
/plugin marketplace add mraspirine/word-break
/plugin install word-break@word-break
```

ติดตั้งแบบนี้ คำสั่งอาจขึ้นเป็น `/word-break:word-break`

**แบบ copy โฟลเดอร์** วาง `skills/word-break` ไว้ที่ `~/.claude/skills/word-break` แล้วเปิด session ใหม่
คำสั่งจะเป็น `/word-break`

## Token และค่าใช้จ่าย

วัดจริงบน flow 12 จอ 300 text layer รอบละหนึ่งครั้ง คิดที่ 33 บาทต่อดอลลาร์

| วิธี | API call | output token | เวลา | Haiku 5.5 | Sonnet 5.5 |
|---|---|---|---|---|---|
| skill โหมด Bridge | 3 | 300–500 | 22–25 วินาที | 0.24 บาท | 4 บาท |
| skill โหมด MCP | 6–8 | 6,100–7,200 | 43–44 วินาที | 0.56 บาท | 8 บาท |
| ให้ AI ตัดเองผ่าน Figma MCP | 6–7 | 5,700–15,700 | 51–73 วินาที | 2.9 บาท | 10 บาท |
| ให้ AI ตัดเองผ่าน Desktop Bridge | 9–15 | 14,300–23,900 | 3.5–8.5 นาที | 4.2 บาท | 16 บาท |

skill ตัดตรงกับปลั๊กอินทุก layer ส่วนให้ AI ตัดเองตรงได้ 51–279 จาก 279 layer แล้วแต่รอบ
ถ้าสั่งด้วยลิงก์ในโหมด Bridge ไม่ต้องรอ Bridge ของทุกไฟล์ ทั้งรอบใช้ราว 2 วินาที
รายละเอียดทั้งหมดอยู่ใน [docs/word-break-skill-plan.md](docs/word-break-skill-plan.md)

## ยังทำไม่ได้

- ลาวและเขมร ข้ามและนับในผล ให้ใช้ปลั๊กอินแทน
- ไม่มี Node: พจนานุกรมของ Apple เก็บบางคำไทยไว้ติดกัน เช่น ของคุณ ลิสต์ พื้นหลัง ที่ Chrome และ Node แยก
  ผลคือตัดน้อยกว่าหนึ่งจุด ไม่เคยตัดผิดจุด และขั้นหาผลจาก Figma ช้ากว่า ราว 0.7–2 วินาที เทียบกับ 0.1–0.3 วินาที
- ญี่ปุ่นและจีน ยังไม่เปิดใช้
- คำที่ล็อกไว้ในปลั๊กอิน skill ไม่รู้จัก
- ไม่ตัดอัตโนมัติตอนพิมพ์ แก้ข้อความแล้วต้องสั่งใหม่
- `restore` ไม่แตะ layer ที่ปลั๊กอินตัด ให้ใช้ Remove all break characters from the page ในปลั๊กอิน
  หนึ่ง layer จึงควรใช้เครื่องมือเดียว

## ก่อนส่งงานให้ dev

ตัวตัดคำติดไปกับข้อความที่ copy ออกจาก Figma ถ้าหลุดเข้าแอป ค้นหาคำจะไม่เจอ เทียบ string ไม่ตรง และนับความยาว
เกินจริง สั่ง `restore` ก่อนส่ง หรือให้ dev ลบตอนรับข้อความด้วย `/[​⁠]/g`

## พัฒนาต่อ

- `npm test` รัน skill กับ Figma จำลอง ไม่แตะไฟล์จริง บน Mac จะรันทางที่ไม่ใช้ Node ด้วย
- `npm install` ไม่บังคับ ถ้ามี esbuild โค้ดที่โหมด MCP ให้ AI คัดลอกจะสั้นลงราวหนึ่งในสี่
- `skills/word-break/scripts/breaks.mjs` เป็นสำเนากฎตัดคำของปลั๊กอิน (`src/breaks.js` ใน repo `tudkum`)
  อัปเดตจากฝั่งปลั๊กอินด้วย `npm run sync-skill`

## License

MIT
