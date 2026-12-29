// Sentry Lab (test build) — the 3D pipeline graph. Same approach as Lampwise Globe3D.jsx:
// a plain THREE.WebGLRenderer, a rotatable world group, pointer-drag rotation, wheel zoom,
// a Raycaster for hover/click, and HTML labels projected from 3D positions.
import * as THREE from "/vendor/three.module.min.js";

const COLORS = {
  idle: new THREE.Color("hsl(222, 9%, 42%)"),
  ok: new THREE.Color("hsl(148, 45%, 60%)"),
  warn: new THREE.Color("hsl(42, 80%, 62%)"),
  bad: new THREE.Color("hsl(4, 75%, 66%)"),
  acc: new THREE.Color("hsl(205, 75%, 66%)"),
};

// Stage layout: a gentle arc through space; DART hangs off the receipt as its own stage.
const LAYOUT = {
  files: [-2.4, -0.25, 0.4],
  parse: [-1.2, 0.35, -0.2],
  rules: [0.0, -0.1, 0.45],
  findings: [1.2, 0.35, -0.25],
  receipt: [2.4, -0.2, 0.3],
  dart: [2.0, -1.25, -0.55],
};
const LABELS = { files: "Files", parse: "Parse (AST)", rules: "Rules", findings: "Findings", receipt: "Receipt", dart: "DART cage lattice" };
const EDGES = [["files", "parse"], ["parse", "rules"], ["rules", "findings"], ["findings", "receipt"], ["receipt", "dart"]];

export function createGraph(el, { onSelect } = {}) {
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }); }
  catch { el.textContent = "WebGL is not available, so the 3D view is off. The same stages are listed below."; return null; }
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  el.appendChild(renderer.domElement);
  renderer.domElement.style.display = "block";
  renderer.domElement.style.touchAction = "none";

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
  let dist = 6.2;
  camera.position.set(0, 0, dist);
  const world = new THREE.Group();
  world.rotation.set(0.18, -0.25, 0);
  scene.add(world);

  // faint floor grid for depth
  const grid = new THREE.GridHelper(8, 16, 0x2a3348, 0x1c2333);
  grid.position.y = -1.8;
  world.add(grid);

  const nodes = {};
  const sphere = new THREE.SphereGeometry(1, 32, 20);
  for (const [id, p] of Object.entries(LAYOUT)) {
    const mat = new THREE.MeshBasicMaterial({ color: COLORS.idle.clone() });
    const core = new THREE.Mesh(sphere, mat);
    const halo = new THREE.Mesh(sphere, new THREE.MeshBasicMaterial({ color: COLORS.idle.clone(), transparent: true, opacity: 0.16, depthWrite: false }));
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.45, 0.06, 8, 48), new THREE.MeshBasicMaterial({ color: COLORS.warn, transparent: true, opacity: 0 }));
    const g = new THREE.Group();
    g.position.set(...p);
    g.add(core, halo, ring);
    g.userData = { id, core, halo, ring, r: 0.13 };
    core.userData.id = id;
    world.add(g);
    const lbl = document.createElement("div");
    lbl.className = "lbl";
    el.appendChild(lbl);
    nodes[id] = { g, lbl, state: "idle", label: LABELS[id], count: null };
  }

  // edges as curved lines with travelling particles (the "flow")
  const flows = [];
  for (const [a, b] of EDGES) {
    const pa = nodes[a].g.position, pb = nodes[b].g.position;
    const mid = pa.clone().add(pb).multiplyScalar(0.5).add(new THREE.Vector3(0, 0.35, 0));
    const curve = new THREE.QuadraticBezierCurve3(pa.clone(), mid, pb.clone());
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(curve.getPoints(48)),
      new THREE.LineBasicMaterial({ color: 0x3a4762, transparent: true, opacity: 0.9 }));
    world.add(line);
    const dots = [];
    for (let i = 0; i < 4; i++) {
      const d = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 6), new THREE.MeshBasicMaterial({ color: COLORS.acc, transparent: true, opacity: 0 }));
      world.add(d);
      dots.push({ d, t: i / 4 });
    }
    flows.push({ a, b, curve, line, dots, live: false });
  }

  // sizing
  function resize() {
    const w = el.clientWidth || 600, h = el.clientHeight || 400;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = w + "px";
    renderer.domElement.style.height = h + "px";
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(el);
  resize();

  // interaction: drag to rotate, wheel to zoom, click to select
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let drag = null, moved = 0, hover = null, selected = null, idleSpin = !reduce;
  const pick = (ev) => {
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(Object.values(nodes).map(n => n.g.userData.core))[0];
    return hit ? hit.object.userData.id : null;
  };
  const cv = renderer.domElement;
  cv.addEventListener("pointerdown", ev => { drag = { x: ev.clientX, y: ev.clientY }; moved = 0; idleSpin = false; cv.setPointerCapture(ev.pointerId); });
  cv.addEventListener("pointermove", ev => {
    if (drag) {
      const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
      moved += Math.abs(dx) + Math.abs(dy);
      world.rotation.y += dx * 0.005;
      world.rotation.x = Math.max(-1.2, Math.min(1.2, world.rotation.x + dy * 0.004));
      drag = { x: ev.clientX, y: ev.clientY };
    } else {
      hover = pick(ev);
      cv.style.cursor = hover ? "pointer" : "grab";
    }
  });
  cv.addEventListener("pointerup", ev => {
    if (moved < 5) { const id = pick(ev); if (id) select(id); }
    drag = null;
  });
  // double-click resets the view
  cv.addEventListener("dblclick", () => { world.rotation.set(0.18, -0.25, 0); dist = 6.2; });
  // zoom with pinch (ctrlKey on trackpads) or ⌘/Ctrl + scroll; plain scroll keeps scrolling the page
  cv.addEventListener("wheel", ev => {
    if (!ev.ctrlKey && !ev.metaKey) return;
    ev.preventDefault();
    dist = Math.max(3.2, Math.min(11, dist * (ev.deltaY > 0 ? 1.08 : 0.93)));
  }, { passive: false });

  function select(id) {
    selected = id;
    if (onSelect) onSelect(id);
  }

  function setStage(id, { state = "ok", label, count, sub } = {}) {
    const n = nodes[id];
    if (!n) return;
    n.state = state;
    if (label) n.label = label;
    n.count = count;
    n.sub = sub;
    const c = COLORS[state] || COLORS.idle;
    n.g.userData.core.material.color.copy(c);
    n.g.userData.halo.material.color.copy(c);
    // size follows the stage's count (log scale), so a big repo reads as a big files node
    n.g.userData.r = count == null ? 0.13 : 0.12 + Math.min(0.12, Math.log10(1 + count) * 0.04);
    for (const f of flows) if (f.b === id && state !== "idle") f.live = true;
    for (const f of flows) if (f.b === id && state === "idle") f.live = false;
  }
  function reset() { for (const id of Object.keys(nodes)) setStage(id, { state: "idle", count: null, sub: "" }); }

  const v = new THREE.Vector3();
  let raf = 0, last = performance.now(), swayT = 0;
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (idleSpin) { swayT += dt; world.rotation.y = -0.25 + Math.sin(swayT * 0.35) * 0.45; }
    camera.position.z += (dist - camera.position.z) * 0.15;
    const w = el.clientWidth, h = el.clientHeight;
    for (const [id, n] of Object.entries(nodes)) {
      const ud = n.g.userData;
      const pulse = id === hover || id === selected ? 1.25 : 1;
      ud.core.scale.setScalar(ud.r * pulse);
      ud.halo.scale.setScalar(ud.r * 1.7 * pulse);
      ud.ring.scale.setScalar(ud.r);
      ud.ring.lookAt(camera.position);
      ud.ring.material.opacity = id === selected ? 0.9 : 0;
      n.g.getWorldPosition(v); v.project(camera);
      const vis = v.z < 1;
      n.lbl.style.display = vis ? "block" : "none";
      n.lbl.style.left = ((v.x + 1) / 2) * w + "px";
      n.lbl.style.top = ((1 - v.y) / 2) * h - ud.r * 90 + "px";
      n.lbl.style.color = "#" + ud.core.material.color.getHexString();
      n.lbl.innerHTML = "";
      n.lbl.append(n.label);
      if (n.count != null || n.sub) { const s = document.createElement("small"); s.textContent = n.sub || String(n.count); n.lbl.append(s); }
    }
    for (const f of flows) {
      f.line.material.color.set(f.live ? 0x4e7fb0 : 0x3a4762);
      for (const p of f.dots) {
        p.t = (p.t + dt * (reduce ? 0 : 0.35)) % 1;
        f.curve.getPoint(p.t, p.d.position);
        p.d.material.opacity = f.live ? 0.95 : 0;
      }
    }
    renderer.render(scene, camera);
    raf = requestAnimationFrame(frame);
  }
  raf = requestAnimationFrame(frame);

  return {
    setStage, reset, select,
    destroy() { cancelAnimationFrame(raf); ro.disconnect(); renderer.dispose(); el.innerHTML = ""; },
  };
}
