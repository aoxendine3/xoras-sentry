/**
 * AST node analysis and trace generation (null-safe for AST and lexical fallback nodes).
 */

// A finding never carries a secret's full value: reports get shared, attached to
// tickets and uploaded from CI, so a full value in a report is a second leak.
const TOKEN_RUN = /[A-Za-z0-9+/_\-=.:@%~]{16,}/g;
const MASKABLE = /[A-Za-z0-9+/=_.-]{12,}/g;

function redact(text) {
    return String(text ?? '').replace(TOKEN_RUN, (t) => `${t.slice(0, 4)}…[${t.length} chars redacted]`);
}

function maskValue(value) {
    const s = String(value ?? '');
    if (s.length < 12) return '****';
    return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

function maskContext(context, value) {
    let out = String(context || '');
    const v = String(value ?? '');
    if (v.length >= 4) out = out.split(v).join(maskValue(v));
    return out.replace(MASKABLE, (tok) => (tok.includes('…') ? tok : maskValue(tok)));
}

function getTrace(node, context = '') {
    const safeNode = node || {};
    const type = safeNode.type || 'Unknown';
    const start = safeNode.loc && safeNode.loc.start
        ? `${safeNode.loc.start.line}:${safeNode.loc.start.column}`
        : 'unknown';

    let description = '';
    switch (type) {
        case 'MemberExpression': {
            const propName = (safeNode.property && (safeNode.property.name || safeNode.property.value)) || 'computed';
            const objName = (safeNode.object && safeNode.object.name) || 'expression';
            description = `Accessing property '${propName}' of object '${objName}'.`;
            break;
        }
        case 'Literal':
            description = `Static value detected: '${maskValue(safeNode.value)}'.`;
            break;
        case 'Property': {
            const keyName = (safeNode.key && (safeNode.key.name || safeNode.key.value)) || 'property';
            description = `Object property definition: '${keyName}'.`;
            break;
        }
        default:
            description = `AST Node Type: ${type}`;
    }

    const ctxStr = type === 'Literal' ? maskContext(context, safeNode.value) : String(context || '');
    return {
        type,
        location: start,
        description,
        context: ctxStr.substring(0, 100) + (ctxStr.length > 100 ? '...' : '')
    };
}

module.exports = { getTrace, maskValue, redact };
