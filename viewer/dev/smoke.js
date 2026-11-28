// Browser smoke test for the map (development only; not published). In the page's console:
//   (await import("/dev/smoke.js")).start()      then read window.smoke until done is true
// It walks the main screens and reports each step: the world, a country, a region, a city with
// live neighbourhoods, a neighbourhood in 3D (and walking), Canada down to a postal code, and an
// African region with approximate towns. Needs login turned off (blank key in config.js).
const $ = (id) => document.getElementById(id);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function settled(timeout = 40000) {
  const t = Date.now();
  await wait(300);
  while (Date.now() - t < timeout) {
    if ($("loading").style.display !== "block") { await wait(1200); return true; }
    await wait(300);
  }
  return false;
}
async function goTo(hash) {
  location.hash = hash;
  return settled();
}
const count = (L) => new Set(window.map.querySourceFeatures(L).map((f) => f.properties.id)).size;

async function threeD(results, label) {
  if ($("btn3d").hidden) return results.push({ step: `${label}: 3D`, ok: false, note: "no View in 3D button" });
  $("btn3d").click();
  const t = Date.now();
  await wait(500);
  while (!$("v3-status").hidden && Date.now() - t < 60000) await wait(500);
  const built = $("v3-status").hidden;
  results.push({ step: `${label}: 3D builds`, ok: built, note: built ? "" : $("v3-status").textContent });
  if (built) {
    $("v3-walk").click();
    await wait(800);
    const v3 = await import("/view3d.js");
    results.push({ step: `${label}: walk`, ok: v3.get3DState()?.mode === "walk" });
    $("v3-close").click();
    await wait(300);
  }
}

export function start() {
  const results = [], errors = [];
  window.smoke = { done: false, results, errors };
  const origError = console.error;
  console.error = (...a) => { errors.push(a.map(String).join(" ").slice(0, 300)); origError(...a); };
  (async () => {
    const step = (name, ok, note = "") => results.push({ step: name, ok: !!ok, note });
    try {
      await goTo("#/");
      for (let i = 0; i < 40 && !(window.map?.loaded() && count("country")); i++) await wait(500);   // fresh page: map still loading
      step("world: countries shown", count("country") > 150, `${count("country")} countries`);
      await goTo("#/FR");
      step("France: regions", count("prov") >= 10, `${count("prov")} regions`);
      await goTo("#/FR/FR-IDF");
      step("Ile-de-France: no districts, straight to cities", location.hash === "#/FR/FR-IDF/_", location.hash);
      step("Ile-de-France: cities", count("city") > 1000, `${count("city")} cities`);
      await goTo("#/FR/FR-IDF/_/paris");
      await settled(60000);
      step("Paris: neighbourhoods", count("hood") >= 2, `${count("hood")} neighbourhoods`);
      const hood = window.map.querySourceFeatures("hood")[0]?.properties.id;
      if (hood) {
        await goTo(`#/FR/FR-IDF/_/paris/${hood}`);
        step("Paris neighbourhood: street map", !$("btn3d").hidden, hood);
        await threeD(results, "Paris neighbourhood");
      }
      await goTo("#/CA/ON/_/toronto/agincourt-north/M1B%202W4");
      step("Toronto postal code", $("here").textContent === "M1B 2W4", $("here").textContent);
      await threeD(results, "Toronto postal code");
      await goTo("#/ET/ET-OR");
      step("Oromia: districts", count("dist") >= 5, `${count("dist")} districts`);
      const district = window.map.querySourceFeatures("dist").filter((f) => f.properties.cities > 0)
        .sort((a, b) => b.properties.cities - a.properties.cities)[0]?.properties.id;
      await goTo(`#/ET/ET-OR/${district}`);
      const approx = window.map.querySourceFeatures("city").filter((f) => f.properties.approx).length;
      step("Oromia district: towns incl. approximate", count("city") > 5 && approx > 0, `${district}: ${count("city")} towns, ${approx} approximate`);
      document.getElementById("back").click();
      await settled();
      step("back from a district's towns: districts", location.hash === "#/ET/ET-OR", location.hash);
      await goTo("#/ET");
      step("Ethiopia: regions", count("prov") >= 10, `${count("prov")} regions`);
    } catch (err) {
      step("crashed", false, String(err));
    } finally {
      console.error = origError;
      window.smoke.done = true;
      window.smoke.passed = results.every((r) => r.ok) && !errors.length;
    }
  })();
  return "started";
}
