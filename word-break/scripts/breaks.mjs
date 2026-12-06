// Where to put invisible break controls so Figma wraps on word boundaries.
// Thai, Lao, Khmer, Burmese: Figma treats a run as one long word -> U+200B at word boundaries.
// Japanese, Chinese, Korean: Figma may break between any two characters -> U+2060 inside words.
// Figma already keeps CJK punctuation and small kana off line starts, so no kinsoku rules here.
export const ZWSP = '\u200B', WJ = '\u2060';

const SEA = /[\u0E00-\u0EFF\u1000-\u109F\u1780-\u17FF\u19E0-\u19FF]/u;
const LATIN = /\p{Script=Latin}/u;
const DIGIT = /\p{Nd}/u;
const HANGUL = /\p{Script=Hangul}/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HAN_KANA = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u30FC]/u;
const FULL_WIDTH = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u30FF\uFF00-\uFF60]/u;
// A line never starts with these. "' can open or close, so they stick on both sides.
const NO_START = /[\s.,:;!?)\]}\u201D\u2019\u00BB%"'\u0E2F\u0E46\u0EC6\u17D4-\u17D7\u104A\u104B\u3001\u3002\u30FB\uFF01\uFF09\uFF0C\uFF0E\uFF1A\uFF1B\uFF1F\u300D\u300F\u3011]/u;
// A line never ends with these.
const NO_END = /[\s.(\[{\u201C\u2018\u00AB"'\u0E3F$\u20AC\u00A3\u00A5\uFF08\u300C\u300E\u3010]/u;

const words = new Intl.Segmenter(undefined, { granularity: 'word' }); // dictionaries do not depend on locale
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export const strip = text => text.replace(/[\u200B\u2060]/g, '');

// Width in em: CJK characters are about 1em, everything else about half.
const em = s => [...graphemes.segment(s)].reduce((n, g) => n + (FULL_WIDTH.test(g.segment) ? 1 : 0.55), 0);

// Offsets (UTF-16, into text without break controls) and the character to insert there.
// jaPhrases: optional (text) => string[] such as BudouX parser.parse, for phrase breaks in Japanese.
// maxEm: box width / font size. A phrase wider than that falls back to word breaks inside it.
export function breakPoints(text, { cjk = { ja: false, zh: false, ko: true }, keep = [], jaPhrases, maxEm = Infinity } = {}) {
  const locked = new Set();
  for (const w of keep) {
    for (let i = text.indexOf(w); i !== -1; i = text.indexOf(w, i + 1)) {
      for (let j = i + 1; j < i + w.length; j++) locked.add(j);
    }
  }
  const starts = new Set([...words.segment(text)].map(s => s.index));
  // Chrome's ICU always breaks around these; stock ICU (Node) joins letter:letter.
  for (const m of text.matchAll(/[:：﹕．]/g)) starts.add(m.index).add(m.index + 1);
  const isJa = KANA.test(text);
  let phraseStarts = null;
  if (isJa && cjk.ja && jaPhrases) {
    phraseStarts = new Set();
    let pos = 0;
    for (const p of jaPhrases(text)) {
      phraseStarts.add(pos);
      if (em(p) > maxEm) for (const s of words.segment(p)) phraseStarts.add(pos + s.index);
      pos += p.length;
    }
  }
  const g = [...graphemes.segment(text)].map(s => s.segment);
  const out = [];
  let i = 0;
  for (let k = 0; k < g.length - 1; k++) {
    i += g[k].length;
    if (locked.has(i)) continue;
    const a = [...g[k]], b = [...g[k + 1]];
    const aEnd = a.at(-1), a0 = a[0], b0 = b[0];
    if (NO_END.test(aEnd) || NO_START.test(b0)) continue;

    if (SEA.test(a0) || SEA.test(b0)) {
      if (DIGIT.test(a0)) continue; // a number stays with the word after it (its unit)
      if (starts.has(i) || DIGIT.test(b0) || LATIN.test(a0) !== LATIN.test(b0)) out.push({ index: i, char: ZWSP });
      continue;
    }
    if (HANGUL.test(a0) || HANGUL.test(b0)) {
      if (cjk.ko) out.push({ index: i, char: WJ }); // keep-all: Korean breaks only at spaces
      continue;
    }
    if (!cjk[isJa ? 'ja' : 'zh']) continue;
    if (phraseStarts) {
      if ((HAN_KANA.test(a0) || HAN_KANA.test(b0)) && !phraseStarts.has(i)) out.push({ index: i, char: WJ });
    } else if (HAN_KANA.test(b0) && (DIGIT.test(a0) || (HAN_KANA.test(a0) && !starts.has(i)))) {
      out.push({ index: i, char: WJ });
    }
  }
  return out;
}

export function apply(text, opts) {
  const t = strip(text);
  let s = '', last = 0;
  for (const p of breakPoints(t, opts)) { s += t.slice(last, p.index) + p.char; last = p.index; }
  return s + t.slice(last);
}

// Shows ZWSP as | and WJ as + for checking by eye.
export const show = s => s.replace(/\u200B/g, '|').replace(/\u2060/g, '+');

// jaPhrases: pass BudouX's parser.parse to also check phrase mode.
export function selfTest(jaPhrases) {
  const eq = (input, want, opts) => {
    const got = show(apply(input, opts));
    if (got !== want) throw new Error(`${input}\n want ${want}\n got  ${got}`);
  };
  eq('โอนเงินผ่านพร้อมเพย์', 'โอน|เงิน|ผ่าน|พร้อม|เพย์');
  eq('ของดีๆราคาถูก', 'ของ|ดีๆ|ราคา|ถูก');
  eq('วันที่ 9 พ.ย. 2569', 'วัน|ที่ 9 พ.ย. 2569');
  eq('โอนผ่าน(พร้อมเพย์)ได้', 'โอน|ผ่าน|(พร้อม|เพย์)|ได้');
  eq('“สวัสดี”ครับ', '“สวัสดี”|ครับ');
  eq('กดปุ่ม"ยืนยัน"เพื่อโอน', 'กด|ปุ่ม"ยืนยัน"เพื่อ|โอน');
  eq('โอนผ่านPromptPayได้ทันที', 'โอน|ผ่าน|PromptPay|ได้|ทันที');
  eq('฿1,500.00', '฿1,500.00');
  eq('ค่าธรรมเนียม0บาท', 'ค่า|ธรรมเนียม|0บาท');
  eq('ราคา๑๒๓บาท', 'ราคา|๑๒๓บาท');
  eq('ร้อยละ50%ของยอด', 'ร้อย|ละ|50%|ของ|ยอด');
  eq('ดูที่www.example.comได้เลย', 'ดู|ที่|www.example.com|ได้|เลย');
  eq('อีเมลhello@example.comนะ', 'อีเมล|hello@example.com|นะ');
  eq('หมายเหตุ:กรุณา', 'หมายเหตุ:|กรุณา');
  eq('แอปเป๋าตัง', 'แอป|เป๋าตัง', { keep: ['เป๋าตัง'] });
  eq('ຊ້າໆໄປ', 'ຊ້າໆ|ໄປ');
  // Dictionary splits differ between ICU versions (Chrome vs Node), so only check the full stop.
  const km = show(apply('ខ្ញុំទៅផ្សារ។ខ្ញុំទិញត្រី'));
  if (km.includes('|។') || !km.includes('។|')) throw new Error(`Khmer full stop: ${km}`);
  eq('ကျွန်တော်ဈေးသွားတယ်။', 'ကျွန်တော်|ဈေးသွား|တယ်။');
  eq('이 앱으로 송금', '이 앱+으+로 송+금');
  eq('このアプリ', 'このアプリ');
  eq('このアプリ', 'こ+のア+プ+リ', { cjk: { ja: true } });
  eq('1,500円です', '1,500+円で+す', { cjk: { ja: true } });
  eq('银行卡号', '银+行卡号', { cjk: { zh: true } });
  eq('Ngân hàng Việt Nam', 'Ngân hàng Việt Nam');
  const once = apply('โอนเงินผ่านพร้อมเพย์ 이 앱으로');
  if (apply(once) !== once) throw new Error('not idempotent');
  if (!jaPhrases) return 'ok (phrase mode not checked)';

  const ja = { cjk: { ja: true }, jaPhrases };
  eq('このアプリなら、いつでも', 'こ+のア+プ+リ+な+ら、い+つ+で+も', ja);
  eq('お客様の口座から', 'お+客+様+のロ+座+か+ら'.replace('ロ', '口'), ja);
  eq('安心・安全なオンラインバンキング', '安+心・+安+全+なオ+ン+ラ+イ+ン+バ+ン+キ+ン+グ', ja);
  eq('安心・安全なオンラインバンキング', '安+心・+安+全+なオ+ン+ラ+イ+ンバ+ン+キ+ン+グ', { ...ja, maxEm: 7 });
  eq('引き落とします。', '引+き+落+と+し+ま+す。', ja);
  eq('引き落とします。', '引+き+落+と+しま+す。', { ...ja, maxEm: 7 });
  return 'ok';
}
