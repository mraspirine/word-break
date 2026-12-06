---
name: tudkum2
description: Break Thai, Burmese and Korean text in Figma at word boundaries with invisible break characters, for the selection, a whole flow (its Section) or the page, and take them out again. Use when the user says ตัดคำ, ตัดคำทั้ง flow, เอาตัดคำออก, tudkum, or wants Thai text in Figma to wrap at whole words.
---

# Tudkum ตัดคำ

Figma Desktop must have the Figma Desktop Bridge plugin open in the file.

1. Run once with Bash: `node .claude/skills/tudkum/scripts/tudkum.mjs <scope>`
   - `<scope>`: `sel` (what is selected, the default), `flow` (the Section around the selection) or `page`.
   - Add `restore` to take the break characters out. Pass no other words.
2. Reply with the one line the script prints, unchanged, as your whole answer. Make no other tool call of any kind: no Figma tool, no screenshot, no task list, no wrap-up. The script already checked.
