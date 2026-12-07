#!/usr/bin/env node
// Word break ตัดคำ for Figma, Bridge mode.
//   node word-break.mjs [sel|flow|page|'Figma link'] ['Section name'] [restore] [dry] [mcp] ['@part of a file name']
// Starts the figma-console server already installed on this Mac as a child process. The Figma Desktop
// Bridge plugin finds it within seconds, and layer text travels between Figma and this script only, so
// none of it reaches the model. Prints one line and exits 0.
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readdirSync, readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { selfTest } from './breaks.mjs';
import { wordBreak, parse, findCode, target } from './engine.mjs';

const WAIT = 25000;     // ms to wait for the first Bridge
const SETTLE = 12000;   // a Bridge that already serves another session looks for new servers every 10 s
const BASE = 9223;      // the Bridge tries ten ports from here
const sleep = ms => new Promise(r => setTimeout(r, ms));

let child = null, home = null;
function finish(line) {
  console.log(line);
  try { child.stdin.end(); child.kill('SIGTERM'); } catch {}
  try { rmSync(home, { recursive: true, force: true }); } catch {}
  setTimeout(() => process.exit(0), 300);
}

// The newest figma-console that npx has already downloaded. No network, no install.
function installedServer() {
  const root = join(homedir(), '.npm', '_npx');
  const found = (existsSync(root) ? readdirSync(root) : [])
    .map(d => join(root, d, 'node_modules', 'figma-console-mcp'))
    .filter(p => existsSync(join(p, 'dist', 'local.js')))
    .map(p => {
      try { return { p, v: JSON.parse(readFileSync(join(p, 'package.json'), 'utf8')).version.split('.').map(s => parseInt(s, 10) || 0) }; }
      catch { return null; }
    })
    .filter(Boolean)
    .sort((a, b) => b.v[0] - a.v[0] || b.v[1] - a.v[1] || b.v[2] - a.v[2]);
  return found.length ? join(found[0].p, 'dist', 'local.js') : null;
}

const listening = port => new Promise(ok => {
  const s = net.connect({ port, host: 'localhost' });
  s.once('connect', () => { s.destroy(); ok(true); });
  s.once('error', () => ok(false));
  setTimeout(() => { s.destroy(); ok(false); }, 300);
});

async function main() {
  try { selfTest(); } catch (e) {
    return finish(`Node ในเครื่องนี้ตัดคำไม่ตรงกับปลั๊กอิน เลยยังไม่ได้แก้ไฟล์ · ${String(e.message).split('\n')[0]}`);
  }
  const args = process.argv.slice(2), { name, file: hint, link, mcp, restore, dry } = parse(args);
  const to = link ? target(link) : null;
  if ((link || mcp) && !to) return finish('ต้องใช้ลิงก์ของ Section หรือ frame ในไฟล์ Figma Design · คลิกขวาที่ Section แล้วเลือก Copy link to selection');
  // MCP mode: hand Claude the code for the Figma connector, for a file the Bridge is not open in.
  const handoff = () => {
    if (dry) return finish('dry ใช้ได้เฉพาะตอนไฟล์เปิด Desktop Bridge อยู่ · ยังไม่ได้แก้ไฟล์');
    const out = execFileSync(process.execPath, [fileURLToPath(new URL('./mcp.mjs', import.meta.url)), 'code', link].concat(restore ? ['restore'] : []), { encoding: 'utf8' }).trim();
    finish(out.startsWith('ตอบ: ') ? out.slice(5) : `MCP mode\n${out}`);
  };
  if (mcp) return handoff();
  const file = installedServer();
  if (!file) return to ? handoff() : finish('ไม่เจอ figma-console ในเครื่องนี้ · เปิด Claude ที่ต่อ MCP figma-console ไว้สักครั้ง แล้วสั่งใหม่');
  const used = (await Promise.all(Array.from({ length: 10 }, (_, i) => listening(BASE + i)))).filter(Boolean).length;
  if (used >= 10) return finish('พอร์ตของ Desktop Bridge เต็มครบ 10 ช่องแล้ว · ปิด Claude session ที่ไม่ได้ใช้ แล้วสั่งใหม่');

  // The server rewrites ~/.figma-console-mcp/plugin when it starts. A throwaway home keeps the real one as it is.
  home = mkdtempSync(join(tmpdir(), 'word-break-'));
  child = spawn(process.execPath, [file], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, HOME: home } });
  let buf = '', seq = 0, dead = '';
  const waiting = new Map();
  // Once the server is gone every request, waiting or new, fails at once instead of waiting for an answer.
  const drop = why => { dead = dead || why; for (const f of waiting.values()) f({ error: { message: dead } }); waiting.clear(); };
  child.on('error', e => drop(`เปิด figma-console ไม่ได้: ${e.message}`));
  child.on('exit', () => drop('figma-console หยุดทำงานกลางทาง'));
  child.stdin.on('error', () => {});
  child.stdout.setEncoding('utf8');   // a Thai character can arrive split across two chunks
  child.stdout.on('data', d => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      const text = buf.slice(0, i);
      buf = buf.slice(i + 1);
      try { const m = JSON.parse(text), f = waiting.get(m.id); if (f) { waiting.delete(m.id); f(m); } } catch {}
    }
  });
  const send = m => child.stdin.write(JSON.stringify(m) + '\n');
  const rpc = (method, params) => new Promise((ok, no) => {
    if (dead) return no(new Error(dead));
    const id = ++seq;
    waiting.set(id, m => (m.error ? no(new Error(m.error.message)) : ok(m.result)));
    send({ jsonrpc: '2.0', id, method, params });
  });
  const tool = async (name, args = {}) => {
    const text = (await rpc('tools/call', { name, arguments: args })).content[0].text;
    try { return JSON.parse(text); } catch { throw new Error(text.slice(0, 200)); }
  };

  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'word-break-skill', version: '1' } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });

  const exec = async (code, timeout, fileKey) => {
    const r = await tool('figma_execute', { code, timeout, fileKey });
    if (!r.success) throw new Error(r.error || r.message || 'figma_execute');
    return r.result;
  };

  // Which file. Files with the Bridge open connect at different moments, so nothing is chosen before one
  // full round (SETTLE), and a Section asked for by name is looked for until WAIT in case its file is late.
  // Never guessed from what is selected: a stale selection in another file would get written to.
  // A link names its file exactly, so that file is used the moment it connects, and MCP mode takes over
  // when it has not connected after one full round.
  const names = list => list.map(f => f.fileName).join(' | ');
  const up = Date.now(), has = new Map();
  let files = [], pick = [];
  for (;;) {
    files = (await tool('figma_list_open_files')).files || [];
    pick = to ? files.filter(f => f.fileKey === to.fk) : hint ? files.filter(f => String(f.fileName).toLowerCase().includes(hint)) : files;
    if (name && !to) {
      for (const f of pick) {
        if (!has.has(f.fileKey)) has.set(f.fileKey, await exec(findCode(name), 20000, f.fileKey).then(r => r.err !== 'noname', () => false));
      }
      pick = pick.filter(f => has.get(f.fileKey));
    }
    const waited = Date.now() - up;
    if ((pick.length && waited >= (to ? 0 : SETTLE)) || waited >= (to ? SETTLE : WAIT)) break;
    await sleep(300);
  }
  if (to && !pick.length) return handoff();
  if (!files.length) return finish('ยังไม่เจอ Figma Desktop Bridge · ในไฟล์ที่จะตัดคำ เปิด Plugins → Development → Figma Desktop Bridge แล้วสั่งใหม่ หรือส่งลิงก์ของ Section มาใช้โหมด MCP แทน');
  if (!pick.length && name) return finish(`ไม่เจอ Section ชื่อ "${name}" ในหน้าที่เปิดอยู่ · ไฟล์ที่เปิด Desktop Bridge มี ${files.length} ไฟล์ (${names(files)})`);
  if (!pick.length) return finish(`ไม่มีไฟล์ชื่อ "${hint}" ที่เปิด Desktop Bridge อยู่ · ที่เปิดอยู่: ${names(files)}`);
  if (pick.length > 1) {
    return finish(`เปิด Desktop Bridge อยู่ ${pick.length} ไฟล์ (${names(pick)}) · จะตัดคำไฟล์ไหน บอกชื่อมาได้เลย · ยังไม่ได้แก้ไฟล์`);
  }
  const run = (code, timeout) => exec(code, timeout, pick[0].fileKey);
  finish(await wordBreak(args, run, Date.now, to ? [to.id] : null));
}

setTimeout(() => finish('ตัดคำไม่สำเร็จ: ใช้เวลานานเกินไป · สั่ง dry เพื่อดูว่าเหลือเท่าไร'), 112000);
main().catch(e => finish(`ตัดคำไม่สำเร็จ: ${e && e.message ? e.message : e}`));
