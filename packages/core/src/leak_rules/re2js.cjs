'use strict';
/**
 * RE2 (Go regexp) to JavaScript RegExp translator.
 *
 * The rule engine matches over "byte strings": each UTF-8 byte of the input is one
 * JavaScript character (latin1). That keeps every offset identical to Go, which
 * indexes strings by byte. Go's regexp, though, matches runes, so every construct
 * that can match a non-ASCII character (`.`, `[^...]`, `\W`, `\S`, `\D`) is
 * emitted as "one ASCII byte from the set, or one whole UTF-8 sequence".
 *
 * The output uses no JavaScript flags. `(?i)` is expanded to explicit ASCII case
 * classes (Go folds ASCII the same way), `(?s)` changes what `.` emits, and the
 * capture-group numbering of the source pattern is preserved, since secret
 * extraction depends on it. Nothing here needs RegExp modifiers or the `u` flag,
 * so the result runs on every Node version.
 *
 * Unsupported RE2 features (backreferences don't exist in RE2; \p{..} Unicode
 * classes, (?U), (?m) and non-ASCII case folding are not used by the rule pack)
 * throw, so a rule we cannot translate exactly is refused, never approximated.
 */

// One whole non-ASCII "rune" in the byte domain, decoded exactly as Go's
// utf8.DecodeRune does: a well-formed sequence (RFC 3629, no overlongs, no
// surrogates) is one rune; any other byte >= 0x80 is one rune by itself (U+FFFD,
// width 1). The stray-byte branch refuses any byte that starts a well-formed
// sequence, so every byte string splits into runes in exactly one way. (A looser
// form let a valid 2-byte character also be read as two stray bytes: that both
// differed from Go and made failing matches backtrack exponentially.)
const UTF8_VALID = '[\\xc2-\\xdf][\\x80-\\xbf]|\\xe0[\\xa0-\\xbf][\\x80-\\xbf]|[\\xe1-\\xec\\xee\\xef][\\x80-\\xbf]{2}|\\xed[\\x80-\\x9f][\\x80-\\xbf]'
    + '|\\xf0[\\x90-\\xbf][\\x80-\\xbf]{2}|[\\xf1-\\xf3][\\x80-\\xbf]{3}|\\xf4[\\x80-\\x8f][\\x80-\\xbf]{2}';
const RUNE_NONASCII = '(?:' + UTF8_VALID + '|(?!' + UTF8_VALID + ')[\\x80-\\xff])';

const POSIX = {
    alnum: '0-9A-Za-z', alpha: 'A-Za-z', ascii: '\x00-\x7f', blank: '\t ', cntrl: '\x00-\x1f\x7f',
    digit: '0-9', graph: '!-~', lower: 'a-z', print: ' -~', punct: '!-/:-@[-`{-~',
    space: '\t\n\x0b\f\r ', upper: 'A-Z', word: '0-9A-Za-z_', xdigit: '0-9A-Fa-f',
};

class CharSet {
    constructor() { this.bits = new Array(128).fill(false); this.nonAscii = false; }
    add(lo, hi = lo) { for (let c = lo; c <= hi && c < 128; c++) this.bits[c] = true; if (hi >= 128) this.nonAscii = true; return this; }
    addSpec(spec) { // e.g. "0-9A-Za-z_"
        for (let i = 0; i < spec.length; i++) {
            const lo = spec.charCodeAt(i);
            if (spec[i + 1] === '-' && i + 2 < spec.length) { this.add(lo, spec.charCodeAt(i + 2)); i += 2; } else this.add(lo);
        }
        return this;
    }
    union(o) { for (let c = 0; c < 128; c++) if (o.bits[c]) this.bits[c] = true; if (o.nonAscii) this.nonAscii = true; return this; }
    negate() { for (let c = 0; c < 128; c++) this.bits[c] = !this.bits[c]; this.nonAscii = !this.nonAscii; return this; }
    fold() {
        for (let c = 65; c <= 90; c++) { if (this.bits[c] || this.bits[c + 32]) { this.bits[c] = true; this.bits[c + 32] = true; } }
        return this;
    }
    count() { let n = 0; for (let c = 0; c < 128; c++) if (this.bits[c]) n++; return n; }
}

const ESC_CLASS = {
    d: () => new CharSet().addSpec('0-9'),
    w: () => new CharSet().addSpec('0-9A-Za-z_'),
    s: () => new CharSet().addSpec('\t\n\f\r '),
};

function hex2(c) { return '\\x' + c.toString(16).padStart(2, '0'); }
function emitChar(c) { return /[0-9A-Za-z_]/.test(String.fromCharCode(c)) ? String.fromCharCode(c) : hex2(c); }

function emitSet(set) {
    const n = set.count();
    let ascii = '';
    if (n === 128) ascii = '[\\x00-\\x7f]';
    else if (n === 1) { for (let c = 0; c < 128; c++) if (set.bits[c]) ascii = emitChar(c); }
    else if (n > 1) {
        let body = '';
        for (let c = 0; c < 128; c++) {
            if (!set.bits[c]) continue;
            let e = c; while (e + 1 < 128 && set.bits[e + 1]) e++;
            body += e === c ? hex2(c) : e === c + 1 ? hex2(c) + hex2(e) : hex2(c) + '-' + hex2(e);
            c = e;
        }
        ascii = '[' + body + ']';
    }
    if (!set.nonAscii) return n === 0 ? '[^\\x00-\\xff]' : ascii;
    if (n === 0) return RUNE_NONASCII;
    return '(?:' + ascii + '|' + RUNE_NONASCII + ')';
}

function utf8Bytes(cp) { return Buffer.from(String.fromCodePoint(cp), 'utf8'); }

/**
 * Translate one RE2 pattern. Returns { source, groups } where `groups` is the
 * number of capture groups (unchanged from the input pattern).
 */
function translate(pattern) {
    let i = 0;
    let out = '';
    let flags = { i: false, s: false };
    const stack = [];
    let groups = 0;
    const src = pattern;

    const fail = (msg) => { throw new Error(`re2js: ${msg} at ${i} in /${src}/`); };
    const peek = (k = 0) => src[i + k];

    function applyFlags(spec) {
        let neg = false;
        const f = { ...flags };
        for (const ch of spec) {
            if (ch === '-') { neg = true; continue; }
            if (ch === 'i') f.i = !neg;
            else if (ch === 's') f.s = !neg;
            else fail(`unsupported flag ${ch}`);
        }
        return f;
    }

    function literalSet(cp) {
        if (cp >= 128) return null;
        const s = new CharSet().add(cp);
        return flags.i ? s.fold() : s;
    }

    function emitLiteral(cp) {
        if (cp >= 128) { out += '(?:'; for (const b of utf8Bytes(cp)) out += hex2(b); out += ')'; return; }
        out += emitSet(literalSet(cp));
    }

    // Parse one escape (after the backslash). Returns { set } for class escapes,
    // { cp } for a literal code point, or { raw } for zero-width assertions.
    function parseEscape(inClass) {
        const c = src[i++];
        if (c === undefined) fail('trailing backslash');
        if ('dws'.includes(c)) return { set: ESC_CLASS[c]() };
        if ('DWS'.includes(c)) return { set: ESC_CLASS[c.toLowerCase()]().negate() };
        if (!inClass) {
            if (c === 'b') return { raw: '\\b' };
            if (c === 'B') return { raw: '\\B' };
            if (c === 'A') return { raw: '^' };
            if (c === 'z') return { raw: '$' };
            if (c === 'Q') {
                const end = src.indexOf('\\E', i);
                const lit = end < 0 ? src.slice(i) : src.slice(i, end);
                i = end < 0 ? src.length : end + 2;
                return { lit };
            }
        }
        const simple = { n: 10, t: 9, r: 13, f: 12, v: 11, a: 7 };
        if (c in simple) return { cp: simple[c] };
        if (c === 'x') {
            if (src[i] === '{') {
                const end = src.indexOf('}', i);
                if (end < 0) fail('bad \\x{');
                const cp = parseInt(src.slice(i + 1, end), 16); i = end + 1; return { cp };
            }
            const h = src.slice(i, i + 2); if (!/^[0-9A-Fa-f]{2}$/.test(h)) fail('bad \\x'); i += 2;
            return { cp: parseInt(h, 16) };
        }
        if (/[0-7]/.test(c)) {
            if (c !== '0' && !/[0-7]/.test(src[i] || '')) fail('backreference (not RE2)');
            let o = c; while (o.length < 3 && /[0-7]/.test(src[i] || '')) o += src[i++];
            return { cp: parseInt(o, 8) };
        }
        if (/[A-Za-z]/.test(c)) fail(`unsupported escape \\${c}`);
        return { cp: c.codePointAt(0) };
    }

    function parseClass() {
        // at '[' already consumed
        let negated = false;
        if (src[i] === '^') { negated = true; i++; }
        const set = new CharSet();
        let first = true;
        while (i < src.length && (src[i] !== ']' || first)) {
            first = false;
            if (src.startsWith('[:', i)) {
                const end = src.indexOf(':]', i + 2);
                if (end < 0) fail('bad posix class');
                let name = src.slice(i + 2, end); let neg = false;
                if (name.startsWith('^')) { neg = true; name = name.slice(1); }
                if (!(name in POSIX)) fail(`unknown posix class ${name}`);
                const s = new CharSet().addSpec(POSIX[name]); if (neg) s.negate();
                set.union(s); i = end + 2; continue;
            }
            let lo;
            if (src[i] === '\\') {
                i++;
                const e = parseEscape(true);
                if (e.set) { set.union(e.set); continue; }
                lo = e.cp;
            } else { lo = src.codePointAt(i); i += lo > 0xffff ? 2 : 1; }
            if (src[i] === '-' && src[i + 1] !== undefined && src[i + 1] !== ']') {
                i++;
                let hi;
                if (src[i] === '\\') { i++; const e = parseEscape(true); if (e.set) fail('range to class'); hi = e.cp; }
                else { hi = src.codePointAt(i); i += hi > 0xffff ? 2 : 1; }
                if (hi < lo) fail('bad range');
                if (hi >= 128) { set.add(lo, Math.min(hi, 127)); set.nonAscii = true; if (lo >= 128 && hi < 0x10ffff) fail('non-ASCII range in class'); }
                else set.add(lo, hi);
            } else {
                if (lo >= 128) fail('non-ASCII literal in class');
                set.add(lo);
            }
        }
        if (src[i] !== ']') fail('unterminated class');
        i++;
        if (flags.i) set.fold();
        if (negated) set.negate();
        return set;
    }

    function tryQuantifier() {
        const m = /^\{(\d+)(,(\d*))?\}/.exec(src.slice(i));
        if (!m) return false;
        out += m[0]; i += m[0].length;
        if (src[i] === '?') { out += '?'; i++; }
        return true;
    }

    while (i < src.length) {
        const c = src[i];
        if (c === '\\') {
            i++;
            const e = parseEscape(false);
            if (e.raw !== undefined) out += e.raw;
            else if (e.set) out += emitSet(flags.i ? e.set.fold() : e.set);
            else if (e.lit !== undefined) {
                // \Q...\E: each char literal; wrap so a following quantifier binds to the last char only, as in RE2
                for (const ch of e.lit) emitLiteral(ch.codePointAt(0));
            } else emitLiteral(e.cp);
        } else if (c === '[') {
            i++; out += emitSet(parseClass());
        } else if (c === '.') {
            i++; out += flags.s ? '(?:[\\x00-\\x7f]|' + RUNE_NONASCII + ')' : '(?:[\\x00-\\x09\\x0b-\\x7f]|' + RUNE_NONASCII + ')';
        } else if (c === '(') {
            i++;
            if (src[i] === '?') {
                i++;
                if (src[i] === 'P' && src[i + 1] === '<') { i = src.indexOf('>', i) + 1; stack.push(flags); out += '('; groups++; continue; }
                if (src[i] === '<') { i = src.indexOf('>', i) + 1; stack.push(flags); out += '('; groups++; continue; }
                if (src[i] === ':') { i++; stack.push(flags); out += '(?:'; continue; }
                const m = /^([-ismU]+)([:)])/.exec(src.slice(i));
                if (!m) fail('unsupported group syntax');
                i += m[0].length;
                if (m[2] === ')') { flags = applyFlags(m[1]); continue; }
                stack.push(flags); flags = applyFlags(m[1]); out += '(?:'; continue;
            }
            stack.push(flags); out += '('; groups++;
        } else if (c === ')') {
            if (!stack.length) fail('unbalanced )');
            flags = stack.pop(); out += ')'; i++;
        } else if (c === '|') { out += '|'; i++; }
        else if (c === '^' || c === '$') { out += c; i++; }
        else if (c === '*' || c === '+' || c === '?') {
            out += c; i++;
            if (src[i] === '?') { out += '?'; i++; }
            if (src[i] === '+') fail('possessive quantifier');
        } else if (c === '{') {
            if (!tryQuantifier()) { emitLiteral(123); i++; }
        } else {
            const cp = src.codePointAt(i); i += cp > 0xffff ? 2 : 1; emitLiteral(cp);
        }
    }
    if (stack.length) fail('unbalanced (');
    // sanity: the result must compile
    new RegExp(out);
    return { source: out, groups };
}

module.exports = { translate, RUNE_NONASCII };
