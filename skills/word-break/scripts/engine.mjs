// Word break skill engine, shared by the skill's two modes: Bridge mode (word-break.mjs) and MCP mode (mcp.mjs).
//
// The functions above "Node side" are sent to Figma as text and run in a plugin sandbox that has no Intl,
// which is why break points are found here in Node. They are ES2017, use no outer variables, and hold only
// ASCII. build() sends them as esbuild minified them into sandbox.min.mjs, so a machine without esbuild
// sends the same short code: after changing one, run npm run min (npm test fails until then).
import { breakPoints, apply, strip, ZWSP, WJ } from './breaks.mjs';
import { MIN } from './sandbox.min.mjs';

function scanLib(figma) {
  // Escapes, so the code stays ASCII.
  var MARKS = /[\u200B\u2060]/g;
  // Thai, Burmese, Hangul (three blocks).
  var OURS = /[\u0E00-\u0E7F\u1000-\u109F\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/;
  // Lao, Khmer (two blocks). Figma's dictionary and Node's disagree on these, so the plugin keeps them.
  var THEIRS = /[\u0E80-\u0EFF\u1780-\u17FF\u19E0-\u19FF]/;
  var S = {
    Z: '\u200B', W: '\u2060',
    strip: function (s) { return s.replace(MARKS, ''); },
    // A rebuilt instance sublayer still says removed: false, but every read of it throws.
    gone: function (n) { try { return !n || n.removed || typeof n.characters !== 'string'; } catch (e) { return true; } },
  };
  var instances = function (on) { try { figma.skipInvisibleInstanceChildren = on; } catch (e) {} };
  // A font that is not in memory yet never arrives while the file's tab is in the background, so each
  // one gets 4 s, once.
  var tried = {};
  S.load = function (f) {
    var k = f.family + '/' + f.style;
    if (tried[k]) return tried[k];
    var timer, ok = figma.loadFontAsync(f).then(function () { return true; }, function () { return false; });
    if (typeof setTimeout !== 'function') return (tried[k] = ok);
    var late = new Promise(function (r) { timer = setTimeout(function () { r(false); }, 4000); });
    return (tried[k] = Promise.race([ok, late]).then(function (v) { clearTimeout(timer); return v; }));
  };
  // The text layers under roots that can be written, in document order, and why the others are skipped.
  // Figma's servers (use_figma) say hasMissingFont of a layer until its font is loaded in that call, fonts
  // they have included, so a layer misses a font only when one still fails to load. fonts: those families.
  S.scan = async function (roots) {
    var seen = {}, memo = {}, all = [], list = [], skip = { hidden: 0, variable: 0, font: 0, lang: 0 }, lost = {};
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
        found.forEach(function (n) { if (!seen[n.id]) { seen[n.id] = 1; all.push(n); } });
      });
    } finally { instances(before); }
    for (var i = 0; i < all.length; i++) {
      if (kind(all[i]) !== 'font') continue;
      var f = all[i].getRangeAllFontNames(0, all[i].characters.length);
      for (var j = 0; j < f.length; j++) if (!(await S.load(f[j]))) lost[f[j].family] = 1;
    }
    all.forEach(function (n) { var k = kind(n); if (k === 1) list.push(n); else if (k) skip[k]++; });
    return { list: list, skip: skip, fonts: Object.keys(lost), all: all };
  };
  S.fnv = function (s, h) {
    h = h === undefined ? 2166136261 : h;
    for (var i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
  };
  // Skip unchanged: shared plugin data word_break/ok holds "v:hash:length/run", put there by a write call of
  // MCP mode when it found the layer right under the break rules v (seg's own), hash two FNVs of the layer's
  // id and characters then. A read leaves a layer out only when that matches the layer now, under the same
  // v, from another run: an edit, a reset, a copy (a new id) or new rules all make it unequal. Within one
  // run nothing it marked is left out, so every call numbers the texts alike. Bridge mode never marks.
  // Wr.stamp marks, Wr.unmark takes a mark off.
  S.mark = function (n, v) { var c = n.characters, s = n.id + '\n' + c; return v + ':' + S.fnv(s).toString(36) + '.' + S.fnv(s, 40503).toString(36) + ':' + c.length; };
  // list without the layers marked right, how many those are, and at: where each one left is in list.
  S.fresh = function (list, v, run) {
    var out = [], at = [], ok = 0;
    list.forEach(function (n, a) {
      var m = '', p = v ? S.mark(n, v) + '/' : '';
      if (v) try { m = n.getSharedPluginData('word_break', 'ok'); } catch (e) {}
      if (p && m.indexOf(p) === 0 && m !== p + run) ok++; else { out.push(n); at.push(a); }
    });
    return { list: out, ok: ok, at: at };
  };
  // MCP mode. d: the distinct texts without break characters, in scan order, so every call numbers them
  // alike whatever was written in between. of: which one each layer holds. one: the first layer's own
  // text. mix: whether another layer holds it with break characters in other places. h: FNV of them all.
  S.texts = function (list) {
    var d = [], at = new Map(), of = [], one = [], mix = [];
    list.forEach(function (n) {
      var c = n.characters, s = S.strip(c), i = at.get(s);
      if (i === undefined) { at.set(s, i = d.length); d.push(s); one.push(c); mix.push(0); } else if (one[i] !== c) mix[i] = 1;
      of.push(i);
    });
    return { d: d, of: of, one: one, mix: mix, h: S.fnv(d.join('\n')) };
  };
  return S;
}

function writeLib(figma, S) {
  var fonts = async function (n) {
    try {
      var list = n.getRangeAllFontNames(0, n.characters.length);
      for (var i = 0; i < list.length; i++) if (!(await S.load(list[i]))) return false;
      return true;
    } catch (e) { return false; }
  };
  var mark = function (c) { return c === S.Z || c === S.W; };
  // Every property a run of characters can have.
  var LOOK = ['fontSize', 'fontName', 'fontWeight', 'fontStyle', 'textDecoration', 'textDecorationStyle', 'textDecorationOffset',
    'textDecorationThickness', 'textDecorationColor', 'textDecorationSkipInk', 'textCase', 'lineHeight', 'letterSpacing', 'fills',
    'textStyleId', 'fillStyleId', 'listOptions', 'listSpacing', 'indentation', 'paragraphIndent', 'paragraphSpacing', 'textWrapStyle',
    'hyperlink', 'openTypeFeatures', 'boundVariables', 'textStyleOverrides'];
  // The list and indent of each line, by the text without break characters. '' when Figma does not say.
  var para = function (n) {
    var out = '';
    try {
      n.getStyledTextSegments(['listOptions', 'indentation']).forEach(function (g) {
        var k = S.strip(g.characters).length;
        if (k) out += k + JSON.stringify([g.listOptions, g.indentation]);
      });
    } catch (e) {}
    return out;
  };
  // Makes n read want, which differs from it only in break characters. One character at a time, so every
  // other character keeps its style and each break gets the style of the character before it (after it
  // at the very start). An edit costs Figma about as long as the layer is: 0.2 s on one of 29,000
  // characters, whose 1,242 breaks then ran past use_figma's time limit. When that would add up, each run
  // of characters alike in every property is put in again whole with its breaks, in the style of its last
  // character: what those characters and breaks have the other way too. A run of nothing but breaks goes.
  // A line end put in again can take the list and indent of the line it ends (seen in Figma: the last item
  // of a list lost both), so the first and last line end of each run stay where they are and the run is
  // put in again in pieces between them. A line end between those two ends a line of that run only, whose
  // list and indent it keeps. true when every line has the list and indent it had.
  var rewrite = function (n, want) {
    var cur = n.characters, was = para(n), cost = 0, runs = null, i;
    for (i = 0; i < cur.length; i++) if (mark(cur[i])) cost++;
    for (i = 0; i < want.length; i++) if (mark(want[i])) cost++;
    if (cost * cur.length > 500000) try { runs = n.getStyledTextSegments(LOOK); } catch (e) {}
    if (runs) {
      // keep: the line ends that stay. at[s]: where the s-th character that is not a break is in want. A piece is
      // [a, i) of cur, its characters that are not breaks from s0 to s, and the part of want it becomes. lead: no
      // piece since the last line end kept holds such a character, so this one also takes the breaks before
      // it, from w0. A piece that ends there with none takes the breaks between the two.
      var keep = {}, cut = {}, at = [], todo = [], a = 0, s = 0, s0 = 0, lead = 1, w0 = 0;
      runs.forEach(function (g) {
        var f = cur.indexOf('\n', g.start);
        cut[g.end] = 1;
        if (f >= 0 && f < g.end) keep[f] = keep[cur.lastIndexOf('\n', g.end - 1)] = 1;
      });
      for (i = 0; i < want.length; i++) if (!mark(want[i])) at.push(i);
      at.push(want.length);
      for (i = 0; i <= cur.length; i++) {
        var end = i === cur.length || keep[i];
        if (end || cut[i]) {
          var t = s > s0 || (end && lead) ? want.slice(lead ? w0 : at[s0], at[s]) : '';
          if (s > s0) lead = 0;
          if (t !== cur.slice(a, i)) todo.push([a, i, t]);
          a = i; s0 = s;
        }
        if (i < cur.length && !mark(cur[i])) s++;
        if (end) { a = i + 1; s0 = s; lead = 1; w0 = at[s - 1] + 1; }
      }
      if (todo.length * 2 < cost) {
        for (i = todo.length - 1; i >= 0; i--) {
          if (todo[i][2]) n.insertCharacters(todo[i][1], todo[i][2], todo[i][1] ? 'BEFORE' : 'AFTER');
          if (todo[i][1] > todo[i][0]) n.deleteCharacters(todo[i][0], todo[i][1]);
        }
        return para(n) === was;
      }
    }
    for (i = cur.length - 1; i >= 0; i--) if (mark(cur[i])) n.deleteCharacters(i, i + 1);
    for (i = 0; i < want.length; i++) if (mark(want[i])) n.insertCharacters(i, want[i], i === 0 ? 'AFTER' : 'BEFORE');
    return para(n) === was;
  };
  // What the layer held before the skill first broke it. Shared plugin data may be refused (the Figma
  // connector, some instance sublayers); restore then falls back to taking the break characters out.
  // Layers broken before the skill was renamed keep their original under the old key. It is read from
  // there, and moved to the new key the next time the layer is written.
  var KEY = 'word_break', OLD = 'tudkum';
  var get = function (n, ns) { try { return n.getSharedPluginData(ns, 'original'); } catch (e) { return ''; } };
  var put = function (n, ns, v) { try { n.setSharedPluginData(ns, 'original', v); } catch (e) {} };
  var original = function (n) { return get(n, KEY) || get(n, OLD); };
  var has = function (s) { return S.strip(s) !== s; };
  var remember = function (n, v) { put(n, KEY, v); if (get(n, OLD)) put(n, OLD, ''); };
  var W = {
    undo: function () { try { figma.commitUndo(); } catch (e) {} },
    // A write into an instance can make Figma rebuild other layers of it, the one written too, under new ids:
    // seen on a flow nobody had edited since its nested instances' components changed. The old node then
    // throws "does not exist" on every read; the rebuilt one sits in the same place with the same text.
    // inside(id): the outermost instance the layer with that id is in (the part of the id before the first
    // ;), with pre, that part, and list, its layers as scan finds them. null when there is none.
    inside: async function (id) {
      var k = id.indexOf(';'), top = id[0] === 'I' && k > 0 ? await figma.getNodeByIdAsync(id.slice(1, k)) : null;
      return top && !top.removed ? { pre: id.slice(0, k + 1), list: (await S.scan([top])).list } : null;
    },
    // at(list, a): for run, list[a] of a scan, and after a rebuild (again) the layer in its place. Every
    // layer of that instance in list is swapped for its rebuilt one, when list holds all of them.
    at: function (list, a) {
      return async function (again) {
        var m = again ? await W.inside(list[a].id) : null, at = [];
        if (m) list.forEach(function (n, b) { if (n.id.indexOf(m.pre) === 0) at.push(b); });
        if (m && at.length === m.list.length) at.forEach(function (b, x) { list[b] = m.list[x]; });
        return list[a];
      };
    },
    stamp: function (n, v, run) { if (v) try { n.setSharedPluginData(KEY, 'ok', S.mark(n, v) + '/' + run); } catch (e) {} },
    unmark: function (n) { try { if (n.getSharedPluginData(KEY, 'ok')) n.setSharedPluginData(KEY, 'ok', ''); } catch (e) {} },
    // text: the layer without break characters, as it was read. pts: offsets into it, negative for a word joiner.
    write: async function (n, text, pts) {
      if (S.gone(n)) return 'changed';
      if (!(await fonts(n))) return 'font';
      if (S.gone(n) || S.strip(n.characters) !== text) return 'changed';
      var cur = n.characters, stored = original(n), want = '', at = 0;
      for (var k = 0; k < pts.length; k++) {
        want += text.slice(at, Math.abs(pts[k])) + (pts[k] < 0 ? S.W : S.Z);
        at = Math.abs(pts[k]);
      }
      want += text.slice(at);
      remember(n, !stored ? cur : S.strip(stored) !== text ? text : stored);
      return rewrite(n, want) && n.characters === want ? 'done' : 'failed';
    },
    // Brings back what was there before the skill first broke the layer, break characters the author typed
    // included. A layer the skill never broke is left alone, whoever put break characters in it.
    restore: async function (n) {
      var orig = original(n);
      if (!orig) return has(n.characters) ? 'other' : '';
      if (!(await fonts(n))) return 'font';
      if (S.gone(n)) return '';
      // The original goes only once the text is back, so that a layer rebuilt on the way still has it.
      var plain = S.strip(n.characters);
      if (!rewrite(n, has(orig) && S.strip(orig) === plain ? orig : plain)) return 'failed';
      remember(n, '');
      return 'done';
    },
    // job(n) on the layer find(false) gives. When that layer stops existing before job is done (Figma rebuilt
    // it, see inside), job once more on the one find(true) gives. null when neither could be reached.
    run: async function (find, job) {
      for (var again = 0; again < 2; again++) {
        var n = await find(again), r = null;
        try { if (!S.gone(n)) r = await job(n); } catch (e) { if (!S.gone(n)) throw e; }
        if (r === 'done' || (r !== null && !S.gone(n))) return r;
      }
      return null;
    },
  };
  return W;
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
  var got = await S.scan(R.roots);
  return { file: figma.root.name, label: R.label, skip: got.skip, fonts: got.fonts.length ? got.fonts : undefined,
    rows: got.list.map(function (n) { return [n.id, n.characters]; }) };
}

// job.rows: [id, text, pts], and for a layer in an instance where it is among the read's layers of the
// outermost one and how many those are, so that a layer Figma rebuilt under a new id since (see Wr.inside)
// is found again. Stops after job.ms so one call never runs long; upto says how far it got.
async function opApply(figma, job, S, R, Wr) {
  var out = { done: 0, font: 0, changed: 0, failed: 0, upto: 0 }, t0 = Date.now(), tops = {};
  var find = function (row) {
    return async function (again) {
      if (!again) return figma.getNodeByIdAsync(row[0]);
      var k = row[0].slice(0, row[0].indexOf(';') + 1), m = tops[k];
      if (row[4] === undefined) return null;
      if (!m || S.gone(m.list[row[3]])) m = tops[k] = await Wr.inside(row[0]);
      return m && m.list.length === row[4] ? m.list[row[3]] : null;
    };
  };
  Wr.undo();
  try {
    for (var a = 0; a < job.rows.length && Date.now() - t0 < job.ms; a++) {
      var row = job.rows[a];
      out[(await Wr.run(find(row), function (n) { return Wr.write(n, row[1], row[2]); })) || 'changed']++;
      out.upto = a + 1;
    }
  } finally { Wr.undo(); }
  return out;
}

// Works through the list in pieces from job.from: a restored layer can hold break characters again (the
// ones its author typed), so the next piece starts after it instead of looking for layers that still have some.
// next: where that is, only when there is more. In MCP mode job.n is how seg finds this result again.
// Every text layer in scope loses its skip-unchanged mark, restored or not, so the next run reads them all.
// A layer that could not be reached again after Figma rebuilt it counts as changed.
async function opRestore(figma, job, S, R, Wr) {
  var got = await S.scan(R.roots), t0 = Date.now();
  var out = { wb: 3, n: job.n, f: job.from, file: figma.root.name, label: R.label, t: R.roots.map(function (r) { return r.type; }), skip: got.skip, fonts: got.fonts.length ? got.fonts : undefined, done: 0, font: 0, other: 0, changed: 0, failed: 0, more: false };
  Wr.undo();
  try {
    got.all.forEach(Wr.unmark);
    for (var i = job.from || 0; i < got.list.length; i++) {
      if (out.done >= job.limit || Date.now() - t0 > job.ms) { out.more = true; out.next = i; break; }
      var r = await Wr.run(Wr.at(got.list, i), Wr.restore);
      if (r !== '') out[r || 'changed']++;
    }
  } finally { Wr.undo(); }
  return out;
}

// MCP mode, read. use_figma returns at most 48,000 bytes, so one call returns one part: the first layer's
// own text of each distinct text from job.from, until the next would take the result past job.max bytes.
// next: where the next part starts, when there is one. job.n is how seg finds this result again. No file
// name: use_figma calls every file "Document". t: what kind of layer each root is, for the line's scope.
async function opCollect(figma, job, S, R) {
  var got = await S.scan(R.roots), F = S.fresh(got.list, job.v, job.n), T = S.texts(F.list), i = job.from, mix = [];
  var out = { wb: 1, n: job.n, fk: job.fk, ids: job.ids, v: job.v, f: i, h: F.ok ? S.fnv(T.h + '/' + F.ok) : T.h, ok: F.ok || undefined, layers: got.list.length, label: R.label,
    t: R.roots.map(function (r) { return r.type; }), skip: got.skip, fonts: got.fonts.length ? got.fonts : undefined, u: [], mix: [] };
  // Bytes of JSON at most: 3 for every character outside ASCII, which JSON.stringify leaves as it is.
  var size = function (v) { return JSON.stringify(v).replace(/[^ -~]/g, '...').length + 1; };
  for (var b = size(out); i < T.d.length; i++) {
    var add = size(T.one[i]) + (T.mix[i] ? size(i) : 0);
    if (b + add > job.max) break;
    b += add;
    out.u.push(T.one[i]);
    if (T.mix[i]) mix.push(i);
  }
  if (!out.u.length && i < T.d.length) return { err: 'one text layer holds more text than use_figma can return, break it with the Tudkum plugin' };
  if (i < T.d.length) out.next = i;
  out.mix = mix.length ? mix : undefined;
  return out;
}

// MCP mode, write. job.rows has one entry per distinct text from job.f: a number on its own stands for
// that many texts in a row whose layers are left alone, '-' only takes break characters out, otherwise one
// letter per break (a-z: that many characters after the last one, A-Z: the same for a word joiner, digits
// before a letter: 26 more each; (run)k; stands for run k times). job.key covers every text, and from job.f
// each one's exact characters and mix, how many layers were left out as marked, job.v, job.f, job.rows and
// job.sum, so an edit in Figma or a miscopied character writes nothing. A break that is not after the one
// before it or is not inside the text can only come from a miscopy, so that text's layers are counted as
// skipped and left alone. A layer that ends right, as seg asked or as it was read, is marked under job.v
// (none when job.v is '').
// job.sum: done, same and skipped so far, which the result carries on. Stops between texts after job.ms;
// upto: the first text not done yet.
async function opApplyPacked(figma, job, S, R, Wr) {
  var got = await S.scan(R.roots), F = S.fresh(got.list, job.v, job.n), T = S.texts(F.list), by = [], t0 = Date.now();
  if (S.fnv(T.d.join('\n') + '\n' + T.one.slice(job.f).join('\n') + '\n' + T.mix.slice(job.f).join('') + '\n' + F.ok + '\n' + job.v + '\n' + job.f + '\n' + job.rows + '\n' + job.sum) !== job.key) {
    return { err: 'the text changed in Figma or the code was not copied exactly, this call wrote nothing, run again' };
  }
  // A number on its own becomes that many '' (a row never ends in a digit).
  var rows = job.rows.replace(/\d+(?![^,])/g, function (k) { return Array(+k).join(','); }).split(',');
  // Where each text's layers are in got.list, which Wr.at can mend.
  T.of.forEach(function (i, a) { (by[i] = by[i] || []).push(F.at[a]); });
  var out = { wb: 2, n: job.n, done: job.sum[0], same: job.sum[1], skip: job.sum[2], upto: job.f, fonts: got.fonts.length ? got.fonts : undefined };
  Wr.undo();
  try {
    for (var r = 0; r < rows.length && !(r && Date.now() - t0 > job.ms); r++) {
      var i = job.f + r, row = rows[r] === '-' ? '' : rows[r].replace(/\(([0-9A-Za-z]+)\)(\d+);/g, function (m, run, k) { return Array(+k + 1).join(run); });
      var text = T.d[i], pts = [], want = '', pos = 0, add = 0, bad = 0;
      for (var k = 0; k < row.length; k++) {
        var c = row.charCodeAt(k);
        if (c < 58) { add = add * 10 + c - 48; continue; }
        var at = pos;
        pos += add * 26 + c - (c < 97 ? 64 : 96);
        add = 0;
        if (pos <= at || pos >= text.length) bad = 1;
        pts.push(c < 97 ? -pos : pos);
        want += text.slice(at, pos) + (c < 97 ? S.W : S.Z);
      }
      want += text.slice(pos);
      // right: what seg found right as it was (the read's text, which the key covers), or what it asked for.
      // A mark is a write too, so it can make Figma rebuild the layer: then the rebuilt one gets it.
      for (var b = 0, list = by[i] || [], right = rows[r] ? want : T.one[i]; b < list.length; b++) {
        var find = Wr.at(got.list, list[b]);
        var did = !rows[r] ? 'same' : bad ? '' : await Wr.run(find, function (n) {
          return n.characters === want ? 'same' : Wr.write(n, text, pts);
        });
        if (did === 'same' || did === 'done') out[did]++; else { out.skip++; continue; }
        if (job.v) await Wr.run(find, function (n) { return n.characters === right ? Wr.stamp(n, job.v, job.n) : ''; });
      }
      out.upto = i + 1;
    }
  } finally { Wr.undo(); }
  if (out.upto < T.d.length) out.more = true;
  return out;
}

// ---- Node side ----

// Figma keeps soft line breaks as U+2028, which older engines refuse inside a string literal.
const LS = new RegExp('[' + String.fromCharCode(0x2028, 0x2029) + ']', 'g');
const literal = v => JSON.stringify(v).replace(LS, c => '\\u' + c.charCodeAt(0).toString(16));

// The code for one call, from the minified functions. Both figma_execute and use_figma run it as the body
// of an async function.
function build(job, op, roots, write) {
  const m = f => MIN[f.name];
  return `var j=${literal(job)},S=(${m(scanLib)})(figma),R=${roots ? `await(${m(roots)})(figma,j);if(R.err)return R` : 0};` +
    `return await(${m(op)})(figma,j,S,R${write ? `,(${m(writeLib)})(figma,S)` : ''})`;
}
export const SANDBOX = { scanLib, writeLib, rootsHere, rootsById, opFound, opRead, opApply, opRestore, opCollect, opApplyPacked };

// Offsets into text where the plugin would break it, negative for a word joiner.
const points = text => breakPoints(text).map(p => (p.char === ZWSP ? p.index : -p.index));

// null when the layer already reads the way the plugin would break it.
export function plan(chars) {
  if (apply(chars) === chars) return null;
  const text = strip(chars);
  return { text, pts: points(text) };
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

// A row with a run of letters that repeats back to back (a text that says one thing again and again), the
// run once as (run)k;, which opApplyPacked writes out again. Copying the run k times, Haiku drops or adds one.
// The longest saving first, then the same on what is left either side of it.
export function pack(s) {
  let best = null;
  for (let L = 6; L <= 400 && 2 * L <= s.length; L++) {
    for (let a = 0, i = 0; i + L <= s.length; i++) {
      if (i + L < s.length && s[i] === s[i + L]) continue;
      // s[a, i + L) repeats with period L.
      const k = Math.floor((i - a + L) / L), save = (k - 1) * L - 3 - String(k).length;
      if (k > 1 && save >= 12 && (!best || save > best.save)) best = { a, L, k, save };
      a = i + 1;
    }
  }
  if (!best) return s;
  const { a, L, k } = best;
  return `${pack(s.slice(0, a))}(${s.slice(a, a + L)})${k};${pack(s.slice(a + k * L))}`;
}

// As S.fnv in Figma.
export function fnv(s, h = 2166136261) {
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const short = (s, n = 40) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const where = R => `${short(R.label)} · ${short(R.file)}`;
function why(skip, more = {}, fonts) {
  const parts = [['ซ่อน/ล็อก', skip.hidden], ['ผูก variable', skip.variable], [fonts ? `ฟอนต์ ${fonts.join(', ')} โหลดไม่ได้` : 'ฟอนต์หาย', skip.font],
    ['โหลดฟอนต์ไม่ได้ เปิดแท็บไฟล์นั้นใน Figma แล้วสั่งซ้ำ', more.font], ['ลาว/เขมร ใช้ปลั๊กอินแทน', skip.lang], ['ข้อความเปลี่ยนระหว่างทำ', more.changed], ['แก้ไม่สำเร็จ', more.failed], ['ไม่ได้ตัดด้วย skill นี้', more.other]].filter(p => p[1]);
  const total = parts.reduce((n, p) => n + p[1], 0);
  return total ? ` · ข้าม ${total} (${parts.map(p => `${p[0]} ${p[1]}`).join(', ')})` : '';
}
const NOTHING = 'ไม่มีข้อความไทย พม่า หรือเกาหลีให้ตัดคำ';
// MCP mode runs on Figma's servers, which have none of the fonts installed on the Mac.
const SERVER = ' · ฟอนต์นี้ไม่มีบนเซิร์ฟเวอร์ Figma ที่โหมด MCP ใช้ ข้อความพวกนี้ใช้ปลั๊กอิน Tudkum ตัดแทน';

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
// A call that throws is made once more ("Unable to establish connection to Figma after 10 seconds" passes on),
// but not one that timed out: its code may still be running in Figma. Doing a part again does no harm.
export async function wordBreak(argv, once, now = Date.now, ids = null) {
  const started = now(), { scope, name, restore, dry } = parse(argv);
  const run = (code, ms) => once(code, ms).catch(e => (/timed out|busy/i.test(e && e.message) ? Promise.reject(e) : once(code, ms)));
  const what = ids ? { ids } : { scope, name }, roots = ids ? rootsById : rootsHere;
  if (restore && dry) return 'dry ใช้กับ restore ไม่ได้ · ยังไม่ได้แก้ไฟล์';

  if (restore) {
    const sum = { done: 0, font: 0, other: 0, changed: 0, failed: 0 };
    let from = 0, R;
    do {
      R = await run(build(Object.assign({ from, limit: CHUNK, ms: PIECE }, what), opRestore, roots, true), 60000);
      if (R.err) return fail(R, name);
      for (const k in sum) sum[k] += R[k];
      from = R.next;
    } while (R.more && now() - started < DEADLINE);
    return `เอาตัวตัดคำออกแล้ว ${sum.done} ข้อความ${why(R.skip, sum, R.fonts)}${R.more ? ' · ยังไม่ครบ สั่งซ้ำเพื่อทำต่อ' : ''} · ${where(R)}`;
  }

  const R = await run(build(what, opRead, roots, false), 60000);
  if (R.err) return fail(R, name);
  // A layer in an instance also goes with where it is among the read's layers of the outermost one and how
  // many those are: opApply finds it by that if Figma rebuilds it under a new id while the run writes.
  const todo = [], top = id => (id[0] === 'I' ? id.slice(0, id.indexOf(';') + 1) : ''), count = {}, rank = {};
  for (const [id] of R.rows) count[top(id)] = (count[top(id)] || 0) + 1;
  for (const [id, chars] of R.rows) {
    const p = plan(chars), k = top(id);
    rank[k] = (rank[k] ?? -1) + 1;
    if (p) todo.push(k ? [id, p.text, p.pts, rank[k], count[k]] : [id, p.text, p.pts]);
  }
  const same = R.rows.length - todo.length, ok = same ? ` · ถูกอยู่แล้ว ${same}` : '';
  if (!R.rows.length && !why(R.skip)) return `${NOTHING} · ${where(R)}`;
  if (dry) return `จะตัด ${todo.length} ข้อความ${ok}${why(R.skip, {}, R.fonts)} · ยังไม่ได้แก้ไฟล์ · ${where(R)}`;

  const sum = { done: 0, font: 0, changed: 0, failed: 0 };
  let at = 0, stopped = '', threw = false;
  while (at < todo.length && now() - started < DEADLINE) {
    let r;
    try { r = await run(build({ rows: todo.slice(at, at + CHUNK), ms: PIECE }, opApply, null, true), 60000); }
    catch (e) { stopped = ` · หยุดกลางทาง Figma ตอบ error (${e.message})`; threw = true; break; }
    for (const k in sum) sum[k] += r[k];
    if (!r.upto) { stopped = ' · หยุดกลางทาง'; break; }
    at += r.upto;
  }
  // A call that threw may have written some layers before it stopped.
  const left = todo.length - at;
  return `${sum.done || !threw ? `ตัดคำแล้ว ${sum.done} ข้อความ` : 'อาจตัดไปแล้วบางส่วน'}${ok}${why(R.skip, sum, R.fonts)}${stopped}${left ? ` · เหลือ ${left} สั่งซ้ำเพื่อทำต่อ` : ''} · ${where(R)}`;
}

// ---- MCP mode ----

const MAX = 45000;   // bytes a read returns, under use_figma's 48,000
// Characters of code, under use_figma's 50,000 and under the 30,000 characters of Bash output Claude Code
// shows inline: seg prints the code with about 120 more, and past 30,000 the model only gets a file to Read.
const CAP = 29700;
const MS = 20000;    // ms of writing per call

// The first read or restore. The model does the next part with the same code, "from" changed to the result's
// next. A restore part has no limit but time. seg prints a read part again from its from.
// v: the break rules (rules()), for the skip-unchanged marks. '' reads and marks nothing of them.
export const collectCode = (fk, ids, n, v = '', from = 0) => build({ from, fk, ids, n, v, max: MAX }, opCollect, rootsById, false);
// A name for the break rules: the sources they come from and the dictionary's maker and version. Two FNVs,
// so a new version of the skill is all but sure to have a new name.
export const rules = (...parts) => { const s = parts.join('\n'); return [fnv(s), fnv(s, 40503)].map(h => h.toString(36).padStart(7, '0')).join(''); };
export const restoreCode = (ids, n) => build({ from: 0, ids, n, ms: MS }, opRestore, rootsById, true);

// The results of run n in text, oldest first. With n, text is Claude Code transcripts: each line that
// holds n is read on its own, the result being text inside it. Without, it is what the model piped in,
// one result per line or one over several lines, and the run is that of the last result that names one.
export function gather(text, n) {
  const out = [], seen = new Set();
  const take = v => {
    if (typeof v === 'string') {
      if (/^\s*["[{]/.test(v)) { try { take(JSON.parse(v)); } catch {} }
    } else if (v && typeof v === 'object') {
      const k = (v.wb === 1 && Array.isArray(v.u)) || v.wb === 2 || v.wb === 3 ? JSON.stringify(v) : '';
      if (!k) for (const key of Object.keys(v)) take(v[key]);
      else if (!seen.has(k)) { seen.add(k); out.push(v); }
    }
  };
  let buf = '';
  for (const line of text.split('\n')) {
    if (n) { if (line.includes(n)) take(line); continue; }
    // A value starts at the left edge, and the lines after it are part of it until it parses.
    if (/^[[{]/.test(line)) buf = ''; else if (!buf) continue;
    buf += `${line}\n`;
    try { take(JSON.parse(buf)); buf = ''; } catch {}
  }
  const run = n || (out.filter(r => r.n).pop() || {}).n;
  return out.filter(r => r.n === run);
}

// The text of a tool result's content: a string, or blocks of text.
const said = c => (typeof c === 'string' ? c : Array.isArray(c) ? c.map(x => (x && x.text) || '').join('\n') : '');
// What a value that holds no result says went wrong: its err, a message or error it carries, or its text.
function errOf(v) {
  if (!v || typeof v !== 'object') return String(v);
  for (const k of ['err', 'message', 'error']) {
    if (typeof v[k] === 'string' && v[k]) return v[k];
    if (v[k] && typeof v[k].message === 'string') return v[k].message;
  }
  return said(v.content) || said(v) || JSON.stringify(v);
}
// The same for a tool result's text, which may hold such a value.
function errIn(s) {
  s = s.trim();
  let v = null;
  try { v = JSON.parse(s); } catch {}
  return String((v && typeof v === 'object' && errOf(v)) || s.split('\n')[0] || 'no result').slice(0, 300);
}

// What became of each use_figma call of the run, oldest first: { ok } when it gave a result of the run,
// { err } when it gave anything else: an err in its result, or the tool's own error ("An unexpected error
// occurred", ECONNRESET, "Invalid sessionId"), which holds nothing of the run. With n, text is Claude Code
// transcripts: a call is a tool_use whose code holds n, and what became of it the tool_result with its id.
// base: the fileKey, description and code word-break.sh printed for the run's first call, which seg can
// print again. Without n, text is what the model piped in (piped).
export function tries(text, n) {
  if (!n) return { tries: piped(text), base: null };
  const out = [], at = new Map(), lines = text.split('\n');
  let base = null;
  const blocks = line => { try { const m = JSON.parse(line).message; return m && Array.isArray(m.content) ? m.content : []; } catch { return []; } };
  const FIRST = /(?:^|\n)id: (\S+)\nfileKey: (\S+)\ndescription: ([^\n]*)\ncode:\n(var j=[^\n]*)/;
  for (const line of lines) {
    if (!line.includes(n)) continue;
    for (const b of blocks(line)) {
      if (b.type === 'tool_use' && b.input && typeof b.input.code === 'string' && b.input.code.includes(`"n":"${n}"`)) {
        if (!at.has(b.id)) { at.set(b.id, out.length); out.push({ ok: false, err: 'no result' }); }
      } else if (b.type === 'tool_result' && !base) {
        const k = FIRST.exec(said(b.content));
        if (k && k[1] === n) base = { fk: k[2], description: k[3], code: k[4].trimEnd(), restore: !k[4].includes('"max":') };
      }
    }
  }
  for (const line of at.size ? lines : []) {
    for (const [id, i] of at) {
      if (!line.includes(id)) continue;
      // The whole line, not only the block: Claude Code keeps the result under toolUseResult too.
      for (const b of blocks(line)) {
        if (b.type === 'tool_result' && b.tool_use_id === id) out[i] = !b.is_error && gather(line, n).length ? { ok: true } : { ok: false, err: errIn(said(b.content)) };
      }
    }
  }
  return { tries: out, base };
}

// What the model piped in, oldest first. A value that is or holds a result of the run is ok. Anything else
// is a call that gave none: a value without one ({"err"}, {"message"}), a value that does not parse, and
// every other line that is not blank, whatever it says ("Invalid sessionId"). Only a "Debug UUID" line right
// under an error is part of it. So each call that failed adds one at least, however the model wrote it, and
// seg's one second try holds.
function piped(text) {
  const all = gather(text), run = all.length ? all[all.length - 1].n : undefined, out = [];
  let prev = '', buf = [];
  const fail = s => { out.push({ ok: false, err: String(s).trim().slice(0, 300) || 'no result' }); prev = 'err'; };
  const value = v => {
    if (gather(JSON.stringify(v)).some(r => r.n === run)) { out.push({ ok: true }); prev = 'ok'; } else fail(errOf(v));
  };
  // A value that never parsed: each of its lines counts.
  const flush = () => { buf.forEach(fail); buf = []; };
  for (const line of text.split('\n')) {
    // A value over several lines: the lines after its first are indented or close it.
    if (buf.length && line.trim() && /^[\s\]}]/.test(line)) {
      buf.push(line);
      let v;
      try { v = JSON.parse(buf.join('\n')); } catch { continue; }
      buf = [];
      value(v);
      continue;
    }
    flush();
    if (!line.trim()) continue;
    if (/^[[{]/.test(line)) {
      let v;
      try { v = JSON.parse(line); } catch { buf = [line]; continue; }
      value(v);
    } else if (prev === 'err' && /^\s*(?:Figma )?Debug UUID\b/i.test(line)) prev = 'uuid';
    else fail(line);
  }
  flush();
  return out;
}

// Errors that a second call would only repeat. done: how many texts the run's calls before it changed.
function lost(err, done = 0) {
  const id = /no layer has node-id (\S+?),/.exec(err), end = done ? `แก้ไปแล้ว ${done} ข้อความ` : 'ยังไม่ได้แก้ไฟล์';
  if (id) return `ไม่เจอเลเยอร์ตามลิงก์ (node-id ${id[1]}) · คลิกขวาที่ Section เลือก Copy link to selection แล้วส่งลิงก์ใหม่ · ${end}`;
  if (/only Figma Design files/.test(err)) return `ใช้ได้เฉพาะไฟล์ Figma Design · ${end}`;
  if (/more text than use_figma can return/.test(err)) return `มีเลเยอร์ที่ข้อความยาวเกินกว่าที่โหมด MCP อ่านได้ · ใช้ปลั๊กอิน Tudkum ตัดเลเยอร์นั้นแทน · ${end}`;
  return '';
}

// The line after the same call gave no result twice in a row (the model's own tries count too): what is not
// done, why, and to run again. done: what the run's writes already did. A write that gave an error of its own,
// not the key's refusal, may have written some layers before it stopped (wrote).
function failed(what, run, done, at = '', wrote = false) {
  const key = e => /not copied exactly/.test(e), some = wrote && run.errs.some(e => !key(e));
  const why = key(run.err) ? 'โค้ดที่ส่งไปไม่ตรงกับที่ script พิมพ์ หรือข้อความใน Figma เปลี่ยน' : 'Figma ตอบ error';
  const did = done ? `ตัดคำไปแล้ว ${done} ข้อความ ที่เหลือ${some ? 'อาจตัดไปแล้วบางส่วน' : 'ยังไม่ได้ตัด'}` : some ? 'อาจตัดไปแล้วบางส่วน' : 'ยังไม่ได้ตัดคำ';
  return `${did} · ${what}ไม่สำเร็จ ${run.fails} ครั้ง (${why})` +
    ` · สั่งตัดคำอีกครั้ง${done ? 'เพื่อทำต่อ' : ''}${at}`;
}

// The lines a read or write gone wrong answers with. done: what earlier writes of the run already did.
const notAll = (what, done) => `${what} · ${done === undefined ? 'ยังไม่ได้แก้ไฟล์ ลองสั่งใหม่' : `ตัดไปแล้ว ${done} ข้อความ สั่งซ้ำเพื่อทำต่อ`}`;
const GAP = 'อ่านข้อความจาก Figma ไม่ครบทุกส่วน', CHANGED = 'ข้อความใน Figma เปลี่ยนระหว่างอ่าน';
const RULES = 'skill ตัดคำเปลี่ยนรุ่นระหว่างทำ';
const BAD = 'อ่านผลที่ Figma ส่งกลับมาไม่ได้ · ลองสั่งใหม่';
const NOTFOUND = 'หาผลที่ Figma ส่งกลับมาไม่เจอ · ยังไม่ได้แก้ไฟล์ ลองสั่งใหม่';
const READS = 'Word break reads the text layers', WRITES = 'Word break writes break characters into the text layers';
// " · ใน Section “Login”": what the scope is, so that the line needs no explaining.
const KIND = { SECTION: ' Section', FRAME: ' frame', GROUP: ' group', COMPONENT: ' component', COMPONENT_SET: ' component set', INSTANCE: ' instance', TEXT: 'เลเยอร์', PAGE: 'หน้า' };
const scope = p => ` · ใน${(p.t && p.t.length === 1 && KIND[p.t[0]]) || ''} “${short(p.label, 60)}”`;
const fontLine = fonts => (fonts ? ` · ฟอนต์ ${fonts.join(', ')} ไม่มีบนเซิร์ฟเวอร์ Figma ที่โหมด MCP ใช้ ข้อความพวกนี้ใช้ปลั๊กอิน Tudkum ตัดแทน` : '');

// Breaks t already holds, as points() gives them, when each is after the one before it and between two
// graphemes of the text without them, never between a letter and its marks (ต|้อน). null when t holds none,
// or one elsewhere. Not named graphemes: no-node.js runs this file in one scope with breaks.mjs.
const CLUSTERS = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
function held(t) {
  const out = [], ok = new Set([...CLUSTERS.segment(strip(t))].map(g => g.index).filter(Boolean));
  let at = 0;
  for (let i = 0; i < t.length; i++) {
    if (t[i] === ZWSP || t[i] === WJ) out.push(t[i] === ZWSP ? at : -at); else at++;
  }
  return out.length && out.every((p, k) => ok.has(Math.abs(p)) && Math.abs(p) > (k ? Math.abs(out[k - 1]) : 0)) ? out : null;
}

// The row for distinct text t, '' when its layers are right as they are. mix: other layers hold it with
// breaks in other places, so they all get the breaks found here. mac: no Node here, and macOS's dictionary
// keeps some words whole that Node and the plugin split (ของคุณ). Then a text that only one form holds, and
// that already holds every break macOS would place, is right as it is.
function row(t, mix, mac) {
  const have = mac && !mix && held(t);
  if (have && points(strip(t)).every(p => have.includes(p))) return '';
  return mix || apply(t) !== t ? encode(points(strip(t))) : '';
}

// results: what use_figma returned in one run (gather). hist: what became of each call of the run (tries).
// Gives the code for the next call, or the line to answer with. The reads must chain from 0 through next
// with one hash; a write carries on from the newest. A call that gave no result, a read, a write or a restore
// part, is printed again once; after a second in a row, or an error a second call would only repeat, the
// line says what was not done.
// A result that is not whole (typed in by the model) answers BAD instead of throwing.
// v: the rules this seg breaks by. A read made under others gets no write.
export function seg(results, mac = false, v, hist = {}) {
  const t = hist.tries || [];
  let k = t.length;
  while (k && !t[k - 1].ok) k--;
  const run = { fails: t.length - k, err: k < t.length ? t[t.length - 1].err : '', errs: t.slice(k).map(x => x.err), base: hist.base || null };
  // What the run's calls already changed: the newest write's total, or every restore part's.
  const done = Math.max(0, ...results.filter(r => r.wb === 2).map(r => r.done)) + results.filter(r => r.wb === 3).reduce((n, r) => n + r.done, 0);
  try {
    if (run.fails && lost(run.err, done)) return { line: lost(run.err, done) };
    return results.some(r => r.wb === 3) || (!results.length && run.base && run.base.restore) ? restored(results, run) : segStep(results, mac, v, run);
  } catch { return { line: BAD }; }
}

// seg from text: Claude Code transcripts with the run's id n, or what the model piped in without. pipe: the
// transcripts hold nothing of run n, so the model is to send the results itself.
export function segText(text, n, mac = false, v) {
  let found = [], hist = {};
  try { found = gather(text, n); hist = tries(text, n); } catch {}
  if (found.length || hist.base) return seg(found, mac, v, hist);
  const t = hist.tries || [];
  if (n && !t.length) return { pipe: true };
  return { line: lost(t.length ? t[t.length - 1].err : '') || NOTFOUND };
}

// The line for a restore run. Every call's done counts, as each restored layers no call before it had. The
// rest comes from the first call of each part, chained from 0 through next as reads are: a part done again
// sees the break characters authors typed, which the first call put back. A missing part is printed again
// from the run's first call; without it (piped in), or after it failed twice, the run is left unfinished.
function restored(results, run = { fails: 0 }) {
  const parts = new Map(), chain = [];
  let done = 0;
  for (const r of results) if (r.wb === 3) { if (!parts.has(r.f)) parts.set(r.f, r); done += r.done; }
  for (let p = parts.get(0); p && !chain.includes(p); p = p.more ? parts.get(p.next) : null) chain.push(p);
  const end = chain.at(-1), need = !end ? 0 : end.more ? end.next : null;
  if (need !== null && run.base && run.fails < 2) return { fk: run.base.fk, description: run.base.description, code: run.base.code.replace('"from":0', `"from":${need}`) };
  if (!parts.size) return { line: `ยังไม่ได้เอาตัวตัดคำออก${run.fails ? ` · Figma ตอบ error ${run.fails} ครั้ง` : ''} · สั่งเอาตัดคำออกอีกครั้ง` };
  const first = chain[0] || parts.values().next().value, s = first.skip, sum = k => chain.reduce((n, p) => n + (p[k] || 0), 0);
  return { line: `เอาตัวตัดคำออกแล้ว ${done} ข้อความ${why({ ...s, font: s.font + sum('font') }, { other: sum('other'), changed: sum('changed'), failed: sum('failed') }, first.fonts)}` +
    `${first.fonts ? SERVER : ''}${chain.length && !chain.at(-1).more ? '' : ' · ยังไม่ครบ สั่งซ้ำเพื่อทำต่อ'}${scope(first)}` };
}

function segStep(results, mac, v, run = { fails: 0 }) {
  const reads = new Map(), parts = [];
  let last = null;
  for (const r of results) {
    if (r.wb === 1) reads.set(r.f, r);
    else if (!last || r.upto >= last.upto) last = r;
  }
  const done = last ? last.done : undefined;
  // A part missing: printed again from what any read of the run carries, or from the run's first call.
  const again = from => {
    const p = reads.values().next().value;
    if (run.fails >= 2) return { line: failed('อ่านข้อความจาก Figma ', run, done, p ? scope(p) : '') };
    if (p) return { fk: p.fk, description: READS, code: collectCode(p.fk, p.ids, p.n, p.v || '', from) };
    if (run.base) return { fk: run.base.fk, description: run.base.description, code: run.base.code.replace('"from":0', `"from":${from}`) };
    return { line: notAll(GAP, done) };
  };
  for (let p = reads.get(0); ; p = reads.get(p.next)) {
    if (!p) return again(parts.length ? parts.at(-1).next : 0);
    if (p.h !== (parts[0] || p).h) return { line: notAll(CHANGED, done) };
    parts.push(p);
    if (p.next === undefined) break;
    if (!p.u.length || p.next !== p.f + p.u.length) return { line: notAll(GAP, done) };
  }
  // A read that marked nothing out (no v) is whole whatever the rules; one under other rules is not.
  if (v !== undefined && parts[0].v && parts[0].v !== v) return { line: notAll(RULES, done) };
  // MCP mode lines end with the scope only: use_figma calls every file "Document".
  const first = parts[0], u = parts.flatMap(p => p.u), mix = new Set(parts.flatMap(p => p.mix || [])), at = scope(first);
  const s = first.skip, skipped = s.hidden + s.variable + s.font + s.lang;
  const rows = u.map((t, i) => row(t, mix.has(i), mac));
  // After the last write, or when every text left is right already: the layers of those count as same.
  if (last && (!last.more || rows.slice(last.upto).every(r => !r))) {
    const same = last.same + (last.more ? first.layers - last.done - last.same - last.skip + skipped : 0);
    return { line: `ตัดคำแล้ว ${last.done} ข้อความ${same ? ` · ถูกอยู่แล้ว ${same}` : ''}${last.skip ? ` · ข้าม ${last.skip}` : ''}${fontLine(last.fonts)}${at}` };
  }
  if (!last && !rows.some(Boolean)) {
    return { line: first.layers || why(first.skip)
      ? `ตัดคำแล้ว 0 ข้อความ${first.layers ? ` · ถูกอยู่แล้ว ${first.layers}` : ''}${why(first.skip, {}, first.fonts)}${first.fonts ? SERVER : ''}${at}`
      : `${NOTHING}${at}` };
  }
  // The write gave no result twice in a row: it is not printed a third time.
  if (run.fails >= 2) return { line: failed('เขียนตัวตัดคำลง Figma ', run, done, at, true) };
  // Layers marked right since an earlier run count as same from the start.
  const f = last ? last.upto : 0, sum = last ? [last.done, last.same, last.skip] : [0, first.ok || 0, skipped], rv = first.v || '';
  // Each run of texts that are right already goes as one number, the count, so the model copies no runs of commas.
  // A second try of a write the key refused (one character miscopied, most often in a run that repeats) goes
  // with such runs packed, so that it is not the same copy again.
  const ents = [], packed = run.fails === 1 && /not copied exactly/.test(run.err);
  for (let i = f, k = f; i < rows.length; i = k) {
    while (k < rows.length && !rows[k]) k++;
    ents.push(k > i ? String(k - i) : packed ? pack(rows[k++]) : rows[k++]);
  }
  const job = (rows, key) => ({ ids: first.ids, n: first.n, v: rv, f, rows, key, sum, ms: MS });
  // As many entries as keep the code under CAP, one at least.
  const room = CAP - build(job('', 4294967295), opApplyPacked, rootsById, true).length;
  let t = 1, len = ents[0].length;
  while (t < ents.length && len + 1 + ents[t].length <= room) len += 1 + ents[t++].length;
  const r = ents.slice(0, t).join(',');
  const exact = `${u.slice(f).join('\n')}\n${u.slice(f).map((t, k) => (mix.has(f + k) ? 1 : 0)).join('')}\n${first.ok || 0}\n${rv}`;
  return { fk: first.fk, description: WRITES, code: build(job(r, fnv(`${u.map(strip).join('\n')}\n${exact}\n${f}\n${r}\n${sum}`)), opApplyPacked, rootsById, true) };
}
