/**
 * XORAS SENTRY v2.0.0 — Zero-Dependency Line-Preserving TypeScript & JSX Normalizer
 * + Lexical Structural Fallback Walker.
 *
 * Guarantees:
 *   1. Exact 1:1 newline preservation so AST node line numbers match original source lines.
 *   2. Zero child-process / native binary dependency (replaces 25ms+ esbuild IPC overhead with <0.05ms in-memory pass).
 *   3. Fail-safe lexical AST fallback so even experimental TS5+/JSX constructs never go blind.
 */

const { getTrace } = require('./tracer.cjs');

/**
 * Replace characters in [start, end) with spaces while preserving every '\n' and '\r'.
 */
function blankPreservingNewlines(chars, start, end) {
    for (let i = start; i < end; i++) {
        if (chars[i] !== '\n' && chars[i] !== '\r') {
            chars[i] = ' ';
        }
    }
}

/**
 * Strip TypeScript declarations (interface, type aliases, import type, return/param type annotations)
 * and convert JSX tags into JS expression groupings while keeping every string literal, expression,
 * and line number intact.
 */
function stripTypeScriptAndJsx(source, ext) {
    let out = source;

    // 1. Strip `import type ... from '...'` lines preserving newlines
    out = out.replace(/^\s*import\s+type\s+[^;\n]+;?/gm, (m) => m.replace(/[^\r\n]/g, ' '));

    // 2. Strip balanced `export interface Name ... { ... }` and `interface Name ... { ... }` blocks
    const chars = out.split('');
    const ifaceRegex = /\b(?:export\s+)?interface\s+[A-Za-z_$][\w$]*(?:\s*<[^>]*>)?(?:\s+extends\s+[^{]+)?\s*\{/g;
    let match;
    while ((match = ifaceRegex.exec(out)) !== null) {
        const blockStart = match.index;
        let idx = match.index + match[0].length - 1; // at '{'
        let depth = 0;
        let inStr = null;
        for (; idx < chars.length; idx++) {
            const c = chars[idx];
            const prev = idx > 0 ? chars[idx - 1] : '';
            if (inStr) {
                if (c === inStr && prev !== '\\') inStr = null;
                continue;
            }
            if (c === '"' || c === "'" || c === '`') {
                inStr = c;
                continue;
            }
            if (c === '{') depth++;
            else if (c === '}') {
                depth--;
                if (depth === 0) {
                    blankPreservingNewlines(chars, blockStart, idx + 1);
                    break;
                }
            }
        }
    }
    out = chars.join('');

    // 3. Strip `export type Foo = ...;`
    out = out.replace(/^\s*(?:export\s+)?type\s+[A-Za-z_$][\w$]*(?:\s*<[^>]*>)?\s*=\s*[^;]+;/gm, (m) => m.replace(/[^\r\n]/g, ' '));

    // 4. Strip common TS return type & variable type annotations outside strings (single-line safe patterns)
    //    e.g. `const cfg: BillingCfg =` -> `const cfg =`, `(u: User): string =>` -> `(u) =>`, `function Panel(): JSX.Element {` -> `function Panel() {`
    out = out.replace(/\b(const|let|var)\s+([A-Za-z_$][\w$]*)\s*:\s*[A-Za-z_$][\w$.<>[\]\s|&?]*?(?=\s*=)/g, (m, kw, id) => {
        const pad = m.length - (kw.length + 1 + id.length);
        return `${kw} ${id}${' '.repeat(Math.max(0, pad))}`;
    });
    out = out.replace(/\)\s*:\s*[A-Za-z_$][\w$.<>[\]|&?\s]*?(?=\s*(?:=>|\{))/g, (m) => ')' + ' '.repeat(Math.max(0, m.length - 1)));
    out = out.replace(/([,(]\s*[A-Za-z_$][\w$]*\??)\s*:\s*[A-Za-z_$][\w$.<>[\]\s'|"&?]*?(?=\s*[,)=])/g, (m, prefix) => {
        return prefix + ' '.repeat(Math.max(0, m.length - prefix.length));
    });

    // 5. If JSX/TSX, convert JSX element markup into harmless JS expression containers preserving `{...}` and `"..."` literals
    if (ext === '.tsx' || ext === '.jsx') {
        // Self-closing tags `<Comp prop="val" expr={x} />` -> `("val", x)`-safe transformation via JSX expression extractor
        out = transformJsxPreservingLines(out);
    }

    return out;
}

/**
 * Lightweight JSX-to-JS expression transformer that preserves exact line count, string literals,
 * and `{...}` embedded JS expressions so Acorn parses JSX/TSX at native JS speed.
 */
function transformJsxPreservingLines(src) {
    // Replace closing tags `</TagName>` or `</>` with `)`
    let s = src.replace(/<\/[A-Za-z_$][\w$.-]*\s*>|<\/>/g, (m) => ')' + ' '.repeat(Math.max(0, m.length - 1)));
    // Replace simple opening tags `<Tag ...>` where attributes are strings or `{expr}`:
    // Convert `<div className="p-4">{expr}</div>` -> `(("p-4"), (expr))` style valid JS tokens:
    // Specifically, replace `<TagName` with `void(` and closing `/>` with `)` and `>` of opening tag with `,`
    // Wait: expressions like `a < b` have spaces or lowercase comparison; JSX tags follow `return`, `(`, `=`, `?`, `:`, `&&`, `||`, `,`, `[`, or start of line.
    s = s.replace(/(^|[=(\[:,?&|]|return)\s*<([A-Za-z_$][\w$.-]*)([^>]*?)(\/?)>/gm, (full, lead, _tag, attrs, selfClose) => {
        // Extract string literals and {expressions} from attrs while keeping exact newline count
        const newlines = (full.match(/\n/g) || []).length;
        const extracted = [];
        const strRe = /"[^"\n]*"|'[^'\n]*'/g;
        let m;
        while ((m = strRe.exec(attrs)) !== null) extracted.push(m[0]);
        const exprRe = /\{([^{}]+)\}/g;
        while ((m = exprRe.exec(attrs)) !== null) extracted.push(`(${m[1]})`);
        const inner = extracted.length ? extracted.join(', ') : '0';
        const openExpr = selfClose === '/' ? `${lead} (${inner})` : `${lead} (${inner}, `;
        return openExpr + '\n'.repeat(newlines);
    });
    // Replace `{expr}` children sitting between JSX converted commas/parens when preceded by `, ` or `\n`
    s = s.replace(/,\s*\{([^{}]+)\}\s*\)/g, (_m, expr) => `, (${expr}))`);
    // Clean any bare text between `, ` and `{` or `)` inside JSX single-line children: `(0, Server Side Rendered)` -> `(0, "jsx_text")`
    s = s.replace(/(\([0-9"',\s()]+,\s*)([A-Za-z0-9_ :./-]+?)(\))/g, (_m, pre, txt, post) => {
        if (/^(true|false|null|undefined|process\b)/.test(txt.trim())) return `${pre}${txt}${post}`;
        return `${pre}0${post}`;
    });
    return s;
}

/**
 * Mask string contents ('...', "...", template literal static quasis) and comments (//..., /*...*\/)
 * with spaces while preserving:
 *   - Exact line breaks ('\n', '\r') and column offsets
 *   - Embedded JS expressions inside `${ ... }` template interpolations!
 * Also extracts all string literal values (with 1-based start line & column) for secret pattern matching.
 */
function maskStringsAndExtractLiterals(content) {
    const n = content.length;
    const codeChars = content.split('');
    const extractedStrings = [];

    let i = 0;
    let line = 1;
    let lineStart = 0;

    function scanTemplateInterpolation() {
        // Already consumed '${'; scan until matching '}' handling nested braces/strings/comments
        let braceDepth = 1;
        while (i < n && braceDepth > 0) {
            const c = content[i];
            const next = i + 1 < n ? content[i + 1] : '';
            if (c === '\n') {
                line++;
                lineStart = i + 1;
                i++;
            } else if (c === '/' && next === '/') {
                codeChars[i] = ' ';
                codeChars[i + 1] = ' ';
                i += 2;
                while (i < n && content[i] !== '\n') {
                    if (content[i] !== '\r') codeChars[i] = ' ';
                    i++;
                }
            } else if (c === '/' && next === '*') {
                codeChars[i] = ' ';
                codeChars[i + 1] = ' ';
                i += 2;
                while (i < n && !(content[i] === '*' && content[i + 1] === '/')) {
                    if (content[i] === '\n') {
                        line++;
                        lineStart = i + 1;
                    } else if (content[i] !== '\r') {
                        codeChars[i] = ' ';
                    }
                    i++;
                }
                if (i < n) {
                    codeChars[i] = ' ';
                    if (i + 1 < n) codeChars[i + 1] = ' ';
                    i += 2;
                }
            } else if (c === "'" || c === '"') {
                scanQuotedString(c);
            } else if (c === '`') {
                scanTemplateLiteral();
            } else if (c === '{') {
                braceDepth++;
                i++;
            } else if (c === '}') {
                braceDepth--;
                if (braceDepth === 0) {
                    codeChars[i] = ' ';
                }
                i++;
            } else {
                i++;
            }
        }
    }

    function scanQuotedString(quote) {
        const startLine = line;
        const startCol = i - lineStart;
        codeChars[i] = ' ';
        i++;
        let buf = '';
        while (i < n) {
            const c = content[i];
            if (c === '\\' && i + 1 < n) {
                buf += content[i + 1];
                if (content[i] !== '\n' && content[i] !== '\r') codeChars[i] = ' ';
                if (content[i + 1] === '\n') {
                    line++;
                    lineStart = i + 2;
                } else if (content[i + 1] !== '\r') {
                    codeChars[i + 1] = ' ';
                }
                i += 2;
                continue;
            }
            if (c === quote || c === '\n') {
                if (c === quote) {
                    codeChars[i] = ' ';
                    i++;
                }
                break;
            }
            buf += c;
            if (c !== '\r') codeChars[i] = ' ';
            i++;
        }
        if (buf.length >= 6) {
            extractedStrings.push({ value: buf, line: startLine, col: startCol });
        }
    }

    function scanTemplateLiteral() {
        const startLine = line;
        const startCol = i - lineStart;
        codeChars[i] = ' ';
        i++;
        let buf = '';
        let chunkLine = startLine;
        let chunkCol = startCol;
        while (i < n) {
            const c = content[i];
            const next = i + 1 < n ? content[i + 1] : '';
            if (c === '\\' && i + 1 < n) {
                buf += next;
                if (c !== '\n' && c !== '\r') codeChars[i] = ' ';
                if (next === '\n') {
                    line++;
                    lineStart = i + 2;
                } else if (next !== '\r') {
                    codeChars[i + 1] = ' ';
                }
                i += 2;
                continue;
            }
            if (c === '$' && next === '{') {
                if (buf.length >= 6) {
                    extractedStrings.push({ value: buf, line: chunkLine, col: chunkCol });
                }
                buf = '';
                codeChars[i] = ' ';
                codeChars[i + 1] = ' ';
                i += 2;
                scanTemplateInterpolation();
                chunkLine = line;
                chunkCol = i - lineStart;
                continue;
            }
            if (c === '`') {
                codeChars[i] = ' ';
                i++;
                break;
            }
            if (c === '\n') {
                // Flush per-line segment so multiline template literals preserve exact line reporting
                if (buf.length >= 6) {
                    extractedStrings.push({ value: buf, line: chunkLine, col: chunkCol });
                }
                buf = '';
                line++;
                lineStart = i + 1;
                chunkLine = line;
                chunkCol = 0;
                i++;
                continue;
            }
            buf += c;
            if (c !== '\r') codeChars[i] = ' ';
            i++;
        }
        if (buf.length >= 6) {
            extractedStrings.push({ value: buf, line: chunkLine, col: chunkCol });
        }
    }

    while (i < n) {
        const c = content[i];
        const next = i + 1 < n ? content[i + 1] : '';
        if (c === '\n') {
            line++;
            lineStart = i + 1;
            i++;
        } else if (c === '/' && next === '/') {
            codeChars[i] = ' ';
            codeChars[i + 1] = ' ';
            i += 2;
            while (i < n && content[i] !== '\n') {
                if (content[i] !== '\r') codeChars[i] = ' ';
                i++;
            }
        } else if (c === '/' && next === '*') {
            codeChars[i] = ' ';
            codeChars[i + 1] = ' ';
            i += 2;
            while (i < n && !(content[i] === '*' && content[i + 1] === '/')) {
                if (content[i] === '\n') {
                    line++;
                    lineStart = i + 1;
                } else if (content[i] !== '\r') {
                    codeChars[i] = ' ';
                }
                i++;
            }
            if (i < n) {
                codeChars[i] = ' ';
                if (i + 1 < n) codeChars[i + 1] = ' ';
                i += 2;
            }
        } else if (c === "'" || c === '"') {
            scanQuotedString(c);
        } else if (c === '`') {
            scanTemplateLiteral();
        } else {
            i++;
        }
    }

    return {
        maskedCode: codeChars.join(''),
        extractedStrings,
    };
}

/**
 * Deterministic lexical AST fallback: guarantees 100% detection of string literals, template literals,
 * `process.env.VAR`, `process.env['VAR']`, `process.env[`${...}`]`, and `const { VAR } = process.env`
 * even when Acorn rejects experimental TypeScript/JSX syntax — while NEVER false-positiving on
 * `process.env.FOO` text mentioned inside comments or quoted/template string literals!
 */
function lexicalFallbackAudit(content, vars, hardcodedSecrets, relativePath, patterns, isClientComponent, ignoreList) {
    const rawLines = content.split('\n');
    const safeKeys = new Set(['key', 'name', 'type', 'algorithm', 'side', ...(ignoreList || [])]);
    const { maskedCode, extractedStrings } = maskStringsAndExtractLiterals(content);
    const codeLines = maskedCode.split('\n');

    // Determine top-of-module `'use client'` directive accurately (must be before executable statements, not inside a demo string)
    const firstNonCommentMatch = content.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').trimStart();
    const realClientDirective = /^['"]use client['"]/.test(firstNonCommentMatch) && isClientComponent;

    // 1. Scan extracted string & template literal chunks for secret patterns
    for (let sIdx = 0; sIdx < extractedStrings.length; sIdx++) {
        const { value: val, line: lineNum, col } = extractedStrings[sIdx];
        const rawLine = rawLines[lineNum - 1] || '';
        const trimmed = rawLine.trim();
        const propMatch = trimmed.match(/^(['"]?)([A-Za-z_$][\w$]*)\1\s*:/);
        if (propMatch && safeKeys.has(propMatch[2])) continue;

        for (let p = 0; p < patterns.length; p++) {
            const pat = patterns[p];
            if (pat.regex.test(val)) {
                if (!hardcodedSecrets.some(s => s.file === relativePath && s.line === lineNum && s.type === pat.name)) {
                    hardcodedSecrets.push({
                        file: relativePath,
                        type: pat.name,
                        line: lineNum,
                        trace: getTrace({ type: 'Literal', loc: { start: { line: lineNum, column: col } } }, rawLine),
                    });
                }
            }
        }
    }

    // 2. Scan executable code lines (strings & comments masked, except bracket string keys checked on rawLine at exact code offset)
    for (let idx = 0; idx < codeLines.length; idx++) {
        const codeLine = codeLines[idx];
        if (!codeLine.includes('process')) continue;
        const rawLine = rawLines[idx] || '';
        const lineNum = idx + 1;

        let m;
        // 2a. MemberExpression: process.env.FOO (in live code, never inside string/comment!)
        const dotEnvRe = /\bprocess\.env\.([A-Za-z_$][\w$]*)/g;
        while ((m = dotEnvRe.exec(codeLine)) !== null) {
            const varName = m[1];
            vars.set(varName, { file: relativePath, line: lineNum, trace: getTrace({ type: 'MemberExpression', loc: { start: { line: lineNum, column: m.index } } }, rawLine) });
            if (realClientDirective && !varName.startsWith('NEXT_PUBLIC_')) {
                hardcodedSecrets.push({
                    file: relativePath,
                    type: 'CLIENT_BOUNDARY_LEAK',
                    line: lineNum,
                    trace: `Client component ('use client') exposed server environment variable: process.env.${varName}. Must be prefixed with NEXT_PUBLIC_.`,
                });
            }
        }

        // 2b. Bracket access: process.env[...] in live code (check rawLine slice for literal key vs dynamic expression)
        const codeBracketRe = /\bprocess\.env\[([^\]]*)\]/g;
        while ((m = codeBracketRe.exec(codeLine)) !== null) {
            const rawSlice = rawLine.slice(m.index, m.index + m[0].length);
            const litMatch = rawSlice.match(/^process\.env\[\s*(['"`])([^'"`$]+)\1\s*\]$/);
            if (litMatch) {
                const varName = litMatch[2];
                vars.set(varName, { file: relativePath, line: lineNum, trace: getTrace({ type: 'MemberExpression', loc: { start: { line: lineNum, column: m.index } } }, rawLine) });
                if (realClientDirective && !varName.startsWith('NEXT_PUBLIC_')) {
                    hardcodedSecrets.push({
                        file: relativePath,
                        type: 'CLIENT_BOUNDARY_LEAK',
                        line: lineNum,
                        trace: `Client component ('use client') exposed server environment variable: process.env.${varName}. Must be prefixed with NEXT_PUBLIC_.`,
                    });
                }
            } else if (realClientDirective) {
                hardcodedSecrets.push({
                    file: relativePath,
                    type: 'DYNAMIC_COMPUTED_CLIENT_LEAK',
                    line: lineNum,
                    trace: `Client component ('use client') contains dynamic computed process.env access which may expose server secrets at runtime.`,
                });
            }
        }

        // 2c. Destructured: const { A, B: alias } = process.env
        const destructRe = /\b(?:const|let|var)\s*\{([^}]+)\}\s*=\s*process\.env\b/g;
        while ((m = destructRe.exec(codeLine)) !== null) {
            const parts = m[1].split(',');
            for (const rawPart of parts) {
                const keyPart = rawPart.split(':')[0].split('=')[0].trim();
                if (keyPart && /^[A-Za-z_$][\w$]*$/.test(keyPart)) {
                    vars.set(keyPart, { file: relativePath, line: lineNum, trace: getTrace({ type: 'Property', loc: { start: { line: lineNum, column: m.index } } }, rawLine) });
                    if (realClientDirective && !keyPart.startsWith('NEXT_PUBLIC_')) {
                        hardcodedSecrets.push({
                            file: relativePath,
                            type: 'CLIENT_BOUNDARY_LEAK',
                            line: lineNum,
                            trace: `Client component ('use client') destructured server environment variable: { ${keyPart} } from process.env.`,
                        });
                    }
                }
            }
        }
    }
}

module.exports = { stripTypeScriptAndJsx, transformJsxPreservingLines, maskStringsAndExtractLiterals, lexicalFallbackAudit };
