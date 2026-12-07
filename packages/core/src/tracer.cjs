/**
 * AST node analysis and trace generation (null-safe for AST and lexical fallback nodes).
 */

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
            description = `Static value detected: '${safeNode.value ?? ''}'.`;
            break;
        case 'Property': {
            const keyName = (safeNode.key && (safeNode.key.name || safeNode.key.value)) || 'property';
            description = `Object property definition: '${keyName}'.`;
            break;
        }
        default:
            description = `AST Node Type: ${type}`;
    }

    const ctxStr = String(context || '');
    return {
        type,
        location: start,
        description,
        context: ctxStr.substring(0, 100) + (ctxStr.length > 100 ? '...' : '')
    };
}

module.exports = { getTrace };
