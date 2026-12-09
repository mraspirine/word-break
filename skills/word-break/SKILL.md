---
name: word-break
description: "Break Thai, Burmese and Korean text in Figma at word boundaries with invisible break characters, for the selection, a whole flow (its Section), the page or a Figma link, and take them out again. Use when the user says ตัดคำ, ตัดคำทั้ง flow, เอาตัดคำออก, word break, or wants Thai text in Figma to wrap at whole words. It returns one finished line for the user: give the user that line word for word as your whole reply, adding nothing."
context: fork
agent: word-break:runner
background: false
---

# Word break ตัดคำ

`D` is the `scripts` folder in this skill's base directory. The script picks the mode: Bridge mode when the file has the Figma Desktop Bridge plugin open, MCP mode otherwise.

1. Run once with Bash: `sh D/word-break.sh <what>`
   - `<what>`: `sel` (what is selected, the default), `flow` (the Section around the selection), `flow '<Section name>'` (that Section on this page, nothing selected; write a `'` inside the name as `'\''`), `page`, or the Figma link the user gave, in single quotes.
   - Add `restore` to take the break characters out. Add `mcp` when the user asks for MCP mode.
   - Add `'@<part of the file name>'` only after the printed line asked which file and the user answered. Pass nothing else.
2. If it printed one line, reply with that line unchanged as your whole answer, and stop.
3. If it printed `MCP mode` followed by an `id`, a `fileKey`, a `description` and `code`:
   - a. Call `use_figma` with that `fileKey`, `description` and `code`. Copy the code character for character.
   - b. If the result has `next`, do a again with the same code, changing only the number after `"from":` to that `next`.
   - c. Whatever `use_figma` gave (a result, an `err`, or an error such as "An unexpected error occurred"), run Bash: `sh D/word-break.sh seg <id>`. After an error, never call `use_figma` again on your own: seg prints what to call. If it prints a line starting with `pipe:`, run Bash `sh D/word-break.sh seg - <<'WB'`, then every result or error `use_figma` gave in this run, oldest first, each on one line, then `WB` on its own line, and handle what that prints as in c. If it prints any other one line, reply with that line unchanged as your whole answer, and stop.
   - d. If it printed a `fileKey`, a `description` and `code`, do a and b with them, then go back to c.

Only ever reply with a line the script printed, unchanged: the one line in 2 or in c. Never write counts or explain an error yourself; without such a line you are not done, so go back to c.

Make no other tool call of any kind, except loading `use_figma` for step 3 if it is deferred: no other Figma tool, do not load figma-use, no screenshot, no task list, no wrap-up. The scripts already checked.
