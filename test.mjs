// Runs both modes of the skill against a stand-in for Figma, with the same code strings that go to
// figma_execute (Bridge mode) and use_figma (MCP mode).
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, cpSync, utimesSync } from 'node:fs';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { apply, strip, breakPoints } from './skills/word-break/scripts/breaks.mjs';

const here = p => fileURLToPath(new URL(p, import.meta.url));

// ---- Minified code ----
// build() sends the sandbox functions as esbuild minified them into sandbox.min.mjs, which is committed so
// that machines without esbuild send the same short code. npm run min remakes it. engine.mjs imports it, so
// npm run min puts a stand-in there first, for when it is missing or broken. It also holds an FNV of each
// function's source, which is checked here without esbuild: edit engine.mjs without npm run min, and this fails.
const MIN_FILE = here('skills/word-break/scripts/sandbox.min.mjs');
const STALE = 'sandbox.min.mjs is older than the functions in engine.mjs: run npm run min';
let esbuild = null;
try { esbuild = await import('esbuild'); } catch {}
const making = process.argv[2] === 'min';
if (making) {
  assert.ok(esbuild, 'npm install first: esbuild makes sandbox.min.mjs');
  writeFileSync(MIN_FILE, 'export const MIN = {}, SRC = {};\n');
}
let E;
try { E = await import('./skills/word-break/scripts/engine.mjs'); } catch (e) {
  throw new Error(`${e.message}\n(a missing or broken sandbox.min.mjs: run npm run min)`);
}
const { wordBreak, parse, target, findCode, encode, collectCode, restoreCode, gather, seg, fnv, rules, SANDBOX } = E;
const SRC = Object.fromEntries(Object.entries(SANDBOX).map(([k, f]) => [k, fnv(String(f).replace(/\r\n?/g, '\n'))]));
if (esbuild) {
  // No function name: a smaller function expression. ES2017 like the functions themselves, and only ASCII.
  // esbuild writes '\n' as a template literal holding a real line break; \n keeps the code on one line.
  const min = f => {
    const out = esbuild.transformSync(`x=${String(f).replace(/^(async )?function \w+/, '$1function')}`, { minify: true, target: 'es2017', charset: 'ascii' }).code;
    return out.slice(2, out.lastIndexOf(';')).replace(/\n/g, '\\n');
  };
  const made = ['// Made by npm run min from the functions above "Node side" in engine.mjs, minified by esbuild. Do not edit.',
    'export const MIN = {', ...Object.entries(SANDBOX).map(([k, f]) => `  ${k}: ${JSON.stringify(min(f))},`), '};',
    '// FNV of each function\'s source, which npm test checks without esbuild.',
    'export const SRC = {', ...Object.entries(SRC).map(([k, h]) => `  ${k}: ${h},`), '};', ''].join('\n');
  if (making) {
    writeFileSync(MIN_FILE, made);
    console.log('sandbox.min.mjs made');
    process.exit(0);
  }
  assert.equal(readFileSync(MIN_FILE, 'utf8'), made, STALE);
}
const shipped = await import('./skills/word-break/scripts/sandbox.min.mjs');
assert.deepEqual(shipped.SRC, SRC, STALE);
assert.ok(Object.values(shipped.MIN).every(c => !c.includes('\n')), 'no line breaks in the minified code');
console.log(`minified code: up to date${esbuild ? '' : ' (checked by hash, no esbuild here)'}`);

const Z = String.fromCharCode(8203);
const TEXTS = {
  plain: 'โอนเงินผ่านพร้อมเพย์',
  right: apply('ยินดีต้อนรับครับ'),
  stale: `โอน${Z}เงินผ่านพร้อมเพย์ได้ทันที`,                    // broken once, then typed in
  korean: '이 앱으로 송금',
  far: 'ABCDEFGHIJKLMNOPQRSTUVWXYZABCDE โอนเงินผ่านแอป',   // first break is more than 26 characters in
  twin: 'โอนเงินผ่านพร้อมเพย์',                               // same text as plain
  hidden: 'ซ่อนอยู่นะครับ', lao: 'ຊ້າໆໄປ', auto: 'ข้อความบรรทัดเดียว', bound: 'ผูกตัวแปรไว้', latin: 'Hello world',
  other: 'อยู่นอกโฟลว์นะครับ',
};
const MORE = { hidden: { visible: false }, auto: { textAutoResize: 'WIDTH_AND_HEIGHT' }, bound: { boundVariables: { characters: {} } } };
const IN_FLOW = ['plain', 'right', 'stale', 'korean', 'far', 'twin'];   // the layers of Login that can be written
const TODO = IN_FLOW.filter(k => apply(TEXTS[k]) !== TEXTS[k]);
assert.deepEqual(TODO, ['plain', 'stale', 'korean', 'far', 'twin']);

// more: text for extra layers in the frame, after the others.
function doc(more = []) {
  let seq = 0;
  const byId = {};
  const add = n => (byId[n.id] = n);
  // wrote: how many times the skill wrote the layer.
  const text = (name, more = {}, chars = TEXTS[name]) => {
    const data = {};
    const n = add(Object.assign({
      id: `1:${++seq}`, type: 'TEXT', name, removed: false, visible: true, locked: false, textAutoResize: 'HEIGHT',
      boundVariables: {}, hasMissingFont: false, characters: chars, wrote: 0,
      getRangeAllFontNames: () => [{ family: 'X', style: 'Regular' }],
      insertCharacters(i, s) { this.characters = this.characters.slice(0, i) + s + this.characters.slice(i); },
      deleteCharacters(a, b) { this.characters = this.characters.slice(0, a) + this.characters.slice(b); },
      getSharedPluginData: (ns, k) => data[`${ns}/${k}`] || '',
      setSharedPluginData: (ns, k, v) => { data[`${ns}/${k}`] = v; if (ns === 'word_break' && k === 'original' && v) n.wrote++; },
    }, more));
    return n;
  };
  const box = (type, name, children) => {
    const n = add({
      id: `2:${++seq}`, type, name, removed: false, visible: true, locked: false, children,
      findAllWithCriteria({ types }) {
        const out = [];
        const walk = c => { for (const k of c.children || []) { if (types.includes(k.type)) out.push(k); walk(k); } };
        walk(this);
        return out;
      },
    });
    for (const c of children) c.parent = n;
    return n;
  };
  const t = {};
  for (const k of Object.keys(TEXTS)) t[k] = text(k, MORE[k]);
  const extra = more.map((c, i) => text(`extra ${i}`, {}, c));
  const frame = box('FRAME', 'Home', Object.keys(TEXTS).filter(k => k !== 'other').map(k => t[k]).concat(extra));
  const login = box('SECTION', 'Login', [frame]);
  const page = box('PAGE', 'Page 1', [login, box('FRAME', 'Loose', [t.other]), box('SECTION', 'Pay', []), box('SECTION', 'pay', [])]);
  page.selection = [];
  const figma = {
    editorType: 'figma', root: { name: 'Demo file' }, currentPage: page, skipInvisibleInstanceChildren: false, undos: 0,
    getNodeByIdAsync: async id => byId[id] || null, loadFontAsync: async () => {}, commitUndo() { figma.undos++; },
    setCurrentPageAsync: async p => { figma.currentPage = p; },
  };
  // now: Date.now in Figma, when a test sets it.
  const d = { t, extra, frame, login, page, figma, calls: 0, before: null, now: null };
  d.run = async code => {
    if (d.before) d.before(++d.calls); else d.calls++;
    const env = { figma, setTimeout: f => setTimeout(f, 20), clearTimeout, ...(d.now ? { Date: { now: d.now } } : {}) };
    return JSON.parse(JSON.stringify(await vm.runInNewContext(`(async () => {${code}\n})()`, env)));
  };
  d.chars = () => Object.fromEntries(Object.keys(t).map(k => [k, t[k].characters]));
  return d;
}
const broken = (keys = TODO) => Object.fromEntries(Object.keys(TEXTS).map(k => [k, keys.includes(k) ? apply(TEXTS[k]) : TEXTS[k]]));
const SKIPPED = ' · ข้าม 3 (ซ่อน/ล็อก 1, ผูก variable 1, ลาว/เขมร ใช้ปลั๊กอินแทน 1)';

// ---- Bridge mode ----
assert.deepEqual(parse([]), { scope: 'sel', name: '', file: '', restore: false, dry: false, link: '', mcp: false });
assert.deepEqual(parse(['flow', 'Home page']), { scope: 'flow', name: 'home page', file: '', restore: false, dry: false, link: '', mcp: false });
assert.equal(parse(['flow', 'Home', 'page']).name, 'home page', 'an unquoted name ending in "page" is still a name');
assert.deepEqual(parse(['flow', 'Flow Login', 'restore']), { scope: 'flow', name: 'flow login', file: '', restore: true, dry: false, link: '', mcp: false });
assert.deepEqual(parse(['PAGE', 'restore']), { scope: 'page', name: '', file: '', restore: true, dry: false, link: '', mcp: false });
assert.equal(parse(['flow', 'Page']).name, 'page', 'a Section can be called Page');
assert.equal(parse(['restore', 'flow', 'Flow']).name, 'flow');
const URL1 = 'https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv/Demo-file?node-id=12-345&t=x';
assert.deepEqual(parse([URL1, 'restore']), { scope: 'sel', name: '', file: '', restore: true, dry: false, link: URL1, mcp: false });
assert.equal(parse(['mcp', URL1]).mcp, true);
assert.deepEqual(target(URL1), { fk: 'AbCdEfGhIjKlMnOpQrStUv', id: '12:345' });
assert.equal(target('flow'), null);
assert.equal(target('https://www.figma.com/board/AbCdEfGhIjKlMnOpQrStUv/Jam?node-id=1-2'), null, 'FigJam links are not taken');
assert.deepEqual(parse(['flow', 'Login', '@Banking App']), { scope: 'flow', name: 'login', file: 'banking app', restore: false, dry: false, link: '', mcp: false });

let d = doc();
d.page.selection = [d.frame];
assert.equal(await wordBreak(['sel', 'dry'], d.run), `จะตัด 5 ข้อความ · ถูกอยู่แล้ว 1${SKIPPED} · ยังไม่ได้แก้ไฟล์ · Home · Demo file`);
assert.deepEqual(d.chars(), TEXTS, 'dry writes nothing');
assert.equal(await wordBreak(['sel'], d.run), `ตัดคำแล้ว 5 ข้อความ · ถูกอยู่แล้ว 1${SKIPPED} · Home · Demo file`);
assert.deepEqual(d.chars(), broken(), 'only the layers that needed it changed, and they read like the plugin breaks them');
assert.equal(d.t.plain.getSharedPluginData('word_break', 'original'), TEXTS.plain);
assert.equal(d.t.stale.getSharedPluginData('word_break', 'original'), TEXTS.stale);
assert.ok(d.figma.undos >= 2, 'the run is closed off in the undo history');
assert.equal(await wordBreak([], d.run), `ตัดคำแล้ว 0 ข้อความ · ถูกอยู่แล้ว 6${SKIPPED} · Home · Demo file`, 'a second run changes nothing');
assert.equal(await wordBreak(['restore'], d.run), `เอาตัวตัดคำออกแล้ว 5 ข้อความ · ข้าม 4 (ซ่อน/ล็อก 1, ผูก variable 1, ลาว/เขมร ใช้ปลั๊กอินแทน 1, ไม่ได้ตัดด้วย skill นี้ 1) · Home · Demo file`);
assert.deepEqual(d.chars(), TEXTS, 'restore brings back what was there, and leaves a layer the skill never broke alone');
assert.equal(d.t.plain.getSharedPluginData('word_break', 'original'), '');
assert.equal(await wordBreak(['restore', 'dry'], d.run), 'dry ใช้กับ restore ไม่ได้ · ยังไม่ได้แก้ไฟล์');
d.t.stale.characters = TEXTS.stale;
await wordBreak([], d.run);
d.t.stale.characters += 'ครับผม';
await wordBreak([], d.run);
await wordBreak(['restore'], d.run);
assert.equal(d.t.stale.characters, 'โอนเงินผ่านพร้อมเพย์ได้ทันทีครับผม', 'restore after an edit leaves no break characters behind');
// A layer broken before the rename keeps its original under the old key: restore finds it there, and a
// later write moves it to the new key.
d = doc();
d.page.selection = [d.t.plain, d.t.stale];
d.t.plain.characters = apply(TEXTS.plain);
d.t.plain.setSharedPluginData('tudkum', 'original', TEXTS.plain);
d.t.stale.setSharedPluginData('tudkum', 'original', TEXTS.stale);
await wordBreak(['sel'], d.run);
assert.equal(d.t.stale.getSharedPluginData('word_break', 'original'), TEXTS.stale, 'a write moves the original to the new key');
assert.equal(d.t.stale.getSharedPluginData('tudkum', 'original'), '');
await wordBreak(['restore'], d.run);
assert.equal(d.t.plain.characters, TEXTS.plain, 'restore reads the old key');
assert.equal(d.t.stale.characters, TEXTS.stale);
assert.equal(d.t.plain.getSharedPluginData('tudkum', 'original'), '');
console.log('bridge mode, selection: ok');

d = doc();
assert.match(await wordBreak(['flow'], d.run), /^ยังไม่ได้เลือกอะไรใน Figma/);
d.page.selection = [d.t.other];
assert.match(await wordBreak(['flow'], d.run), /^สิ่งที่เลือกไม่ได้อยู่ใน Section/);
d.page.selection = [d.t.latin];
assert.equal(await wordBreak(['flow'], d.run), `ตัดคำแล้ว 5 ข้อความ · ถูกอยู่แล้ว 1${SKIPPED} · Login · Demo file`);
assert.equal(d.t.other.characters, TEXTS.other, 'a layer outside the Section is left alone');

d = doc();
assert.equal(await wordBreak(['flow', 'LOGIN'], d.run), `ตัดคำแล้ว 5 ข้อความ · ถูกอยู่แล้ว 1${SKIPPED} · Login · Demo file`, 'by name, nothing selected');
assert.equal(await wordBreak(['flow', 'nope'], d.run), 'ไม่เจอ Section ชื่อ "nope" ในหน้านี้ · ที่มี: Login | Pay | pay');
assert.match(await wordBreak(['flow', 'pay'], d.run), /^มี Section ชื่อ "pay" มากกว่าหนึ่งอัน/);
assert.equal(await wordBreak(['flow', 'Login', 'restore'], d.run), `เอาตัวตัดคำออกแล้ว 5 ข้อความ · ข้าม 4 (ซ่อน/ล็อก 1, ผูก variable 1, ลาว/เขมร ใช้ปลั๊กอินแทน 1, ไม่ได้ตัดด้วย skill นี้ 1) · Login · Demo file`);

assert.deepEqual(await d.run(findCode('login')), { ok: 1 });
assert.equal((await d.run(findCode('nope'))).err, 'noname');

// A Figma link in Bridge mode: the node the link points to, whatever is selected.
d = doc();
d.page.selection = [d.t.other];
assert.equal(await wordBreak([URL1], d.run, Date.now, [d.login.id]), `ตัดคำแล้ว 5 ข้อความ · ถูกอยู่แล้ว 1${SKIPPED} · Login · Demo file`);
assert.equal(d.t.other.characters, TEXTS.other);
assert.match(await wordBreak([URL1, 'restore'], d.run, Date.now, [d.login.id]), /^เอาตัวตัดคำออกแล้ว 5 ข้อความ/);
assert.deepEqual(d.chars(), TEXTS);
assert.match(await wordBreak([URL1], d.run, Date.now, ['9:9']), /^ไม่สำเร็จ: no layer has node-id 9:9/);

d = doc();
assert.match(await wordBreak(['page'], d.run), /^ตัดคำแล้ว 6 ข้อความ · ถูกอยู่แล้ว 1 .* · Page 1 · Demo file$/);
assert.equal(d.t.other.characters, apply(TEXTS.other));
d.figma.editorType = 'figjam';
assert.equal(await wordBreak(['page'], d.run), 'ใช้ได้เฉพาะไฟล์ Figma Design');
console.log('bridge mode, flow, name and page: ok');

// A layer typed in, or rebuilt, between the read and the write is skipped and counted. Nothing else stops.
d = doc();
d.page.selection = [d.frame];
d.before = n => {
  if (n !== 2) return;
  d.t.plain.characters = 'พิมพ์ใหม่แล้ว';
  Object.defineProperty(d.t.korean, 'characters', { get() { throw new Error('in get_characters: The node does not exist'); } });
};
assert.equal(await wordBreak(['sel'], d.run),
  'ตัดคำแล้ว 3 ข้อความ · ถูกอยู่แล้ว 1 · ข้าม 5 (ซ่อน/ล็อก 1, ผูก variable 1, ลาว/เขมร ใช้ปลั๊กอินแทน 1, ข้อความเปลี่ยนระหว่างทำ 2) · Home · Demo file');
assert.equal(d.t.plain.characters, 'พิมพ์ใหม่แล้ว');

// Out of time: stop cleanly and say how much is left.
d = doc();
d.page.selection = [d.frame];
let tick = 0;
assert.equal(await wordBreak(['sel'], d.run, () => (tick++ ? 90000 : 0)),
  `ตัดคำแล้ว 0 ข้อความ · ถูกอยู่แล้ว 1${SKIPPED} · เหลือ 5 สั่งซ้ำเพื่อทำต่อ · Home · Demo file`);
assert.deepEqual(d.chars(), TEXTS);

// A call that throws once is made again, as the Desktop Bridge's "Unable to establish connection to Figma
// after 10 seconds" passed on a second try. One that throws again stops the run and says what is left, and
// that the call may have written some before it threw. A timeout is not tried again: its code may still be
// running in Figma.
for (const [drops, msg, calls, want] of [
  [1, 'Unable to establish connection to Figma after 10 seconds', 2, `ตัดคำแล้ว 5 ข้อความ · ถูกอยู่แล้ว 1${SKIPPED} · Home · Demo file`],
  [2, 'WebSocket closed', 2, `อาจตัดไปแล้วบางส่วน · ถูกอยู่แล้ว 1${SKIPPED} · หยุดกลางทาง Figma ตอบ error (WebSocket closed) · เหลือ 5 สั่งซ้ำเพื่อทำต่อ · Home · Demo file`],
  [1, 'WebSocket command EXECUTE_CODE timed out after 60000ms.', 1, `อาจตัดไปแล้วบางส่วน · ถูกอยู่แล้ว 1${SKIPPED} · หยุดกลางทาง Figma ตอบ error (WebSocket command EXECUTE_CODE timed out after 60000ms.) · เหลือ 5 สั่งซ้ำเพื่อทำต่อ · Home · Demo file`],
]) {
  d = doc();
  d.page.selection = [d.frame];
  const real = d.run;
  let left = drops, writes = 0;
  d.run = async (code, ms) => {
    if (code.includes('"rows"')) writes++;
    if (code.includes('"rows"') && left) { left--; throw new Error(msg); }
    return real(code, ms);
  };
  assert.equal(await wordBreak(['sel'], d.run), want, msg);
  assert.equal(writes, calls, `${msg}: write calls`);
  assert.deepEqual(d.chars(), want.startsWith('ตัดคำแล้ว') ? broken() : TEXTS, msg);
}
// A layer that stops existing while a restore works (Figma rebuilt it) and cannot be found again is counted,
// not left out of the line.
d = doc();
d.page.selection = [d.frame];
await wordBreak(['sel'], d.run);
{
  const n = d.t.plain, read = n.getSharedPluginData, chars = n.characters;
  n.getSharedPluginData = (ns, k) => { if (k === 'original') Object.defineProperty(n, 'characters', { get() { throw new Error('in get_characters: The node does not exist'); } }); return read(ns, k); };
  assert.equal(await wordBreak(['sel', 'restore'], d.run), `เอาตัวตัดคำออกแล้ว 4 ข้อความ · ข้าม 5 (ซ่อน/ล็อก 1, ผูก variable 1, ลาว/เขมร ใช้ปลั๊กอินแทน 1, ข้อความเปลี่ยนระหว่างทำ 1, ไม่ได้ตัดด้วย skill นี้ 1) · Home · Demo file`);
  assert.equal(chars, apply(TEXTS.plain));
}
// A font that never arrives (the file's tab is in the background) is skipped with the reason, not waited for.
d = doc();
d.page.selection = [d.t.plain, d.t.korean];
d.t.korean.getRangeAllFontNames = () => [{ family: 'Web', style: 'Regular' }];
d.figma.loadFontAsync = f => (f.family === 'Web' ? new Promise(() => {}) : Promise.resolve());
assert.equal(await wordBreak(['sel'], d.run), 'ตัดคำแล้ว 1 ข้อความ · ข้าม 1 (โหลดฟอนต์ไม่ได้ เปิดแท็บไฟล์นั้นใน Figma แล้วสั่งซ้ำ 1) · plain, korean · Demo file');
assert.equal(d.t.korean.characters, TEXTS.korean);
// Figma's servers say hasMissingFont until a font is loaded in that call, fonts they have included. Only a
// font that still fails to load is a missing one, and the line names it.
d = doc();
d.page.selection = [d.t.plain, d.t.korean];
const loaded = new Set();
d.before = () => loaded.clear();
for (const [k, family] of [['plain', 'Graphik TH'], ['korean', 'Thonburi']]) {
  d.t[k].getRangeAllFontNames = () => [{ family, style: 'Regular' }];
  Object.defineProperty(d.t[k], 'hasMissingFont', { get: () => !loaded.has(family) });
}
d.figma.loadFontAsync = async f => { if (f.family === 'Thonburi') throw new Error('could not be loaded'); loaded.add(f.family); };
assert.equal(await wordBreak(['sel'], d.run), 'ตัดคำแล้ว 1 ข้อความ · ข้าม 1 (ฟอนต์ Thonburi โหลดไม่ได้ 1) · plain, korean · Demo file');
assert.equal(d.t.plain.characters, apply(TEXTS.plain));
console.log('bridge mode, things going wrong: ok');

// ---- MCP mode ----
assert.equal(encode([30, 31, -60]), '1da1C');
assert.equal(encode([]), '-');

const scripts = here('skills/word-break/scripts/');
// A last argument { input } goes to stdin.
const stdin = args => (typeof args.at(-1) === 'object' ? args.pop().input : undefined);
const node = env => (...args) => { const input = stdin(args); return execFileSync(process.execPath, [join(scripts, 'mcp.mjs'), ...args], { encoding: 'utf8', env, input }); };
// Every run has a new id.
const unid = out => out.replace(/\bwb[a-z0-9]{6,}\b/g, 'wb…').replace(/"v":"[a-z0-9]*"/g, '"v":"…"').replace(/"key":\d+/g, '"key":…');
// Plain ASCII on one line: a line break inside the code is one more thing a model may tidy away.
const ASCII = /^[\x20-\x7E]*$/;
const bytes = v => Buffer.byteLength(JSON.stringify(v));
const GAP = 'อ่านข้อความจาก Figma ไม่ครบทุกส่วน · ยังไม่ได้แก้ไฟล์ ลองสั่งใหม่\n';
// Thai of about n characters, the same for the same seed.
const WORDS = ['โอน', 'เงิน', 'ผ่าน', 'พร้อมเพย์', 'ได้', 'ทันที', 'ยินดี', 'ต้อนรับ', 'บัญชี', 'ธนาคาร', 'ยอด', 'คงเหลือ', 'กรุณา', 'ตรวจสอบ', 'ข้อมูล', 'ลูกค้า', 'ก่อน', 'ยืนยัน', 'รายการ', 'สำเร็จ'];
const thai = (seed, n) => {
  let s = `${seed} `, x = seed + 1;
  while (s.length < n) { x = (x * 1103515245 + 12345) % 2147483648; s += WORDS[x % WORDS.length] + (x % 5 ? '' : ' '); }
  return s;
};
// Bridge mode on a twin of the scope: what MCP mode has to match, layer for layer and number for number.
async function bridge(more) {
  const b = doc(more);
  const [, done, same, skip] = /^ตัดคำแล้ว (\d+) ข้อความ(?: · ถูกอยู่แล้ว (\d+))?(?: · ข้าม (\d+))?/.exec(await wordBreak(['flow', 'Login'], b.run));
  return { chars: b.chars(), extra: b.extra.map(n => n.characters), sums: [+done, +(same || 0), +(skip || 0)] };
}
// The line seg answers with after the last write of a run on Login, from its done, same and skip. MCP mode
// lines end with what the scope is and its name, so that the line needs no explaining.
const said = ([done, same, skip]) => `ตัดคำแล้ว ${done} ข้อความ${same ? ` · ถูกอยู่แล้ว ${same}` : ''}${skip ? ` · ข้าม ${skip}` : ''} · ใน Section “Login”\n`;
const AT = ' · ใน Section “Login”';
const logs = [];

// mac: the runner is word-break.sh without Node, whose breaks come from macOS's dictionary.
async function mcpMode(runner, how, mac = false) {
  const tmp = mkdtempSync(join(tmpdir(), 'word-break-test-'));
  // What Claude Code leaves on disk when a tool result is too long to show.
  const saveAs = (name, result) => {
    const f = join(tmp, name);
    writeFileSync(f, JSON.stringify([{ type: 'text', text: JSON.stringify(result) }]));
    return f;
  };
  // What Claude Code writes to its transcript: one JSON line per message, a tool result as text inside it,
  // and the same again under toolUseResult.
  const projects = join(tmp, 'projects', '-demo');
  mkdirSync(projects, { recursive: true });
  const transcript = (...results) => writeFileSync(join(projects, 's.jsonl'), ['{"type":"user","message":"hi"}',
    ...results.map(r => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: [{ type: 'text', text: JSON.stringify(r) }] }] }, toolUseResult: [{ type: 'text', text: JSON.stringify(r) }] })),
    ''].join('\n'));
  const env = { ...process.env, WORD_BREAK_TRANSCRIPTS: join(tmp, 'projects') };
  const log = [], run = runner(env);
  logs.push(log);
  const mcp = (...args) => { const out = run(...args); log.push(unid(out)); return out; };
  const printed = out => ({ id: (/^id: (.*)$/m.exec(out) || [])[1], fileKey: /^fileKey: (.*)$/m.exec(out)[1], code: out.slice(out.indexOf('code:\n') + 6).trimEnd() });
  // SKILL.md steps a and b: the same code again, "from" changed to next, until a part has none.
  const readAll = async (d, code) => {
    const parts = [await d.run(code)];
    while (parts.at(-1).next !== undefined) parts.push(await d.run(code.replace(/"from":\d+/, `"from":${parts.at(-1).next}`)));
    return parts;
  };
  // Steps c and d: seg, and the write it prints, until seg answers, as it does after the last write too.
  // Gives the line the model replies with. say: mcp, or run to leave the lines out of the log.
  const writeAll = async (d, id, results, say = mcp) => {
    for (let k = 0; ; k++) {
      assert.ok(k < 40, 'seg answers in the end');
      transcript(...results);
      const out = say('seg', id);
      if (!out.startsWith('fileKey: ')) return out;
      const { code } = printed(out);
      assert.ok(code.length <= 49000 && ASCII.test(code), 'the write fits use_figma and is ASCII');
      assert.ok(out.length <= 30000, `seg printed ${out.length} characters: Claude Code shows a Bash output inline only up to 30,000`);
      results.push(await d.run(code));
    }
  };

  let d = doc();
  const linkTo = s => `https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv/Demo-file?node-id=${s.login.id.replace(':', '-')}&t=x`;
  const link = linkTo(d);
  let step = printed(mcp('code', link));
  assert.equal(step.fileKey, 'AbCdEfGhIjKlMnOpQrStUv');
  assert.ok(ASCII.test(step.code), 'code the model copies is plain ASCII on one line');
  assert.match(step.code, /^var j=\{"from":0,/, 'the number the model changes for the next part comes first');
  assert.equal(step.code.split('"from":').length, 2, 'and only once');
  const collectSize = step.code.length;
  let got = await d.run(step.code);
  assert.deepEqual([got.wb, got.n, got.f, got.next, got.u.length, got.layers, got.mix], [1, step.id, 0, undefined, 5, 6, undefined], 'each distinct text once, in one part');
  assert.deepEqual(d.chars(), TEXTS, 'a read only reads');
  const read1 = got;
  transcript(got);
  const firstId = step.id;
  step = printed(mcp('seg', firstId));
  assert.equal(printed(mcp('seg', saveAs('collect.json', got))).code, step.code, 'the same from a file');
  assert.equal(printed(mcp('seg', '-', { input: JSON.stringify(got) })).code, step.code, 'the same from stdin');
  assert.ok(ASCII.test(step.code));
  assert.ok(!Object.values(d.t).some(n => step.code.includes(`"${n.id}"`)), 'no layer ids in the payload');
  const applySize = step.code.length;
  const rows = /"rows":"([^"]*)"/.exec(step.code)[1];
  assert.equal(rows.split(',').length, 5, 'one row per distinct text');
  assert.equal(rows.split(',')[1], '1', 'a text that is already right is left alone, written as a count of 1');

  // Text typed in Figma after the read, or one miscopied character in the job: nothing is written.
  const edited = doc();
  edited.t.far.characters += ' ครับ';
  assert.match((await edited.run(step.code)).err, /this call wrote nothing/);
  assert.deepEqual(edited.chars(), { ...TEXTS, far: TEXTS.far + ' ครับ' });
  const miscopied = [step.code.replace(`"${rows}"`, `"${rows.replace(/[b-y]/, c => String.fromCharCode(c.charCodeAt(0) + 1))}"`),
    step.code.replace('"f":0', '"f":1'), step.code.replace('"sum":[0,0,3]', '"sum":[0,0,4]')];
  for (const code of miscopied) {
    assert.notEqual(code, step.code);
    assert.match((await d.run(code)).err, /this call wrote nothing/);
  }
  assert.deepEqual(d.chars(), TEXTS);
  // A miscopy in the code itself, which the key does not cover, can decode a break that is not after the one
  // before it or not inside the text. That text's layers are skipped and left alone; the others are written.
  const handRows = 'z,1,c@,1,c', hand = doc();
  const handKey = fnv(`${read1.u.map(strip).join('\n')}\n${read1.u.join('\n')}\n00000\n0\n${read1.v}\n0\n${handRows}\n0,0,3`);
  got = await hand.run(step.code.replace(`"rows":"${rows}"`, `"rows":"${handRows}"`).replace(/"key":\d+/, `"key":${handKey}`));
  assert.deepEqual([got.done, got.same, got.skip], [1, 2, 6], 'plain and its twin (a break past the end) and stale (two breaks at one place) skipped');
  assert.deepEqual(hand.chars(), { ...TEXTS, far: `ABC${Z}${TEXTS.far.slice(3)}` });
  // The miscopy the review found: 95 for 96 in the decoder adds one to every step between breaks. Each Thai
  // text here then has a break at or past its end, so none is written wrong; Korean (word joiners) is right.
  const slip = doc(), slipCode = step.code.replace('?64:96)', '?64:95)');
  assert.notEqual(slipCode, step.code);
  got = await slip.run(slipCode);
  assert.deepEqual([got.done, got.same, got.skip], [1, 1, 7]);
  assert.deepEqual(slip.chars(), { ...TEXTS, korean: apply(TEXTS.korean) });

  got = await d.run(step.code);
  assert.deepEqual(got, { wb: 2, n: firstId, done: 5, same: 1, skip: 3, upto: 5 }, 'the totals seg answers with, as Bridge mode counts them');
  assert.deepEqual(d.chars(), broken(), 'the connector skill writes exactly what the bridge skill writes');
  assert.deepEqual(Object.values(d.t).map(n => n.wrote), [1, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0], 'twins are written once each');
  // seg after the last write has the line too.
  transcript(read1, got);
  assert.equal(mcp('seg', firstId), 'ตัดคำแล้ว 5 ข้อความ · ถูกอยู่แล้ว 1 · ข้าม 3 · ใน Section “Login”\n', 'MCP mode lines end with the scope: use_figma calls every file Document');
  // Results sent in by hand that miss part of the run, as a model did with only its last write: the
  // transcripts hold the whole run, so seg answers from those, as seg <id> does.
  assert.equal(mcp('seg', '-', { input: JSON.stringify(got) }), 'ตัดคำแล้ว 5 ข้อความ · ถูกอยู่แล้ว 1 · ข้าม 3 · ใน Section “Login”\n', 'piped results give way to the transcripts');
  assert.equal(mcp('seg', '-', { input: JSON.stringify({ ...read1, skip: undefined }) }), 'ตัดคำแล้ว 5 ข้อความ · ถูกอยู่แล้ว 1 · ข้าม 3 · ใน Section “Login”\n', 'a miscopied read gives way to the transcripts');
  // But when the transcripts hold fewer results of the run than were sent in, what was sent in stands.
  transcript(read1);
  assert.equal(mcp('seg', '-', { input: `${JSON.stringify(read1)}\n${JSON.stringify(got)}` }), 'ตัดคำแล้ว 5 ข้อความ · ถูกอยู่แล้ว 1 · ข้าม 3 · ใน Section “Login”\n', 'the transcripts hold less: the results sent in stand');
  // With no transcript of the run: a result typed back in with a part missing is a line to answer with, not a crash.
  transcript();
  assert.equal(mcp('seg', '-', { input: JSON.stringify({ ...read1, skip: undefined }) }), 'อ่านผลที่ Figma ส่งกลับมาไม่ได้ · ลองสั่งใหม่\n');
  assert.equal(mcp('seg', '-', { input: JSON.stringify(got) }), 'อ่านข้อความจาก Figma ไม่ครบทุกส่วน · ตัดไปแล้ว 5 ข้อความ สั่งซ้ำเพื่อทำต่อ\n', 'only a write, nothing to add: the gap line');

  step = printed(mcp('code', link));
  got = await d.run(step.code);
  assert.notEqual(step.id, firstId);
  assert.match(mcp('seg', step.id), /^pipe: /, 'an older result is not taken for the new run, the model is asked for this one');
  transcript(got);
  assert.equal(mcp('seg', step.id), `ตัดคำแล้ว 0 ข้อความ · ถูกอยู่แล้ว 6${SKIPPED}${AT}\n`, 'nothing to write: answered without a write');
  // A restore goes through seg too: an id like a read, and the line the model replies with, Bridge mode's
  // but for the file name.
  const RESTORED = 'เอาตัวตัดคำออกแล้ว 5 ข้อความ · ข้าม 4 (ซ่อน/ล็อก 1, ผูก variable 1, ลาว/เขมร ใช้ปลั๊กอินแทน 1, ไม่ได้ตัดด้วย skill นี้ 1) · ใน Section “Login”\n';
  step = printed(mcp('code', link, 'restore'));
  assert.ok(step.id && ASCII.test(step.code), 'a restore has an id, and is ASCII on one line');
  assert.match(step.code, /^var j=\{"from":0,/);
  const restoreSize = step.code.length;
  got = await d.run(step.code);
  assert.deepEqual([got.wb, got.n, got.f, got.done, got.other, got.more, got.next], [3, step.id, 0, 5, 1, false, undefined], 'a restore that is done has no next for SKILL.md to follow');
  assert.deepEqual(d.chars(), TEXTS);
  transcript(got);
  assert.equal(mcp('seg', step.id), RESTORED);
  assert.equal(mcp('seg', '-', { input: JSON.stringify(got) }), RESTORED, 'piped');
  // Out of time after two layers: the model does the parts as it does reads, and seg adds them up. A part
  // done again adds only what it restored; a part left out leaves the run unfinished.
  await wordBreak(['flow', 'Login'], d.run);
  let ticks = 0;
  d.now = () => (ticks += 7000);
  step = printed(mcp('code', link, 'restore'));
  const pieces = await readAll(d, step.code);
  d.now = null;
  assert.deepEqual(pieces.map(p => [p.f, p.done, p.other, p.more]), [[0, 1, 1, true], [2, 2, 0, true], [4, 2, 0, false]]);
  assert.deepEqual(d.chars(), TEXTS);
  transcript(...pieces);
  assert.equal(mcp('seg', step.id), RESTORED);
  transcript(...pieces, await d.run(step.code));
  assert.equal(mcp('seg', step.id), RESTORED);
  transcript(pieces[0], pieces[2]);
  assert.equal(mcp('seg', step.id), RESTORED.replace('แล้ว 5', 'แล้ว 3').replace(AT, ` · ยังไม่ครบ สั่งซ้ำเพื่อทำต่อ${AT}`));
  assert.match((await d.run(collectCode('k', ['9:9'], 'n'))).err, /no layer has node-id 9:9/);
  assert.equal(printed(mcp('code', 'https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv/branch?node-id=1-2')).fileKey, 'AbCdEfGhIjKlMnOpQrStUv', 'a file called branch');
  assert.equal(printed(mcp('code', 'https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv/branch/ZyXwVuTsRqPoNmLkJiHgFe/Demo?node-id=1-2')).fileKey, 'ZyXwVuTsRqPoNmLkJiHgFe');
  assert.match(mcp('code', 'https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv/Demo-file'), /^ต้องใช้ลิงก์/);
  assert.match(mcp('seg', join(tmp, 'missing.json')), /^หาผลที่ Figma ส่งกลับมาไม่เจอ/);
  assert.ok(seg([{ wb: 1, n: 'x', f: 0, h: 0, u: [], layers: 0, file: 'Demo file', label: 'Login', skip: { hidden: 0, variable: 0, font: 0, lang: 0 } }]).line.startsWith('ไม่มีข้อความไทย'));
  assert.ok(restoreSize < collectSize + applySize);

  // A small max: the read comes in parts. The model changes only "from".
  d = doc();
  step = printed(mcp('code', link));
  const small = step.code.replace('"max":45000', '"max":380');
  const parts = await readAll(d, small);
  assert.ok(parts.length >= 3, `${parts.length} parts`);
  assert.deepEqual(parts.map(p => p.f), [0, ...parts.slice(0, -1).map(p => p.next)]);
  assert.ok(parts.every(p => p.h === parts[0].h && p.layers === 6 && p.u.length));
  assert.equal(parts.flatMap(p => p.u).filter(t => t === TEXTS.plain).length, 1, 'twins are read once');
  // A part left out, the last one too, or a wrong "from": seg prints the read of the part that is missing, the
  // run's code with that part's "from", from what any read of the run carries. Piped in too.
  const partAt = from => step.code.replace('"from":0', `"from":${from}`);
  const readOf = out => (assert.match(out, /^fileKey: AbCdEfGhIjKlMnOpQrStUv\ndescription: Word break reads the text layers\ncode:\n/), printed(out).code);
  transcript(parts[0], ...parts.slice(2));
  assert.equal(readOf(mcp('seg', step.id)), partAt(parts[0].next));
  assert.equal(readOf(mcp('seg', '-', { input: [parts[0], ...parts.slice(2)].map(p => JSON.stringify(p)).join('\n') })), partAt(parts[0].next));
  transcript(...parts.slice(0, -1));
  assert.equal(readOf(mcp('seg', step.id)), partAt(parts.at(-2).next));
  transcript(parts[0], await d.run(small.replace('"from":0', `"from":${parts[0].next + 1}`)), ...parts.slice(2));
  assert.equal(readOf(mcp('seg', step.id)), partAt(parts[0].next));
  // A part whose next does not follow from what it holds can only have been typed in, and text edited between
  // parts means the parts do not fit together: no write.
  transcript({ ...parts[0], next: parts[0].next + 1 }, ...parts.slice(1));
  assert.equal(mcp('seg', step.id), GAP);
  const typed = doc(), first = await typed.run(small);
  typed.t.far.characters += 'ครับ';
  transcript(first, ...(await readAll(typed, small.replace('"from":0', `"from":${first.next}`))));
  assert.equal(mcp('seg', step.id), 'ข้อความใน Figma เปลี่ยนระหว่างอ่าน · ยังไม่ได้แก้ไฟล์ ลองสั่งใหม่\n');
  assert.deepEqual(d.chars(), TEXTS);
  // The model sends the results itself, one per line, in either shape use_figma may give, or over several
  // lines; a result of an older run first is left out.
  transcript(...parts);
  const viaTranscript = mcp('seg', step.id);
  for (const input of [parts.map(p => JSON.stringify(p)).join('\n'),
    [JSON.stringify(read1), ...parts.map(p => JSON.stringify([{ type: 'text', text: JSON.stringify(p) }]))].join('\n'),
    `Results:\n${parts.map(p => JSON.stringify(p, null, 2)).join('\n')}\n`]) {
    assert.equal(mcp('seg', '-', { input }), viaTranscript, 'piped');
  }
  // Out of time after every text: one text per write, the totals carried along.
  let clock = 0;
  d.now = () => (clock += 25000);
  const results = [...parts];
  assert.equal(await writeAll(d, step.id, results), said([5, 1, 3]), 'after the last write seg answers, from what the writes carried');
  assert.equal(results.length - parts.length, 5, 'one write per distinct text');
  assert.deepEqual(results.slice(parts.length).map(r => [r.upto, r.done, r.same, r.skip, !!r.more]),
    [[1, 2, 0, 3, true], [2, 2, 1, 3, true], [3, 3, 1, 3, true], [4, 4, 1, 3, true], [5, 5, 1, 3, false]]);
  assert.deepEqual(d.chars(), broken());
  assert.ok(Object.values(d.t).every(n => n.wrote <= 1));
  // A read missing after writes: printed again; the writes carry on after it.
  transcript(...parts.slice(1), ...results.slice(parts.length, -1));
  assert.equal(readOf(mcp('seg', step.id)), step.code);
  // Piped, the writes are carried on from too.
  transcript(...results.slice(0, -2));
  const resume = mcp('seg', step.id);
  assert.match(resume, /"f":3,.*"sum":\[3,1,3\]/);
  assert.equal(mcp('seg', '-', { input: results.slice(0, -2).map(r => JSON.stringify(r)).join('\n') }), resume);

  // Stopped after the first write: a new run writes the rest, and nothing twice.
  d = doc();
  clock = 0;
  d.now = () => (clock += 25000);
  step = printed(mcp('code', link));
  transcript(...(await readAll(d, step.code)));
  got = await d.run(printed(mcp('seg', step.id)).code);
  assert.deepEqual([got.done, got.upto, got.more], [2, 1, true]);
  d.now = null;
  step = printed(mcp('code', link));
  assert.equal(await writeAll(d, step.id, await readAll(d, step.code)), said([3, 3, 3]));
  assert.deepEqual(d.chars(), broken());
  assert.ok(Object.values(d.t).every(n => n.wrote <= 1));

  // Out of time with only texts that are right already left: seg answers, with no write for them.
  d = doc([apply(thai(1, 40)), apply(thai(2, 40))]);
  clock = 0;
  d.now = () => (clock += 25000);
  step = printed(mcp('code', linkTo(d)));
  const rest = await readAll(d, step.code), reads = rest.length;
  assert.equal(await writeAll(d, step.id, rest), 'ตัดคำแล้ว 5 ข้อความ · ถูกอยู่แล้ว 3 · ข้าม 3 · ใน Section “Login”\n');
  assert.equal(rest.length - reads, 5, 'five writes, none for the two texts at the end');

  // ของ|คุณ as Node and the plugin break it, which macOS's dictionary keeps whole. With Node a twin without
  // the break gets it, as in Bridge mode. Without Node, ข้อมูล|ของ|คุณ holds every break macOS would place and
  // is left alone, but one layer's breaks never go to another: both forms of ของคุณ get macOS's. Not logged,
  // as the log is the same with and without Node.
  const KK = [`ของ${Z}คุณ`, 'ของคุณ', `ข้อมูล${Z}ของ${Z}คุณ`];
  d = doc(KK);
  step = printed(run('code', linkTo(d)));
  await writeAll(d, step.id, await readAll(d, step.code), run);
  const kk = d.extra.map(n => n.characters);
  if (mac) assert.deepEqual([kk[0] === kk[1], strip(kk[0]), kk[2], d.extra[2].wrote], [true, 'ของคุณ', KK[2], 0]);
  else {
    assert.deepEqual([kk, d.extra.map(n => n.wrote)], [[KK[0], KK[0], KK[2]], [0, 1, 0]]);
    assert.deepEqual(kk, (await bridge(KK)).extra);
  }

  // One layer with more text than a result can hold.
  const long = doc([TEXTS.plain.repeat(900)]);
  assert.match((await readAll(long, printed(mcp('code', linkTo(long))).code)).at(-1).err, /one text layer holds more text than use_figma can return/);

  // A section like the biggest real one: 1,660 layers, 279 texts, most already broken, two layers of some
  // texts broken differently. Two parts, one write, each under use_figma's caps.
  const big = [], mixed = [];
  for (let i = 0; i < 279; i++) {
    const t = thai(i, 15 + (i * 53) % 120);
    for (let k = 0; k <= i % 11; k++) big.push(i < 240 || (i < 248 && !k) ? apply(t) : t);
    // After the 5 texts of the fixture.
    if (i >= 240 && i < 248 && i % 11) mixed.push(i + 5);
  }
  assert.equal(big.length, 1660);
  d = doc(big);
  step = printed(mcp('code', linkTo(d)));
  const bigParts = await readAll(d, step.code);
  assert.ok(step.code.length <= 50000);
  assert.equal(bigParts.length, 2);
  assert.ok(bigParts.every(p => bytes(p) <= 48000), `results of ${bigParts.map(bytes)} bytes`);
  assert.deepEqual(bigParts.flatMap(p => p.mix || []), mixed);
  const results2 = [...bigParts];
  transcript(...bigParts);
  const bigWrite = printed(mcp('seg', step.id)).code, bigRows = /"rows":"([^"]*)"/.exec(bigWrite)[1];
  assert.ok(!/,,|^,|,$/.test(bigRows) && /(^|,)\d+(,|$)/.test(bigRows), 'texts that are right already go as counts: no runs of commas to copy');
  got = await writeAll(d, step.id, results2);
  assert.equal(results2.length, 3, 'one write');
  let want = await bridge(big);
  assert.deepEqual([d.chars(), d.extra.map(n => n.characters), got], [want.chars, want.extra, said(want.sums)]);
  // Run again with nothing changed: that write marked every layer, so one read of no text and no write,
  // with the totals of a full read.
  step = printed(mcp('code', linkTo(d)));
  const again = await readAll(d, step.code);
  assert.deepEqual([again.length, again[0].u.length, again[0].ok], [1, 0, 1666]);
  transcript(...again);
  assert.equal(mcp('seg', step.id), `ตัดคำแล้ว 0 ข้อความ · ถูกอยู่แล้ว ${want.sums[0] + want.sums[1]}${SKIPPED}${AT}\n`);

  // So much text to break that the code for one write would pass CAP (under use_figma's 50,000 and the
  // 30,000 characters Claude Code shows of a Bash output): three writes.
  const huge = Array.from({ length: 30 }, (_, i) => Array.from({ length: 1600 }, (_, k) => String.fromCharCode(0xAC00 + (i * 7919 + k * 131) % 11172)).join(''));
  d = doc(huge);
  step = printed(mcp('code', linkTo(d)));
  const hugeParts = await readAll(d, step.code);
  assert.ok(hugeParts.length >= 3 && hugeParts.every(p => bytes(p) <= 48000), `results of ${hugeParts.map(bytes)} bytes`);
  const results3 = [...hugeParts];
  got = await writeAll(d, step.id, results3);
  assert.equal(results3.length - hugeParts.length, 3, 'three writes');
  want = await bridge(huge);
  assert.deepEqual([d.chars(), d.extra.map(n => n.characters), got], [want.chars, want.extra, said(want.sums)]);

  // On Figma's servers each call loads fonts afresh. A font they have is not a missing one in either call.
  const srv = doc(), fresh = new Set();
  srv.before = () => fresh.clear();
  for (const n of Object.values(srv.t)) {
    const family = n === srv.t.korean ? 'Thonburi' : 'X';
    n.getRangeAllFontNames = () => [{ family, style: 'Regular' }];
    Object.defineProperty(n, 'hasMissingFont', { get: () => !fresh.has(family) });
  }
  srv.figma.loadFontAsync = async f => { if (f.family === 'Thonburi') throw new Error('could not be loaded'); fresh.add(f.family); };
  step = printed(mcp('code', link));
  got = await srv.run(step.code);
  assert.deepEqual(got.fonts, ['Thonburi']);
  const srvRead = got;
  got = await srv.run(printed(mcp('seg', saveAs('server.json', got))).code);
  assert.deepEqual([got.done, got.same, got.skip, got.fonts], [4, 1, 4, ['Thonburi']]);
  transcript(srvRead, got);
  const SERVER = ' · ฟอนต์นี้ไม่มีบนเซิร์ฟเวอร์ Figma ที่โหมด MCP ใช้ ข้อความพวกนี้ใช้ปลั๊กอิน Tudkum ตัดแทน';
  assert.equal(mcp('seg', step.id), said([4, 1, 4]).replace(AT, ' · ฟอนต์ Thonburi ไม่มีบนเซิร์ฟเวอร์ Figma ที่โหมด MCP ใช้ ข้อความพวกนี้ใช้ปลั๊กอิน Tudkum ตัดแทน · ใน Section “Login”'));
  // Nothing left to write: the line says which fonts and what to use instead.
  const lost = doc();
  for (const n of Object.values(lost.t)) Object.assign(n, { hasMissingFont: true, getRangeAllFontNames: () => [{ family: 'Thonburi', style: 'Regular' }] });
  lost.figma.loadFontAsync = async () => { throw new Error('could not be loaded'); };
  const LOST = ' · ข้าม 9 (ซ่อน/ล็อก 1, ผูก variable 1, ฟอนต์ Thonburi โหลดไม่ได้ 7)';
  assert.equal(mcp('seg', saveAs('lost.json', await lost.run(printed(mcp('code', link)).code))), `ตัดคำแล้ว 0 ข้อความ${LOST}${SERVER}${AT}\n`);
  assert.equal(mcp('seg', saveAs('lost.json', await lost.run(printed(mcp('code', link, 'restore')).code))), `เอาตัวตัดคำออกแล้ว 0 ข้อความ${LOST}${SERVER}${AT}\n`);

  // ---- Skip unchanged ----
  // A run marks each layer it found right or wrote right; a later run reads only the others. Checked: every
  // layer that can be written ends as Bridge mode would break it, and the counts are those of a full read.
  const okMark = n => n.getSharedPluginData('word_break', 'ok');
  const runOn = async (s, say = mcp) => {
    const st = printed(say('code', linkTo(s))), reads = await readAll(s, st.code), all = [...reads];
    return { line: await writeAll(s, st.id, all, say), reads, writes: all.slice(reads.length) };
  };
  const SKIPS = ['hidden', 'lao', 'auto', 'bound', 'latin', 'other'];
  const canWrite = s => [...IN_FLOW.map(k => s.t[k]), ...s.extra];
  const allRight = s => canWrite(s).every(n => n.characters === apply(n.characters));
  const SPARE = 'ข้อความสำรองไว้ก่อน';
  let mk = doc([apply(thai(7, 60)), thai(8, 60), SPARE]);
  let ran = await runOn(mk);
  assert.equal(ran.line, said([7, 2, 3]));
  assert.ok(allRight(mk) && canWrite(mk).every(okMark), 'every layer that can be written is right and marked');
  assert.ok(SKIPS.every(k => !okMark(mk.t[k])), 'no other layer is marked');
  // Nothing changed: one read of no text, no write, and the same totals as a full read.
  ran = await runOn(mk);
  assert.deepEqual([ran.reads.length, ran.reads[0].u.length, ran.reads[0].ok, ran.writes.length], [1, 0, 9, 0]);
  assert.ok(bytes(ran.reads[0]) < 400, `${bytes(ran.reads[0])} bytes`);
  assert.equal(ran.line, `ตัดคำแล้ว 0 ข้อความ · ถูกอยู่แล้ว 9${SKIPPED}${AT}\n`);
  // Edited since: words typed into one layer, a break moved by hand in another whose twin is right, an
  // instance reset (its text back to the main's, unbroken, the mark still there), a layer holding another
  // layer's mark over other text (an instance whose main changed), and a copy of a marked layer, mark and
  // all. A mark covers the layer's id too, so the copy is read again as well: five texts, the rest left out.
  const before = { ...mk.chars() }, plainNow = mk.t.plain.characters, at0 = plainNow.indexOf(Z);
  mk.t.far.characters += 'ครับผม';
  mk.t.plain.characters = plainNow.slice(0, at0) + plainNow[at0 + 1] + Z + plainNow.slice(at0 + 2);
  assert.equal(strip(mk.t.plain.characters), strip(plainNow));
  mk.t.korean.characters = TEXTS.korean;
  mk.extra[1].characters = thai(8, 60);
  mk.extra[1].setSharedPluginData('word_break', 'ok', okMark(mk.extra[0]));
  mk.extra[2].characters = mk.extra[0].characters;
  mk.extra[2].setSharedPluginData('word_break', 'ok', okMark(mk.extra[0]));
  ran = await runOn(mk);
  assert.deepEqual([ran.reads[0].u.length, ran.reads[0].ok, ran.writes.length], [5, 4, 1], 'only the edited layers and the copy are read');
  assert.equal(ran.line, said([4, 5, 3]));
  assert.ok(allRight(mk) && canWrite(mk).every(okMark));
  assert.deepEqual([mk.t.plain.characters, mk.t.twin.characters, mk.t.right.characters, mk.t.korean.characters], [before.plain, before.twin, before.right, before.korean]);
  assert.equal(mk.extra[1].characters, apply(thai(8, 60)));
  assert.notEqual(okMark(mk.extra[2]), okMark(mk.extra[0]), 'the copy has a mark of its own now');
  assert.equal((await runOn(mk)).reads[0].u.length, 0, 'and marked again');
  // Other rules (an update of the skill, another Node, no Node): nothing is left out, and seg answers a read
  // made under other rules with a line, never a write. The next run under the new rules that has something
  // to write marks every text for those, after which a run under the old reads everything again too.
  assert.equal(new Set([rules('a', 'b', 'node 1'), rules('a', 'b', 'node 2'), rules('a', 'c', 'node 1'), rules('d', 'b', 'node 1')]).size, 4);
  assert.match(rules('a'), /^[a-z0-9]{14}$/);
  const other = await mk.run(collectCode('AbCdEfGhIjKlMnOpQrStUv', [mk.login.id], 'wbrules1', 'otherrules'));
  assert.deepEqual([other.u.length, other.ok, other.layers], [7, undefined, 9], "every text, twins and the copy once");
  assert.match(seg([other], false, 'thisrules').line, /^skill ตัดคำเปลี่ยนรุ่นระหว่างทำ · ยังไม่ได้แก้ไฟล์/);
  mk.t.far.characters += 'ค่ะ';
  const otherW = await mk.run(seg([await mk.run(collectCode('K', [mk.login.id], 'wbrules2', 'otherrules'))], false, 'otherrules').code);
  assert.deepEqual([otherW.done, otherW.same, otherW.skip], [1, 8, 3]);
  assert.deepEqual([(await mk.run(collectCode('K', [mk.login.id], 'wbrules3', 'otherrules'))).u.length, (await runOn(mk)).reads[0].u.length], [0, 7]);
  // A break moved by hand between the read and the write, in a layer the read found right: the write
  // writes and marks nothing. Its key covers the exact characters, not only the text without breaks.
  const race = doc([apply(thai(9, 50))]), rs = printed(mcp('code', linkTo(race)));
  transcript(...(await readAll(race, rs.code)));
  const rw = printed(mcp('seg', rs.id)).code, rightNow = race.extra[0].characters, cut = rightNow.indexOf(Z);
  race.extra[0].characters = rightNow.slice(0, cut) + rightNow[cut + 1] + Z + rightNow.slice(cut + 2);
  const raced = { ...race.chars() };
  assert.match((await race.run(rw)).err, /this call wrote nothing/);
  assert.deepEqual([race.chars(), canWrite(race).some(okMark)], [raced, false]);
  // Out of time after every text: each write call leaves out nothing its own run marked, so the texts keep
  // their numbers from call to call; the next run reads nothing.
  const slow = doc([thai(11, 40), apply(thai(12, 40))]);
  let tick = 0;
  slow.now = () => (tick += 25000);
  ran = await runOn(slow);
  slow.now = null;
  assert.deepEqual([ran.writes.length, ran.line], [6, said([6, 2, 3])]);
  // The text right as it was at the end gets no write of its own, so no mark: read again next time, only cost.
  assert.ok(allRight(slow) && canWrite(slow).filter(n => !okMark(n)).every(n => n === slow.extra[1]));
  ran = await runOn(slow);
  assert.deepEqual([ran.reads[0].u.length, ran.writes.length, ran.line], [1, 0, `ตัดคำแล้ว 0 ข้อความ · ถูกอยู่แล้ว 8${SKIPPED}${AT}\n`]);
  // Two runs at once on one scope: the second write finds layers the first marked and writes nothing.
  const two = doc(), A = printed(mcp('code', linkTo(two))), B = printed(mcp('code', linkTo(two)));
  const readA = await readAll(two, A.code), readB = await readAll(two, B.code);
  transcript(...readA);
  const writeA = printed(mcp('seg', A.id)).code;
  transcript(...readB);
  const writeB = printed(mcp('seg', B.id)).code;
  assert.equal((await two.run(writeA)).done, 5);
  const afterA = { ...two.chars() };
  assert.match((await two.run(writeB)).err, /this call wrote nothing/);
  assert.deepEqual(two.chars(), afterA);
  // Restore takes every mark in scope off, restored or not, the layers no run reads (a mark left on a layer
  // since made Latin, or hidden) included. A mark outside the scope stays. A run after it reads everything.
  assert.ok(canWrite(mk).every(okMark));
  mk.t.latin.setSharedPluginData('word_break', 'ok', okMark(mk.t.right));
  mk.t.hidden.setSharedPluginData('word_break', 'ok', okMark(mk.t.right));
  mk.t.other.setSharedPluginData('word_break', 'ok', 'x');
  const rid = printed(mcp('code', linkTo(mk), 'restore'));
  const rdone = await readAll(mk, rid.code);
  assert.deepEqual([rdone.at(-1).done, [...canWrite(mk), ...SKIPS.map(k => mk.t[k])].filter(okMark).map(n => n.name)], [7, ['other']]);
  ran = await runOn(mk);
  assert.deepEqual([ran.reads[0].u.length, ran.reads[0].ok, ran.line], [7, undefined, said([7, 2, 3])]);
  assert.ok(allRight(mk) && canWrite(mk).every(okMark));
  // Bridge mode neither marks nor leaves out. A layer it writes changes, so the mark there no longer
  // matches and the next MCP run reads that layer; its restore takes the marks off as MCP mode's does.
  const marks = () => canWrite(mk).map(okMark);
  const marked = marks();
  mk.t.far.characters += 'นะ';
  assert.match(await wordBreak(['flow', 'Login'], mk.run), /^ตัดคำแล้ว 1 ข้อความ · ถูกอยู่แล้ว 8/);
  assert.deepEqual(marks(), marked, 'Bridge mode wrote no mark');
  assert.deepEqual([(await runOn(mk)).reads[0].u.length], [1]);
  assert.match(await wordBreak(['flow', 'Login', 'restore'], mk.run), /^เอาตัวตัดคำออกแล้ว 7 ข้อความ/);
  assert.deepEqual(marks().filter(Boolean), []);
  const plainDoc = doc([thai(13, 50)]);
  await wordBreak(['flow', 'Login'], plainDoc.run);
  assert.ok(allRight(plainDoc) && Object.values(plainDoc.t).concat(plainDoc.extra).every(n => !okMark(n)), 'Bridge mode marks nothing');
  // Random edits between runs (typed words, breaks taken out or moved by hand, another layer's text and mark
  // copied over, other text, now and then a restore): every layer that can be written ends as Bridge mode
  // breaks a twin of the scope, with Bridge mode's counts. Node only: the twin breaks by Node's rules.
  if (!mac) {
    let x = 11;
    const rnd = k => Math.floor(((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648) * k);
    const pool = Array.from({ length: 10 }, (_, i) => thai(40 + i, 20 + (i * 17) % 60));
    const fz = doc(Array.from({ length: 14 }, (_, i) => pool[i % pool.length]));
    const tally = [], counts = line => /ตัดคำแล้ว (\d+) ข้อความ(?: · ถูกอยู่แล้ว (\d+))?/.exec(line).slice(1).map(Number);
    for (let round = 0; round < 30; round++) {
      const ws = canWrite(fz);
      for (let e = rnd(4); e > 0; e--) {
        const n = ws[rnd(ws.length)], kind = rnd(5), c = n.characters, at = c.indexOf(Z);
        if (kind === 0) n.characters = c + WORDS[rnd(WORDS.length)];
        else if (kind === 1) n.characters = strip(c);
        else if (kind === 2) { const o = ws[rnd(ws.length)]; n.characters = o.characters; n.setSharedPluginData('word_break', 'ok', okMark(o)); }
        else if (kind === 3 && at > 0 && at + 2 < c.length) n.characters = c.slice(0, at) + c[at + 1] + Z + c.slice(at + 2);
        else n.characters = pool[rnd(pool.length)];
      }
      if (!rnd(6)) await readAll(fz, printed(run('code', linkTo(fz), 'restore')).code);
      const tw = doc(fz.extra.map(n => n.characters));
      for (const k of Object.keys(fz.t)) tw.t[k].characters = fz.t[k].characters;
      const bl = await wordBreak(['flow', 'Login'], tw.run), mr = await runOn(fz, run);
      assert.deepEqual([fz.chars(), fz.extra.map(n => n.characters), counts(mr.line)], [tw.chars(), tw.extra.map(n => n.characters), counts(bl)], `round ${round}`);
      tally.push([mr.reads[0].ok || 0, mr.reads[0].u.length, mr.writes.length]);
    }
    // Most layers were left out most of the time, and some runs still had something to write.
    assert.ok(tally.filter(t => t[0] >= 10).length >= 20 && tally.filter(t => t[2]).length >= 15, JSON.stringify(tally));
  }
  // ---- After every use_figma call, whatever it gave, seg answers ----
  // A session as Claude Code writes it: what word-break.sh printed first (a Bash result), then each use_figma
  // call, a tool_use holding the code the model sent and a tool_result with its id holding what came back: a
  // result, an err, or the tool's own error (text, is_error), which holds nothing of the run.
  const session = (first, ...made) => writeFileSync(join(projects, 's.jsonl'), [
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_0', content: `MCP mode\n${first}` }] } },
    ...made.flatMap(([code, res], k) => {
      const id = `toolu_${k + 1}`, thrown = typeof res === 'string';
      return [{ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'mcp__figma__use_figma', input: { fileKey: 'AbCdEfGhIjKlMnOpQrStUv', description: 'x', code } }] } },
        { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: thrown ? res : [{ type: 'text', text: JSON.stringify(res) }], ...(thrown ? { is_error: true } : {}) }] } }];
    })].map(m => JSON.stringify(m)).join('\n') + '\n');
  const THROWN = 'An unexpected error occurred.\nFigma Debug UUID: 00000000-0000-0000-0000-000000000000';
  const RESET = 'ECONNRESET: The socket connection was closed unexpectedly.';
  // One letter of the rows miscopied, as Haiku did with rows that repeat: the key refuses it.
  const miscopy = code => code.replace(/"rows":"([^"]*)"/, (m, r) => `"rows":"${r.replace(/[b-y]/, c => String.fromCharCode(c.charCodeAt(0) + 1))}"`);
  const KEY = '(โค้ดที่ส่งไปไม่ตรงกับที่ script พิมพ์ หรือข้อความใน Figma เปลี่ยน)', FIGMA = '(Figma ตอบ error)';
  const NOT_WRITTEN = why => `ยังไม่ได้ตัดคำ · เขียนตัวตัดคำลง Figma ไม่สำเร็จ 2 ครั้ง ${why} · สั่งตัดคำอีกครั้ง${AT}\n`;
  // A write that gave an error of its own, not the key's refusal, may have written some layers before it stopped.
  const MAYBE = why => `อาจตัดไปแล้วบางส่วน · เขียนตัวตัดคำลง Figma ไม่สำเร็จ 2 ครั้ง ${why} · สั่งตัดคำอีกครั้ง${AT}\n`;
  const writeOf = out => (assert.match(out, /^fileKey: AbCdEfGhIjKlMnOpQrStUv\ndescription: Word break writes break characters into the text layers\ncode:\n/), printed(out).code);

  // The write refused by the key: the same write printed again; it writes, and the line is as always.
  d = doc();
  let first0 = mcp('code', link);
  step = printed(first0);
  const r0 = await d.run(step.code);
  session(first0, [step.code, r0]);
  const w0 = writeOf(mcp('seg', step.id)), bad = miscopy(w0);
  assert.notEqual(bad, w0);
  const refused = await d.run(bad);
  assert.match(refused.err, /not copied exactly/);
  assert.deepEqual(d.chars(), TEXTS, 'a refused write writes nothing');
  session(first0, [step.code, r0], [bad, refused]);
  assert.equal(writeOf(mcp('seg', step.id)), w0, 'refused once: the same write again');
  const w0ok = await d.run(w0);
  session(first0, [step.code, r0], [bad, refused], [w0, w0ok]);
  assert.equal(mcp('seg', step.id), said([5, 1, 3]), 'the second try wrote: the line as always');
  assert.deepEqual(d.chars(), broken());
  // Refused twice, or the tool's own error twice (once by seg, once by the model on its own): the line says
  // nothing was written (refused) or that some may have been (an error), why, and to run again. Never a third try.
  d = doc();
  session(first0, [step.code, r0], [bad, await d.run(bad)], [bad, await d.run(bad)]);
  assert.equal(mcp('seg', step.id), NOT_WRITTEN(KEY));
  assert.deepEqual(d.chars(), TEXTS);
  session(first0, [step.code, r0], [w0, THROWN]);
  assert.equal(writeOf(mcp('seg', step.id)), w0, 'An unexpected error occurred: the write again');
  session(first0, [step.code, r0], [w0, THROWN], [w0, RESET]);
  assert.equal(mcp('seg', step.id), MAYBE(FIGMA));
  assert.equal(mcp('seg', step.id), MAYBE(FIGMA), 'seg run again changes nothing');
  // A refusal, then the tool's own error: the line gives the newest reason.
  session(first0, [step.code, r0], [bad, refused], [w0, RESET]);
  assert.equal(mcp('seg', step.id), MAYBE(FIGMA));
  // Calls of another run do not count.
  const otherRun = w0.replace(`"n":"${step.id}"`, '"n":"wbother1"');
  session(first0, [step.code, r0], [otherRun, THROWN], [otherRun, THROWN]);
  assert.equal(writeOf(mcp('seg', step.id)), w0);
  // Piped in, with no transcript of the run here: the results and the errors use_figma gave, one per line, in
  // order. Anything that is not a result of the run is a call that gave none (the Debug UUID under an error is
  // part of it).
  transcript();
  const pipeIn = (...lines) => mcp('seg', '-', { input: `${lines.join('\n')}\n` });
  assert.equal(writeOf(pipeIn(JSON.stringify(r0), THROWN)), w0);
  // An error, then the key's refusal: the call that gave the error may have written some, which the key then sees.
  assert.equal(pipeIn(JSON.stringify(r0), THROWN, JSON.stringify(refused)), MAYBE(KEY));
  assert.equal(writeOf(pipeIn(JSON.stringify(r0), THROWN, JSON.stringify(r0))), w0, 'a result after an error starts the count again');
  // Every shape a failed call can come back in counts, as the errors seen live ("Invalid sessionId", "Session
  // not found") that read as no error, a value whose message is a string, a value with no result in it and a
  // result cut short: the second try is the last, whatever the model pipes in, and never a third.
  const SHAPES = ['Invalid sessionId', 'Session not found', '{"message":"Invalid sessionId"}', '{"error":{"code":-32001,"message":"Session not found"}}',
    '[{"type":"text","text":"Session not found"}]', '{"isError":true,"content":[{"type":"text","text":"Session not found"}]}', '"done"', 'undefined',
    JSON.stringify(r0).slice(0, 80), `{"wb":2,"n":"${step.id}","done":`, '{"wb":2}', THROWN, RESET];
  const GAVE_UP = /^อาจตัดไปแล้วบางส่วน · เขียนตัวตัดคำลง Figma ไม่สำเร็จ 3 ครั้ง \(Figma ตอบ error\) · สั่งตัดคำอีกครั้ง · ใน Section “Login”\n$/;
  for (const [k, shape] of SHAPES.entries()) {
    const next = SHAPES[(k + 1) % SHAPES.length];
    assert.equal(writeOf(pipeIn(JSON.stringify(r0), shape)), w0, `once: ${shape}`);
    assert.equal(pipeIn(JSON.stringify(r0), shape, shape), MAYBE(FIGMA), `twice: ${shape}`);
    assert.equal(pipeIn(JSON.stringify(r0), shape, next), MAYBE(FIGMA), `${shape}, then ${next}`);
    assert.match(pipeIn(JSON.stringify(r0), shape, '', shape, shape), GAVE_UP, `three times: ${shape}`);
    assert.equal(writeOf(pipeIn(JSON.stringify(r0), shape, JSON.stringify(r0))), w0, `a result after ${shape}`);
  }
  // A result over several lines is one value; one that never parses counts once a line.
  assert.equal(writeOf(pipeIn(JSON.stringify(r0, null, 2))), w0);
  assert.equal(writeOf(pipeIn(JSON.stringify(r0, null, 2), JSON.stringify({ message: 'Invalid sessionId' }, null, 2))), w0);
  assert.equal(pipeIn(JSON.stringify(r0, null, 2), '{', '  "message": "Invalid', '{"wb":2'), 'อาจตัดไปแล้วบางส่วน · เขียนตัวตัดคำลง Figma ไม่สำเร็จ 3 ครั้ง (Figma ตอบ error) · สั่งตัดคำอีกครั้ง · ใน Section “Login”\n');

  // A text that says the same thing again and again has a row that repeats, which Haiku miscopied by a whole
  // repeat. The second try sends the repeat once as (run)k;, which writes the same as the full row.
  const SAID = 'กรุณาตรวจสอบชื่อผู้รับก่อนยืนยันทุกครั้ง โอนเงินผ่านพร้อมเพย์ได้ทันที ';
  d = doc([SAID.repeat(6)]);
  const rFirst0 = mcp('code', linkTo(d)), rId = printed(rFirst0).id, rRead = await d.run(printed(rFirst0).code);
  session(rFirst0, [printed(rFirst0).code, rRead]);
  const full = writeOf(mcp('seg', rId)), fullRows = /"rows":"[^"]*"/.exec(full)[0];
  assert.ok(!/[(;]/.test(fullRows), 'a first try goes as always');
  const period = /([a-z]{12,})\1{3,}/.exec(fullRows)[1], dropped = full.replace(period + period, period);
  const no = await d.run(dropped);
  assert.match(no.err, /not copied exactly/);
  session(rFirst0, [printed(rFirst0).code, rRead], [dropped, no]);
  const packedWrite = writeOf(mcp('seg', rId));
  assert.ok(packedWrite.length < full.length - 3 * period.length && /"rows":"[^"]*\([a-z0-9]+\)\d+;/.test(packedWrite), 'the second try packs the repeat');
  const packedDone = await d.run(packedWrite);
  assert.equal(packedDone.done, 6);
  assert.deepEqual(d.extra.map(n => n.characters), (await bridge([SAID.repeat(6)])).extra, 'and writes what Bridge mode writes');
  session(rFirst0, [printed(rFirst0).code, rRead], [dropped, no], [packedWrite, packedDone]);
  assert.equal(mcp('seg', rId), said([6, 1, 3]));
  // The packed try miscopied too: the line, no third try.
  const d2 = doc([SAID.repeat(6)]);
  session(rFirst0, [printed(rFirst0).code, rRead], [dropped, no], [miscopy(packedWrite), await d2.run(miscopy(packedWrite))]);
  assert.equal(mcp('seg', rId), NOT_WRITTEN(KEY));
  assert.deepEqual(d2.extra.map(n => n.characters), [SAID.repeat(6)]);

  // The first read gave no result: printed again as word-break.sh printed it, and a line after a second.
  session(first0, [step.code, RESET]);
  assert.equal(readOf(mcp('seg', step.id)), step.code);
  session(first0, [step.code, RESET], [step.code, THROWN]);
  assert.equal(mcp('seg', step.id), 'ยังไม่ได้ตัดคำ · อ่านข้อความจาก Figma ไม่สำเร็จ 2 ครั้ง (Figma ตอบ error) · สั่งตัดคำอีกครั้ง\n');
  // Errors a second call would only repeat: a line at once.
  const gone = collectCode('AbCdEfGhIjKlMnOpQrStUv', ['9:9'], step.id);
  session(first0, [gone, await d.run(gone)]);
  assert.equal(mcp('seg', step.id), 'ไม่เจอเลเยอร์ตามลิงก์ (node-id 9:9) · คลิกขวาที่ Section เลือก Copy link to selection แล้วส่งลิงก์ใหม่ · ยังไม่ได้แก้ไฟล์\n');
  const giant = doc([TEXTS.plain.repeat(900)]), giantFirst = mcp('code', linkTo(giant)), giantCode = printed(giantFirst).code;
  const giantParts = await readAll(giant, giantCode);
  assert.deepEqual(giantParts.map(r => !!r.err), [false, true], 'the five texts before it, then the err');
  session(giantFirst, ...giantParts.map((r, i) => [giantCode.replace('"from":0', `"from":${i ? giantParts[i - 1].next : 0}`), r]));
  assert.equal(mcp('seg', printed(giantFirst).id), 'มีเลเยอร์ที่ข้อความยาวเกินกว่าที่โหมด MCP อ่านได้ · ใช้ปลั๊กอิน Tudkum ตัดเลเยอร์นั้นแทน · ยังไม่ได้แก้ไฟล์\n');
  assert.equal(pipeIn('{"err":"no layer has node-id 9:9, copy the link again"}'), 'ไม่เจอเลเยอร์ตามลิงก์ (node-id 9:9) · คลิกขวาที่ Section เลือก Copy link to selection แล้วส่งลิงก์ใหม่ · ยังไม่ได้แก้ไฟล์\n');
  assert.equal(pipeIn(RESET), 'หาผลที่ Figma ส่งกลับมาไม่เจอ · ยังไม่ได้แก้ไฟล์ ลองสั่งใหม่\n', 'piped with no result at all');
  // Such an error after the run already changed some texts says how many, not that the file is as it was.
  {
    const skip0 = { hidden: 0, variable: 0, font: 0, lang: 0 }, LOST = { ok: false, err: 'no layer has node-id 1:1, copy the link again' };
    const read = { wb: 1, n: 'wblost1', fk: 'K', ids: ['1:1'], v: 'V', f: 0, h: 1, layers: 3, label: 'Login', t: ['SECTION'], skip: skip0, u: ['สวัสดีครับยินดีต้อนรับ', 'ขอบคุณที่ใช้บริการ', 'กรุณาลองใหม่อีกครั้ง'] };
    const part = { wb: 2, n: 'wblost1', done: 1, same: 0, skip: 0, upto: 1, more: true };
    const NODE = 'ไม่เจอเลเยอร์ตามลิงก์ (node-id 1:1) · คลิกขวาที่ Section เลือก Copy link to selection แล้วส่งลิงก์ใหม่ · ';
    assert.equal(seg([read, part], false, 'V', { tries: [{ ok: true }, { ok: true }, LOST] }).line, `${NODE}แก้ไปแล้ว 1 ข้อความ`);
    assert.equal(seg([read], false, 'V', { tries: [{ ok: true }, LOST] }).line, `${NODE}ยังไม่ได้แก้ไฟล์`);
    const back = { wb: 3, n: 'wblost2', f: 0, label: 'Login', t: ['SECTION'], skip: skip0, done: 2, font: 0, other: 0, changed: 0, failed: 0, more: true, next: 4 };
    assert.equal(seg([back], false, 'V', { tries: [{ ok: true }, LOST] }).line, `${NODE}แก้ไปแล้ว 2 ข้อความ`);
    // A restore that could not reach some layers again, or changed a list, says so.
    assert.equal(seg([{ ...back, more: false, next: undefined, changed: 1, failed: 2 }]).line,
      'เอาตัวตัดคำออกแล้ว 2 ข้อความ · ข้าม 3 (ข้อความเปลี่ยนระหว่างทำ 1, แก้ไม่สำเร็จ 2) · ใน Section “Login”');
  }

  // A read part that failed: that part again, then on as always. Every write gets its own second try, and
  // after a write wrote some, the line after two failures says how many.
  d = doc();
  clock = 0;
  d.now = () => (clock += 25000);
  const small0 = step.code.replace('"max":45000', '"max":380'), p0 = await d.run(small0);
  const p1code = small0.replace('"from":0', `"from":${p0.next}`);
  const made = [[small0, p0], [p1code, THROWN]];
  session(first0, ...made);
  const p1again = readOf(mcp('seg', step.id));
  assert.equal(p1again, partAt(p0.next));
  made.push([p1again, await d.run(p1again)]);
  session(first0, ...made);
  const wa = writeOf(mcp('seg', step.id));
  made.push([wa, await d.run(wa)]);
  assert.deepEqual([made.at(-1)[1].done, made.at(-1)[1].more], [2, true]);
  session(first0, ...made);
  const wb = writeOf(mcp('seg', step.id));
  assert.notEqual(wb, wa);
  made.push([wb, RESET]);
  session(first0, ...made);
  assert.equal(writeOf(mcp('seg', step.id)), wb, 'the second write gets its own second try');
  made.push([wb, await d.run(wb)]);
  session(first0, ...made);
  const wc = writeOf(mcp('seg', step.id));
  made.push([wc, THROWN], [wc, THROWN]);
  session(first0, ...made);
  assert.equal(mcp('seg', step.id), `ตัดคำไปแล้ว 2 ข้อความ ที่เหลืออาจตัดไปแล้วบางส่วน · เขียนตัวตัดคำลง Figma ไม่สำเร็จ 2 ครั้ง ${FIGMA} · สั่งตัดคำอีกครั้งเพื่อทำต่อ${AT}\n`);
  d.now = null;

  // A restore part that failed: printed again from the run's first call, which is all that knows the ids.
  d = doc();
  await wordBreak(['flow', 'Login'], d.run);
  const rFirst = mcp('code', link, 'restore'), rStep = printed(rFirst);
  session(rFirst, [rStep.code, THROWN]);
  let rOut = mcp('seg', rStep.id);
  assert.match(rOut, /^fileKey: AbCdEfGhIjKlMnOpQrStUv\ndescription: Word break takes the break characters out of the text layers\ncode:\n/);
  assert.equal(printed(rOut).code, rStep.code);
  session(rFirst, [rStep.code, THROWN], [rStep.code, RESET]);
  assert.equal(mcp('seg', rStep.id), 'ยังไม่ได้เอาตัวตัดคำออก · Figma ตอบ error 2 ครั้ง · สั่งเอาตัดคำออกอีกครั้ง\n');
  ticks = 0;
  d.now = () => (ticks += 7000);
  const rp0 = await d.run(rStep.code), rp1 = rStep.code.replace('"from":0', `"from":${rp0.next}`);
  session(rFirst, [rStep.code, rp0], [rp1, RESET]);
  rOut = mcp('seg', rStep.id);
  assert.equal(printed(rOut).code, rp1, 'the part that failed, again');
  const rDone = await readAll(d, rp1);
  d.now = null;
  session(rFirst, [rStep.code, rp0], [rp1, RESET], ...rDone.map(r => [rp1, r]));
  assert.equal(mcp('seg', rStep.id), RESTORED);
  assert.deepEqual(d.chars(), TEXTS);

  rmSync(tmp, { recursive: true, force: true });
  console.log(`${how}: ok (code the model copies: read ${collectSize} characters a part, write ${applySize - rows.length} + ${rows.length} for this flow, restore ${restoreSize};`,
    `1,660 layers: ${bigParts.length} reads of ${bigParts.map(bytes).join(' and ')} bytes, one write of ${bigWrite.length} characters, rows ${bigRows.length}; run again: 1 read of ${bytes(again[0])} bytes)`);
}
await mcpMode(node, 'mcp mode');

// ---- Layers Figma rebuilds while the skill writes ----
// A write into an instance can make Figma rebuild other layers of it under new ids, the one written too (a
// real flow nobody had edited since its nested instances' components changed). The old node then throws on
// every read and its id finds nothing. card(d, from): an instance in the frame of d whose layers from
// `from` on are rebuilt the first time any of its layers is written to.
const CARD = [TEXTS.plain, 'ยินดีต้อนรับครับ', 'กรุณาตรวจสอบข้อมูลก่อนยืนยัน', 'ยอดเงินคงเหลือในบัญชี'];
function card(d, from) {
  const inst = { id: '7:1', type: 'INSTANCE', name: 'Card', removed: false, visible: true, locked: false, parent: d.frame, children: [], rebuilt: 0 };
  inst.findAllWithCriteria = function ({ types }) { return this.children.filter(c => types.includes(c.type)); };
  const ids = {};
  const make = (k, chars, data = {}) => {
    const n = { id: `I7:1;${inst.rebuilt}:${k}`, type: 'TEXT', name: `card ${k}`, removed: false, visible: true, locked: false, textAutoResize: 'HEIGHT', boundVariables: {}, hasMissingFont: false, parent: inst, chars, data };
    const live = () => { if (n.dead) throw new Error(`in get_characters: The node with id "${n.id}" does not exist`); };
    Object.defineProperty(n, 'characters', { get() { live(); return n.chars; } });
    Object.assign(n, {
      getRangeAllFontNames() { live(); return [{ family: 'X', style: 'Regular' }]; },
      insertCharacters(i, s) { live(); n.chars = n.chars.slice(0, i) + s + n.chars.slice(i); touch(); },
      deleteCharacters(a, b) { live(); n.chars = n.chars.slice(0, a) + n.chars.slice(b); touch(); },
      getSharedPluginData(ns, key) { live(); return n.data[`${ns}/${key}`] || ''; },
      setSharedPluginData(ns, key, v) { live(); n.data[`${ns}/${key}`] = v; touch(); },
    });
    return (ids[n.id] = n);
  };
  const touch = () => {
    if (inst.rebuilt) return;
    inst.rebuilt++;
    for (let k = from; k < inst.children.length; k++) {
      const old = inst.children[k];
      old.dead = true;
      inst.children[k] = make(k, old.chars, { ...old.data });
    }
  };
  inst.children = CARD.map((t, k) => make(k, t));
  d.frame.children.push(inst);
  const byId = d.figma.getNodeByIdAsync;
  d.figma.getNodeByIdAsync = async id => (id === inst.id ? inst : ids[id] ? (ids[id].dead ? null : ids[id]) : byId(id));
  return inst;
}
const cardRight = inst => inst.children.map(n => n.chars === apply(CARD[n.name.slice(5)]) && !n.dead);
for (const from of [1, 0]) {
  // Bridge mode: a layer whose id went is found again by where it is in its instance.
  d = doc();
  let inst = card(d, from);
  assert.equal(await wordBreak(['flow', 'Login'], d.run), `ตัดคำแล้ว 9 ข้อความ · ถูกอยู่แล้ว 1${SKIPPED} · Login · Demo file`, `rebuilt from ${from}`);
  assert.deepEqual([inst.rebuilt, cardRight(inst), d.chars()], [1, [true, true, true, true], broken()]);
  assert.deepEqual(inst.children.map(n => n.data['word_break/original']), CARD, 'the original is kept on the rebuilt layer');
  assert.equal(await wordBreak(['flow', 'Login', 'restore'], d.run), `เอาตัวตัดคำออกแล้ว 9 ข้อความ · ข้าม 4 (ซ่อน/ล็อก 1, ผูก variable 1, ลาว/เขมร ใช้ปลั๊กอินแทน 1, ไม่ได้ตัดด้วย skill นี้ 1) · Login · Demo file`);
  assert.deepEqual(inst.children.map(n => n.chars), CARD);
  // MCP mode: the layers of that instance are swapped for the rebuilt ones in the call's list.
  d = doc();
  inst = card(d, from);
  const read = await d.run(collectCode('k', [d.login.id], 'wbcard1'));
  const step = seg([read]);
  assert.ok(step.code, 'a write');
  const wrote = await d.run(step.code);
  assert.deepEqual([wrote.done, wrote.same, wrote.skip, wrote.more], [9, 1, 3, undefined], `rebuilt from ${from}`);
  assert.deepEqual([inst.rebuilt, cardRight(inst), d.chars()], [1, [true, true, true, true], broken()]);
  assert.equal(seg([read, wrote]).line, 'ตัดคำแล้ว 9 ข้อความ · ถูกอยู่แล้ว 1 · ข้าม 3 · ใน Section “Login”');
  // With skip-unchanged marks, a mark is a write too, and in a card whose texts are right already it is the
  // only one. Each mark lands on the layer as it is after the rebuild, so the next run leaves them all out.
  for (const right of [false, true]) {
    d = doc();
    inst = card(d, from);
    if (right) for (const n of inst.children) n.chars = apply(n.chars);
    const readV = await d.run(collectCode('k', [d.login.id], 'wbcard3', 'rules1'));
    const wroteV = await d.run(seg([readV], false, 'rules1').code);
    assert.deepEqual([wroteV.done, wroteV.same, wroteV.skip, inst.rebuilt, cardRight(inst)], [right ? 5 : 9, right ? 5 : 1, 3, 1, [true, true, true, true]], `marks, rebuilt from ${from}`);
    const again = await d.run(collectCode('k', [d.login.id], 'wbcard4', 'rules1'));
    assert.deepEqual([again.u.length, again.ok], [0, 10], `every layer marked where it is now, rebuilt from ${from}`);
  }
  // A restore that rebuilds them finds them again too.
  d = doc();
  inst = card(d, from);
  for (const n of inst.children) { n.chars = apply(n.chars); n.data['word_break/original'] = strip(n.chars); }
  const back = await d.run(restoreCode([d.login.id], 'wbcard2'));
  assert.deepEqual([back.done, inst.rebuilt, inst.children.map(n => n.chars)], [4, 1, CARD]);
}
console.log('layers rebuilt mid-write: ok');

// A long layer with many breaks: each edit costs Figma about as long as the layer is, so it is written a
// style run at a time. Every character and break ends with the style it gets one character at a time.
// styled(n, style): n keeps a style per character as Figma does: an inserted character takes the style of
// the one before it ('BEFORE', the default) or after it ('AFTER'). runs: whether it reports its runs.
const styled = (n, style, runs) => {
  n.styles = Array.from({ length: n.characters.length }, (_, i) => style(i));
  n.edits = 0;
  n.insertCharacters = function (i, s, use = 'BEFORE') {
    this.characters = this.characters.slice(0, i) + s + this.characters.slice(i);
    this.styles.splice(i, 0, ...Array(s.length).fill(this.styles[use === 'AFTER' ? i : i - 1]));
    this.edits++;
  };
  n.deleteCharacters = function (a, b) { this.characters = this.characters.slice(0, a) + this.characters.slice(b); this.styles.splice(a, b - a); this.edits++; };
  if (runs) n.getStyledTextSegments = function () {
    const out = [];
    for (let i = 0, j; i < this.characters.length; i = j) {
      for (j = i; j < this.characters.length && this.styles[j] === this.styles[i];) j++;
      out.push({ characters: this.characters.slice(i, j), start: i, end: j });
    }
    return out;
  };
};
// An author's break first, in a style of its own, then three runs, one starting right where a break goes.
const LONG = `${Z}${thai(7, 3000)}`, cut = breakPoints(strip(LONG)).find(p => p.index > 1200).index + 1;
const look = i => (i === 0 ? 'c' : i < 1000 ? 'a' : i < cut ? 'b' : 'a');
const twins = [];
for (const runs of [false, true]) {
  const t = doc([LONG]), n = t.extra[0];
  styled(n, look, runs);
  t.page.selection = [n];
  assert.equal(await wordBreak(['sel'], t.run), 'ตัดคำแล้ว 1 ข้อความ · extra 0 · Demo file');
  const wrote = { chars: n.characters, styles: n.styles.join(''), edits: n.edits };
  n.edits = 0;
  assert.match(await wordBreak(['sel', 'restore'], t.run), /^เอาตัวตัดคำออกแล้ว 1 ข้อความ/);
  twins.push({ wrote, back: { chars: n.characters, styles: n.styles.join(''), edits: n.edits } });
}
const [one, runs] = twins;
assert.equal(one.wrote.chars, apply(strip(LONG)));
assert.equal(one.back.chars, LONG, 'restore brings the author\'s break back');
assert.deepEqual([runs.wrote.chars, runs.wrote.styles, runs.back.chars, runs.back.styles], [one.wrote.chars, one.wrote.styles, one.back.chars, one.back.styles],
  'a run at a time ends as one character at a time does');
assert.ok(one.wrote.edits > 400 && runs.wrote.edits <= 8 && runs.back.edits <= 8, `edits: ${one.wrote.edits} and ${runs.wrote.edits}, restore ${runs.back.edits}`);
console.log(`long layer a run at a time: ok (${one.wrote.edits} edits one at a time, ${runs.wrote.edits} by runs)`);

// Lists and indents belong to lines. listed(n, style, props, newLine) keeps them as Figma was seen to keep them
// (props(k) for line k, as 'U1': UNORDERED, indent 1): each line end holds those of the line after it, the
// first line's are kept apart, and a character put in, a line end too, copies what the character it takes its
// style from holds. This fits all that was seen live when a run of list items was put in again whole at the
// start of the next line, as this skill once did: the bullet of the last item went (UNORDERED 1 to NONE 0, ORDERED
// 2 to NONE 0), the first item and the lines around kept theirs. newLine 'plain': every line end put in holds
// none, as no Figma seen so far does, to check that such a loss is caught.
const KINDS = { U: 'UNORDERED', O: 'ORDERED', N: 'NONE' };
const listed = (n, style, props, newLine = 'figma') => {
  styled(n, style, true);
  let k = 0;
  n.pa = [...n.characters].map(c => (c === '\n' ? props(++k) : props(k)));
  n.first = props(0);
  // What the line that holds character j has.
  const line = j => { const p = n.characters.lastIndexOf('\n', j - 1); return p < 0 ? n.first : n.pa[p]; };
  const put = n.insertCharacters, cut = n.deleteCharacters;
  n.insertCharacters = function (i, s, use = 'BEFORE') {
    const copy = this.pa[use === 'AFTER' && i < this.pa.length ? i : Math.max(i - 1, 0)];
    put.call(this, i, s, use);
    this.pa.splice(i, 0, ...[...s].map(c => (c === '\n' && newLine === 'plain' ? 'N0' : copy)));
  };
  n.deleteCharacters = function (a, b) { cut.call(this, a, b); this.pa.splice(a, b - a); };
  n.getStyledTextSegments = function (fields) {
    const own = fields.some(f => f !== 'listOptions' && f !== 'indentation'), key = j => `${own ? this.styles[j] : ''}/${line(j)}`, out = [];
    for (let i = 0, j; i < this.characters.length; i = j) {
      for (j = i; j < this.characters.length && key(j) === key(i);) j++;
      out.push({ characters: this.characters.slice(i, j), start: i, end: j, listOptions: { type: KINDS[line(i)[0]] }, indentation: +line(i).slice(1) });
    }
    return out;
  };
  // Each line's first characters without breaks, and its list and indent.
  n.lines = () => {
    const c = n.characters, out = [];
    for (let a = 0; ; ) { const e = c.indexOf('\n', a); out.push(`${strip(c.slice(a, e < 0 ? c.length : e)).slice(0, 6)} ${line(a)}`); if (e < 0) return out; a = e + 1; }
  };
};
// A terms page: a line, three bullets (one with an author's break in it), a line with a bold word, two numbered
// items, a last line. Long enough to go a run at a time.
const TERMS = [thai(21, 600), thai(22, 400), `${thai(23, 200)}${Z}${thai(24, 200)}`, thai(25, 400), `${thai(26, 300)}ตัวหนา${thai(27, 300)}`, thai(28, 400), thai(29, 400), thai(30, 500)];
const TERMS_LOOK = ['N0', 'U1', 'U1', 'U1', 'N0', 'O2', 'O2', 'N0'];
const termsText = TERMS.join('\n'), bold = termsText.indexOf('ตัวหนา');
const termsStyle = i => (i >= bold && i < bold + 6 ? 'b' : 'a');
const startLines = TERMS.map((t, j) => `${strip(t).slice(0, 6)} ${TERMS_LOOK[j]}`);
// The old way, a run put in again whole, under listed: the control that shows the fake sees the loss.
{
  const t = doc([termsText]), n = t.extra[0];
  listed(n, termsStyle, k => TERMS_LOOK[k]);
  const want = apply(strip(termsText)), at = [];
  for (let i = 0; i < want.length; i++) if (strip(want[i])) at.push(i);
  at.push(want.length);
  const runs = n.getStyledTextSegments(['fontName', 'listOptions']);
  let s = 0;
  const from = runs.map(g => { const f = s; s += strip(g.characters).length; return f; });
  for (let r = runs.length - 1; r >= 0; r--) {
    const g = runs[r], end = from[r] + strip(g.characters).length;
    n.insertCharacters(g.end, want.slice(r ? at[from[r]] : 0, at[end]), 'BEFORE');
    n.deleteCharacters(g.start, g.end);
  }
  assert.equal(n.characters, want);
  assert.deepEqual(n.lines().map(l => l.slice(-2)), ['N0', 'U1', 'N0', 'N0', 'N0', 'O2', 'N0', 'N0'], 'whole runs: every bullet but the first goes, and the last number');
}
const listTwins = [];
for (const runs of [false, true]) {
  const t = doc([termsText]), n = t.extra[0];
  listed(n, termsStyle, k => TERMS_LOOK[k]);
  // The twin that goes one character at a time: Figma will not give it the runs.
  if (!runs) { const segs = n.getStyledTextSegments; n.getStyledTextSegments = function (f) { if (f.length > 2) throw new Error('no'); return segs.call(this, f); }; }
  t.page.selection = [n];
  assert.deepEqual(n.lines(), startLines);
  assert.equal(await wordBreak(['sel'], t.run), 'ตัดคำแล้ว 1 ข้อความ · extra 0 · Demo file', `runs ${runs}`);
  const wrote = { chars: n.characters, styles: n.styles.join(''), lines: n.lines(), edits: n.edits };
  n.edits = 0;
  assert.equal(await wordBreak(['sel', 'restore'], t.run), 'เอาตัวตัดคำออกแล้ว 1 ข้อความ · extra 0 · Demo file');
  listTwins.push({ wrote, back: { chars: n.characters, styles: n.styles.join(''), lines: n.lines(), edits: n.edits } });
}
{
  const [one, runs] = listTwins;
  assert.equal(one.wrote.chars, apply(strip(termsText)));
  assert.equal(one.back.chars, termsText, 'restore brings the author\'s break back');
  for (const k of ['wrote', 'back']) {
    assert.deepEqual(runs[k].lines, startLines, `${k}: every line keeps its list and indent`);
    assert.deepEqual([runs[k].chars, runs[k].styles], [one[k].chars, one[k].styles], `${k}: a run at a time ends as one character at a time does`);
  }
  assert.ok(one.wrote.edits > 400 && runs.wrote.edits <= 30 && runs.back.edits <= 30, `edits: ${one.wrote.edits} and ${runs.wrote.edits}, restore ${runs.back.edits}`);
}
// MCP mode keeps them too, and a write that changed a list anyway (here every line end put in gets none) is not
// done: counted as skipped and not marked, so the next run reads it again.
for (const newLine of ['figma', 'plain']) {
  const t = doc([termsText]), n = t.extra[0];
  listed(n, termsStyle, k => TERMS_LOOK[k], newLine);
  const read = await t.run(collectCode('k', [n.id], 'wblist1', 'rules1'));
  const wrote = await t.run(seg([read], false, 'rules1').code);
  const ok = newLine === 'figma';
  assert.deepEqual([wrote.done, wrote.skip, n.characters === apply(strip(termsText)), n.lines().join() === startLines.join(), !!n.getSharedPluginData('word_break', 'ok')], [+ok, +!ok, true, ok, ok], newLine);
  assert.equal(seg([read, wrote], false, 'rules1').line, `ตัดคำแล้ว ${+ok} ข้อความ${ok ? '' : ' · ข้าม 1'} · ในเลเยอร์ “extra 0”`);
  if (ok) continue;
  // Bridge mode says why. So does a restore, which keeps the original for another try.
  const b = doc([termsText, apply(strip(termsText))]), [m, r] = b.extra;
  listed(m, termsStyle, k => TERMS_LOOK[k], newLine);
  listed(r, () => 'a', k => TERMS_LOOK[k], newLine);
  r.setSharedPluginData('word_break', 'original', termsText);
  b.page.selection = [m];
  assert.equal(await wordBreak(['sel'], b.run), 'ตัดคำแล้ว 0 ข้อความ · ข้าม 1 (แก้ไม่สำเร็จ 1) · extra 0 · Demo file');
  b.page.selection = [r];
  assert.equal(await wordBreak(['sel', 'restore'], b.run), 'เอาตัวตัดคำออกแล้ว 0 ข้อความ · ข้าม 1 (แก้ไม่สำเร็จ 1) · extra 1 · Demo file');
  assert.equal(r.getSharedPluginData('word_break', 'original'), termsText);
}
console.log(`long layer with lists: ok (${listTwins[0].wrote.edits} edits one at a time, ${listTwins[1].wrote.edits} by pieces, every line keeps its list and indent)`);

// ---- Without Node ----
if (process.platform !== 'darwin') console.log('no-node: skipped (not macOS)');
else {
  const BARE = '/usr/bin:/bin';
  assert.throws(() => execFileSync('/bin/sh', ['-c', 'command -v node'], { env: { PATH: BARE } }), `node is not on PATH=${BARE}`);
  const sh = (args, env = {}, input) => {
    const r = spawnSync('/bin/sh', [join(scripts, 'word-break.sh'), ...args], { encoding: 'utf8', input, env: { ...process.env, ...env, PATH: BARE } });
    assert.deepEqual([r.status, r.stderr], [0, ''], args.join(' '));
    assert.match(r.stdout, /[^\n]\n$/, 'one newline at the end');
    return r.stdout;
  };
  // mcp.mjs code <link> is word-break.sh mcp <link>, which puts MCP mode before the call.
  await mcpMode(env => (cmd, ...args) => {
    const input = stdin(args);
    if (cmd !== 'code') return sh([cmd, ...args], env, input);
    const out = sh(['mcp', ...args], env);
    return out.startsWith('MCP mode\n') ? out.slice(9) : out;
  }, 'mcp mode without Node', true);
  assert.deepEqual(logs[1], logs[0], 'every line and every code is what Node prints');
  console.log(`no-node, same as Node: ok (${logs[0].length} outputs)`);

  const LINK = 'https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv/Demo-file?node-id=12-345';
  const tmp = mkdtempSync(join(tmpdir(), 'word-break-test-'));
  // Node as the skill runs once installed: no esbuild nearby, and no figma-console under HOME, so a link goes
  // straight to MCP mode.
  const away = join(tmp, 'scripts');
  cpSync(scripts, away, { recursive: true });
  const exec = promisify(execFile);
  const same = async (args, want, env = {}) => {
    const ran = exec(process.execPath, [join(away, args[0] === 'seg' ? 'mcp.mjs' : 'word-break.mjs'), ...args], { env: { ...process.env, HOME: tmp, ...env } });
    const out = sh(args, env);
    assert.match(out, want, args.join(' '));
    assert.equal(unid(out), unid((await ran).stdout), args.join(' '));
  };
  const f = doc();
  const result = await f.run(collectCode('AbCdEfGhIjKlMnOpQrStUv', [f.login.id], 'wbfixture1'));
  const file = join(tmp, 'collect.json');
  writeFileSync(file, JSON.stringify([{ type: 'text', text: JSON.stringify(result) }]));
  // A subagent's transcript a few folders down, longer than the 2 MiB seg reads from its end, so that read
  // starts inside a Thai character.
  const deep = join(tmp, 'projects', '-demo', 'session', 'subagents');
  mkdirSync(deep, { recursive: true });
  let end = `"}\n${JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: [{ type: 'text', text: JSON.stringify(result) }] }] } })}\n`;
  if ((2 ** 21 - Buffer.byteLength(end)) % 3 === 0) end = ` ${end}`;
  writeFileSync(join(deep, 'agent-1.jsonl'), `{"type":"user","message":"${'ก'.repeat(2 ** 20)}${end}`);
  const WRITE = /^fileKey: AbCdEfGhIjKlMnOpQrStUv\ndescription: Word break writes/;
  // The run's transcript with six other sessions' written after it, as when several run at once: still found.
  const busy = join(tmp, 'busy', '-demo');
  mkdirSync(busy, { recursive: true });
  writeFileSync(join(busy, 'run.jsonl'), `${JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: [{ type: 'text', text: JSON.stringify(result) }] }] } })}\n`);
  utimesSync(join(busy, 'run.jsonl'), new Date(Date.now() - 60000), new Date(Date.now() - 60000));
  for (let k = 0; k < 6; k++) writeFileSync(join(busy, `other${k}.jsonl`), '{"type":"user","message":"hi"}\n');
  await Promise.all([
    same([LINK], /^MCP mode\nid: wb[a-z0-9]+\nfileKey: AbCdEfGhIjKlMnOpQrStUv\ndescription: Word break reads/),
    same([LINK, 'restore'], /^MCP mode\nid: wb[a-z0-9]+\nfileKey: AbCdEfGhIjKlMnOpQrStUv\ndescription: Word break takes/),
    same([LINK, 'dry'], /^dry /),
    same(['https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv/Demo-file'], /^ต้องใช้ลิงก์/),
    same(['seg', file], WRITE),
    same(['seg', 'wbfixture1'], WRITE, { WORD_BREAK_TRANSCRIPTS: join(tmp, 'projects') }),
    same(['seg', 'wbnowhere1'], /^pipe: /, { WORD_BREAK_TRANSCRIPTS: join(tmp, 'nowhere') }),
    same(['seg', 'wbfixture1'], WRITE, { WORD_BREAK_TRANSCRIPTS: join(tmp, 'busy') }),
    // Claude Code keeps its transcripts under CLAUDE_CONFIG_DIR when that is set.
    same(['seg', 'wbfixture1'], WRITE, { CLAUDE_CONFIG_DIR: tmp, WORD_BREAK_TRANSCRIPTS: '' }),
  ]);
  console.log('no-node, same as Node installed: ok');

  // Without Node, a text already broken at least where macOS's dictionary would break it is right as it is:
  // ของ|คุณ (macOS keeps ของคุณ whole), and ข้อ|ความ, which dictionaries do not all split.
  const pre = { wb: 1, n: 'wbmac1', fk: 'K', ids: ['1:1'], f: 0, h: 0, layers: 2, label: 'Login', skip: { hidden: 0, variable: 0, font: 0, lang: 0 }, u: [`ของ${Z}คุณ`, `ข้อ${Z}ความ`] };
  assert.equal(sh(['seg', '-'], {}, JSON.stringify(pre)), 'ตัดคำแล้ว 0 ข้อความ · ถูกอยู่แล้ว 2 · ใน “Login”\n', 'a result without t: the name only');
  // But only breaks between two graphemes count, and only for a text no other layer holds in another form.
  // The review's cases, a wrong break first and then a right twin, an unbroken one or none: ต|้อน (a letter cut
  // from its tone mark) is mended, and ข้อ|มูล (inside a word) goes to no twin. Without Node it ends as with Node,
  // but for ข้อ|มูล on its own, which holds every break macOS would place and is left as it is.
  const ends = async (say, more) => {
    const e = doc(more), out = say(JSON.stringify(await e.run(collectCode('K', [e.login.id], 'wbheld1'))));
    const r = await e.run(out.slice(out.indexOf('code:\n') + 6).trimEnd());
    return [e.extra.map(n => n.characters), [r.done, r.same, r.skip]];
  };
  const viaNode = input => execFileSync(process.execPath, [join(scripts, 'mcp.mjs'), 'seg', '-'], { encoding: 'utf8', input });
  for (const [base, word, cut] of [['ยินดีต้อนรับ', 'ต้อน', 1], ['กรุณาตรวจสอบข้อมูล', 'ข้อมูล', 3]]) {
    const right = apply(base), wrong = right.replace(word, word.slice(0, cut) + Z + word.slice(cut));
    for (const more of [[wrong, right], [wrong, base], [wrong]]) {
      const [withNode, without] = [await ends(viaNode, more), await ends(input => sh(['seg', '-'], {}, input), more)];
      const why = `${base}: ${more.map(t => t.replace(/\u200B/g, '|')).join(' and ')}`;
      if (word === 'ข้อมูล' && more.length === 1) assert.deepEqual(without, [[wrong], [5, 2, 3]], why);
      else assert.deepEqual([without, without[0].includes(wrong)], [withNode, false], why);
    }
  }
  console.log('no-node, broken already: ok');

  const NO_LINK = 'เครื่องนี้ไม่มี Node เลยสั่งได้แค่ด้วยลิงก์ Figma · คลิกขวาที่ Section เลือก Copy link to selection แล้วส่งลิงก์มา หรือลง Node 20 ขึ้นไป จะได้ตัดสิ่งที่เลือก ชื่อ Section หรือทั้งหน้าได้';
  for (const args of [['sel'], ['flow', 'X'], ['page']]) assert.equal(sh(args), `${NO_LINK}\n`, args.join(' '));
  console.log('no-node, no link: ok');

  const withNode = { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH}` };
  const both = (dir, js, args) => Promise.all([
    exec('/bin/sh', [join(dir, 'word-break.sh'), ...args], { env: withNode }),
    exec(process.execPath, [join(dir, js), ...args]),
  ]).then(([a, b]) => assert.equal(unid(a.stdout), unid(b.stdout), args.join(' ')));
  // With Node there, word-break.sh runs it: only Node looks for figma-console.
  const sel = await exec('/bin/sh', [join(scripts, 'word-break.sh'), 'sel'], { env: { ...withNode, HOME: tmp } });
  assert.equal(sel.stdout, 'ไม่เจอ figma-console ในเครื่องนี้ · คลิกขวาที่ Section เลือก Copy link to selection แล้วส่งลิงก์มาแทน\n');
  await Promise.all([
    both(away, 'word-break.mjs', ['mcp', LINK]),
    both(scripts, 'word-break.mjs', ['mcp', LINK, 'restore']),
    both(scripts, 'mcp.mjs', ['seg', file]),
  ]);
  rmSync(tmp, { recursive: true, force: true });
  console.log('word-break.sh with Node: ok');
}

// ---- The fork's agent ----
// SKILL.md forks into the plugin's light agent, which Claude Code names <plugin>:<agent>. A copy install has no
// such agent and falls back to general-purpose; a wrong name here would do that for plugin installs too.
{
  // Frontmatter as YAML reads it, one key: value a line. A plain value with ": " or " #" in it is not YAML, so a
  // strict parser refuses the whole skill: such a value goes in double quotes, which JSON reads the same way.
  const front = f => Object.fromEntries((/^---\n([\s\S]*?)\n---\n/.exec(readFileSync(here(f), 'utf8'))[1]).split('\n').map(l => {
    const k = l.slice(0, l.indexOf(':')), v = l.slice(l.indexOf(':') + 1).trim();
    assert.match(k, /^[a-zA-Z-]+$/, `${f}: ${l}`);
    if (v.startsWith('"')) return [k, JSON.parse(v)];
    assert.ok(!/: | #|^[\[{&*!|>'%@`]/.test(v), `${f}: ${k} needs quotes to be YAML`);
    return [k, v];
  }));
  const skill = front('skills/word-break/SKILL.md'), agent = front('agents/runner.md');
  assert.match(skill.description, /^Break Thai, Burmese and Korean text in Figma .* It returns one finished line for the user: give the user that line word for word as your whole reply, adding nothing\.$/);
  assert.equal(skill.agent, `${JSON.parse(readFileSync(here('.claude-plugin/plugin.json'), 'utf8')).name}:${agent.name}`, 'SKILL.md names the plugin agent as Claude Code does');
  assert.equal(skill.context, 'fork');
  // Fields outside Claude Code's safe list make the skill ask before it runs; model and effort are the user's.
  for (const k of ['model', 'effort', 'allowed-tools', 'disallowed-tools']) assert.ok(!(k in skill), `no ${k} in SKILL.md`);
  // A tools allowlist would need the Figma tool's name, which differs by client: only a denylist, and never of what the steps use.
  assert.ok(!('tools' in agent) && !('model' in agent) && !('effort' in agent), 'the agent takes no tools, model or effort');
  const denied = agent.disallowedTools.split(/,\s*/);
  for (const t of ['Bash', 'ToolSearch']) assert.ok(!denied.includes(t), `the agent keeps ${t}`);
  assert.ok(!denied.some(t => /figma/i.test(t)), 'the agent keeps every Figma tool');
  console.log('fork agent: ok');
}
