// Word break skill engine, shared by the skill's two modes: Bridge mode (word-break.mjs) and MCP mode (mcp.mjs).
//
// The functions above "Node side" are sent to Figma as text (Function.toString) and run in a plugin sandbox
// that has no Intl, which is why break points are found here in Node. They are ES2017, use no outer
// variables, keep comments on their own lines (compact() drops them), and hold only ASCII.
import { breakPoints, apply, strip, ZWSP } from './breaks.mjs';

function scanLib(figma) {
  var Z = String.fromCharCode(8203), W = String.fromCharCode(8288);
  var set = function (pairs) {
    return '[' + pairs.map(function (p) { return String.fromCharCode(p[0]) + '-' + String.fromCharCode(p[1]); }).join('') + ']';
  };
  var MARKS = new RegExp('[' + Z + W + ']', 'g'), MARK = new RegExp('[' + Z + W + ']');
  // Thai, Burmese, Hangul (three blocks).
  var OURS = new RegExp(set([[0x0E00, 0x0E7F], [0x1000, 0x109F], [0xAC00, 0xD7AF], [0x1100, 0x11FF], [0x3130, 0x318F]]));
  // Lao, Khmer (two blocks). Figma's dictionary and Node's disagree on these, so the plugin keeps them.
  var THEIRS = new RegExp(set([[0x0E80, 0x0EFF], [0x1780, 0x17FF], [0x19E0, 0x19FF]]));
  var S = {
    Z: Z, W: W,
    strip: function (s) { return s.replace(MARKS, ''); },
    has: function (s) { return MARK.test(s); },
    // A rebuilt instance sublayer still says removed: false, but every read of it throws.
    gone: function (n) { try { return !n || n.removed || typeof n.characters !== 'string'; } catch (e) { return true; } },
  };
  var instances = function (on) { try { figma.skipInvisibleInstanceChildren = on; } catch (e) {} };
  // The text layers under roots that can be written, in document order, and why the others are skipped.
  S.scan = function (roots) {
    var seen = {}, memo = {}, list = [], skip = { hidden: 0, variable: 0, font: 0, lang: 0 };
    var hiddenAbove = function (p) {
      if (!p || p.type === 'PAGE' || p.type === 'DOCUMENT') return false;
      if (memo[p.id] === undefined) memo[p.id] = hiddenAbove(p.parent) || p.visible === false || p.locked === true;
      return memo[p.id];
    };
    var kind = function (n) {
      if (S.gone(n)) return 0;
      var c = n.characters;
      if (n.textAutoResize === 'WIDTH_AND_HEIGHT' || !(OURS.test(c) || THEIRS.test(c))) return 0;
      if (hiddenAbove(n.parent) || n.visible === false || n.locked === true) return 'hidden';
      if (n.boundVariables && n.boundVariables.characters) return 'variable';
      if (n.hasMissingFont) return 'font';
      return THEIRS.test(c) ? 'lang' : 1;
    };
    var before = figma.skipInvisibleInstanceChildren;
    instances(true);
    try {
      roots.forEach(function (r) {
        if (!r || r.removed) return;
        var found = r.type === 'TEXT' ? [r] : r.findAllWithCriteria ? r.findAllWithCriteria({ types: ['TEXT'] }) : [];
        found.forEach(function (n) {
          if (seen[n.id]) return;
          seen[n.id] = 1;
          var k = kind(n);
          if (k === 1) list.push(n); else if (k) skip[k]++;
        });
      });
    } finally { instances(before); }
    return { list: list, skip: skip };
  };
  return S;
}

function writeLib(figma, S) {
  // A font that is not in memory yet never arrives while the file's tab is in the background, so each
  // one gets 4 s, once.
  var tried = {};
  var load = function (f) {
    var timer, ok = figma.loadFontAsync(f).then(function () { return true; }, function () { return false; });
    if (typeof setTimeout !== 'function') return ok;
    var late = new Promise(function (r) { timer = setTimeout(function () { r(false); }, 4000); });
    return Promise.race([ok, late]).then(function (v) { clearTimeout(timer); return v; });
  };
  var fonts = async function (n) {
    try {
      var list = n.getRangeAllFontNames(0, n.characters.length);
      for (var i = 0; i < list.length; i++) {
        var k = list[i].family + '/' + list[i].style;
        if (tried[k] === undefined) tried[k] = await load(list[i]);
        if (!tried[k]) return false;
      }
      return true;
    } catch (e) { return false; }
  };
  // One character at a time from the end, so every other character keeps its style.
  var unbreak = function (n) {
    var s = n.characters;
    for (var i = s.length - 1; i >= 0; i--) if (s[i] === S.Z || s[i] === S.W) n.deleteCharacters(i, i + 1);
  };
  // What the layer held before the skill first broke it. Shared plugin data may be refused (the Figma
  // connector, some instance sublayers); restore then falls back to taking the break characters out.
  // Layers broken before the skill was renamed keep their original under the old key. It is read from
  // there, and moved to the new key the next time the layer is written.
  var KEY = 'word_break', OLD = 'tudkum';
  var get = function (n, ns) { try { return n.getSharedPluginData(ns, 'original'); } catch (e) { return ''; } };
  var put = function (n, ns, v) { try { n.setSharedPluginData(ns, 'original', v); } catch (e) {} };
  var original = function (n) { return get(n, KEY) || get(n, OLD); };
  var remember = function (n, v) { put(n, KEY, v); if (get(n, OLD)) put(n, OLD, ''); };
  return {
    undo: function () { try { figma.commitUndo(); } catch (e) {} },
    // text: the layer without break characters, as it was read. pts: offsets into it, negative for a word joiner.
    write: async function (n, text, pts) {
      if (S.gone(n)) return 'changed';
      if (!(await fonts(n))) return 'font';
      if (S.gone(n) || S.strip(n.characters) !== text) return 'changed';
      var cur = n.characters, stored = original(n);
      remember(n, !stored ? cur : S.strip(stored) !== text ? text : stored);
      unbreak(n);
      for (var k = pts.length - 1; k >= 0; k--) n.insertCharacters(Math.abs(pts[k]), pts[k] < 0 ? S.W : S.Z, 'BEFORE');
      return S.strip(n.characters) === text && n.characters.length === text.length + pts.length ? 'done' : 'failed';
    },
    // Brings back what was there before the skill first broke the layer, break characters the author typed
    // included. A layer the skill never broke is left alone, whoever put break characters in it.
    restore: async function (n) {
      var orig = original(n);
      if (!orig) return S.has(n.characters) ? 'other' : '';
      if (!(await fonts(n))) return 'font';
      if (S.gone(n)) return '';
      unbreak(n);
      remember(n, '');
      if (orig && S.has(orig) && S.strip(orig) === n.characters) {
        for (var j = 0; j < orig.length; j++) {
          if (orig[j] === S.Z || orig[j] === S.W) n.insertCharacters(j, orig[j], j === 0 ? 'AFTER' : 'BEFORE');
        }
      }
      return 'done';
    },
  };
}

// sel: what is selected. flow: the Section around each selected layer, or the Section called job.name.
// page: the current page.
function rootsHere(figma, job) {
  var page = figma.currentPage, sel = page.selection, out = [], seen = {};
  if (figma.editorType !== 'figma') return { err: 'editor' };
  if (job.name) {
    var all = page.findAllWithCriteria({ types: ['SECTION'] });
    var hit = all.filter(function (s) { return s.name.trim().toLowerCase() === job.name; });
    if (hit.length === 1) return { roots: hit, label: hit[0].name };
    return { err: hit.length ? 'dupname' : 'noname', names: all.slice(0, 12).map(function (s) { return s.name; }) };
  }
  if (job.scope === 'page') return { roots: [page], label: page.name };
  if (!sel.length) return { err: 'nosel' };
  for (var i = 0; i < sel.length; i++) {
    var r = sel[i];
    if (job.scope === 'flow') {
      while (r && r.type !== 'SECTION' && r.type !== 'PAGE') r = r.parent;
      if (!r || r.type !== 'SECTION') return { err: 'nosection' };
    }
    if (!seen[r.id]) { seen[r.id] = 1; out.push(r); }
  }
  return { roots: out, label: out.map(function (r) { return r.name; }).join(', ') };
}

// The Figma connector cannot see what is selected, so its scope is the node ids from a pasted link.
async function rootsById(figma, job) {
  var out = [];
  if (figma.editorType !== 'figma') return { err: 'only Figma Design files are supported' };
  for (var i = 0; i < job.ids.length; i++) {
    var n = await figma.getNodeByIdAsync(job.ids[i]);
    if (!n) return { err: 'no layer has node-id ' + job.ids[i] + ', copy the link again' };
    out.push(n);
  }
  var p = out[0];
  while (p && p.type !== 'PAGE') p = p.parent;
  if (p && p !== figma.currentPage) await figma.setCurrentPageAsync(p);
  return { roots: out, label: out.map(function (r) { return r.name; }).join(', ') };
}

async function opFound() { return { ok: 1 }; }

async function opRead(figma, job, S, R) {
  var got = S.scan(R.roots);
  return { file: figma.root.name, label: R.label, skip: got.skip,
    rows: got.list.map(function (n) { return [n.id, n.characters]; }) };
}

// job.rows: [id, text, pts]. Stops after job.ms so one call never runs long; upto says how far it got.
async function opApply(figma, job, S, R, Wr) {
  var out = { done: 0, font: 0, changed: 0, failed: 0, upto: 0 }, t0 = Date.now();
  Wr.undo();
  try {
    for (var a = 0; a < job.rows.length && Date.now() - t0 < job.ms; a++) {
      var n = await figma.getNodeByIdAsync(job.rows[a][0]);
      out[await Wr.write(n, job.rows[a][1], job.rows[a][2])]++;
      out.upto = a + 1;
    }
  } finally { Wr.undo(); }
  return out;
}

// Works through the list in pieces from job.from: a restored layer can hold break characters again (the
// ones its author typed), so the next piece starts after it instead of looking for layers that still have some.
async function opRestore(figma, job, S, R, Wr) {
  var got = S.scan(R.roots), t0 = Date.now();
  var out = { file: figma.root.name, label: R.label, skip: got.skip, done: 0, font: 0, other: 0, more: false, next: got.list.length };
  Wr.undo();
  try {
    for (var i = job.from || 0; i < got.list.length; i++) {
      if (out.done >= job.limit || Date.now() - t0 > job.ms) { out.more = true; out.next = i; break; }
      var r = await Wr.restore(got.list[i]);
      if (r) out[r]++;
    }
  } finally { Wr.undo(); }
  return out;
}

// Connector, step 1. u: each distinct text once. x: which of them every layer holds. job.n is how mcp.mjs
// finds this result again. use_figma refuses a return value over 48,000 bytes, so a scope with more text
// than job.max bytes stops here.
async function opCollect(figma, job, S, R) {
  var got = S.scan(R.roots), u = [], at = new Map(), x = [], bytes = 0;
  got.list.forEach(function (n) {
    var c = n.characters;
    if (!at.has(c)) { at.set(c, u.length); u.push(c); bytes += 3 * c.length + 4; }
    x.push(at.get(c));
    bytes += 4;
  });
  if (bytes > job.max) return { err: 'too much text for one call (' + got.list.length + ' layers), use a link to a smaller part' };
  return { wb: 1, n: job.n, fk: job.fk, ids: job.ids, file: figma.root.name, label: R.label, skip: got.skip, u: u, x: x };
}

// Connector, step 2. job.rows has one entry per layer of the same scan, in the same order, so no ids are
// sent: '' leaves the layer alone, '-' only takes break characters out, otherwise one letter per break
// (a-z: that many characters after the last one, A-Z: the same for a word joiner, digits before a letter:
// 26 more each). job.key covers every text and job.rows, so an edit in Figma or a miscopied character
// stops the run before anything is written.
async function opApplyPacked(figma, job, S, R, Wr) {
  var got = S.scan(R.roots), rows = job.rows.split(',');
  var texts = got.list.map(function (n) { return S.strip(n.characters); });
  var src = texts.join('\n') + '\n' + job.rows, h = 2166136261;
  for (var i = 0; i < src.length; i++) h = Math.imul(h ^ src.charCodeAt(i), 16777619);
  if (rows.length !== texts.length || (h >>> 0) !== job.key) {
    return { err: 'the text changed in Figma or the code was not copied exactly, nothing was written, run again' };
  }
  var out = { done: 0, same: job.same, font: 0, changed: 0, failed: 0, skip: got.skip, file: figma.root.name, label: R.label };
  Wr.undo();
  try {
    for (var a = 0; a < rows.length; a++) {
      if (!rows[a]) continue;
      var row = rows[a] === '-' ? '' : rows[a], pts = [], pos = 0, add = 0;
      for (var k = 0; k < row.length; k++) {
        var c = row.charCodeAt(k);
        if (c < 58) { add = add * 10 + c - 48; continue; }
        pos += add * 26 + c - (c < 97 ? 64 : 96);
        add = 0;
        pts.push(c < 97 ? -pos : pos);
      }
      out[await Wr.write(got.list[a], texts[a], pts)]++;
    }
  } finally { Wr.undo(); }
  return out;
}

// ---- Node side ----

// Figma keeps soft line breaks as U+2028, which older engines refuse inside a string literal.
const LS = new RegExp('[' + String.fromCharCode(0x2028, 0x2029) + ']', 'g');
const literal = v => JSON.stringify(v).replace(LS, c => '\\u' + c.charCodeAt(0).toString(16));

// The code for one call. Both figma_execute and use_figma run it as the body of an async function.
function build(job, op, roots, write) {
  return [
    `var job = ${literal(job)}, S = (${scanLib})(figma), R = null, Wr = null;`,
    roots ? `R = await (${roots})(figma, job); if (R.err) return R;` : '',
    write ? `Wr = (${writeLib})(figma, S);` : '',
    `return await (${op})(figma, job, S, R, Wr);`,
  ].filter(Boolean).join('\n');
}
// For code the model has to copy by hand, where every character costs output tokens. esbuild halves it when
// this folder sits inside the plugin repo (its devDependency). Anywhere else comments and indentation go.
let compact = code => code.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('//')).join('\n');
try {
  const { transformSync } = await import('esbuild');
  compact = code => {
    // No syntax minifying: it would fold String.fromCharCode(8203) into a string that holds the invisible character.
    const out = transformSync(`async function f(){${code}\n}`, { minifyWhitespace: true, minifyIdentifiers: true, target: 'es2017' }).code;
    return out.slice(out.indexOf('{') + 1, out.lastIndexOf('}'));
  };
} catch {}

// null when the layer already reads the way the plugin would break it.
export function plan(chars) {
  if (apply(chars) === chars) return null;
  const text = strip(chars);
  return { text, pts: breakPoints(text).map(p => (p.char === ZWSP ? p.index : -p.index)) };
}

export function encode(pts) {
  let prev = 0, s = '';
  for (const p of pts) {
    const d = Math.abs(p) - prev, more = Math.floor((d - 1) / 26);
    prev += d;
    s += (more || '') + String.fromCharCode((p < 0 ? 64 : 96) + d - more * 26);
  }
  return s || '-';
}

export function key(texts, rows) {
  const src = texts.join('\n') + '\n' + rows;
  let h = 2166136261;
  for (let i = 0; i < src.length; i++) h = Math.imul(h ^ src.charCodeAt(i), 16777619);
  return h >>> 0;
}

const short = (s, n = 40) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const where = R => `${short(R.label)} · ${short(R.file)}`;
function why(skip, more = {}) {
  const parts = [['ซ่อน/ล็อก', skip.hidden], ['ผูก variable', skip.variable], ['ฟอนต์หาย', skip.font],
    ['โหลดฟอนต์ไม่ได้ เปิดแท็บไฟล์นั้นใน Figma แล้วสั่งซ้ำ', more.font], ['ลาว/เขมร ใช้ปลั๊กอินแทน', skip.lang], ['ข้อความเปลี่ยนระหว่างทำ', more.changed], ['แก้ไม่สำเร็จ', more.failed], ['ไม่ได้ตัดด้วย skill นี้', more.other]].filter(p => p[1]);
  const total = parts.reduce((n, p) => n + p[1], 0);
  return total ? ` · ข้าม ${total} (${parts.map(p => `${p[0]} ${p[1]}`).join(', ')})` : '';
}
const NOTHING = 'ไม่มีข้อความไทย พม่า หรือเกาหลีให้ตัดคำ';

// ---- Bridge mode ----

const CHUNK = 200;        // layers per call
const PIECE = 15000;      // ms of writing per call
const DEADLINE = 80000;   // ms per run, under the Bash tool's 120 s; a second run carries on
const SCOPES = ['sel', 'flow', 'page'], FLAGS = ['restore', 'dry', 'mcp'];

// Known words count only at the start, and restore/dry also at the end. Everything between is a Section
// name, so "flow Home page" is the Section "Home page", not the whole page.
// An argument that starts with @ names the file, for when the Bridge is open in more than one.
// A Figma link is a scope of its own: the node it points to.
const LINK = /^https?:\/\/\S*figma\.com\//i;
export function parse(argv) {
  const all = argv.map(s => s.trim()).filter(Boolean), known = [];
  const file = (all.find(s => s.startsWith('@')) || '').slice(1).trim().toLowerCase();
  const link = all.find(s => LINK.test(s)) || '';
  const w = all.filter(s => !s.startsWith('@') && !LINK.test(s));
  let scope = '';
  // Only the first scope word is one. "flow Page" is the Section called Page.
  while (w.length) {
    const t = w[0].toLowerCase();
    if (FLAGS.includes(t)) known.push(t); else if (!scope && SCOPES.includes(t)) scope = t; else break;
    w.shift();
  }
  while (w.length && FLAGS.includes(w[w.length - 1].toLowerCase())) known.push(w.pop().toLowerCase());
  const name = w.join(' ').toLowerCase();
  return { scope: name ? 'flow' : scope || 'sel', name, file, link, restore: known.includes('restore'), dry: known.includes('dry'), mcp: known.includes('mcp') };
}

// design/:key/:name or design/:key/branch/:branchKey/:name, with ?node-id=12-345. null when it is not one.
export function target(link) {
  let u;
  try { u = new URL(link); } catch { return null; }
  const parts = u.pathname.split('/').filter(Boolean), fk = parts[2] === 'branch' && parts[3] ? parts[3] : parts[1];
  const id = (u.searchParams.get('node-id') || '').replace(/-/g, ':');
  return parts[0] === 'design' && fk && id ? { fk, id } : null;
}

const fail = (R, name) => ({
  nosel: 'ยังไม่ได้เลือกอะไรใน Figma · เลือก layer, frame หรือ Section ก่อน หรือสั่ง page เพื่อทำทั้งหน้า',
  nosection: 'สิ่งที่เลือกไม่ได้อยู่ใน Section · ตัดเฉพาะที่เลือก หรือตัดทั้งหน้าแทนก็ได้',
  editor: 'ใช้ได้เฉพาะไฟล์ Figma Design',
  noname: `ไม่เจอ Section ชื่อ "${name}" ในหน้านี้ · ${R.names && R.names.length ? `ที่มี: ${R.names.join(' | ')}` : 'หน้านี้ไม่มี Section'}`,
  dupname: `มี Section ชื่อ "${name}" มากกว่าหนึ่งอัน · เลือกอันที่ต้องการใน Figma แล้วสั่ง flow`,
}[R.err] || `ไม่สำเร็จ: ${R.err}`);

// Resolves with { ok } in a file whose current page has a Section of that name, with { err } in the others.
export const findCode = name => build({ name }, opFound, rootsHere, false);

// run(code, timeoutMs) runs code in Figma and resolves with what it returns. Resolves with the line to print.
// ids: the node ids a Figma link pointed to, in place of a scope word.
export async function wordBreak(argv, run, now = Date.now, ids = null) {
  const started = now(), { scope, name, restore, dry } = parse(argv);
  const what = ids ? { ids } : { scope, name }, roots = ids ? rootsById : rootsHere;
  if (restore && dry) return 'dry ใช้กับ restore ไม่ได้ · ยังไม่ได้แก้ไฟล์';

  if (restore) {
    let done = 0, font = 0, other = 0, from = 0, R;
    do {
      R = await run(build(Object.assign({ from, limit: CHUNK, ms: PIECE }, what), opRestore, roots, true), 60000);
      if (R.err) return fail(R, name);
      done += R.done; font += R.font; other += R.other; from = R.next;
    } while (R.more && now() - started < DEADLINE);
    return `เอาตัวตัดคำออกแล้ว ${done} ข้อความ${why(R.skip, { font, other })}${R.more ? ' · ยังไม่ครบ สั่งซ้ำเพื่อทำต่อ' : ''} · ${where(R)}`;
  }

  const R = await run(build(what, opRead, roots, false), 60000);
  if (R.err) return fail(R, name);
  const todo = [];
  for (const [id, chars] of R.rows) {
    const p = plan(chars);
    if (p) todo.push([id, p.text, p.pts]);
  }
  const same = R.rows.length - todo.length, ok = same ? ` · ถูกอยู่แล้ว ${same}` : '';
  if (!R.rows.length && !why(R.skip)) return `${NOTHING} · ${where(R)}`;
  if (dry) return `จะตัด ${todo.length} ข้อความ${ok}${why(R.skip)} · ยังไม่ได้แก้ไฟล์ · ${where(R)}`;

  const sum = { done: 0, font: 0, changed: 0, failed: 0 };
  let at = 0, stopped = '';
  while (at < todo.length && now() - started < DEADLINE) {
    let r;
    try { r = await run(build({ rows: todo.slice(at, at + CHUNK), ms: PIECE }, opApply, null, true), 60000); }
    catch (e) { stopped = ` · หยุดกลางทาง (${e.message})`; break; }
    for (const k in sum) sum[k] += r[k];
    if (!r.upto) { stopped = ' · หยุดกลางทาง'; break; }
    at += r.upto;
  }
  const left = todo.length - at;
  return `ตัดคำแล้ว ${sum.done} ข้อความ${ok}${why(R.skip, sum)}${stopped}${left ? ` · เหลือ ${left} สั่งซ้ำเพื่อทำต่อ` : ''} · ${where(R)}`;
}

// ---- MCP mode ----

export const collectCode = (fk, ids, n) => compact(build({ fk, ids, n, max: 44000 }, opCollect, rootsById, false));
export const restoreCode = ids => compact(build({ ids, from: 0, limit: 1e6, ms: 20000 }, opRestore, rootsById, true));

// saved: what opCollect returned. Gives the code for step 2, or the line to answer with when nothing needs writing.
export function packed(saved) {
  const plans = saved.u.map(plan), rows = saved.x.map(i => (plans[i] ? encode(plans[i].pts) : '')).join(',');
  const todo = saved.x.filter(i => plans[i]).length, same = saved.x.length - todo;
  if (!todo) {
    return { line: saved.x.length || why(saved.skip)
      ? `ตัดคำแล้ว 0 ข้อความ${same ? ` · ถูกอยู่แล้ว ${same}` : ''}${why(saved.skip)} · ${where(saved)}`
      : `${NOTHING} · ${where(saved)}` };
  }
  const job = { ids: saved.ids, rows, key: key(saved.x.map(i => strip(saved.u[i])), rows), same };
  const code = compact(build(job, opApplyPacked, rootsById, true));
  // use_figma takes at most 50,000 characters of code.
  return code.length > 49000 ? { line: `มี ${saved.x.length} layer เยอะเกินจะทำในรอบเดียว · ส่งลิงก์ของส่วนที่เล็กกว่านี้มาแทน · ยังไม่ได้แก้ไฟล์` } : { code };
}

// A result sits inside a few layers of JSON, some of them JSON inside a string.
export function dig(v, want) {
  if (typeof v === 'string') { try { return dig(JSON.parse(v), want); } catch { return null; } }
  if (!v || typeof v !== 'object') return null;
  if (v.wb === 1 && Array.isArray(v.u) && (!want || v.n === want)) return v;
  for (const k of Object.keys(v)) { const hit = dig(v[k], want); if (hit) return hit; }
  return null;
}

