'use strict';
/**
 * Required-literal anchors: a speed-up that changes no result.
 *
 * JavaScript's backtracking engine tries a rule at every position of the text. Many
 * gitleaks rules start with a lazy prefix such as `[\w.-]{0,50}?(?i:[\w.-]{0,50}?…)`,
 * which costs thousands of steps per position on long runs of word characters
 * (about 40 s per MB with every rule's keyword present). RE2 does not pay that.
 *
 * Most rules, though, cannot match unless a fixed piece of text (the "anchor": a
 * literal such as `meraki`, or one of several) appears inside the match, at most
 * `before` bytes after the match's start. So a match can only start in
 * [occurrence - before, occurrence] for some occurrence of the anchor. findAllAnchored
 * tries exactly those start positions, in order, with a sticky copy of the same
 * regex, which returns the same match the unanchored search returns at that start.
 * The first start that matches is therefore the leftmost match, as before.
 *
 * The analysis reads the translated JavaScript source (re2js output: byte-domain,
 * no flags, a small fixed syntax). Occurrences are searched case-insensitively,
 * which can only add candidate positions, never remove one.
 */

const MIN_ANCHOR = 3;

function parse(src) {
    let i = 0;
    const byte = () => {
        if (src[i] === '\\') {
            const c = src[i + 1];
            if (c === 'x') { const v = parseInt(src.substr(i + 2, 2), 16); i += 4; return v; }
            i += 2; return c.charCodeAt(0);
        }
        return src.charCodeAt(i++);
    };
    function parseClass() {
        i++; // [
        let neg = false;
        if (src[i] === '^') { neg = true; i++; }
        const set = new Set();
        while (src[i] !== ']') {
            const lo = byte();
            if (src[i] === '-' && src[i + 1] !== ']') { i++; const hi = byte(); for (let c = lo; c <= hi; c++) set.add(c); } else set.add(lo);
        }
        i++;
        if (!neg) return set;
        const out = new Set(); for (let c = 0; c < 256; c++) if (!set.has(c)) out.add(c); return out;
    }
    function quant(item) {
        const c = src[i];
        if (c === '*') { item.min = 0; item.max = Infinity; i++; }
        else if (c === '+') { item.min = 1; item.max = Infinity; i++; }
        else if (c === '?') { item.min = 0; item.max = 1; i++; }
        else if (c === '{') {
            const m = /^\{(\d+)(,(\d*))?\}/.exec(src.slice(i));
            if (!m) return item;
            item.min = +m[1]; item.max = m[2] === undefined ? +m[1] : m[3] === '' ? Infinity : +m[3];
            i += m[0].length;
        } else return item;
        if (src[i] === '?') i++;
        return item;
    }
    function parseAlts() {
        const alts = [[]];
        while (i < src.length && src[i] !== ')') {
            const c = src[i];
            if (c === '|') { alts.push([]); i++; continue; }
            let node;
            if (c === '(') {
                const look = src.startsWith('(?!', i) || src.startsWith('(?=', i);
                i += look || src.startsWith('(?:', i) ? 3 : 1;
                const alts = parseAlts();
                i++; // )
                node = look ? { t: 'zw' } : { t: 'grp', alts };
            } else if (c === '[') node = { t: 'set', set: parseClass() };
            else if (c === '^' || c === '$') { i++; node = { t: 'zw' }; }
            else if (c === '\\' && (src[i + 1] === 'b' || src[i + 1] === 'B')) { i += 2; node = { t: 'zw' }; }
            else node = { t: 'set', set: new Set([byte()]) };
            alts[alts.length - 1].push(quant({ node, min: 1, max: 1 }));
        }
        return alts;
    }
    const alts = parseAlts();
    if (i !== src.length) throw new Error('anchor: unbalanced');
    return alts;
}

function maxLen(node) {
    if (node.t === 'set') return 1;
    if (node.t === 'zw') return 0;
    let best = 0;
    for (const seq of node.alts) {
        let n = 0;
        for (const it of seq) n += it.max === 0 ? 0 : maxLen(it.node) * it.max;
        best = Math.max(best, n);
    }
    return best;
}

function lowerByte(c) { return c >= 65 && c <= 90 ? c + 32 : c; }

// The single (case-folded) byte an item always matches, or null.
function litChar(it) {
    if (it.min !== 1 || it.max !== 1 || it.node.t !== 'set') return null;
    const s = new Set([...it.node.set].map(lowerByte));
    return s.size === 1 ? String.fromCharCode([...s][0]) : null;
}

function anchorOfSeq(seq) {
    let before = 0;
    for (let k = 0; k < seq.length; k++) {
        const it = seq[k];
        if (it.min >= 1) {
            let lit = '';
            for (let q = k; q < seq.length; q++) { const ch = litChar(seq[q]); if (ch === null) break; lit += ch; }
            if (lit.length >= MIN_ANCHOR) return { lits: [lit], before };
            if (it.node.t === 'grp' && it.max === 1) {
                const sub = anchorOfAlts(it.node.alts);
                if (sub) return { lits: sub.lits, before: before + sub.before };
            }
        }
        const ml = it.max === 0 ? 0 : maxLen(it.node) * it.max;
        if (!Number.isFinite(ml)) return null;
        before += ml;
    }
    return null;
}

function anchorOfAlts(alts) {
    const lits = new Set();
    let before = 0;
    for (const seq of alts) {
        const a = anchorOfSeq(seq);
        if (!a) return null;
        a.lits.forEach((l) => lits.add(l));
        before = Math.max(before, a.before);
    }
    return { lits: [...lits], before };
}

/** Anchor for a translated source, or null when the rule has none. */
function analyze(source) {
    try { return anchorOfAlts(parse(source)); } catch (_e) { return null; }
}

/**
 * Same result as findAll(reG, s) for a regex with a required anchor; `lower` is
 * s with ASCII letters lowercased. Matches can never be empty (an anchor is at
 * least MIN_ANCHOR bytes long and lies inside every match).
 */
function findAllAnchored(reY, anchor, s, lower) {
    const occ = [];
    for (const lit of anchor.lits) for (let p = lower.indexOf(lit); p !== -1; p = lower.indexOf(lit, p + 1)) occ.push(p);
    if (!occ.length) return [];
    occ.sort((a, b) => a - b);
    const out = [];
    let prevEnd = 0;  // no match may start before this
    let tried = 0;    // every start before this has been tried and failed (or is covered)
    for (let k = 0; k < occ.length; k++) {
        const o = occ[k];
        if (o < prevEnd) continue;
        const lo = Math.max(prevEnd, tried, o - anchor.before);
        for (let st = lo; st <= o; st++) {
            reY.lastIndex = st;
            const m = reY.exec(s);
            if (m) {
                const end = st + m[0].length;
                out.push([st, end, m]);
                prevEnd = end;
                break;
            }
        }
        tried = Math.max(tried, o + 1, prevEnd);
    }
    return out;
}

module.exports = { analyze, findAllAnchored, _internals: { parse, maxLen } };
