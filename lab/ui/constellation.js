// Sentry Command Center — the repo constellation (three.js, vendored, no other deps).
// Files sit on a sphere, grouped into bands by top-level folder (sorted by path).
// A file with current findings is lit by its worst severity and carries a spike whose length
// follows how many findings it has. Commits ride an outer orbit in time order (oldest to newest);
// a commit that introduced a secret is lit, and an arc joins it to the file when that file still exists.
import * as THREE from "/vendor/three.module.min.js";

export const SEV_HEX = { critical: "#ef6461", high: "#ee9a4d", medium: "#e3c55a", low: "#7f8da3" };
const DIM = new THREE.Color("#3b4656"), DIM_FILE = new THREE.Color("#56657a"), MERGE = new THREE.Color("#8fb4d9");
const SEV = Object.fromEntries(Object.entries(SEV_HEX).map(([k, v]) => [k, new THREE.Color(v)]));
const RANK = { critical: 4, high: 3, medium: 2, low: 1 };
const R = 2, ORBIT = 2.95, TILT = 0.38;

const VERT = `
attribute float size; attribute vec3 color; varying vec3 vColor; varying float vFade;
uniform float scale;
void main(){ vColor = color; vec4 mv = modelViewMatrix * vec4(position,1.0);
  vFade = clamp(1.25 - (-mv.z - 4.0) * 0.12, 0.35, 1.0);
  gl_PointSize = size * scale / -mv.z; gl_Position = projectionMatrix * mv; }`;
const FRAG = `
varying vec3 vColor; varying float vFade;
void main(){ vec2 c = gl_PointCoord - 0.5; float d = length(c); if (d > 0.5) discard;
  float a = smoothstep(0.5, 0.32, d); gl_FragColor = vec4(vColor * (0.85 + 0.3 * smoothstep(0.3,0.0,d)), a * vFade); }`;

function pointsObject(n) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  geo.setAttribute("size", new THREE.BufferAttribute(new Float32Array(n), 1));
  const mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, uniforms: { scale: { value: 300 } } });
  return new THREE.Points(geo, mat);
}

export function createConstellation({ onPick, onHover } = {}) {
  const root = document.createElement("div");
  root.className = "cst";
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }); }
  catch { root.innerHTML = '<p class="cst-off">WebGL is not available here, so the 3D view is off. Every number on this page is also in the tables.</p>'; return { root, setData() {}, setLayers() {}, focus() {}, resetView() {}, zoom() {}, select() {}, counts: { files: 0, lit: 0, commits: 0 } }; }
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.domElement.style.touchAction = "none";
  root.appendChild(renderer.domElement);
  const tip = document.createElement("div"); tip.className = "cst-tip"; tip.hidden = true; root.appendChild(tip);
  const labels = document.createElement("div"); labels.className = "cst-labels"; root.appendChild(labels);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
  let dist = 6.6, targetDist = 6.6;
  const world = new THREE.Group(); world.rotation.set(0.32, -0.6, 0); scene.add(world);

  // globe wireframe: a few latitude and longitude rings, very faint
  const wire = new THREE.Group();
  const ringMat = new THREE.LineBasicMaterial({ color: 0x2b3442, transparent: true, opacity: 0.55 });
  for (let i = 1; i < 6; i++) {
    const lat = -Math.PI / 2 + (i * Math.PI) / 6, r = R * Math.cos(lat), y = R * Math.sin(lat);
    const pts = []; for (let k = 0; k <= 96; k++) { const a = (k / 96) * Math.PI * 2; pts.push(new THREE.Vector3(r * Math.cos(a), y, r * Math.sin(a))); }
    wire.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), ringMat));
  }
  for (let i = 0; i < 6; i++) {
    const lon = (i * Math.PI) / 6, pts = [];
    for (let k = 0; k <= 96; k++) { const a = (k / 96) * Math.PI * 2; pts.push(new THREE.Vector3(R * Math.cos(a) * Math.cos(lon), R * Math.sin(a), R * Math.cos(a) * Math.sin(lon))); }
    wire.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), ringMat));
  }
  world.add(wire);
  // a dark core so the far side reads as behind
  world.add(new THREE.Mesh(new THREE.SphereGeometry(R * 0.985, 48, 32), new THREE.MeshBasicMaterial({ color: 0x0c1016, transparent: true, opacity: 0.72, depthWrite: false })));

  const orbitGroup = new THREE.Group(); orbitGroup.rotation.set(TILT, 0, 0.12); world.add(orbitGroup);
  const orbitPts = []; for (let k = 0; k <= 200; k++) { const a = (k / 200) * Math.PI * 2; orbitPts.push(new THREE.Vector3(ORBIT * Math.cos(a), 0, ORBIT * Math.sin(a))); }
  const orbitLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints(orbitPts), new THREE.LineBasicMaterial({ color: 0x2f3a4a, transparent: true, opacity: 0.8 }));
  orbitGroup.add(orbitLine);

  let filesObj = null, spikesObj = null, capsObj = null, beadsObj = null, linksObj = null;
  let fileList = [], fileIndex = new Map(), litFiles = [], beadList = [], groupLabels = [];
  let layers = { files: true, findings: true, commits: true, links: true };
  let selected = null, scaleNow = 8;

  function clear() {
    for (const o of [filesObj, spikesObj, capsObj, beadsObj, linksObj]) if (o) { o.parent && o.parent.remove(o); o.geometry.dispose(); o.material.dispose(); }
    filesObj = spikesObj = capsObj = beadsObj = linksObj = null;
  }

  // data: { files: [path], findingsByFile: Map(path -> {n, sev}), commits: [{sha7, t, merge, findings, sev}], links: [{sha7, file, sev}] }
  function setData({ files = [], findingsByFile = new Map(), commits = [], links = [] } = {}) {
    clear();
    fileList = files.slice(); fileIndex = new Map(fileList.map((f, i) => [f, i]));
    const n = fileList.length;
    const pos = new Array(n);
    // Fibonacci sphere, files in path order → folders form bands
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < n; i++) {
      const y = 1 - ((i + 0.5) / Math.max(1, n)) * 2, rr = Math.sqrt(1 - y * y), th = golden * i;
      pos[i] = new THREE.Vector3(Math.cos(th) * rr * R, y * R, Math.sin(th) * rr * R);
    }
    filesObj = pointsObject(n);
    const fp = filesObj.geometry.attributes.position.array, fc = filesObj.geometry.attributes.color.array, fs = filesObj.geometry.attributes.size.array;
    litFiles = [];
    for (let i = 0; i < n; i++) {
      pos[i].toArray(fp, i * 3);
      const hit = findingsByFile.get(fileList[i]);
      const c = hit ? SEV[hit.sev] : DIM_FILE; c.toArray(fc, i * 3);
      fs[i] = hit ? 0 : n > 2500 ? 6 : 9;
      if (hit) litFiles.push({ i, file: fileList[i], ...hit });
    }
    filesObj.userData.kind = "file"; world.add(filesObj);

    // spikes + caps for lit files
    if (litFiles.length) {
      const seg = new Float32Array(litFiles.length * 6), segC = new Float32Array(litFiles.length * 6);
      capsObj = pointsObject(litFiles.length);
      const cp = capsObj.geometry.attributes.position.array, cc = capsObj.geometry.attributes.color.array, cs = capsObj.geometry.attributes.size.array;
      litFiles.forEach((lf, k) => {
        const p = pos[lf.i], len = 1.04 + 0.07 * Math.log2(1 + lf.n), tip = p.clone().multiplyScalar(len);
        p.toArray(seg, k * 6); tip.toArray(seg, k * 6 + 3);
        const c = SEV[lf.sev]; c.toArray(segC, k * 6); c.toArray(segC, k * 6 + 3);
        tip.toArray(cp, k * 3); c.toArray(cc, k * 3); cs[k] = 13 + RANK[lf.sev] * 3;
        lf.tip = tip;
      });
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(seg, 3)); g.setAttribute("color", new THREE.BufferAttribute(segC, 3));
      spikesObj = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85 }));
      world.add(spikesObj);
      capsObj.userData.kind = "lit"; world.add(capsObj);
    }

    // commit beads around the orbit, oldest → newest clockwise, leaving a gap that marks "now"
    beadList = commits.slice();
    const m = beadList.length;
    if (m) {
      beadsObj = pointsObject(m);
      const bp = beadsObj.geometry.attributes.position.array, bc = beadsObj.geometry.attributes.color.array, bs = beadsObj.geometry.attributes.size.array;
      const t0 = beadList[0].t, t1 = beadList[m - 1].t, span = Math.max(1, t1 - t0);
      beadList.forEach((c, k) => {
        const frac = m === 1 ? 0.5 : (c.t - t0) / span;
        const a = -Math.PI / 2 + frac * Math.PI * 2 * 0.94;
        c.pos = new THREE.Vector3(ORBIT * Math.cos(a), 0, ORBIT * Math.sin(a));
        c.pos.toArray(bp, k * 3);
        (c.findings ? SEV[c.sev] : c.merge ? MERGE : DIM).toArray(bc, k * 3);
        bs[k] = c.findings ? 15 + RANK[c.sev] * 2 : c.merge ? 10 : 5.5;
      });
      beadsObj.userData.kind = "commit"; orbitGroup.add(beadsObj);

      // arcs from commit bead to the file it touched (when the file still exists)
      const bySha = new Map(beadList.map(c => [c.sha7, c]));
      const arcs = links.filter(l => bySha.has(l.sha7) && fileIndex.has(l.file)).slice(0, 500);
      if (arcs.length) {
        const S = 24, verts = new Float32Array(arcs.length * S * 6), cols = new Float32Array(arcs.length * S * 6);
        orbitGroup.updateMatrix();
        const v = new THREE.Vector3(), w = new THREE.Vector3();
        arcs.forEach((l, k) => {
          const a = bySha.get(l.sha7).pos.clone().applyMatrix4(orbitGroup.matrix), b = pos[fileIndex.get(l.file)];
          const mid = a.clone().add(b).multiplyScalar(0.5); mid.setLength(Math.max(mid.length(), R) * 1.18);
          const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
          const col = SEV[l.sev] || SEV.low;
          for (let s = 0; s < S; s++) {
            curve.getPoint(s / S, v); curve.getPoint((s + 1) / S, w);
            v.toArray(verts, (k * S + s) * 6); w.toArray(verts, (k * S + s) * 6 + 3);
            const f = 0.25 + 0.75 * (s / S);
            col.clone().multiplyScalar(f).toArray(cols, (k * S + s) * 6); col.clone().multiplyScalar(f).toArray(cols, (k * S + s) * 6 + 3);
          }
        });
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(verts, 3)); g.setAttribute("color", new THREE.BufferAttribute(cols, 3));
        linksObj = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55 }));
        world.add(linksObj);
      }
    }

    // folder band labels: biggest top-level folders, at their band's middle file
    labels.innerHTML = ""; groupLabels = [];
    const groups = new Map();
    fileList.forEach((f, i) => { const g = f.includes("/") ? f.split("/")[0] : "(root files)"; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(i); });
    [...groups.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 9).forEach(([g, idx]) => {
      const el = document.createElement("span"); el.className = "cst-band"; el.textContent = `${g} · ${idx.length}`;
      labels.appendChild(el);
      groupLabels.push({ el, p: pos[idx[Math.floor(idx.length / 2)]].clone().multiplyScalar(1.12) });
    });
    for (const o of [filesObj, capsObj, beadsObj]) if (o) o.material.uniforms.scale.value = scaleNow;
    orbitLine.visible = beadList.length > 0;
    applyLayers();
  }

  function applyLayers() {
    if (filesObj) filesObj.visible = layers.files;
    wire.visible = layers.files;
    for (const o of [spikesObj, capsObj]) if (o) o.visible = layers.findings;
    orbitGroup.visible = layers.commits;
    if (linksObj) linksObj.visible = layers.links && layers.commits;
    labels.style.display = layers.files ? "" : "none";
  }
  function setLayers(l) { layers = { ...layers, ...l }; applyLayers(); }

  // ---- sizing ----
  function resize() {
    const w = root.clientWidth || 600, h = root.clientHeight || 400;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = w + "px"; renderer.domElement.style.height = h + "px";
    camera.aspect = w / h; camera.updateProjectionMatrix();
    // point sizes are in "pixels at distance 8 for a 500 px tall view", scaled with the view
    const s = (h / 500) * 8 * renderer.getPixelRatio() * 0.55;
    for (const o of [filesObj, capsObj, beadsObj]) if (o) o.material.uniforms.scale.value = s;
    scaleNow = s;
  }
  new ResizeObserver(resize).observe(root);

  // ---- picking ----
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  function pick(ev) {
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    ray.params.Points.threshold = 0.07 * (dist / 8);
    const objs = [];
    if (capsObj && capsObj.visible) objs.push(capsObj);
    if (beadsObj && orbitGroup.visible) objs.push(beadsObj);
    if (filesObj && filesObj.visible) objs.push(filesObj);
    const hits = ray.intersectObjects(objs, false);
    // prefer lit things and commits with findings over plain files
    hits.sort((a, b) => score(b) - score(a) || a.distanceToRay - b.distanceToRay);
    const h = hits[0]; if (!h) return null;
    const k = h.object.userData.kind;
    if (k === "lit") return { kind: "file", file: litFiles[h.index].file, lit: litFiles[h.index] };
    if (k === "commit") return { kind: "commit", commit: beadList[h.index] };
    return { kind: "file", file: fileList[h.index] };
  }
  const score = h => (h.object.userData.kind === "lit" ? 3 : h.object.userData.kind === "commit" ? (beadList[h.index].findings ? 2.5 : 1) : 0) - h.distanceToRay * 4;

  const cv = renderer.domElement;
  let drag = null, moved = 0, spin = !reduce, hover = null;
  cv.addEventListener("pointerdown", ev => { drag = { x: ev.clientX, y: ev.clientY }; moved = 0; spin = false; cv.setPointerCapture(ev.pointerId); });
  cv.addEventListener("pointermove", ev => {
    if (drag) {
      const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y; moved += Math.abs(dx) + Math.abs(dy);
      world.rotation.y += dx * 0.005; world.rotation.x = Math.max(-1.3, Math.min(1.3, world.rotation.x + dy * 0.004));
      drag = { x: ev.clientX, y: ev.clientY }; tip.hidden = true; return;
    }
    hover = pick(ev);
    cv.style.cursor = hover ? "pointer" : "grab";
    if (hover) {
      tip.hidden = false;
      const r = root.getBoundingClientRect();
      tip.style.left = ev.clientX - r.left + 14 + "px"; tip.style.top = ev.clientY - r.top + 12 + "px";
      tip.textContent = hover.kind === "commit"
        ? `${hover.commit.sha7} · ${new Date(hover.commit.t).toISOString().slice(0, 10)}${hover.commit.merge ? " · merge" : ""}${hover.commit.findings ? ` · ${hover.commit.findings} finding(s)` : ""}`
        : `${hover.file}${hover.lit ? ` · ${hover.lit.n} finding(s), worst ${hover.lit.sev}` : ""}`;
      onHover && onHover(hover);
    } else tip.hidden = true;
  });
  cv.addEventListener("pointerleave", () => { tip.hidden = true; });
  cv.addEventListener("pointerup", ev => { if (drag && moved < 5) { const p = pick(ev); if (p) { selected = p; onPick && onPick(p); } } drag = null; });
  cv.addEventListener("dblclick", resetView);
  cv.addEventListener("wheel", ev => {
    if (!root.classList.contains("cst-full") && !ev.ctrlKey && !ev.metaKey) return; // in the small card, plain scroll keeps scrolling the page
    ev.preventDefault();
    targetDist = Math.max(4.2, Math.min(16, targetDist * (ev.deltaY > 0 ? 1.08 : 0.93)));
  }, { passive: false });

  function resetView() { world.rotation.set(0.32, -0.6, 0); targetDist = 6.6; }
  function zoom(f) { targetDist = Math.max(4.2, Math.min(16, targetDist * f)); }
  function focus(file) {
    const i = fileIndex.get(file); if (i == null || !filesObj) return false;
    const p = new THREE.Vector3().fromArray(filesObj.geometry.attributes.position.array, i * 3);
    // rotate so the point faces the camera
    world.rotation.set(Math.asin(Math.max(-1, Math.min(1, p.y / R))) * 0.9, -Math.atan2(p.x, p.z), 0);
    spin = false; selected = { kind: "file", file }; return true;
  }

  const ring = new THREE.Mesh(new THREE.RingGeometry(0.075, 0.095, 32), new THREE.MeshBasicMaterial({ color: 0xe8edf3, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthTest: false }));
  scene.add(ring);
  const v = new THREE.Vector3();
  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (spin && root.isConnected) world.rotation.y += dt * 0.06;
    dist += (targetDist - dist) * 0.14; camera.position.set(0, 0, dist); camera.lookAt(0, 0, 0);
    const w = root.clientWidth, h = root.clientHeight;
    world.updateMatrixWorld();
    for (const g of groupLabels) {
      v.copy(g.p).applyMatrix4(world.matrixWorld);
      const front = v.z > -0.2; v.project(camera);
      g.el.style.transform = `translate(${((v.x + 1) / 2) * w}px, ${((1 - v.y) / 2) * h}px) translate(-50%, -50%)`;
      g.el.style.opacity = front ? 1 : 0.18;
    }
    // selection marker
    let sp = null;
    if (selected && selected.kind === "file" && filesObj && fileIndex.has(selected.file)) {
      const lf = litFiles.find(x => x.file === selected.file);
      sp = lf ? lf.tip.clone() : new THREE.Vector3().fromArray(filesObj.geometry.attributes.position.array, fileIndex.get(selected.file) * 3);
      sp.applyMatrix4(world.matrixWorld);
    } else if (selected && selected.kind === "commit" && selected.commit.pos) {
      orbitGroup.updateMatrixWorld(); sp = selected.commit.pos.clone().applyMatrix4(orbitGroup.matrixWorld);
    }
    ring.visible = Boolean(sp);
    if (sp) { ring.position.copy(sp); ring.lookAt(camera.position); ring.scale.setScalar(dist / 6.6); }
    if (linksObj && !reduce) linksObj.material.opacity = 0.42 + 0.16 * Math.sin(now / 900);
    if (root.isConnected) renderer.render(scene, camera);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  return { root, setData, setLayers, focus, resetView, zoom, select(p) { selected = p; }, get counts() { return { files: fileList.length, lit: litFiles.length, commits: beadList.length }; } };
}
