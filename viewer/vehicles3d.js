// The player's bike (with its rider) and car in the 3D view, seen in third person. Both are built
// from simple parts facing -z with their origin on the ground between the wheels, and animated
// each frame: wheels turn with the distance travelled, front wheels steer, the rider pedals and
// the bike leans into turns, and the car body rolls in turns and pitches when braking or
// accelerating.
import * as THREE from "three";
import { NIGHT } from "./buildings3d.js";

const Y = new THREE.Vector3(0, 1, 0);
const v3 = (x, y, z) => new THREE.Vector3(x, y, z);

// A rod (cylinder) that can be stretched between two points each frame.
function rod(parent, r, color, sides = 6) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 1, sides), new THREE.MeshLambertMaterial({ color }));
  m.set = (a, b) => {
    const d = b.clone().sub(a), len = d.length() || 1e-3;
    m.position.copy(a).addScaledVector(d, 0.5);
    m.quaternion.setFromUnitVectors(Y, d.divideScalar(len));
    m.scale.set(1, len, 1);
  };
  parent.add(m);
  return m;
}
function box(parent, w, h, d, color, x, y, z) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshLambertMaterial({ color }));
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}
// Knee (or elbow) of a two-bone limb from hip to foot, bending toward `bend`.
function joint(a, b, l1, l2, bend) {
  const d = b.clone().sub(a), dist = Math.min(d.length(), l1 + l2 - 1e-3);
  const along = (dist * dist + l1 * l1 - l2 * l2) / (2 * dist);
  const h = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  const dir = d.normalize();
  const side = bend.clone().sub(dir.clone().multiplyScalar(bend.dot(dir))).normalize();
  return a.clone().addScaledVector(dir, along).addScaledVector(side, h);
}

// ---------- bike and rider ----------
function makeBike() {
  const g = new THREE.Group(), lean = new THREE.Group();
  g.add(lean);
  const R = 0.34, frameCol = ["#b5382b", "#2d6fa3", "#2f8a57", "#d9a21b", "#3b3f46"][Math.floor(Math.random() * 5)];
  const wheel = (z) => {
    const w = new THREE.Group();
    w.position.set(0, R, z);
    const tyre = new THREE.Mesh(new THREE.TorusGeometry(R, 0.028, 6, 24), new THREE.MeshLambertMaterial({ color: "#1b1c1e" }));
    tyre.rotation.y = Math.PI / 2;
    w.add(tyre);
    for (let k = 0; k < 3; k++) {          // spokes, so the turning shows
      const s = new THREE.Mesh(new THREE.BoxGeometry(0.01, R * 2, 0.01), new THREE.MeshLambertMaterial({ color: "#b9bcc0" }));
      s.rotation.x = (k / 3) * Math.PI;
      w.add(s);
    }
    lean.add(w);
    return w;
  };
  const rear = wheel(0.52), frontPivot = new THREE.Group();
  frontPivot.position.set(0, 0, -0.45);
  lean.add(frontPivot);
  const front = wheel(0);
  lean.remove(front);
  frontPivot.add(front);
  front.position.set(0, R, -0.07);
  // Frame.
  const BB = v3(0, 0.3, 0.05), seat = v3(0, 0.95, 0.18), head = v3(0, 0.95, -0.4), headLow = v3(0, 0.76, -0.43);
  rod(lean, 0.022, frameCol).set(BB, seat);
  rod(lean, 0.025, frameCol).set(BB, headLow);
  rod(lean, 0.02, frameCol).set(seat, head);
  rod(lean, 0.015, frameCol).set(BB, v3(0, R, 0.52));
  rod(lean, 0.015, frameCol).set(seat, v3(0, R, 0.52));
  box(lean, 0.13, 0.04, 0.24, "#1b1c1e", 0, 1.0, 0.2);                                  // saddle
  const fork = new THREE.Group();
  frontPivot.add(fork);
  rod(fork, 0.017, frameCol).set(v3(0, 0.78, 0.02), v3(0, R, -0.07));
  rod(fork, 0.02, "#2f3337").set(v3(0, 0.95, 0.05), v3(0, 1.06, 0.07));                 // stem
  rod(fork, 0.015, "#2f3337").set(v3(-0.28, 1.06, 0.1), v3(0.28, 1.06, 0.1));            // bar
  const lamp = box(fork, 0.07, 0.05, 0.05, "#f3efe2", 0, 0.98, -0.02);                  // lamp
  // Rider.
  const shirt = ["#d94f3d", "#3f78c4", "#f2b33d", "#4a9d6b", "#7b5aa6", "#e8e4da"][Math.floor(Math.random() * 6)];
  const skin = ["#e2b58f", "#c99a77", "#8d5e3c", "#5e3b26"][Math.floor(Math.random() * 4)];
  const torso = rod(lean, 0.13, shirt, 8), neck = rod(lean, 0.05, skin);
  const headM = new THREE.Mesh(new THREE.IcosahedronGeometry(0.12, 1), new THREE.MeshLambertMaterial({ color: skin }));
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.135, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshLambertMaterial({ color: "#f2f0ea" }));
  lean.add(headM, helmet);
  const limbs = {};
  for (const side of [-1, 1]) {
    limbs[side] = {
      thigh: rod(lean, 0.06, "#2c3440"), shin: rod(lean, 0.045, "#2c3440"),
      upper: rod(lean, 0.04, shirt), fore: rod(lean, 0.035, skin),
      crank: rod(lean, 0.012, "#7d8186"), pedal: box(lean, 0.09, 0.02, 0.05, "#2f3337", 0, 0, 0),
    };
  }
  // The rider (hidden when you ride in first person: you are the rider).
  g.lamps = [[lamp, "#fff6dc", 2.4]];
  g.rider = [torso, neck, headM, helmet, ...Object.values(limbs).flatMap((L) => [L.thigh, L.shin, L.upper, L.fore])];
  const hip = v3(0, 1.02, 0.2), shoulder = v3(0, 1.42, -0.12);
  torso.set(hip, shoulder);
  neck.set(shoulder, v3(0, 1.52, -0.17));
  headM.position.set(0, 1.62, -0.2);
  helmet.position.set(0, 1.64, -0.2);
  let crank = 0;
  g.animate = ({ dist, steer, lean: roll }) => {
    rear.rotation.x = -dist / R;
    front.rotation.x = -dist / R;
    frontPivot.rotation.y = steer * 0.8;
    lean.rotation.z = roll;
    crank = -dist / R * 0.55;                       // gearing: the pedals turn slower than the wheels
    for (const side of [-1, 1]) {
      const a = crank + (side > 0 ? 0 : Math.PI);
      const foot = v3(side * 0.13, BB.y + Math.sin(a) * 0.17, BB.z - Math.cos(a) * 0.17);
      const L = limbs[side], h = v3(side * 0.1, hip.y, hip.z);
      L.crank.set(v3(side * 0.07, BB.y, BB.z), foot);
      L.pedal.position.copy(foot);
      const knee = joint(h, foot, 0.46, 0.46, v3(0, 0.2, -1));
      L.thigh.set(h, knee);
      L.shin.set(knee, foot);
      const s = v3(side * 0.18, shoulder.y - 0.03, shoulder.z);
      // Hands on the grips, which swing round the head tube as the bar turns.
      const grip = v3(side * 0.25, 1.06, 0.1).applyAxisAngle(Y, steer * 0.8).add(v3(0, 0, -0.45));
      const elbow = joint(s, grip, 0.3, 0.3, v3(side, -0.3, 0.4));
      L.upper.set(s, elbow);
      L.fore.set(elbow, grip);
    }
  };
  return g;
}

// ---------- car ----------
function makeCar() {
  const g = new THREE.Group(), body = new THREE.Group();
  g.add(body);
  const paint = ["#7d1f22", "#1f4e7a", "#e9e6df", "#2d2f33", "#9aa1a6", "#2f6b45", "#c9a227"][Math.floor(Math.random() * 7)];
  const glass = "#2c3640", trim = "#1e1f22";
  box(body, 1.8, 0.5, 4.3, paint, 0, 0.62, 0);                 // lower body
  box(body, 1.78, 0.16, 1.1, paint, 0, 0.9, -1.55);            // bonnet top
  box(body, 1.78, 0.16, 0.7, paint, 0, 0.9, 1.75);             // boot
  // Cabin: glass all round, narrowing to the roof, set a little back.
  const cabinGeo = new THREE.BoxGeometry(1.7, 0.56, 2.4);
  const p = cabinGeo.attributes.position;
  for (let i = 0; i < p.count; i++) if (p.getY(i) > 0) { p.setX(i, p.getX(i) * 0.82); p.setZ(i, p.getZ(i) * 0.66 + 0.18); }
  cabinGeo.computeVertexNormals();
  const cabin = new THREE.Mesh(cabinGeo, new THREE.MeshLambertMaterial({ color: glass }));
  cabin.position.set(0, 1.15, 0.1);
  body.add(cabin);
  box(body, 1.42, 0.06, 1.62, paint, 0, 1.45, 0.22);           // roof
  box(body, 1.84, 0.22, 0.12, trim, 0, 0.45, -2.16);           // bumpers
  box(body, 1.84, 0.22, 0.12, trim, 0, 0.45, 2.16);
  const lamps = [];
  for (const x of [-0.65, 0.65]) {
    lamps.push([box(body, 0.34, 0.12, 0.05, "#f7f2dc", x, 0.75, -2.16), "#fff3d6", 2.2]);   // headlights
    lamps.push([box(body, 0.34, 0.1, 0.05, "#c4282c", x, 0.78, 2.16), "#ff2a1f", 1.4]);     // tail lights
  }
  g.lamps = lamps;
  const wheels = [];
  for (const [x, z] of [[-0.82, -1.35], [0.82, -1.35], [-0.82, 1.35], [0.82, 1.35]]) {
    const pivot = new THREE.Group();
    pivot.position.set(x, 0.34, z);
    const w = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.24, 12), new THREE.MeshLambertMaterial({ color: "#1b1c1e" }));
    w.rotation.z = Math.PI / 2;
    const spin = new THREE.Group();
    spin.add(w);
    const hub = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.14, 0.14), new THREE.MeshLambertMaterial({ color: "#a9adb1" }));
    spin.add(hub);
    pivot.add(spin);
    g.add(pivot);
    wheels.push({ pivot, spin, front: z < 0 });
  }
  g.animate = ({ dist, steer, roll, pitch }) => {
    for (const w of wheels) {
      w.spin.rotation.x = -dist / 0.34;
      if (w.front) w.pivot.rotation.y = steer;
    }
    body.rotation.set(pitch, 0, roll);
  };
  return g;
}

// ---------- someone walking (third person) ----------
// Legs and arms swing with the distance walked (one stride about 1.5 m), the body bobs a little.
function makePerson() {
  const g = new THREE.Group();
  const shirt = ["#3f78c4", "#d94f3d", "#4a9d6b", "#f2b33d", "#7b5aa6", "#2f3337"][Math.floor(Math.random() * 6)];
  const trousers = ["#2c3440", "#4b4d52", "#6b5a43", "#1f2a44"][Math.floor(Math.random() * 4)];
  const skin = ["#e2b58f", "#c99a77", "#8d5e3c", "#5e3b26"][Math.floor(Math.random() * 4)];
  const torso = rod(g, 0.16, shirt, 8), neck = rod(g, 0.05, skin);
  const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.12, 1), new THREE.MeshLambertMaterial({ color: skin }));
  const hair = new THREE.Mesh(new THREE.SphereGeometry(0.125, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshLambertMaterial({ color: "#2b211b" }));
  g.add(head, hair);
  const limbs = {};
  for (const side of [-1, 1]) {
    limbs[side] = { thigh: rod(g, 0.07, trousers), shin: rod(g, 0.055, trousers), foot: box(g, 0.09, 0.06, 0.22, "#1b1c1e", 0, 0, 0),
      upper: rod(g, 0.045, shirt), fore: rod(g, 0.04, skin) };
  }
  g.animate = ({ dist }) => {
    const phase = dist / 1.5 * Math.PI * 2, bob = Math.abs(Math.sin(phase)) * 0.03;
    const hipY = 0.95 + bob, shoulderY = 1.45 + bob;
    torso.set(v3(0, hipY, 0), v3(0, shoulderY, -0.02));
    neck.set(v3(0, shoulderY, -0.02), v3(0, shoulderY + 0.1, -0.03));
    head.position.set(0, shoulderY + 0.22, -0.03);
    hair.position.set(0, shoulderY + 0.25, -0.01);
    for (const side of [-1, 1]) {
      const L = limbs[side], swing = Math.sin(phase + (side > 0 ? 0 : Math.PI)) * 0.45;
      const hip = v3(side * 0.1, hipY, 0);
      const foot = v3(side * 0.11, 0.06 + Math.max(0, -Math.cos(phase + (side > 0 ? 0 : Math.PI))) * 0.08, -Math.sin(swing) * 0.85 * 0.6);
      const knee = joint(hip, foot, 0.46, 0.46, v3(0, 0, -1));
      L.thigh.set(hip, knee);
      L.shin.set(knee, foot);
      L.foot.position.set(foot.x, foot.y - 0.03, foot.z - 0.05);
      const sh = v3(side * 0.2, shoulderY - 0.04, -0.02);
      const hand = v3(side * 0.24, shoulderY - 0.62, Math.sin(-swing) * 0.3);
      const elbow = joint(sh, hand, 0.3, 0.3, v3(0, 0, 1));
      L.upper.set(sh, elbow);
      L.fore.set(elbow, hand);
    }
  };
  g.animate({ dist: 0 });
  return g;
}

export function makeVehicles(scene) {
  const bike = makeBike(), car = makeCar(), person = makePerson();
  bike.visible = car.visible = person.visible = false;
  scene.add(bike, car, person);
  let mode = null;
  // Headlights at night: one beam each for the car and the bike, always in the scene (switched by
  // their strength, so the lighting never changes shape and nothing has to be recompiled), and
  // the lamps themselves glowing.
  const beams = {
    drive: { light: new THREE.SpotLight("#fff1d6", 0, 55, 0.5, 0.55, 1.2), from: v3(0, 0.8, -2.3), to: v3(0, 0, -24), power: 70 },
    bike: { light: new THREE.SpotLight("#fff6e4", 0, 28, 0.42, 0.6, 1.2), from: v3(0, 1.0, -0.7), to: v3(0, 0, -14), power: 22 },
  };
  for (const b of Object.values(beams)) scene.add(b.light, b.light.target);
  const tmp = v3(0, 0, 0);
  return {
    // m: "walk", "bike", "drive" or null. first: seen in first person (the walker and the
    // bike's rider are hidden: you are them; the car stays, seen from the driver's seat).
    show(m, first = false) {
      mode = m;
      person.visible = m === "walk" && !first;
      bike.visible = m === "bike";
      car.visible = m === "drive";
      if (m !== "bike" && m !== "drive") for (const b of Object.values(beams)) b.light.intensity = 0;
      for (const part of bike.rider) part.visible = !first;
    },
    // Place the one in use: plan position (x east, y north), height, heading and animation state.
    update({ x, y, h, yaw, ...anim }) {
      const v = mode === "bike" ? bike : mode === "drive" ? car : mode === "walk" ? person : null;
      if (!v) return;
      v.position.set(x, h, -y);
      v.rotation.set(0, yaw, 0);
      v.animate(anim);
      const n = NIGHT.value;
      for (const [m, b] of Object.entries(beams)) {
        const on = m === mode && n > 0.05;
        b.light.intensity = on ? b.power * n : 0;
        if (!on) continue;
        v.updateMatrixWorld();
        b.light.position.copy(v.localToWorld(tmp.copy(b.from)));
        b.light.target.position.copy(v.localToWorld(tmp.copy(b.to)));
        b.light.target.updateMatrixWorld();
      }
      for (const [lamp, color, k] of v.lamps || []) lamp.material.emissive.set(color).multiplyScalar(n * k);
    },
    dispose() {
      for (const b of Object.values(beams)) { scene.remove(b.light, b.light.target); b.light.dispose(); }
      for (const v of [bike, car, person]) {
        scene.remove(v);
        v.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
      }
    },
  };
}
