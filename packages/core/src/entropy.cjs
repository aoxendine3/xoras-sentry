/**
 * Calculate the Shannon entropy of a string.
 */
function calculateEntropy(str) {
    const len = str.length;
    if (len === 0) return 0;
    const frequencies = {};
    for (let i = 0; i < len; i++) {
        const char = str[i];
        frequencies[char] = (frequencies[char] || 0) + 1;
    }
    let entropy = 0;
    for (const char in frequencies) {
        const p = frequencies[char] / len;
        entropy -= p * Math.log2(p);
    }
    return entropy;
}

/**
 * Audit content for high-entropy 'Zombie' credential strings.
 * Constrained by syntax heuristics to avoid false positives on SVGs, CSS classes, and UUIDs.
 */
function auditEntropy(content, relativePath, hardcodedSecrets) {
    // Targeted Regex: Only evaluate entropy when string is assigned to credential-related keys (never hashes/digests)
    const assignmentRegex = /(?:api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|password|passwd|credential|bearer)[\w\s.:='"]{0,24}['"]([a-zA-Z0-9+/=_!@#$%^&*~.-]{24,100})['"]/gi;
    const pureHexHashRe = /^[0-9a-f]{32,128}$/i;
    const sriHashRe = /^sha(?:256|384|512)-[A-Za-z0-9+/=]{32,}$/;
    let match;

    const lines = content.split('\n');
    lines.forEach((line, i) => {
        // Skip obvious comments, markdown headers, and SVG paths
        const trimmed = line.trim();
        if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('#')) return;
        if (line.includes('<path') || line.includes('d="M') || line.includes('fill="')) return;

        while ((match = assignmentRegex.exec(line)) !== null) {
            const str = match[1];
            // Exclude common file paths, URLs, CSS definitions, pure hex digests, and SRI hashes
            if (str.includes('/') || str.includes('\\') || str.includes(' ')) continue;
            if (pureHexHashRe.test(str) || sriHashRe.test(str)) continue;

            const entropy = calculateEntropy(str);

            // Threshold: 4.2 bits of Shannon entropy on credential assignments
            if (entropy > 4.2) {
                if (!hardcodedSecrets.some(s => s.file === relativePath && s.line === i + 1)) {
                    hardcodedSecrets.push({
                        file: relativePath,
                        type: 'Entropy',
                        entropy: Number(entropy.toFixed(2)),
                        line: i + 1,
                        trace: `High randomness string (entropy ${entropy.toFixed(2)}) in credential assignment: ${str.slice(0, 4)}…`
                    });
                }
            }
        }
    });
}

module.exports = { auditEntropy, calculateEntropy };
