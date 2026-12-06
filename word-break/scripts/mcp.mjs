#!/usr/bin/env node
// Word break ตัดคำ for Figma, MCP mode: through the Figma connector (use_figma), for when the Desktop Bridge is not open.
//   node mcp.mjs code '<Figma link>' [restore]   prints the fileKey and the code for the first use_figma call
//   node mcp.mjs seg <id>                       prints the code for the second call, or the line to answer with
// The connector's sandbox has no Intl and no network, so Claude carries code in and the result back. To keep
// Claude from typing the layer text out again, seg reads the first result from Claude Code's own transcript
// on disk, found by the id that code printed and put into it. Instead of an id, seg also takes a file that
// holds the result (- for stdin).
import { readFileSync, readdirSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { selfTest } from './breaks.mjs';
import { collectCode, restoreCode, packed, target } from './engine.mjs';

const [cmd, ...rest] = process.argv.slice(2);
const answer = line => console.log(`ตอบ: ${line}`);
const call = (fileKey, description, code, id) => console.log(`${id ? `id: ${id}\n` : ''}fileKey: ${fileKey}\ndescription: ${description}\ncode:\n${code}`);

// A result sits inside a few layers of JSON, some of them JSON inside a string.
function dig(v, want) {
  if (typeof v === 'string') { try { return dig(JSON.parse(v), want); } catch { return null; } }
  if (!v || typeof v !== 'object') return null;
  if (v.wb === 1 && Array.isArray(v.u) && (!want || v.n === want)) return v;
  for (const k of Object.keys(v)) { const hit = dig(v[k], want); if (hit) return hit; }
  return null;
}

function tail(file, bytes) {
  const fd = openSync(file, 'r'), size = statSync(file).size, buf = Buffer.alloc(Math.min(size, bytes));
  readSync(fd, buf, 0, buf.length, size - buf.length);
  closeSync(fd);
  return buf.toString('utf8');
}

// The newest transcripts, newest lines first, until one holds the result with this id.
function fromTranscript(n) {
  const root = process.env.WORD_BREAK_TRANSCRIPTS || join(homedir(), '.claude', 'projects'), files = [];
  // Subagents keep their transcripts a few folders down from the session's own.
  const walk = (dir, depth) => {
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      if (d.isDirectory()) { if (depth < 5) walk(join(dir, d.name), depth + 1); } else if (d.name.endsWith('.jsonl')) files.push(join(dir, d.name));
    }
  };
  walk(root, 0);
  const newest = files.map(f => [statSync(f).mtimeMs, f]).sort((a, b) => b[0] - a[0]).slice(0, 5);
  for (const [, f] of newest) {
    for (const line of tail(f, 2 ** 21).split('\n').reverse()) {
      const hit = line.includes(n) && dig(line, n);
      if (hit) return hit;
    }
  }
  return null;
}

function main() {
  try { selfTest(); } catch (e) {
    return answer(`Node ในเครื่องนี้ตัดคำไม่ตรงกับปลั๊กอิน เลยไม่ได้เขียนอะไร · ${String(e.message).split('\n')[0]}`);
  }
  if (cmd === 'code') {
    const restore = rest.includes('restore'), links = rest.filter(a => a !== 'restore');
    const at = links.map(target);
    if (!at.length || at.includes(null)) return answer('ต้องใช้ลิงก์ไฟล์ Figma Design ที่มี node-id · ใน Figma คลิกขวาที่ Section แล้วเลือก Copy link to selection');
    if (at.some(t => t.fk !== at[0].fk)) return answer('ลิงก์ต้องมาจากไฟล์เดียวกัน');
    const ids = at.map(t => t.id);
    if (restore) return call(at[0].fk, 'Word break takes the break characters out of the text layers', restoreCode(ids));
    const n = `wb${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    return call(at[0].fk, 'Word break reads the text layers', collectCode(at[0].fk, ids, n), n);
  }
  if (cmd === 'seg') {
    let saved = null;
    try {
      saved = /^wb[a-z0-9]+$/.test(rest[0]) ? fromTranscript(rest[0]) : dig(readFileSync(rest[0] === '-' ? 0 : rest[0], 'utf8'));
    } catch {}
    if (!saved) return answer('หาผลที่ Figma ส่งกลับมาไม่เจอ · ไม่ได้เขียนอะไร สั่งใหม่อีกครั้ง');
    const next = packed(saved);
    return next.line ? answer(next.line) : call(saved.fk, 'Word break writes break characters into the text layers', next.code);
  }
  answer('ใช้: mcp.mjs code <ลิงก์ Figma> [restore] หรือ mcp.mjs seg <id>');
}
main();
