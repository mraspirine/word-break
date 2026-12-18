// Word break ตัดคำ on a Mac without Node: MCP mode only, in macOS's own JavaScriptCore. run.sh runs it.
// Prints what bridge.mjs and mcp.mjs seg print when the file has no Desktop Bridge, from break-rules.mjs,
// figma-code.min.mjs and engine.mjs as they are.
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
  const self = ObjC.deepUnwrap($.NSProcessInfo.processInfo.arguments).find(a => a.endsWith('mcp-no-node.js'));
  const files = ['break-rules.mjs', 'figma-code.min.mjs', 'engine.mjs'].map(f => read(self.slice(0, self.lastIndexOf('/') + 1) + f));
  const src = files.join('\n')
    .replace(/^import \{[^}]*\} from '\.\/[\w.-]+\.mjs';$/gm, '').replace(/^export /gm, '');
  // Any other import is something JavaScriptCore does not have, so stop here instead of where it is used.
  const left = /^\s*(?:import|export)\b.*|^.*\bimport\s*\(.*/m.exec(src);
  if (left) throw new Error(`mcp-no-node.js cannot run "${left[0].trim()}"`);
  const E = new Function('URL', `'use strict';\n${src}\nreturn { selfTest, parse, target, collectCode, restoreCode, gather, segText, rules };`)(URL);
  // macOS's dictionary, never Node's: a layer Node marked right is read again here, and the other way round.
  E.V = E.rules(files[0], files[2], `mac ${$.NSProcessInfo.processInfo.operatingSystemVersionString.js}`);
  return E;
}

// As mcp.mjs's transcripts. One subpaths call is much faster across the bridge than a walk folder by folder.
function transcripts(n) {
  // subpaths finds nothing under a root that is a symlink, where Node's readdirSync follows it.
  const root = $(env.WORD_BREAK_TRANSCRIPTS || `${env.CLAUDE_CONFIG_DIR || `${env.HOME || $.NSHomeDirectory().js}/.claude`}/projects`).stringByResolvingSymlinksInPath.js;
  const files = (ObjC.deepUnwrap(fm.subpathsOfDirectoryAtPathError(root, null)) || [])
    // mcp.mjs reads five folders down, so a transcript it finds is at most six path parts below the root.
    .filter(p => p.endsWith('.jsonl') && p.split('/').length <= 6)
    .map(p => [Number(fm.attributesOfItemAtPathError(`${root}/${p}`, null).fileModificationDate.timeIntervalSince1970), `${root}/${p}`]);
  // The newest 40, as mcp.mjs. Only the tails that hold n are decoded: looking for its bytes is much faster.
  const needle = $(n).dataUsingEncoding($.NSUTF8StringEncoding);
  return files.sort((a, b) => b[0] - a[0]).slice(0, 40).map(([, f]) => {
    const d = $.NSData.dataWithContentsOfFileOptionsError(f, $.NSDataReadingMappedIfSafe, null), len = Number(d.length);
    const end = d.subdataWithRange($.NSMakeRange(Math.max(0, len - 2 ** 21), Math.min(len, 2 ** 21)));
    return Number(end.rangeOfDataOptionsRange(needle, 0, $.NSMakeRange(0, Number(end.length))).length) ? end : null;
  }).filter(Boolean).reverse().map(decode).join('\n');
}

function main(argv) {
  const { selfTest, parse, target, collectCode, restoreCode, gather, segText, V } = load();
  try { selfTest(); } catch (e) {
    return `macOS เครื่องนี้ตัดคำไม่ผ่านชุดทดสอบของ skill เลยยังไม่ได้แก้ไฟล์ · ติดตั้ง Node 20 ขึ้นไปแล้วสั่งใหม่ · ${String(e.message).split('\n')[0]}`;
  }
  const call = (fileKey, description, code, id) => `${id ? `id: ${id}\n` : ''}fileKey: ${fileKey}\ndescription: ${description}\ncode:\n${code}`;
  if (argv[0] === 'seg') {
    const ID = /^wb[a-z0-9]+$/, byId = ID.test(argv[1]);
    let text = '';
    try { text = byId ? transcripts(argv[1]) : read(argv[1]); } catch (e) {}
    // true: macOS's dictionary, not Node's, which seg allows for.
    let next = segText(text, byId ? argv[1] : '', true, V);
    // As mcp.mjs: results sent in by hand that miss part of the run give way to the transcripts' own.
    const sent = byId ? [] : gather(text), run = sent.length && sent[sent.length - 1].n;
    if (ID.test(run)) try { const t = transcripts(run); if (gather(t, run).length >= sent.length) next = segText(t, run, true, V); } catch (e) {}
    if (next.pipe) return 'pipe: ไม่มีผลใน transcript ของเครื่องนี้ · ส่งผลและ error ของ use_figma ทุกครั้งในรอบนี้ ตั้งแต่ครั้งแรก ไม่ใช่แค่ครั้งล่าสุด มาทาง stdin บรรทัดละครั้ง';
    return next.line || call(next.fk, next.description, next.code);
  }
  const { link, mcp, restore, dry } = parse(argv), to = link ? target(link) : null;
  if ((link || mcp) && !to) return 'ต้องใช้ลิงก์ของ Section หรือ frame ในไฟล์ Figma Design · คลิกขวาที่ Section แล้วเลือก Copy link to selection';
  if (!to) return 'เครื่องนี้ไม่มี Node เลยสั่งได้แค่ด้วยลิงก์ Figma · คลิกขวาที่ Section เลือก Copy link to selection แล้วส่งลิงก์มา หรือลง Node 20 ขึ้นไป จะได้ตัดสิ่งที่เลือก ชื่อ Section หรือทั้งหน้าได้';
  if (dry) return 'dry ใช้ได้เฉพาะตอนไฟล์เปิด Desktop Bridge อยู่ · ยังไม่ได้แก้ไฟล์';
  const n = `wb${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const out = restore ? call(to.fk, 'Word break takes the break characters out of the text layers', restoreCode([to.id], n), n)
    : call(to.fk, 'Word break reads the text layers', collectCode(to.fk, [to.id], n, V), n);
  return `MCP mode\n${out.trim()}`;
}

// Never console.log: JXA sends it to stderr, and under Claude Code's sandbox hiservices errors come with it.
function run(argv) {
  // A line to answer with is printed as it is, as mcp.mjs prints it: the model replies with it unchanged.
  let out;
  try { out = main(argv); } catch (e) { out = `ตัดคำไม่สำเร็จ: ${e && e.message ? e.message : e} · ยังไม่ได้แก้ไฟล์`; }
  // console.log writes a lone surrogate (a name cut short in the middle of an emoji) as U+FFFD; Foundation
  // would give no data at all. Not toWellFormed, which macOS before 13.3 lacks.
  out = out.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, c => (c.length > 1 ? c : '\uFFFD'));
  $.NSFileHandle.fileHandleWithStandardOutput.writeData($(`${out}\n`).dataUsingEncoding($.NSUTF8StringEncoding));
}
