# Word break ตัดคำ

skill ของ Claude Code ไว้ตัดคำใน Figma ข้อความไทยจะขึ้นบรรทัดใหม่แบบไม่ขาดกลางคำ สั่งในแชตทีเดียวได้ทั้ง flow
ใช้กฎเดียวกับปลั๊กอิน Tudkum ตัดคำ คือแทรกตัวอักษรที่มองไม่เห็นไว้ตรงจุดที่ขึ้นบรรทัดได้ ส่วนข้อความที่เห็น ตัวหนา สี
และลิงก์ยังเหมือนเดิม ใช้ได้กับไทย พม่า และเกาหลี

A Claude Code skill that makes Thai, Burmese and Korean text in Figma wrap at word boundaries, for a whole flow
in one command. It inserts invisible break characters with the same rules as the Tudkum plugin.

## ใช้ยังไง

| `/word-break` ตามด้วย | ตัดตรงไหน |
|---|---|
| ไม่ต้องใส่อะไร | สิ่งที่เลือกอยู่ใน Figma |
| `flow` | ทั้ง Section ที่ครอบสิ่งที่เลือกอยู่ |
| ชื่อ Section เช่น `Login` | Section นั้นในหน้าที่เปิดอยู่ |
| `page` | ทั้งหน้า |
| ลิงก์ Figma | Section หรือ frame ที่ลิงก์ชี้ |

ต่อท้ายด้วย `restore` ถ้าจะเอาตัวตัดคำออก หรือ `dry` ถ้าแค่อยากนับดูก่อนว่าจะตัดกี่ข้อความ ยังไม่แก้ไฟล์

จะพิมพ์เป็นประโยคธรรมดาก็ได้ เช่น "ตัดคำ Login ให้หน่อย"

Claude จะตอบกลับบรรทัดเดียวแบบนี้ `ตัดคำแล้ว 279 ข้อความ · ถูกอยู่แล้ว 21 · Login · ชื่อไฟล์`

## ต้องมีอะไรบ้าง

- Claude Code บน Mac (แอป Claude แท็บ Code) กับ Figma Desktop
- โหมด Bridge เป็นตัวหลัก ต้องมี Node 20 ขึ้นไป กับ MCP figma-console ที่เคยใช้ใน Claude มาแล้วอย่างน้อยครั้งหนึ่ง
  แล้วเปิดปลั๊กอิน Figma Desktop Bridge ไว้ในไฟล์ที่จะตัดคำ สคริปต์อ่านและแก้ Figma เอง ข้อความในงานไม่ผ่าน AI
- โหมด MCP เป็นตัวสำรอง ใช้ตอนส่งลิงก์มาแต่ไฟล์นั้นไม่ได้เปิด Desktop Bridge ต้องต่อ Figma connector ใน Claude
  และล็อกอินด้วยบัญชีที่แก้ไฟล์นั้นได้

skill เลือกโหมดให้เอง

ไม่มี Node ก็ใช้ได้ แต่ต้องสั่งด้วยลิงก์ Figma (โหมด MCP) และเครื่องต้องเป็น macOS 13 ขึ้นไป
skill จะใช้ตัวตัดคำที่มากับ macOS แทน ไม่ต้องลงอะไรเพิ่ม

## ติดตั้ง

เลือกแบบเดียวพอ

**แบบ plugin** พิมพ์ใน Claude Code

```text
/plugin marketplace add mraspirine/word-break
/plugin install word-break@word-break
```

ลงแบบนี้ คำสั่งอาจเป็น `/word-break:word-break` แทน

**แบบ copy โฟลเดอร์** วาง `skills/word-break` ไว้ที่ `~/.claude/skills/word-break` แล้วเปิด session ใหม่
คำสั่งจะเป็น `/word-break`

## Token และค่าใช้จ่าย

วัดจริงตอนสั่งตัดคำ flow 12 จอ 300 text layer หนึ่งรอบ คิดเงินที่ 33 บาทต่อดอลลาร์

| วิธี | API call | output token | เวลา | Haiku 5.5 | Sonnet 5.5 |
|---|---|---|---|---|---|
| skill โหมด Bridge | 3 | 300–500 | 22–25 วินาที | 0.24 บาท | 4 บาท |
| skill โหมด MCP | 6–8 | 6,100–7,200 | 43–44 วินาที | 0.56 บาท | 8 บาท |
| ให้ AI ตัดเองผ่าน Figma MCP | 6–7 | 5,700–15,700 | 51–73 วินาที | 2.9 บาท | 10 บาท |
| ให้ AI ตัดเองผ่าน Desktop Bridge | 9–15 | 14,300–23,900 | 3.5–8.5 นาที | 4.2 บาท | 16 บาท |

skill ตัดได้ตรงกับปลั๊กอินทุก layer ส่วนให้ AI ตัดเอง ตรงได้ 51–279 จาก 279 layer แล้วแต่รอบ
ถ้าส่งลิงก์มาและไฟล์นั้นเปิด Bridge อยู่ จะไม่ต้องรอ Bridge ของไฟล์อื่น สคริปต์ใช้แค่ราว 2 วินาที
ดูรายละเอียดทั้งหมดได้ที่ [docs/word-break-skill-plan.md](docs/word-break-skill-plan.md)

## ยังทำไม่ได้

- ลาวกับเขมร จะข้ามไปแล้วบอกจำนวนไว้ในผล ให้ใช้ปลั๊กอินแทน
- ญี่ปุ่นกับจีน ยังไม่เปิดให้ใช้
- คำที่ล็อกไว้ในปลั๊กอิน skill ไม่รู้จัก
- ไม่ตัดเองตอนพิมพ์ แก้ข้อความแล้วต้องสั่งใหม่
- `restore` ไม่แตะ layer ที่ตัดด้วยปลั๊กอิน ต้องใช้ Remove all break characters from the page ในปลั๊กอินแทน
  เลยอย่าใช้ skill กับปลั๊กอินสลับกันบน layer เดียวกัน

## ก่อนส่งงานให้ dev

ตัวตัดคำจะติดไปด้วยตอน copy ข้อความออกจาก Figma ถ้าหลุดเข้าไปในแอป จะค้นหาคำไม่เจอ เทียบ string ไม่ตรง
และนับความยาวเกินจริง สั่ง `restore` ก่อนส่ง หรือบอก dev ให้ลบออกด้วย `/[​⁠]/g` ตอนรับข้อความ

## พัฒนาต่อ

- `npm test` ลอง skill กับ Figma จำลอง ไม่แตะไฟล์จริง บน Mac จะลองแบบไม่ใช้ Node ด้วย
- `npm install` ไม่ต้องก็ได้ ถ้าลงไว้จะมี esbuild และโค้ดที่ AI ต้อง copy ในโหมด MCP จะสั้นลงราวหนึ่งในสี่
- `skills/word-break/scripts/breaks.mjs` คือกฎตัดคำที่ copy มาจากปลั๊กอิน (`src/breaks.js` ใน repo `tudkum`)
  อัปเดตด้วย `npm run sync-skill` ฝั่งปลั๊กอิน

## License

MIT
