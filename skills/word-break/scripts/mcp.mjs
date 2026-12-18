#!/usr/bin/env node
// Word break ตัดคำ for Figma, MCP mode: through the Figma connector (use_figma), for when the Desktop Bridge is not open.
//   node mcp.mjs code '<Figma link>' [restore]   prints the id, the fileKey and the code for the first use_figma call
//   node mcp.mjs seg <id>                       prints the code for the next call, or the line to answer with
// Code run through the connector has no Intl and no network, so Claude carries code in and results back. Claude
// reads a big scope in parts, with the same code from a different place. To keep Claude from typing the
// layer text out again, seg reads every result of the run from Claude Code's own transcripts on disk, found
// by the id that code printed and put into them, and what became of every use_figma call of the run, so that
// a call that failed is made again once, and a line says what was not done after a second. Instead of an id,
// seg also takes a file that holds the results and errors (- for stdin).
// A line to answer with is printed as it is, the whole output: the model replies with it unchanged.
import { readFileSync, readdirSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { selfTest } from './break-rules.mjs';
import { collectCode, restoreCode, gather, segText, target, rules } from './engine.mjs';

// The break rules: this skill's own and Node's dictionary. A layer marked right under others is read again.
const V = rules(...['break-rules.mjs', 'engine.mjs'].map(f => readFileSync(new URL(`./${f}`, import.meta.url), 'utf8')), `node ${process.versions.icu} ${process.versions.unicode}`);

const [cmd, ...rest] = process.argv.slice(2);
const answer = line => console.log(line);
const call = (fileKey, description, code, id) => console.log(`${id ? `id: ${id}\n` : ''}fileKey: ${fileKey}\ndescription: ${description}\ncode:\n${code}`);

function tail(file, bytes) {
  const fd = openSync(file, 'r'), size = statSync(file).size, buf = Buffer.alloc(Math.min(size, bytes));
  readSync(fd, buf, 0, buf.length, size - buf.length);
  closeSync(fd);
  return buf;
}

// The ends of the transcripts that hold run n, the oldest of them first. Claude Code keeps them under
// CLAUDE_CONFIG_DIR when that is set. Looked for in the newest 40, not only the newest few: other sessions
// and subagents can write theirs between this run's last line and seg.
function transcripts(n) {
  const env = process.env, root = env.WORD_BREAK_TRANSCRIPTS || join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects'), files = [];
  // Subagents keep their transcripts a few folders down from the session's own.
  const walk = (dir, depth) => {
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      if (d.isDirectory()) { if (depth < 5) walk(join(dir, d.name), depth + 1); } else if (d.name.endsWith('.jsonl')) files.push(join(dir, d.name));
    }
  };
  walk(root, 0);
  return files.map(f => [statSync(f).mtimeMs, f]).sort((a, b) => b[0] - a[0]).slice(0, 40).map(([, f]) => tail(f, 2 ** 21))
    .filter(b => b.includes(n)).reverse().map(b => b.toString('utf8')).join('\n');
}

function main() {
  try { selfTest(); } catch (e) {
    return answer(`Node ในเครื่องนี้ตัดคำไม่ผ่านชุดทดสอบของ skill เลยยังไม่ได้แก้ไฟล์ · ${String(e.message).split('\n')[0]}`);
  }
  if (cmd === 'code') {
    const restore = rest.includes('restore'), links = rest.filter(a => a !== 'restore');
    const at = links.map(target);
    if (!at.length || at.includes(null)) return answer('ต้องใช้ลิงก์ของ Section หรือ frame ในไฟล์ Figma Design · คลิกขวาที่ Section แล้วเลือก Copy link to selection');
    if (at.some(t => t.fk !== at[0].fk)) return answer('ลิงก์ต้องมาจากไฟล์เดียวกัน');
    const ids = at.map(t => t.id), n = `wb${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    if (restore) return call(at[0].fk, 'Word break takes the break characters out of the text layers', restoreCode(ids, n), n);
    return call(at[0].fk, 'Word break reads the text layers', collectCode(at[0].fk, ids, n, V), n);
  }
  if (cmd === 'seg') {
    const ID = /^wb[a-z0-9]+$/, byId = ID.test(rest[0]);
    let text = '';
    try { text = byId ? transcripts(rest[0]) : readFileSync(rest[0] === '-' ? 0 : rest[0], 'utf8'); } catch {}
    let next = segText(text, byId ? rest[0] : '', false, V);
    // Results sent in by hand can miss part of the run (a model sending only the last one). When this
    // machine's transcripts hold at least as many results of the same run, seg goes by those instead, and by
    // what became of each call there.
    const sent = byId ? [] : gather(text), run = sent.length && sent[sent.length - 1].n;
    if (ID.test(run)) try { const t = transcripts(run); if (gather(t, run).length >= sent.length) next = segText(t, run, false, V); } catch {}
    // No Claude Code transcript here (claude.ai, other agents): SKILL.md has the model send the results itself.
    if (next.pipe) return console.log('pipe: ไม่มีผลใน transcript ของเครื่องนี้ · ส่งผลและ error ของ use_figma ทุกครั้งในรอบนี้ ตั้งแต่ครั้งแรก ไม่ใช่แค่ครั้งล่าสุด มาทาง stdin บรรทัดละครั้ง');
    return next.line ? answer(next.line) : call(next.fk, next.description, next.code);
  }
  answer('ใช้: mcp.mjs code <ลิงก์ Figma> [restore] หรือ mcp.mjs seg <id>');
}
main();
