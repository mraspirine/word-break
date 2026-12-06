// Read-only probe for the Tudkum skill plan. It changes nothing in Figma and nothing on disk.
//   node probe.mjs          starts a private figma-console server, waits for the Desktop Bridge to find it,
//                           lists the files that have the Bridge open, bumps a counter in the Bridge's memory, stops the server.
//   node probe.mjs parity   also READS the text layers under the current selection and counts how many layers that
//                           already hold break characters (put there by the Tudkum plugin) match what Node would
//                           produce. Prints counts only. Add "show" to print the differing texts with | marks.
import { spawn } from 'node:child_process';
import { readdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import net from 'node:net';

const args = process.argv.slice(2);
const WAIT = Number(process.env.TUDKUM_WAIT || 25000);
const BASE = Number(process.env.FIGMA_WS_PORT || 9223);
// Prefer the copy of the server that Claude already installed (no network, same version); else npx.
function serverCommand() {
  if (process.env.TUDKUM_SERVER) return JSON.parse(process.env.TUDKUM_SERVER);
  const root = join(homedir(), '.npm', '_npx');
  if (existsSync(root)) for (const d of readdirSync(root)) {
    const f = join(root, d, 'node_modules', 'figma-console-mcp', 'dist', 'local.js');
    if (existsSync(f)) return [process.execPath, f];
  }
  return ['npx', '-y', 'figma-console-mcp@latest'];
}
const taken = port => new Promise(ok => {
  const s = net.connect({ port, host: 'localhost' });
  s.once('connect', () => { s.destroy(); ok(true); });
  s.once('error', () => ok(false));
  setTimeout(() => { s.destroy(); ok(false); }, 300);
});
const used = (await Promise.all(Array.from({ length: 10 }, (_, i) => taken(BASE + i)))).filter(Boolean).length;
if (used >= 9) { console.log(`PROBE STOP: ${used} of 10 bridge ports (${BASE}-${BASE + 9}) are in use; close unused Claude sessions first`); process.exit(0); }

const CMD = serverCommand();
const t0 = Date.now();
const child = spawn(CMD[0], CMD.slice(1), { stdio: ['pipe', 'pipe', 'ignore'] });
let buf = '', seq = 0;
const waiting = new Map();
child.stdout.on('data', d => {
  buf += d;
  for (let i; (i = buf.indexOf('\n')) >= 0;) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    try { const m = JSON.parse(line); const f = waiting.get(m.id); if (f) { waiting.delete(m.id); f(m); } } catch {}
  }
});
const send = m => child.stdin.write(JSON.stringify(m) + '\n');
const rpc = (method, params) => new Promise((ok, no) => {
  const id = ++seq;
  waiting.set(id, m => (m.error ? no(new Error(m.error.message)) : ok(m.result)));
  send({ jsonrpc: '2.0', id, method, params });
});
const tool = async (name, a = {}) => JSON.parse((await rpc('tools/call', { name, arguments: a })).content[0].text);
const sleep = ms => new Promise(r => setTimeout(r, ms));
child.on('error', e => { console.log('PROBE FAIL: cannot start the server: ' + e.message); process.exit(0); });
try {
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'tudkum-probe', version: '0' } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const tInit = Date.now() - t0;
  let files = [];
  while (Date.now() - t0 < WAIT) {
    files = (await tool('figma_list_open_files')).files || [];
    if (files.length) break;
    await sleep(300);
  }
  const tFile = Date.now() - t0;
  if (!files.length) console.log(`PROBE: server up in ${tInit} ms (${used} ports were in use), but no Bridge connected after ${tFile} ms. Is Figma Desktop Bridge open in a file?`);
  else {
    const fileKey = files[0].fileKey;
    // A counter kept in the Bridge plugin's memory (not in the document). Run the probe twice: the second run must
    // say "run 2". If it says "run 1" again, the Bridge plugin restarted in between.
    const r = await tool('figma_execute', { code: 'return (globalThis.__tudkumProbe = (globalThis.__tudkumProbe || 0) + 1)', timeout: 5000, fileKey });
    console.log(`PROBE OK: run ${JSON.stringify(r.result)} · server ${tInit} ms · bridge found ${tFile} ms · execute ${Date.now() - t0 - tFile} ms · ports in use before ${used} · files with Bridge: ${files.map(f => f.fileName).join(' | ')}`);
    if (args.includes('parity')) {
      const READ = `var sel = figma.currentPage.selection, out = [], seen = {};
for (var i = 0; i < sel.length; i++) { var r = sel[i];
  var found = r.type === 'TEXT' ? [r] : (r.findAllWithCriteria ? r.findAllWithCriteria({ types: ['TEXT'] }) : []);
  for (var j = 0; j < found.length; j++) if (!seen[found[j].id]) { seen[found[j].id] = 1; out.push(found[j].characters); } }
return { file: figma.root.name, texts: out };`;
      const t1 = Date.now();
      const got = (await tool('figma_execute', { code: READ, timeout: 60000, fileKey })).result;
      const B = await import(pathToFileURL(process.env.TUDKUM_BREAKS || '~/Figma plug-in/src/breaks.js').href);
      const HAS = new RegExp('[' + String.fromCharCode(8203, 8288) + ']');
      const LK = /[຀-໿ក-៿᧠-᧿]/;
      let broken = 0, same = 0, differ = 0, lk = 0; const diffs = [];
      for (const t of got.texts) {
        if (!HAS.test(t)) continue;
        broken++;
        if (B.apply(B.strip(t)) === t) same++;
        else { differ++; if (LK.test(t)) lk++; if (diffs.length < 5) diffs.push(`    Figma: ${B.show(t)}\n    Node : ${B.show(B.apply(B.strip(t)))}`); }
      }
      console.log(`PARITY: ${got.texts.length} text layers read in ${Date.now() - t1} ms (${got.file}); ${broken} hold break characters: same ${same}, differ ${differ} (Lao/Khmer among them: ${lk}). self-test: ${B.selfTest()}`);
      if (args.includes('show') && diffs.length) console.log(diffs.join('\n'));
    }
  }
} catch (e) { console.log('PROBE FAIL: ' + (e && e.message ? e.message : e)); }
try { child.stdin.end(); child.kill('SIGTERM'); } catch {}
setTimeout(() => process.exit(0), 500);
