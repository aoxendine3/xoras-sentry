#!/usr/bin/env node
'use strict';
/**
 * Builds the Xoras Sentry VS Code extension into dist/xoras-sentry-vscode-<v>-test.vsix
 * (RELEASE=1 drops "-test" from the file name). Local only: nothing is published.
 * A .vsix is a zip with a manifest; we write it ourselves so the build needs no extra tools.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const pkg = require('./package.json');
const OUT_DIR = process.env.VSIX_OUT || path.join(ROOT, 'dist');
const NAME = `xoras-sentry-vscode-${pkg.version}${process.env.RELEASE === '1' ? '' : '-test'}.vsix`;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function build() {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'xoras-sentry-vsix-'));
    const ext = path.join(work, 'extension');
    fs.mkdirSync(path.join(ext, 'out'), { recursive: true });
    execFileSync(path.join(ROOT, 'node_modules/.bin/esbuild'), [path.join(__dirname, 'src/extension.cjs'), '--bundle', '--platform=node', '--target=node18', '--format=cjs',
        '--external:vscode', '--external:acorn', '--external:acorn-walk', '--external:../build/Release/enclave_bridge.node',
        '--legal-comments=inline', `--outfile=${path.join(ext, 'out', 'extension.js')}`, '--log-level=warning'], { stdio: 'inherit' });
    fs.copyFileSync(path.join(__dirname, 'package.json'), path.join(ext, 'package.json'));
    fs.copyFileSync(path.join(__dirname, 'README.md'), path.join(ext, 'README.md'));
    fs.writeFileSync(path.join(ext, 'LICENSE.txt'), fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8') + '\n\n' + fs.readFileSync(path.join(ROOT, 'NOTICE'), 'utf8'));
    fs.writeFileSync(path.join(work, '[Content_Types].xml'), `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension=".json" ContentType="application/json"/><Default Extension=".vsixmanifest" ContentType="text/xml"/><Default Extension=".js" ContentType="application/javascript"/><Default Extension=".md" ContentType="text/markdown"/><Default Extension=".txt" ContentType="text/plain"/></Types>
`);
    fs.writeFileSync(path.join(work, 'extension.vsixmanifest'), `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${esc(pkg.name)}" Version="${esc(pkg.version)}" Publisher="${esc(pkg.publisher)}" />
    <DisplayName>${esc(pkg.displayName)}</DisplayName>
    <Description xml:space="preserve">${esc(pkg.description)}</Description>
    <Tags>${esc(pkg.keywords.join(','))}</Tags>
    <Categories>${esc(pkg.categories.join(','))}</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${esc(pkg.engines.vscode)}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace" />
      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value="" />
      <Property Id="Microsoft.VisualStudio.Services.Links.Source" Value="${esc(pkg.repository.url)}" />
    </Properties>
    <License>extension/LICENSE.txt</License>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt" Addressable="true" />
  </Assets>
</PackageManifest>
`);
    // Fixed dates so the same source gives the same file.
    for (const f of execFileSync('/usr/bin/find', ['.', '-type', 'f'], { cwd: work, encoding: 'utf8' }).trim().split('\n')) {
        fs.utimesSync(path.join(work, f), new Date('2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'));
    }
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const vsix = path.join(OUT_DIR, NAME);
    fs.rmSync(vsix, { force: true });
    execFileSync('/usr/bin/zip', ['-X', '-D', '-q', '-r', vsix, '[Content_Types].xml', 'extension.vsixmanifest', 'extension'], { cwd: work });
    const sha256 = crypto.createHash('sha256').update(fs.readFileSync(vsix)).digest('hex');
    fs.writeFileSync(vsix + '.sha256', `${sha256}  ${NAME}\n`);
    fs.rmSync(work, { recursive: true, force: true });
    return { vsix, sha256, id: `${pkg.publisher}.${pkg.name}`, version: pkg.version };
}

if (require.main === module) {
    const r = build();
    console.log(`${r.vsix}\n  ${r.sha256}  (${(fs.statSync(r.vsix).size / 1e6).toFixed(1)} MB, extension id ${r.id})`);
}
module.exports = { build, NAME };
