'use strict';
// Ordinary passwords in the files people really leak. Values here are invented for this test and
// joined at run time, so that this file holds none itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { scanCredentialFile } = require('../packages/core/src/credential_files.cjs');

const CLI = path.resolve(__dirname, '../bin/xoras-sentry.cjs');
const pw = ['Blue', 'Kettle', '42!'].join('');
const lines = (file, text) => scanCredentialFile(text, file).map((f) => f.line);
const folder = (files) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-cred-'));
    for (const [f, t] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
        fs.writeFileSync(path.join(dir, f), t);
    }
    return dir;
};
const cli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });

test('finds the password in each kind of file, on the right line', () => {
    const hash = '$2y$10$' + 'abcdefghijklmnopqrstuv' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ01234';
    const cases = {
        '.env': [`APP_ENV=production\nREDIS_PASSWORD=${pw}\nexport MAIL_PASS="${pw}"\n`, [2, 3]],
        'api/.env.production': [`# notes\nJWT_SECRET=${pw}\n`, [2]],
        '.git-credentials': [`https://sam:${pw}@git.example.org\n`, [1]],
        '.netrc': [`machine ftp.example.org\n  login sam\n  password ${pw}\n`, [3]],
        '.pgpass': [`#host:port:db:user:password\ndb.example.org:5432:shop:sam:${pw}\n`, [2]],
        'www/.htpasswd': [`sam:${hash}\n`, [1]],
        'backup/users.sql': [`INSERT INTO users VALUES\n(1,'sam','${hash}'),\n(2,'kim',NULL);\n`, [2]],
        '.vscode/sftp.json': [`{\n "host": "h.example.org",\n "username": "sam",\n "password": "${pw}"\n}\n`, [4]],
        'sitemanager.xml': [`<Server>\n<User>sam</User>\n<Pass encoding="base64">${pw}</Pass>\n</Server>\n`, [3]],
        'wp-config.php': [`<?php\ndefine( 'DB_NAME', 'shop' );\ndefine( 'DB_PASSWORD', '${pw}' );\n`, [3]],
        'includes/config.php': [`<?php\n$dbuser = 'sam';\n$dbpasswd = '${pw}';\n`, [3]],
        'site/settings.py': [`DEBUG = True\nSECRET_KEY = '${pw.repeat(4)}'\n`, [2]],
        'server.ini': [`[Server]\nAdminPassword=${pw}\nPort=80\n`, [2]],
        'application.properties': [`spring.datasource.username=sam\nspring.datasource.password=${pw}\n`, [2]],
        '.msmtprc': [`account x\nuser sam\npassword ${pw}\n`, [3]],
        'config/master.key': ['0123456789abcdef'.repeat(2), [1]],
    };
    for (const [file, [text, want]] of Object.entries(cases)) assert.deepEqual(lines(file, text), want, file);
});

test('stays quiet about blanks, references, labels, examples and look-alike names', () => {
    const quiet = {
        '.env': 'DB_PASSWORD=\nA_PASSWORD=changeme\nB_PASSWORD=${DB_PASS}\nC_SECRET=<your secret>\nD_TOKEN=your_token_here\n# OLD_PASSWORD=x9\nCOMPASS=north-west\nNEXT_PUBLIC_API_KEY=abc12345\nKEYBOARD=qwerty\nRESET_PASSWORD=/reset\n',
        '.env.example': `DB_PASSWORD=${pw}\n`,
        'config/settings.sample.ini': `password=${pw}\n`,
        'strings.json': `{"host":"Host","username":"Username","password":"${pw}"}`,
        'form.json': '{\n"host": "Host",\n"username": "Username",\n"password": "Password"\n}',
        'package.json': `{"user":"x","url":"y","password":"${pw}"}`,
        'tests/fixtures/app.ini': `password=${pw}\n`,
        'locales/fr.json': '{"host":"Serveur","username":"Nom","password":"Motdepasse"}',
        '.pgpass': 'localhost:5432:db:user:*\n',
        '.git-credentials': 'https://git.example.org\n',
        'app.conf': 'password_file = /run/secrets/db\npassword = ${env:DB}\nmin_password=12\n',
        'wp-config.php': "define( 'AUTH_KEY', 'put your unique phrase here' );\n",
        'main.js': `const password = '${pw}';\n`,
    };
    for (const [file, text] of Object.entries(quiet)) assert.deepEqual(lines(file, text), [], file);
});

test('the report names the field and never shows the password', () => {
    const dir = folder({ '.env': `REDIS_PASSWORD=${pw}\n` });
    try {
        for (const flags of [['--json'], []]) {
            const r = cli([dir, ...flags]);
            assert.equal(r.status, 1);
            assert.ok(!r.stdout.includes(pw) && !r.stderr.includes(pw));
            assert.match(r.stdout, /Credential_File/);
        }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('--history finds a password that was committed and then removed', () => {
    const dir = folder({ '.env': `A=1\nB=2\nREDIS_PASSWORD=${pw}\n` });
    const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: dir });
    try {
        git('init', '-q'); git('add', '.'); git('commit', '-qm', 'a');
        fs.writeFileSync(path.join(dir, '.env'), 'A=1\nB=2\n');
        git('commit', '-qam', 'b');
        assert.equal(JSON.parse(cli([dir, '--json']).stdout).summary.high, 0);
        const found = JSON.parse(cli([dir, '--json', '--history']).stdout).findings.hardcodedSecrets;
        assert.deepEqual(found.map((f) => [f.file, f.line, f.type]), [['.env', 3, 'Credential_File']]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a report far longer than a pipe holds arrives whole', () => {
    const files = {};
    for (let i = 0; i < 600; i++) files[`s${i}/.env`] = `REDIS_PASSWORD=${pw}\n`;
    const dir = folder(files);
    try {
        const r = cli([dir, '--json']);
        assert.ok(r.stdout.length > 100000);
        assert.equal(JSON.parse(r.stdout).summary.high, 600);
        assert.equal(r.status, 1);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an undocumented setting name fails the scan only where there is a .sentry-schema.json', () => {
    const dir = folder({ 'a.js': 'console.log(process.env.SHOP_COLOUR);\n' });
    try {
        const a = cli([dir, '--json']);
        assert.equal(a.status, 0);
        assert.deepEqual([JSON.parse(a.stdout).summary.low, JSON.parse(a.stdout).summary.result], [1, 'PASSED']);
        fs.writeFileSync(path.join(dir, '.sentry-schema.json'), JSON.stringify({ schemas: { OTHER: {} } }));
        assert.equal(cli([dir, '--json']).status, 1);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
