// Sun, sky and night in the 3D view: the sun where it really is in the sky over the place right
// now (or at a chosen hour), and the light, sky and fog that go with it. Golden hour, sunset, dusk
// and night (moonlight and lit windows, through the buildings' shader) follow from its height.

import * as THREE from "three";

const RAD = Math.PI / 180;

// The sun's position at `date` over [lon, lat]: { alt, az } in radians, az from north, clockwise
// (the usual astronomical approximation, good to a fraction of a degree).
export function sunPosition(date, lon, lat) {
  const d = date.valueOf() / 86400000 - 0.5 + 2440588 - 2451545;   // days since J2000
  const M = RAD * (357.5291 + 0.98560028 * d);
  const C = RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  const L = M + C + RAD * 102.9372 + Math.PI;
  const e = RAD * 23.4397;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const ra = Math.atan2(Math.sin(L) * Math.cos(e), Math.cos(L));
  const H = RAD * (280.16 + 360.9856235 * d) + RAD * lon - ra;
  const phi = RAD * lat;
  const alt = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi)) + Math.PI;
  return { alt, az };
}

// The moment to light the scene for: now, or today at `hour` (0 to 24) of the place's own solar
// time (noon when the sun is highest), for the "Time of day" setting.
export function momentFor(hour, lon, now = new Date()) {
  if (hour == null || hour < 0) return now;
  const day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return new Date(day + (hour - lon / 15) * 3600000);
}

// Light by the sun's height (degrees): sun colour and strength, sky light (top, ground, strength),
// background and fog colour.
const KEYS = [
  { alt: -18, sun: "#9fb4e0", sunI: 0.45, top: "#7186bc", bottom: "#3a352f", hemi: 0.7, sky: "#10172a" },
  { alt: -8,  sun: "#a9bbe2", sunI: 0.45, top: "#8294c6", bottom: "#433c34", hemi: 0.72, sky: "#28324f" },
  { alt: -3,  sun: "#ff9a6a", sunI: 0.5,  top: "#b9a7c6", bottom: "#5c4b3f", hemi: 0.6,  sky: "#8e7f99" },
  { alt: 2,   sun: "#ff9a5e", sunI: 1.3,  top: "#f2cdb0", bottom: "#7d6a58", hemi: 0.7,  sky: "#e6b99a" },
  { alt: 10,  sun: "#ffd2a0", sunI: 2.2,  top: "#f3ece2", bottom: "#958571", hemi: 0.82, sky: "#e8dccf" },
  { alt: 25,  sun: "#fff4e0", sunI: 2.6,  top: "#eef4ff", bottom: "#9c8f7d", hemi: 0.9,  sky: "#dde7ef" },
];
const ca = new THREE.Color(), cb = new THREE.Color();
const mixColor = (out, a, b, t) => out.copy(ca.set(a)).lerp(cb.set(b), t);

export function lightAt(altDeg) {
  let i = 0;
  while (i < KEYS.length - 2 && altDeg > KEYS[i + 1].alt) i++;
  const a = KEYS[i], b = KEYS[i + 1];
  const t = Math.max(0, Math.min(1, (altDeg - a.alt) / (b.alt - a.alt)));
  const n = (k) => a[k] + (b[k] - a[k]) * t;
  return {
    sun: mixColor(new THREE.Color(), a.sun, b.sun, t), sunI: n("sunI"),
    top: mixColor(new THREE.Color(), a.top, b.top, t), bottom: mixColor(new THREE.Color(), a.bottom, b.bottom, t), hemi: n("hemi"),
    sky: mixColor(new THREE.Color(), a.sky, b.sky, t),
    // 0 by day, 1 at night: lit windows and shopfronts.
    night: Math.max(0, Math.min(1, (1 - altDeg) / 7)),
  };
}

// Drives a scene's lights. sun: the DirectionalLight; hemi: the HemisphereLight; skyTargets:
// colours to keep at the sky's colour (background, fog, the unlit ground round the area);
// night: a { value } uniform shared with the buildings' shader; at: [lon, lat]; size: the scene's
// size (how far away to put the sun). getHour: the "Time of day" setting (negative: live).
// scene: where the stars and moon go; onNight(n): told how dark it is, for other night lights.
export function makeSky({ sun, hemi, skyTargets, night, at, size, getHour, scene, onNight = () => {} }) {
  let last = -1;
  const dome = nightDome();
  scene.add(dome.group);
  const update = (time, force = false) => {
    if (!force && time - last < 5) return;     // the sun moves slowly: every few seconds is plenty
    last = time;
    const { alt, az } = sunPosition(momentFor(getHour(), at[0]), at[0], at[1]);
    const altDeg = alt / RAD, L = lightAt(altDeg);
    // Below the horizon the light comes from the moon, roughly opposite the sun and well up.
    const lit = altDeg > -3 ? { alt: Math.max(alt, 4 * RAD), az } : { alt: 35 * RAD, az: az + Math.PI };
    const r = size * 1.2;
    sun.position.set(Math.sin(lit.az) * Math.cos(lit.alt) * r, Math.sin(lit.alt) * r, -Math.cos(lit.az) * Math.cos(lit.alt) * r);
    sun.color.copy(L.sun); sun.intensity = L.sunI;
    hemi.color.copy(L.top); hemi.groundColor.copy(L.bottom); hemi.intensity = L.hemi;
    for (const c of skyTargets()) c.copy(L.sky);
    night.value = L.night;
    dome.set(L.night, lit);
    onNight(L.night);
  };
  return {
    update, refresh: () => update(0, true),
    // Every frame: the stars and moon stay round the camera (they're infinitely far away).
    follow: (camera) => dome.follow(camera),
    dispose: () => { scene.remove(dome.group); dome.dispose(); },
  };
}

// Stars and the moon: a dome of points and a glowing disc, kept round the camera, faded in as it
// gets dark. The moon is where the moonlight comes from.
function nightDome() {
  const group = new THREE.Group();
  group.renderOrder = -1;
  const N = 1800, pos = new Float32Array(N * 3);
  let s = 12345;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < N; i++) {
    const y = 0.04 + rnd() * 0.96, a = rnd() * Math.PI * 2, r = Math.sqrt(1 - y * y);
    pos.set([Math.cos(a) * r, y, Math.sin(a) * r], i * 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  const starMat = new THREE.PointsMaterial({ color: "#eef2ff", size: 1.6, sizeAttenuation: false, transparent: true, fog: false, depthWrite: false });
  const stars = new THREE.Points(geo, starMat);
  stars.frustumCulled = false;
  // The moon: a soft disc on a canvas.
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d"), grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, "rgba(250,248,235,1)"); grad.addColorStop(0.32, "rgba(240,238,225,1)");
  grad.addColorStop(0.36, "rgba(200,210,240,0.35)"); grad.addColorStop(1, "rgba(160,180,230,0)");
  g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
  const moonTex = new THREE.CanvasTexture(c);
  moonTex.colorSpace = THREE.SRGBColorSpace;
  const moonMat = new THREE.SpriteMaterial({ map: moonTex, transparent: true, fog: false, depthWrite: false });
  const moon = new THREE.Sprite(moonMat);
  group.add(stars, moon);
  let dir = new THREE.Vector3(0, 1, 0);
  return {
    group,
    set(n, lit) {
      const show = Math.max(0, Math.min(1, (n - 0.45) / 0.55));
      group.visible = show > 0;
      starMat.opacity = show * 0.9;
      moonMat.opacity = show;
      dir = new THREE.Vector3(Math.sin(lit.az) * Math.cos(lit.alt), Math.sin(lit.alt), -Math.cos(lit.az) * Math.cos(lit.alt));
    },
    follow(camera) {
      if (!group.visible) return;
      const R = camera.far * 0.6;
      group.position.copy(camera.position);
      stars.scale.setScalar(R);
      moon.position.copy(dir).multiplyScalar(R * 0.95);
      moon.scale.setScalar(R * 0.09);
    },
    dispose() { geo.dispose(); starMat.dispose(); moonTex.dispose(); moonMat.dispose(); },
  };
}
