const fs = require('fs');
const path = require('path');

const DEFAULT_IGNORE = [
    'node_modules', 'dist', 'build', '.next', '.git', '.cache',
    'coverage', 'sandbox', 'infra', 'tests', 'out', '__pycache__', 'target', '.venv', 'venv'
];

const _configCache = new Map();
const _ignoreCache = new Map();
const _patternCache = new Map();

function statKey(p) {
    try {
        const st = fs.statSync(p);
        return `${st.mtimeMs}:${st.size}`;
    } catch (_e) {
        return 'missing';
    }
}

/**
 * Load local .sentryrc configuration with mtime-aware memoization (eliminates per-node fs.readFileSync).
 */
function loadConfig(baseDir) {
    const dir = baseDir || process.cwd();
    const configPath = path.join(dir, '.sentryrc');
    const cacheKey = `${configPath}|${statKey(configPath)}`;
    if (_configCache.has(cacheKey)) {
        return _configCache.get(cacheKey);
    }

    const defaultConfig = {
        ignore: [...DEFAULT_IGNORE],
        thresholds: {
            maxFileSize: 2097152, // 2MB
            maxScanTime: 200,     // 200ms
            maxFindings: 1000
        },
        schema: '.sentry-schema.json'
    };

    let resolved = defaultConfig;
    if (fs.existsSync(configPath)) {
        try {
            const userConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
            resolved = { ...defaultConfig, ...userConfig };
        } catch (_e) {
            console.warn('[CONFIG] Warning: Malformed .sentryrc. Using defaults.');
        }
    }

    if (_configCache.size > 256) _configCache.clear();
    _configCache.set(cacheKey, resolved);
    return resolved;
}

function getIgnoreList(targetDir) {
    const dir = targetDir || process.cwd();
    const sentryIgnorePath = path.join(dir, '.sentry-ignore');
    const cacheKey = `${dir}|${statKey(sentryIgnorePath)}`;
    if (_ignoreCache.has(cacheKey)) {
        return _ignoreCache.get(cacheKey);
    }

    const config = loadConfig();
    let ignoreList = [...config.ignore];
    if (fs.existsSync(sentryIgnorePath)) {
        const lines = fs.readFileSync(sentryIgnorePath, 'utf8').split('\n');
        const customIgnore = lines.filter(l => l.trim() && !l.startsWith('#')).map(l => l.trim());
        ignoreList = [...ignoreList, ...customIgnore];
    }

    if (_ignoreCache.size > 1024) _ignoreCache.clear();
    _ignoreCache.set(cacheKey, ignoreList);
    return ignoreList;
}

const CLASSIFICATION = {
    runtime: ['PORT', 'DB_URL', 'HOST'],
    secrets: ['API_KEY', 'SECRET', 'TOKEN', 'PASSWORD', 'CREDENTIAL', 'PRIVATE_KEY'],
    optional: ['LOG_LEVEL', 'DEBUG']
};

function classify(key) {
    if (CLASSIFICATION.runtime.some(r => key.includes(r))) return 'Runtime';
    if (CLASSIFICATION.secrets.some(s => key.includes(s))) return 'Secret';
    if (CLASSIFICATION.optional.some(o => key.includes(o))) return 'Optional';
    return 'General';
}

const DEFAULT_SECRET_PATTERNS = [
    { name: 'AWS', regex: /(?<![A-Za-z0-9_-])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/ },
    { name: 'Stripe', regex: /(?<![A-Za-z0-9_-])(?:sk_live_|sk_test_|rk_live_|rk_test_|whsec_)[a-zA-Z0-9]{24,}/ },
    { name: 'Anthropic', regex: /(?<![A-Za-z0-9_-])sk-ant-[a-zA-Z0-9_-]{20,}/ },
    { name: 'GitHub_PAT', regex: /(?<![A-Za-z0-9_-])(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{50,255})/ },
    { name: 'HuggingFace', regex: /(?<![A-Za-z0-9_-])hf_[A-Za-z0-9]{30,}/ },
    { name: 'Slack', regex: /(?<![A-Za-z0-9_-])xox[baprs]-[0-9]{10,13}-[0-9]{10,13}[a-zA-Z0-9-]*/ },
    { name: 'Npm_Token', regex: /(?<![A-Za-z0-9_-])npm_[A-Za-z0-9]{36}/ },
    { name: 'PyPI_Token', regex: /(?<![A-Za-z0-9_-])pypi-[A-Za-z0-9_-]{40,}/ },
    { name: 'SendGrid', regex: /(?<![A-Za-z0-9_-])SG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/ },
    { name: 'PEM_Private_Key', regex: /^-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY-----$/m },
    { name: 'Database_URI_Credentials', regex: /(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|mariadb|redis|rediss|amqp|amqps|cockroachdb):\/\/[^/\s:@'"]+:[^@\s'"]+@[^\s'"]+/i },
    { name: 'Qwen', regex: /(?<![A-Za-z0-9_-])sk-[a-f0-9]{32}\b/ },
    { name: 'DeepSeek', regex: /(?<![A-Za-z0-9_-])sk-(?=[a-z0-9]{32}\b)(?=[a-z]*[0-9])[a-z0-9]{32}\b/ },
    { name: 'OpenAI', regex: /(?<![A-Za-z0-9_-])sk-(?!live_|test_|ant-)(?:proj-|svcacct-)?(?=[a-zA-Z0-9_-]{20,})(?=[a-z_-]*[A-Z0-9])[a-zA-Z0-9_-]{20,}/ },
    { name: 'Google', regex: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{35}/ },
    { name: 'Mistral', regex: /(?<![A-Za-z0-9_-])mistral-[a-zA-Z0-9]{32}/ },
    { name: 'Kyutai', regex: /(?<![A-Za-z0-9_-])kyutai-[a-zA-Z0-9]{24}/ },
    { name: 'Falcon', regex: /(?<![A-Za-z0-9_-])falcon-[a-zA-Z0-9]{28}/ },
    { name: 'SEALION', regex: /(?<![A-Za-z0-9_-])sealion-[a-zA-Z0-9]{24}/ },
    { name: 'Generic', regex: /(?:api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|password|passwd)['"]?\s*[:=]\s*['"]([a-zA-Z0-9_\-.]{20,})['"]/i }
];

/**
 * Expanded Global Secret, PEM, DB URI & AI Token Recognition Matrix (memoized per schema state).
 */
function getSecretPatterns(baseDir) {
    const dir = baseDir || process.cwd();
    const config = loadConfig(dir);
    const schemaPath = path.join(dir, config.schema || '.sentry-schema.json');
    const cacheKey = `${schemaPath}|${statKey(schemaPath)}`;
    if (_patternCache.has(cacheKey)) {
        return _patternCache.get(cacheKey);
    }

    let result = DEFAULT_SECRET_PATTERNS;
    if (fs.existsSync(schemaPath)) {
        try {
            const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
            if (Array.isArray(schema.customPatterns) && schema.customPatterns.length > 0) {
                const custom = schema.customPatterns.map(p => ({
                    name: p.name,
                    regex: new RegExp(p.regex, 'i')
                }));
                result = [...DEFAULT_SECRET_PATTERNS, ...custom];
            }
        } catch (_e) { /* ignore malformed custom schema */ }
    }

    if (!result._combinedQuickRegex) {
        Object.defineProperty(result, '_combinedQuickRegex', {
            value: new RegExp(result.map(p => p.regex.source).join('|'), 'i'),
            enumerable: false,
            configurable: true,
        });
    }

    if (_patternCache.size > 128) _patternCache.clear();
    _patternCache.set(cacheKey, result);
    return result;
}

const NON_COMPLIANT_ENDPOINTS = [
    { name: 'Unencrypted_Data_Exfil', regex: /http:\/\/(?!127\.0\.0\.1|localhost|0\.0\.0\.0)[0-9]{1,3}(?:\.[0-9]{1,3}){3}/i, zone: 'Global_Zero_Trust' }
];

function auditComplianceZone(content, relativePath) {
    const violations = [];
    for (let i = 0; i < NON_COMPLIANT_ENDPOINTS.length; i++) {
        const ep = NON_COMPLIANT_ENDPOINTS[i];
        if (ep.regex.test(content)) {
            violations.push({
                file: relativePath,
                violation: `Non-compliant endpoint access detected (${ep.name})`,
                requiredZone: ep.zone
            });
        }
    }
    return violations;
}

module.exports = { getIgnoreList, loadConfig, classify, getSecretPatterns, auditComplianceZone, DEFAULT_SECRET_PATTERNS };
