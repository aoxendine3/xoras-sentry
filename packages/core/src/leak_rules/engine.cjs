'use strict';
/**
 * Leak rule engine: a line-for-line port of gitleaks' detector (v8.30.1,
 * detect/detect.go, detect/codec/*, config/allowlist.go) so that, for the same
 * fragment and the same rule pack, it reports the same findings: same rule, same
 * lines and columns, same secret.
 *
 * Everything runs over "byte strings" (one latin1 char per UTF-8 byte), so offsets
 * match Go's byte indexing; the regexes come from re2js, which matches runes the
 * way Go does. Secrets are returned to callers as UTF-8 strings.
 *
 * gitleaks is MIT licensed, Copyright (c) 2019 Zachary Rice. See NOTICE.
 */

const { translate } = require('./re2js.cjs');
const { analyze, findAllAnchored } = require('./anchor.cjs');

const GITLEAKS_ALLOW = 'gitleaks:allow';
const DEFAULT_MAX_DECODE_DEPTH = 5;

// ---------------------------------------------------------------- helpers
function toBytes(str) { return Buffer.from(str, 'utf8').toString('latin1'); }
function fromBytes(bstr) { return Buffer.from(bstr, 'latin1').toString('utf8'); }

function compile(goPattern, withAnchor = false) {
    const { source, groups } = translate(goPattern);
    const c = { go: goPattern, re: new RegExp(source), reG: new RegExp(source, 'g'), groups, anchor: null };
    if (withAnchor) {
        c.anchor = analyze(source);
        if (c.anchor) c.reY = new RegExp(source, 'y');
    }
    return c;
}

// Go joinRegexOr: "(?:" + p1 + "|" + p2 + ... + ")". Flags set inside one pattern
// carry into the patterns after it, exactly as in Go, because we translate the join.
function joinOr(patterns) { return patterns.length ? compile('(?:' + patterns.join('|') + ')') : null; }

// Go regexp FindAllStringIndex: non-overlapping, leftmost-first; an empty match
// directly after the previous match is skipped.
function findAll(reG, s) {
    const out = [];
    reG.lastIndex = 0;
    let prevEnd = -1;
    let m;
    while ((m = reG.exec(s)) !== null) {
        const start = m.index, end = start + m[0].length;
        if (end === start) {
            reG.lastIndex = start + 1;
            if (start === prevEnd) continue;
        }
        out.push([start, end, m]);
        prevEnd = end;
        if (reG.lastIndex > s.length) break;
    }
    return out;
}

function trimNewlines(s) { let a = 0, b = s.length; while (a < b && s[a] === '\n') a++; while (b > a && s[b - 1] === '\n') b--; return s.slice(a, b); }

// Shannon entropy as Go computes it: rune counts over byte length.
function shannonEntropy(bstr) {
    if (!bstr) return 0;
    const counts = new Map();
    for (const ch of fromBytes(bstr)) counts.set(ch, (counts.get(ch) || 0) + 1);
    const inv = 1 / bstr.length;
    let e = 0;
    for (const n of counts.values()) { const f = n * inv; e -= f * Math.log2(f); }
    return e;
}

function asciiLower(s) { return s.replace(/[A-Z]+/g, (x) => x.toLowerCase()); }

// ---------------------------------------------------------------- codec (detect/codec)
const PRINTABLE = (b) => b > 0x08 && b < 0x7f;
function isPrintableAscii(bstr) { for (let i = 0; i < bstr.length; i++) if (!PRINTABLE(bstr.charCodeAt(i))) return false; return true; }
const HEXV = (c) => (c >= 48 && c <= 57) ? c - 48 : (c >= 65 && c <= 70) ? c - 55 : (c >= 97 && c <= 102) ? c - 87 : 0xff;

function decodeBase64(v) {
    if (!/[0-9+/\-_]/.test(v)) return '';
    // StdEncoding: strict alphabet, padded to a multiple of 4
    if (/^[A-Za-z0-9+/]*={0,2}$/.test(v) && v.length % 4 === 0) {
        const pad = v.endsWith('==') ? 2 : v.endsWith('=') ? 1 : 0;
        if (!(pad && v.length === pad)) {
            const d = Buffer.from(v, 'base64').toString('latin1');
            if (isPrintableAscii(d)) return d;
        }
    }
    // RawURLEncoding: URL alphabet, no padding, length % 4 != 1
    if (/^[A-Za-z0-9\-_]*$/.test(v) && v.length % 4 !== 1) {
        const d = Buffer.from(v.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('latin1');
        if (isPrintableAscii(d)) return d;
    }
    return '';
}

function decodeHex(v) {
    if (v.length % 2 !== 0) return '';
    if (!/[0-9]/.test(v)) return '';
    let out = '';
    for (let i = 0; i < v.length; i += 2) {
        const n1 = HEXV(v.charCodeAt(i)), n2 = HEXV(v.charCodeAt(i + 1));
        if ((n1 | n2) === 0xff) return '';
        const b = ((n1 << 4) | n2) & 0xff;
        if (!PRINTABLE(b)) return '';
        out += String.fromCharCode(b);
    }
    return out;
}

function decodePercent(v) {
    let out = '';
    let i = 0;
    while (i < v.length) {
        if (v[i] === '%' && i + 2 < v.length) {
            const n1 = HEXV(v.charCodeAt(i + 1)), n2 = HEXV(v.charCodeAt(i + 2));
            if ((n1 | n2) !== 0xff) {
                const b = ((n1 << 4) | n2) & 0xff;
                if (!PRINTABLE(b)) return '';
                out += String.fromCharCode(b); i += 3; continue;
            }
        }
        out += v[i]; i++;
    }
    return out;
}

function runeBytes(cp) {
    if (cp >= 0xd800 && cp <= 0xdfff) cp = 0xfffd; // Go encodes surrogates as RuneError
    return toBytes(String.fromCodePoint(cp));
}

const UNI = {
    codePoint: compile('U\\+([a-fA-F0-9]{4}).?'),
    multiCodePoint: compile('(?:U\\+[a-fA-F0-9]{4}(?:\\s|$))+'),
    escape: compile('(?i)\\\\{1,2}u([a-fA-F0-9]{4})'),
    multiEscape: compile('(?i)(?:\\\\{1,2}u[a-fA-F0-9]{4})+'),
};

function decodeMultiCodePoint(seq) {
    if (!seq) return '';
    const cps = seq.split(/[\t\n\v\f\r \x85\xa0]+/).filter(Boolean);
    if (!cps.length) return seq;
    let out = ''; let any = false;
    for (const cp of cps) {
        if (!cp.startsWith('U+') || cp.length < 6) continue;
        const h = cp.slice(2);
        if (!/^[+-]?[0-9a-fA-F]+$/.test(h)) continue;
        const n = parseInt(h, 16);
        if (!(n <= 0x7fffffff && n >= -0x80000000)) continue;
        out += runeBytes(n < 0 || n > 0x10ffff ? 0xfffd : n); any = true;
    }
    return any ? out : seq;
}

function decodeMultiEscape(seq) {
    if (!seq) return '';
    const esc = findAll(UNI.escape.reG, seq);
    if (!esc.length) return seq;
    let out = ''; let any = false;
    for (const [, , m] of esc) { out += runeBytes(parseInt(m[1], 16)); any = true; }
    return any ? out : seq;
}

function decodeIndividualCodePoints(input) {
    const idx = findAll(UNI.codePoint.reG, input);
    if (!idx.length) return input;
    for (let k = idx.length - 1; k >= 0; k--) {
        const [start, endRaw, m] = idx[k];
        let end = endRaw;
        const hexEnd = start + 2 + 4;
        if (end !== hexEnd && end < input.length && input[end - 1] === ' ') end = end - 1;
        input = input.slice(0, start) + runeBytes(parseInt(m[1], 16)) + input.slice(end);
    }
    return input;
}

function decodeIndividualEscapes(input) {
    const idx = findAll(UNI.escape.reG, input);
    if (!idx.length) return input;
    for (let k = idx.length - 1; k >= 0; k--) {
        const [start, end, m] = idx[k];
        input = input.slice(0, start) + runeBytes(parseInt(m[1], 16)) + input.slice(end);
    }
    return input;
}

function replaceFirst(s, find, rep) { const p = s.indexOf(find); return p < 0 ? s : s.slice(0, p) + rep + s.slice(p + find.length); }

function decodeUnicode(v) {
    let ms = findAll(UNI.multiCodePoint.reG, v).map((x) => x[2][0]);
    if (ms.length) {
        for (const m of ms) { const d = decodeMultiCodePoint(m); if (d !== '' && d !== m) v = replaceFirst(v, m, d); }
        return v;
    }
    ms = findAll(UNI.multiEscape.reG, v).map((x) => x[2][0]);
    if (ms.length) {
        for (const m of ms) { const d = decodeMultiEscape(m); if (d !== '' && d !== m) v = replaceFirst(v, m, d); }
        return v;
    }
    const data = v;
    let result = '';
    if (UNI.codePoint.re.test(data)) result = decodeIndividualCodePoints(data);
    if (result.length === 0 || UNI.escape.re.test(data)) {
        result = result.length > 0 ? decodeIndividualEscapes(result) : decodeIndividualEscapes(data);
    }
    if (result.length === 0 || result === data) return v;
    return result;
}

const ENCODINGS = [
    { kind: 1, name: 'percent', pattern: '%[0-9A-Fa-f]{2}(?:.*%[0-9A-Fa-f]{2})?', decode: decodePercent },
    { kind: 2, name: 'unicode', pattern: '(?:(?:U\\+[a-fA-F0-9]{4}(?:\\s|$))+|(?i)(?:\\\\{1,2}u[a-fA-F0-9]{4})+)', decode: decodeUnicode },
    { kind: 4, name: 'hex', pattern: '[0-9A-Fa-f]{32,}', decode: decodeHex },
    { kind: 8, name: 'base64', pattern: '[\\w\\/+-]{16,}={0,2}', decode: decodeBase64 },
];
ENCODINGS.forEach((e, i) => { e.precedence = ENCODINGS.length - i; });
const ENCODINGS_RE = compile(ENCODINGS.map((e) => `(?P<${e.name}>${e.pattern})`).join('|'));

const se = (start, end) => ({ start, end });
const overlaps = (a, b) => b.start <= a.end && b.end >= a.start;
const contains = (a, b) => a.start <= b.start && b.end <= a.end;
const merge = (a, b) => se(Math.min(a.start, b.start), Math.max(a.end, b.end));
const sub = (a, b) => se(a.start - b.start, a.end - b.end);
const add = (a, b) => se(a.start + b.start, a.end + b.end);
const overflow = (a, b) => sub(merge(a, b), a);

function findEncodingMatches(data) {
    const all = [];
    for (const [start, end, m] of findAll(ENCODINGS_RE.reG, data)) {
        for (let j = 0; j < ENCODINGS.length; j++) if (m[j + 1] !== undefined) all.push({ enc: ENCODINGS[j], start, end });
    }
    if (all.length === 1) return all;
    const filtered = [];
    for (let i = 0; i < all.length; i++) {
        const mm = all[i];
        if (i > 0) { const p = all[i - 1]; if (overlaps(mm, p) && p.enc.precedence > mm.enc.precedence) continue; }
        if (i + 1 < all.length) { const n = all[i + 1]; if (overlaps(mm, n) && n.enc.precedence > mm.enc.precedence) continue; }
        filtered.push(mm);
    }
    return filtered;
}

function toOriginal(predecessors, decoded) {
    if (!predecessors || predecessors.length === 0) return decoded;
    let encoded = se(0, 0);
    for (const p of predecessors) {
        if (!overlaps(p.decoded, decoded)) continue;
        if (contains(p.decoded, decoded)) return p.original;
        if (encoded.end === 0) encoded = add(p.encoded, overflow(p.decoded, decoded));
        else encoded = merge(encoded, add(p.encoded, overflow(p.decoded, decoded)));
    }
    if (encoded.end === 0) return decoded;
    return toOriginal(predecessors[0].predecessors, encoded);
}

class Decoder {
    constructor() { this.cache = new Map(); }
    decode(data, predecessors) {
        const segments = this.findSegments(data, predecessors);
        if (!segments.length) return [data, segments];
        let out = ''; let pos = 0;
        for (const s of segments) { out += data.slice(pos, s.encoded.start) + s.decodedValue; pos = s.encoded.end; }
        return [out + data.slice(pos), segments];
    }
    findSegments(data, predecessors) {
        if (!data.length) return [];
        let shift = 0;
        const segs = [];
        for (const m of findEncodingMatches(data)) {
            const ev = data.slice(m.start, m.end);
            let dv;
            if (this.cache.has(ev)) dv = this.cache.get(ev); else { dv = m.enc.decode(ev); this.cache.set(ev, dv); }
            if (dv.length === 0) continue;
            const seg = {
                predecessors,
                original: toOriginal(predecessors, se(m.start, m.end)),
                encoded: se(m.start, m.end),
                decoded: se(m.start + shift, m.start + shift + dv.length),
                decodedValue: dv,
                encodings: m.enc.kind,
                depth: 1,
            };
            shift += dv.length - ev.length;
            if (seg.predecessors.length) {
                seg.depth = 1 + seg.predecessors[0].depth;
                for (const p of seg.predecessors) if (overlaps(seg.encoded, p.decoded)) seg.encodings |= p.encodings;
            }
            segs.push(seg);
        }
        return segs;
    }
}

function segmentTags(segments) {
    if (!segments.length) return [];
    let enc = segments[0].encodings;
    for (let i = 1; i < segments.length; i++) enc |= segments[i].encodings;
    const tags = [];
    for (const e of ENCODINGS) if (enc & e.kind) tags.push(`decoded:${e.name}`);
    tags.push(`decode-depth:${segments[0].depth}`);
    return tags;
}

function currentLineOf(segments, raw) {
    if (!segments.length) return raw;
    let start = 0, end = raw.length;
    let d = segments[0].decoded;
    for (let i = 1; i < segments.length; i++) d = merge(d, segments[i].decoded);
    for (let i = Math.min(d.start, raw.length - 1); i > -1; i--) if (raw[i] === '\n') { start = i; break; }
    for (let i = d.end; i < end; i++) if (raw[i] === '\n') { end = i; break; }
    return raw.slice(start, end);
}

// ---------------------------------------------------------------- location (detect/location.go)
function newlineIndices(raw) { const out = []; for (let i = raw.indexOf('\n'); i !== -1; i = raw.indexOf('\n', i + 1)) out.push(i); return out; }

// first index k with idx[k] > v (or >= v when orEqual), or idx.length
function lowerBound(idx, v, orEqual) {
    let lo = 0, hi = idx.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (orEqual ? idx[mid] >= v : idx[mid] > v) hi = mid; else lo = mid + 1; }
    return lo;
}

// Same result as gitleaks' linear scan over every newline (detect/location.go),
// found by binary search: gitleaks' loop is O(lines) per finding, which turns a
// file with many candidate matches quadratic. The line holding `start` is the
// first newline after it; the line holding `end` is the first newline at or after it.
function location(nl, raw, start, end) {
    const loc = { startLine: 0, endLine: 0, startColumn: 0, endColumn: 0, startLineIndex: 0, endLineIndex: 0 };
    const idx = nl.length ? nl : [raw.length];
    const prevOf = (k) => (k === 0 ? 0 : idx[k - 1]);
    const ln = idx.length - 1;
    const prev = idx[ln];
    const ks = lowerBound(idx, start, false);
    const lineSet = ks < idx.length;
    const ke = lowerBound(idx, end, true);
    const endHit = ke < idx.length && prevOf(ke) < end;
    const setStart = () => {
        loc.startLine = ks; loc.endLine = ks;
        loc.startColumn = (start - prevOf(ks)) + 1;
        loc.startLineIndex = prevOf(ks); loc.endLineIndex = idx[ks];
    };
    const setEnd = () => { loc.endLine = ke; loc.endColumn = end - prevOf(ke); loc.endLineIndex = idx[ke]; };
    // gitleaks applies both in line order; when the end's line comes first (an empty
    // match sitting on a newline), the start branch runs last and wins.
    if (endHit && ke < ks) setEnd();
    if (lineSet) setStart();
    if (endHit && ke >= ks) setEnd();
    if (!lineSet) {
        loc.startColumn = (start - prev) + 1;
        loc.endColumn = end - prev;
        loc.startLine = ln + 1; loc.endLine = ln + 1;
        let i = 0;
        while (end + i < raw.length) { if (raw[end + i] === '\n' || raw[end + i] === '\r') break; i++; }
        loc.endLineIndex = end + i;
    }
    return loc;
}

// ---------------------------------------------------------------- keyword prefilter
// Aho-Corasick over the lowercased keywords (gitleaks uses the same structure):
// one pass over the text says which keywords occur, instead of one pass per keyword.
function buildKeywordMatcher(keywords) {
    const next = [new Map()], fail = [0], out = [[]];
    keywords.forEach((kw, id) => {
        let st = 0;
        for (const ch of kw) {
            let n = next[st].get(ch);
            if (n === undefined) { n = next.length; next.push(new Map()); fail.push(0); out.push([]); next[st].set(ch, n); }
            st = n;
        }
        out[st].push(id);
    });
    const queue = [];
    for (const n of next[0].values()) queue.push(n);
    while (queue.length) {
        const st = queue.shift();
        for (const [ch, n] of next[st]) {
            let f = fail[st];
            while (f && !next[f].has(ch)) f = fail[f];
            const g = next[f].get(ch);
            fail[n] = g !== undefined && g !== n ? g : 0;
            out[n] = out[n].concat(out[fail[n]]);
            queue.push(n);
        }
    }
    return function present(text) {
        const seen = new Uint8Array(keywords.length);
        let st = 0;
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            while (st && !next[st].has(ch)) st = fail[st];
            st = next[st].get(ch) || 0;
            for (const id of out[st]) seen[id] = 1;
        }
        return seen;
    };
}

// ---------------------------------------------------------------- rule pack loading
function buildAllowlist(a) {
    const cond = String(a.condition || '').toUpperCase();
    const and = cond === 'AND' || cond === '&&';
    if (!and && !['', 'OR', '||'].includes(cond)) throw new Error(`unknown allowlist condition ${a.condition}`);
    const target = a.regexTarget === 'secret' ? '' : (a.regexTarget || '');
    return {
        and,
        target,
        commits: (a.commits || []).map((c) => c.trim().toLowerCase()),
        paths: joinOr(a.paths || []),
        nPaths: (a.paths || []).length,
        regexes: joinOr(a.regexes || []),
        nRegexes: (a.regexes || []).length,
        stopwords: [...new Set((a.stopwords || []).map((w) => asciiLower(toBytes(w))))],
    };
}

function loadRulePack(pack) {
    const rules = pack.rules.map((r) => {
        if (r.requiredRules && r.requiredRules.length) throw new Error(`rule ${r.id}: requiredRules not supported`);
        return {
            id: r.id,
            description: r.description,
            regex: r.regex ? compile(r.regex, true) : null,
            path: r.path ? compile(r.path) : null,
            keywords: (r.keywords || []).map((k) => asciiLower(toBytes(k))),
            entropy: r.entropy || 0,
            secretGroup: r.secretGroup || 0,
            allowlists: (r.allowlists || []).map(buildAllowlist),
            tags: r.tags || [],
        };
    });
    const globals = [];
    if (pack.allowlist) globals.push(buildAllowlist(pack.allowlist));
    for (const a of pack.allowlists || []) globals.push(buildAllowlist(a));
    const keywords = [...new Set(rules.flatMap((r) => r.keywords))];
    const index = new Map(keywords.map((k, i) => [k, i]));
    for (const r of rules) r.keywordIds = r.keywords.map((k) => index.get(k));
    return { rules, allowlists: globals, keywordsPresent: buildKeywordMatcher(keywords) };
}

// ---------------------------------------------------------------- allowlist checks
const pathAllowed = (a, p) => !!(a.paths && p && a.paths.re.test(p));
const commitAllowed = (a, c) => !!(c && a.commits.length && a.commits.includes(c.toLowerCase()));
const regexAllowed = (a, s) => !!(a.regexes && s && a.regexes.re.test(s));
function stopwordHit(a, s) { if (!s || !a.stopwords.length) return false; const l = asciiLower(s); return a.stopwords.some((w) => l.includes(w)); }

function commitOrPathAllowed(frag, lists) {
    if (!frag.filePath && !frag.commit) return false;
    for (const a of lists) {
        const ca = commitAllowed(a, frag.commit);
        const pa = pathAllowed(a, frag.filePath);
        let ok;
        if (a.and) {
            const checks = [];
            if (a.commits.length) checks.push(ca);
            if (a.nPaths) checks.push(pa);
            if (a.nRegexes) continue;
            if (a.stopwords.length) continue;
            ok = checks.every(Boolean);
        } else ok = ca || pa;
        if (ok) return true;
    }
    return false;
}

function findingAllowed(f, frag, currentLine, lists) {
    for (const a of lists) {
        const target = a.target === 'match' ? f.match : a.target === 'line' ? currentLine : f.secret;
        const ra = regexAllowed(a, target);
        const sw = stopwordHit(a, f.secret);
        let ok;
        if (a.and) {
            const checks = [];
            if (a.commits.length) checks.push(commitAllowed(a, frag.commit));
            if (a.nPaths) checks.push(pathAllowed(a, frag.filePath));
            if (a.nRegexes) checks.push(ra);
            if (a.stopwords.length) checks.push(sw);
            ok = checks.every(Boolean);
        } else ok = ra || sw;
        if (ok) return true;
    }
    return false;
}

// ---------------------------------------------------------------- detection
function detectRule(cfg, frag, nl, currentRaw, lowerRaw, r, segments) {
    const out = [];
    if (commitOrPathAllowed(frag, r.allowlists)) return out;
    if (r.path) {
        if (!r.regex && segments.length === 0) {
            if (frag.filePath && r.path.re.test(frag.filePath)) {
                out.push({ ruleId: r.id, description: r.description, file: frag.filePath, match: 'file detected: ' + frag.filePath, secret: '', entropy: 0, startLine: 0, endLine: 0, startColumn: 0, endColumn: 0, tags: [...r.tags], line: '' });
            }
            return out;
        }
        if (!(frag.filePath && r.path.re.test(frag.filePath))) return out;
    }
    if (!r.regex) return out;
    const matches = r.regex.anchor
        ? findAllAnchored(r.regex.reY, r.regex.anchor, currentRaw, lowerRaw)
        : findAll(r.regex.reG, currentRaw);
    if (!matches.length) return out;
    for (const [s0, e0] of matches) {
        let mStart = s0, mEnd = e0;
        const secretRaw = trimNewlines(currentRaw.slice(mStart, mEnd));
        let tags = [];
        let currentLine = '';
        if (segments.length) {
            const segs = segments.filter((sg) => overlaps(sg.decoded, se(mStart, mEnd)));
            if (!segs.length) continue;
            const adj = toOriginal(segs, se(mStart, mEnd));
            mStart = adj.start; mEnd = adj.end;
            tags = segmentTags(segs);
            currentLine = currentLineOf(segs, currentRaw);
        } else {
            mEnd = mStart + secretRaw.length;
        }
        const loc = location(nl, frag.raw, mStart, mEnd);
        if (mEnd > loc.endLineIndex) loc.endLineIndex = mEnd;
        const f = {
            ruleId: r.id,
            description: r.description,
            file: frag.filePath,
            commit: frag.commit || '',
            startLine: frag.startLine + loc.startLine,
            endLine: frag.startLine + loc.endLine,
            startColumn: loc.startColumn,
            endColumn: loc.endColumn,
            line: frag.raw.slice(loc.startLineIndex, loc.endLineIndex),
            match: secretRaw,
            secret: secretRaw,
            tags: [...r.tags, ...tags],
        };
        if (!cfg.ignoreGitleaksAllow && f.line.includes(GITLEAKS_ALLOW)) continue;
        if (currentLine === '') currentLine = f.line;
        const g = r.regex.re.exec(f.secret);
        if (g && g.length >= 2) {
            if (r.secretGroup > 0) {
                if (g.length <= r.secretGroup) continue;
                f.secret = g[r.secretGroup] || '';
            } else {
                for (let k = 1; k < g.length; k++) if (g[k]) { f.secret = g[k]; break; }
            }
        }
        f.entropy = shannonEntropy(f.secret);
        if (r.entropy !== 0 && f.entropy <= r.entropy) continue;
        if (findingAllowed(f, frag, currentLine, cfg.allowlists)) continue;
        if (findingAllowed(f, frag, currentLine, r.allowlists)) continue;
        out.push(f);
    }
    return out;
}

// detect/utils.go filter(): a generic-rule finding gives way to a specific rule on
// the same line whose secret contains it.
function filterGeneric(fs) {
    return fs.filter((f) => {
        if (!f.ruleId.toLowerCase().includes('generic')) return true;
        return !fs.some((p) => f.startLine === p.startLine && f.commit === p.commit && f.ruleId !== p.ruleId
            && p.secret.includes(f.secret) && !p.ruleId.toLowerCase().includes('generic'));
    });
}

/**
 * Detect leaks in one fragment.
 * @param {object} cfg       loaded rule pack (loadRulePack)
 * @param {object} fragment  { raw: string|Buffer, filePath?, commit?, startLine? }
 * @returns findings with byte-exact lines/columns; `secret`, `match`, `line` are UTF-8 strings
 */
function detect(cfg, fragment, opts = {}) {
    const maxDepth = opts.maxDecodeDepth === undefined ? DEFAULT_MAX_DECODE_DEPTH : opts.maxDecodeDepth;
    const raw = Buffer.isBuffer(fragment.raw) ? fragment.raw.toString('latin1') : toBytes(fragment.raw || '');
    const frag = { raw, filePath: fragment.filePath || '', commit: fragment.commit || '', startLine: fragment.startLine || 0 };
    let findings = [];
    if (commitOrPathAllowed(frag, cfg.allowlists)) return findings;
    const nl = newlineIndices(raw);
    let currentRaw = raw;
    let segments = [];
    let depth = 0;
    const decoder = new Decoder();
    for (;;) {
        const lower = asciiLower(currentRaw);
        const seen = cfg.keywordsPresent ? cfg.keywordsPresent(lower) : null;
        for (const r of cfg.rules) {
            if (r.keywords.length === 0 || (seen ? r.keywordIds.some((id) => seen[id]) : r.keywords.some((k) => lower.includes(k)))) {
                findings.push(...detectRule(cfg, frag, nl, currentRaw, lower, r, segments));
            }
        }
        depth++;
        if (depth > maxDepth) break;
        [currentRaw, segments] = decoder.decode(currentRaw, segments);
        if (!segments.length) break;
    }
    findings = filterGeneric(findings);
    // opts.byteStrings keeps secret/match/line as byte strings (latin1), for exact comparison with Go
    if (!opts.byteStrings) for (const f of findings) { f.secret = fromBytes(f.secret); f.match = fromBytes(f.match); f.line = fromBytes(f.line); }
    return findings;
}

module.exports = { loadRulePack, detect, shannonEntropy, _internals: { compile, findAll, decodeBase64, decodeHex, decodePercent, decodeUnicode, location, Decoder, findEncodingMatches, ENCODINGS_RE } };
