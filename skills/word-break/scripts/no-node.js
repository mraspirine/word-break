// Word break ตัดคำ on a Mac without Node: MCP mode only, in macOS's own JavaScriptCore. word-break.sh runs it.
// Prints what word-break.mjs and mcp.mjs seg print when the file has no Desktop Bridge, from breaks.mjs and
// engine.mjs as they are.
ObjC.import('Foundation');

const fm = $.NSFileManager.defaultManager, env = ObjC.deepUnwrap($.NSProcessInfo.processInfo.environment);

// Node reads bytes that are not UTF-8 as U+FFFD, where Foundation refuses the whole buffer. A 2 MiB tail cut
// inside a Thai character starts with up to 3 such bytes, and a line still being written can end in some.
function decode(d) {
  const len = Number(d.length);
  for (let a = 0; a < 4; a++) {
    for (let b = 0; b < 4 && a + b <= len; b++) {
      const s = $.NSString.alloc.initWithDataEncoding(d.subdataWithRange($.NSMakeRange(a, len - a - b)), $.NSUTF8StringEncoding);
      if (!s.isNil()) return '\uFFFD'.repeat(a) + s.js + (b ? '\uFFFD' : '');
    }
  }
  throw new Error('not UTF-8');
}
function read(p) {
  const d = p === '-' ? $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile : $.NSData.dataWithContentsOfFile(p);
  if (d.isNil()) throw new Error(`cannot read ${p}`);
  return decode(d);
}

// What engine.mjs's target() reads of a URL. JavaScriptCore outside a browser has none.
function URL(s) {
  const m = /^[a-z][a-z\d+.-]*:\/\/[^/?#]*([^?#]*)\??([^#]*)/i.exec(s);
  if (!m) throw new TypeError('Invalid URL');
  const dec = v => { try { return decodeURIComponent(v.replace(/\+/g, ' ')); } catch (e) { return v; } };
  const q = m[2].split('&').map(kv => /^([^=]*)=?(.*)$/s.exec(kv).slice(1).map(dec));
  this.pathname = m[1] || '/';
  this.searchParams = { get: k => (q.find(p => p[0] === k) || [, null])[1] };
}

function load() {
  const self = ObjC.deepUnwrap($.NSProcessInfo.processInfo.arguments).find(a => a.endsWith('no-node.js'));
  const src = ['breaks.mjs', 'engine.mjs'].map(f => read(self.slice(0, self.lastIndexOf('/') + 1) + f)).join('\n')
    .replace(/^import \{[^}]*\} from '\.\/breaks\.mjs';$/gm, '').replace(/^export /gm, '').replace("await import('esbuild')", 'null');
  // Any other import is something JavaScriptCore does not have, so stop here instead of where it is used.
  const left = /^\s*(?:import|export)\b.*|^.*\bimport\s*\(.*/m.exec(src);
  if (left) throw new Error(`no-node.js cannot run "${left[0].trim()}"`);
  return new Function('URL', `'use strict';\n${src}\nreturn { selfTest, parse, target, collectCode, restoreCode, packed, dig };`)(URL);
}

// As mcp.mjs's fromTranscript. One subpaths call is much faster across the bridge than a walk folder by folder.
function fromTranscript(n, dig) {
  // subpaths finds nothing under a root that is a symlink, where Node's readdirSync follows it.
  const root = $(env.WORD_BREAK_TRANSCRIPTS || `${env.HOME || $.NSHomeDirectory().js}/.claude/projects`).stringByResolvingSymlinksInPath.js;
  const files = (ObjC.deepUnwrap(fm.subpathsOfDirectoryAtPathError(root, null)) || [])
    // mcp.mjs reads five folders down, so a transcript it finds is at most six path parts below the root.
    .filter(p => p.endsWith('.jsonl') && p.split('/').length <= 6)
    .map(p => [Number(fm.attributesOfItemAtPathError(`${root}/${p}`, null).fileModificationDate.timeIntervalSince1970), `${root}/${p}`]);
  for (const [, f] of files.sort((a, b) => b[0] - a[0]).slice(0, 5)) {
    const d = $.NSData.dataWithContentsOfFileOptionsError(f, $.NSDataReadingMappedIfSafe, null), len = Number(d.length);
    for (const line of decode(d.subdataWithRange($.NSMakeRange(Math.max(0, len - 2 ** 21), Math.min(len, 2 ** 21)))).split('\n').reverse()) {
      const hit = line.includes(n) && dig(line, n);
      if (hit) return hit;
    }
  }
  return null;
}

function main(argv, say) {
  const { selfTest, parse, target, collectCode, restoreCode, packed, dig } = load();
  try { selfTest(); } catch (e) {
    return say(`macOS เครื่องนี้ตัดคำไม่ตรงกับปลั๊กอิน เลยยังไม่ได้แก้ไฟล์ · ติดตั้ง Node 20 ขึ้นไปแล้วสั่งใหม่ · ${String(e.message).split('\n')[0]}`);
  }
  const call = (fileKey, description, code, id) => `${id ? `id: ${id}\n` : ''}fileKey: ${fileKey}\ndescription: ${description}\ncode:\n${code}`;
  if (argv[0] === 'seg') {
    let saved = null;
    try { saved = /^wb[a-z0-9]+$/.test(argv[1]) ? fromTranscript(argv[1], dig) : dig(read(argv[1])); } catch (e) {}
    if (!saved) return say('หาผลที่ Figma ส่งกลับมาไม่เจอ · ยังไม่ได้แก้ไฟล์ ลองสั่งใหม่');
    const next = packed(saved);
    return next.line ? say(next.line) : call(saved.fk, 'Word break writes break characters into the text layers', next.code);
  }
  const { link, mcp, restore, dry } = parse(argv), to = link ? target(link) : null;
  if ((link || mcp) && !to) return 'ต้องใช้ลิงก์ของ Section หรือ frame ในไฟล์ Figma Design · คลิกขวาที่ Section แล้วเลือก Copy link to selection';
  if (!to) return 'เครื่องนี้ไม่มี Node เลยสั่งได้แค่ด้วยลิงก์ Figma · คลิกขวาที่ Section เลือก Copy link to selection แล้วส่งลิงก์มา หรือลง Node 20 ขึ้นไป จะได้ตัดสิ่งที่เลือก ชื่อ Section หรือทั้งหน้าได้';
  if (dry) return 'dry ใช้ได้เฉพาะตอนไฟล์เปิด Desktop Bridge อยู่ · ยังไม่ได้แก้ไฟล์';
  const n = `wb${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const out = restore ? call(to.fk, 'Word break takes the break characters out of the text layers', restoreCode([to.id]))
    : call(to.fk, 'Word break reads the text layers', collectCode(to.fk, [to.id], n), n);
  return `MCP mode\n${out.trim()}`;
}

// Never console.log: JXA sends it to stderr, and under Claude Code's sandbox hiservices errors come with it.
function run(argv) {
  // seg's every line but the code starts with ตอบ:, as mcp.mjs's does, because SKILL.md tells them apart by it.
  const say = argv[0] === 'seg' ? line => `ตอบ: ${line}` : line => line;
  let out;
  try { out = main(argv, say); } catch (e) { out = say(`ตัดคำไม่สำเร็จ: ${e && e.message ? e.message : e} · ยังไม่ได้แก้ไฟล์`); }
  // console.log writes a lone surrogate (a name cut short in the middle of an emoji) as U+FFFD; Foundation
  // would give no data at all. Not toWellFormed, which macOS before 13.3 lacks.
  out = out.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, c => (c.length > 1 ? c : '\uFFFD'));
  $.NSFileHandle.fileHandleWithStandardOutput.writeData($(`${out}\n`).dataUsingEncoding($.NSUTF8StringEncoding));
}
