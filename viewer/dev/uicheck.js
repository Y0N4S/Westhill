// Layout check (not published): open 3D, then for the overview, walking, the settings panel and
// the navigation card, list visible controls that overlap each other or run off the screen.
export async function run() {
  const $ = (id) => document.getElementById(id);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const t0 = performance.now();
  while ($("btn3d").hidden && performance.now() - t0 < 30000) await wait(300);
  const ids2d = ["hud", "topright", "btn3d", "search", "loading"];
  const ids3d = ["v3-bar", "v3-where", "v3-nav", "v3-mini", "v3-modes", "v3-walk", "v3-hint", "v3-people", "v3-logout", "v3-settings", "v3-status"];
  const check = (label) => {
    const in3d = !$("view3d").hidden;
    const vis = (in3d ? ids3d : ids2d).map((id) => [id, $(id)])
      .filter(([, el]) => el && !el.hidden && getComputedStyle(el).display !== "none" && getComputedStyle(el).visibility !== "hidden")
      .map(([id, el]) => { const r = el.getBoundingClientRect(); return { id, x: r.left, y: r.top, w: r.width, h: r.height }; })
      .filter((r) => r.w && r.h);
    if (!in3d) { const c = document.querySelector(".maplibregl-ctrl-top-right")?.getBoundingClientRect(); if (c) vis.push({ id: "zoom", x: c.left, y: c.top, w: c.width, h: c.height }); }
    const out = vis.filter((r) => r.x < -1 || r.y < -1 || r.x + r.w > innerWidth + 1 || r.y + r.h > innerHeight + 1).map((r) => r.id);
    const over = [];
    for (let i = 0; i < vis.length; i++) for (let j = i + 1; j < vis.length; j++) {
      const a = vis[i], b = vis[j];
      if (a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1) over.push(`${a.id}×${b.id}`);
    }
    return `${label}: ${out.length ? "OFF " + out.join(",") + " " : ""}${over.length ? "OVERLAP " + over.join(",") : out.length ? "" : "ok"}`;
  };
  const res = [`${innerWidth}x${innerHeight}`, check("map")];
  $("btn3d").click();
  await wait(500);
  while (!$("view3d").hidden && !$("v3-status").hidden && performance.now() - t0 < 60000) await wait(250);
  $("v3-hint").hidden = true;
  res.push(check("3D"));
  window.scene3d.startTravel("walk");
  await wait(600);
  $("v3-hint").hidden = false;
  res.push(check("walking+hint"));
  $("v3-hint").hidden = true;
  $("v3-settings-open").click();
  await wait(100);
  res.push(check("walking+settings"));
  $("v3-settings-open").click();
  $("v3-where").hidden = true;
  $("v3-nav").hidden = false;
  $("v3-nav-step").textContent = "In 120 m: Turn left onto Overlea Boulevard";
  $("v3-nav-meta").textContent = "2.4 km · 29 min · to East York Town Centre";
  res.push(check("walking+navigation"));
  $("v3-nav").hidden = true;
  $("v3-where").hidden = false;
  window.walker3d.exit();
  return res.join(" | ");
}
