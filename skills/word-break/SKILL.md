---
name: word-break
description: Break Thai, Burmese and Korean text in Figma at word boundaries with invisible break characters, for the selection, a whole flow (its Section), the page or a Figma link, and take them out again. Use when the user says ตัดคำ, ตัดคำทั้ง flow, เอาตัดคำออก, word break, or wants Thai text in Figma to wrap at whole words.
---

# Word break ตัดคำ

`D` is the `scripts` folder in this skill's base directory. The script picks the mode: Bridge mode when the file has the Figma Desktop Bridge plugin open, MCP mode otherwise.

1. Run once with Bash: `sh D/word-break.sh <what>`
   - `<what>`: `sel` (what is selected, the default), `flow` (the Section around the selection), `flow '<Section name>'` (that Section on this page, nothing selected; write a `'` inside the name as `'\''`), `page`, or the Figma link the user gave, in single quotes.
   - Add `restore` to take the break characters out. Add `mcp` when the user asks for MCP mode.
   - Add `'@<part of the file name>'` only after the printed line asked which file and the user answered. Pass nothing else.
2. If it printed one line, reply with that line unchanged as your whole answer, and stop.
3. If it printed `MCP mode` followed by an `id`, a `fileKey`, a `description` and `code`:
   1. Call `use_figma` with that `fileKey`, `description` and `code`. Copy the code character for character.
   2. If the result has `err`, say what it says and stop. After `restore`, go to step 4. Otherwise Bash: `sh D/word-break.sh seg <id>`. If it prints a line starting with `ตอบ:`, reply with the rest of that line and stop.
   3. Call `use_figma` again the same way with what it printed.
   4. Reply in one line from the numbers in the last result: `ตัดคำแล้ว <done> ข้อความ · ถูกอยู่แล้ว <same> · ข้าม <font + changed + failed + all of skip>`, or for restore `เอาตัวตัดคำออกแล้ว <done> ข้อความ · ข้าม <other> (ไม่ได้ตัดด้วย skill นี้)`, adding `· ยังไม่ครบ สั่งซ้ำเพื่อทำต่อ` when it has `more: true`. If it has `err`, say what it says instead.

Make no other tool call of any kind, except loading `use_figma` for step 3 if it is deferred: no other Figma tool, do not load figma-use, no screenshot, no task list, no wrap-up. The scripts already checked.
