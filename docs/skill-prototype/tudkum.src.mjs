// Tudkum skill engine (prototype). One run: read the text layers in scope from Figma, find the break
// points here (Node has Intl.Segmenter, Figma's plugin sandbox does not), write the break characters back.
// It talks to the figma-console server's local HTTP endpoint (FIGMA_MCP_HTTP_PORT), so no layer text and
// no JavaScript ever passes through the model. Prints one short Thai line and always exits 0.
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { breakPoints, apply, strip, ZWSP } from '~/Figma plug-in/src/breaks.js';

const ENDPOINT = process.env.TUDKUM_MCP || 'http://127.0.0.1:9300/mcp';
const CHUNK = 200;            // layers written per figma_execute call
const DEADLINE = 100000;      // stop cleanly before the Bash tool's 120 s limit; a second run carries on
const WORDS = ['sel', 'flow', 'page', 'restore'];

// Runs inside the Desktop Bridge plugin's main thread (sent as text with toString). ES2017 only, no Intl,
// no outer variables, no invisible characters or escapes in the source.
async function sandbox(figma, job) {
  var Z = String.fromCharCode(8203), W = String.fromCharCode(8288), NS = 'tudkum';
  var ALL = new RegExp('[' + Z + W + ']', 'g'), HAS = new RegExp('[' + Z + W + ']');
  var rng = function (a, b) { return String.fromCharCode(a) + '-' + String.fromCharCode(b); };
  // Thai and Lao, Burmese, Khmer (two blocks), Hangul (three blocks): what the plugin breaks by default.
  var SCRIPT = new RegExp('[' + rng(0x0E00, 0x0EFF) + rng(0x1000, 0x109F) + rng(0x1780, 0x17FF) + rng(0x19E0, 0x19FF) +
    rng(0xAC00, 0xD7AF) + rng(0x1100, 0x11FF) + rng(0x3130, 0x318F) + ']');
  var strip = function (s) { return s.replace(ALL, ''); };
  var gone = function (n) { try { return !n || n.removed || typeof n.characters !== 'string'; } catch (e) { return true; } };
  var fonts = async function (n) {
    try {
      await Promise.all(n.getRangeAllFontNames(0, n.characters.length).map(function (f) { return figma.loadFontAsync(f); }));
      return true;
    } catch (e) { return false; }
  };
  // One character at a time from the end, so every other character keeps its style.
  var unbreak = function (n) {
    var s = n.characters;
    for (var i = s.length - 1; i >= 0; i--) if (s[i] === Z || s[i] === W) n.deleteCharacters(i, i + 1);
  };
  // sel: what is selected. flow: the Section around each selected layer. page: the current page.
  var rootsFor = function (scope) {
    var page = figma.currentPage, sel = page.selection, out = [], seen = {};
    if (scope === 'page') return { roots: [page], label: page.name };
    if (!sel.length) return { err: 'nosel' };
    for (var i = 0; i < sel.length; i++) {
      var r = sel[i];
      if (scope === 'flow') {
        while (r && r.type !== 'SECTION' && r.type !== 'PAGE') r = r.parent;
        if (!r || r.type !== 'SECTION') return { err: 'nosection' };
      }
      if (!seen[r.id]) { seen[r.id] = 1; out.push(r); }
    }
    return { roots: out, label: out.map(function (r) { return r.name; }).join(', ') };
  };
  var textsIn = function (roots) {
    var seen = {}, list = [];
    roots.forEach(function (r) {
      if (!r || r.removed) return;
      var found = r.type === 'TEXT' ? [r] : r.findAllWithCriteria ? r.findAllWithCriteria({ types: ['TEXT'] }) : [];
      found.forEach(function (n) { if (!seen[n.id]) { seen[n.id] = 1; list.push(n); } });
    });
    return list;
  };
  var memo = {};
  var hiddenAbove = function (p) {
    if (!p || p.type === 'PAGE' || p.type === 'DOCUMENT') return false;
    if (memo[p.id] === undefined) memo[p.id] = hiddenAbove(p.parent) || p.visible === false || p.locked === true;
    return memo[p.id];
  };
  // 0: nothing to do here. 1: can be written. Otherwise the reason it is skipped.
  var classify = function (n) {
    if (gone(n)) return 0;
    var c = n.characters;
    if (!c || !SCRIPT.test(c) || n.textAutoResize === 'WIDTH_AND_HEIGHT') return 0;
    if (hiddenAbove(n.parent) || n.visible === false || n.locked === true) return 'hidden';
    if (n.boundVariables && n.boundVariables.characters) return 'variable';
    if (n.hasMissingFont) return 'font';
    return 1;
  };

  if (job.op === 'apply') {
    var out = { done: 0, font: 0, changed: 0, failed: 0 };
    if (job.first) figma.commitUndo();
    for (var a = 0; a < job.rows.length; a++) {
      var text = job.rows[a][1], pts = job.rows[a][2];
      var n = await figma.getNodeByIdAsync(job.rows[a][0]);
      if (gone(n)) { out.changed++; continue; }
      if (!(await fonts(n))) { out.font++; continue; }
      if (gone(n) || strip(n.characters) !== text) { out.changed++; continue; } // typed in since it was read
      var cur = n.characters, stored = n.getSharedPluginData(NS, 'original');
      if (!stored) n.setSharedPluginData(NS, 'original', cur);
      else if (strip(stored) !== text) n.setSharedPluginData(NS, 'original', HAS.test(stored) ? cur : text);
      unbreak(n);
      for (var k = pts.length - 1; k >= 0; k--) n.insertCharacters(Math.abs(pts[k]), pts[k] < 0 ? W : Z, 'BEFORE');
      if (n.characters.length === text.length + pts.length) out.done++; else out.failed++;
    }
    if (job.last) figma.commitUndo(); // the whole run is one step back
    return out;
  }

  var before = figma.skipInvisibleInstanceChildren;
  figma.skipInvisibleInstanceChildren = true;
  try {
    var R = rootsFor(job.scope);
    if (R.err) return R;
    var res = { file: figma.root.name, page: figma.currentPage.name, label: R.label, rows: [], done: 0, more: false,
      skip: { hidden: 0, variable: 0, font: 0 } };
    var list = textsIn(R.roots);
    // restore works through the list in pieces: a restored layer whose author typed break characters has them
    // again, so the next piece must start after it, not look for layers that still have break characters.
    for (var i = job.from || 0; i < list.length; i++) {
      var t = list[i], kind = classify(t);
      if (kind !== 1) { if (kind) res.skip[kind]++; continue; }
      if (job.op === 'read') { res.rows.push([t.id, t.characters]); continue; }
      // restore: bring back what was there before the first break, author-typed break characters included
      var orig = t.getSharedPluginData(NS, 'original');
      if (!orig && !HAS.test(t.characters)) continue;
      if (res.done >= job.limit) { res.more = true; res.next = i; break; }
      if (!(await fonts(t))) { res.skip.font++; continue; }
      if (gone(t)) continue;
      unbreak(t);
      t.setSharedPluginData(NS, 'original', '');
      if (orig && HAS.test(orig) && strip(orig) === t.characters) {
        for (var j = 0; j < orig.length; j++) {
          if (orig[j] === Z || orig[j] === W) t.insertCharacters(j, orig[j], j === 0 ? 'AFTER' : 'BEFORE');
        }
      }
      res.done++;
    }
    if (job.op === 'restore' && !res.more) figma.commitUndo();
    return res;
  } finally {
    figma.skipInvisibleInstanceChildren = before;
  }
}

// ---- MCP over Streamable HTTP, by hand (three kinds of request) ----
let session = null, seq = 0;
async function post(body) {
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  if (session) headers['mcp-session-id'] = session;
  const res = await fetch(ENDPOINT, { method: 'POST', headers, body: JSON.stringify(body) });
  session = res.headers.get('mcp-session-id') || session;
  const text = await res.text();
  if (body.id === undefined) return null;
  const sse = (res.headers.get('content-type') || '').includes('event-stream');
  const msg = sse
    ? text.split('\n').filter(l => l.startsWith('data:')).map(l => JSON.parse(l.slice(5))).find(m => m.id === body.id)
    : JSON.parse(text);
  if (!msg || msg.error) throw new Error(msg && msg.error ? msg.error.message : `HTTP ${res.status}`);
  return msg.result;
}
const rpc = (method, params) => post({ jsonrpc: '2.0', id: ++seq, method, params });
const tool = async (name, args = {}) => JSON.parse((await rpc('tools/call', { name, arguments: args })).content[0].text);

// Figma keeps soft line breaks as U+2028, which older engines refuse inside a string literal.
const LS = new RegExp('[' + String.fromCharCode(0x2028, 0x2029) + ']', 'g');
const literal = v => JSON.stringify(v).replace(LS, c => '\\u' + c.charCodeAt(0).toString(16));

const say = line => { console.log(line); };
const short = (s, n = 40) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

async function main() {
  const args = process.argv.slice(2).join(' ').toLowerCase().split(/\s+/).filter(Boolean);
  const restore = args.includes('restore');
  const scope = ['page', 'flow'].find(s => args.includes(s)) || 'sel';
  const fileHint = args.filter(a => !WORDS.includes(a)).join(' ');
  const started = Date.now();

  try {
    await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'tudkum-skill', version: '1' } });
    await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
  } catch (e) {
    return say(`ต่อ figma-console ไม่ได้ที่ ${ENDPOINT} · ตั้งค่าครั้งเดียว: เพิ่ม "FIGMA_MCP_HTTP_PORT": "9300" ใน env ของ figma-console (claude_desktop_config.json) แล้วปิดเปิด Claude ใหม่`);
  }

  const files = (await tool('figma_list_open_files')).files || [];
  if (!files.length) return say('ยังไม่ได้เปิด Figma Desktop Bridge · ใน Figma กด Plugins → Development → Figma Desktop Bridge ในไฟล์ที่จะตัดคำ แล้วสั่งใหม่');
  const match = fileHint ? files.filter(f => (f.fileName || '').toLowerCase().includes(fileHint)) : files;
  const names = files.map(f => f.fileName).join(' | ');
  if (!match.length) return say(`ไม่รู้จัก "${fileHint}" · ใช้ได้: sel, flow, page, restore หรือชื่อไฟล์ที่เปิด Bridge อยู่: ${names}`);
  if (match.length > 1) return say(`เปิด Bridge อยู่ ${match.length} ไฟล์: ${names} · สั่งใหม่โดยต่อท้ายชื่อไฟล์ (บางส่วนก็ได้)`);
  const fileKey = match[0].fileKey;
  const run = async (job, timeout) => {
    const r = await tool('figma_execute', { code: `return await (${sandbox.toString()})(figma, ${literal(job)})`, timeout, fileKey });
    if (!r.success) throw new Error(r.error || r.message || 'figma_execute');
    return r.result;
  };
  const where = R => `${short(R.label)} · ${short(R.file)}`;
  const why = (skip, more = {}) => {
    const parts = [['ซ่อน/ล็อก', skip.hidden], ['ผูกตัวแปร', skip.variable], ['ฟอนต์', skip.font + (more.font || 0)],
      ['ถูกแก้ระหว่างทำ', more.changed], ['เขียนไม่ติด', more.failed]].filter(p => p[1]);
    const total = parts.reduce((n, p) => n + p[1], 0);
    return total ? ` · ข้าม ${total} (${parts.map(p => `${p[0]} ${p[1]}`).join(', ')})` : '';
  };
  const ERR = {
    nosel: 'ยังไม่ได้เลือกอะไรใน Figma · เลือกเลเยอร์ เฟรม หรือ Section ก่อน หรือสั่ง page เพื่อทำทั้งหน้า',
    nosection: 'สิ่งที่เลือกไม่ได้อยู่ใน Section · เลือกเฟรมของ flow แล้วสั่ง sel หรือสั่ง page เพื่อทำทั้งหน้า',
  };

  try {
    if (restore) {
      let done = 0, from = 0, R;
      const skip = { hidden: 0, variable: 0, font: 0 };
      do {
        R = await run({ op: 'restore', scope, limit: CHUNK, from }, 120000);
        if (R.err) return say(ERR[R.err]);
        done += R.done;
        from = R.next;
        for (const k in skip) skip[k] += R.skip[k];
      } while (R.more && Date.now() - started < DEADLINE);
      return say(`เอาตัวตัดคำออกแล้ว ${done} ข้อความ${why(skip)}${R.more ? ' · ยังไม่ครบ' : ''} · ${where(R)}`);
    }

    const keepFile = join(dirname(process.argv[1]), 'keep.txt'); // optional: one protected word per line
    const keep = existsSync(keepFile) ? readFileSync(keepFile, 'utf8').split('\n').map(s => s.trim()).filter(Boolean) : [];
    const R = await run({ op: 'read', scope }, 60000);
    if (R.err) return say(ERR[R.err]);
    const todo = [];
    for (const [id, chars] of R.rows) {
      if (apply(chars, { keep }) === chars) continue; // already broken exactly like this
      const text = strip(chars);
      todo.push([id, text, breakPoints(text, { keep }).map(p => (p.char === ZWSP ? p.index : -p.index))]);
    }
    const same = R.rows.length - todo.length;
    const sum = { done: 0, font: 0, changed: 0, failed: 0 };
    let at = 0;
    while (at < todo.length) {
      const late = Date.now() - started > DEADLINE;
      const rows = todo.slice(at, at + CHUNK);
      const r = await run({ op: 'apply', rows, first: at === 0, last: late || at + CHUNK >= todo.length }, 120000);
      for (const k in sum) sum[k] += r[k];
      at += rows.length;
      if (late) break;
    }
    const left = todo.length - at;
    if (!R.rows.length && !why(R.skip)) return say(`ไม่มีข้อความไทย ลาว เขมร พม่า หรือเกาหลีให้ตัดคำ · ${where(R)}`);
    say(`ตัดคำแล้ว ${sum.done} ข้อความ${same ? ` · ถูกอยู่แล้ว ${same}` : ''}${why(R.skip, sum)}${left ? ` · เหลือ ${left} สั่งซ้ำเพื่อทำต่อ` : ''} · ${where(R)}`);
  } finally {
    if (session) fetch(ENDPOINT, { method: 'DELETE', headers: { 'mcp-session-id': session } }).catch(() => {});
  }
}

main().catch(e => say(`ตัดคำไม่สำเร็จ: ${e && e.message ? e.message : e}`));
