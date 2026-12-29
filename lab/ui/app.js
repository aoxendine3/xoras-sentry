// Sentry Lab (test build) — page logic. Everything shown comes from the local lab server.
import { createGraph } from "/graph3d.js";

const $ = id => document.getElementById(id);
const pct = x => (x * 100).toFixed(1) + "%";
let info = null, last = null, dart = null;

function kv(el, rows) {
  el.innerHTML = "";
  for (const [k, v, cls] of rows) {
    const dt = document.createElement("dt"); dt.textContent = k;
    const dd = document.createElement("dd"); if (cls) dd.className = cls;
    if (v instanceof Node) dd.append(v); else dd.textContent = v;
    el.append(dt, dd);
  }
}
function table(el, cols, rows) {
  const t = document.createElement("table");
  const tr = document.createElement("tr");
  for (const c of cols) { const th = document.createElement("th"); th.textContent = c.h; tr.append(th); }
  const thead = document.createElement("thead"); thead.append(tr); t.append(thead);
  const tb = document.createElement("tbody");
  for (const r of rows) {
    const row = document.createElement("tr");
    for (const c of cols) { const td = document.createElement("td"); if (c.mono) td.className = "mono"; const v = c.v(r); if (v instanceof Node) td.append(v); else td.textContent = v; row.append(td); }
    tb.append(row);
  }
  t.append(tb); el.innerHTML = ""; el.append(t);
}
const span = (text, cls) => { const s = document.createElement("span"); s.textContent = text; if (cls) s.className = cls; return s; };

const STAGE_TEXT = {
  files: r => `<b>Files</b> — ${r.stages.find(s => s.id === "files").detail}. Git-ignored paths, lockfiles, node_modules, dist and tests are skipped, as in the shipping scanner.`,
  parse: r => `<b>Parse</b> — ${r.stages.find(s => s.id === "parse").detail}. Files that acorn cannot parse fall back to the lexical scanner.`,
  rules: r => `<b>Rules</b> — ${r.stages.find(s => s.id === "rules").detail}. The full list is in the Rules table.`,
  findings: r => `<b>Findings</b> — ${r.stages.find(s => s.id === "findings").detail}. File, line and rule are listed below; values are never shown.`,
  receipt: r => `<b>Receipt</b> — SHA-256 <span class="mono">${r.receipt.digest}</span>. Scanned twice: ${r.reproducible.same ? '<span class="ok">same receipt both times</span>' : '<span class="bad">receipts differ</span>'}.`,
  dart: () => dart
    ? `<b>${dart.name}</b> ${dart.version} — ${dart.passed}/${dart.total} checks passed in ${(dart.ms / 1000).toFixed(1)} s, verdict ${dart.verdict || "none"}.`
    : `<b>${info ? info.dart.name : "DART"}</b> — not run yet. Press "Run DART stage" (a cold start can take about 90 s).`,
};

const graph = createGraph($("graph"), {
  onSelect(id) {
    const fn = STAGE_TEXT[id];
    $("stageDetail").innerHTML = last || id === "dart" ? fn(last) : `<b>${id}</b> — run a scan first.`;
  },
});

function renderInfo() {
  const v = info.versions;
  kv($("versions"), [
    ["Build", `${v.label} · lab ${v.lab}`],
    ["xoras-sentry", v["xoras-sentry"]],
    ["@xorasprime/secret-sentry", v["@xorasprime/secret-sentry"]],
    ["acorn / acorn-walk", `${v.acorn} / ${v["acorn-walk"]} — ${v.acornSource}`],
    ["DART", `${info.dart.name} · ${info.dart.version}`],
    ["Fixture set", v.fixtures],
    ["Node", v.node],
  ]);
  $("rulesHash").textContent = `${info.rules.list.length} rules · hash ${info.rules.hash.slice(0, 16)}…`;
  table($("rules"), [
    { h: "Rule", v: r => r.name }, { h: "Layer", v: r => r.layer }, { h: "Pattern", v: r => r.regex, mono: true },
  ], info.rules.list);
  if (!$("target").value) $("target").value = info.defaultTarget;
}

function renderQuality(fx) {
  const el = $("quality"); el.innerHTML = "";
  const meter = (name, m) => {
    const d = document.createElement("div");
    for (const [k, val] of [["precision", m.precision], ["recall", m.recall]]) {
      const row = document.createElement("div"); row.className = "meter";
      const bar = document.createElement("div"); bar.className = "bar";
      const i = document.createElement("i"); i.style.width = pct(val); bar.append(i);
      row.append(span(`${name} ${k}`), bar, span(pct(val), "mono")); d.append(row);
    }
    d.append(span(`TP ${m.tp} · FP ${m.fp} · FN ${m.fn}`, "hint"));
    return d;
  };
  el.append(meter("Sentry", fx.sentry));
  el.append(document.createElement("hr"));
  el.append(meter("Plain patterns (no AST)", fx.baseline));
  const wrap = document.createElement("div"); wrap.className = "tablewrap"; wrap.style.marginTop = "10px";
  table(wrap, [
    { h: "Case", v: c => c.id }, { h: "What it tests", v: c => c.why },
    { h: "Sentry", v: c => span(c.pass ? "pass" : "miss", c.pass ? "ok" : "bad") },
    { h: "Plain", v: c => { const b = fx.baseline.perCase.find(x => x.id === c.id); return span(b.pass ? "pass" : "miss", b.pass ? "ok" : "bad"); } },
  ], fx.sentry.perCase);
  el.append(wrap, span(`${fx.cases} cases, ${fx.fixtureVersion}. Tokens are generated from a fixed seed at run time and are not real.`, "hint"));
}

function renderScan(r) {
  last = r;
  const failed = r.findings.length > 0;
  $("status").textContent = failed ? `${r.findings.length} finding(s)` : "clean";
  $("status").className = "pill " + (failed ? "bad" : "ok");
  kv($("summary"), [
    ["Target", r.target, "mono"],
    ["Files scanned", `${r.stats.filesScanned} (${(r.stats.bytesScanned / 1024).toFixed(0)} KB, ${r.stats.directoriesVisited} dirs)`],
    ["Run time", `${r.runMs} ms (repeat run ${r.rerunMs} ms)`],
    ["Findings", `${r.findings.filter(f => f.cat === "secret").length} secret/boundary · ${r.findings.length} total`],
    ["Ran at", r.ranAt],
  ]);
  kv($("receipt"), [
    ["Receipt SHA-256", r.receipt.digest, "mono"],
    ["Signature", r.receipt.hmac, "mono"],
    ["Signer", r.receipt.signer],
    ["Content Merkle", r.stats.contentMerkleSha256 || "—", "mono"],
    ["Reproducible", span(r.reproducible.same ? "yes — the same input gave the same receipt on a second scan" : "no — the second scan gave a different receipt", r.reproducible.same ? "ok" : "bad")],
    ["What is hashed", "engine versions, rules hash, file-content Merkle root, file count and the sorted findings (file, line, type). No timestamps, timings or secret values."],
  ]);
  table($("findings"), [
    { h: "Category", v: f => f.cat }, { h: "Rule", v: f => f.type }, { h: "File", v: f => f.file, mono: true },
    { h: "Line", v: f => String(f.line ?? "") }, { h: "Var", v: f => f.var || "" },
  ], r.findings);
  if (!r.findings.length) $("findings").textContent = "No findings.";
  renderQuality(r.fixtures);
  for (const s of r.stages) {
    const state = s.id === "findings" ? (failed ? "bad" : "ok") : s.id === "receipt" ? (r.reproducible.same ? "ok" : "warn") : "ok";
    graph && graph.setStage(s.id, { state, label: s.label, count: s.count, sub: s.id === "receipt" ? r.receipt.digest.slice(0, 10) + "…" : String(s.count) });
  }
  graph && graph.select("receipt");
}

function renderDart(d) {
  dart = d;
  const el = $("dart"); el.innerHTML = "";
  const dl = document.createElement("dl"); dl.className = "kv";
  kv(dl, [
    ["Stage", d.name], ["Version", d.version], ["Version note", d.versionNote],
    ["Result", span(d.ok ? `PASS — ${d.passed}/${d.total} checks` : `FAIL (exit ${d.exitCode ?? "?"})`, d.ok ? "ok" : "bad")],
    ["Verdict", d.verdict || "—"], ["Run time", d.ms ? `${(d.ms / 1000).toFixed(1)} s` : "—"],
    ["Receipt", d.receiptPath, "mono"], ["Receipt SHA-256", d.receiptSha256 || "—", "mono"],
  ]);
  el.append(dl);
  const wrap = document.createElement("div"); wrap.className = "tablewrap"; wrap.style.marginTop = "8px";
  table(wrap, [{ h: "Check", v: r => r[0] }, { h: "Result", v: r => span(r[1] ? "pass" : "fail", r[1] ? "ok" : "bad") }], Object.entries(d.checks || {}));
  el.append(wrap);
  graph && graph.setStage("dart", { state: d.ok ? "ok" : "bad", label: "DART cage lattice", count: d.total, sub: `${d.passed}/${d.total} checks` });
}

$("scanForm").addEventListener("submit", async ev => {
  ev.preventDefault();
  const btn = $("runBtn"); btn.disabled = true; btn.textContent = "Scanning…";
  $("status").textContent = "running"; $("status").className = "pill run";
  for (const id of ["files", "parse", "rules", "findings", "receipt"]) graph && graph.setStage(id, { state: "idle", count: null, sub: "" });
  try {
    const res = await fetch("/api/scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target: $("target").value.trim() }) });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || res.statusText);
    renderScan(body);
  } catch (e) {
    $("status").textContent = "error"; $("status").className = "pill bad";
    $("stageDetail").textContent = "Scan failed: " + e.message;
  } finally { btn.disabled = false; btn.textContent = "Run scan"; }
});

$("dartBtn").addEventListener("click", async () => {
  const btn = $("dartBtn"); btn.disabled = true; btn.textContent = "Running DART…";
  graph && graph.setStage("dart", { state: "warn", label: "DART cage lattice", sub: "running…" });
  try {
    const res = await fetch("/api/dart", { method: "POST" });
    renderDart(await res.json());
  } catch (e) { $("dart").textContent = "DART stage failed: " + e.message; }
  finally { btn.disabled = false; btn.textContent = "Run DART stage"; }
});

(async () => {
  info = await (await fetch("/api/info")).json();
  renderInfo();
  if (graph) graph.setStage("dart", { state: "idle", label: "DART cage lattice", sub: info.dart.version });
  $("dart").textContent = `${info.dart.name} · ${info.dart.version}. Runs ${info.dart.test} unchanged.`;
})();
