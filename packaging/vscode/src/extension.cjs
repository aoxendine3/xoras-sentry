'use strict';
// Xoras Sentry for VS Code: underlines keys and passwords as you type. Runs on this computer
// only; it never sends your code or the values it finds anywhere, and never shows a value.
const vscode = require('vscode');
const { scanDocument } = require('./scan.cjs');

const SKIP_SCHEMES = new Set(['output', 'git', 'vscode', 'debug']);

function activate(context) {
    const diagnostics = vscode.languages.createDiagnosticCollection('xoras-sentry');
    context.subscriptions.push(diagnostics);
    const timers = new Map();

    const enabled = () => vscode.workspace.getConfiguration('xorasSentry').get('enable', true);
    const check = (doc) => {
        if (!enabled() || SKIP_SCHEMES.has(doc.uri.scheme)) { diagnostics.delete(doc.uri); return; }
        const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
        const rel = folder ? vscode.workspace.asRelativePath(doc.uri, false) : doc.fileName;
        const found = scanDocument(doc.getText(), rel, folder ? folder.uri.fsPath : undefined);
        diagnostics.set(doc.uri, found.map((f) => {
            const d = new vscode.Diagnostic(new vscode.Range(f.line, f.startCol, f.line, f.endCol), f.message, vscode.DiagnosticSeverity.Warning);
            d.source = 'Xoras Sentry';
            d.code = f.type;
            return d;
        }));
    };
    const later = (doc) => {
        clearTimeout(timers.get(doc.uri.toString()));
        timers.set(doc.uri.toString(), setTimeout(() => check(doc), 400));
    };

    vscode.workspace.textDocuments.forEach(check);
    context.subscriptions.push(
        vscode.workspace.onDidOpenTextDocument(check),
        vscode.workspace.onDidChangeTextDocument((e) => later(e.document)),
        vscode.workspace.onDidSaveTextDocument(check),
        vscode.workspace.onDidCloseTextDocument((doc) => diagnostics.delete(doc.uri)),
        vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration('xorasSentry')) vscode.workspace.textDocuments.forEach(check); }),
        vscode.commands.registerCommand('xorasSentry.scanFile', () => {
            const ed = vscode.window.activeTextEditor;
            if (!ed) return;
            check(ed.document);
            const n = (diagnostics.get(ed.document.uri) || []).length;
            vscode.window.showInformationMessage(n ? `Xoras Sentry found ${n} possible key${n === 1 ? '' : 's'} in this file.` : 'Xoras Sentry found no keys in this file.');
        }),
    );
}

function deactivate() {}

module.exports = { activate, deactivate };
