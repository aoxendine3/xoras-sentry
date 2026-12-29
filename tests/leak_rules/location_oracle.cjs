'use strict';
// gitleaks detect/location.go, transcribed verbatim (linear scan). Used only as a
// test oracle for the binary-search version in the engine.
module.exports = function goLocation(nl, raw, start, end) {
    const loc = { startLine: 0, endLine: 0, startColumn: 0, endColumn: 0, startLineIndex: 0, endLineIndex: 0 };
    const idx = nl.length ? nl : [raw.length];
    let prev = 0, lineSet = false, ln = 0;
    for (let lineNum = 0; lineNum < idx.length; lineNum++) {
        ln = lineNum; const nlb = idx[lineNum];
        if (prev <= start && start < nlb) { lineSet = true; loc.startLine = lineNum; loc.endLine = lineNum; loc.startColumn = (start - prev) + 1; loc.startLineIndex = prev; loc.endLineIndex = nlb; }
        if (prev < end && end <= nlb) { loc.endLine = lineNum; loc.endColumn = end - prev; loc.endLineIndex = nlb; }
        prev = nlb;
    }
    if (!lineSet) {
        loc.startColumn = (start - prev) + 1; loc.endColumn = end - prev; loc.startLine = ln + 1; loc.endLine = ln + 1;
        let i = 0; while (end + i < raw.length) { if (raw[end + i] === '\n' || raw[end + i] === '\r') break; i++; }
        loc.endLineIndex = end + i;
    }
    return loc;
};
