// Real ground elevation for the 3D view, from the open global terrain tiles on AWS
// ("Terrarium" PNG tiles: SRTM, GMTED and other public elevation data; about 10-30 m detail).
// Each pixel stores metres above sea level as (R * 256 + G + B / 256) - 32768.
const URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium";
const MAX_ZOOM = 15, MAX_TILES = 36;

const tileX = (lon, z) => ((lon + 180) / 360) * 2 ** z;
const tileY = (lat, z) => ((1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2) * 2 ** z;

// Elevation over a lon/lat box. Returns sample(lon, lat) -> metres, or a flat ground (0 m) if the
// tiles can't be loaded.
export async function loadTerrain([w, s, e, n]) {
  let z = MAX_ZOOM;
  const count = (z) => (Math.floor(tileX(e, z)) - Math.floor(tileX(w, z)) + 1) * (Math.floor(tileY(s, z)) - Math.floor(tileY(n, z)) + 1);
  while (z > 1 && count(z) > MAX_TILES) z--;
  const x0 = Math.floor(tileX(w, z)), x1 = Math.floor(tileX(e, z));
  const y0 = Math.floor(tileY(n, z)), y1 = Math.floor(tileY(s, z));
  const cols = (x1 - x0 + 1) * 256, rows = (y1 - y0 + 1) * 256;
  const grid = new Float32Array(cols * rows);
  try {
    const jobs = [];
    for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
      jobs.push(fetch(`${URL}/${z}/${tx}/${ty}.png`).then((r) => {
        if (!r.ok) throw new Error(`terrain ${r.status}`);
        return r.blob();
      }).then(createImageBitmap).then((img) => {
        const c = new OffscreenCanvas(256, 256), g = c.getContext("2d", { willReadFrequently: true });
        g.drawImage(img, 0, 0);
        const px = g.getImageData(0, 0, 256, 256).data;
        const ox = (tx - x0) * 256, oy = (ty - y0) * 256;
        for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) {
          const k = (j * 256 + i) * 4;
          grid[(oy + j) * cols + ox + i] = px[k] * 256 + px[k + 1] + px[k + 2] / 256 - 32768;
        }
      }));
    }
    await Promise.all(jobs);
  } catch (err) {
    console.warn("No elevation data, using flat ground:", err.message);
    return { flat: true, sample: () => 0 };
  }
  // Bilinear sample between pixel centres.
  const at = (i, j) => grid[Math.min(rows - 1, Math.max(0, j)) * cols + Math.min(cols - 1, Math.max(0, i))];
  return {
    flat: false,
    sample(lon, lat) {
      const fx = (tileX(lon, z) - x0) * 256 - 0.5, fy = (tileY(lat, z) - y0) * 256 - 0.5;
      const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j;
      return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v;
    },
  };
}
