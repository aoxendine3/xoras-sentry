'use strict';
/**
 * Passwords in the files that exist to hold them: .env, saved git logins, .netrc, database and FTP
 * client settings, password-hash files, and settings files in general. The leak rules look for keys
 * with a known shape or high randomness, so an ordinary password such as "Summer2024!" gets past them.
 * Here the name of the file and the name of the field say what the value is.
 *
 * Source code is read only for two shapes that are always a real value: a PHP or Python settings
 * assignment and a WordPress define(). Values are never carried out of this module.
 */

const MAX_BYTES = 2 * 1024 * 1024;

// The last word of the field name decides: DB_PASSWORD, userPassword, smtp.pass, APP_KEY, api-token.
const SECRET_WORDS = new Set(['password', 'passwd', 'passphrase', 'pass', 'pwd', 'secret', 'token', 'apikey']);
const KEY_KINDS = new Set(['secret', 'private', 'access', 'api', 'app', 'master', 'encryption', 'signing', 'auth']);
// The word before it can turn it into a setting about a secret, or a public value.
const ABOUT = new Set(['public', 'publishable', 'min', 'max', 'forgot', 'reset', 'confirm', 'prompt', 'save', 'show', 'has',
    'require', 'use', 'is', 'no', 'enable', 'disable', 'allow', 'for', 'csrf', 'xsrf']);

function secretName(name) {
    if (/^(?:NEXT_PUBLIC_|VITE_|REACT_APP_)/.test(name)) return false;
    const words = name.replace(/([a-z\d])([A-Z])/g, '$1_$2').toLowerCase().split(/[_.\-]+/).filter(Boolean);
    const last = words[words.length - 1] || '';
    const before = words[words.length - 2] || '';
    if (ABOUT.has(before)) return false;
    return SECRET_WORDS.has(last) || (last === 'key' && KEY_KINDS.has(before)) || /(?:password|passwd|passphrase)$/.test(last);
}
const passwordName = (name) => secretName(name) && /pass|pwd/i.test(name);

// Not a real value: a blank to fill in, a reference to somewhere else, or a word for the field itself.
const FILL_IN = /^(?:<.*>|\[.*\]|\{\{.*\}\}|%.*%|\*+|x{3,}|\.{3,}|-+|your\b.*|your[_-].*|my[_-]?(?:password|secret|token|key)|(?:put|enter|insert|add|set|type|paste|replace|change|fill)[_ -].*|change-?me.*|.*(?:_here|-here| here)|example|sample|placeholder|redacted|todo|tbd|null|nil|none|undefined|true|false|yes|no|on|off|empty|string|optional|required|default|\d{1,3})$/i;
const REFERENCE = /\$\{|\$\(|^\$[A-Za-z_]|\{\{|<%|^%\w+%$|^(?:env|secret|vault|file|ref|op|ssm|arn|aws|gcp|keyvault|sops)[:(]|^!|^ENC\[|^process\.env|^os\.|getenv|^@/;

const EXAMPLE_FILE = /(?:^|[._\-/])(?:example|examples|sample|samples|template|templates|tmpl|dist|default|defaults|stub|skeleton|skel)(?=[._\-/]|$)/i;

function real(value, name) {
    const v = String(value).trim();
    if (v.length < 3 || v.length > 4096) return false;
    if (FILL_IN.test(v) || REFERENCE.test(v)) return false;
    // "password": "Password" is a label and token=token a blank; password=password is a real, bad password.
    const flat = (x) => x.toLowerCase().replace(/[^a-z]/g, '');
    if (!name || /\d/.test(v) || flat(v) !== flat(name)) return true;
    return v === 'password';
}

const unquote = (s) => {
    const t = s.trim();
    const q = /^(["'])([\s\S]*?)\1/.exec(t);
    return q ? q[2] : t.replace(/\s+[#;].*$/, '');
};

/** Unix password hashes: $1$ $2a$ $5$ $6$ $y$ $apr1$, and {SHA}. */
const HASH = /(?:\$(?:apr1|1|5|6)\$(?:rounds=\d+\$)?[./A-Za-z0-9]{1,16}\$[./A-Za-z0-9]{20,}|\$2[abxy]\$\d\d\$[./A-Za-z0-9]{53}|\$y\$[./A-Za-z0-9]+\$[./A-Za-z0-9]+\$[./A-Za-z0-9]{40,}|\{SHA\}[A-Za-z0-9+/]{27}=)/;

// ---- readers: each returns [{ line, name }] ---------------------------------
const eachLine = (text, fn) => {
    const out = [];
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
        if (lines[i].length > 4096) continue;
        const name = fn(lines[i].replace(/\r$/, ''), i);
        if (name) out.push({ line: i + 1, name });
    }
    return out;
};

/** NAME=value, name: value, export NAME=value */
const settings = (seps) => {
    const re = new RegExp(`^\\s*(?:export\\s+|set\\s+)?["']?([A-Za-z_][\\w.\\-]{0,80})["']?\\s*[${seps}]\\s*(\\S.*)$`);
    return (text) => eachLine(text, (l) => {
        if (/^\s*[#;!]/.test(l)) return null;
        const m = re.exec(l);
        return m && secretName(m[1]) && real(unquote(m[2]), m[1]) ? m[1] : null;
    });
};
const equals = settings('=');
const equalsOrColon = settings('=:');

/** https://user:password@host */
const savedLogins = (text) => eachLine(text, (l) => {
    const m = /^\s*[a-z][a-z\d+.\-]*:\/\/(.+)@[^@\s/]+/i.exec(l);
    const colon = m ? m[1].indexOf(':') : -1;
    return colon > 0 && real(m[1].slice(colon + 1)) ? 'saved login' : null;
});

const netrc = (text) => eachLine(text, (l) => {
    if (/^\s*#/.test(l)) return null;
    const m = /(?:^|\s)password\s+("[^"]+"|\S+)/i.exec(l);
    return m && real(unquote(m[1])) ? 'password' : null;
});

const pgpass = (text) => eachLine(text, (l) => {
    if (/^\s*#/.test(l)) return null;
    const p = l.split(/(?<!\\):/);
    return p.length === 5 && /^(?:\d+|\*)$/.test(p[1]) && real(p[4]) ? 'password' : null;
});

const hashes = (text) => eachLine(text, (l) => (HASH.test(l) ? 'password hash' : null));

/** name "value" or name=value, as in .esmtprc, .msmtprc, .fetchmailrc */
const mailrc = (text) => eachLine(text, (l) => {
    if (/^\s*#/.test(l)) return null;
    const m = /(?:^|\s)(password|passphrase|passwd|pass)\s*[=\s]\s*("[^"]+"|'[^']+'|\S+)/i.exec(l);
    return m && real(unquote(m[2])) && !/^(?:is|eval|command|cmd)$/i.test(m[2]) ? m[1] : null;
});

/** A JSON settings file for a connection: it names a machine and a person as well as a password. */
const JSON_PAIR = /"([A-Za-z_][\w.\-]{0,80})"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
const jsonConnection = (text) => {
    if (!/"[\w.\-]*(?:host|hostname|server|address|remote|url|uri)[\w.\-]*"\s*:/i.test(text)) return [];
    if (!/"[\w.\-]*(?:user|username|login|account)[\w.\-]*"\s*:/i.test(text)) return [];
    return eachLine(text, (l) => {
        if (/^\s*\/\//.test(l)) return null;
        for (const m of l.matchAll(JSON_PAIR)) {
            if (passwordName(m[1]) && real(m[2], m[1]) && !/\s/.test(m[2])) return m[1];
        }
        return null;
    });
};

/** <Pass>value</Pass>, and password="value" on an element that also names a user. */
const xmlConnection = (text) => eachLine(text, (l) => {
    const el = /<(pass|password|passwd)(\s[^>]*)?>([^<]+)<\/\1>/i.exec(l);
    if (el && real(el[3], el[1])) return el[1];
    const at = /\s(password|passwd|passphrase)\s*=\s*"([^"]+)"/i.exec(l);
    return at && /\s(?:user|username|login)\s*=\s*"[^"]+"/i.test(l) && real(at[2]) ? at[1] : null;
});

const wpDefine = (text) => eachLine(text, (l) => {
    const m = /^\s*define\(\s*(['"])(\w+)\1\s*,\s*(['"])(.*?)\3\s*\)/.exec(l);
    return m && /(?:_PASSWORD|_KEY|_SALT|_SECRET|_TOKEN)$/.test(m[2]) && real(m[4], m[2]) && !/put your unique phrase/i.test(m[4]) ? m[2] : null;
});

/** $dbpasswd = 'value'; in a PHP file whose job is settings */
const phpSettings = (text) => [...wpDefine(text), ...eachLine(text, (l) => {
    const m = /^\s*\$([A-Za-z_]\w{0,60})\s*=\s*(['"])((?:(?!\2).)+)\2\s*;/.exec(l);
    return m && secretName(m[1]) && real(m[3], m[1]) ? m[1] : null;
})];

const djangoSettings = (text) => eachLine(text, (l) => {
    const m = /^SECRET_KEY\s*=\s*[rbu]?(['"])((?:(?!\1).){20,})\1/.exec(l);
    return m && real(m[2]) ? 'SECRET_KEY' : null;
});

const railsMasterKey = (text) => (/^[0-9a-f]{32}\s*$/.test(text) ? [{ line: 1, name: 'master key' }] : []);

const puttyKey = (text) => (/^PuTTY-User-Key-File-\d/m.test(text) && /^Encryption:\s*none/m.test(text)
    ? eachLine(text, (l) => (/^Private-Lines:\s*\d+/.test(l) ? 'private key without a passphrase' : null)) : []);

// ---- which reader for which file --------------------------------------------
const READERS = [
    [/^\.env(?:\..+)?$|\.env$/, equals, 'environment file'],
    [/^\.git-credentials$/, savedLogins, 'saved git login'],
    [/^[._]netrc$/, netrc, 'saved login file'],
    [/^\.?pgpass(?:\.conf)?$/, pgpass, 'PostgreSQL password file'],
    [/^\.(?:my|mylogin)\.cnf$/, equals, 'MySQL settings'],
    [/^(?:\.?htpasswd.*|shadow-?|master\.passwd|.*passwd)$/, hashes, 'password hash file'],
    [/\.sql$/i, hashes, 'database dump'],
    [/^\.(?:esmtprc|msmtprc|fetchmailrc|mailrc|muttrc|neomuttrc)$/, mailrc, 'mail settings'],
    [/^\.ftpconfig$|\.json$/i, jsonConnection, 'connection settings'],
    [/\.xml$/i, xmlConnection, 'connection settings'],
    [/^master\.key$/, railsMasterKey, 'Rails master key'],
    [/\.ppk$/i, puttyKey, 'PuTTY key'],
    [/^wp-config.*\.php$/, wpDefine, 'WordPress settings'],
    [/^(?:config|settings|configuration|database|db|local|credentials|secrets)(?:[._-][\w-]+)*\.php$/i, phpSettings, 'PHP settings'],
    [/^settings(?:_\w+)?\.py$/, djangoSettings, 'Django settings'],
    [/\.(?:ini|cfg|conf|cnf|properties)$/i, equalsOrColon, 'settings file'],
    [/^(?:config|credentials|secrets?)$/, equals, 'settings file'],
];
const TEST_PATH = /(?:^|\/)(?:tests?|__tests__|spec|specs|fixtures?|testdata|testing|mocks?|e2e|locales?|i18n|lang|translations?)\//i;
// Package lists and wording files, which name passwords without holding any.
const NOT_SETTINGS = /^(?:package|package-lock|npm-shrinkwrap|composer|tsconfig.*|strings.*|messages.*|[a-z]{2}(?:[-_][A-Za-z]{2,4})?)\.json$/;
// These files are leaks wherever they sit; the others are left alone under test and translation folders.
const ALWAYS = new Set([savedLogins, netrc, pgpass]);

/**
 * @param {string} text  file contents
 * @param {string} file  path relative to the scan root, with forward slashes
 * @returns {{file:string,type:string,line:number,trace:object}[]}
 */
function scanCredentialFile(text, file) {
    if (text.length > MAX_BYTES && !/\.sql$/i.test(file)) return [];
    const base = file.slice(file.lastIndexOf('/') + 1);
    const hit = READERS.find(([re]) => re.test(base));
    if (!hit) return [];
    const [, read, kind] = hit;
    if (EXAMPLE_FILE.test(file) || NOT_SETTINGS.test(base)) return [];
    if (!ALWAYS.has(read) && TEST_PATH.test(file)) return [];
    return read(text).map(({ line, name }) => ({
        file,
        type: 'Credential_File',
        line,
        trace: { description: `Password or key saved in a ${kind}`, context: `${name}: <REDACTED>` },
    }));
}

/** Add findings on lines nothing else has reported. */
function mergeCredentialFiles(hardcodedSecrets, found) {
    let added = 0;
    const seen = new Set();
    if (found.length) for (const s of hardcodedSecrets) if (s.file === found[0].file) seen.add(s.line);
    for (const f of found) {
        if (seen.has(f.line)) continue;
        seen.add(f.line);
        hardcodedSecrets.push(f);
        added++;
    }
    return added;
}

module.exports = { scanCredentialFile, mergeCredentialFiles };
