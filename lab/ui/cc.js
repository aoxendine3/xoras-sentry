// Sentry Command Center — page logic. Every number on screen comes from the local lab server
// (lab/command.cjs). Nothing is invented: a panel with no data says so and offers the run that fills it.
import { createConstellation, SEV_HEX } from "/constellation.js";

const $ = id => document.getElementById(id);
const SEVS = ["critical", "high", "medium", "low"];
const ENG = { sentry: { label: "Sentry native", color: "var(--native)", hex: "#6aa7e8" }, "gitleaks-rules": { label: "gitleaks-rules (222-rule port)", color: "var(--leak)", hex: "#b18be8" } };
const VIA = { diff: "Read in a commit diff", "merge-resolution": "Typed into a merge resolution", ast: "Found by parsing the JS/TS file at that commit" };
const S = { target: null, scan: null, history: null, ci: null, parity: null, rules: null, info: null, view: "overview", running: {}, errors: {} };
const F = { sev: new Set(), engine: "", cat: "", q: "", ruleEngine: "", rq: "", hq: "" };

// ---------- tiny DOM helpers ----------
function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v; else if (k === "style") e.style.cssText = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else if (k === "text") e.textContent = v; else e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return e;
}
const svg = (tag, attrs = {}) => { const e = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
const n = x => (x == null ? "—" : Number(x).toLocaleString("en-US"));
const day = t => (t ? new Date(t).toISOString().slice(0, 10) : "—");
const ago = t => { if (!t) return "—"; const s = Math.round((Date.now() - new Date(t).getTime()) / 1000); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`; };
const kb = b => (b == null ? "—" : b > 1048576 ? (b / 1048576).toFixed(1) + " MB" : Math.round(b / 1024) + " KB");
const sevTag = s => h("span", { class: "sev", style: `--c:${SEV_HEX[s]}` }, s);
const engTag = e => h("span", { class: `eng ${e}` }, e === "sentry" ? "Sentry" : "gitleaks-rules");
const empty = (text, run) => h("div", { class: "empty" }, h("div", {}, text), run ? h("button", { class: "btn sm", type: "button", onclick: () => runOne(run) }, `Run ${run === "ci" ? "CI/CD" : run}`) : null);
function toast(msg, bad) { const t = $("toast"); t.textContent = msg; t.className = "toast" + (bad ? " bad" : ""); t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 4200); }
async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ error: r.statusText }));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}

// ---------- charts ----------
function bars(el, rows, { max, color } = {}) {
  el.innerHTML = "";
  if (!rows.length) return;
  const top = max || Math.max(...rows.map(r => r.n), 1);
  const wrap = h("div", { class: "bars" });
  for (const r of rows) {
    wrap.append(h("div", { class: "bar", title: r.title || `${r.label}: ${r.n}`, onclick: r.onclick, role: r.onclick ? "button" : null, tabindex: r.onclick ? "0" : null },
      h("div", { class: "lab" }, h("span", {}, r.label), h("div", { class: "track" }, h("div", { class: "fill", style: `width:${Math.max(2, (r.n / top) * 100)}%;background:${r.color || color || "var(--acc2)"}` }))),
      h("span", { class: "n" }, n(r.n))));
  }
  el.append(wrap);
}
function donut(el, parts, { center, sub } = {}) {
  el.innerHTML = "";
  const total = parts.reduce((a, p) => a + p.n, 0);
  const s = svg("svg", { viewBox: "0 0 120 120", class: "c", role: "img", "aria-label": parts.map(p => `${p.label} ${p.n}`).join(", ") });
  const R = 46, C = 2 * Math.PI * R;
  s.append(svg("circle", { cx: 60, cy: 60, r: R, fill: "none", stroke: "#1b222c", "stroke-width": 14 }));
  let off = 0;
  for (const p of parts) {
    if (!p.n) continue;
    const len = (p.n / total) * C;
    s.append(svg("circle", { cx: 60, cy: 60, r: R, fill: "none", stroke: p.color, "stroke-width": 14, "stroke-dasharray": `${Math.max(0, len - 1.5)} ${C}`, "stroke-dashoffset": -off, transform: "rotate(-90 60 60)" }));
    off += len;
  }
  const t1 = svg("text", { x: 60, y: 60, "text-anchor": "middle", class: "num", "font-size": 22, "font-weight": 650 }); t1.textContent = center ?? n(total);
  const t2 = svg("text", { x: 60, y: 77, "text-anchor": "middle", "font-size": 10 }); t2.textContent = sub || "findings";
  s.append(t1, t2);
  const leg = h("div", { class: "dlegend" }, parts.map(p => h("div", { onclick: p.onclick, role: "button", tabindex: "0" }, h("i", { class: "dot", style: `background:${p.color}` }), p.label, h("b", {}, n(p.n)))));
  el.append(h("div", { class: "donutwrap" }, s, leg));
}
function timeline(el, tl, { height = 150, onBucket } = {}) {
  el.innerHTML = "";
  const B = tl.buckets; if (!B.length) return;
  const W = Math.max(320, el.clientWidth || 600), H = height, pad = { l: 34, r: 34, t: 10, b: 22 };
  const s = svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "c", role: "img", "aria-label": `Findings and commits per ${tl.unit}` });
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b, bw = iw / B.length;
  const fmax = Math.max(1, ...B.map(b => SEVS.reduce((a, k) => a + b[k], 0))), cmax = Math.max(1, ...B.map(b => b.commits));
  for (let g = 0; g <= 2; g++) { const y = pad.t + (ih * g) / 2; s.append(svg("line", { x1: pad.l, x2: W - pad.r, y1: y, y2: y, stroke: "#1e2630" })); }
  // commits as a soft area behind
  let d = `M ${pad.l} ${pad.t + ih}`;
  B.forEach((b, i) => { d += ` L ${pad.l + i * bw + bw / 2} ${pad.t + ih - (b.commits / cmax) * ih * 0.9}`; });
  d += ` L ${pad.l + iw} ${pad.t + ih} Z`;
  s.append(svg("path", { d, fill: "#5fb3c71a", stroke: "#5fb3c766", "stroke-width": 1 }));
  B.forEach((b, i) => {
    let y = pad.t + ih; const w = Math.max(1, Math.min(44, bw * 0.7)), x = pad.l + i * bw + (bw - w) / 2;
    for (const k of ["low", "medium", "high", "critical"]) {
      if (!b[k]) continue; const hh = (b[k] / fmax) * ih; y -= hh;
      s.append(svg("rect", { x, y, width: w, height: Math.max(1, hh), fill: SEV_HEX[k], rx: 1 }));
    }
    const hit = svg("rect", { x: pad.l + i * bw, y: pad.t, width: bw, height: ih, fill: "transparent", style: "cursor:pointer" });
    const tot = SEVS.reduce((a, k) => a + b[k], 0);
    const title = svg("title"); title.textContent = `${tl.unit} of ${day(b.t)}: ${b.commits} commit(s), ${tot} finding(s)`; hit.append(title);
    if (onBucket) hit.addEventListener("click", () => onBucket(b));
    s.append(hit);
  });
  const lab = (x, txt, anchor = "middle") => { const t = svg("text", { x, y: H - 6, "text-anchor": anchor }); t.textContent = txt; s.append(t); };
  lab(pad.l, day(B[0].t), "start"); if (B.length > 2) lab(pad.l + iw / 2, day(B[Math.floor(B.length / 2)].t)); lab(W - pad.r, day(B[B.length - 1].t), "end");
  const yl = (y, txt, x, anchor) => { const t = svg("text", { x, y, "text-anchor": anchor }); t.textContent = txt; s.append(t); };
  yl(pad.t + 9, String(fmax), pad.l - 6, "end"); yl(pad.t + 9, String(cmax), W - pad.r + 6, "start");
  el.append(s, h("div", { class: "legend" }, SEVS.map(k => h("span", {}, h("i", { style: `background:${SEV_HEX[k]}` }), `${k} findings (left axis)`)), h("span", {}, h("i", { style: "background:#5fb3c7" }), `commits per ${tl.unit} (right axis)`)));
}

// ---------- drawer ----------
let pinned = false;
function openDrawer(kind, title, body) {
  $("drawerKind").textContent = kind; $("drawerTitle").textContent = title;
  const b = $("drawerBody"); b.innerHTML = ""; b.append(...[].concat(body).flat(Infinity).filter(x => x != null && x !== false)); b.scrollTop = 0;
  $("drawer").classList.add("open"); $("drawer").setAttribute("aria-hidden", "false");
}
function closeDrawer() { $("drawer").classList.remove("open"); $("drawer").setAttribute("aria-hidden", "true"); cst.select(null); }
$("drawerClose").onclick = closeDrawer;
$("drawerPin").onclick = () => { pinned = !pinned; $("drawerPin").setAttribute("aria-pressed", String(pinned)); };
addEventListener("keydown", e => { if (e.key === "Escape" && $("drawer").classList.contains("open")) closeDrawer(); });
document.addEventListener("pointerdown", e => {
  if (pinned || !$("drawer").classList.contains("open")) return;
  if ($("drawer").contains(e.target) || e.target.closest("tbody tr, .bar, .dlegend div, .list button, .cst canvas, .kpi, button, a, .strip i, svg.c rect")) return;
  closeDrawer();
});
const sec = (title, ...kids) => h("div", { class: "dsec" }, h("h3", {}, title), ...kids);
const kv = rows => h("dl", { class: "kv" }, rows.filter(Boolean).flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v instanceof Node ? v : String(v ?? "—"))]));

function remediationSteps(f, hist) {
  const t = String(f.type || "").toLowerCase();
  if (hist) {
    return [
      "1. Rotate and revoke this credential immediately at the provider — removing it from a future commit does not erase git history.",
      "2. Move the replacement secret into a local .env file (listed in .gitignore) or your CI secrets manager.",
      "3. If this is an intentional test fixture, add its fingerprint to .gitleaksignore with a short justification."
    ];
  }
  if (/pem|private.?key/.test(t)) {
    return [
      "1. Revoke the exposed private key and generate a fresh keypair offline.",
      "2. Store the new key outside the repository (e.g., ~/.ssh or a secrets vault with 0600 permissions) and add *.pem / *.key to .gitignore.",
      "3. Re-run Scan to confirm zero private keys remain in the working tree."
    ];
  }
  if (/client_boundary|dynamic_computed_client/.test(t)) {
    return [
      "1. Server secrets must never be read inside a 'use client' module — move the secret lookup into a Server Component, Route Handler, or Server Action.",
      "2. Only non-sensitive public configuration belongs in NEXT_PUBLIC_* variables.",
      "3. Document expected keys in .sentry-schema.json so future boundary regressions fail closed."
    ];
  }
  if (/workflow|unpinned|pull_request_target/.test(t)) {
    return [
      "1. Pin every third-party GitHub Action to an immutable 40-character commit SHA (e.g., uses: owner/repo@<40-char-sha> # vX.Y.Z).",
      "2. Set explicit least-privilege permissions (permissions: { contents: read }) and avoid pull_request_target with untrusted PR checkouts.",
      "3. Re-run the CI/CD tab to verify 100% pinned actions."
    ];
  }
  if (/supply|postinstall|preinstall|typosquat/.test(t) || f.cat === "supply") {
    return [
      "1. Inspect the flagged script or dependency in package.json / .npmrc immediately — remove any curl|sh pipes or untrusted tarball URLs.",
      "2. Verify the exact package name on npm and lock versions with a clean lockfile.",
      "3. Re-run Scan and CI/CD to confirm zero supply-chain findings."
    ];
  }
  if (/entropy|generic/.test(t)) {
    return [
      "1. Open the file at the flagged line and check whether the high-entropy string is a live credential or a harmless identifier.",
      "2. If it is a real secret, rotate it and load it from process.env / OS keychain instead of hardcoding.",
      "3. If it is a benign non-secret constant, move it to an explicit non-credential variable or document an exception in .gitleaksignore."
    ];
  }
  return [
    "1. Rotate and revoke this credential at the issuing provider immediately.",
    "2. Replace the hardcoded value with an environment variable loaded from .env (gitignored) or your deployment secrets vault.",
    "3. Re-run Scan (and History if already committed) to verify the repository passes with 0 findings."
  ];
}

function showFinding(f, from = "scan") {
  const hist = from === "history";
  const steps = remediationSteps(f, hist);
  openDrawer(hist ? "History finding" : "Finding", f.type, [
    kv([["Severity", sevTag(f.severity)], ["Engine", engTag(f.engine)], ["Category", f.cat], ["File", h("span", { class: "mono" }, f.file)], ["Line", f.line ?? "—"],
      hist && ["Commit", h("span", { class: "mono" }, `${f.commit} · ${day(f.t)}`)], hist && ["How found", VIA[f.via] || f.via], hist && f.subject && ["Commit subject", f.subject],
      f.var && ["Variable", f.var], f.entropy != null && ["Entropy", f.entropy], f.alsoMatchedBy && ["Also matched by", f.alsoMatchedBy.join(", ")], f.tags && ["Tags", f.tags.join(", ")]]),
    sec("How to fix this (Guided Remediation)", h("div", { class: "note" }, ...steps.map(s => h("p", { style: "margin:4px 0" }, s)))),
    f.description ? sec("Rule", h("div", { class: "note" }, f.description)) : null,
    sec("Context", f.context ? h("div", { class: "ctx" }, f.context) : h("div", { class: "note" }, f.engine === "sentry" && f.cat === "secret"
      ? "Sentry's native detector never exposes raw secret values in the UI. Open the file at this line to inspect and rotate safely."
      : "No context for this finding.")),
    sec("Severity & Help Tip (?)", h("div", { class: "note" }, "Severity is derived deterministically from the rule: private keys, cloud, payment, source-host, chat and AI keys are critical; other named rules are high; generic/entropy matches are medium; undocumented env vars are low.")),
    h("div", { class: "row gap" },
      !hist && S.scan ? h("button", { class: "btn sm", type: "button", onclick: () => showFile(f.file) }, "All findings in this file") : null,
      hist && S.history ? h("button", { class: "btn sm", type: "button", onclick: () => showCommit(S.history.ring.find(c => c.sha7 === f.commit) || { sha7: f.commit, t: f.t }) }, "Open commit") : null,
      cstHas(f.file) ? h("button", { class: "btn sm", type: "button", onclick: () => { go("constellation"); setTimeout(() => cst.focus(f.file), 50); } }, "Show in constellation") : null),
  ]);
}
function showFile(file) {
  const now = S.scan ? S.scan.findings.filter(f => f.file === file) : [];
  const past = S.history ? S.history.findings.filter(f => f.file === file) : [];
  openDrawer("File", file, [
    kv([["Findings now", now.length], ["Findings in history", S.history ? past.length : "run History"], ["Worst now", now.length ? sevTag(worst(now)) : "none"], ["Type", (file.match(/\.[^./]+$/) || ["(none)"])[0]]]),
    sec("Current tree", now.length ? findingList(now, "scan") : h("div", { class: "note" }, S.scan ? "No findings in this file now." : "Run a scan.")),
    sec("History", past.length ? findingList(past, "history") : h("div", { class: "note" }, S.history ? "No finding in this file in any commit." : "Run History to see past commits.")),
  ]);
  cst.select({ kind: "file", file });
}
function showCommit(c) {
  const fs = S.history ? S.history.findings.filter(f => f.commit === c.sha7) : [];
  openDrawer(c.merge ? "Merge commit" : "Commit", c.sha7, [
    kv([["Date", day(c.t)], ["Subject", c.subject || "—"], ["Merge", c.merge ? "yes — Sentry reads the hand-edited resolution (gitleaks does not read merges)" : "no"], ["Findings introduced", fs.length]]),
    sec("Findings", fs.length ? findingList(fs, "history") : h("div", { class: "note" }, "This commit added no secret.")),
  ]);
  cst.select({ kind: "commit", commit: c });
}
const worst = list => list.reduce((m, f) => (SEVS.indexOf(f.severity) < SEVS.indexOf(m) ? f.severity : m), "low");
function findingList(list, from) {
  return h("div", { class: "dlist" }, list.slice(0, 200).map(f => h("button", { type: "button", onclick: () => showFinding(f, from) },
    h("i", { class: "dot", style: `background:${SEV_HEX[f.severity]}` }), h("span", { class: "grow" }, `${f.type}${f.line ? ` · line ${f.line}` : ""}${from === "history" ? ` · ${f.commit}` : ""}`), engTag(f.engine))));
}

// ---------- folder picker ----------
async function showPicker(p) {
  let d;
  try { d = await api("/api/dirs?path=" + encodeURIComponent(p || S.target || "")); } catch (e) { d = await api("/api/dirs"); toast(e.message, true); }
  const parts = d.path.slice(d.home.length).split("/").filter(Boolean);
  const crumbs = h("div", { class: "crumbs" }, h("button", { type: "button", onclick: () => showPicker(d.home) }, "~"),
    parts.map((x, i) => [h("span", {}, "/"), h("button", { type: "button", onclick: () => showPicker(d.home + "/" + parts.slice(0, i + 1).join("/")) }, x)]));
  const recents = JSON.parse(localStorage.getItem("cc.recents") || "[]").filter(r => r !== d.path);
  openDrawer("Choose folder", "What should Sentry watch?", h("div", { class: "picker" },
    h("p", { class: "hint" }, "Folders inside your home folder only. Sentry reads; it never writes to the folder."),
    crumbs,
    h("div", { class: "dirs" }, d.parent ? h("button", { type: "button", onclick: () => showPicker(d.parent) }, h("span", {}, "↰ up"), h("span", {})) : null,
      d.dirs.length ? d.dirs.map(x => h("button", { type: "button", onclick: () => showPicker(d.path + "/" + x.name) }, h("span", {}, x.name), x.repo ? h("span", { class: "pill" }, "git") : h("span", {}))) : h("div", { class: "hint", style: "padding:8px" }, "No sub-folders.")),
    h("div", { class: "use" },
      h("button", { class: "btn primary", type: "button", onclick: () => { setTarget(d.path); closeDrawer(); runAll(); } }, h("span", {}, `Watch ${d.path === d.home ? "~" : d.path.split("/").pop()}`)),
      h("button", { class: "btn sm", type: "button", onclick: async () => { try { const r = await api("/api/demo-repo", {}); setTarget(r.path); closeDrawer(); toast("Built a demo repo with known, fake leaks in its history."); runAll(); } catch (e) { toast(e.message, true); } } }, "Build demo history repo")),
    d.repo ? h("p", { class: "hint" }, "This folder is a git repository, so History and CI/CD can read it.") : h("p", { class: "hint" }, "Not a git repository: Scan works; History needs git."),
    recents.length ? sec("Recent", h("div", { class: "dlist" }, recents.slice(0, 6).map(r => h("button", { type: "button", onclick: () => { setTarget(r); closeDrawer(); runAll(); } }, h("span", { class: "grow mono" }, r))))) : null,
  ));
}
function setTarget(p) {
  if (p !== S.target) { S.scan = S.history = S.ci = null; S.errors = {}; if ($("cstSearch")) $("cstSearch").value = ""; }
  S.target = p; localStorage.setItem("cc.target", p);
  const rec = [p, ...JSON.parse(localStorage.getItem("cc.recents") || "[]").filter(r => r !== p)].slice(0, 8);
  localStorage.setItem("cc.recents", JSON.stringify(rec));
  $("targetName").textContent = p.split("/").pop() || "~"; $("targetPath").textContent = "\u200E" + p.replace(S.info ? S.info.home : "", "~") + "\u200E";
  stamp(); renderAll();
}
$("targetBtn").onclick = () => showPicker(S.target);

// ---------- runs ----------
const RUNS = { scan: { path: "/api/cc/scan", btn: "runScan", t: "tScan" }, history: { path: "/api/cc/history", btn: "runHistory", t: "tHistory" }, ci: { path: "/api/cc/ci", btn: "runCi", t: "tCi" } };
async function runOne(kind) {
  if (!S.target || S.running[kind]) return;
  const R = RUNS[kind], btn = $(R.btn), t0 = Date.now(), target = S.target;
  S.running[kind] = true; btn.disabled = true; btn.classList.add("running");
  const tick = setInterval(() => { $(R.t).textContent = `running ${((Date.now() - t0) / 1000).toFixed(0)}s`; }, 250);
  renderPosture();
  try { const r = await api(R.path, { target }); if (S.target !== target) return; S[kind] = r; delete S.errors[kind]; }
  catch (e) { if (S.target !== target) return; S.errors[kind] = e.message; toast(`${kind === "ci" ? "CI/CD" : kind[0].toUpperCase() + kind.slice(1)}: ${e.message}`, true); }
  finally { clearInterval(tick); S.running[kind] = false; btn.disabled = false; btn.classList.remove("running"); stamp(); renderAll(); }
}
function stamp() {
  for (const [k, R] of Object.entries(RUNS)) $(R.t).textContent = S.errors[k] ? "failed" : S[k] ? `${ago(S[k].ranAt)} · ${S[k].ms != null ? (S[k].ms / 1000).toFixed(1) + "s" : "ok"}` : "not run";
}
setInterval(stamp, 15000);
function runAll() { runOne("scan"); runOne("ci"); if (S.target && S.info && S.info.repoHint !== false) runOne("history"); }
$("runAll").onclick = runAll;
for (const k of Object.keys(RUNS)) $(RUNS[k].btn).onclick = () => runOne(k);

// ---------- posture strip ----------
function kpi({ k, v, sub, d, cls, go: g, onClick }) {
  return h("div", { class: `kpi ${cls || ""}`, "data-go": g || null, onclick: onClick || (g ? () => go(g) : null), title: d || "" }, h("div", { class: "k" }, k), h("div", { class: "v" }, v, sub ? h("small", {}, sub) : null), h("div", { class: "d" }, d || ""));
}
function renderPosture() {
  const el = $("posture"); el.innerHTML = "";
  const sc = S.scan, hi = S.history, ci = S.ci, pa = S.parity;
  const run = k => (S.running[k] ? "running…" : S.errors[k] ? "failed — " + S.errors[k] : "not run");
  const crit = sc ? sc.totals.bySeverity.critical : null;
  el.append(
    kpi({ k: "Secrets now", v: sc ? n(sc.totals.secrets) : "—", cls: !sc ? "none" : sc.totals.secrets ? "crit" : "good", d: sc ? `${n(sc.totals.findings)} findings in all` : run("scan"), go: "findings" }),
    kpi({ k: "Critical", v: sc ? n(crit) : "—", cls: !sc ? "none" : crit ? "crit" : "good", d: sc ? `H ${sc.totals.bySeverity.high} · M ${sc.totals.bySeverity.medium} · L ${sc.totals.bySeverity.low}` : run("scan"), go: "findings", onClick: () => { F.sev = new Set(["critical"]); go("findings"); } }),
    kpi({ k: "Files read", v: sc ? n(sc.stats.filesScanned) : "—", cls: sc ? "" : "none", d: sc ? `${kb(sc.stats.bytesScanned)} · ${n(sc.stats.directoriesVisited)} folders` : run("scan"), go: "constellation" }),
    kpi({ k: "Leak rules", v: sc && sc.stats.leakRules ? n(sc.stats.leakRules.rules) : S.rules ? n(S.rules.leak.length) : "—", d: sc && sc.stats.leakRules ? `${sc.stats.leakRules.upstream} · ${n(sc.stats.leakRules.filesRead)} files read` : "gitleaks rule port", go: "rules" }),
    kpi({ k: "History", v: hi ? n(hi.totals.findings) : "—", sub: hi ? "past" : "", cls: !hi ? "none" : hi.totals.findings ? "warn" : "good", d: hi ? `in ${n(hi.meta.commitsTotal)} commits · ${n(hi.meta.refs)} refs` : run("history"), go: "history" }),
    ci && !ci.workflows.length ? kpi({ k: "CI gate", v: "none", cls: "none", d: "no workflows in .github", go: "ci" }) :
    kpi({ k: "CI gate", v: ci ? `${ci.workflows.filter(w => w.sentryGate).length}/${ci.workflows.length}` : "—", sub: ci ? "gated" : "", cls: !ci ? "none" : ci.workflows.some(w => w.sentryGate) ? "good" : "warn", d: ci ? "workflows run Sentry" : run("ci"), go: "ci" }),
    kpi(lastRunKpi()),
    kpi({ k: "Parity", v: pa && pa.available ? n(pa.totals.different) : "—", sub: pa && pa.available ? "different" : "", cls: pa && pa.available ? (pa.totals.different ? "crit" : "good") : "none", d: pa && pa.available ? `of ${n(pa.totals.fragments)} compared` : "parity file not found", go: "parity" }),
  );
}
function lastRunKpi() {
  const ci = S.ci;
  if (!ci) return { k: "Last CI run", v: "—", cls: "none", d: S.running.ci ? "running…" : "not run", go: "ci" };
  if (!ci.runs.available) return { k: "Last CI run", v: "n/a", cls: "none", d: ci.runs.reason, go: "ci" };
  const r = ci.runs.list[0]; if (!r) return { k: "Last CI run", v: "none", cls: "none", d: "no runs", go: "ci" };
  const ok = r.conclusion === "success";
  return { k: "Last CI run", v: r.status !== "completed" ? r.status : r.conclusion, cls: r.status !== "completed" ? "" : ok ? "good" : "crit", d: `${r.workflow} · ${ago(r.createdAt)}`, go: "ci" };
}

// ---------- constellation ----------
const cst = createConstellation({
  onPick(p) { if (p.kind === "commit") showCommit(p.commit); else showFile(p.file); },
});
const cstHas = file => Boolean(S.scan && S.scan.inventory.files.includes(file));
function feedConstellation() {
  const files = S.scan ? S.scan.inventory.files : [];
  const byFile = new Map();
  if (S.scan) for (const f of S.scan.findings) { if (!f.file) continue; const m = byFile.get(f.file) || { n: 0, sev: "low" }; m.n++; if (SEVS.indexOf(f.severity) < SEVS.indexOf(m.sev)) m.sev = f.severity; byFile.set(f.file, m); }
  const commits = S.history ? S.history.ring : [];
  const links = S.history ? S.history.findings.map(f => ({ sha7: f.commit, file: f.file, sev: f.severity })) : [];
  cst.setData({ files, findingsByFile: byFile, commits, links });
  const c = cst.counts || { files: 0, lit: 0, commits: 0 };
  $("lcFiles").textContent = n(c.files); $("lcLit").textContent = n(c.lit); $("lcCommits").textContent = S.history ? `${n(c.commits)}${S.history.ringSampled ? " shown" : ""}` : "run History";
  for (const host of [$("cstHostSmall"), $("cstHostFull")]) {
    let m = host.querySelector(".cst-empty");
    const msg = !S.scan ? (S.running.scan ? "Scanning…" : "Run a scan to place every file on the globe.") : "";
    if (msg) { if (!m) host.append(m = h("div", { class: "cst-empty" })); m.textContent = msg; } else if (m) m.remove();
  }
  const leg = [h("span", {}, h("i", { style: "background:#56657a" }), "file"), ...SEVS.map(s => h("span", {}, h("i", { style: `background:${SEV_HEX[s]}` }), s)), h("span", {}, h("i", { style: "background:#8fb4d9" }), "merge commit"), h("span", {}, h("i", { style: "background:#3b4656" }), "commit")];
  for (const id of ["legendSmall", "legendFull"]) { $(id).innerHTML = ""; $(id).append(...leg.map(x => x.cloneNode(true))); }
  renderCstList();
}
function renderCstList() {
  const el = $("cstList"); el.innerHTML = "";
  if (!S.scan) { el.append(h("div", { class: "hint", style: "padding:6px" }, "Run a scan.")); return; }
  const q = $("cstSearch").value.trim().toLowerCase();
  const byFile = new Map();
  for (const f of S.scan.findings) { if (!f.file) continue; const m = byFile.get(f.file) || { n: 0, sev: "low" }; m.n++; if (SEVS.indexOf(f.severity) < SEVS.indexOf(m.sev)) m.sev = f.severity; byFile.set(f.file, m); }
  let rows = [...byFile.entries()].sort((a, b) => SEVS.indexOf(a[1].sev) - SEVS.indexOf(b[1].sev) || b[1].n - a[1].n);
  if (q) rows = S.scan.inventory.files.filter(f => f.toLowerCase().includes(q)).slice(0, 200).map(f => [f, byFile.get(f) || null]);
  if (!rows.length) { el.append(h("div", { class: "hint", style: "padding:6px" }, q ? "No file matches." : "No file has findings now.")); return; }
  for (const [file, m] of rows.slice(0, 300)) el.append(h("button", { type: "button", onclick: () => { cst.focus(file); showFile(file); } },
    h("i", { class: "dot", style: `background:${m ? SEV_HEX[m.sev] : "#56657a"}` }), h("span", { class: "f", title: file }, "\u200E" + file + "\u200E"), m ? h("span", { class: "hint" }, n(m.n)) : null));
}
$("cstSearch").oninput = renderCstList;
for (const cb of document.querySelectorAll("#layerToggles input")) cb.onchange = () => cst.setLayers({ [cb.dataset.layer]: cb.checked });
$("resetView").onclick = () => cst.resetView(); $("zoomIn").onclick = () => cst.zoom(0.85); $("zoomOut").onclick = () => cst.zoom(1.18);

// ---------- overview ----------
function renderOverview() {
  const sc = S.scan, hi = S.history, ci = S.ci;
  // severity donut
  const sevEl = $("ovSeverity");
  if (!sc) sevEl.replaceChildren(empty(S.running.scan ? "Scanning…" : "No scan yet.", S.running.scan ? null : "scan"));
  else donut(sevEl, SEVS.map(s => ({ label: s, n: sc.totals.bySeverity[s], color: SEV_HEX[s], onclick: () => { F.sev = new Set([s]); go("findings"); } })));
  // engines
  const engEl = $("ovEngines"); engEl.innerHTML = "";
  if (!sc) engEl.append(empty(S.running.scan ? "Scanning…" : "No scan yet."));
  else {
    const e = Object.fromEntries(sc.byEngine.map(x => [x.key, x.n])); const tot = (e.sentry || 0) + (e["gitleaks-rules"] || 0);
    engEl.append(
      h("div", { class: "split", title: `Sentry native ${e.sentry || 0}, gitleaks-rules ${e["gitleaks-rules"] || 0}` }, tot ? [h("i", { style: `width:${((e.sentry || 0) / tot) * 100}%;background:${ENG.sentry.hex}` }), h("i", { style: `width:${((e["gitleaks-rules"] || 0) / tot) * 100}%;background:${ENG["gitleaks-rules"].hex}` })] : null),
      h("div", { class: "dlegend" }, Object.entries(ENG).map(([k, v]) => h("div", { onclick: () => { F.engine = k; go("findings"); }, role: "button", tabindex: "0" }, h("i", { class: "dot", style: `background:${v.hex}` }), v.label, h("b", {}, n(e[k] || 0))))),
      h("p", { class: "hint" }, tot ? "Where both engines match the same line, the finding is reported once by Sentry and lists the rule under ‘also matched by’." : "No secret found by either engine in the current tree."),
      sc.stats.leakRules ? h("p", { class: "hint" }, `${sc.stats.leakRules.engine}: ${sc.stats.leakRules.rules} rules from ${sc.stats.leakRules.upstream}, ${n(sc.stats.leakRules.filesRead)} files read, ${n(sc.stats.leakRules.findingsAdded)} findings added.`) : null);
  }
  // timeline
  const tEl = $("ovTimeline");
  if (!hi) { tEl.replaceChildren(empty(S.running.history ? "Reading every commit on every ref…" : S.errors.history ? "History failed: " + S.errors.history : "History not run yet.", S.running.history ? null : "history")); $("ovTimeHint").textContent = "every ref, every commit"; }
  else { timeline(tEl, hi.timeline, { height: 150, onBucket: b => { go("history"); } }); $("ovTimeHint").textContent = `${n(hi.totals.findings)} findings in ${n(hi.totals.commitsWithFindings)} of ${n(hi.meta.commitsTotal)} commits · per ${hi.timeline.unit}`; }
  // CI
  const ciEl = $("ovCi"); ciEl.innerHTML = "";
  if (!ci) ciEl.append(empty(S.running.ci ? "Reading workflows…" : "Not run.", S.running.ci ? null : "ci"));
  else {
    const gated = ci.workflows.filter(w => w.sentryGate), audit = ci.workflows.reduce((a, w) => a + w.audit.length, 0) + ci.packages.reduce((a, p) => a + (p.findings || []).length, 0);
    const acts = ci.workflows.reduce((a, w) => a + w.actions, 0), pin = ci.workflows.reduce((a, w) => a + w.pinned, 0);
    ciEl.append(h("div", { class: "cov" },
      h("div", {}, h("span", {}, "Workflows running the Sentry gate"), h("b", { class: gated.length ? "ok" : "warnc" }, `${gated.length} of ${ci.workflows.length}`)),
      h("div", {}, h("span", {}, "Third-party actions pinned to a SHA"), h("b", { class: pin === acts ? "ok" : "warnc" }, `${pin} of ${acts}`)),
      h("div", {}, h("span", {}, "Workflow + package audit findings"), h("b", { class: audit ? "warnc" : "ok" }, n(audit))),
      h("div", {}, h("span", {}, "Sentry's own GitHub Action (action.yml)"), h("b", {}, ci.action ? "present" : "absent")),
      ci.runs.available && ci.runs.list[0] ? h("div", {}, h("span", {}, `Last run: ${ci.runs.list[0].workflow}`), h("b", { class: ci.runs.list[0].conclusion === "success" ? "ok" : "bad" }, ci.runs.list[0].conclusion || ci.runs.list[0].status)) : h("div", { class: "hint" }, ci.runs.reason ? `Runs: ${ci.runs.reason}` : "No runs listed."),
    ));
  }
  // rules / types
  const rEl = $("ovRules");
  if (!sc) rEl.replaceChildren(empty("No scan yet."));
  else if (!sc.byRule.length) rEl.replaceChildren(h("div", { class: "empty" }, "No secret rule fired in the current tree."), sc.byCategory.length ? h("p", { class: "hint" }, `Other findings: ${sc.byCategory.map(c => `${c.key} ${c.n}`).join(" · ")}`) : "");
  else bars(rEl, sc.byRule.slice(0, 7).map(r => ({ label: r.key, n: r.n, color: ENG[r.engine] ? ENG[r.engine].hex : null, onclick: () => { F.q = r.key; go("findings"); } })));
  const tyEl = $("ovTypes");
  if (!sc) tyEl.replaceChildren(empty("No scan yet."));
  else if (!sc.byExt.length) tyEl.replaceChildren(h("div", { class: "empty" }, "No findings."));
  else bars(tyEl, sc.byExt.slice(0, 7).map(r => ({ label: r.key, n: r.n, onclick: () => { F.q = r.key; go("findings"); } })));
  // coverage
  const cov = $("ovCoverage"); cov.innerHTML = "";
  if (!sc) cov.append(empty("No scan yet."));
  else {
    const sk = sc.stats.skipped || {}, stubs = sc.findings.filter(f => f.type === "APFS_DATALESS_CLOUD_STUB").length;
    cov.append(h("div", { class: "cov" },
      h("div", {}, h("span", {}, "Files read (text and path rules)"), h("b", {}, n(sc.stats.filesScanned))),
      stubs ? h("div", { class: "warnrow", title: "These files live only in iCloud; Sentry cannot read them until they are downloaded." }, h("span", {}, "iCloud stubs, not readable"), h("b", {}, n(stubs))) : null,
      h("div", {}, h("span", {}, "Binary (path rules only)"), h("b", {}, n(sk.binary))),
      h("div", {}, h("span", {}, "Git-ignored / dependency folders"), h("b", {}, `${n(sk.gitIgnored)} / ${n(sk.dependencyDirs)}`)),
      h("div", {}, h("span", {}, ".sentryignore'd paths"), h("b", {}, n(sk.sentryIgnore))),
      h("div", {}, h("span", {}, ".gitleaksignore"), h("b", {}, sc.stats.gitleaksIgnore ? `${n(sc.stats.gitleaksIgnore.entries)} entries · ${n(sc.stats.gitleaksIgnore.ignoredCount)} applied` : "none")),
      h("div", { class: "hint" }, `Ran in ${(sc.ms / 1000).toFixed(1)} s · content Merkle ${sc.stats.contentMerkleSha256 ? sc.stats.contentMerkleSha256.slice(0, 16) + "…" : "—"}`)));
  }
}

// ---------- findings view ----------
function renderFindings() {
  const sc = S.scan;
  const chips = $("sevChips"); chips.innerHTML = "";
  for (const s of SEVS) chips.append(h("button", { type: "button", class: "chip", "aria-pressed": String(F.sev.has(s)), onclick: () => { F.sev.has(s) ? F.sev.delete(s) : F.sev.add(s); renderFindings(); } },
    h("i", { class: "dot", style: `background:${SEV_HEX[s]}` }), s, h("b", {}, sc ? n(sc.totals.bySeverity[s]) : "—")));
  const cats = sc ? sc.byCategory.map(c => c.key) : [];
  const cs = $("fCat"); const cur = F.cat; cs.innerHTML = ""; cs.append(h("option", { value: "" }, "All categories"), ...cats.map(c => h("option", { value: c }, c))); cs.value = cur;
  $("fEngine").value = F.engine; if ($("fSearch").value !== F.q) $("fSearch").value = F.q;
  const tw = $("findingsTable");
  if (!sc) { tw.replaceChildren(empty(S.running.scan ? "Scanning…" : "No scan yet.", S.running.scan ? null : "scan")); $("fCount").textContent = ""; ["fRules", "fTypes", "fDirs"].forEach(i => $(i).replaceChildren()); return; }
  const q = F.q.toLowerCase();
  const rows = sc.findings.filter(f => (!F.sev.size || F.sev.has(f.severity)) && (!F.engine || f.engine === F.engine) && (!F.cat || f.cat === F.cat) && (!q || `${f.file} ${f.type} ${f.ext}`.toLowerCase().includes(q)));
  $("fCount").textContent = `${n(rows.length)} of ${n(sc.findings.length)}`;
  table(tw, [
    { h: "Severity", v: f => sevTag(f.severity) }, { h: "Rule", v: f => f.type }, { h: "Engine", v: f => engTag(f.engine) }, { h: "Category", v: f => f.cat },
    { h: "File", v: f => f.file, mono: true }, { h: "Line", v: f => f.line ?? "", num: true },
  ], rows, f => showFinding(f, "scan"), sc.findings.length ? "No finding matches these filters." : "No findings. The current tree is clean.");
  bars($("fRules"), sc.byRule.slice(0, 12).map(r => ({ label: r.key, n: r.n, color: ENG[r.engine] && ENG[r.engine].hex, onclick: () => { F.q = r.key; renderFindings(); } })));
  if (!sc.byRule.length) $("fRules").replaceChildren(h("div", { class: "empty" }, "No secret rule fired."));
  bars($("fTypes"), sc.byExt.slice(0, 12).map(r => ({ label: r.key, n: r.n, onclick: () => { F.q = r.key; renderFindings(); } })));
  bars($("fDirs"), sc.byDir.slice(0, 12).map(r => ({ label: r.key, n: r.n, onclick: () => { F.q = r.key === "(root)" ? "" : r.key + "/"; renderFindings(); } })));
}
$("fEngine").onchange = e => { F.engine = e.target.value; renderFindings(); };
$("fCat").onchange = e => { F.cat = e.target.value; renderFindings(); };
$("fSearch").oninput = e => { F.q = e.target.value; renderFindings(); };

function table(el, cols, rows, onRow, emptyText, limit = 1500) {
  el.innerHTML = "";
  if (!rows.length) { el.append(h("div", { class: "empty", style: "margin:12px;width:auto" }, emptyText || "Nothing to show.")); return; }
  const tb = h("tbody");
  for (const r of rows.slice(0, limit)) {
    const tr = h("tr", { tabindex: "0" }, cols.map(c => { const v = c.v(r); return h("td", { class: c.mono ? "mono" : c.num ? "num" : null }, v instanceof Node ? v : String(v)); }));
    tr.onclick = () => { el.querySelectorAll("tr.sel").forEach(x => x.classList.remove("sel")); tr.classList.add("sel"); onRow && onRow(r); };
    tr.onkeydown = e => { if (e.key === "Enter") tr.onclick(); };
    tb.append(tr);
  }
  el.append(h("table", {}, h("thead", {}, h("tr", {}, cols.map(c => h("th", { class: c.num ? "num" : null }, c.h)))), tb));
  if (rows.length > limit) el.append(h("div", { class: "hint", style: "padding:8px" }, `Showing the first ${limit} of ${n(rows.length)}. Narrow the filter to see the rest.`));
}

// ---------- rules view ----------
function renderRules() {
  const r = S.rules; if (!r) return;
  const hits = new Map(); if (S.scan) for (const f of S.scan.findings) hits.set(f.type, (hits.get(f.type) || 0) + 1);
  const hhits = new Map(); if (S.history) for (const f of S.history.findings) hhits.set(f.type, (hhits.get(f.type) || 0) + 1);
  const all = [...r.native, ...r.leak];
  const ch = $("ruleEngineChips"); ch.innerHTML = "";
  for (const [k, label, c] of [["", "All", all.length], ["sentry", "Sentry native", r.native.length], ["gitleaks-rules", "gitleaks-rules", r.leak.length]])
    ch.append(h("button", { type: "button", class: "chip", "aria-pressed": String(F.ruleEngine === k), onclick: () => { F.ruleEngine = k; renderRules(); } }, label, h("b", {}, n(c))));
  const q = F.rq.toLowerCase();
  const rows = all.filter(x => (!F.ruleEngine || x.engine === F.ruleEngine) && (!q || `${x.id} ${x.description || ""}`.toLowerCase().includes(q)))
    .sort((a, b) => (hits.get(b.id) || 0) - (hits.get(a.id) || 0) || (hhits.get(b.id) || 0) - (hhits.get(a.id) || 0));
  $("rCount").textContent = `${n(rows.length)} rules · gitleaks ${r.upstream.tag} @ ${r.upstream.commit.slice(0, 7)}`;
  table($("rulesTable"), [
    { h: "Rule", v: x => h("span", { style: "display:inline-block;min-width:110px;max-width:190px;overflow-wrap:anywhere" }, x.id), mono: true }, { h: "Engine", v: x => engTag(x.engine) }, { h: "Kind", v: x => h("span", { style: "white-space:nowrap" }, x.kind) },
    { h: "What it finds", v: x => h("span", { style: "display:inline-block;min-width:240px" }, x.description || "") }, { h: "Keywords", v: x => (x.keywords != null ? x.keywords : ""), num: true },
    { h: "Now", v: x => (S.scan ? hits.get(x.id) || 0 : "—"), num: true }, { h: "History", v: x => (S.history ? hhits.get(x.id) || 0 : "—"), num: true },
  ], rows, x => openDrawer("Rule", x.id, [kv([["Engine", engTag(x.engine)], ["Kind", x.kind], ["Entropy floor", x.entropy ?? "—"], ["Keywords", x.keywords ?? "—"], ["Hits now", S.scan ? hits.get(x.id) || 0 : "run Scan"], ["Hits in history", S.history ? hhits.get(x.id) || 0 : "run History"]]), x.description ? sec("Description", h("div", { class: "note" }, x.description)) : null,
    S.scan && hits.get(x.id) ? sec("Current findings", findingList(S.scan.findings.filter(f => f.type === x.id), "scan")) : null]), "No rule matches.");
  $("bRules").textContent = n(all.length);
}
$("rSearch").oninput = e => { F.rq = e.target.value; renderRules(); };

// ---------- history view ----------
function renderHistory() {
  const hi = S.history;
  const st = $("hStats"); st.innerHTML = "";
  const stat = (k, v, d) => h("div", { class: "stat" }, h("div", { class: "k" }, k), h("div", { class: "v" }, v), h("div", { class: "d" }, d || ""));
  if (!hi) {
    st.append(stat("Commits", "—"), stat("Refs", "—"), stat("Hunks read", "—"), stat("Findings", "—"), stat("Merge finds", "—"), stat("AST finds", "—"));
    $("hTimeline").replaceChildren(empty(S.running.history ? "Reading every commit on every ref…" : S.errors.history ? "History failed: " + S.errors.history : "History not run yet.", S.running.history ? null : "history"));
    for (const id of ["hVia", "hRules", "hFiles", "hTable", "hIgnore"]) $(id).replaceChildren();
    $("hTimeHint").textContent = ""; return;
  }
  const via = Object.fromEntries(hi.totals.byVia.map(x => [x.key, x.n]));
  st.append(stat("Commits", n(hi.meta.commitsTotal), `${n(hi.meta.commitsScanned)} with changes · ${day(hi.meta.first)} → ${day(hi.meta.last)}`), stat("Refs", n(hi.meta.refs), "branches, tags and remotes, all read"),
    stat("Hunks read", n(hi.meta.hunksScanned), `${n(hi.meta.jsFilesParsed)} JS/TS file versions parsed`), stat("Findings", n(hi.totals.findings), `in ${n(hi.totals.commitsWithFindings)} commits · ${(hi.ms / 1000).toFixed(1)} s`),
    stat("Merge finds", n(via["merge-resolution"] || 0), `${n(hi.meta.merges)} merges read (gitleaks skips them)`), stat("AST finds", n(via.ast || 0), "split or computed keys"));
  $("hTimeHint").textContent = `per ${hi.timeline.unit} · click a bar to filter the table to it`;
  timeline($("hTimeline"), hi.timeline, { height: 220, onBucket: b => { const next = nextBucket(hi.timeline, b); F.hq = ""; renderHistoryTable(f => f.t != null && f.t >= b.t && f.t < next); } });
  bars($("hVia"), ["diff", "merge-resolution", "ast"].map(k => ({ label: VIA[k], n: via[k] || 0, color: k === "diff" ? "#3d8ea1" : k === "ast" ? "#6aa7e8" : "#8fb4d9", onclick: () => { F.hq = ""; renderHistoryTable(f => f.via === k); } })));
  if (!hi.byRule.length) $("hRules").replaceChildren(h("div", { class: "empty" }, "No secret in any commit.")); else bars($("hRules"), hi.byRule.slice(0, 10).map(r => ({ label: r.key, n: r.n, onclick: () => { F.hq = r.key; $("hSearch").value = r.key; renderHistoryTable(); } })));
  if (!hi.byFile.length) $("hFiles").replaceChildren(h("div", { class: "empty" }, "—")); else bars($("hFiles"), hi.byFile.slice(0, 10).map(r => ({ label: r.key, n: r.n, onclick: () => showFile(r.key) })));
  renderHistoryTable();
  const ig = hi.meta.gitleaksIgnore, igEl = $("hIgnore"); igEl.innerHTML = "";
  if (!ig) igEl.append(h("div", { class: "hint" }, "No .gitleaksignore in this repository."));
  else {
    igEl.append(h("div", { class: "cov" }, h("div", {}, h("span", {}, "Entries"), h("b", {}, n(ig.entries))), h("div", {}, h("span", {}, "Findings silenced"), h("b", {}, n(ig.ignoredCount))), h("div", {}, h("span", {}, "Entries that matched nothing"), h("b", {}, n(ig.unused))), h("div", {}, h("span", {}, "Invalid lines"), h("b", {}, n(ig.invalid)))));
    if (ig.ignored.length) { const w = h("div", { class: "tablewrap", style: "margin-top:10px" }); table(w, [{ h: "Rule", v: x => x.type }, { h: "File", v: x => x.file, mono: true }, { h: "Line", v: x => x.line, num: true }, { h: "Commit", v: x => x.commit || "", mono: true }], ig.ignored, null); igEl.append(w); }
  }
}
function nextBucket(tl, b) { const i = tl.buckets.indexOf(b); return i >= 0 && tl.buckets[i + 1] ? tl.buckets[i + 1].t : Infinity; }
let histPred = null;
function renderHistoryTable(pred) {
  if (pred !== undefined) histPred = pred;
  const hi = S.history; if (!hi) return;
  const q = (F.hq || "").toLowerCase();
  const rows = hi.findings.filter(f => (!histPred || histPred(f)) && (!q || `${f.file} ${f.type} ${f.commit}`.toLowerCase().includes(q))).sort((a, b) => (b.t || 0) - (a.t || 0));
  const wrap = $("hTable");
  table(wrap, [
    { h: "When", v: f => day(f.t) }, { h: "Commit", v: f => f.commit, mono: true }, { h: "Severity", v: f => sevTag(f.severity) }, { h: "Rule", v: f => f.type },
    { h: "Engine", v: f => engTag(f.engine) }, { h: "How", v: f => (f.via === "diff" ? "diff" : f.via === "ast" ? "AST" : "merge") }, { h: "File", v: f => f.file, mono: true }, { h: "Line", v: f => f.line ?? "", num: true },
  ], rows, f => showFinding(f, "history"), hi.findings.length ? "No finding matches." : "No secret in any commit on any ref.");
  if (histPred) wrap.prepend(h("div", { class: "hint", style: "padding:6px 10px" }, `Filtered: ${n(rows.length)} of ${n(hi.findings.length)} · `, h("a", { href: "#history", onclick: e => { e.preventDefault(); renderHistoryTable(null); } }, "clear")));
}
$("hSearch").oninput = e => { F.hq = e.target.value; renderHistoryTable(); };

// ---------- CI view ----------
function renderCi() {
  const ci = S.ci, st = $("ciStats"); st.innerHTML = "";
  const stat = (k, v, d, cls) => h("div", { class: "stat" }, h("div", { class: "k" }, k), h("div", { class: `v ${cls || ""}` }, v), h("div", { class: "d" }, d || ""));
  if (!ci) {
    st.append(stat("Workflows", "—"), stat("Sentry gate", "—"), stat("Pinned actions", "—"), stat("Audit findings", "—"), stat("Runs listed", "—"), stat("Success rate", "—"));
    $("ciRuns").replaceChildren(empty(S.running.ci ? "Reading workflows…" : S.errors.ci ? "Failed: " + S.errors.ci : "Not run.", S.running.ci ? null : "ci"));
    for (const id of ["ciStrip", "ciWorkflows", "ciPkgs"]) $(id).replaceChildren(); return;
  }
  const acts = ci.workflows.reduce((a, w) => a + w.actions, 0), pin = ci.workflows.reduce((a, w) => a + w.pinned, 0);
  const auditN = ci.workflows.reduce((a, w) => a + w.audit.length, 0) + ci.packages.reduce((a, p) => a + (p.findings || []).length, 0);
  const runs = ci.runs.available ? ci.runs.list : [], done = runs.filter(r => r.status === "completed"), okN = done.filter(r => r.conclusion === "success").length;
  st.append(stat("Workflows", n(ci.workflows.length), ".github/workflows"), stat("Sentry gate", `${ci.workflows.filter(w => w.sentryGate).length}`, "workflows that run Sentry", ci.workflows.some(w => w.sentryGate) ? "ok" : "warnc"),
    stat("Pinned actions", `${pin}/${acts}`, "third-party, pinned to a commit SHA", pin === acts ? "ok" : "warnc"), stat("Audit findings", n(auditN), "workflow + package.json", auditN ? "warnc" : "ok"),
    stat("Runs listed", ci.runs.available ? n(runs.length) : "n/a", ci.runs.available ? "latest from GitHub (read-only)" : ci.runs.reason), stat("Success rate", done.length ? `${Math.round((okN / done.length) * 100)}%` : "—", done.length ? `${okN} of ${done.length} completed runs` : ""));
  // strip + runs table
  const strip = $("ciStrip"); strip.innerHTML = "";
  if (runs.length) {
    const s = h("div", { class: "strip", "aria-label": "Recent runs, oldest left" });
    for (const r of runs.slice().reverse()) {
      const c = r.status !== "completed" ? "var(--acc)" : r.conclusion === "success" ? "var(--ok)" : r.conclusion === "skipped" || r.conclusion === "cancelled" ? "var(--faint)" : "var(--crit)";
      s.append(h("i", { style: `background:${c};height:${r.conclusion === "success" ? 100 : 70}%`, title: `${r.workflow} · ${r.conclusion || r.status} · ${ago(r.createdAt)}`, onclick: () => showRun(r) }));
    }
    strip.append(s);
  }
  if (!ci.runs.available) $("ciRuns").replaceChildren(h("div", { class: "note" }, `Runs not shown: ${ci.runs.reason}. Install and sign in to gh to see them; the Command Center only lists runs and never writes.`));
  else table($("ciRuns"), [
    { h: "Workflow", v: r => r.workflow }, { h: "Result", v: r => h("span", { class: `pill ${r.status !== "completed" ? "run" : r.conclusion === "success" ? "ok" : r.conclusion === "skipped" || r.conclusion === "cancelled" ? "" : "bad"}` }, r.status !== "completed" ? r.status : r.conclusion) },
    { h: "Event", v: r => r.event }, { h: "Branch", v: r => r.branch, mono: true }, { h: "Title", v: r => r.title }, { h: "When", v: r => h("span", { style: "white-space:nowrap" }, ago(r.createdAt)) },
  ], runs, showRun, "No runs.");
  // workflow cards
  const wfs = $("ciWorkflows"); wfs.innerHTML = "";
  for (const w of ci.workflows) {
    const lastRun = runs.find(r => r.workflow === w.name);
    wfs.append(h("article", { class: "card wf" },
      h("header", {}, h("h2", {}, w.name, w.sentryGate ? h("span", { class: "pill ok" }, "Sentry gate") : null), lastRun ? h("span", { class: `pill ${lastRun.conclusion === "success" ? "ok" : lastRun.status !== "completed" ? "run" : "bad"}`, title: `last run ${ago(lastRun.createdAt)}` }, lastRun.conclusion || lastRun.status) : h("span", { class: "hint mono" }, w.file)),
      h("div", { class: "wfmeta" }, w.on.map(o => h("span", { class: "pill" }, o)), h("span", { class: "pill" }, w.permissions ? `permissions: ${typeof w.permissions === "string" ? w.permissions : Object.entries(w.permissions).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}` : "permissions: default"), h("span", { class: `pill ${w.pinned === w.actions ? "ok" : "warn"}` }, `${w.pinned}/${w.actions} pinned`)),
      w.jobs.map(j => [h("div", { class: "jobname" }, `${j.name || j.id}${j.runsOn ? " · " + j.runsOn : ""}`),
        h("div", { class: "steps" }, j.steps.map(s => h("div", { class: `step ${s.sentry ? "gate" : ""} ${s.pinned === false ? "unpinned" : ""}` }, h("span", { class: "sn" }, s.name || (s.uses ? "uses" : "run")), h("code", { title: s.uses || s.run || "" }, s.uses || s.run || ""))))]),
      w.audit.length ? h("div", { style: "margin-top:10px" }, findingList(w.audit, "scan")) : null,
    ));
  }
  const pk = $("ciPkgs"); pk.innerHTML = "";
  const pkgRows = ci.packages.flatMap(p => (p.findings || []).map(f => ({ ...f, pkg: p.file })));
  pk.append(h("p", { class: "hint" }, `${n(ci.packages.length)} package.json files audited for typosquats, install scripts and risky sources.`));
  if (pkgRows.length) { const w = h("div", { class: "tablewrap" }); table(w, [{ h: "Severity", v: f => sevTag(f.severity) }, { h: "Finding", v: f => f.type }, { h: "File", v: f => f.pkg, mono: true }, { h: "Line", v: f => f.line ?? "", num: true }, { h: "Detail", v: f => f.description || "" }], pkgRows, f => showFinding(f, "scan")); pk.append(w); }
  else pk.append(h("div", { class: "note" }, "No supply-chain finding in any package.json."));
}
function showRun(r) {
  openDrawer("CI run", r.workflow, [kv([["Result", r.status !== "completed" ? r.status : r.conclusion], ["Event", r.event], ["Branch", r.branch], ["Title", r.title], ["Started", r.createdAt], ["Updated", r.updatedAt], ["Run id", r.id]]),
    r.url ? h("p", {}, h("a", { href: r.url, target: "_blank", rel: "noopener noreferrer" }, "Open on GitHub ↗")) : null,
    h("div", { class: "note" }, "Listed with gh run list (read-only). The Command Center never re-runs, cancels or edits a workflow.")]);
}

// ---------- parity view ----------
function renderParity() {
  const p = S.parity; if (!p) return;
  const hero = $("parityHero"); hero.innerHTML = "";
  if (!p.available) {
    hero.append(h("div", { class: "hero" }, h("div", { class: "k" }, "Parity"), h("div", { class: "v" }, "n/a"), h("p", {}, "Parity corpus summary unavailable in this build.")));
    $("parityRows").replaceChildren(h("div", { class: "empty" }, "Parity corpus table not bundled."));
    if (p.upstream) $("parityPin").replaceWith(Object.assign(kv([["Upstream", `${p.upstream.project} ${p.upstream.tag}`], ["Commit", h("span", { class: "mono" }, p.upstream.commit)], ["Config SHA-256", h("span", { class: "mono" }, p.upstream.sha256)], ["Rules", n(p.upstream.rules)], ["Licence", `${p.upstream.license}`]]), { id: "parityPin" }));
    $("parityNotes").replaceChildren(h("p", {}, "All 222 pinned gitleaks rules are still active in this build."));
    return;
  }
  hero.append(
    h("div", { class: "hero" }, h("div", { class: "k" }, "Different from gitleaks"), h("div", { class: "v zero" }, n(p.totals.different)), h("p", {}, `${n(p.totals.identical)} of ${n(p.totals.fragments)} fragments identical across ${p.rows.length} corpora — same rule, lines, columns, secret and match (compared as SHA-256 digests).`)),
    ...p.rows.slice(0, 3).map(r => h("div", { class: "hero" }, h("div", { class: "k", title: r.corpus }, r.corpus.split(/[(:]/)[0].trim()), h("div", { class: "v" }, n(r.identical)), h("p", {}, `identical · ${n(r.different)} different`))));
  const rows = $("parityRows"); rows.innerHTML = "";
  rows.append(h("div", { class: "prow head" }, h("span", {}, "Corpus"), h("span", {}, "Identical share"), h("span", { class: "num" }, "Fragments"), h("span", { class: "num" }, "Identical"), h("span", { class: "num" }, "Different")));
  for (const r of p.rows) rows.append(h("div", { class: "prow" }, h("span", {}, r.corpus.replace(/`/g, "")), h("div", { class: "ptrack", title: `${((r.identical / r.fragments) * 100).toFixed(2)}%` }, h("i", { style: `width:${(r.identical / r.fragments) * 100}%` })), h("span", { class: "num" }, n(r.fragments)), h("span", { class: "num" }, n(r.identical)), h("span", { class: `num ${r.different ? "bad" : "ok"}` }, n(r.different))));
  $("paritySource").textContent = `${p.title} · from ${p.source}`;
  $("parityPin").replaceWith(Object.assign(kv([["Upstream", `${p.upstream.project} ${p.upstream.tag}`], ["Commit", h("span", { class: "mono" }, p.upstream.commit)], ["Config SHA-256", h("span", { class: "mono" }, p.upstream.sha256)], ["Rules", n(p.upstream.rules)], ["Licence", `${p.upstream.license} (text kept in the pack and NOTICE)`]]), { id: "parityPin" }));
  const notes = $("parityNotes"); notes.innerHTML = "";
  for (const t of p.notes) { const para = h("p"); t.split(/(`[^`]+`)/).forEach(seg => para.append(seg.startsWith("`") ? h("code", {}, seg.slice(1, -1)) : seg)); notes.append(para); }
}

// ---------- routing ----------
const TITLES = {
  overview: ["Overview", () => S.target ? `Everything Sentry sees in ${S.target.replace(S.info ? S.info.home : "", "~")}` : ""],
  constellation: ["Constellation", () => "Files on the globe, commits on the orbit, findings lit by severity"],
  findings: ["Findings", () => S.scan ? `${n(S.scan.findings.length)} in the current tree · file, line and rule only, never the value` : "Current tree"],
  rules: ["Rules", () => S.rules ? `${S.rules.native.length} Sentry native + ${S.rules.leak.length} gitleaks rules (${S.rules.upstream.tag})` : ""],
  history: ["History", () => "Every commit on every ref, merge resolutions included"],
  ci: ["CI/CD", () => "GitHub Actions, the Sentry gate and the supply-chain audits"],
  parity: ["Parity", () => "Sentry's leak-rule engine against gitleaks' own detector"],
  team: ["Sentry Team", () => "What a Team key unlocks"],
};
function go(v) { if (location.hash !== "#" + v) location.hash = v; else route(); }
function route() {
  const v = (location.hash || "#overview").slice(1), prev = S.view; S.view = TITLES[v] ? v : "overview";
  if (prev !== S.view) document.querySelector(".views").scrollTop = 0;
  for (const sct of document.querySelectorAll(".view")) sct.hidden = sct.dataset.view !== S.view;
  for (const a of document.querySelectorAll(".nav a[data-view]")) a.classList.toggle("active", a.dataset.view === S.view);
  const host = S.view === "constellation" ? $("cstHostFull") : $("cstHostSmall");
  if (cst.root.parentNode !== host) host.prepend(cst.root);
  cst.root.classList.toggle("cst-full", S.view === "constellation");
  renderView();
}
addEventListener("hashchange", route);
function measureChrome() { const t = document.querySelector('.top').offsetHeight + document.querySelector('.testbar').offsetHeight + $('posture').offsetHeight; document.documentElement.style.setProperty('--chrome', t + 'px'); }
new ResizeObserver(measureChrome).observe(document.querySelector('.main'));
function renderView() {
  const [t, sub] = TITLES[S.view]; $("viewTitle").textContent = t; $("viewSub").textContent = sub();
  ({ overview: renderOverview, findings: renderFindings, rules: renderRules, history: renderHistory, ci: renderCi, parity: renderParity, constellation: renderCstList, team: renderTeam })[S.view]();
}
function renderTeam() {
  $("teamItems").replaceChildren(...((S.info && S.info.team) || []).map(t =>
    h("article", { class: "card locked" }, h("header", {}, h("h2", {}, t.title), h("span", { class: "hint" }, "Team key")), h("p", { class: "prose" }, t.text))));
}
$("openTeam").onclick = () => api("/api/open-team", {}).then(() => toast("Opened in your browser.")).catch(e => toast(e.message, true));
function renderAll() {
  renderPosture(); feedConstellation(); renderView();
  const sc = S.scan, hi = S.history, ci = S.ci;
  $("bFindings").textContent = sc && sc.totals.findings ? n(sc.totals.findings) : "";
  $("bFindings").className = "badge" + (sc && !sc.totals.secrets ? " warn" : "");
  $("bHistory").textContent = hi && hi.totals.findings ? n(hi.totals.findings) : "";
  const auditN = ci ? ci.workflows.reduce((a, w) => a + w.audit.length, 0) + ci.packages.reduce((a, p) => a + (p.findings || []).length, 0) : 0;
  $("bCi").textContent = auditN ? n(auditN) : ""; $("bCi").className = "badge warn";
  $("bParity").textContent = S.parity && S.parity.available ? (S.parity.totals.different ? n(S.parity.totals.different) : "0 diff") : "";
  if (S.rules) $("bRules").textContent = n(S.rules.native.length + S.rules.leak.length);
}
$("collapseBtn").onclick = () => { $("app").classList.toggle("collapsed"); localStorage.setItem("cc.collapsed", $("app").classList.contains("collapsed") ? "1" : ""); };
if (localStorage.getItem("cc.collapsed")) $("app").classList.add("collapsed");
let rt; addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => { if (S.view === "overview" || S.view === "history") renderView(); }, 150); });

// ---------- boot ----------
(async () => {
  try {
    const [info, parity, rules] = await Promise.all([api("/api/info"), api("/api/parity"), api("/api/rules")]);
    S.info = { ...info, home: info.home || "" }; S.parity = parity; S.rules = rules;
    const home = (await api("/api/dirs")).home; S.info.home = home;
    const free = info.edition === "free";
    $("edition").hidden = !free; $("teamNav").hidden = !free;
    if (!free && location.hash === "#team") location.hash = "overview";
    $("footInfo").textContent = `v${info.versions["xoras-sentry"]} · 127.0.0.1`;
    route();
    setTarget(localStorage.getItem("cc.target") || info.defaultTarget);
    runOne("scan"); runOne("ci");
  } catch (e) { toast("Sentry could not load this page: " + e.message, true); route(); }
})();
