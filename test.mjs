// Runs both modes of the skill against a stand-in for Figma, with the same code strings that go to
// figma_execute (Bridge mode) and use_figma (MCP mode).
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, cpSync } from 'node:fs';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { apply } from './skills/word-break/scripts/breaks.mjs';
import { wordBreak, parse, target, findCode, encode, collectCode, restoreCode, packed } from './skills/word-break/scripts/engine.mjs';

const here = p => fileURLToPath(new URL(p, import.meta.url));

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

function doc() {
  let seq = 0;
  const byId = {};
  const add = n => (byId[n.id] = n);
  const text = (name, more = {}) => {
    const data = {};
    return add(Object.assign({
      id: `1:${++seq}`, type: 'TEXT', name, removed: false, visible: true, locked: false, textAutoResize: 'HEIGHT',
      boundVariables: {}, hasMissingFont: false, characters: TEXTS[name],
      getRangeAllFontNames: () => [{ family: 'X', style: 'Regular' }],
      insertCharacters(i, s) { this.characters = this.characters.slice(0, i) + s + this.characters.slice(i); },
      deleteCharacters(a, b) { this.characters = this.characters.slice(0, a) + this.characters.slice(b); },
      getSharedPluginData: (ns, k) => data[`${ns}/${k}`] || '',
      setSharedPluginData: (ns, k, v) => { data[`${ns}/${k}`] = v; },
    }, more));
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
  const frame = box('FRAME', 'Home', Object.keys(TEXTS).filter(k => k !== 'other').map(k => t[k]));
  const login = box('SECTION', 'Login', [frame]);
  const page = box('PAGE', 'Page 1', [login, box('FRAME', 'Loose', [t.other]), box('SECTION', 'Pay', []), box('SECTION', 'pay', [])]);
  page.selection = [];
  const figma = {
    editorType: 'figma', root: { name: 'Demo file' }, currentPage: page, skipInvisibleInstanceChildren: false, undos: 0,
    getNodeByIdAsync: async id => byId[id] || null, loadFontAsync: async () => {}, commitUndo() { figma.undos++; },
    setCurrentPageAsync: async p => { figma.currentPage = p; },
  };
  const d = { t, frame, login, page, figma, calls: 0, before: null };
  d.run = async code => {
    if (d.before) d.before(++d.calls); else d.calls++;
    return JSON.parse(JSON.stringify(await vm.runInNewContext(`(async () => {${code}\n})()`, { figma, setTimeout: f => setTimeout(f, 20), clearTimeout })));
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

// A dropped connection mid-run reports what was done instead of throwing it away.
d = doc();
d.page.selection = [d.frame];
const real = d.run;
d.run = async (code, ms) => { if (d.calls === 1) { d.calls++; throw new Error('WebSocket closed'); } return real(code, ms); };
assert.match(await wordBreak(['sel'], d.run), /^ตัดคำแล้ว 0 ข้อความ .* · หยุดกลางทาง \(WebSocket closed\) · เหลือ 5 สั่งซ้ำเพื่อทำต่อ/);
// A font that never arrives (the file's tab is in the background) is skipped with the reason, not waited for.
d = doc();
d.page.selection = [d.t.plain, d.t.korean];
d.t.korean.getRangeAllFontNames = () => [{ family: 'Web', style: 'Regular' }];
d.figma.loadFontAsync = f => (f.family === 'Web' ? new Promise(() => {}) : Promise.resolve());
assert.equal(await wordBreak(['sel'], d.run), 'ตัดคำแล้ว 1 ข้อความ · ข้าม 1 (โหลดฟอนต์ไม่ได้ เปิดแท็บไฟล์นั้นใน Figma แล้วสั่งซ้ำ 1) · plain, korean · Demo file');
assert.equal(d.t.korean.characters, TEXTS.korean);
console.log('bridge mode, things going wrong: ok');

// ---- MCP mode ----
assert.equal(encode([30, 31, -60]), '1da1C');
assert.equal(encode([]), '-');

const scripts = here('skills/word-break/scripts/');
const node = env => (...args) => execFileSync(process.execPath, [join(scripts, 'mcp.mjs'), ...args], { encoding: 'utf8', env });

async function mcpMode(runner, how) {
  const tmp = mkdtempSync(join(tmpdir(), 'word-break-test-'));
  // What Claude Code leaves on disk when a tool result is too long to show.
  const saveAs = (name, result) => {
    const f = join(tmp, name);
    writeFileSync(f, JSON.stringify([{ type: 'text', text: JSON.stringify(result) }]));
    return f;
  };
  // What Claude Code writes to its transcript: one JSON line per message, the tool result as text inside it.
  const projects = join(tmp, 'projects', '-demo');
  mkdirSync(projects, { recursive: true });
  const transcript = result => writeFileSync(join(projects, 's.jsonl'), ['{"type":"user","message":"hi"}',
    JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: [{ type: 'text', text: JSON.stringify(result) }] }] } }),
    ''].join('\n'));
  const env = { ...process.env, WORD_BREAK_TRANSCRIPTS: join(tmp, 'projects') };
  const mcp = runner(env);
  const printed = out => ({ id: (/^id: (.*)$/m.exec(out) || [])[1], fileKey: /^fileKey: (.*)$/m.exec(out)[1], code: out.slice(out.indexOf('code:\n') + 6).trimEnd() });

  d = doc();
  const link = `https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv/Demo-file?node-id=${d.login.id.replace(':', '-')}&t=x`;
  let step = printed(mcp('code', link));
  assert.equal(step.fileKey, 'AbCdEfGhIjKlMnOpQrStUv');
  assert.ok(/^[\x20-\x7E\n]*$/.test(step.code), 'code the model copies is plain ASCII');
  const collectSize = step.code.length;
  let got = await d.run(step.code);
  assert.ok(got.wb === 1 && got.n && got.u.length === 5 && got.x.length === 6, 'each distinct text once');
  assert.deepEqual(d.chars(), TEXTS, 'the first call only reads');
  transcript(got);
  const firstId = step.id;
  step = printed(mcp('seg', firstId));
  assert.equal(printed(mcp('seg', saveAs('collect.json', got))).code, step.code, 'the same from a file');
  assert.ok(/^[\x20-\x7E\n]*$/.test(step.code));
  assert.ok(!Object.values(d.t).some(n => step.code.includes(`"${n.id}"`)), 'no layer ids in the payload');
  const applySize = step.code.length;

  // Text typed in Figma after the read, or one miscopied character in the payload: nothing is written.
  const edited = doc();
  edited.t.far.characters += ' ครับ';
  assert.match((await edited.run(step.code)).err, /nothing was written/);
  assert.deepEqual(edited.chars(), { ...TEXTS, far: TEXTS.far + ' ครับ' });
  const rows = /rows"?:"([^"]*)"/.exec(step.code)[1];
  const miscopied = step.code.replace(`"${rows}"`, `"${rows.replace(/[b-y]/, c => String.fromCharCode(c.charCodeAt(0) + 1))}"`);
  assert.notEqual(miscopied, step.code);
  assert.match((await d.run(miscopied)).err, /nothing was written/);
  assert.deepEqual(d.chars(), TEXTS);

  got = await d.run(step.code);
  assert.deepEqual([got.done, got.same, got.font, got.changed, got.failed], [5, 1, 0, 0, 0]);
  assert.deepEqual(got.skip, { hidden: 1, variable: 1, font: 0, lang: 1 });
  assert.deepEqual(d.chars(), broken(), 'the connector skill writes exactly what the bridge skill writes');

  step = printed(mcp('code', link));
  got = await d.run(step.code);
  assert.notEqual(step.id, firstId);
  assert.match(mcp('seg', step.id), /^ตอบ: หาผลที่ Figma ส่งกลับมาไม่เจอ/, 'an older result is not taken for the new run');
  transcript(got);
  assert.equal(mcp('seg', step.id).trim(), `ตอบ: ตัดคำแล้ว 0 ข้อความ · ถูกอยู่แล้ว 6${SKIPPED} · Login · Demo file`);
  got = await d.run(printed(mcp('code', link, 'restore')).code);
  assert.deepEqual([got.done, got.other], [5, 1]);
  assert.deepEqual(d.chars(), TEXTS);
  assert.match((await d.run(collectCode('k', ['9:9'], 'n'))).err, /no layer has node-id 9:9/);
  assert.equal(printed(mcp('code', 'https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv/branch?node-id=1-2')).fileKey, 'AbCdEfGhIjKlMnOpQrStUv', 'a file called branch');
  assert.equal(printed(mcp('code', 'https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv/branch/ZyXwVuTsRqPoNmLkJiHgFe/Demo?node-id=1-2')).fileKey, 'ZyXwVuTsRqPoNmLkJiHgFe');
  const big = doc();
  for (const n of Object.values(big.t)) n.characters = n.characters.repeat(900);
  assert.match((await big.run(printed(mcp('code', link)).code)).err, /too much text for one call/);
  assert.match(mcp('code', 'https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv/Demo-file'), /^ตอบ: ต้องใช้ลิงก์/);
  assert.match(mcp('seg', join(tmp, 'missing.json')), /^ตอบ: หาผลที่ Figma ส่งกลับมาไม่เจอ/);
  assert.ok(packed({ ...got, u: [], x: [], skip: { hidden: 0, variable: 0, font: 0, lang: 0 } }).line.startsWith('ไม่มีข้อความไทย'));
  assert.ok(restoreCode(['1:1']).length < collectSize + applySize);
  rmSync(tmp, { recursive: true, force: true });
  console.log(`${how}: ok (code the model copies: read ${collectSize} characters, write ${applySize - rows.length} + ${rows.length} for this flow)`);
}
await mcpMode(node, 'mcp mode');

// ---- Without Node ----
if (process.platform !== 'darwin') console.log('no-node: skipped (not macOS)');
else {
  const BARE = '/usr/bin:/bin';
  assert.throws(() => execFileSync('/bin/sh', ['-c', 'command -v node'], { env: { PATH: BARE } }), `node is not on PATH=${BARE}`);
  const sh = (args, env = {}) => {
    const r = spawnSync('/bin/sh', [join(scripts, 'word-break.sh'), ...args], { encoding: 'utf8', env: { ...process.env, ...env, PATH: BARE } });
    assert.deepEqual([r.status, r.stderr], [0, ''], args.join(' '));
    assert.match(r.stdout, /[^\n]\n$/, 'one newline at the end');
    return r.stdout;
  };
  // mcp.mjs code <link> is word-break.sh mcp <link>, which puts MCP mode before the call and drops ตอบ: from a line.
  await mcpMode(env => (cmd, ...args) => {
    if (cmd !== 'code') return sh([cmd, ...args], env);
    const out = sh(['mcp', ...args], env);
    return out.startsWith('MCP mode\n') ? out.slice(9) : `ตอบ: ${out}`;
  }, 'mcp mode without Node');

  const LINK = 'https://www.figma.com/design/K32EOF4rDGbWYnEROB3XoL/TUDKUM?node-id=253-157269';
  const tmp = mkdtempSync(join(tmpdir(), 'word-break-test-'));
  // Node as the skill runs once installed: no esbuild nearby (in the repo it names variables differently for
  // every id), and no figma-console under HOME, so a link goes straight to MCP mode.
  const away = join(tmp, 'scripts');
  cpSync(scripts, away, { recursive: true });
  const exec = promisify(execFile);
  const unid = out => { const id = /^id: (.*)$/m.exec(out); return id ? out.replaceAll(id[1], 'wb…') : out; };
  const same = async (args, want, env = {}) => {
    const ran = exec(process.execPath, [join(away, args[0] === 'seg' ? 'mcp.mjs' : 'word-break.mjs'), ...args], { env: { ...process.env, HOME: tmp, ...env } });
    const out = sh(args, env);
    assert.match(out, want, args.join(' '));
    assert.equal(unid(out), unid((await ran).stdout), args.join(' '));
  };
  const f = doc();
  const result = await f.run(collectCode('K32EOF4rDGbWYnEROB3XoL', [f.login.id], 'wbfixture1'));
  const file = join(tmp, 'collect.json');
  writeFileSync(file, JSON.stringify([{ type: 'text', text: JSON.stringify(result) }]));
  // A subagent's transcript a few folders down, longer than the 2 MiB seg reads from its end, so that read
  // starts inside a Thai character.
  const deep = join(tmp, 'projects', '-demo', 'session', 'subagents');
  mkdirSync(deep, { recursive: true });
  let end = `"}\n${JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: [{ type: 'text', text: JSON.stringify(result) }] }] } })}\n`;
  if ((2 ** 21 - Buffer.byteLength(end)) % 3 === 0) end = ` ${end}`;
  writeFileSync(join(deep, 'agent-1.jsonl'), `{"type":"user","message":"${'ก'.repeat(2 ** 20)}${end}`);
  const WRITE = /^fileKey: K32EOF4rDGbWYnEROB3XoL\ndescription: Word break writes/;
  await Promise.all([
    same([LINK], /^MCP mode\nid: wb[a-z0-9]+\nfileKey: K32EOF4rDGbWYnEROB3XoL\n/),
    same([LINK, 'restore'], /^MCP mode\nfileKey: K32EOF4rDGbWYnEROB3XoL\n/),
    same([LINK, 'dry'], /^dry /),
    same(['https://www.figma.com/design/K32EOF4rDGbWYnEROB3XoL/TUDKUM'], /^ต้องใช้ลิงก์/),
    same(['seg', file], WRITE),
    same(['seg', 'wbfixture1'], WRITE, { WORD_BREAK_TRANSCRIPTS: join(tmp, 'projects') }),
  ]);
  console.log('no-node, same as Node: ok');

  const NO_LINK = 'เครื่องนี้ไม่มี Node เลยสั่งได้แค่ด้วยลิงก์ Figma · คลิกขวาที่ Section เลือก Copy link to selection แล้วส่งลิงก์มา หรือลง Node 20 ขึ้นไป จะได้ตัดสิ่งที่เลือก ชื่อ Section หรือทั้งหน้าได้';
  for (const args of [['sel'], ['flow', 'X'], ['page']]) assert.equal(sh(args), `${NO_LINK}\n`, args.join(' '));
  console.log('no-node, no link: ok');

  const withNode = { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH}` };
  const both = (dir, js, args) => Promise.all([
    exec('/bin/sh', [join(dir, 'word-break.sh'), ...args], { env: withNode }),
    exec(process.execPath, [join(dir, js), ...args]),
  ]).then(([a, b]) => assert.equal(unid(a.stdout), unid(b.stdout), args.join(' ')));
  // In the repo only Node minifies with esbuild, so the same output there shows Node ran.
  await Promise.all([
    both(away, 'word-break.mjs', ['mcp', LINK]),
    both(scripts, 'word-break.mjs', ['mcp', LINK, 'restore']),
    both(scripts, 'mcp.mjs', ['seg', file]),
  ]);
  rmSync(tmp, { recursive: true, force: true });
  console.log('word-break.sh with Node: ok');
}
